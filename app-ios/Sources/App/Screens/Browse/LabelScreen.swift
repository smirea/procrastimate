import Core
import Feedback
import SwiftUI

struct LabelScreen: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(TaskActions.self) private var actions
    @Environment(Toasts.self) private var toasts
    @Environment(\.today) private var today
    let labelID: String

    @State private var editingPlace = false
    @State private var editingPriority = false
    @AppStorage private var showCompleted: Bool
    @StoredFilter private var filter: ListFilter

    init(labelID: String) {
        self.labelID = labelID
        _showCompleted = .showCompleted(API.ShareTarget(kind: .label, id: labelID))
        _filter = StoredFilter(.label(id: labelID))
    }

    var body: some View {
        if let label = store.label(labelID) {
            let space = store.space(ofLabel: label.id) ?? .own
            let all = store.data(in: space).tasks
            let unfiltered = Views.labelViewTasks(all, label, in: store.timeZone)
            let shown = { (tasks: [TaskItem]) in ListFilters.filterTasks(tasks, filter, me: store.me) }
            let tasks = shown(unfiltered)
            let listed = Screens.listed(.label(id: label.id), store.labels)
            let done = showCompleted
                ? shown(Views.completedTasks(
                    all.filter { Screens.holds(listed, $0, today, in: store.timeZone) },
                    .init(),
                    in: store.timeZone
                )) : []
            let activePriority = CurrentPriorities.isActive(label, today: today)
            let hasPriority = label.priority != nil
            let noun = label.place != nil ? "place" : activePriority ? "priority" : "label"
            let emptyTitle = label.place != nil
                ? "No tasks at this place"
                : activePriority ? "No tasks for this priority" : "No tasks with this label"
            TaskListScreen(
                title: label.name,
                isEmpty: unfiltered.isEmpty && !showCompleted,
                emptyTitle: emptyTitle,
                emptyHint: Browse.labelEmptyHint(label.name),
                labelColor: label.color,
                labelIcon: label.systemImage(filled: true, on: today),
                open: tasks.count,
                header: ListHeaders.listHeader(.label(own: space == .own, place: label.place != nil, priority: hasPriority)),
                actions: ListActions(
                    noun: noun,
                    name: label.name,
                    share: API.ShareTarget(kind: .label, id: label.id),
                    showCompleted: $showCompleted,
                    rename: { next in
                        if label.priority != nil {
                            if let error = store.updateCurrentPriority(label.id, name: next, today: today) {
                                toasts.show(CurrentPriorities.errorMessage(error))
                            }
                        } else {
                            store.renameLabel(label.id, next)
                        }
                    },
                    color: Binding(get: { label.color }, set: { store.setLabelColor(label.id, $0) }),
                    editPlace: { editingPlace = true },
                    editPriority: { editingPriority = true },
                    delete: .init(
                        prompt: Browse.deleteLabelPrompt(label.name),
                        message: label.place == nil ? Browse.deleteLabelMessage : Browse.deletePlaceMessage
                    ) { store.deleteLabel(label.id) }
                ),
                filter: $filter,
                unfiltered: unfiltered
            ) {
                ForEach(tasks) { TaskRow(task: $0, showProject: true) }
                if showCompleted { CompletedSection(tasks: done, showProject: true) }
            }
            .animation(.snappy, value: showCompleted)
            .environment(\.space, space)
            .sheet(isPresented: $editingPlace) { PlaceSheet(mode: .edit(label)) }
            .sheet(isPresented: $editingPriority) { PriorityEditorSheet(mode: .edit(label), today: today) }
            .animation(.snappy, value: filter)
            .navigationSubtitle(subtitle(for: label, space: space, activePriority: activePriority))
            .feedback(self)
        } else {
            Color.clear.task { navigator.drop(.label(id: labelID)) }
        }
    }

    private func subtitle(for label: Core.Label, space: SpaceKey, activePriority: Bool) -> String {
        if let owner = store.owner(of: space) {
            if activePriority, let priority = label.priority {
                return "Shared by \(owner.name) · \(CurrentPriorities.formatCountdown(priority, today: today)) left"
            }
            return "Shared by \(owner.name)"
        }
        guard let priority = label.priority else { return "" }
        if activePriority {
            let countdown = CurrentPriorities.formatCountdown(priority, today: today)
            let end = Format.formatDate(CurrentPriorities.endDate(priority), today)
            return "\(countdown) left · ends \(end)"
        }
        return "Ended · \(CurrentPriorities.formatCountdown(priority, today: today))"
    }
}
