import Core
import Foundation
import GRDB
import Observation
import SyncEngine

/// The store over the local database, and sync-engine's clients, one per node, while a session token exists. Commits reach the
/// database through one serial queue, in order. Every change to the synced tables, local or pulled, lands in the change
/// log, and each read of it rebuilds only the spaces whose rows changed. The widget and control intents use the same instance.
@MainActor @Observable
final class SyncClient {
    /// The owner of rows written without a session token, as under the DEBUG launch flag. It never syncs.
    static let localOwner = "local"

    private static var current: SyncClient?

    /// The one instance, created by the app at launch or by whichever App Intent runs first.
    static func shared(clock: AppClock) -> SyncClient {
        if let current { return current }
        let created = SyncClient(clock: clock)
        current = created
        return created
    }

    let store: Store
    @ObservationIgnored let database: LocalDatabase
    /// Syncs the local database with every node `Nodes` lists: a node token as each one's bearer, the app's header on
    /// every request, and a node's queued image bytes uploaded before any writes to it, so it never hears of an image
    /// it cannot serve.
    @ObservationIgnored let engine: SyncSources
    private let unsynced = UnsyncedTasks()
    @ObservationIgnored private let clock: AppClock
    @ObservationIgnored private let ready: Task<Void, any Error>
    @ObservationIgnored private let writes: AsyncStream<RowBatch>.Continuation
    @ObservationIgnored private var observation: AnyDatabaseCancellable?
    /// The local database as last read, for the user the store belongs to, and the newest change that read covered.
    @ObservationIgnored private var rows: LocalRows
    @ObservationIgnored private var cursor: Int64?
    /// Reads run one after another, so an older read never lands after a newer one. A read still waiting to start
    /// covers every change that asks for another.
    @ObservationIgnored private var lastRead: Task<Void, Never>?
    @ObservationIgnored private var readQueued = false
    /// True while the local database cannot be read and no read for the current user ever worked, so the screen says so
    /// instead of showing an empty list nothing could be saved to.
    private(set) var unreadable = false
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var askedForPeople: Set<String> = []
    @ObservationIgnored private var watching: Task<Void, Never>?
    /// The newest refusal of each node already shown; the engine lists them newest first, so each shows once.
    @ObservationIgnored private var newestShown: [String: SyncRejection] = [:]
    /// When a refused node token was last tried again, so a node that keeps refusing is not asked in a loop.
    @ObservationIgnored private var retriedRefusalAt = ContinuousClock.now - .seconds(3600)
    #if DEBUG
    /// The `access` rows the sharing demo shows. The client never writes the `access` table, so they live here.
    @ObservationIgnored private var demoAccess: [Access] = []
    #endif
    @ObservationIgnored weak var session: Session?
    @ObservationIgnored weak var toasts: Toasts?

    private init(clock: AppClock) {
        self.clock = clock
        let database: LocalDatabase
        do {
            database = try LocalDatabase()
        } catch {
            fatalError("Could not open the local database at \(LocalDatabase.url.path): \(error)")
        }
        self.database = database
        let engine = SyncSources(
            database: database.pool,
            schema: syncSchema,
            token: { source in await Nodes.shared.token(for: source.id) },
            session: APIClient.session,
            headers: [AppClient.header: AppClient.value],
            beforePush: { source in try await TaskAttachments.uploadQueuedImages(to: source.id) }
        )
        self.engine = engine
        // The Keychain keeps the owner beside the token, so only an app killed between storing the token and the session
        // check that names the owner leaves a token without one. Signing in again is simpler than filing rows under no one.
        if SessionToken.read() != nil, Session.userID == nil { SessionToken.clear() }
        let me = Session.userID ?? Self.localOwner
        // The tables exist from the last launch, so the first frame shows the data. A fresh file has none yet, and after a
        // schema change they lack its new columns until `ready`, so the first read waits for it then.
        let rows = LocalRows(me: me)
        if let read = try? database.pool.read({ db in
            try LocalDatabase.tablesMatchSchema(db) ? try LocalDatabase.read(since: nil, me: me, db) : nil
        }) {
            rows.apply(read.changes)
            cursor = read.cursor
            loaded = true
        }
        self.rows = rows
        store = Telemetry.trace("Load store", operation: "store.load") {
            Store(me: me, spaces: rows.spaces, people: DeviceDefaults.people, clock: clock)
        }
        ready = Task {
            try engine.migrate()
            try await database.ready()
        }
        let (batches, writes) = AsyncStream.makeStream(of: RowBatch.self)
        self.writes = writes
        store.writer = { writes.yield($0) }
        Nodes.shared.syncTo = { [weak self] in await self?.setSources($0) ?? false }
        Task { await run(batches) }
    }

