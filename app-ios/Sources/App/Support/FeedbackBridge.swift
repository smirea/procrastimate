import Core
import Foundation
import GRDB
import SwiftUI

/// Direct App Group bridge between Feedback in Stefan's team apps and ProcrastiMate's local store.
/// Publishes `catalog.json` while signed in, ingests `inbox/<uuid>/` directly into `Store` and
/// `AttachmentFiles` offline, and drains queued virgin renames (`POST /api/feedback/name`) after sync.
@MainActor
final class FeedbackBridge {
    enum OpenOutcome: Equatable {
        case ready
        case notInInbox
        case blocked(String)
    }

    private let store: Store
    private let sync: SyncClient
    private let toasts: Toasts
    private let clock: AppClock

    private var catalogTask: Task<Void, Never>?
    private var drainTask: Task<Void, Never>?
    private var drainAgain = false
    private var namesTask: Task<Void, Never>?
    private var namesAgain = false
    fileprivate var hasPendingNames = true

    init(store: Store, sync: SyncClient, toasts: Toasts, clock: AppClock) {
        self.store = store
        self.sync = sync
        self.toasts = toasts
        self.clock = clock
        if SessionToken.read() == nil {
            Self.deleteCatalog()
        }
    }

    nonisolated static var directory: URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: FeedbackBridgeCore.appGroup)?
            .appending(path: FeedbackBridgeCore.directoryName, directoryHint: .isDirectory)
    }

    nonisolated private static var catalogURL: URL? { directory?.appending(path: "catalog.json") }
    nonisolated private static var inboxURL: URL? { directory?.appending(path: "inbox", directoryHint: .isDirectory) }
    nonisolated private static var quarantineURL: URL? { directory?.appending(path: "quarantine", directoryHint: .isDirectory) }

    private var hasRealSession: Bool {
        SessionToken.read() != nil && store.me != SyncClient.localOwner
    }

    nonisolated static func deleteCatalog() {
        guard let url = catalogURL else { return }
        try? FileManager.default.removeItem(at: url)
    }

    func scheduleCatalog() {
        catalogTask?.cancel()
        catalogTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            publishCatalogNow()
        }
    }

    func publishCatalogNow() {
        catalogTask?.cancel()
        guard hasRealSession else {
            Self.deleteCatalog()
            return
        }
        guard let url = Self.catalogURL else { return }
        let catalog = FeedbackBridgeCore.buildCatalog(from: store)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        guard let bytes = try? encoder.encode(catalog) else { return }
        Task.detached(priority: .utility) {
            if (try? Data(contentsOf: url)) == bytes { return }
            do {
                try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                try bytes.write(to: url, options: .atomic)
            } catch {
                ErrorReport.log("Could not write the shared feedback catalog", error: error)
            }
        }
    }

    /// Triggers a single-flight inbox drain; a trigger arriving mid-drain runs another pass immediately after.
    @discardableResult
    func drain() -> Task<Void, Never> {
        if let active = drainTask {
            drainAgain = true
            return active
        }
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            repeat {
                self.drainAgain = false
                await self.runDrainPass()
            } while self.drainAgain
            self.drainTask = nil
        }
        drainTask = task
        return task
    }

    /// Ensures any pending inbox folder for `taskID` is ingested before `Navigator.open(.task(id))` runs.
    func prepareForOpen(taskID: String) async -> OpenOutcome {
        await drain().value
        if store.task(taskID) != nil { return .ready }
        guard FeedbackBridgeCore.isLowercaseUUID(taskID),
              let folder = Self.inboxURL?.appending(path: taskID, directoryHint: .isDirectory),
              FileManager.default.fileExists(atPath: folder.path)
        else { return .notInInbox }
        guard hasRealSession else {
            return .blocked("Sign in to ProcrastiMate to view that feedback")
        }
        if let data = try? Data(contentsOf: folder.appending(path: "post.json")),
           let post = try? JSONDecoder().decode(FeedbackInboxPost.self, from: data),
           post.accountId != store.me
        {
            return .blocked("That feedback belongs to another ProcrastiMate account")
        }
        return .blocked("Waiting for your projects to sync before adding that feedback")
    }

    private func runDrainPass() async {
        await sync.waitUntilReady()
        guard hasRealSession, let inbox = Self.inboxURL else { return }
        // Make sure in-memory `store` holds every row committed to SQLite before resolving projects.
        if sync.engine.head > 0, sync.engine.snapshotRows == nil {
            await sync.reloadNow()
        }

        let entries: [URL]
        do {
            entries = try FileManager.default.contentsOfDirectory(
                at: inbox,
                includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
                options: [.skipsHiddenFiles]
            )
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return
        } catch {
            return
        }
        guard !entries.isEmpty else { return }

        var valid: [(folder: URL, post: FeedbackInboxPost)] = []
        for entry in entries {
            let name = entry.lastPathComponent
            guard FeedbackBridgeCore.isLowercaseUUID(name) else {
                quarantine(entry, reason: "Invalid inbox folder name: \(name)")
                continue
            }
            guard let postURL = Self.regularFile(inside: entry, relativePath: "post.json") else {
                quarantine(entry, reason: "Missing or unsafe post.json in \(name)")
                continue
            }
            let data: Data
            do {
                data = try Data(contentsOf: postURL)
            } catch let error as CocoaError where error.code == .fileReadNoPermission || error.code == .fileReadUnknown {
                // Locked device / transient data-protection read error: leave untouched and retry later.
                continue
            } catch {
                quarantine(entry, reason: "Unreadable post.json in \(name): \(error)")
                continue
            }
            let post: FeedbackInboxPost
            do {
                post = try JSONDecoder().decode(FeedbackInboxPost.self, from: data)
            } catch {
                quarantine(entry, reason: "Corrupt post.json in \(name): \(error)")
                continue
            }
            guard post.version == FeedbackBridgeCore.schemaVersion,
                  post.id == name,
                  Self.hasValidIDs(post)
            else {
                quarantine(entry, reason: "Invalid post metadata or attachment ids in \(name)")
                continue
            }
            valid.append((entry, post))
        }

        valid.sort { ($0.post.createdAt, $0.post.id) < ($1.post.createdAt, $1.post.id) }
        for (folder, post) in valid {
            await ingest(post, from: folder)
        }
    }

    private func ingest(_ post: FeedbackInboxPost, from folder: URL) async {
        guard hasRealSession, post.accountId == store.me else { return }

        let alreadyIngested = (try? await sync.database.pool.read { try LocalDatabase.hasIngestedFeedback(post.id, $0) }) ?? false
        if alreadyIngested || store.task(post.id) != nil {
            if let naming = post.naming,
               store.task(post.id)?.title == post.title,
               !FeedbackNamesStore.exists(post.id)
            {
                let space = store.space(ofTask: post.id)?.query
                try? FeedbackNamesStore.write(FeedbackPendingName(
                    taskId: post.id,
                    space: space,
                    placeholder: post.title,
                    suggestion: naming,
                    queuedAt: Int64(clock.now.epochMilliseconds)
                ))
                hasPendingNames = true
            }
            try? FileManager.default.removeItem(at: folder)
            return
        }

        // Verify all required attachment files exist inside the inbox folder before committing anything.
        guard let fullURL = Self.regularFile(inside: folder, relativePath: "full.jpg"),
              let thumbURL = Self.regularFile(inside: folder, relativePath: "thumb.jpg"),
              let reportURL = Self.regularFile(inside: folder, relativePath: "feedback.json")
        else {
            quarantine(folder, reason: "Missing image or report bytes in \(post.id)")
            return
        }
        var extraFiles: [(url: URL, file: FileRef)] = []
        for attachment in post.files {
            guard let url = Self.regularFile(inside: folder, relativePath: "files/\(attachment.id)") else {
                quarantine(folder, reason: "Missing app file \(attachment.id) in \(post.id)")
                return
            }
            extraFiles.append((url, FeedbackBridgeCore.fileRef(attachment)))
        }

        let quiescent = sync.engine.head > 0 && sync.engine.snapshotRows == nil
        let decision = FeedbackBridgeCore.resolveDestination(for: post, in: store, quiescent: quiescent)
        guard case let .file(space, projectId, sectionId, createSectionName, fallbackToInbox) = decision else {
            return
        }

        let reportFile = FeedbackBridgeCore.fileRef(post.report)
        let imageID = post.image.id
        do {
            try await Task.detached(priority: .userInitiated) {
                try AttachmentFiles.stageFeedbackImage(from: fullURL, id: imageID, size: .full, space: space)
                try AttachmentFiles.stageFeedbackImage(from: thumbURL, id: imageID, size: .thumb, space: space)
                try AttachmentFiles.stageFeedbackFile(from: reportURL, file: reportFile, space: space)
                for (url, file) in extraFiles {
                    try AttachmentFiles.stageFeedbackFile(from: url, file: file, space: space)
                }
            }.value
        } catch let error as CocoaError where error.code == .fileReadNoPermission || error.code == .fileReadUnknown {
            return
        } catch {
            ErrorReport.log("Could not stage feedback attachments", about: post.id, error: error)
            return
        }

        var finalSectionId = sectionId
        if finalSectionId == nil, let projectId, let name = createSectionName {
            finalSectionId = store.addSection(projectId, name)?.id
        }

        guard let created = store.addFeedbackTask(
            id: post.id,
            title: post.title,
            projectId: projectId,
            sectionId: finalSectionId,
            attachments: FeedbackBridgeCore.coreAttachments(for: post)
        ) else {
            return
        }

        await sync.saved()
        let committed = (try? await sync.database.pool.read { try LocalDatabase.hasIngestedFeedback(created.id, $0) }) ?? false
        guard committed else { return }

        if let naming = post.naming {
            try? FeedbackNamesStore.write(FeedbackPendingName(
                taskId: created.id,
                space: space.query,
                placeholder: created.title,
                suggestion: naming,
                queuedAt: Int64(clock.now.epochMilliseconds)
            ))
            hasPendingNames = true
        }
        try? FileManager.default.removeItem(at: folder)
        FileUploads.shared.kick()
        if fallbackToInbox {
            toasts.show("Saved feedback to Inbox (original project unavailable)")
        }
    }

    /// Triggers a single-flight pass over queued virgin feedback task renames after sync.
    func drainPendingNames() {
        guard hasRealSession, !Launch.offline else { return }
        if namesTask != nil {
            namesAgain = true
            return
        }
        namesTask = Task { @MainActor [weak self] in
            guard let self else { return }
            repeat {
                self.namesAgain = false
                await self.runNamePass()
            } while self.namesAgain
            self.namesTask = nil
        }
    }

    private func runNamePass() async {
        await sync.waitUntilReady()
        guard hasRealSession, !Launch.offline else { return }
        let entries = FeedbackNamesStore.all()
        guard !entries.isEmpty else {
            hasPendingNames = false
            return
        }

        for var entry in entries {
            let taskID = entry.taskId
            let nowMs = Int64(clock.now.epochMilliseconds)
            let currentTitle = store.task(taskID)?.title
            switch FeedbackBridgeCore.nextRenameAction(for: entry, currentTitle: currentTitle, nowMs: nowMs) {
            case .drop:
                FeedbackNamesStore.delete(taskID)
                continue
            case .wait:
                continue
            case .send:
                break
            }

            let acked = (try? await sync.database.pool.read { try LocalDatabase.isTaskAcked(taskID, $0) }) ?? false
            guard acked else { continue }

            do {
                _ = try await APIClient.send(
                    API.Endpoints.FeedbackName.self,
                    API.FeedbackNameInput(
                        taskId: taskID,
                        placeholder: entry.placeholder,
                        titleSuggestion: entry.suggestion
                    ),
                    query: ["space": entry.space]
                )
                entry.attempts += 1
                entry.lastAttemptAt = Int64(clock.now.epochMilliseconds)
                if entry.attempts >= FeedbackBridgeCore.maxRenameAttempts {
                    FeedbackNamesStore.delete(taskID)
                } else {
                    try? FeedbackNamesStore.write(entry)
                }
            } catch let APIFailure.status(code, _) where code == 400 || code == 403 {
                FeedbackNamesStore.delete(taskID)
            } catch {
                // Keep on 404 (race), 429, 503 (Gemini unset), 5xx, or offline without consuming attempts.
                entry.lastAttemptAt = Int64(clock.now.epochMilliseconds)
                try? FeedbackNamesStore.write(entry)
            }
        }
        hasPendingNames = !FeedbackNamesStore.all().isEmpty
    }

    private func quarantine(_ folder: URL, reason: String) {
        ErrorReport.log("Quarantined feedback inbox item", about: reason, error: CocoaError(.fileReadCorruptFile))
        guard let quarantine = Self.quarantineURL else { return }
        let manager = FileManager.default
        try? manager.createDirectory(at: quarantine, withIntermediateDirectories: true)
        let target = quarantine.appending(path: "\(folder.lastPathComponent)-\(Int(Date.now.timeIntervalSince1970))")
        try? manager.moveItem(at: folder, to: target)
    }

    private nonisolated static func hasValidIDs(_ post: FeedbackInboxPost) -> Bool {
        let ids = [post.id, post.image.id, post.report.id] + post.files.map(\.id)
        return ids.allSatisfy(FeedbackBridgeCore.isLowercaseUUID)
    }

    /// Resolves `relativePath` inside `folder`, rejecting symlinks and any path escaping `folder`.
    private nonisolated static func regularFile(inside folder: URL, relativePath: String) -> URL? {
        let resolvedFolder = folder.resolvingSymlinksInPath().standardizedFileURL.path
        let candidate = folder.appending(path: relativePath)
        guard let values = try? candidate.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
              values.isSymbolicLink != true,
              values.isRegularFile == true
        else { return nil }
        let resolvedCandidate = candidate.resolvingSymlinksInPath().standardizedFileURL.path
        guard resolvedCandidate.hasPrefix(resolvedFolder + "/") else { return nil }
        return candidate
    }

    /// Keeps `catalog.json` fresh and drains deferred inbox posts and virgin renames as state moves.
    struct Follow: ViewModifier {
        let bridge: FeedbackBridge
        let store: Store
        let sync: SyncClient
        let auth: Session

        func body(content: Content) -> some View {
            content
                .onChange(of: store.allProjects) {
                    bridge.scheduleCatalog()
                    bridge.drain()
                }
                .onChange(of: store.allSections) { bridge.scheduleCatalog() }
                .onChange(of: store.access) {
                    bridge.scheduleCatalog()
                    bridge.drain()
                }
                .onChange(of: store.people) { bridge.scheduleCatalog() }
                .onChange(of: store.tasks) {
                    if bridge.hasPendingNames { bridge.drainPendingNames() }
                }
                .onChange(of: auth.signedIn) {
                    bridge.publishCatalogNow()
                    if auth.signedIn {
                        bridge.drain()
                        bridge.drainPendingNames()
                    }
                }
                .onChange(of: sync.engine.head) {
                    bridge.drain()
                    bridge.drainPendingNames()
                }
                .onChange(of: sync.engine.snapshotRows) {
                    if sync.engine.snapshotRows == nil { bridge.drain() }
                }
                .onChange(of: sync.engine.pending) {
                    if sync.engine.pending == 0 { bridge.drainPendingNames() }
                }
                .onChange(of: sync.engine.lastSyncAt) {
                    bridge.drain()
                    bridge.drainPendingNames()
                }
                .onReceive(NotificationCenter.default.publisher(for: FeedbackBridgeCore.inboxChangedNotification)) { _ in
                    bridge.drain()
                }
                .task {
                    bridge.publishCatalogNow()
                    await bridge.drain().value
                    bridge.drainPendingNames()
                }
        }
    }
}

