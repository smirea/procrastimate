import Core
import Foundation
import Testing

/// Checks the Swift port against `shared/vectors/*.json`, which `bun run vectors` records from the TypeScript tests.
@Suite struct VectorTests {
    @Test(arguments: VectorFile.all)
    func matchesTypeScript(_ file: VectorFile) throws {
        let zone = try #require(TimeZone(identifier: file.timeZone))
        let handler = try #require(handlers[file.module], "No Swift port for shared/\(file.module).ts")
        for vector in file.cases {
            let args = Args(values: vector.input, zone: zone)
            let output = try handler(vector.fn, args)
            if output != vector.output {
                Issue.record("""
                \(file.module).\(vector.fn) in "\(vector.test)"
                  Swift: \(try text(output))
                  TS:    \(try text(vector.output))
                """)
            }
        }
    }

    @Test func everyPortedModuleHasVectors() {
        #expect(Set(VectorFile.all.map(\.module)) == Set(handlers.keys))
    }
}

struct VectorFile: Decodable, Sendable, CustomTestStringConvertible {
    struct Case: Decodable, Sendable {
        let fn: String
        let test: String
        let input: [JSONValue]
        let output: JSONValue
    }

    let module: String
    let timeZone: String
    let cases: [Case]

    var testDescription: String { module }

    static let directory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .appending(path: "../../../shared/vectors")
        .standardized

    static let all: [VectorFile] = {
        // A missing directory would replay nothing and pass, so it crashes the run instead.
        let names = try! FileManager.default.contentsOfDirectory(atPath: directory.path)
        return names.filter { $0.hasSuffix(".json") }.sorted().map { name in
            let data = try! Data(contentsOf: directory.appending(path: name))
            return try! JSONDecoder().decode(VectorFile.self, from: data)
        }
    }()
}

struct VectorError: Error, CustomStringConvertible {
    let description: String
}

struct Args {
    let values: [JSONValue]
    let zone: TimeZone

    func callAsFunction<T: Decodable>(_ index: Int, as type: T.Type = T.self) throws -> T {
        try decode(index < values.count ? values[index] : .null)
    }

    func date(_ index: Int) throws -> Date { Date(epochMilliseconds: try self(index)) }

    func timeZone(_ index: Int) throws -> TimeZone {
        let name: String = try self(index)
        guard let zone = TimeZone(identifier: name) else { throw unknown("time zone \(name)") }
        return zone
    }
}

private let encoder: JSONEncoder = {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    return encoder
}()

func decode<T: Decodable>(_ value: JSONValue) throws -> T {
    try JSONDecoder().decode(T.self, from: try encoder.encode(value))
}

func json(_ value: some Encodable) throws -> JSONValue {
    try JSONDecoder().decode(JSONValue.self, from: try encoder.encode(value))
}

func text(_ value: JSONValue) throws -> String { String(decoding: try encoder.encode(value), as: UTF8.self) }

func object(_ fields: [String: JSONValue]) -> JSONValue { .object(fields) }

func unknown(_ fn: String) -> VectorError { VectorError(description: "No Swift handler for \(fn)") }

typealias Handler = @Sendable (String, Args) throws -> JSONValue

let handlers: [String: Handler] = [
    "task": taskVector,
    "subtasks": subtasksVector,
    "views": viewsVector,
    "format": formatVector,
    "notifications": notificationsVector,
    "store": storeVector,
    "quick-add": quickAddVector,
    "csv": csvVector,
    "search": searchVector,
    "name-search": nameSearchVector,
    "todoist": todoistVector,
    "dictation": dictationVector,
    "quick-add-buttons": quickAddButtonsVector,
    "label-colors": labelColorsVector,
    "images": imagesVector,
    "accents": accentsVector,
    "triggers": triggersVector,
    "ramble": rambleVector,
    "ramble-fill": rambleFillVector,
    "screens": screensVector,
    "lists": listsVector,
    "memo-tasks": memoTasksVector,
    "github": githubVector,
    "links": linksVector,
    "rows": rowsVector,
    "comments": commentsVector,
    "reactions": reactionsVector,
    "row-actions": rowActionsVector,
    "dangling": danglingVector,
    "local-rows": localRowsVector,
    "space-routing": spaceRoutingVector,
    "list-filters": listFiltersVector,
    "list-header": listHeaderVector,
    "priorities": prioritiesVector,
    "task-menus": taskMenusVector,
    "task-details": taskDetailsVector,
    "quick-add-merge": quickAddMergeVector,
    "sharing": sharingVector,
    "webhooks": webhooksVector,
    "ramble-transcript": rambleTranscriptVector,
    "order": orderVector,
    "shared-link": sharedLinkVector,
    "markdown": markdownVector,
    "calendar": calendarVector,
]

private struct Occurrence: Decodable {
    let due: Due?
    let recurrence: Recurrence?
    let reminders: [Reminder]
}

@Sendable func taskVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "addDays": return try json(Dates.addDays(a(0), a(1)))
    case "addInterval": return try json(Dates.addInterval(a(0), a(1), a(2)))
    case "addMonths": return try json(Dates.addMonths(a(0), a(1)))
    case "alignToRecurrence": return try json(Dates.alignToRecurrence(a(0), a(1)))
    case "dueAtTime": return try json(Dates.dueAtTime(a(0), a(1), today: a(2), now: a(3)))
    case "fromDateKey": return try json(Dates.fromDateKey(a(0), a(1), in: a.zone).epochMilliseconds)
    case "isWeekday": return try json(Dates.isWeekday(a(0)))
    case "monthlyWeekdayOf": return try json(Dates.monthlyWeekdayOf(a(0)))
    case "weekdayOf": return try json(Dates.weekdayOf(a(0)))
    case "sortWeekdays": return try json(Dates.sortWeekdays(a(0, as: [Weekday].self)))
    case "stepRecurrence": return try json(Dates.stepRecurrence(a(0), a(1)))
    case "toDateKey": return try json(Dates.toDateKey(a.date(0), in: a.zone))
    case "weeklyOn": return try json(Dates.weeklyOn(a(0), a(1, as: [Weekday].self)))
    case "nextOccurrence":
        let task: Occurrence = try a(0)
        guard let next = Dates.nextOccurrence(
            due: task.due, recurrence: task.recurrence, reminders: task.reminders, today: try a(1)
        ) else { return .null }
        return object(["due": try json(next.due), "reminders": try json(next.reminders)])
    case "notificationTimes":
        return try json(Notifications.notificationTimes(a(0), a(1), in: a.zone).map(\.epochMilliseconds))
    case "reminderFiresAt":
        return try json(Notifications.reminderFiresAt(a(0), a(1), in: a.zone)?.epochMilliseconds)
    default: throw unknown(fn)
    }
}

