import Core
import Foundation
import Observation

extension API.AuthMethods {
    /// Until the server answers, no sign-in button shows.
    static let none = Self(local: false, localSso: false, email: false, google: false, apple: false, googleIosClientId: nil, appleNative: false)
}

/// The signed-in user. A Keychain token means the app opens offline; a rejected token returns to sign-in.
@MainActor @Observable
final class Session {
    static let ownerKey = "procrastimate-owner"
    /// The owner's email and name, kept beside the id so an offline launch names them in Sentry.
    static let ownerEmailKey = "procrastimate-owner-email"
    static let ownerNameKey = "procrastimate-owner-name"

    private let sync: SyncClient
    var signedIn: Bool
    var error: ErrorReport?
    var methods = API.AuthMethods.none
    var profile: API.AuthProfile?

    @ObservationIgnored private var profileRequest = 0

    func refreshProfile() async {
        guard let owner = SessionToken.user(), signedIn, !owner.hasPrefix("local-") else { return }
        profileRequest += 1
        let request = profileRequest
        guard let fresh = try? await APIClient.send(API.Endpoints.AuthProfile.self, NoInput()),
              fresh.id == owner, request == profileRequest, SessionToken.user() == owner, !Task.isCancelled else { return }
        profile = fresh
        sync.store.rememberPeople([Person(id: owner, name: fresh.name, kind: .human)])
        UserDefaults.standard.set(fresh.name, forKey: Self.ownerNameKey)
        Telemetry.signedIn(owner, email: UserDefaults.standard.string(forKey: Self.ownerEmailKey), name: fresh.name)
    }

    init(sync: SyncClient) {
        self.sync = sync
        let token = SessionToken.read()
        signedIn = token != nil || Launch.signedIn
        // The session check that confirms the user needs the network, so an offline launch names them from the last one.
        let defaults = UserDefaults.standard
        if token != nil, let owner = defaults.string(forKey: Self.ownerKey) {
            Telemetry.signedIn(
                owner, email: defaults.string(forKey: Self.ownerEmailKey), name: defaults.string(forKey: Self.ownerNameKey)
            )
        }
    }

    func start() async {
        // At launch too, so the shared item names the server this build talks to.
        if let token = SessionToken.read() { SharedSession.write(token: token) }
        await refresh()
    }

    /// The sync token route is the session check: a 401 signs out, and any other failure, offline above all, keeps the
    /// Keychain token.
    func refresh() async {
        guard let token = SessionToken.read() else {
            signedIn = Launch.signedIn
            return
        }
        signedIn = true
        let response: API.SyncToken
        do {
            response = try await APIClient.send(API.Endpoints.SyncToken.self, NoInput(), token: token)
        } catch let failure as APIFailure where failure.isUnauthorized {
            end()
            return
        } catch {
            return
        }
        await adopt(response.user.id, email: response.user.email, name: response.user.name)
    }

    func end() {
        profile = nil
        SessionToken.clear()
        FeedbackBridge.deleteCatalog()
        sync.disconnect()
        signedIn = Launch.signedIn
    }

    /// Remembers who the local database belongs to. Anyone else starts from an empty one that sync fills, so nothing
    /// of the previous user's uploads into the new account.
    func adopt(_ id: String, email: String?, name: String?) async {
        if profile?.id != id { profile = nil }
        await sync.adopt(id)
        SessionToken.remember(user: id)
        UserDefaults.standard.set(id, forKey: Self.ownerKey)
        UserDefaults.standard.set(email, forKey: Self.ownerEmailKey)
        UserDefaults.standard.set(name, forKey: Self.ownerNameKey)
        Telemetry.signedIn(id, email: email, name: name)
        signedIn = true
        error = nil
        Task { await refreshProfile() }
    }

    /// Only the sign-in screen shows them, so a signed-in launch never asks.
    func loadMethods() async {
        do {
            methods = try await APIClient.send(API.Endpoints.AuthMethods.self, NoInput(), token: nil)
        } catch {
            let report = ErrorReport("Could not reach the server", error: error)
            if !signedIn { self.error = report }
        }
    }

    func signInLocally(name: String) async {
        await submit(path: "api/auth/stf/local", body: ["name": name])
    }

    func signIn(grant: [String: String]) async {
        await submit(path: "api/auth/stf/ios", body: grant)
    }

    private func submit(path: String, body: [String: Any]) async {
        error = nil
        var request = URLRequest(url: AppEnvironment.apiURL.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await APIClient.session.data(for: request)
        } catch {
            self.error = ErrorReport("Could not sign in", detail: "POST \(path): \(String(reflecting: error))")
            return
        }
        guard let http = response as? HTTPURLResponse else {
            self.error = ErrorReport("Could not sign in", detail: "POST \(path): not an HTTP response")
            return
        }
        let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard http.statusCode == 200, let object else {
            let refusal = object?["code"] as? String == "REGISTRATION_CLOSED" ? object?["message"] as? String : nil
            self.error = ErrorReport(
                refusal ?? "Sign-in didn’t finish. Try again.",
                detail: "POST \(path) → \(http.statusCode)"
            )
            return
        }
        let header = http.value(forHTTPHeaderField: "set-auth-token")
        let token = header ?? object["token"] as? String
        guard let token, !token.isEmpty else {
            self.error = ErrorReport("Could not sign in", detail: "POST \(path): no set-auth-token header or token")
            return
        }
        SessionToken.write(token)
        if let user = object["user"] as? [String: Any], let id = user["id"] as? String {
            await adopt(id, email: user["email"] as? String, name: user["name"] as? String)
        } else {
            signedIn = true
            await refresh()
        }
    }
}

extension Session {
    /// Whose local database this is. After a reinstall `UserDefaults` is empty and so is the database, which then
    /// belongs to the user the Keychain token names.
    static var userID: String? { UserDefaults.standard.string(forKey: ownerKey) ?? SessionToken.user() }
}
