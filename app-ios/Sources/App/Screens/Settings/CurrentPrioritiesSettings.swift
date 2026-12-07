import Core
import Feedback
import SwiftUI

struct CurrentPrioritiesSettingsLink: View {
    @Environment(Store.self) private var store
    @Environment(\.today) private var today

    var body: some View {
        let active = CurrentPriorities.active(store.labels, today: today)
        NavigationLink {
            CurrentPrioritiesSettings()
        } label: {
            LabeledContent {
                Text(active.isEmpty ? "Off" : "\(active.count) of \(CurrentPriorities.maxActive)")
                    .monospacedDigit()
            } label: {
                SwiftUI.Label("Current priorities", systemImage: "flame")
            }
        }
        .accessibilityIdentifier("settings-current-priorities")
    }
}

private struct CurrentPrioritiesSettings: View {
    @Environment(Store.self) private var store
    @Environment(\.today) private var today
    @State private var editor: PriorityEditorSheet.Mode?

    var body: some View {
        let active = CurrentPriorities.active(store.labels, today: today)
        let ended = CurrentPriorities.ended(store.labels, today: today)
        let canAdd = active.count < CurrentPriorities.maxActive

        List {
            Section {
                ForEach(active) { item in
                    Button {
                        editor = .edit(item)
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "flame.fill")
                                .foregroundStyle(item.color.tone)
                                .frame(width: 22)
                            Text(item.name)
                                .foregroundStyle(.ink)
                                .lineLimit(1)
                            Spacer(minLength: 8)
                            if let priority = item.priority {
                                Text(CurrentPriorities.formatCountdown(priority, today: today))
                                    .font(.subheadline)
                                    .foregroundStyle(.faint)
                                    .monospacedDigit()
                                    .lineLimit(1)
                                    .layoutPriority(1)
                            }
                        }
                    }
                    .swipeActions(edge: .trailing) {
                        Button("Remove", role: .destructive) {
                            withAnimation(.snappy) { store.removeCurrentPriority(item.id) }
                        }
                    }
                    .accessibilityIdentifier("settings-priority-\(item.name)")
                }

                if canAdd {
                    Button("Add priority", systemImage: "plus") {
                        editor = .add
                    }
                    .accessibilityIdentifier("settings-add-priority")
                }
            } header: {
                Text(active.isEmpty ? "Active" : "Active (\(active.count) of \(CurrentPriorities.maxActive))")
            } footer: {
                Text("Add up to \(CurrentPriorities.maxActive) time-boxed priorities (up to \(CurrentPriorities.maxWords) words each). They appear in Browse only while active.")
            }

            if !ended.isEmpty {
                Section("Ended") {
                    ForEach(ended) { item in
                        Button {
                            editor = .edit(item)
                        } label: {
                            HStack(spacing: 12) {
                                Text(item.name)
                                    .foregroundStyle(.muted)
                                    .lineLimit(1)
                                Spacer(minLength: 8)
                                if let priority = item.priority {
                                    Text(CurrentPriorities.formatCountdown(priority, today: today))
                                        .font(.subheadline)
                                        .foregroundStyle(.faint)
                                        .monospacedDigit()
                                }
                            }
                        }
                        .swipeActions(edge: .trailing) {
                            Button("Dismiss", role: .destructive) {
                                withAnimation(.snappy) { store.removeCurrentPriority(item.id) }
                            }
                            if canAdd, let days = item.priority?.days {
                                Button("Restart") {
                                    _ = withAnimation(.snappy) { store.setCurrentPriority(item.name, days: days, today: today) }
                                }
                                .tint(.accent)
                            }
                        }
                    }
                }
            }
        }
        .animation(.snappy, value: active.map(\.id))
        .animation(.snappy, value: ended.map(\.id))
        .navigationTitle("Current priorities")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editor) { mode in
            PriorityEditorSheet(mode: mode, today: today)
        }
        .feedback(self)
    }
}
