import Core
import Feedback
import SwiftUI

/// Where a row sits. A list row leaves once checked, with an undo toast. A subtask row in its parent's details stays
/// when done and toggles in place with no toast, since the checkbox is its own undo, opens by pushing, and wraps its
/// whole title. The card quick add shows for the task it just saved has the row's display with no checkbox.
enum TaskRowPlacement {
    case list
    case subtask(open: () -> Void)
    case card
}

struct TaskRow<Trailing: View>: View {
    @Environment(Store.self) private var store
    @Environment(TaskActions.self) private var actions
    @Environment(Navigator.self) private var navigator
    @Environment(SyncClient.self) private var sync
    @Environment(\.today) private var today
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let task: TaskItem
    var showProject = false
    /// Within a day's list the date goes without saying, so a timed task shows only its time.
    var timeOnly = false
    /// No date shows how long ago each task was added, such as `3 days ago`.
    var added: String?
    var placement = TaskRowPlacement.list
    @ViewBuilder var trailing: Trailing

    @State private var checking = false

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            row
            trailing
        }
        .taskActions(task, offered, toggle: completeNow)
        .feedback(self)
    }

    private var row: some View {
        HStack(alignment: .top, spacing: 10) {
            if !isCard {
                Checkbox(checked: checking || done, tone: task.priority.tone) { check() }
                    .accessibilityLabel("Complete \(task.title)")
                    .accessibilityValue(Format.priorityLabel(task.priority))
                    .accessibilityAddTraits(done ? .isSelected : [])
                    .disabled(offered.toggle == nil)
            }
            text
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(.rect)
            // A tap gesture rather than a Button, which would swallow taps on a link in the title.
            .onTapGesture { open() }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier(isCard ? "added-\(task.title)" : isSubtask ? "subtask-\(task.title)" : "task-\(task.title)")
            .accessibilityAction { open() }
            if let added {
                Text(added)
                    .font(.caption)
                    .foregroundStyle(.faint)
                    .lineLimit(1)
                    .fixedSize()
                    .padding(.top, 9)
                    .accessibilityLabel("Added \(added.lowercased())")
            }
            if sync.isUnsynced(task.id) {
                Image(systemName: "icloud.and.arrow.up")
                    .font(.caption)
                    .foregroundStyle(.faint)
                    .padding(.top, 9)
                    .transition(.scale(scale: 0.6).combined(with: .opacity))
                    .accessibilityLabel("Not synced yet")
                    .accessibilityIdentifier("unsynced-\(task.title)")
            }
            if !isCard, let groups = store.reactions(on: task.id) {
                ReactionChips(task: task, groups: groups)
            }
        }
        .animation(.snappy(duration: 0.18), value: sync.isUnsynced(task.id))
        .background {
            RoundedRectangle(cornerRadius: 14)
                .fill(.accent.opacity(navigator.revealed == task.id ? 0.14 : 0))
                .padding(.horizontal, -8)
                .animation(.easeOut(duration: 0.6), value: navigator.revealed == task.id)
        }
    }

    /// The details sit right-aligned on the row's last line, date last, when they fit there: beside the title, or beside
    /// the last notes or subtask preview, which keeps at least 128 pt and truncates into the rest. Otherwise they take
    /// their own line under it, date first.
    @ViewBuilder private var text: some View {
        if hasDetails {
            ViewThatFits(in: .horizontal) {
                lines(inline: true)
                lines(inline: false)
            }
        } else {
            lines(inline: false)
        }
    }

    @ViewBuilder private func lines(inline: Bool) -> some View {
        if inline, task.notes.isEmpty, pending.isEmpty {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                title(lineLimit: 1)
                Spacer(minLength: 0)
                details(dateLast: true)
            }
        } else {
            VStack(alignment: .leading, spacing: 2) {
                // Lines above the last never decide the fit, so they report no ideal width.
                title(lineLimit: isSubtask ? nil : 2)
                    .frame(idealWidth: inline ? 0 : nil, maxWidth: inline ? .infinity : nil, alignment: .leading)
                if !task.notes.isEmpty {
                    let notes = Links.text(task.notes, icon: 12).font(.footnote).foregroundStyle(.muted).lineLimit(1)
                    if pending.isEmpty {
                        last(notes, inline: inline)
                    } else {
                        notes.frame(idealWidth: inline ? 0 : nil, maxWidth: inline ? .infinity : nil, alignment: .leading)
                    }
                }
                if !pending.isEmpty {
                    last(PendingSubtasks(titles: pending.map(\.title)), inline: inline)
                }
                if !inline { details(dateLast: false) }
            }
        }
    }

    /// A preview line, carrying the details at its right when they sit on it. Its ideal width is the 128 pt it keeps, so
    /// `ViewThatFits` takes this layout whenever that much is left beside the details.
    @ViewBuilder private func last(_ preview: some View, inline: Bool) -> some View {
        if inline {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                preview.frame(idealWidth: 128, maxWidth: .infinity, alignment: .leading)
                details(dateLast: true)
            }
        } else {
            preview
        }
    }

    private func title(lineLimit: Int?) -> some View {
        TitleFlow(
            title: Links.text(task.title),
            labels: labels.map {
                TitleFlow.Chip(text: AttributedString($0.name), color: $0.color, systemImage: $0.systemImage(filled: true, on: today))
            },
            done: checking || done,
            lineLimit: lineLimit
        )
        .font(.body)
    }

    /// A list row's checkbox fills on the first frame, then the row leaves once the fill has played.
    private func check() {
        if isSubtask {
            withAnimation(reduceMotion ? nil : .snappy) {
                if done { store.reopenTask(task.id) } else { _ = store.completeTask(task.id) }
            }
            return
        }
        guard !checking else { return }
        checking = true
        Task {
            try? await Task.sleep(for: reduceMotion ? .zero : Checkbox.play)
            actions.complete(task)
            checking = false
        }
    }

    /// A swipe or menu has no checkbox fill to wait for.
    private func completeNow() {
        if isSubtask { check() } else { actions.complete(task) }
    }

    private func open() {
        switch placement {
        case .list, .card: navigator.sheet = .details(taskID: task.id)
        case .subtask(let open): open()
        }
    }

    private var isCard: Bool {
        if case .card = placement { true } else { false }
    }

    private var isSubtask: Bool {
        if case .subtask = placement { true } else { false }
    }

    /// A task left open under a completed parent is done with it.
    private var done: Bool { store.completedAt(task) != nil }

    private var offered: RowActions { RowActions(task, in: store) }
    private var project: Project? { store.project(task.projectId) }
    private var labels: [Core.Label] { store.labels(of: task) }
    private var parent: TaskItem? { isSubtask ? nil : task.parentId.flatMap(store.task) }
    private var subtasks: [TaskItem] { store.children(of: task.id) }
    private var progress: Subtasks.Progress? { Subtasks.progressOf(subtasks, parentDone: done) }
    private var pending: [TaskItem] { done ? [] : subtasks.filter { $0.completedAt == nil } }
    private var commentBadge: CommentBadge? { store.commentBadge(task.id, me: store.me) }

    /// A nil `createdBy` is a task the user made before the server stamped it, or an import, so it names no one.
    private var createdBy: Person? {
        guard let id = task.createdBy, id != store.me else { return nil }
        return store.person(id) ?? Person(id: id, name: "Someone", kind: .human)
    }

    /// The day the task sits on, which for an event or a repeat at a place is not its stored due date.
    private var due: Due? { done ? nil : Triggers.scheduledDue(task, today, in: store.timeZone) }

    private var hasDetails: Bool {
        due != nil || task.location != nil || task.recurrence != nil || !task.reminders.isEmpty || !task.attachments.isEmpty || !task.github.isEmpty
            || progress != nil || parent != nil || showProject || task.memoSource != nil
            || commentBadge != nil || createdBy != nil
    }

    @ViewBuilder private var when: some View {
        if let event = task.event, !done {
            EventDetail(
                label: Triggers.eventLabel(event, today, in: store.timeZone),
                series: event.series,
                tone: due.map { Format.dueTone($0, today).color } ?? .muted
            )
        } else if let due, !(timeOnly && due.time == nil) {
            Detail(
                systemImage: "calendar",
                text: timeOnly ? Format.formatTime(due.time!) : Format.formatDue(due, today)
            )
            .foregroundStyle(Format.dueTone(due, today).color)
        }
    }

    @ViewBuilder private func details(dateLast: Bool) -> some View {
        if hasDetails {
            HStack(spacing: 10) {
                if !dateLast { when }
                if let location = task.location {
                    Detail(systemImage: "mappin.and.ellipse", text: Triggers.formatLocation(location))
                }
                if let recurrence = task.recurrence {
                    Image(systemName: "repeat")
                        .foregroundStyle(.toneRepeat)
                        .accessibilityLabel(Format.repeatLabel(recurrence, due))
                }
                if let progress {
                    SubtaskProgress(progress: progress)
                }
                if !task.reminders.isEmpty {
                    Detail(systemImage: "bell", text: "\(task.reminders.count)")
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("\(task.reminders.count) reminders")
                }
                if !task.attachments.isEmpty {
                    let files = task.attachments.count { $0.file != nil }
                    Detail(systemImage: files > 0 ? "paperclip" : "photo", text: "\(task.attachments.count)")
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(Format.attachmentsLabel(task.attachments.count - files, files))
                }
                if !task.github.isEmpty {
                    Detail(systemImage: "arrow.triangle.pull", text: task.github.map { "#\($0.number)" }.joined(separator: " "))
                        .lineLimit(1)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("GitHub \(task.github.map(Github.githubLabel).joined(separator: ", "))")
                }
                if let commentBadge {
                    CommentBadgeView(badge: commentBadge)
                }
                if task.memoSource != nil {
                    Image(systemName: "waveform")
                        .imageScale(.small)
                        .accessibilityLabel("From Notouroboros")
                }
                if let createdBy {
                    HStack(spacing: 3) {
                        Text("by")
                        PersonName(person: createdBy).foregroundStyle(.ink)
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Created by \(createdBy.name)")
                }
                if let parent {
                    Detail(systemImage: "arrow.turn.down.right", text: parent.title)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("Subtask of \(parent.title)")
                }
                if showProject {
                    if !dateLast { Spacer(minLength: 0) }
                    Detail(systemImage: project?.systemImage ?? "tray", text: store.placeName(task.projectId, task.sectionId))
                }
                if dateLast { when }
            }
            .font(.caption)
            .foregroundStyle(.muted)
            .lineLimit(1)
        }
    }
}

