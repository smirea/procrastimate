import Foundation

/// A list screen, from `shared/screens.ts`. A project screen names a section, and Inbox a day, when quick add opens
/// from that section's or day's heading.
public enum ListScreen: Hashable, Sendable {
    case inbox(date: DateKey? = nil)
    case tomorrow
    case thisWeek(date: DateKey? = nil)
    case calendar(date: DateKey? = nil, time: TimeOfDay? = nil)
    case noDate
    case completed
    case project(id: String, sectionId: String? = nil)
    case label(id: String)
    case place(key: String)
    case event(id: String)
}

/// Ports `shared/screens.ts`.
public enum Screens {
    /// A space someone shared with this user, as far as adding goes: its `access` rows to them, and its sections.
    public struct Space: Sendable {
        public let access: [Access]
        public let sections: [(id: String, projectId: String)]

        public init(access: [Access], sections: [(id: String, projectId: String)]) {
            (self.access, self.sections) = (access, sections)
        }

        func edits(_ kind: API.AccessKind, _ id: String) -> Bool {
            access.contains { $0.kind == kind && $0.entityId == id && $0.role == .edit }
        }
    }

    /// The sections a new task in `projectId` must land in, or nil when it may land anywhere in the project: the user's
    /// own project, and one shared to edit. A project shared by its sections stays view only, so the server admits a
    /// new task there only in a section shared to edit, and the list is those, maybe none.
    public static func sectionsOnly(_ projectId: String, _ space: Space?) -> [String]? {
        guard let space, !space.edits(.project, projectId) else { return nil }
        return space.sections.filter { $0.projectId == projectId && space.edits(.section, $0.id) }.map(\.id)
    }

    /// Where in `projectId` a new task lands: its `sectionId` when it may, else the one section it may land in, so a
    /// guest given one section never picks it. `missing` when it must still pick among several, and quick add saves
    /// nothing until it does.
    public static func landingSection(_ projectId: String?, _ sectionId: String?, _ space: Space?) -> (sectionId: String?, missing: Bool) {
        guard let projectId, let only = sectionsOnly(projectId, space) else { return (sectionId, false) }
        if let sectionId, only.contains(sectionId) { return (sectionId, false) }
        if only.count == 1 { return (only[0], false) }
        return (nil, true)
    }

    /// Whether a new task may land on `screen`'s project, section, or label. `space` is the space someone shared with
    /// this user, nil on the user's own lists, which always take one, as does every other screen. The server admits a
    /// new task only through an edit share on the list, the section, or the whole space, and writes `edit` on its row
    /// exactly then, so the list takes one when its row says so. A section shared to edit takes one though its project
    /// is view only, and so does the project, in such a section (`landingSection`).
    public static func canAdd(to screen: ListScreen?, _ space: Space?) -> Bool {
        guard let space else { return true }
        switch screen {
        case let .project(_, sectionId?)?: return space.edits(.section, sectionId)
        case let .project(id, nil)?: return sectionsOnly(id, space).map { !$0.isEmpty } ?? true
        case let .label(id)?: return space.edits(.label, id)
        default: return true
        }
    }

    /// Quick add inherits the screen it opens from, so the new task lands on that screen: its project and section (the
    /// one section a guest may add to in a project shared by its sections), its label, its place, its event, or the day of a day heading. Tomorrow starts tomorrow and This week today, the one
    /// day the week always holds. Inbox itself adds an undated task, as capture always has, and so do No date,
    /// Completed, and a shared project or label the user can't add to (`canAdd`).
    public static func defaults(
        _ screen: ListScreen?,
        _ tasks: [TaskItem],
        _ space: Space?,
        today: DateKey
    ) -> QuickAddDraft.Defaults {
        guard canAdd(to: screen, space) else { return QuickAddDraft.Defaults() }
        return switch screen {
        case nil, .noDate?, .completed?:
            QuickAddDraft.Defaults()
        case let .inbox(date)?:
            QuickAddDraft.Defaults(date: date)
        case .tomorrow?:
            QuickAddDraft.Defaults(date: Dates.addDays(today, 1))
        case let .thisWeek(date)?:
            QuickAddDraft.Defaults(date: date ?? today)
        case let .calendar(date, time)?:
            QuickAddDraft.Defaults(date: date ?? today, time: date != nil ? time : nil)
        case let .project(id, sectionId)?:
            QuickAddDraft.Defaults(projectId: id, sectionId: landingSection(id, sectionId, space).sectionId)
        case let .label(id)?:
            QuickAddDraft.Defaults(labelIds: [id])
        case let .place(key)?:
            QuickAddDraft.Defaults(location: earliest(tasks) { $0.location.map(Triggers.placeKey) == key }?.location)
        case let .event(id)?:
            QuickAddDraft.Defaults(event: earliest(tasks) { $0.event?.id == id }?.event)
        }
    }

