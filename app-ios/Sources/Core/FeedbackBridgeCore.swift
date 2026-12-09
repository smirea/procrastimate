import Foundation

/// Pure logic for the direct iOS Feedback <-> ProcrastiMate App Group bridge (`group.com.stefan.shared`).
/// Shared wire contract with `ProcrastimateBridge` in `smirea/feedback-engine`.
public struct FeedbackCatalog: Codable, Equatable, Sendable {
    public let version: Int
    public let accountId: String
    public let projects: [FeedbackCatalogProject]

    public init(version: Int = FeedbackBridgeCore.schemaVersion, accountId: String, projects: [FeedbackCatalogProject]) {
        self.version = version
        self.accountId = accountId
        self.projects = projects
    }
}

public struct FeedbackCatalogProject: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let icon: String?
    public let owner: FeedbackCatalogOwner?
    public let top: Bool?
    public let sections: [FeedbackCatalogSection]

    public init(id: String, name: String, icon: String?, owner: FeedbackCatalogOwner?, top: Bool?, sections: [FeedbackCatalogSection]) {
        self.id = id
        self.name = name
        self.icon = icon
        self.owner = owner
        self.top = top
        self.sections = sections
    }
}

public struct FeedbackCatalogSection: Codable, Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

public struct FeedbackCatalogOwner: Codable, Hashable, Sendable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

public struct FeedbackAttachmentRef: Codable, Hashable, Sendable {
    public let id: String
    public var width: Int?
    public var height: Int?
    public var name: String?
    public var type: String?
    public var bytes: Int?

    public init(id: String, width: Int? = nil, height: Int? = nil, name: String? = nil, type: String? = nil, bytes: Int? = nil) {
        self.id = id
        self.width = width
        self.height = height
        self.name = name
        self.type = type
        self.bytes = bytes
    }
}

public struct FeedbackPlace: Codable, Hashable, Sendable {
    public var projectId: String
    public var sectionId: String?
    public var sectionName: String?
    public var space: String?

    public init(projectId: String, sectionId: String? = nil, sectionName: String? = nil, space: String? = nil) {
        self.projectId = projectId
        self.sectionId = sectionId
        self.sectionName = sectionName
        self.space = space
    }
}

public struct FeedbackInboxPost: Codable, Equatable, Sendable {
    public let version: Int
    public let id: String
    public let accountId: String
    public let title: String
    public let naming: API.TitleSuggestion?
    public let place: FeedbackPlace
    public let image: FeedbackAttachmentRef
    public let report: FeedbackAttachmentRef
    public let files: [FeedbackAttachmentRef]
    public let createdAt: Int64

    public init(
        version: Int = FeedbackBridgeCore.schemaVersion,
        id: String,
        accountId: String,
        title: String,
        naming: API.TitleSuggestion?,
        place: FeedbackPlace,
        image: FeedbackAttachmentRef,
        report: FeedbackAttachmentRef,
        files: [FeedbackAttachmentRef],
        createdAt: Int64
    ) {
        self.version = version
        self.id = id
        self.accountId = accountId
        self.title = title
        self.naming = naming
        self.place = place
        self.image = image
        self.report = report
        self.files = files
        self.createdAt = createdAt
    }
}

public struct FeedbackPendingName: Codable, Equatable, Sendable {
    public let taskId: String
    public let space: String?
    public let placeholder: String
    public let suggestion: API.TitleSuggestion
    public let queuedAt: Int64
    public var attempts: Int
    public var lastAttemptAt: Int64?

    public init(
        taskId: String,
        space: String?,
        placeholder: String,
        suggestion: API.TitleSuggestion,
        queuedAt: Int64,
        attempts: Int = 0,
        lastAttemptAt: Int64? = nil
    ) {
        self.taskId = taskId
        self.space = space
        self.placeholder = placeholder
        self.suggestion = suggestion
        self.queuedAt = queuedAt
        self.attempts = attempts
        self.lastAttemptAt = lastAttemptAt
    }
}

public enum FeedbackBridgeCore {
    public static let appGroup = "group.com.stefan.shared"
    public static let directoryName = "procrastimate-feedback"
    public static let schemaVersion = 1
    public static let inboxChangedNotification = Notification.Name("feedback.procrastimate.inboxChanged")

    public static let maxRenameAttempts = 3
    public static let renameCooldownMs: Int64 = 60_000
    public static let renameMaxAgeMs: Int64 = 7 * 24 * 60 * 60 * 1000

    public static func isLowercaseUUID(_ value: String) -> Bool {
        guard let parsed = UUID(uuidString: value) else { return false }
        return parsed.uuidString.lowercased() == value
    }

    public enum IngestDecision: Equatable, Sendable {
        case deferWait
        case file(space: SpaceKey, projectId: String?, sectionId: String?, createSectionName: String?, fallbackToInbox: Bool)
    }

    public enum RenameAction: Equatable, Sendable {
        case drop
        case wait
        case send
    }