@Sendable func subtasksVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "ancestorsOf": return try json(Subtasks.ancestorsOf(a(0), a(1)))
    case "descendantsOf": return try json(Subtasks.descendantsOf(a(0), a(1)))
    case "detachOrphans": return try json(Subtasks.detachOrphans(a(0)))
    case "groupChildren": return try json(Subtasks.groupChildren(a(0)))
    case "moveSubtask": return try json(Subtasks.moveSubtask(a(0), a(1), a(2)))
    case "nextSiblingOrder": return try json(Subtasks.nextSiblingOrder(a(0), a(1)))
    case "progressOf": return try json(Subtasks.progressOf(a(0), parentDone: a(1)))
    case "reopenTask": return try json(Subtasks.reopenTask(a(0), a(1)))
    case "completeTask":
        guard let completion = Subtasks.completeTask(
            try a(0), try a(1), today: try a(2), now: try a(3), in: a.values.count > 4 ? try a.timeZone(4) : a.zone
        ) else {
            return .null
        }
        switch completion {
        case let .done(changed):
            return object(["kind": "done", "changed": try json(changed)])
        case let .rolled(next, changed):
            return object(["kind": "rolled", "next": try json(next), "changed": try json(changed)])
        }
    default: throw unknown(fn)
    }
}

@Sendable func viewsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "inboxTasks": return try json(Views.inboxTasks(a(0), a(1), in: a.zone))
    case "noDateTasks": return try json(Views.noDateTasks(a(0), a(1), newestFirst: a(2), in: a.zone))
    case "projectTasks": return try json(Views.projectTasks(a(0), a(1), in: a.zone))
    case "projectGroups": return try json(Views.projectGroups(a(0), a(1), a(2), in: a.zone))
    case "labelTasks": return try json(Views.labelTasks(a(0), a(1), in: a.zone))
    case "placeTasks": return try json(Views.placeTasks(a(0), a(1), in: a.zone))
    case "labelViewTasks": return try json(Views.labelViewTasks(a(0), a(1), in: a.zone))
    case "eventTasks": return try json(Views.eventTasks(a(0), a(1), a(2), in: a.zone))
    case "todayTasks": return try json(Views.todayTasks(a(0), a(1), in: a.zone))
    case "dueDays": return try json(Views.dueDays(a(0), a(1), a(2), filtered: a(3, as: Views.DueFilter?.self), in: a.zone))
    case "dueCandidates": return try json(Views.dueCandidates(a(0), a(1), a(2), in: a.zone))
    case "weekEnd": return try json(Views.weekEnd(a(0)))
    case "completedRange": return try json(Views.completedRange(a(0), a(1)))
    case "completedTasks": return try json(Views.completedTasks(a(0), a(1), in: a.zone))
    case "completedDays": return try json(Views.completedDays(a(0), a(1), in: a.zone))
    case "byCompletedDay": return try json(Views.byCompletedDay(a(0), in: a.zone))
    case "projectCompleted": return try json(Views.projectCompleted(a(0), a(1), a(2), in: a.zone))
    case "pendingCount": return try json(Views.pendingCount(a(0)))
    case "sectionBadge": return try json(Views.sectionBadge(a(0), a(1), in: a.zone))
    case "openCounts":
        let counts = Views.openCounts(try a(0), try a(1))
        return object(["projects": try json(counts.projects), "labels": try json(counts.labels)])
    default: throw unknown(fn)
    }
}

@Sendable func formatVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "calendarDay": return try json(Format.calendarDay(a(0), a(1)))
    case "clockTime": return try json(Format.clockTime(a(0)))
    case "attachmentsTitle": return try json(Format.attachmentsTitle(a(0), a(1)))
    case "attachmentsLabel": return try json(Format.attachmentsLabel(a(0), a(1)))
    case "formatBytes": return try json(Format.formatBytes(a(0)))
    case "completedToast": return try json(Format.completedToast(a(0), a(1), a(2)))
    case "dayHeading": return try json(Format.dayHeading(a(0), a(1)))
    case "dueTone": return try json(Format.dueTone(a(0), a(1)))
    case "formatDate": return try json(Format.formatDate(a(0), a(1)))
    case "formatDue": return try json(Format.formatDue(a(0), a(1)))
    case "postponeOptions": return try json(Format.postponeOptions(a(0), a(1), a(2)))
    case "formatMinutes": return try json(Format.formatMinutes(a(0)))
    case "formatRecurrence": return try json(Format.formatRecurrence(a(0), a(1)))
    case "formatReminder": return try json(Format.formatReminder(a(0), a(1)))
    case "formatTime": return try json(Format.formatTime(a(0)))
    case "priorityLabel": return try json(Format.priorityLabel(a(0)))
    case "relativeDay": return try json(Format.relativeDay(a(0), a(1)))
    case "addedAgo": return try json(Format.addedAgo(a(0), a(1)))
    case "completedRangeLabel": return try json(Format.completedRangeLabel(a(0), a(1)))
    case "reopenedToast": return try json(Format.reopenedToast(a(0)))
    case "completedWhen": return try json(Format.completedWhen(a.date(0), a(1), in: a.zone))
    case "completedHeading": return try json(Format.completedHeading(a(0), a(1)))
    case "repeatLabel": return try json(Format.repeatLabel(a(0), a(1)))
    default: throw unknown(fn)
    }
}

@Sendable func notificationsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "notificationBody":
        return try json(Notifications.notificationBody(a(0), at: a.date(1), in: a.zone))
    case "upcomingNotifications":
        let scheduled = Notifications.upcomingNotifications(try a(0), now: try a.date(1), limit: try a(2), in: a.zone)
        return .array(scheduled.map { n in
            object([
                "at": .number(Double(n.at.epochMilliseconds)),
                "title": .string(n.title),
                "body": .string(n.body),
                "opens": object(["kind": .string(n.opens.kind.rawValue), "id": .string(n.opens.id)]),
            ])
        })
    default: throw unknown(fn)
    }
}

private struct CreationInput: Decodable {
    let id: String
    let now: Int

    var creation: Creation { Creation(id: id, now: now) }
}