    /// The nodes to sync, as the account service lists them. False when the list did not take, so it is given again.
    private func setSources(_ list: [SyncSource]) async -> Bool {
        do {
            try await ready.value
            try await engine.set(list)
            return true
        } catch {
            ErrorReport.log("Could not set the nodes to sync", error: error)
            return false
        }
    }

    /// Snapshot of multi-node sync progress for views and bridges that react once a node finishes syncing.
    struct SyncProgress: Equatable {
        let heads: [String: Int]
        let snapshotting: Bool
        let pending: Int
        let lastSyncAt: [String: Date]
    }

    /// Each node's sync state by its owner, and the writes still waiting to upload, for a feedback report.
    var status: (nodes: [String: SyncStatus], pendingWrites: Int) {
        (engine.clients.mapValues(\.status), engine.pending)
    }

    /// True once the user's own node has synced at least once and no node is mid-snapshot.
    var isQuiescent: Bool {
        (engine.clients[store.me]?.head ?? 0) > 0 && engine.clients.values.allSatisfy { $0.snapshotRows == nil }
    }

    var syncProgress: SyncProgress {
        SyncProgress(
            heads: engine.clients.mapValues(\.head),
            snapshotting: engine.clients.values.contains { $0.snapshotRows != nil },
            pending: engine.pending,
            lastSyncAt: engine.clients.compactMapValues(\.lastSyncAt)
        )
    }

    private func run(_ batches: AsyncStream<RowBatch>) async {
        do {
            try await ready.value
        } catch {
            fatalError("Could not set up the local database: \(error)")
        }
        observe()
        unsynced.start(in: database.pool, offline: Launch.offline)
        // The store holds the change until the server's settings row is here, so the zone only ever patches it.
        store.noteTimeZone(clock.timeZone.identifier)
        for await batch in batches {
            do {
                try await database.write(batch)
                if store.written(batch.version) { await reloadNow() }
            } catch {
                ErrorReport.log("Could not save a change", error: error)
                toasts?.show("Couldn’t save that change")
                _ = store.written(batch.version)
                await reloadNow()
            }
        }
    }

    private func observe() {
        observation = ValueObservation.tracking(LocalDatabase.lastChange).removeDuplicates().start(
            in: database.pool,
            onError: { ErrorReport.log("The local database stopped updating", error: $0) },
            onChange: { [weak self] _ in self?.reload() }
        )
    }

    func waitUntilReady() async {
        _ = try? await ready.value
    }

    func reloadNow() async {
        await reload().value
    }

    func retryRead() {
        reload()
    }

    @discardableResult
    private func reload() -> Task<Void, Never> {
        if readQueued, let lastRead { return lastRead }
        readQueued = true
        let previous = lastRead
        let read = Task {
            await previous?.value
            readQueued = false
            await readChanges()
        }
        lastRead = read
        return read
    }