extension TaskRow where Trailing == EmptyView {
    init(task: TaskItem, showProject: Bool = false, timeOnly: Bool = false, added: String? = nil) {
        self.init(task: task, showProject: showProject, timeOnly: timeOnly, added: added) { EmptyView() }
    }
}

/// `4:15pm ([repeat] 15m after [calendar] Standup)`: the task's moment in its due tone, then the event in gray. The
/// repeat icon, as on a repeating task, marks a task that follows the series.
private struct EventDetail: View {
    let label: Triggers.EventLabel
    let series: Bool
    let tone: Color

    var body: some View {
        let repeats = series ? Text("\(Image(systemName: "repeat")) ") : Text("")
        let trail = label.trail.map { " \($0)" } ?? ""
        let meta = Text("\(repeats)\(label.lead) \(Image(systemName: "calendar")) \(label.title)\(trail)")
        Group {
            if let when = label.when {
                Text("\(Text(when).foregroundStyle(tone)) \(Text("(\(meta))").foregroundStyle(.muted))")
            } else {
                meta.foregroundStyle(.muted)
            }
        }
        .imageScale(.small)
        // Middle truncation cuts inside a long title, so the `ends` after it stays on screen.
        .truncationMode(label.trail == nil ? .tail : .middle)
        .accessibilityLabel(
            [label.when, "\(label.lead) \(series ? "every " : "")\(label.title)\(trail)"].compactMap { $0 }
                .joined(separator: ", ")
        )
    }
}