private func patch(_ value: JSONValue) throws -> TaskPatch {
    guard case let .object(fields) = value else { throw VectorError(description: "A patch must be an object") }
    var patch = TaskPatch()
    for (key, field) in fields {
        switch key {
        case "title": patch.title = try decode(field)
        case "notes": patch.notes = try decode(field)
        case "projectId": patch.projectId = .some(try decode(field))
        case "sectionId": patch.sectionId = .some(try decode(field))
        case "labelIds": patch.labelIds = try decode(field)
        case "due": patch.due = .some(try decode(field))
        case "recurrence": patch.recurrence = .some(try decode(field))
        case "priority": patch.priority = try decode(field)
        case "reminders": patch.reminders = try decode(field)
        case "location": patch.location = .some(try decode(field))
        case "event": patch.event = .some(try decode(field))
        default: throw VectorError(description: "Unknown patch field \(key)")
        }
    }
    return patch
}

private func completion(_ completion: Completion) throws -> JSONValue {
    var fields: [String: JSONValue] = ["previous": try json(completion.previous)]
    if let next = completion.next {
        fields["kind"] = "rolled"
        fields["next"] = try json(next)
    } else {
        fields["kind"] = "done"
    }
    return .object(fields)
}

@Sendable func commentsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "commentsOn": return try json(Comments.commentsOn(a(0), a(1)))
    case "commentBadges": return try json(Comments.commentBadges(a(0), a(1), a(2)))
    case "addComment":
        let result = Comments.addComment(try a(0), try a(1), try a(2), try a(3), try a(4, as: CreationInput.self).creation)
        return object(["data": try json(result.data), "comment": try json(result.comment)])
    case "editComment": return try json(Comments.editComment(a(0), a(1), a(2), a(3), a(4)))
    case "deleteComment": return try json(Comments.deleteComment(a(0), a(1), a(2)))
    case "markRead": return try json(Comments.markRead(a(0), a(1), a(2), a(3), a(4)))
    default: throw unknown(fn)
    }
}

@Sendable func storeVector(_ fn: String, _ a: Args) throws -> JSONValue {
    let data: () throws -> StoreData = { try a(0) }
    switch fn {
    case "sortTasks": return try json(StoreRules.sortTasks(a(0)))
    case "addTask":
        let result = StoreRules.addTask(try data(), try a(1), parentId: try a(2), try a(3, as: CreationInput.self).creation)
        return object(["data": try json(result.data), "task": try json(result.task)])
    case "updateTask": return try json(StoreRules.updateTask(data(), a(1), patch(a.values[2])))
    case "completeTask":
        guard let result = StoreRules.completeTask(
            try data(), try a(1), today: try a(2), now: try a(3), in: a.zone
        ) else {
            return .null
        }
        return object(["data": try json(result.data), "completion": try completion(result.completion)])
    case "reopenTask":
        let result = StoreRules.reopenTask(try data(), try a(1))
        return object(["data": try json(result.data), "reopened": try json(result.reopened)])
    case "restoreCompletion": return try json(StoreRules.restoreCompletion(data(), a(1)))
    case "moveSubtask": return try json(StoreRules.moveSubtask(data(), a(1), a(2)))
    case "deleteTask":
        let result = StoreRules.deleteTask(try data(), try a(1))
        return object(["data": try json(result.data), "removed": try json(result.removed)])
    case "explodeSubtasks":
        let result = StoreRules.explodeSubtasks(try data(), try a(1), try a(2))
        return object(["data": try json(result.data), "previous": try json(result.previous)])
    case "restoreExploded": return try json(StoreRules.restoreExploded(data(), a(1)))
    case "addProject":
        let result = StoreRules.addProject(try data(), try a(1), try a(2, as: CreationInput.self).creation)
        return object(["data": try json(result.data), "project": try json(result.project)])
    case "renameProject": return try json(StoreRules.renameProject(data(), a(1), a(2)))
    case "setProjectIcon": return try json(StoreRules.setProjectIcon(data(), a(1), a(2)))
    case "deleteProject": return try json(StoreRules.deleteProject(data(), a(1)))
    case "addLabel":
        let result = StoreRules.addLabel(try data(), try a(1), try a(2, as: CreationInput.self).creation)
        return object(["data": try json(result.data), "label": try json(result.label)])
    case "renameLabel": return try json(StoreRules.renameLabel(data(), a(1), a(2)))
    case "savePlace":
        let result = StoreRules.savePlace(try data(), try a(1), try a(2), try a(3, as: CreationInput.self).creation)
        return object(["data": try json(result.data), "label": try json(result.label)])
    case "setPlaceRadius": return try json(StoreRules.setPlaceRadius(data(), a(1), a(2)))
    case "setCurrentPriority":
        let result = StoreRules.setCurrentPriority(
            try data(), try a(1), days: try a(2), today: try a(3), try a(4, as: CreationInput.self).creation
        )
        return object(["data": try json(result.data), "label": try json(result.label), "error": try json(result.error)])
    case "updateCurrentPriority":
        let patch = try a(2, as: PriorityPatchInput.self)
        let result = StoreRules.updateCurrentPriority(try data(), try a(1), name: patch.name, priority: patch.priority, today: try a(3))
        return object(["data": try json(result.data), "error": try json(result.error)])
    case "removeCurrentPriority": return try json(StoreRules.removeCurrentPriority(data(), a(1)))
    case "setLabelColor": return try json(StoreRules.setLabelColor(data(), a(1), a(2)))
    case "deleteLabel": return try json(StoreRules.deleteLabel(data(), a(1)))
    case "sectionsOf": return try json(StoreRules.sectionsOf(a(0), a(1)))
    case "sectionTasks": return try json(StoreRules.sectionTasks(a(0), a(1)))
    case "addSection":
        let result = StoreRules.addSection(try data(), try a(1), try a(2), try a(3, as: CreationInput.self).creation)
        return object(["data": try json(result.data), "section": try json(result.section)])
    case "renameSection": return try json(StoreRules.renameSection(data(), a(1), a(2)))
    case "setSectionCounter": return try json(StoreRules.setSectionCounter(data(), a(1), a(2)))
    case "moveSection": return try json(StoreRules.moveSection(data(), a(1), a(2)))
    case "moveProject": return try json(StoreRules.moveProject(data(), a(1), a(2)))
    case "projectsInOrder": return try json(StoreRules.projectsInOrder(a(0)))
    case "deleteSection": return try json(StoreRules.deleteSection(data(), a(1)))
    case "deletedBetween": return try json(StoreRules.deletedBetween(data(), a(1)))
    case "undo":
        let result = StoreRules.undo(try data(), try a(1), try a(2))
        return object(["data": try json(result.data), "pending": try json(result.pending)])
    default: throw unknown(fn)
    }
}