    /// Applies what changed since the last read, then hands the store every space, which keeps whatever is equal.
    private func readChanges() async {
        let rows = self.rows
        let cursor = self.cursor
        let read: LocalDatabase.Read
        do {
            let me = rows.me
            read = try await database.pool.read { try LocalDatabase.read(since: cursor, me: me, $0) }
        } catch {
            ErrorReport.log("Could not read the local database", error: error)
            if !loaded { unreadable = true }
            return
        }
        guard self.rows === rows else { return }
        loaded = true
        unreadable = false
        self.cursor = read.cursor
        rows.apply(read.changes)
        var spaces = rows.spaces
        #if DEBUG
        spaces.access += demoAccess
        #endif
        store.reload(spaces)
        // A space's owner, whoever made or finished a task, or reacted to one, names a byline, so someone this device
        // has not met yet sends it to ask.
        let named = Set(store.spaces.keys)
            .union(store.allTasks.flatMap { [$0.createdBy, $0.completedBy].compactMap(\.self) })
            .union(store.allReactions.map(\.authorId))
        let unknown = named.subtracting(store.people.map(\.id)).subtracting(askedForPeople)
        if !unknown.isEmpty {
            askedForPeople.formUnion(unknown)
            Task { await loadPeople() }
        }
        guard read.long else { return }
        Task { [database] in
            do {
                try await database.trim(after: read)
            } catch {
                ErrorReport.log("Could not trim the change log", error: error)
            }
        }
    }

    /// Starts sync while a real session token is in the Keychain. The DEBUG launch flag is not a token. Starting twice
    /// is harmless.
    func start() {
        guard SessionToken.read() != nil, !Launch.offline, store.me != Self.localOwner else { return }
        Task {
            do {
                try await ready.value
            } catch {
                ErrorReport.log("Could not start sync", error: error)
                return
            }
            engine.start()
            watch()
            await loadPeople()
        }
    }

    private struct Heard: Equatable {
        var refused: Set<String>
        var rejected: [String: [SyncRejection]]
    }

    /// Shows each refusal once, and checks the session again when a node refuses its token: a gone session signs out,
    /// and a good one asks for new tokens and syncs, at most once a minute.
    private func watch() {
        guard watching == nil else { return }
        watching = Task { [weak self] in
            guard let engine = self?.engine else { return }
            let heard = Observations {
                Heard(
                    refused: Set(engine.clients.filter { $0.value.status == .unauthorized }.keys),
                    rejected: engine.clients.mapValues(\.rejected)
                )
            }
            for await heard in heard {
                guard let self else { return }
                if !heard.refused.isEmpty { await refused() }
                var fresh: [SyncRejection] = []
                for (node, rejected) in heard.rejected {
                    fresh += rejected.prefix { $0 != newestShown[node] }
                    newestShown[node] = rejected.first ?? newestShown[node]
                }
                if !fresh.isEmpty { self.rejected(fresh.compactMap(Self.row)) }
            }
        }
    }

    private func refused() async {
        Nodes.shared.forgetTokens()
        await session?.refresh()
        guard SessionToken.read() != nil, ContinuousClock.now - retriedRefusalAt > .seconds(60) else { return }
        retriedRefusalAt = .now
        await engine.sync()
    }

    private static func row(_ rejection: SyncRejection) -> (kind: EntityKind, id: String)? {
        Rows.kinds.first { Rows.table(of: $0) == rejection.table }.map { ($0, rejection.id) }
    }

    /// A change to the task waits in this device's upload queue. Rows written without a session never sync, so they
    /// say nothing, except under the DEBUG offline launch, which stands in for a session without a network.
    func isUnsynced(_ taskID: String) -> Bool {
        (store.me != Self.localOwner || Launch.offline) && unsynced.contains(taskID)
    }

    /// The engine syncs on its own when the app comes to the foreground; this starts it if the session came meanwhile.
    func resume() {
        start()
    }

    /// Pull to refresh: one sync, then the names of anyone new.
    func refresh() async {
        guard !Launch.offline, SessionToken.read() != nil else { return }
        await engine.sync()
        await loadPeople()
    }

    /// Waits, up to ten seconds, until this device's queued writes reached the server, for a request the server can only
    /// answer once it has them, like sharing a task just created.
    func flush() async {
        await store.saved()
        let deadline = ContinuousClock.now + .seconds(10)
        while engine.pending > 0, ContinuousClock.now < deadline, SessionToken.read() != nil {
            await engine.sync()
            if engine.pending > 0 { try? await Task.sleep(for: .milliseconds(100)) }
        }
    }

