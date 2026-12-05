import Core
import Feedback
import SwiftUI
import UIKit

/// Settings' "Your data": where the user's tasks live, the way to move them, the export, and whose shared spaces
/// this account follows.
struct DataHomeSection: View {
    @Environment(Toasts.self) private var toasts
    @Environment(\.clock) private var clock

    private enum Open: Hashable { case move, update, back, forget, leave(String) }

    @State private var open: Open?
    @State private var working = false

    var body: some View {
        let nodes = Nodes.shared
        if let home = nodes.sources?.home {
            Section("Your data") {
                if home.kind == .hosted {
                    note("Your tasks live with ProcrastiMate, on Stefan’s Cloudflare.", systemImage: "person.3")
                    toggle("Move to your own Cloudflare", systemImage: "icloud.and.arrow.up", .move)
                    if open == .move {
                        panel {
                            detail("Free on Cloudflare, and only you can read it. Paste this into your AI agent, then give its address here. Everything you have moves over.")
                            NodePrompt(kind: .setup, label: "Copy the setup prompt")
                            OwnNodeForm(action: "Move my tasks there") {
                                open = nil
                                toasts.show("Your tasks moved to your node")
                            }
                        }
                    }
                } else {
                    note(
                        "Your tasks live on your own Cloudflare, at \(home.url.flatMap { URL(string: $0)?.host() } ?? "your node").",
                        systemImage: "icloud.and.arrow.up"
                    )
                    if nodes.behind {
                        panel {
                            SwiftUI.Label("Your node needs an update", systemImage: "arrow.triangle.2.circlepath")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.ink)
                            detail("This app is newer than your node, so some changes will not save until it catches up. Paste this into your AI agent. It takes a minute and nothing is lost.")
                            NodePrompt(kind: .update, label: "Copy the update prompt")
                        }
                    } else {
                        toggle("Update your node", systemImage: "arrow.triangle.2.circlepath", .update)
                        if open == .update {
                            panel {
                                detail("Your node has everything this app needs. To take the newest fixes anyway, paste this into your AI agent.")
                                NodePrompt(kind: .update, label: "Copy the update prompt")
                            }
                        }
                    }
                    toggle("Move back to ProcrastiMate", systemImage: "person.3", .back)
                    if open == .back {
                        confirm(
                            "Move everything back to ProcrastiMate’s servers? Your node keeps its copy until you delete it.",
                            action: working ? "Moving…" : "Move back"
                        ) {
                            await run("Your tasks moved back", failed: "Could not move your tasks") {
                                await nodes.choose(API.Home(kind: .hosted, url: nil))
                            }
                        }
                    }
                    if nodes.sources?.leftover == true {
                        toggle("Delete the copy ProcrastiMate holds", systemImage: "trash", .forget, role: .destructive)
                        if open == .forget {
                            confirm(
                                "ProcrastiMate still has the copy from before you moved. Delete it, with its backups and attachments? Your node is not touched.",
                                action: "Delete the copy", role: .destructive
                            ) {
                                await run("The old copy is gone", failed: "Could not delete the copy") { await nodes.forgetHosted() }
                            }
                        }
                    }
                }

                Button("Download everything", systemImage: "square.and.arrow.down") {
                    Task {
                        working = true
                        let file = await nodes.export(day: clock.today)
                        working = false
                        if let file { share(file) } else { toasts.show("Could not download your data") }
                    }
                }
                .disabled(working)
            }
            .animation(.snappy, value: open)
            .animation(.snappy, value: nodes.behind)
            .feedback(self)

            if !nodes.sharers.isEmpty {
                Section("Shared with you") {
                    ForEach(nodes.sharers, id: \.id) { sharer in
                        HStack {
                            Text(sharer.name).foregroundStyle(.ink)
                            Spacer()
                            Button("Leave", systemImage: "rectangle.portrait.and.arrow.right") {
                                open = open == .leave(sharer.id) ? nil : .leave(sharer.id)
                            }
                            .labelStyle(.titleAndIcon)
                            .font(.subheadline)
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Leave what \(sharer.name) shares")
                        }
                        if open == .leave(sharer.id) {
                            confirm(
                                "Stop seeing everything \(sharer.name) shares with you? They can share it again.",
                                action: "Leave", role: .destructive
                            ) {
                                await run("You left what \(sharer.name) shared", failed: "Could not leave") {
                                    await nodes.leave(sharer.id)
                                }
                            }
                        }
                    }
                }
                .animation(.snappy, value: open)
            }
        }
    }

    private func run(_ done: String, failed: String, _ action: () async -> Bool) async {
        guard !working else { return }
        working = true
        let ok = await action()
        working = false
        if ok { open = nil }
        toasts.show(ok ? done : Nodes.shared.error ?? failed)
    }

    private func note(_ text: String, systemImage: String) -> some View {
        SwiftUI.Label(text, systemImage: systemImage)
            .font(.subheadline)
            .foregroundStyle(.muted)
    }

    private func detail(_ text: String) -> some View {
        Text(text).font(.subheadline).foregroundStyle(.muted)
    }

    private func toggle(_ title: String, systemImage: String, _ target: Open, role: ButtonRole? = nil) -> some View {
        Button(title, systemImage: systemImage, role: role) {
            Nodes.shared.error = nil
            open = open == target ? nil : target
        }
    }

    private func panel(@ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 10) { content() }
            .padding(.vertical, 4)
            .transition(.opacity.combined(with: .move(edge: .top)))
    }

    private func confirm(
        _ question: String, action: String, role: ButtonRole? = nil, _ confirmed: @escaping () async -> Void
    ) -> some View {
        panel {
            Text(question).font(.subheadline).foregroundStyle(.ink)
            HStack(spacing: 8) {
                Button(action, role: role) { Task { await confirmed() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(working)
                Button("Cancel") { open = nil }
                    .buttonStyle(.bordered)
            }
        }
    }
}

/// The system share sheet for one file, which is how a download leaves the app. UIKit presents it from whatever is on
/// top, as the image viewer does: wrapped in a SwiftUI sheet it closed Settings along with itself.
@MainActor
private func share(_ file: URL) {
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
    let roots = windows.sorted { $0.windowLevel > $1.windowLevel }.compactMap(\.rootViewController)
    guard var top = roots.first(where: { $0.presentedViewController != nil }) ?? roots.first else { return }
    while let presented = top.presentedViewController { top = presented }
    let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
    sheet.popoverPresentationController?.sourceView = top.view
    top.present(sheet, animated: true)
}
