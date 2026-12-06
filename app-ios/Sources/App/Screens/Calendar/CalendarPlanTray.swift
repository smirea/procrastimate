import Core
import Feedback
import SwiftUI

struct CalendarPlanTray: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(TaskActions.self) private var actions

    let plan: CalendarGrid.Unscheduled
    let today: DateKey
    let drag: CalendarDragState
    let onDrop: (TaskItem, CalendarDragState.Target) -> Void

    var body: some View {
        let empty = plan.overdue.isEmpty && plan.noDate.isEmpty
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text("Plan")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.ink)
                Spacer(minLength: 8)
                Text("Hold & drag onto calendar")
                    .font(.caption2)
                    .foregroundStyle(.faint)
            }
            .padding(.horizontal, 14)
            .padding(.top, 10)
            .padding(.bottom, 8)

            Divider().overlay(Color.glassEdge)

            if empty {
                VStack(spacing: 4) {
                    Text("All caught up")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.ink)
                    Text("Every task is scheduled on your calendar.")
                        .font(.caption)
                        .foregroundStyle(.muted)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 18)
            } else {
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 10) {
                        if !plan.overdue.isEmpty {
                            section(title: "Overdue", tone: .toneOverdue, tasks: plan.overdue, overdue: true)
                        }
                        if !plan.noDate.isEmpty {
                            section(title: "No date", tone: .muted, tasks: plan.noDate, overdue: false)
                        }
                    }
                    .padding(10)
                }
                .scrollDisabled(drag.active != nil)
                .frame(maxHeight: 210)
            }
        }
        .background(Color.glassBg)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(Color.glassEdge, lineWidth: 1)
        )
        .padding(.horizontal, 12)
        .feedback(self)
    }

    private func section(title: String, tone: Color, tasks: [TaskItem], overdue: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title.uppercased())
                    .font(.caption2.weight(.semibold))
                    .tracking(0.5)
                    .foregroundStyle(tone)
                Spacer(minLength: 8)
                PendingCount(open: tasks.count, font: .caption2)
            }
            .padding(.horizontal, 4)

            ForEach(tasks) { task in
                CalendarPlanRow(
                    task: task,
                    today: today,
                    overdue: overdue,
                    drag: drag,
                    onDrop: onDrop
                )
            }
        }
    }
}

private struct CalendarPlanRow: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(TaskActions.self) private var actions

    let task: TaskItem
    let today: DateKey
    let overdue: Bool
    let drag: CalendarDragState
    let onDrop: (TaskItem, CalendarDragState.Target) -> Void

    @State private var checking = false
    @State private var postponing: Due??

    var body: some View {
        let project = task.projectId.flatMap { store.project($0) }
        let due = overdue ? Triggers.scheduledDue(task, today, in: store.timeZone) : nil
        let isDragging = drag.active?.task.id == task.id

        HStack(spacing: 6) {
            CalendarCheckbox(checked: checking, tone: task.priority.tone, size: 18) {
                check()
            }
            .accessibilityLabel("Complete \(task.title)")
            .accessibilityIdentifier("calendar-plan-complete-\(task.title)")

            VStack(alignment: .leading, spacing: 2) {
                Text(task.title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.ink)
                    .strikethrough(checking)
                    .lineLimit(1)
                if due != nil || project != nil || task.event != nil {
                    HStack(spacing: 6) {
                        if let due {
                            Text(Format.formatDate(due.date, today))
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(.toneOverdue)
                        }
                        if let project {
                            Text(project.name)
                                .font(.caption2)
                                .foregroundStyle(.muted)
                                .lineLimit(1)
                        }
                        if task.event != nil {
                            Image(systemName: "calendar.badge.clock")
                                .font(.caption2)
                                .foregroundStyle(.faint)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
            .onTapGesture { navigator.sheet = .details(taskID: task.id) }
            .calendarDraggable(task: task, drag: drag, onDrop: onDrop)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("calendar-plan-task-\(task.title)")

            if CalendarGrid.canDrag(task) {
                Button {
                    postponing = .some(store.task(task.id)?.due)
                } label: {
                    Image(systemName: "calendar.badge.plus")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.muted)
                        .frame(width: 34, height: 34)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Schedule \(task.title)")
                .accessibilityIdentifier("calendar-plan-schedule-\(task.title)")
                .popover(isPresented: Binding(get: { postponing != nil }, set: { if !$0 { finishPostpone() } })) {
                    DuePopover(
                        due: store.task(task.id)?.due,
                        presets: store.postponeOptions(task, today),
                        closesOnDay: true,
                        onChange: { actions.setDue(task, $0) },
                        close: finishPostpone
                    )
                    .presentationCompactAdaptation(.popover)
                }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(Color.fillControl)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(Color.glassEdge, lineWidth: 1)
        )
        .opacity(isDragging ? 0.35 : 1)
        .feedback(self)
    }

    private func check() {
        guard !checking else { return }
        checking = true
        Task { @MainActor in
            try? await Task.sleep(for: Checkbox.play)
            actions.complete(task)
            checking = false
        }
    }

    private func finishPostpone() {
        guard let original = postponing else { return }
        postponing = nil
        actions.toastPostponed(task, from: original)
    }
}
