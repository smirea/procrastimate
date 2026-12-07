import Core
import EventKit
import Foundation
import Observation
import SwiftUI
import UIKit

/// A read-only Apple Calendar event projected onto one day for the Calendar view.
struct CalendarEventItem: Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let calendarName: String
    let color: Color?
    let date: DateKey
    let isAllDay: Bool
    let startMinute: Int?
    let endMinute: Int?
    let location: String?
}

struct AppleCalendarOption: Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let color: Color
}

struct AppleCalendarGroup: Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let calendars: [AppleCalendarOption]
}

/// The calendar half of event tasks and read-only Apple Calendar events: the events the picker and Calendar view read,
/// the `TaskEvent` a pick saves, and the refresh that keeps every open event task on its event's current times.
@MainActor @Observable
final class CalendarSync {
    static let window: TimeInterval = 60 * 86400
    static let seriesLimit = 10
    static let connectedKey = "procrastimate-apple-calendar-connected"
    static let hiddenCalendarsKey = "procrastimate-hidden-calendars"

    private(set) var access = EKEventStore.authorizationStatus(for: .event)
    private(set) var revision = 0
    /// Device-local preference for showing Apple Calendar events in the Calendar view. Defaults to `true` so existing
    /// installs with EventKit permission keep showing events on upgrade; disconnecting hides Calendar view events
    /// without affecting event-anchored tasks.
    private(set) var appleCalendarConnected: Bool
    /// Device-local set of `EKCalendar.calendarIdentifier` values hidden from the Calendar view. Storing hidden IDs
    /// instead of shown IDs keeps newly added Apple Calendars visible by default.
    private(set) var hiddenCalendarIDs: Set<String>
    /// Cached snapshot of EventKit calendars so view renders (including drag frames) never hit EventKit IPC.
    private(set) var calendarGroups: [AppleCalendarGroup] = []

    @ObservationIgnored let eventStore = EKEventStore()
    @ObservationIgnored private let store: Store
    @ObservationIgnored private let clock: AppClock

    init(store: Store, clock: AppClock) {
        self.store = store
        self.clock = clock
        self.appleCalendarConnected = UserDefaults.standard.object(forKey: Self.connectedKey) as? Bool ?? true
        self.hiddenCalendarIDs = Set(UserDefaults.standard.stringArray(forKey: Self.hiddenCalendarsKey) ?? [])
        refreshCalendars()
    }

    var granted: Bool { access == .fullAccess }
    var showsAppleCalendar: Bool { granted && appleCalendarConnected }
    var needsAccessPrompt: Bool { !granted && (access == .notDetermined || access == .writeOnly) }
    var accessDenied: Bool { !granted && (access == .denied || access == .restricted) }

    func requestAccess() async {
        guard access == .notDetermined || access == .writeOnly else { return }
        _ = try? await eventStore.requestFullAccessToEvents()
        access = EKEventStore.authorizationStatus(for: .event)
        refreshCalendars()
        revision += 1
    }

    func connectAppleCalendar() async {
        access = EKEventStore.authorizationStatus(for: .event)
        if access == .notDetermined || access == .writeOnly {
            _ = try? await eventStore.requestFullAccessToEvents()
            access = EKEventStore.authorizationStatus(for: .event)
        }
        refreshCalendars()
        if granted {
            appleCalendarConnected = true
            UserDefaults.standard.set(true, forKey: Self.connectedKey)
        }
        revision += 1
    }

    func disconnectAppleCalendar() {
        guard appleCalendarConnected else { return }
        appleCalendarConnected = false
        UserDefaults.standard.set(false, forKey: Self.connectedKey)
        revision += 1
    }

    func openSystemSettings() async {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        await UIApplication.shared.open(url)
    }

    func isCalendarVisible(_ id: String) -> Bool {
        !hiddenCalendarIDs.contains(id)
    }

    func setCalendarVisible(_ id: String, _ visible: Bool) {
        let next = AppleCalendarSelection.setVisible(id, visible: visible, hiddenIDs: hiddenCalendarIDs)
        guard next != hiddenCalendarIDs else { return }
        hiddenCalendarIDs = next
        persistHiddenCalendars()
        revision += 1
    }