/// The comment count in gray, or the unread count in the accent color with a filled bubble while some are unread.
private struct CommentBadgeView: View {
    let badge: CommentBadge

    var body: some View {
        let unread = badge.unread > 0
        HStack(spacing: 3) {
            Image(systemName: unread ? "bubble.left.fill" : "bubble.left").imageScale(.small)
            Text("\(unread ? badge.unread : badge.count)").monospacedDigit()
        }
        .foregroundStyle(unread ? Color.accent : Color.muted)
        .fontWeight(unread ? .semibold : .regular)
        .contentTransition(.numericText())
        .animation(.snappy, value: badge)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(unread ? "\(badge.unread) unread of \(badge.count) comments" : "\(badge.count) comments")
    }
}

/// `〇 Passport   〇 Charger` on one line, cut off with an ellipsis like the notes above it.
struct PendingSubtasks: View {
    let titles: [String]

    var body: some View {
        let items = titles.map { Text("\(Text("〇").foregroundStyle(.faint)) \($0)") }
        items.dropFirst().reduce(items[0]) { line, item in Text("\(line)   \(item)") }
            .font(.footnote)
            .foregroundStyle(.muted)
            .lineLimit(1)
            .accessibilityLabel("Open subtasks: \(titles.formatted(.list(type: .and)))")
    }
}

private struct Detail: View {
    let systemImage: String
    let text: String

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: systemImage).imageScale(.small)
            Text(text)
        }
    }
}

struct SubtaskProgress: View {
    let progress: Subtasks.Progress

    var body: some View {
        let complete = progress.done == progress.total
        HStack(spacing: 3) {
            ZStack {
                Circle().stroke(.secondary.opacity(0.25), lineWidth: 1.75)
                Circle()
                    .trim(from: 0, to: CGFloat(progress.done) / CGFloat(max(progress.total, 1)))
                    .stroke(style: StrokeStyle(lineWidth: 1.75, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: 10, height: 10)
            Text("\(progress.done)/\(progress.total)").monospacedDigit()
        }
        .foregroundStyle(complete ? Color.accent : Color.muted)
        .animation(.snappy, value: progress)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(progress.done) of \(progress.total) subtasks done")
    }
}

struct Checkbox: View {
    /// How long the check plays before its row completes and moves.
    static let play: Duration = .milliseconds(260)

    let checked: Bool
    let tone: Color
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                Circle().fill(checked ? tone : tone.opacity(0.08))
                Circle().strokeBorder(tone, lineWidth: 1.5)
                Image(systemName: "checkmark")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(.white)
                    .scaleEffect(checked ? 1 : 0.4)
                    .opacity(checked ? 1 : 0)
            }
            .frame(width: 22, height: 22)
            .phaseAnimator([1.0, 1.18, 1.0], trigger: checked) { content, scale in
                content.scaleEffect(checked ? scale : 1)
            }
            .animation(.spring(duration: Checkbox.play / .seconds(1)), value: checked)
            .frame(width: 44, height: 44)
            .contentShape(.circle)
        }
        .buttonStyle(.borderless)
        .padding(.leading, -11)
        .padding(.trailing, -6)
    }
}