    /// Mirrors `server/src/feedback-projects.ts`: own projects in order, then edit-shared projects
    /// (whole or by editable sections with `top: false`), never view-only shares.
    @MainActor
    public static func buildCatalog(from store: Store) -> FeedbackCatalog {
        var result: [FeedbackCatalogProject] = store.projects.map { project in
            FeedbackCatalogProject(
                id: project.id,
                name: project.name,
                icon: project.icon?.rawValue,
                owner: nil,
                top: true,
                sections: store.sections(of: project.id).map { FeedbackCatalogSection(id: $0.id, name: $0.name) }
            )
        }
        for shared in store.sharedSpaces {
            let owner = FeedbackCatalogOwner(id: shared.owner.id, name: shared.owner.name)
            for project in StoreRules.projectsInOrder(shared.data.projects) {
                guard store.canAdd(to: .project(id: project.id)) else { continue }
                let only = Screens.sectionsOnly(project.id, store.addSpace(of: .project(id: project.id)))
                let top = only == nil
                let sections = StoreRules.sectionsOf(shared.data.sections, project.id)
                    .filter { only?.contains($0.id) ?? true }
                    .map { FeedbackCatalogSection(id: $0.id, name: $0.name) }
                if top || !sections.isEmpty {
                    result.append(FeedbackCatalogProject(id: project.id, name: project.name, icon: project.icon?.rawValue, owner: owner, top: top, sections: sections))
                }
            }
        }
        return FeedbackCatalog(version: schemaVersion, accountId: store.me, projects: result)
    }

    /// Resolves where an inbox post lands in the current store BEFORE attachments are staged.
    /// Defers if the project or its edit permissions are missing while a snapshot/initial sync has not settled.
    @MainActor
    public static func resolveDestination(for post: FeedbackInboxPost, in store: Store, quiescent: Bool) -> IngestDecision {
        let projectId = post.place.projectId
        guard let project = store.project(projectId),
              let space = store.space(ofProject: project.id),
              store.canAdd(to: .project(id: project.id))
        else {
            return quiescent
                ? .file(space: .own, projectId: nil, sectionId: nil, createSectionName: nil, fallbackToInbox: true)
                : .deferWait
        }

        let trimmedName = post.place.sectionName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let lower = { (value: String) in value.lowercased() }

        switch space {
        case .own:
            let sections = store.sections(of: project.id)
            if let wantedId = post.place.sectionId, sections.contains(where: { $0.id == wantedId }) {
                return .file(space: .own, projectId: project.id, sectionId: wantedId, createSectionName: nil, fallbackToInbox: false)
            }
            if !trimmedName.isEmpty {
                if let match = sections.first(where: { lower($0.name) == lower(trimmedName) }) {
                    return .file(space: .own, projectId: project.id, sectionId: match.id, createSectionName: nil, fallbackToInbox: false)
                }
                return .file(space: .own, projectId: project.id, sectionId: nil, createSectionName: trimmedName, fallbackToInbox: false)
            }
            return .file(space: .own, projectId: project.id, sectionId: nil, createSectionName: nil, fallbackToInbox: false)

        case .shared:
            let only = Screens.sectionsOnly(project.id, store.addSpace(of: .project(id: project.id)))
            let editableSections = store.sections(of: project.id).filter { only?.contains($0.id) ?? true }
            if let wantedId = post.place.sectionId, editableSections.contains(where: { $0.id == wantedId }) {
                return .file(space: space, projectId: project.id, sectionId: wantedId, createSectionName: nil, fallbackToInbox: false)
            }
            if !trimmedName.isEmpty, let match = editableSections.first(where: { lower($0.name) == lower(trimmedName) }) {
                return .file(space: space, projectId: project.id, sectionId: match.id, createSectionName: nil, fallbackToInbox: false)
            }
            if only == nil {
                return .file(space: space, projectId: project.id, sectionId: nil, createSectionName: nil, fallbackToInbox: false)
            }
            if editableSections.count == 1 {
                return .file(space: space, projectId: project.id, sectionId: editableSections[0].id, createSectionName: nil, fallbackToInbox: false)
            }
            return quiescent
                ? .file(space: .own, projectId: nil, sectionId: nil, createSectionName: nil, fallbackToInbox: true)
                : .deferWait
        }
    }

    /// Converts an inbox post's image, report, and extra app files into Core `Attachment` values.
    public static func coreAttachments(for post: FeedbackInboxPost) -> [Attachment] {
        var result: [Attachment] = []
        if let width = post.image.width, let height = post.image.height, width > 0, height > 0 {
            result.append(.image(ImageRef(id: post.image.id, width: width, height: height)))
        }
        for ref in [post.report] + post.files {
            result.append(.file(fileRef(ref)))
        }
        return result
    }

    public static func fileRef(_ ref: FeedbackAttachmentRef) -> FileRef {
        var name = (ref.name ?? "").isEmpty ? "file" : ref.name!
        while name.utf16.count > 255 { name.removeLast() }
        return FileRef(
            id: ref.id,
            name: name,
            type: ref.type ?? "application/octet-stream",
            bytes: max(0, ref.bytes ?? 0)
        )
    }

    /// Decides whether a queued virgin-rename entry should be dropped, throttled, or sent.
    public static func nextRenameAction(for entry: FeedbackPendingName, currentTitle: String?, nowMs: Int64) -> RenameAction {
        guard let currentTitle, currentTitle == entry.placeholder else { return .drop }
        if nowMs - entry.queuedAt > renameMaxAgeMs || entry.attempts >= maxRenameAttempts { return .drop }
        if let last = entry.lastAttemptAt, nowMs - last < renameCooldownMs { return .wait }
        return .send
    }
}