private struct PlacedInput: Decodable {
    let labelIds: [String]
    let location: TaskLocation?
}

private struct ParseInput: Decodable {
    let now: Int
    let projects: [Project]?
    let sections: [ProjectSection]?
    let labels: [Label]?
    let projectId: String?
    let due: Due?
    let spoken: Bool?
    let literal: Bool?

    var options: QuickAdd.Options {
        QuickAdd.Options(
            now: Date(epochMilliseconds: now),
            projects: projects ?? [],
            sections: sections ?? [],
            labels: labels ?? [],
            projectId: projectId,
            due: due,
            spoken: spoken ?? false,
            literal: literal ?? false
        )
    }
}

@Sendable func quickAddVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "parseQuickAdd": return try json(QuickAdd.parse(a(0), a(1, as: ParseInput.self).options, in: a.zone))
    case "parseSubtask":
        let options = try a(1, as: ParseInput.self).options
        return try json(QuickAdd.parseSubtask(a(0), now: options.now, labels: options.labels, literal: options.literal, in: a.zone))
    default: throw unknown(fn)
    }
}

@Sendable func triggersVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "currentOccurrence": return try json(Triggers.currentOccurrence(a(0), a(1), in: a.zone))
    case "eventGroups": return try json(Triggers.eventGroups(a(0), a(1), in: a.zone))
    case "eventLabel": return try json(Triggers.eventLabel(a(0), a(1), in: a.zone))
    case "formatEvent": return try json(Triggers.formatEvent(a(0)))
    case "formatLocation": return try json(Triggers.formatLocation(a(0)))
    case "formatRadius": return try json(Triggers.formatRadius(a(0)))
    case "openTasks": return try json(Triggers.openTasks(a(0)))
    case "completedAtIn":
        let byID = try a(0, as: [String: TaskItem].self)
        return try json(Triggers.completedAt(of: a(1), in: byID))
    case "placeGroups": return try json(Triggers.placeGroups(a(0), a(1)))
    case "placeLocation": return try json(Triggers.placeLocation(a(0), a(1)))
    case "pickedLabels":
        let task = try a(1, as: PlacedInput.self)
        return try json(Triggers.pickedLabels(a(0), labelIds: task.labelIds, location: task.location))
    case "applyPickedLabels":
        let result = Triggers.applyPickedLabels(try a(0), try a(1), try a(2))
        return object(["labelIds": try json(result.labelIds), "location": try json(result.location)])
    case "savedPlaceAt": return try json(Triggers.savedPlaceAt(a(0), a(1)))
    case "scheduledDue": return try json(Triggers.scheduledDue(a(0), a(1), in: a.zone))
    case "scheduledDays": return try json(Triggers.scheduledDays(a(0), a(1), in: a.zone))
    case "taskNotificationTimes":
        return try json(Triggers.taskNotificationTimes(a(0), a(1), in: a.zone).map(\.epochMilliseconds))
    default: throw unknown(fn)
    }
}

@Sendable func dictationVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "voiceCapture": return try json(Dictation.voiceCapture(a(0), online: a(1), nativeSpeech: a(2)))
    default: throw unknown(fn)
    }
}

@Sendable func quickAddButtonsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "toggleButton": return try json(QuickAddButtons.toggleButton(a(0), a(1)))
    case "rowButtons": return try json(QuickAddButtons.rowButtons(a(0), a(1), a(2)))
    case "moveButton": return try json(QuickAddButtons.moveButton(a(0), a(1), a(2) as QuickAddButton?))
    default: throw unknown(fn)
    }
}

@Sendable func accentsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    func tokens(_ t: Accents.Tokens) throws -> JSONValue {
        object([
            "accent": try json(t.accent),
            "onAccent": try json(t.onAccent),
            "glow": try json(t.glow),
            "glowAlpha": .number(t.glowAlpha),
        ])
    }
    switch fn {
    case "deriveAccent":
        let derived = Accents.deriveAccent(try a(0))
        return object(["light": try tokens(derived.light), "dark": try tokens(derived.dark)])
    case "parseAccent": return .string(Accents.parseAccent(try a(0, as: String?.self)).rawValue)
    default: throw unknown(fn)
    }
}

@Sendable func imagesVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "fileKind":
        let file = try a(0, as: FileKindInput.self)
        return try json(FileKinds.kind(name: file.name, type: file.type).rawValue)
    case "filePartCount": return try json(FileKinds.partCount(a(0)))
    default: throw unknown(fn)
    }
}

private struct FileKindInput: Decodable {
    let name: String
    let type: String
}

@Sendable func labelColorsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "defaultLabelColor": return try json(LabelColors.defaultLabelColor(a(0)))
    default: throw unknown(fn)
    }
}

private struct RambleInput: Decodable {
    let now: Int
    let projects: [Project]?
    let labels: [Label]?
    let commands: Bool?
}

@Sendable func rambleVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "parseRamble":
        let options = try a(1, as: RambleInput.self)
        return try json(
            Ramble.parse(
                try a(0),
                now: Date(epochMilliseconds: options.now),
                projects: options.projects ?? [],
                labels: options.labels ?? [],
                in: a.zone,
                commands: options.commands ?? false
            )
        )
    case "resolveOutline":
        let options = try a(1, as: RambleInput.self)
        return try json(
            Ramble.resolveOutline(
                try a(0),
                now: Date(epochMilliseconds: options.now),
                projects: options.projects ?? [],
                labels: options.labels ?? [],
                in: a.zone
            )
        )
    default: throw unknown(fn)
    }
}

/// `ListDefaults` in TS, which writes every field, null included.
private struct ListDefaultsJSON: Codable {
    let projectId: String?
    let sectionId: String?
    let labelIds: [String]
    let location: TaskLocation?
    let event: TaskEvent?
    let date: DateKey?
    let time: TimeOfDay?

    init(_ defaults: QuickAddDraft.Defaults) {
        projectId = defaults.projectId
        sectionId = defaults.sectionId
        labelIds = defaults.labelIds
        location = defaults.location
        event = defaults.event
        date = defaults.date
        time = defaults.time
    }

    var defaults: QuickAddDraft.Defaults {
        .init(
            projectId: projectId,
            sectionId: sectionId,
            labelIds: labelIds,
            location: location,
            event: event,
            date: date,
            time: time
        )
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(projectId, forKey: .projectId)
        try container.encode(sectionId, forKey: .sectionId)
        try container.encode(labelIds, forKey: .labelIds)
        try container.encode(location, forKey: .location)
        try container.encode(event, forKey: .event)
        try container.encode(date, forKey: .date)
        try container.encode(time, forKey: .time)
    }
}