/// One atomic JSON file per queued virgin rename under `Application Support/procrastimate/feedback-names/`.
nonisolated enum FeedbackNamesStore {
    static var directory: URL {
        StoreLocation.directory.appending(path: "feedback-names", directoryHint: .isDirectory)
    }

    static func file(for taskID: String) -> URL {
        directory.appending(path: "\(taskID).json")
    }

    static func exists(_ taskID: String) -> Bool {
        FileManager.default.fileExists(atPath: file(for: taskID).path)
    }

    static func write(_ entry: FeedbackPendingName) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        try encoder.encode(entry).write(to: file(for: entry.taskId), options: .atomic)
    }

    static func delete(_ taskID: String) {
        try? FileManager.default.removeItem(at: file(for: taskID))
    }

    static func all() -> [FeedbackPendingName] {
        guard let urls = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else { return [] }
        return urls
            .filter { $0.pathExtension == "json" }
            .compactMap { url -> FeedbackPendingName? in
                guard let data = try? Data(contentsOf: url) else { return nil }
                return try? JSONDecoder().decode(FeedbackPendingName.self, from: data)
            }
            .sorted { ($0.queuedAt, $0.taskId) < ($1.queuedAt, $1.taskId) }
    }

    static func clearLocal() {
        try? FileManager.default.removeItem(at: directory)
    }
}
