import Core
import EventKit
import Foundation
import UIKit

/// DEBUG-only. The simulator has no way to tap, so `PROCRASTIMATE_DEMO` seeds place and event tasks through the store,
/// adds calendar events through EventKit, and opens the screen to screenshot. Release builds omit it.
///
/// Space-separated words: `seed`, `rows` (labeled tasks with long titles, for the two-line row, a parent with open subtasks, and a saved place `gym`), `subtasks` (a parent due today with a subtask due today, and an undated parent with one), `filtered` (a priority 4 parent due today with a priority 1 subtask due today, another priority 1 task, and a completed parent with an open subtask), `move` (shifts the next Standup an hour later, then logs what the task holds), `tasklinks` (Pay rent, a task whose title links to it by its web URL, and one linking to a task that does not exist),
/// `browse`, `sections` (see `SectionsDemo`), `details:<task title>`, `link:<share token>`, `sharing` (see `SharingDemo`), `sheet:location`, `sheet:event`, and
/// `query:<words with + for spaces>` for the first location search.
enum PlacesDemo {
    static var words: [String] {
        #if DEBUG
        ProcessInfo.processInfo.environment["PROCRASTIMATE_DEMO"]?.split(separator: " ").map(String.init) ?? []
        #else
        []
        #endif
    }

    static func has(_ word: String) -> Bool { words.contains(word) }

    static func value(_ key: String) -> String? {
        words.first { $0.hasPrefix("\(key):") }.map { String($0.dropFirst(key.count + 1)).replacingOccurrences(of: "+", with: " ") }
    }

    @MainActor private static var queryTaken = false

    /// The `query:` words prefill only the first location search, so a reopened sheet shows the place it picked.
    @MainActor static func takeQuery() -> String? {
        guard !queryTaken else { return nil }
        queryTaken = true
        return value("query")
    }

    @MainActor
    static func run(store: Store, calendar: CalendarSync, navigator: Navigator, clock: AppClock) async {
        #if DEBUG
        guard !words.isEmpty else { return }
        if has("seed") { await seed(store: store, calendar: calendar, clock: clock) }
        if has("calendar") { await seedCalendar(store: store, calendar: calendar, clock: clock) }
        if has("rows") { seedRows(store: store, clock: clock) }
        if has("subtasks") { seedSubtasks(store: store, clock: clock) }
        if has("filtered") { seedFiltered(store: store, clock: clock) }
        if has("tasklinks") { seedTaskLinks(store: store, clock: clock) }
        if has("move") { await move(store: store, calendar: calendar) }
        if has("browse") { navigator.tab = .browse }
        if has("nodate") { navigator.open(.noDate) }
        if has("pincalendar") {
            if !navigator.pins.contains(.calendar) { navigator.setPins(navigator.pins + [.calendar]) }
            navigator.tab = .pin(.calendar)
        }
        if has("opencalendar") { navigator.open(.calendar) }
        if has("search") { navigator.showSearch() }
        if let title = value("details"), let task = store.allTasks.first(where: { $0.title == title }) {
            navigator.sheet = .details(taskID: task.id)
        }
        // The simulator only hands the app a Universal Link once the domain's association file verifies.
        if let token = value("link") { navigator.sheet = .sharedLink(token: token) }
        if has("quickadd") { navigator.sheet = .quickAdd(navigator.listDefaults(store)) }
        if has("ramble") { navigator.sheet = .ramble(QuickAddDefaults()) }
        if let text = value("type") { await type(text) }
        #endif
    }

    #if DEBUG
    /// Types into the focused field one character at a time through `UIKeyInput`, the path the keyboard takes, then logs
    /// what the field holds.
    @MainActor
    private static func type(_ text: String) async {
        try? await Task.sleep(for: .seconds(1))
        guard let field = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap(\.windows)
            .lazy.compactMap({ firstResponder(in: $0) }).first else {
            NSLog("PlacesDemo type: no focused field")
            return
        }
        let cpuStart = PerfDemo.mainCPU()
        for character in text {
            field.insertText(String(character))
            try? await Task.sleep(for: .milliseconds(25))
        }
        try? await Task.sleep(for: .milliseconds(500))
        if let out = ProcessInfo.processInfo.environment["PROCRASTIMATE_TYPE_CPU"] {
            try? String(format: "%.1f\n", PerfDemo.mainCPU() - cpuStart).write(toFile: out, atomically: true, encoding: .utf8)
        }
        let typed = (field as? UITextView)?.text ?? (field as? UITextField)?.text ?? "?"
        NSLog("PlacesDemo typed: %@", typed)
    }