private struct ScreenInput: Decodable {
    let kind: String
    let id: String?
    let key: String?
    let sectionId: String?
    let date: DateKey?
    let time: TimeOfDay?

    func screen() throws -> ListScreen {
        switch kind {
        case "inbox": .inbox(date: date)
        case "tomorrow": .tomorrow
        case "this-week": .thisWeek(date: date)
        case "calendar": .calendar(date: date, time: time)
        case "no-date": .noDate
        case "completed": .completed
        case "project": .project(id: id ?? "", sectionId: sectionId)
        case "label": .label(id: id ?? "")
        case "place": .place(key: key ?? "")
        case "event": .event(id: id ?? "")
        default: throw unknown(kind)
        }
    }
}

/// A `ListScreen` as TS writes a `Screen`.
private func screenJSON(_ screen: ListScreen?) throws -> JSONValue {
    guard let screen else { return .null }
    let fields: [String: String] = switch screen {
    case .inbox: ["kind": "inbox"]
    case .tomorrow: ["kind": "tomorrow"]
    case .thisWeek: ["kind": "this-week"]
    case .calendar: ["kind": "calendar"]
    case .noDate: ["kind": "no-date"]
    case .completed: ["kind": "completed"]
    case let .project(id, _): ["kind": "project", "id": id]
    case let .label(id): ["kind": "label", "id": id]
    case let .place(key): ["kind": "place", "key": key]
    case let .event(id): ["kind": "event", "id": id]
    }
    return .object(fields.mapValues { .string($0) })
}

/// `SharedSpace` in TS: `{ access }`.
private struct SharedSpaceInput: Decodable {
    struct SectionInput: Decodable {
        let id: String
        let projectId: String
    }

    let access: [Access]
    let sections: [SectionInput]

    var space: Screens.Space { Screens.Space(access: access, sections: sections.map { (id: $0.id, projectId: $0.projectId) }) }
}

private struct LandingJSON: Encodable {
    let sectionId: String?
    let missing: Bool

    private enum CodingKeys: String, CodingKey { case sectionId, missing }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(sectionId, forKey: .sectionId)
        try container.encode(missing, forKey: .missing)
    }
}

@Sendable func screensVector(_ fn: String, _ a: Args) throws -> JSONValue {
    if fn == "reusedDefaults" { return try json(ListDefaultsJSON(Screens.reusedDefaults(a(0), a(1), date: a(2)))) }
    if fn == "landingSection" {
        let landing = try Screens.landingSection(a(0), a(1), a(2, as: SharedSpaceInput?.self)?.space)
        return try json(LandingJSON(sectionId: landing.sectionId, missing: landing.missing))
    }
    let screen = try a(0, as: ScreenInput?.self)?.screen()
    switch fn {
    case "screenDefaults": return try json(ListDefaultsJSON(Screens.defaults(screen, a(1), a(2, as: SharedSpaceInput?.self)?.space, today: a(3))))
    case "canAddTo": return try json(Screens.canAdd(to: screen, a(1, as: SharedSpaceInput?.self)?.space))
    case "screenHolds": return try json(Screens.holds(screen, a(1), a(2), in: a.zone))
    case "addedScreen": return try screenJSON(Screens.added(screen, a(1), a(2), a(3), in: a.zone))
    case "addedName": return try json(Screens.addedName(#require(screen), a(1)))
    case "listedScreen": return try screenJSON(Screens.listed(screen, a(1)))
    default: throw unknown(fn)
    }
}

/// `ListSource` in TS: the user's own lists and the spaces shared with them.
private struct ListSourceInput: Decodable {
    struct Own: Decodable {
        let tasks: [TaskItem]
        let projects: [Project]
        let labels: [Label]
    }

    let own: Own
    let shared: [SharedSpaceDataInput]
}

@Sendable func listsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "listCatalog":
        let source = try a(0, as: ListSourceInput.self)
        return try json(Lists.catalog(
            own: (source.own.tasks, source.own.projects, source.own.labels),
            shared: source.shared.map { space in
                SharedSpace(
                    id: space.owner.id, owner: space.owner,
                    data: Snapshot(tasks: space.data.tasks, projects: space.data.projects, labels: space.data.labels, settings: API.Settings())
                )
            },
            today: a(1),
            in: a.zone
        ))
    default: throw unknown(fn)
    }
}

@Sendable func listFiltersVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "filterTasks": return try json(ListFilters.filterTasks(a(0), a(1), me: a(2)))
    case "filterOptions": return try json(ListFilters.filterOptions(a(0), a(1), me: a(2)))
    case "toggleGroup": return try json(ListFilters.toggleGroup(a(0), a(1), a(2)))
    case "toggleOption":
        let filter: ListFilter = try a(0)
        return switch try a(1, as: FilterGroup.self) {
        case .people: try json(ListFilters.toggleOption(filter, person: a(2)))
        case .priorities: try json(ListFilters.toggleOption(filter, priority: a(2)))
        }
    case "filterActive": return try json(a(0, as: ListFilter.self).active)
    case "filterKey": return try json(ListFilters.filterKey(a(0, as: ScreenInput.self).screen()))
    default: throw unknown(fn)
    }
}

private struct HeaderListInput: Decodable {
    let kind: String
    let own: Bool?
    let place: Bool?
    let priority: Bool?
    let saveable: Bool?

    func list() throws -> ListHeaders.List {
        switch kind {
        case "inbox": .inbox
        case "tomorrow": .tomorrow
        case "this-week": .thisWeek
        case "calendar": .calendar
        case "no-date": .noDate
        case "completed": .completed
        case "event": .event
        case "project": .project(own: own ?? false)
        case "label": .label(own: own ?? false, place: place ?? false, priority: priority ?? false)
        case "place": .place(saveable: saveable ?? false)
        default: throw unknown(kind)
        }
    }
}

private struct PriorityPatchInput: Decodable {
    let name: String?
    let priority: CurrentPriority?
}