    func showAllCalendars() {
        let next = AppleCalendarSelection.showAll()
        guard next != hiddenCalendarIDs else { return }
        hiddenCalendarIDs = next
        persistHiddenCalendars()
        revision += 1
    }

    func hideAllCalendars() {
        let ids = calendarGroups.flatMap { $0.calendars.map(\.id) }
        let next = AppleCalendarSelection.hideAll(ids)
        guard next != hiddenCalendarIDs else { return }
        hiddenCalendarIDs = next
        persistHiddenCalendars()
        revision += 1
    }

    func calendarCounts() -> (visible: Int, total: Int) {
        guard granted else { return (0, 0) }
        let ids = calendarGroups.flatMap { $0.calendars.map(\.id) }
        let visible = AppleCalendarSelection.visibleIDs(
            from: ids,
            connected: appleCalendarConnected,
            hiddenIDs: hiddenCalendarIDs
        )
        return (visible.count, ids.count)
    }

    func reload() {
        access = EKEventStore.authorizationStatus(for: .event)
        refreshCalendars()
        revision += 1
    }

    private func refreshCalendars() {
        guard granted else {
            if !calendarGroups.isEmpty { calendarGroups = [] }
            return
        }
        let raw = eventStore.calendars(for: .event)
        var colors: [String: Color] = [:]
        let entries = raw.map { cal -> AppleCalendarSelection.Entry in
            let cg: CGColor? = cal.cgColor
            colors[cal.calendarIdentifier] = cg.map(Color.init(cgColor:)) ?? .toneWeek
            let source: EKSource? = cal.source
            return AppleCalendarSelection.Entry(
                id: cal.calendarIdentifier,
                title: cal.title,
                sourceID: source?.sourceIdentifier ?? "other",
                sourceTitle: source?.title ?? "",
                sourceKind: Self.sourceKind(source?.sourceType)
            )
        }
        let next = AppleCalendarSelection.grouped(entries).map { group in
            AppleCalendarGroup(
                id: group.id,
                title: group.title,
                calendars: group.calendars.map { entry in
                    AppleCalendarOption(
                        id: entry.id,
                        title: entry.title,
                        color: colors[entry.id] ?? .toneWeek
                    )
                }
            )
        }
        if next != calendarGroups { calendarGroups = next }
    }

    private func persistHiddenCalendars() {
        if hiddenCalendarIDs.isEmpty {
            UserDefaults.standard.removeObject(forKey: Self.hiddenCalendarsKey)
        } else {
            UserDefaults.standard.set(Array(hiddenCalendarIDs).sorted(), forKey: Self.hiddenCalendarsKey)
        }
    }

    private static func sourceKind(_ type: EKSourceType?) -> AppleCalendarSelection.SourceKind {
        switch type {
        case .subscribed: .subscribed
        case .birthdays: .birthdays
        default: .account
        }
    }