    @MainActor
    private static func firstResponder(in view: UIView) -> (UIView & UIKeyInput)? {
        if view.isFirstResponder, let input = view as? UIView & UIKeyInput { return input }
        return view.subviews.lazy.compactMap { firstResponder(in: $0) }.first
    }
    #endif

    #if DEBUG
    @MainActor
    private static func move(store: Store, calendar: CalendarSync) async {
        guard let standup = calendar.upcomingEvents().first(where: { $0.title == "Standup" }),
              let task = store.tasks.first(where: { $0.event?.title == "Standup" }) else { return }
        NSLog("PlacesDemo before move: %@", "\(task.event!.occurrences.prefix(2))")
        standup.startDate = standup.startDate.addingTimeInterval(3600)
        standup.endDate = standup.endDate.addingTimeInterval(3600)
        try? calendar.eventStore.save(standup, span: .thisEvent)
        try? await Task.sleep(for: .seconds(2))
        NSLog("PlacesDemo after move: %@", "\(store.task(task.id)!.event!.occurrences.prefix(2))")
    }

    @MainActor
    private static func seed(store: Store, calendar: CalendarSync, clock: AppClock) async {
        await calendar.requestAccess()
        let eventStore = calendar.eventStore
        if calendar.granted, !calendar.upcomingEvents().contains(where: { $0.title == "Standup" }), let target = eventStore.defaultCalendarForNewEvents {
            let today = Dates.fromDateKey(clock.today, in: clock.timeZone)
            let standup = EKEvent(eventStore: eventStore)
            standup.title = "Standup"
            standup.startDate = today.addingTimeInterval(10 * 3600 + 86400)
            standup.endDate = standup.startDate.addingTimeInterval(1800)
            standup.recurrenceRules = [EKRecurrenceRule(recurrenceWith: .daily, interval: 1, end: nil)]
            standup.calendar = target
            let dentist = EKEvent(eventStore: eventStore)
            dentist.title = "Dentist"
            dentist.startDate = today.addingTimeInterval(2 * 86400 + 15 * 3600)
            dentist.endDate = dentist.startDate.addingTimeInterval(3600)
            dentist.calendar = target
            do {
                try eventStore.save(standup, span: .futureEvents)
                try eventStore.save(dentist, span: .thisEvent)
            } catch {
                print("PlacesDemo could not save events: \(error)")
            }
        }
        seedEventTasks(store: store, calendar: calendar)
        guard !store.tasks.contains(where: { $0.title == "Buy oat milk" }) else { return }
        guard let milk = store.addTask(NewTask(title: "Buy oat milk")) else { return }
        store.updateTask(milk.id, TaskPatch(location: .some(TaskLocation(
            name: "Whole Foods Market", address: "20955 Stevens Creek Blvd, Cupertino",
            latitude: 37.3236, longitude: -122.0397, radius: 150, trigger: .arrive
        ))))
        guard let coffee = store.addTask(NewTask(title: "Try the seasonal blend")) else { return }
        store.updateTask(coffee.id, TaskPatch(location: .some(TaskLocation(
            name: "Philz Coffee", address: "20686 Stevens Creek Blvd, Cupertino",
            latitude: 37.3229, longitude: -122.0322, radius: 150, trigger: .during
        ))))
        guard let beans = store.addTask(NewTask(title: "Ask about decaf beans")) else { return }
        store.updateTask(beans.id, TaskPatch(location: .some(TaskLocation(
            name: "Philz Coffee", address: "20686 Stevens Creek Blvd, Cupertino",
            latitude: 37.3229, longitude: -122.0322, radius: 150, trigger: .during
        ))))
    }

    @MainActor
    private static func seedTaskLinks(store: Store, clock: AppClock) {
        guard !store.tasks.contains(where: { $0.title == "Pay rent" }) else { return }
        let today = Due(date: clock.today)
        guard let rent = store.addTask(NewTask(title: "Pay rent", due: today)) else { return }
        _ = store.addTask(NewTask(title: "See \(SharedConstants.appOrigin)/inbox?task=\(rent.id)", due: today))
        _ = store.addTask(NewTask(title: "Ask \(SharedConstants.appOrigin)/inbox?task=gone", due: today))
    }