@Sendable func prioritiesVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "normalizePriorityName": return try json(CurrentPriorities.normalizeName(a(0)))
    case "priorityWordCount": return try json(CurrentPriorities.wordCount(a(0)))
    case "isValidPriorityName": return try json(CurrentPriorities.isValidName(a(0)))
    case "priorityEndDate": return try json(CurrentPriorities.endDate(a(0)))
    case "priorityRemainingDays": return try json(CurrentPriorities.remainingDays(a(0), today: a(1)))
    case "formatPriorityCountdown": return try json(CurrentPriorities.formatCountdown(a(0), today: a(1)))
    case "extendPriority": return try json(CurrentPriorities.extend(a(0), addDays: a(1), today: a(2)))
    case "activePriorities": return try json(CurrentPriorities.active(a(0), today: a(1)))
    case "endedPriorities": return try json(CurrentPriorities.ended(a(0), today: a(1)))
    default: throw unknown(fn)
    }
}

@Sendable func listHeaderVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "listHeader": return try json(ListHeaders.listHeader(a(0, as: HeaderListInput.self).list()))
    default: throw unknown(fn)
    }
}

@Sendable func rambleFillVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "rambleNewTask":
        return try json(Ramble.newTask(try a(0), defaults: try a(1, as: ListDefaultsJSON?.self)?.defaults, labels: try a(2)))
    default: throw unknown(fn)
    }
}

extension JSONValue: ExpressibleByStringLiteral {
    public init(stringLiteral value: String) { self = .string(value) }
}

@Sendable func memoTasksVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "parseMemoSource": return try json(MemoTasks.parseMemoSource(a(0)))
    default: throw unknown(fn)
    }
}

@Sendable func githubVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "parseGithubRef": return try json(Github.parseGithubRef(a(0)))
    case "githubUrl": return try json(Github.githubUrl(a(0)).absoluteString)
    case "githubLabel": return try json(Github.githubLabel(a(0)))
    case "withGithubRef": return try json(Github.withGithubRef(a(0), a(1)))
    default: throw unknown(fn)
    }
}

private struct RowWriteInput: Decodable {
    let op: String
    let kind: EntityKind
    let id: String
    let values: [String: JSONValue]?

    var write: RowWrite { RowWrite(op: RowWrite.Op(rawValue: op)!, kind: kind, id: id, values: values) }
}

private func rowWritesJSON(_ writes: [RowWrite]) -> JSONValue {
    .array(writes.map { write in
        var fields: [String: JSONValue] = ["op": .string(write.op.rawValue), "kind": .string(write.kind.rawValue), "id": .string(write.id)]
        if let values = write.values { fields["values"] = .object(values) }
        return .object(fields)
    })
}

private struct RejectedInput: Decodable {
    let kind: EntityKind
    let id: String
}

@Sendable func rowsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "rowWrites": return rowWritesJSON(Rows.rowWrites(try a(0), try a(1)))
    case "rejectionNotice":
        let rejected = try a(1, as: [RejectedInput].self).map { (kind: $0.kind, id: $0.id) }
        return try json(Rows.rejectionNotice(try a(0), rejected))
    case "rowIdOf": return .string(Rows.rowID(try a(0), try a(1), owner: try a(2)))
    case "entityIdOf": return .string(Rows.entityID(try a(0), try a(1), owner: try a(2)))
    default: throw unknown(fn)
    }
}

@Sendable func rowActionsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "rowActions":
        let offered = try RowActions(a(0), readOnly: a(1), rolled: a(2, as: Bool?.self) ?? false)
        return object([
            "toggle": offered.toggle.map { .string($0.rawValue) } ?? .null,
            "postpone": .bool(offered.postpone),
            "delete": .bool(offered.delete),
            "react": .bool(offered.react),
        ])
    default: throw unknown(fn)
    }
}

private struct EntitiesInput: Decodable {
    let tasks: [TaskItem]
    let projects: [Project]
    let sections: [ProjectSection]
    let labels: [Label]
}

@Sendable func danglingVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "resolveDangling":
        let input = try a(0, as: EntitiesInput.self)
        let resolved = Dangling.resolveDangling(
            Snapshot(tasks: input.tasks, projects: input.projects, sections: input.sections, labels: input.labels, settings: API.Settings())
        )
        return object([
            "tasks": try json(resolved.tasks), "projects": try json(resolved.projects),
            "sections": try json(resolved.sections), "labels": try json(resolved.labels),
        ])
    default: throw unknown(fn)
    }
}

private struct RowOwner: Decodable {
    let userId: String
}

private func tableRead<Row>(_ value: JSONValue?, _ row: (JSONValue) -> Row?) throws -> TableRead<Row>? {
    guard case let .object(fields)? = value, case let .array(rows)? = fields["rows"] else { return nil }
    let ids: ReadIds = fields["ids"] == .string("all") ? .all : .some(try decode(fields["ids"] ?? .null))
    return TableRead(ids: ids, rows: rows.compactMap(row))
}

/// A row the TypeScript side would drop as unparseable decodes to nil here, as `LocalDatabase` drops it on the device.
/// Like `SyncedRow`, a null `sourceKey` is left out, which Core reads only as absent.
private func ownedRow<V: Decodable>(_ row: JSONValue) -> Owned<V>? {
    guard case var .object(fields) = row, let owner: RowOwner = try? decode(row) else { return nil }
    if fields["sourceKey"] == .null { fields["sourceKey"] = nil }
    guard let value: V = try? decode(.object(fields)) else { return nil }
    return Owned(owner: owner.userId, value: value)
}

private func rowsRead(_ value: JSONValue) throws -> RowsRead {
    guard case let .object(tables) = value else { throw VectorError(description: "A read is not an object") }
    var read = RowsRead()
    read.tasks = try tableRead(tables["task"], ownedRow)
    read.projects = try tableRead(tables["project"], ownedRow)
    read.sections = try tableRead(tables["section"], ownedRow)
    read.labels = try tableRead(tables["label"], ownedRow)
    read.comments = try tableRead(tables["comment"], ownedRow)
    read.reactions = try tableRead(tables["reaction"], ownedRow)
    read.reads = try tableRead(tables["read"], ownedRow)
    read.settings = try tableRead(tables["settings"], ownedRow)
    read.access = try tableRead(tables["access"]) { try? decode($0) as Access }
    return read
}

private func storeData(_ snapshot: Snapshot) throws -> JSONValue {
    object([
        "tasks": try json(snapshot.tasks), "projects": try json(snapshot.projects),
        "sections": try json(snapshot.sections), "labels": try json(snapshot.labels),
        "comments": try json(snapshot.comments), "reactions": try json(snapshot.reactions),
        "reads": try json(snapshot.reads),
    ])
}