    /// Read-only Apple Calendar events grouped by `DateKey` for the visible days. Never prompts for access.
    func events(for days: [DateKey]) -> [DateKey: [CalendarEventItem]] {
        guard showsAppleCalendar, !days.isEmpty else { return [:] }
        let allCalendars = eventStore.calendars(for: .event)
        let visibleIDs = AppleCalendarSelection.visibleIDs(
            from: allCalendars.map(\.calendarIdentifier),
            connected: appleCalendarConnected,
            hiddenIDs: hiddenCalendarIDs
        )
        let visibleCalendars = allCalendars.filter { visibleIDs.contains($0.calendarIdentifier) }
        // EventKit treats both `nil` and an empty array as "all calendars", so short-circuit when none are visible.
        guard !visibleCalendars.isEmpty else { return [:] }

        let sorted = days.sorted()
        guard let first = sorted.first, let last = sorted.last else { return [:] }
        let rangeStart = Dates.fromDateKey(first, in: clock.timeZone)
        let rangeEnd = Dates.fromDateKey(Dates.addDays(last, 1), in: clock.timeZone)
        let fetched = events(from: rangeStart, to: rangeEnd, calendars: visibleCalendars)
        guard !fetched.isEmpty else { return [:] }

        var cal = Foundation.Calendar(identifier: .gregorian)
        cal.timeZone = clock.timeZone

        var result: [DateKey: [CalendarEventItem]] = [:]
        for day in sorted {
            let dayStart = Dates.fromDateKey(day, in: clock.timeZone)
            let dayEnd = Dates.fromDateKey(Dates.addDays(day, 1), in: clock.timeZone)
            var items: [CalendarEventItem] = []
            var seen = Set<String>()

            for event in fetched {
                let overlaps = event.startDate == event.endDate
                    ? (event.startDate >= dayStart && event.startDate < dayEnd)
                    : (event.startDate < dayEnd && event.endDate > dayStart)
                guard overlaps else { continue }

                let rawId = "\(Self.id(event))|\(event.occurrenceDate.epochMilliseconds)|\(day)"
                guard seen.insert(rawId).inserted else { continue }

                let clippedStart = max(event.startDate, dayStart)
                let clippedEnd = min(event.endDate, dayEnd)
                let fullDay = event.isAllDay || (clippedStart <= dayStart && clippedEnd >= dayEnd)
                let startMinute: Int?
                let endMinute: Int?
                if fullDay {
                    startMinute = nil
                    endMinute = nil
                } else {
                    let s = cal.dateComponents([.hour, .minute], from: clippedStart)
                    let sMin = (s.hour ?? 0) * 60 + (s.minute ?? 0)
                    let rawEnd: Int
                    if clippedEnd >= dayEnd {
                        rawEnd = 1440
                    } else {
                        let e = cal.dateComponents([.hour, .minute], from: clippedEnd)
                        rawEnd = (e.hour ?? 0) * 60 + (e.minute ?? 0)
                    }
                    let clampedStart = max(0, min(1439, sMin))
                    startMinute = clampedStart
                    endMinute = max(clampedStart, min(1440, rawEnd))
                }

                let trimmedTitle = event.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let trimmedLocation = event.location?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                items.append(CalendarEventItem(
                    id: rawId,
                    title: trimmedTitle.isEmpty ? "Event" : trimmedTitle,
                    calendarName: AppleCalendarSelection.clean(event.calendar?.title ?? "", fallback: "Calendar"),
                    color: event.calendar?.cgColor.map { Color(cgColor: $0) },
                    date: day,
                    isAllDay: fullDay,
                    startMinute: startMinute,
                    endMinute: endMinute,
                    location: trimmedLocation.isEmpty ? nil : trimmedLocation
                ))
            }

            items.sort { a, b in
                if a.isAllDay != b.isAllDay { return a.isAllDay }
                if let asMin = a.startMinute, let bsMin = b.startMinute, asMin != bsMin { return asMin < bsMin }
                if let aeMin = a.endMinute, let beMin = b.endMinute, aeMin != beMin { return aeMin < beMin }
                return a.title.localizedCaseInsensitiveCompare(b.title) == .orderedAscending
            }
            if !items.isEmpty { result[day] = items }
        }
        return result
    }

    private var startOfToday: Date { Dates.fromDateKey(clock.today, in: clock.timeZone) }

    /// Every event from the start of today through the next 60 days, each occurrence of a repeating one on its own.
    func upcomingEvents() -> [EKEvent] {
        guard granted else { return [] }
        return events(from: startOfToday, to: startOfToday.addingTimeInterval(Self.window))
    }

    private func events(from start: Date, to end: Date, calendars: [EKCalendar]? = nil) -> [EKEvent] {
        eventStore.events(matching: eventStore.predicateForEvents(withStart: start, end: end, calendars: calendars))
            .sorted { $0.startDate < $1.startDate }
    }

    /// A moved occurrence of a repeating event is detached, and its identifiers gain a `/RID=<date>` suffix, so the
    /// series is named by what comes before it.
    static func id(_ event: EKEvent) -> String {
        seriesID(event.calendarItemExternalIdentifier ?? event.eventIdentifier ?? "")
    }

