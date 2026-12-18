import AuthenticationServices
import STFAuth
import Feedback
import SwiftUI

struct SignInView: View {
    @Environment(Session.self) private var session
    @Environment(SyncClient.self) private var sync
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession

    @State private var name = "Mina Park"
    @State private var busy = false

    @State private var height: CGFloat = 0

    var body: some View {
        // The logo yields first when the keyboard or landscape leaves too little height, and the form scrolls after that.
        ScrollView {
            VStack(spacing: 20) {
                if height > 640 {
                    Image("Logo")
                        .resizable()
                        .frame(width: 160, height: 160)
                        .padding(.bottom, -12)
                        .accessibilityHidden(true)
                        .transition(.opacity.combined(with: .scale(scale: 0.9)))
                }
                form
            }
            .padding(24)
            .frame(maxWidth: .infinity, minHeight: height)
        }
        .scrollBounceBehavior(.basedOnSize)
        .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { height = $0 }
        .animation(.snappy(duration: 0.2), value: height > 640)
        .task { await session.loadMethods() }
        .feedback(self)
    }

    private var form: some View {
        VStack(spacing: 16) {
            Text("ProcrastiMate")
                .font(.title2.weight(.semibold))
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
            if session.methods.local {
                TextField("Local name", text: $name)
                    .textContentType(.name)
                    .padding(12)
                    .background(.ink.opacity(0.05), in: .rect(cornerRadius: 16))
                    .onSubmit { Task { await submit() } }
            }
            if session.methods != .none {
                Button(busy ? "Signing in…" : session.methods.local ? "Continue locally" : "Continue with Auth") {
                    Task { await submit() }
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(busy || (session.methods.local && name.trimmingCharacters(in: .whitespaces).isEmpty))
            } else if session.error != nil {
                Button("Try again") { Task { await session.loadMethods() } }
            } else {
                ProgressView()
            }
            if let error = session.error {
                ErrorText(report: error).font(.footnote)
            }
        }
        .padding(24)
        .frame(maxWidth: 420)
        .glassEffect(.regular, in: .rect(cornerRadius: 28))
    }

    private func submit() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        session.error = nil
        if session.methods.local {
            await session.signInLocally(name: name)
        } else {
            do {
                let grant = try await STFAuth.signIn(
                    clientID: "procrastimate-ios", scheme: "com.stefan.procrastimate",
                    session: webAuthenticationSession,
                    issuer: session.methods.localSso ? "http://127.0.0.1:6210/api/auth" : "https://auth.stf.lol/api/auth"
                )
                await session.signIn(grant: grant.fields)
            } catch is CancellationError {
                return
            } catch {
                session.error = ErrorReport("Could not sign in", error: error)
            }
        }
        if session.signedIn { sync.start() }
    }
}
