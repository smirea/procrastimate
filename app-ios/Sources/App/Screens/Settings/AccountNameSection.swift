import Core
import Feedback
import SwiftUI

/// The name the people the user shares with see on their tasks and comments. Sign-up guesses it from the email.
struct AccountNameSection: View {
    @Environment(Session.self) private var session
    @Environment(Store.self) private var store
    @Environment(Toasts.self) private var toasts

    @State private var draft: String?
    @State private var saving = false
    @FocusState private var focused: Bool

    var body: some View {
        if let name = session.name {
            Section("Your name") {
                TextField("Your name", text: Binding(get: { draft ?? name }, set: { draft = $0 }))
                    .textContentType(.name)
                    .submitLabel(.done)
                    .focused($focused)
                    .disabled(saving)
                    .onSubmit { focused = false }
                    .onChange(of: focused) { _, now in
                        if !now { Task { await save() } }
                    }
                    .accessibilityIdentifier("Your name")
            }
            .feedback(self)
        }
    }

    private func save() async {
        let name = String((draft ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        draft = nil
        guard !name.isEmpty, name != session.name, !saving, let id = Session.userID else { return }
        saving = true
        let ok = await session.rename(name)
        saving = false
        guard ok else {
            toasts.show("Could not change your name")
            return
        }
        store.rememberPeople([Person(id: id, name: name, kind: .human, ownerId: nil)])
        await Nodes.shared.renamed()
    }
}