    @MainActor
    private static func seedRows(store: Store, clock: AppClock) {
        guard !store.tasks.contains(where: { $0.title == "Buy milk" }) else { return }
        let home = store.addLabel("home"), errands = store.addLabel("errands"), work = store.addLabel("work")
        _ = store.savePlace("gym", SavedPlace(address: "10123 N Wolfe Rd, Cupertino", latitude: 37.3236, longitude: -122.0149, radius: 100))
        let today = Due(date: clock.today)
        let rows: [NewTask] = [
            NewTask(title: "Short task", labelIds: [home.id], due: today),
            NewTask(title: "Buy milk", due: today),
            NewTask(
                title: "Call the plumber about the leaking kitchen sink and ask whether they can come on Thursday morning",
                labelIds: [home.id, errands.id], due: today, priority: .p1
            ),
            NewTask(title: "Medium length title that needs a bit more room here", labelIds: [work.id, errands.id], due: today),
            NewTask(
                title: "An extremely long task title without labels that keeps going far past two lines so it must end in an ellipsis",
                due: today
            ),
        ]
        for row in rows { _ = store.addTask(row) }
        if let trip = store.addTask(NewTask(title: "Pack for trip", due: today)) {
            let items = ["Passport", "Charger", "Socks", "Toothbrush", "Sunglasses", "Beach towel"].compactMap { store.addTask(NewTask(title: $0), parentId: trip.id) }
            _ = store.completeTask(items[1].id)
        }
        if let food = store.addTask(NewTask(title: "Food Ideas:", due: today)) {
            _ = store.addTask(NewTask(title: "natto"), parentId: food.id)
        }
        if let lease = store.addTask(NewTask(title: "Read the lease", due: today)) {
            store.updateTask(lease.id, TaskPatch(notes: "Ask about late checkout, and whether the shuttle runs on Sundays before the museum opens"))
            if let sign = store.addTask(NewTask(title: "Sign it"), parentId: lease.id) { _ = store.completeTask(sign.id) }
        }
    }

    @MainActor
    private static func seedSubtasks(store: Store, clock: AppClock) {
        guard !store.tasks.contains(where: { $0.title == "Move" }) else { return }
        let today = Due(date: clock.today)
        if let move = store.addTask(NewTask(title: "Move", due: today)) {
            _ = store.addTask(NewTask(title: "Book van", due: today), parentId: move.id)
        }
        if let errands = store.addTask(NewTask(title: "Errands")) {
            _ = store.addTask(NewTask(title: "Buy milk", due: today), parentId: errands.id)
        }
    }

    @MainActor
    private static func seedFiltered(store: Store, clock: AppClock) {
        guard !store.tasks.contains(where: { $0.title == "Pay rent" }) else { return }
        let today = Due(date: clock.today)
        if let move = store.addTask(NewTask(title: "Move", due: today, priority: .p4)) {
            _ = store.addTask(NewTask(title: "Call movers", due: today, priority: .p1), parentId: move.id)
        }
        _ = store.addTask(NewTask(title: "Pay rent", due: today, priority: .p1))
        guard let trip = store.addTask(NewTask(title: "Trip")),
              let pack = store.addTask(NewTask(title: "Pack bags"), parentId: trip.id) else { return }
        _ = store.completeTask(trip.id)
        // Another device can leave a subtask open under a completed parent, which no store command does.
        var data = store.data(in: .own)
        data.tasks = data.tasks.map { $0.id == pack.id ? { var task = $0; task.completedAt = nil; return task }($0) : $0 }
        store.commit(data)
    }