    /// Waits until the local database holds every commit made so far.
    func saved() async {
        await store.saved()
    }

    func disconnect() {
        engine.stop()
    }

    func signOut() {
        if let token = SessionToken.read() {
            var request = URLRequest(url: AppEnvironment.apiURL.appending(path: "api/auth/sign-out"))
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            // The Worker sees an empty body even without one, and Better Auth refuses a body with no content type.
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data("{}".utf8)
            Task { _ = try? await APIClient.session.data(for: request) }
        }
        session?.end()
    }

    /// The session belongs to `id`. Any other previous owner is another user, whose rows, images, and names neither
    /// stay nor upload.
    func adopt(_ id: String) async {
        if store.me != id { await switchUser(to: id) }
    }

    /// The previous user's commits still on their way to the database are written first, so none lands after the
    /// clear. The store becomes `id`'s only once the clear worked: a database still holding the previous user's rows
    /// would show them as a space shared with `id` and upload their queue under `id`'s session.
    private func switchUser(to id: String) async {
        try? await ready.value
        await store.saved()
        engine.stop()
        var delay = Duration.seconds(1)
        while true {
            do {
                try await engine.reset()
                try await database.pool.write {
                    try $0.execute(sql: "DELETE FROM \(changeLogTable)")
                    try $0.execute(sql: "DELETE FROM \(LocalDatabase.ingestedFeedbackTable)")
                }
                break
            } catch {
                ErrorReport.log("Could not clear the previous user's data", error: error)
                try? await Task.sleep(for: delay)
                delay = min(delay * 2, .seconds(30))
            }
        }
        newestShown = [:]
        unsynced.reset()
        store.switchUser(to: id)
        store.noteTimeZone(clock.timeZone.identifier)
        rows = LocalRows(me: id)
        cursor = nil
        loaded = false
        unreadable = false
        reload()
        askedForPeople = []
        TaskAttachments.clearLocal()
        FeedbackNamesStore.clearLocal()
    }

    private func rejected(_ rows: [(kind: EntityKind, id: String)]) {
        let shown = Snapshot(
            tasks: store.allTasks, projects: store.allProjects, sections: store.allSections, labels: store.allLabels,
            settings: store.snapshot.settings
        )
        if let notice = Rows.rejectionNotice(shown, rows) { toasts?.show(notice) }
    }

    #if DEBUG
    /// Writes another user's space straight into the local database, unless an earlier launch did, and shows it with
    /// the `access` rows the server would add, for the DEBUG demos that show sharing without a second account.
    func seed(space owner: String, _ data: Snapshot, access: [Access]) async {
        demoAccess = access
        do {
            try await ready.value
            if store.spaces[owner] == nil {
                try await database.write(RowBatch(version: 0, owner: owner, writes: Rows.rowWrites(.empty, data)))
            }
        } catch {
            ErrorReport.log("Could not seed the demo space", error: error)
        }
        await reloadNow()
    }
    #endif

    private func loadPeople() async {
        guard SessionToken.read() != nil else { return }
        do {
            let found = try await APIClient.send(API.Endpoints.PeopleSearch.self, NoInput(), query: ["q": ""])
            store.rememberPeople(found.people)
        } catch {
            ErrorReport.log("Could not load people", error: error)
        }
    }
}

enum DeviceDefaults {
    private static let peopleKey = "procrastimate-people"
    private static let installKey = "procrastimate-install-id"

    /// The people cache, so names show offline.
    static var people: [Person] {
        get {
            UserDefaults.standard.data(forKey: peopleKey).flatMap { try? JSONDecoder().decode([Person].self, from: $0) } ?? []
        }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: peopleKey) }
    }

    /// This install's id, which Ramble names the device by. Created on first use.
    static var installID: String {
        if let id = UserDefaults.standard.string(forKey: installKey) { return id }
        let id = UUID().uuidString.lowercased()
        UserDefaults.standard.set(id, forKey: installKey)
        return id
    }

}
