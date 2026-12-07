import Core
import Feedback
import SwiftUI

/// Adds a new current priority or edits an existing one's name, duration, and start date.
struct PriorityEditorSheet: View {
    enum Mode: Identifiable {
        case add
        case edit(Core.Label)

        var id: String {
            switch self {
            case .add: "add"
            case let .edit(label): label.id
            }
        }
    }

    @Environment(Store.self) private var store
    @Environment(\.today) private var today
    @Environment(\.dismiss) private var dismiss

    let mode: Mode
    var onSave: ((Core.Label) -> Void)?
    var onRemove: (() -> Void)?

    @State private var name: String
    @State private var startDate: DateKey
    @State private var daysText: String
    @State private var error: PriorityError?
    @FocusState private var nameFocused: Bool

    init(mode: Mode, today: DateKey, onSave: ((Core.Label) -> Void)? = nil, onRemove: (() -> Void)? = nil) {
        self.mode = mode
        self.onSave = onSave
        self.onRemove = onRemove
        switch mode {
        case .add:
            _name = State(initialValue: "")
            _startDate = State(initialValue: today)
            _daysText = State(initialValue: String(CurrentPriorities.defaultDays))
        case let .edit(label):
            _name = State(initialValue: label.name)
            _startDate = State(initialValue: label.priority?.startDate ?? today)
            _daysText = State(initialValue: String(label.priority?.days ?? CurrentPriorities.defaultDays))
        }
    }

    private var editingLabel: Core.Label? {
        if case let .edit(label) = mode { label } else { nil }
    }

    private var isEditingActive: Bool {
        guard let editingLabel else { return false }
        return CurrentPriorities.isActive(editingLabel, today: today)
    }

    private var words: Int { CurrentPriorities.wordCount(name) }

    private var parsedDays: Int? {
        guard let value = Int(daysText.trimmingCharacters(in: .whitespacesAndNewlines)),
              value >= CurrentPriorities.minDays,
              value <= CurrentPriorities.maxDays
        else { return nil }
        return value
    }

    private var draftPriority: CurrentPriority? {
        parsedDays.map { CurrentPriority(startDate: startDate, days: $0) }
    }

    private static let extendPresets = [7, 14, 30]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("e.g. Learn AI", text: $name)
                        .focused($nameFocused)
                        .submitLabel(.done)
                        .onSubmit(save)
                        .onChange(of: name) { error = nil }
                        .accessibilityIdentifier("priority-name")
                } header: {
                    Text("Priority")
                } footer: {
                    if let error {
                        Text(CurrentPriorities.errorMessage(error))
                            .foregroundStyle(.toneOverdue)
                    } else {
                        Text("\(words)/\(CurrentPriorities.maxWords) words")
                            .monospacedDigit()
                            .foregroundStyle(words > CurrentPriorities.maxWords ? .toneOverdue : .muted)
                    }
                }

                Section {
                    HStack {
                        Text("Days")
                        Spacer()
                        TextField("\(CurrentPriorities.defaultDays)", text: $daysText)
                            .keyboardType(.numberPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                            .frame(maxWidth: 100)
                            .onChange(of: daysText) { error = nil }
                            .accessibilityIdentifier("priority-days")
                    }

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            if isEditingActive {
                                ForEach(Self.extendPresets, id: \.self) { add in
                                    Button("+\(add)d") { applyExtend(add) }
                                        .buttonStyle(.bordered)
                                        .controlSize(.small)
                                        .monospacedDigit()
                                }
                            } else {
                                ForEach(CurrentPriorities.durationPresets, id: \.self) { preset in
                                    Button("\(preset)d") {
                                        daysText = String(preset)
                                        if editingLabel != nil { startDate = today }
                                        error = nil
                                    }
                                    .buttonStyle(.bordered)
                                    .tint(parsedDays == preset ? Color.accent : nil)
                                    .controlSize(.small)
                                    .monospacedDigit()
                                }
                            }
                        }
                        .padding(.vertical, 2)
                    }
                    .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))

                    if editingLabel != nil && startDate < today {
                        Button("Restart from today") {
                            startDate = today
                            error = nil
                        }
                    }
                } header: {
                    Text("Duration")
                } footer: {
                    if let draftPriority {
                        let countdown = CurrentPriorities.formatCountdown(draftPriority, today: today)
                        let end = Format.formatDate(CurrentPriorities.endDate(draftPriority), today)
                        Text("\(countdown) · ends \(end)")
                            .monospacedDigit()
                    }
                }

                if let editingLabel {
                    Section {
                        Button("Remove from Current priorities", role: .destructive) {
                            withAnimation(.snappy) { store.removeCurrentPriority(editingLabel.id) }
                            dismiss()
                            onRemove?()
                        }
                        .accessibilityIdentifier("priority-remove")
                    }
                }
            }
            .navigationTitle(editingLabel == nil ? "New priority" : "Edit priority")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(editingLabel == nil ? "Add" : "Save", action: save)
                        .accessibilityIdentifier("priority-save")
                }
            }
        }
        .onAppear { nameFocused = editingLabel == nil }
        .feedback(self)
    }

    private func applyExtend(_ add: Int) {
        let base = draftPriority ?? CurrentPriority(startDate: today, days: CurrentPriorities.defaultDays)
        let next = CurrentPriorities.extend(base, addDays: add, today: today)
        startDate = next.startDate
        daysText = String(next.days)
        error = nil
    }

    private func save() {
        guard let days = parsedDays else {
            error = .invalidDays
            return
        }
        if let editingLabel {
            let schedule = CurrentPriority(startDate: startDate, days: days)
            if let nextError = store.updateCurrentPriority(editingLabel.id, name: name, priority: schedule, today: today) {
                error = nextError
                return
            }
            let updated = store.label(editingLabel.id) ?? editingLabel
            dismiss()
            onSave?(updated)
            return
        }
        let result = withAnimation(.snappy) { store.setCurrentPriority(name, days: days, today: today) }
        if let nextError = result.error {
            error = nextError
            return
        }
        guard let created = result.label else {
            error = .empty
            return
        }
        dismiss()
        onSave?(created)
    }
}
