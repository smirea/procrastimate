import Core
import Foundation
import Observation
import SyncEngine
import UIKit

/// A node this device can ask now: its address and a token it takes as the user.
struct NodeAccess: Sendable {
    let base: URL
    let token: String

    func url(_ path: String, _ query: [URLQueryItem] = []) -> URL {
        let url = base.appending(path: path)
        return query.isEmpty ? url : url.appending(queryItems: query)
    }

    func request(_ path: String, _ query: [URLQueryItem] = [], method: String = "GET") -> URLRequest {
        var request = URLRequest(url: url(path, query))
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }
}

/// Where each space this device reads lives, and the tokens its nodes take. The account service knows who the user is
/// and which nodes they sync (`/api/directory/sources`); a space's rows, attachment bytes and Ramble are asked of its
/// node, with a token the account service signs for that node alone. Everything else still goes to the account
/// service, which passes it on. The last list is kept, so a launch offline still knows its nodes; it is only ever
/// replaced by a whole one, since the sync engine drops the rows of a node that is no longer listed. The web's
/// `nodes.ts` and `home.svelte.ts` are the same thing.
@MainActor @Observable
final class Nodes {
    static let shared = Nodes()

    private static let keptKey = "procrastimate-sources"
    /// A token is used for at most this long, however the device's clock and the server's disagree.
    private static let tokenUse: TimeInterval = 50 * 60
    private static let tokenMinUse: TimeInterval = 60
    /// How soon a project someone just shared shows up: nothing tells a device that another user's node now has
    /// something for it, so it asks the account service, one small read, while the app is in front.
    private static let refreshEvery = Duration.seconds(300)

    /// Nil until this device knows: it has asked, or it kept an earlier answer.
    private(set) var sources: API.Sources?
    /// What the user pastes into their AI agent. Asked for once a launch.
    private(set) var prompts: API.NodePrompts?
    /// The user's own node lacks something this app syncs, so it must be updated before those writes are taken.
    private(set) var behind = false
    private(set) var busy = false
    var error: String?

    /// The sync engine's list of servers, set by `SyncClient`.
    @ObservationIgnored var syncTo: (([SyncSource]) async -> Bool)?
    @ObservationIgnored weak var toasts: Toasts?
    @ObservationIgnored private var tokens: [String: (token: String, until: Date)] = [:]
    @ObservationIgnored private var minting: [String: Task<String?, Never>] = [:]
    @ObservationIgnored private var synced: Set<SyncSource>?
    @ObservationIgnored private var checked: String?
    @ObservationIgnored private var polling: Task<Void, Never>?
    @ObservationIgnored private var promptsAsked = false

    /// True once the account service said the user has not chosen where their data lives.
    var unchosen: Bool { sources.map { $0.home == nil } ?? false }

    /// Everyone whose node this device syncs because they share something with the user.
    var sharers: [API.Source] {
        guard let sources else { return [] }
        return sources.sources.filter { $0.id != sources.user }
    }

