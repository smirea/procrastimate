import Core
import Feedback
import SwiftUI
import UIKit

/// The prompt the user pastes into their AI agent to set up or update their node: copied, sent to the computer the
/// agent runs on, or read first.
struct NodePrompt: View {
    enum Kind { case setup, update }

    let kind: Kind
    let label: String

    @State private var copied = false
    @State private var shown = false

    private var prompt: String? {
        let prompts = Nodes.shared.prompts
        return kind == .setup ? prompts?.setup : prompts?.update
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Button(copied ? "Copied" : label, systemImage: copied ? "checkmark" : "doc.on.doc") { copy() }
                    .buttonStyle(.borderedProminent)
                    .labelStyle(.titleAndIcon)
                    .lineLimit(1)
                    .fixedSize()
                    .contentTransition(.symbolEffect(.replace))
                if let prompt {
                    ShareLink(item: prompt) { SwiftUI.Label("Send the prompt", systemImage: "square.and.arrow.up") }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.bordered)
                }
                Button(shown ? "Hide it" : "Read it") { withAnimation(.snappy) { shown.toggle() } }
                    .buttonStyle(.borderless)
                    .lineLimit(1)
                    .fixedSize()
            }
            .font(.subheadline.weight(.medium))
            .disabled(prompt == nil)
            if shown, let prompt {
                ScrollView {
                    Text(prompt)
                        .font(.caption.monospaced())
                        .foregroundStyle(.ink)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                }
                .frame(maxHeight: 220)
                .background(.ink.opacity(0.05), in: .rect(cornerRadius: 12))
                .accessibilityLabel("Prompt")
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .task { await Nodes.shared.loadPrompts() }
        .sensoryFeedback(.success, trigger: copied) { _, now in now }
        .feedback(self)
    }

    private func copy() {
        guard let prompt else { return }
        UIPasteboard.general.string = prompt
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
}
