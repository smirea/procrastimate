import Core
import Feedback
import Foundation
import SwiftUI

/// Feedback's entries that post with the session as it is when the post is made. GitHub Issue is only Stefan's: the
/// server says whether the signed-in account may file issues (`GET /api/feedback/github`). Everyone else gets Send to
/// Stefan, which files the post in his Feedback project (`POST /api/feedback/submit`): their own space has no project
/// he reads. Signups are his to open, which is how the app knows him.
enum FeedbackIssues {
    static let toStefan = "Send to Stefan"

    private struct SignedOut: LocalizedError {
        var errorDescription: String? { "Sign in to ProcrastiMate to send this." }
    }

    @MainActor
    static func refresh(signedIn: Bool) async {
        guard signedIn else {
            Feedback.webhooks = []
            return
        }
        async let github = try? APIClient.send(API.Endpoints.FeedbackGithub.self, NoInput())
        async let registration = try? APIClient.send(API.Endpoints.AuthRegistration.self, NoInput())
        guard let enabled = await github?.enabled, let owner = await registration?.allowed else { return }
        Feedback.webhooks = (owner ? [] : [entry(toStefan, "api/feedback/submit")]) + (enabled ? [webhook] : [])
    }

    @MainActor
    private static func entry(_ name: String, _ path: String, image: Image? = nil) -> FeedbackWebhook {
        FeedbackWebhook(
            name: name,
            url: AppEnvironment.apiURL.appending(path: path),
            image: image,
            headers: {
                guard let token = SessionToken.read() else { throw SignedOut() }
                return ["Authorization": "Bearer \(token)"]
            }
        )
    }

    @MainActor
    private static var webhook: FeedbackWebhook {
        entry("GitHub Issue", "api/feedback/issues", image: Feedback.githubIcon)
    }
}