@Sendable func localRowsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "replayReads":
        let rows = LocalRows(me: try a(0))
        let reads: [JSONValue] = try a(1)
        return .array(try reads.map { read in
            let touched = rows.apply(try rowsRead(read))
            let spaces = rows.spaces
            var shared: [String: JSONValue] = [:]
            for owner in rows.sharers {
                shared[owner] = object([
                    "data": try storeData(spaces.shared[owner] ?? .empty),
                    "access": try json(spaces.access.filter { $0.owner == owner }),
                ])
            }
            return object([
                "touched": try json(touched),
                "own": try storeData(spaces.own),
                "settings": spaces.settingsStored ? try json(spaces.own.settings) : .null,
                "spaces": .object(shared),
            ])
        })
    default: throw unknown(fn)
    }
}

private struct PlacementInput: Decodable {
    let title: String?
    let projectId: String?
    let sectionId: String?
    let labelIds: [String]
}

private struct ListsInput: Decodable {
    let projects: [Project]
    let sections: [ProjectSection]
    let labels: [Label]

    var data: StoreData { StoreData(projects: projects, sections: sections, labels: labels) }
}

private struct SharedSpaceDataInput: Decodable {
    struct Data: Decodable {
        let tasks: [TaskItem]
        let projects: [Project]
        let labels: [Label]
    }

    let owner: Person
    let data: Data
}

@Sendable func spaceRoutingVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "creationHome":
        let input: PlacementInput = try a(1)
        return try json(SpaceRouting.creationHome(a(0), projectId: input.projectId, labelIds: input.labelIds, parentId: a(2)))
    case "fitToSpace":
        let input: PlacementInput = try a(1)
        let fitted = SpaceRouting.fitToSpace(
            try a(0, as: ListsInput.self).data,
            NewTask(title: input.title ?? "", projectId: input.projectId, sectionId: input.sectionId, labelIds: input.labelIds)
        )
        var fields: [String: JSONValue] = [
            "projectId": try json(fitted.projectId), "sectionId": try json(fitted.sectionId), "labelIds": try json(fitted.labelIds),
        ]
        if let title = input.title { fields["title"] = .string(title) }
        return object(fields)
    case "fitPatch":
        return try json(SpaceRouting.fitPatch(try a(0, as: ListsInput.self).data, a(1)))
    case "sharedEntries":
        let spaces = try a(0, as: [SharedSpaceDataInput].self).map { space in
            SharedSpace(
                id: space.owner.id, owner: space.owner,
                data: Snapshot(tasks: space.data.tasks, projects: space.data.projects, labels: space.data.labels, settings: API.Settings())
            )
        }
        return .array(try SpaceRouting.sharedEntries(spaces).map { entry in
            object([
                "kind": .string(entry.kind.rawValue), "id": .string(entry.id), "name": .string(entry.name),
                "owner": try json(entry.owner),
            ])
        })
    default: throw unknown(fn)
    }
}

private func optional(_ value: (some Encodable)?) throws -> JSONValue { try value.map(json) ?? .null }

@Sendable func taskMenusVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "repeatPresets": return try json(RepeatMenu.presets(anchor: Due(date: a(0), time: nil)))
    case "repeatAnchor": return try json(RepeatMenu.anchor(a(0), today: a(1)))
    case "setRepeat":
        let set = RepeatMenu.set(try a(0), opened: try a(1), due: try a(2))
        return object(["recurrence": try optional(set.recurrence), "due": try optional(set.due)])
    case "repeatWeekdays": return try json(RepeatMenu.weekdays(a(0), anchor: a(1)))
    case "canToggleWeekday": return try json(RepeatMenu.canToggle(a(0), a(1)))
    case "toggleWeekday": return try json(RepeatMenu.toggling(a(0), a(1), anchor: a(2)))
    case "customRepeat": return try json(RepeatMenu.custom(a(1), a(2), a(0)))
    case "isRepeatPreset": return try json(RepeatMenu.isSelected(a(0), a(1)))
    case "addReminder": return try optional(ReminderMenu.adding(a(0), to: a(1)))
    case "reminderAt": return try json(ReminderMenu.at(date: a(0), time: a(1), due: a(2), today: a(3)))
    case "reminderChipLabel": return try json(ReminderMenu.chipLabel(a(0)))
    case "reminderSectionTitle": return try json(ReminderMenu.sectionTitle(a(0)))
    default: throw unknown(fn)
    }
}

/// `TitleContext` in TS.
private struct TitleContextInput: Decodable {
    let now: Int
    let projects: [Project]
    let sections: [ProjectSection]
    let labels: [Label]
}

/// A patch as TS writes one: only the fields it sets, a cleared one as `null`.
private func patchJSON(_ patch: TaskPatch) throws -> JSONValue {
    var fields: [String: JSONValue] = [:]
    func put(_ key: String, _ value: (some Encodable)??) throws {
        if let value { fields[key] = try optional(value) }
    }
    try put("title", patch.title.map { $0 })
    try put("projectId", patch.projectId)
    try put("sectionId", patch.sectionId)
    try put("labelIds", patch.labelIds.map { $0 })
    try put("due", patch.due)
    try put("recurrence", patch.recurrence)
    try put("priority", patch.priority.map { $0 })
    try put("reminders", patch.reminders.map { $0 })
    try put("location", patch.location)
    return .object(fields)
}

private func draftJSON(_ draft: TaskDetails.Draft) throws -> JSONValue {
    try patchJSON(TaskPatch(
        title: draft.title, projectId: .some(draft.projectId), sectionId: .some(draft.sectionId), labelIds: draft.labelIds,
        due: .some(draft.due), recurrence: .some(draft.recurrence), priority: draft.priority, reminders: draft.reminders,
        location: .some(draft.location)
    ))
}

@Sendable func taskDetailsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "parseTitle":
        let context = try a(2, as: TitleContextInput.self)
        return try json(TaskDetails.parse(
            a(0), a(1), now: Date(epochMilliseconds: context.now), projects: context.projects, sections: context.sections,
            labels: context.labels, in: a.zone
        ))
    case "titleDraft": return try draftJSON(TaskDetails.draft(a(0), title: a(1), a(2)))
    case "titleTokens": return try json(TaskDetails.tokens(a(0), title: a(1), a(2)))
    case "commitTitle":
        return switch TaskDetails.commitTitle(try a(0), title: try a(1), try a(2)) {
        case .unchanged: object(["kind": "unchanged"])
        case .revert: object(["kind": "revert"])
        case let .update(patch, _): object(["kind": "update", "patch": try patchJSON(patch)])
        }
    case "setDue": return try patchJSON(TaskDetails.setDue(a(0), a(1)))
    default: throw unknown(fn)
    }
}

