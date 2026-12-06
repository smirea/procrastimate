import Core
import Feedback
import SwiftUI

/// What a new account sees before anything else: where its tasks should live. The account is on the service either
/// way; the choice is the node, and Settings moves it later.
struct ChooseHomeView: View {
    private enum Step { case pick, shared, own }

    @Environment(SyncClient.self) private var sync
    @State private var step = Step.pick

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                switch step {
                case .pick: pick
                case .shared: shared
                case .own: own
                }
            }
            .padding(24)
            .frame(maxWidth: 460)
            .glassEffect(.regular, in: .rect(cornerRadius: 28))
            .padding(16)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .defaultScrollAnchor(.center)
        .animation(.snappy(duration: 0.25), value: step)
        .feedback(self)
    }

    @ViewBuilder private var pick: some View {
        heading(
            "Where should your tasks live?",
            "Your account is here either way. This is about the tasks themselves, and you can move them later."
        )
        choice(
            "Keep them with ProcrastiMate", systemImage: "person.3",
            facts: [
                "Nothing to set up. You are in right away.",
                "Your tasks sit on Stefan’s Cloudflare account, so he could read them.",
                "Sharing, sync, and updates all just work.",
            ]
        ) { step = .shared }
        choice(
            "Keep them on your own Cloudflare", systemImage: "icloud.and.arrow.up",
            facts: [
                "Your tasks live in an account only you control. Nobody else can read them.",
                "It all runs on Cloudflare’s free plan.",
                "About five minutes: you paste one prompt into your AI agent and it does the setup.",
                "Updates are another pasted prompt, when the app tells you there is one.",
            ]
        ) { step = .own }
        Button("Sign out") { sync.signOut() }
            .font(.footnote)
            .foregroundStyle(.muted)
            .frame(maxWidth: .infinity)
    }

    @ViewBuilder private var shared: some View {
        back
        heading(
            "Keep them with ProcrastiMate",
            "You can move to your own Cloudflare whenever you like, in Settings under “Your data”. Everything moves with you. This is the prompt that does it, if you want a look now:"
        )
        NodePrompt(kind: .setup, label: "Copy the setup prompt")
        if let error = Nodes.shared.error {
            Text(error).font(.footnote).foregroundStyle(.toneOverdue)
        }
        Button(Nodes.shared.busy ? "Setting up…" : "Continue") {
            Task { _ = await Nodes.shared.choose(API.Home(kind: .hosted, url: nil)) }
        }
        .buttonStyle(.borderedProminent)
        .disabled(Nodes.shared.busy)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private var own: some View {
        back
        heading(
            "Your own Cloudflare",
            "Paste this into an AI agent that can run commands on your computer, such as Claude Code or Codex. It sets up your node and gives you its address."
        )
        NodePrompt(kind: .setup, label: "Copy the setup prompt")
        OwnNodeForm(action: "Use this node")
    }

    private var back: some View {
        Button("Back", systemImage: "chevron.left") {
            Nodes.shared.error = nil
            step = .pick
        }
        .font(.subheadline)
        .foregroundStyle(.muted)
    }

    private func heading(_ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.title2.weight(.semibold)).foregroundStyle(.ink)
            Text(detail).font(.subheadline).foregroundStyle(.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .transition(.opacity)
    }

    private func choice(_ title: String, systemImage: String, facts: [String], pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            VStack(alignment: .leading, spacing: 8) {
                SwiftUI.Label {
                    Text(title).font(.headline).foregroundStyle(.ink)
                } icon: {
                    Image(systemName: systemImage).foregroundStyle(.accent)
                }
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(facts, id: \.self) { fact in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Circle().fill(.muted.opacity(0.6)).frame(width: 4, height: 4).offset(y: -3)
                            Text(fact).font(.subheadline).foregroundStyle(.muted).multilineTextAlignment(.leading)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(.ink.opacity(0.05), in: .rect(cornerRadius: 20))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }
}