    @MainActor
    private static func seedCalendar(store: Store, calendar: CalendarSync, clock: AppClock) async {
        let today = clock.today
        if !store.tasks.contains(where: { $0.title == "Design review" }) {
            let tasks: [NewTask] = [
                NewTask(title: "Call dentist", due: Due(date: Dates.addDays(today, -2), time: "09:30")),
                NewTask(title: "File expense report", due: Due(date: Dates.addDays(today, -1))),
                NewTask(title: "Research winter trip"),
                NewTask(title: "Pick up groceries", due: Due(date: today)),
                NewTask(title: "Design review", due: Due(date: today, time: "10:00"), priority: .p1),
                NewTask(title: "Prep sprint notes", due: Due(date: today, time: "10:00"), priority: .p3),
                NewTask(title: "Ship calendar feature", due: Due(date: today, time: "13:00"), priority: .p2),
                NewTask(title: "Team sync", due: Due(date: Dates.addDays(today, 1), time: "11:00")),
            ]
            for task in tasks { _ = store.addTask(task) }
        }

        await calendar.requestAccess()
        let eventStore = calendar.eventStore
        guard calendar.granted, let fallback = eventStore.defaultCalendarForNewEvents else { return }
        let work = demoCalendar(named: "Work", color: UIColor.systemIndigo.cgColor, in: eventStore) ?? fallback
        let personal = demoCalendar(named: "Personal", color: UIColor.systemPurple.cgColor, in: eventStore) ?? fallback
        let holidays = demoCalendar(named: "Holidays", color: UIColor.systemGreen.cgColor, in: eventStore) ?? fallback

        let dayStart = Dates.fromDateKey(today, in: clock.timeZone)
        let rangeEnd = Dates.fromDateKey(Dates.addDays(today, 3), in: clock.timeZone)
        let existing = eventStore.events(
            matching: eventStore.predicateForEvents(withStart: dayStart, end: rangeEnd, calendars: nil)
        )
        let existingTitles = Set(existing.compactMap(\.title))
        var changed = false

        func saveIfMissing(
            _ title: String,
            calendar target: EKCalendar,
            start: Date,
            end: Date,
            allDay: Bool = false,
            location: String? = nil
        ) {
            guard !existingTitles.contains(title) else { return }
            let event = EKEvent(eventStore: eventStore)
            event.title = title
            event.isAllDay = allDay
            event.startDate = start
            event.endDate = end
            event.location = location
            event.calendar = target
            do {
                try eventStore.save(event, span: .thisEvent)
                changed = true
            } catch {
                print("PlacesDemo could not save calendar demo event \(title): \(error)")
            }
        }

        saveIfMissing("Design Offsite", calendar: work, start: dayStart, end: dayStart, allDay: true)
        saveIfMissing(
            "1:1 with Alex",
            calendar: work,
            start: dayStart.addingTimeInterval(10 * 3600),
            end: dayStart.addingTimeInterval(10.5 * 3600)
        )
        saveIfMissing(
            "Product Roadmap",
            calendar: work,
            start: dayStart.addingTimeInterval(11 * 3600),
            end: dayStart.addingTimeInterval(12 * 3600),
            location: "Conf Room B"
        )
        saveIfMissing(
            "Gym Session",
            calendar: personal,
            start: dayStart.addingTimeInterval(12.25 * 3600),
            end: dayStart.addingTimeInterval(13 * 3600)
        )
        saveIfMissing("Company Holiday", calendar: holidays, start: dayStart, end: dayStart, allDay: true)
        saveIfMissing(
            "Holiday Kickoff",
            calendar: holidays,
            start: dayStart.addingTimeInterval(14 * 3600),
            end: dayStart.addingTimeInterval(15 * 3600)
        )
        let plusTwo = Dates.fromDateKey(Dates.addDays(today, 2), in: clock.timeZone)
        saveIfMissing("Long Weekend", calendar: holidays, start: plusTwo, end: plusTwo, allDay: true)

        if changed {
            calendar.reload()
        }
    }

    @MainActor
    private static func demoCalendar(named title: String, color: CGColor, in eventStore: EKEventStore) -> EKCalendar? {
        if let existing = eventStore.calendars(for: .event).first(where: { $0.title == title }) {
            return existing
        }
        guard let source = eventStore.defaultCalendarForNewEvents?.source
            ?? eventStore.sources.first(where: { $0.sourceType == .local }) else { return nil }
        let cal = EKCalendar(for: .event, eventStore: eventStore)
        cal.title = title
        cal.cgColor = color
        cal.source = source
        do {
            try eventStore.saveCalendar(cal, commit: true)
            return cal
        } catch {
            print("PlacesDemo could not create calendar \(title): \(error)")
            return nil
        }
    }

    @MainActor
    private static func seedEventTasks(store: Store, calendar: CalendarSync) {
        guard !store.tasks.contains(where: { $0.event != nil }) else { return }
        let upcoming = calendar.upcomingEvents()
        if let standup = upcoming.first(where: { $0.title == "Standup" }) {
            guard let notes = store.addTask(NewTask(title: "Post standup notes")) else { return }
            store.updateTask(notes.id, TaskPatch(
                reminders: [.before(minutes: 10)],
                event: .some(calendar.taskEvent(standup, timing: EventTiming(edge: .after, minutes: 15), onlyThis: false, upcoming: upcoming))
            ))
        }
        if let dentist = upcoming.first(where: { $0.title == "Dentist" }) {
            guard let floss = store.addTask(NewTask(title: "Floss first")) else { return }
            store.updateTask(floss.id, TaskPatch(
                event: .some(calendar.taskEvent(dentist, timing: EventTiming(edge: .before, minutes: 60), onlyThis: false, upcoming: upcoming))
            ))
        }
    }
    #endif
}