    /// A moved occurrence reports no recurrence rules of its own, yet still belongs to its series.
    static func repeats(_ event: EKEvent) -> Bool {
        event.hasRecurrenceRules || event.isDetached
    }

    private static func seriesID(_ id: String) -> String {
        id.range(of: "/RID=").map { String(id[..<$0.lowerBound]) } ?? id
    }

    static func occurrence(_ event: EKEvent) -> EventOccurrence {
        EventOccurrence(
            start: event.startDate.epochMilliseconds,
            end: event.endDate.epochMilliseconds,
            original: event.occurrenceDate.epochMilliseconds
        )
    }

    private static func matches(_ event: EKEvent, _ id: String) -> Bool {
        [event.calendarItemExternalIdentifier, event.eventIdentifier].contains { $0.map(seriesID) == id }
    }

    /// What picking `event` saves. A repeating event follows its series unless pinned to this one occurrence, which its
    /// original date finds again after a move.
    func taskEvent(_ event: EKEvent, timing: EventTiming, onlyThis: Bool, upcoming: [EKEvent]) -> TaskEvent {
        let id = Self.id(event)
        let repeating = Self.repeats(event)
        let series = repeating && !onlyThis
        let listed = upcoming.filter { Self.matches($0, id) }.prefix(Self.seriesLimit).map(Self.occurrence)
        return TaskEvent(
            id: id,
            title: event.title ?? "Event",
            allDay: event.isAllDay,
            series: series,
            edge: timing.edge,
            minutes: timing.minutes,
            occurrences: series && !listed.isEmpty ? Array(listed) : [Self.occurrence(event)]
        )
    }

    /// Rewrites each open event task whose event changed in the calendar. It never asks for access, and a task whose
    /// event is gone keeps what it had.
    func sync() {
        access = EKEventStore.authorizationStatus(for: .event)
        refreshCalendars()
        revision += 1
        guard granted else { return }
        let tasks = store.openTasks.filter { $0.event != nil }
        guard !tasks.isEmpty else { return }
        let upcoming = upcomingEvents()
        for task in tasks {
            guard let event = task.event, let next = refreshed(event, upcoming), next != event else { continue }
            store.updateTask(task.id, TaskPatch(event: .some(next)))
        }
    }

    /// A series resumes at the occurrence the task is on, so the ones completing dropped stay dropped. Any other task
    /// finds its one occurrence by its original date, or a plain event by its id after it moves.
    private func refreshed(_ event: TaskEvent, _ upcoming: [EKEvent]) -> TaskEvent? {
        let current = event.occurrences[0].original
        let found: [EKEvent]
        let listed = { upcoming.first { Self.matches($0, event.id) && $0.occurrenceDate.epochMilliseconds == current } }
        if event.series {
            found = upcoming.filter { Self.matches($0, event.id) && $0.occurrenceDate.epochMilliseconds >= current }
        } else if let occurrence = listed() ?? occurrence(event.id, current) {
            // The upcoming window already read once answers for most tasks; the wider per-task query is the fallback.
            found = [occurrence]
        } else {
            found = plainEvent(event.id).flatMap { Self.repeats($0) ? nil : [$0] } ?? []
        }
        guard let first = found.first else { return nil }
        var next = event
        next.title = first.title ?? event.title
        next.allDay = first.isAllDay
        next.occurrences = Array(found.prefix(Self.seriesLimit).map(Self.occurrence))
        return next
    }

    private func occurrence(_ id: String, _ occurrenceDate: Int) -> EKEvent? {
        let original = Date(epochMilliseconds: occurrenceDate)
        let start = min(startOfToday, original).addingTimeInterval(-7 * 86400)
        let end = max(startOfToday, original).addingTimeInterval(Self.window)
        return events(from: start, to: end).first {
            Self.matches($0, id) && $0.occurrenceDate.epochMilliseconds == occurrenceDate
        }
    }

    private func plainEvent(_ id: String) -> EKEvent? {
        eventStore.calendarItems(withExternalIdentifier: id).lazy.compactMap { $0 as? EKEvent }.first
            ?? eventStore.event(withIdentifier: id)
    }
}
