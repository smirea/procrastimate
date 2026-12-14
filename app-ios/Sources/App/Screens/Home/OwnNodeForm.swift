import Core
import Feedback
import SwiftUI

/// The address of the node the user's agent set up. The account service asks that node who it serves before it
/// keeps the address, and moves the user's tasks there when they already had some.
struct OwnNodeForm: View {
    let action: String
    var done: () -> Void = {}

    @State private var address = ""

    var body: some View {
        let nodes = Nodes.shared
        VStack(alignment: .leading, spacing: 8) {
            Text("Your node’s address")
                .font(.footnote)
                .foregroundStyle(.muted)
            TextField("https://procrastimate-node.you.workers.dev", text: $address)
                .keyboardType(.URL)
                .textContentType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit { submit() }
                .padding(12)
                .background(.ink.opacity(0.05), in: .rect(cornerRadius: 16))
                .accessibilityLabel("Your node’s address")
            if let error = nodes.error {
                Text(error).font(.footnote).foregroundStyle(.toneOverdue)
            }
            Button(nodes.busy ? "Checking your node…" : action) { submit() }
                .buttonStyle(.borderedProminent)
                .disabled(nodes.busy || trimmed.isEmpty)
        }
        .feedback(self)
    }

    private var trimmed: String { address.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func submit() {
        guard !trimmed.isEmpty, !Nodes.shared.busy else { return }
        Task {
            if await Nodes.shared.choose(API.Home(kind: .own, url: trimmed)) { done() }
        }
    }
}