    /// What the next task starts with after quick add saves `task`, in the same sheet or a later one on the same screen:
    /// where the task went (its project, section, labels, place, and event), never its own date or priority, which
    /// belong to one task. `date` is the sheet's or screen's own, so a batch typed into Tomorrow stays in Tomorrow. A
    /// saved place goes back among the labels, since quick add picks one there.
    public static func reusedDefaults(_ task: TaskItem, _ labels: [Label], date: DateKey?) -> QuickAddDraft.Defaults {
        QuickAddDraft.Defaults(
            projectId: task.projectId,
            sectionId: task.sectionId,
            labelIds: Triggers.pickedLabels(labels, task),
            location: task.location,
            event: task.event,
            date: date
        )
    }

    /// Whether `task` shows on `screen`, so saving it from there keeps the screen open.
    public static func holds(_ screen: ListScreen?, _ task: TaskItem, _ today: DateKey, in zone: TimeZone) -> Bool {
        switch screen {
        case nil, .completed?:
            false
        case .inbox?, .calendar?:
            Triggers.scheduledDue(task, today, in: zone) != nil
        case .tomorrow?:
            Triggers.scheduledDue(task, today, in: zone)?.date == Dates.addDays(today, 1)
        case .thisWeek?:
            Triggers.scheduledDue(task, today, in: zone).map { $0.date <= Views.weekEnd(today) } ?? false
        case .noDate?:
            task.projectId == nil && task.parentId == nil && Triggers.scheduledDue(task, today, in: zone) == nil
        case let .project(id, _)?:
            task.projectId == id
        case let .label(id)?:
            task.labelIds.contains(id)
        case let .place(key)?:
            task.location.map(Triggers.placeKey) == key
        case let .event(id)?:
            task.event?.id == id
        }
    }

    /// The fixed lists' names, which every client and the list catalog show.
    public static let fixedNames: [Lists.Kind: String] = [
        .inbox: "Inbox", .tomorrow: "Tomorrow", .thisWeek: "This week", .calendar: "Calendar", .noDate: "No date",
    ]

    /// The screen whose tasks `screen` lists: a saved place's label screen lists the tasks at the place, which never
    /// carry the place as a label.
    public static func listed(_ screen: ListScreen?, _ labels: [Label]) -> ListScreen? {
        guard case let .label(id)? = screen, let place = labels.first(where: { $0.id == id })?.place else { return screen }
        return .place(key: Triggers.placeKey(place))
    }

    /// Where a task just added on `screen` shows: nil when `screen` itself shows it, else its project, else Inbox when
    /// it has a day or No date when it has none.
    public static func added(
        _ screen: ListScreen?,
        _ task: TaskItem,
        _ labels: [Label],
        _ today: DateKey,
        in zone: TimeZone
    ) -> ListScreen? {
        if holds(listed(screen, labels), task, today, in: zone) { return nil }
        if let projectId = task.projectId { return .project(id: projectId) }
        return Triggers.scheduledDue(task, today, in: zone) == nil ? .noDate : .inbox()
    }

    /// How the toast after a save names the list `added` chose.
    public static func addedName(_ screen: ListScreen, _ projects: [Project]) -> String {
        switch screen {
        case let .project(id, _): projects.first { $0.id == id }?.name ?? "its project"
        case .inbox: fixedNames[.inbox]!
        case .noDate: fixedNames[.noDate]!
        case .tomorrow: fixedNames[.tomorrow]!
        case .thisWeek: fixedNames[.thisWeek]!
        case .calendar: fixedNames[.calendar]!
        case .completed: "Completed"
        default: "its list"
        }
    }

    /// The earliest open task's copy, the one a place's or event's name comes from. Once every task there is done, the
    /// screen can stay open, so the latest done task's copy keeps quick add on it.
    private static func earliest(_ tasks: [TaskItem], _ match: (TaskItem) -> Bool) -> TaskItem? {
        let matching = tasks.filter(match)
        return matching.filter { $0.completedAt == nil }.min { $0.createdAt < $1.createdAt }
            ?? matching.max { ($0.completedAt ?? 0) < ($1.completedAt ?? 0) }
    }
}
