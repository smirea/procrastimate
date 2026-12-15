import Core

/// Every sheet. Only one shows at a time: presenting another replaces it, as on the web.
enum Sheet: Identifiable, Hashable {
    case quickAdd(QuickAddDefaults)
    /// The fullscreen voice capture. It opens listening and saves into the list quick add would have.
    case ramble(QuickAddDefaults)
    case details(taskID: String)
    case settings
    /// A public share link's read-only page.
    case sharedLink(token: String)

    var id: Self { self }

    var detailsTaskID: String? {
        if case let .details(taskID) = self { taskID } else { nil }
    }

    var keepsWhenSignedOut: Bool {
        if case .sharedLink = self { true } else { false }
    }
}

typealias QuickAddDefaults = QuickAddDraft.Defaults