/// `Placed` in TS, or `Typed`, whose fields may be absent.
private struct MergePlacedInput: Decodable {
    let due: Due?
    let recurrence: Recurrence?
    let priority: Priority?
    let projectId: String?
    let sectionId: String?

    var placed: QuickAddMerge.Placed {
        .init(due: due, recurrence: recurrence, priority: priority, projectId: projectId, sectionId: sectionId)
    }
}

@Sendable func quickAddMergeVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "typedOver":
        let placed = QuickAddMerge.typedOver(
            try a(0, as: MergePlacedInput.self).placed, try a(1, as: MergePlacedInput.self).placed, event: try a(2)
        )
        return object([
            "due": try optional(placed.due), "recurrence": try optional(placed.recurrence),
            "priority": try optional(placed.priority), "projectId": try optional(placed.projectId),
            "sectionId": try optional(placed.sectionId),
        ])
    default: throw unknown(fn)
    }
}

private struct SuggestionsInput: Decodable {
    struct Found: Decodable {
        let q: String
        let people: [Person]
    }

    let q: String
    let me: String?
    let known: [Person]
    let found: Found?
    let granted: [String]
}

@Sendable func sharingVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "shareSuggestions":
        let input = try a(0, as: SuggestionsInput.self)
        return try json(Sharing.suggestions(
            q: input.q, me: input.me, known: input.known, found: input.found.map { ($0.q, $0.people) }, granted: input.granted
        ))
    case "cellRole": return try json(Sharing.cellRole(a(0), sectionId: a(1, as: String?.self)))
    case "isInheritedCell": return try json(Sharing.isInheritedCell(a(0), sectionId: a(1, as: String?.self)))
    case "cycleAccess": return try json(Sharing.cycleAccess(a(0), sectionId: a(1, as: String?.self), sectionIds: a(2)))
    case "hasAccess": return try json(Sharing.hasAccess(a(0)))
    default: throw unknown(fn)
    }
}

@Sendable func webhooksVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "watchedByWebhook": return try json(Webhooks.watches(a(0), a(1)))
    default: throw unknown(fn)
    }
}

@Sendable func rambleTranscriptVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "joinTranscript":
        let joined = Ramble.joinTranscript(try a(0), try a(1))
        return object(["text": .string(joined.text), "partialStart": try json(joined.partialStart)])
    case "caption":
        let parts = try a.values.count > 2 ? Ramble.caption(a(0), a(1), limit: a(2)) : Ramble.caption(a(0), a(1))
        return .array(parts.map { part in
            let kind: JSONValue = switch part.kind {
            case nil: .null
            case .command: "command"
            case let .metadata(kind)?: .string(kind.rawValue)
            }
            return object(["text": .string(part.text), "kind": kind])
        })
    default: throw unknown(fn)
    }
}

@Sendable func orderVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "moveOrders":
        let orders = Order.moveOrders(try a(0, as: [Project].self), try a(1), try a(2))
        return .array(try orders.map { object(["id": .string($0.id), "order": try json($0.order)]) })
    default: throw unknown(fn)
    }
}

@Sendable func sharedLinkVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "sharedGroups": return try json(SharedLink.groups(a(0), in: a.zone))
    case "sharedTitle": return try json(SharedLink.title(a(0)))
    default: throw unknown(fn)
    }
}

@Sendable func reactionsVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "react": return try json(Reactions.react(a(0), a(1), a(2), a(3), a(4)))
    case "reactionGroups": return try json(Reactions.reactionGroups(a(0)))
    default: throw unknown(fn)
    }
}

@Sendable func markdownVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "parseMarkdown": return try json(Markdown.parseMarkdown(a(0)))
    default: throw unknown(fn)
    }
}

@Sendable func calendarVector(_ fn: String, _ a: Args) throws -> JSONValue {
    switch fn {
    case "weekStart": return try json(CalendarGrid.weekStart(a(0)))
    case "weekStrip": return try json(CalendarGrid.weekStrip(a(0)))
    case "calendarDays": return try json(CalendarGrid.calendarDays(a(0), a(1)))
    case "stepCalendar": return try json(CalendarGrid.stepCalendar(a(0), a(1), a(2)))
    case "calendarRangeTitle": return try json(CalendarGrid.rangeTitle(a(0)))
    case "timeToMinutes": return try json(CalendarGrid.timeToMinutes(a(0)))
    case "minutesToTime": return try json(CalendarGrid.minutesToTime(a(0, as: Double.self)))
    case "snapMinutes":
        return try a.values.count > 1
            ? json(CalendarGrid.snapMinutes(a(0), step: a(1)))
            : json(CalendarGrid.snapMinutes(a(0)))
    case "floorMinutes":
        return try a.values.count > 1
            ? json(CalendarGrid.floorMinutes(a(0), step: a(1)))
            : json(CalendarGrid.floorMinutes(a(0)))
    case "minuteAtOffset":
        return try a.values.count > 2
            ? json(CalendarGrid.minuteAtOffset(a(0), hourHeight: a(1), step: a(2)))
            : json(CalendarGrid.minuteAtOffset(a(0), hourHeight: a(1)))
    case "slotTimeAtOffset":
        return try a.values.count > 2
            ? json(CalendarGrid.slotTimeAtOffset(a(0), hourHeight: a(1), step: a(2)))
            : json(CalendarGrid.slotTimeAtOffset(a(0), hourHeight: a(1)))
    case "canDragCalendarTask": return try json(CalendarGrid.canDrag(a(0)))
    case "calendarDropDue": return try json(CalendarGrid.dropDue(a(0), minute: a(1, as: Double?.self)))
    case "calendarScrollMinute": return try json(CalendarGrid.scrollMinute(viewingToday: a(0), nowMinutes: a(1)))
    case "calendarDayTasks":
        let zone = try a.values.count > 4 ? a.timeZone(4) : a.zone
        return try json(CalendarGrid.dayTasks(a(0), days: a(1), today: a(2), filtered: a(3), in: zone))
    case "calendarUnscheduled":
        let zone = try a.values.count > 3 ? a.timeZone(3) : a.zone
        return try json(CalendarGrid.unscheduled(a(0), today: a(1), filtered: a(2), in: zone))
    case "calendarCandidates":
        let zone = try a.values.count > 3 ? a.timeZone(3) : a.zone
        return try json(CalendarGrid.candidates(a(0), days: a(1), today: a(2), in: zone))
    case "layoutBlocks": return try json(CalendarGrid.layoutBlocks(a(0)))
    default: throw unknown(fn)
    }
}
