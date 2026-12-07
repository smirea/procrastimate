import Core
import Feedback
import SwiftUI

/// The labels chip and its popover, which stays open while labels are toggled or created, unlike a `Menu`.
struct LabelsChip: View {
    @Environment(Store.self) private var store
    @Environment(\.today) private var today
    let labelIds: [String]
    /// Bumped to open the picker from outside, as quick add's `+` menu does.
    var openTrigger = 0
    let onChange: ([String]) -> Void

    var body: some View {
        let chosen = labelIds.compactMap(store.label)
        let names = chosen.map(\.name).joined(separator: ", ")
        PickerChip(label: chosen.isEmpty ? "Add labels" : "Labels \(names)", openTrigger: openTrigger) {
            Chip(
                systemImage: chosen.first?.systemImage(filled: true, on: today) ?? "tag",
                text: chosen.isEmpty ? "Labels" : names,
                tone: chosen.isEmpty ? .muted : .ink,
                iconTone: chosen.first?.color.tone ?? .toneLabel
            )
            .frame(maxWidth: 260, alignment: .leading)
        } content: { _ in
            LabelsPopover(labelIds: labelIds, onChange: onChange)
        }
    }
}

private struct LabelsPopover: View {
    @Environment(Store.self) private var store
    @Environment(\.space) private var space
    @Environment(\.today) private var today
    let labelIds: [String]
    let onChange: ([String]) -> Void

    @State private var query = ""

    var body: some View {
        let data = store.data(in: space)
        let options = NameSearch.suggest(data.labels, NameSearch.lastUsed(data.tasks, NameSearch.labelIdsOf), query)
            .filter { if case .create = $0 { space == .own } else { true } }
        VStack(alignment: .leading, spacing: 0) {
            TextField("Find or create a label", text: $query)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit { if let first = options.first { choose(first) } }
                .padding(.horizontal, 12)
                .frame(minHeight: 40)
                .background(.ink.opacity(0.05), in: .capsule)
                .padding(.bottom, 6)
                .accessibilityLabel("Find or create a label")
            if options.isEmpty {
                Text("Type a name to create your first label.")
                    .font(.subheadline)
                    .foregroundStyle(.muted)
                    .padding(10)
            }
            ForEach(options, id: \.self) { option in
                row(option)
            }
        }
        .animation(.snappy(duration: 0.16), value: labelIds)
        .sensoryFeedback(.selection, trigger: labelIds)
        .padding(8)
        .frame(width: 280)
        .feedback(self)
    }

    @ViewBuilder private func row(_ option: NameSearch.Suggestion<Core.Label>) -> some View {
        switch option {
        case let .existing(label):
            let checked = labelIds.contains(label.id)
            Button { choose(option) } label: {
                HStack(spacing: 10) {
                    Image(systemName: label.systemImage(filled: checked, on: today))
                        .foregroundStyle(label.color.tone)
                    Text(label.name).foregroundStyle(.ink).lineLimit(1)
                    Spacer(minLength: 8)
                    if CurrentPriorities.isActive(label, today: today), let priority = label.priority {
                        Text(CurrentPriorities.formatCountdown(priority, today: today))
                            .font(.caption)
                            .foregroundStyle(.faint)
                            .monospacedDigit()
                    }
                    if checked {
                        Image(systemName: "checkmark")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.accent)
                            .transition(.scale(scale: 0.5).combined(with: .opacity))
                    }
                }
                .padding(.horizontal, 10)
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(label.name)
            .accessibilityAddTraits(checked ? .isSelected : [])
        case let .create(name):
            Button { choose(option) } label: {
                HStack(spacing: 10) {
                    Image(systemName: "plus").foregroundStyle(.accent)
                    Text("Create label “\(name)”").foregroundStyle(.ink).lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 10)
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Create label “\(name)”")
        }
    }

    private func choose(_ option: NameSearch.Suggestion<Core.Label>) {
        switch option {
        case let .create(name):
            onChange(labelIds + [store.addLabel(name).id])
            query = ""
        case let .existing(label):
            onChange(labelIds.contains(label.id) ? labelIds.filter { $0 != label.id } : labelIds + [label.id])
        }
    }
}