    /// Syncs what was kept at once, then what the account service says now, and again as it changes.
    func start(user: String) {
        if sources?.user != user {
            forget()
            if let kept = Self.kept(user) { Task { await adopt(kept, keep: false) } }
        }
        Task { await refresh() }
        polling = polling ?? Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.refreshEvery)
                guard let self, !Task.isCancelled else { return }
                if UIApplication.shared.applicationState == .active { await refresh() }
            }
        }
    }

    /// Signed out. The kept list stays for the same user's next sign-in.
    func stop() {
        polling?.cancel()
        polling = nil
        forget()
    }

    private func forget() {
        sources = nil
        prompts = nil
        promptsAsked = false
        behind = false
        tokens = [:]
        minting = [:]
        synced = nil
        checked = nil
        error = nil
    }

    /// Offline or a failing service keeps the list this device has.
    func refresh() async {
        guard SessionToken.read() != nil,
              let next = try? await APIClient.send(API.Endpoints.DirectorySources.self, NoInput()) else { return }
        await adopt(next, keep: true)
    }

    private func adopt(_ next: API.Sources, keep: Bool) async {
        sources = next
        if keep, let data = try? JSONEncoder().encode(next) { UserDefaults.standard.set(data, forKey: Self.keptKey) }
        // An account that has not chosen syncs nothing yet, and a list without its own node would drop its rows.
        guard let home = next.home else { return }
        if home.kind == .own, let url = home.url { Task { await checkOwnNode(url) } } else { behind = false }
        let list = Set(next.sources.compactMap { source in
            Self.address(source.url).map { SyncSource(id: source.id, endpoint: $0.appending(path: "api")) }
        })
        guard list != synced else { return }
        synced = list
        if await syncTo?(Array(list)) != true { synced = nil }
    }

    private static func kept(_ user: String) -> API.Sources? {
        guard let data = UserDefaults.standard.data(forKey: keptKey),
              let kept = try? JSONDecoder().decode(API.Sources.self, from: data), kept.user == user else { return nil }
        return kept
    }

    /// A node's address in full: a node the account service hosts is a path on it.
    private static func address(_ url: String) -> URL? {
        url.hasPrefix("/") ? AppEnvironment.apiURL.appending(path: String(url.dropFirst())) : URL(string: url)
    }

    /// A token `space`'s node takes as the user, kept until shortly before it ends. Nil when signed out or offline.
    func token(for space: String) async -> String? {
        if let held = tokens[space], held.until > .now { return held.token }
        if let minting = minting[space] { return await minting.value }
        let task = Task { [weak self] () -> String? in
            guard SessionToken.read() != nil,
                  let minted = try? await APIClient.send(
                      API.Endpoints.NodeToken.self, API.NodeTokenInput(audience: space)
                  ) else { return nil }
            let left = minted.expiresAt / 1000 - Date.now.timeIntervalSince1970 - Self.tokenMinUse
            let life = max(Self.tokenMinUse, min(Self.tokenUse, left))
            self?.tokens[space] = (minted.token, Date.now.addingTimeInterval(life))
            return minted.token
        }
        minting[space] = task
        let token = await task.value
        minting[space] = nil
        return token
    }

    /// A node refused its token, or the user's name changed and a token carries it, so the next request asks for new ones.
    func forgetTokens() {
        tokens = [:]
    }

    /// The node of `space`, with a token for it. Nil while this device does not know the node, or cannot get a token.
    func access(_ space: SpaceKey) async -> NodeAccess? {
        guard let sources else { return nil }
        let id = space.query ?? sources.user
        guard let source = sources.sources.first(where: { $0.id == id }), let base = Self.address(source.url),
              let token = await token(for: id) else { return nil }
        return NodeAccess(base: base, token: token)
    }

    /// Asks the user's own node what it syncs, once per address, and says so when this app syncs more.
    private func checkOwnNode(_ address: String) async {
        guard checked != address else { return }
        checked = address
        guard let node = await access(.own),
              let (data, response) = try? await APIClient.session.data(for: node.request("api/node")),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let info = try? JSONDecoder().decode(API.NodeInfo.self, from: data) else {
            checked = nil
            return
        }
        behind = Self.nodeBehind(info.tables)
        if behind { toasts?.show("Your node needs an update. The prompt is in Settings.") }
    }

    /// A node is behind the app when the app syncs a table or a column the node does not have (`shared/db/sync.ts`).
    static func nodeBehind(_ node: [String: [String]]) -> Bool {
        syncSchema.tables.contains { table in
            guard let has = node[table.name] else { return true }
            return table.columns.contains { !has.contains($0) }
        }
    }

    func loadPrompts() async {
        guard !promptsAsked else { return }
        promptsAsked = true
        prompts = try? await APIClient.send(API.Endpoints.NodePrompts.self, NoInput())
        if prompts == nil { promptsAsked = false }
    }

    /// Chooses where the user's data lives. A node of their own takes everything from where it was first.
    func choose(_ home: API.Home) async -> Bool {
        busy = true
        error = nil
        defer { busy = false }
        do {
            await adopt(try await APIClient.send(API.Endpoints.DirectorySetHome.self, home), keep: true)
            return true
        } catch let APIFailure.status(_, failure) {
            error = failure?.message ?? "Could not save that"
        } catch {
            self.error = "Could not reach the server"
        }
        return false
    }

    /// Gives up everything `owner` shares with the user. Their node drops out of the list, and its rows from this device.
    func leave(_ owner: String) async -> Bool {
        guard (try? await APIClient.send(API.Endpoints.SharesLeave.self, NoInput(), query: ["space": owner])) != nil else {
            return false
        }
        await refresh()
        return true
    }

    func forgetHosted() async -> Bool {
        guard (try? await APIClient.send(API.Endpoints.DirectoryForgetHosted.self, NoInput())) != nil else { return false }
        await refresh()
        return true
    }

    /// Every node this device syncs hears the user's new name now, not when a token next runs out.
    func renamed() async {
        forgetTokens()
        for source in sources?.sources ?? [] {
            guard let node = await access(source.id == sources?.user ? .own : .shared(source.id)) else { continue }
            _ = try? await APIClient.session.data(for: node.request("api/me"))
        }
    }

    /// Everything the user's node holds, as one JSON file in the temporary folder, for the share sheet.
    func export(day: String) async -> URL? {
        guard let node = await access(.own),
              let (data, response) = try? await APIClient.session.data(for: node.request("api/node/export")),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        let file = FileManager.default.temporaryDirectory.appending(path: "procrastimate-\(day).json")
        return (try? data.write(to: file, options: .atomic)) == nil ? nil : file
    }
}
