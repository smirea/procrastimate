import Foundation

/// Ports `shared/calendar.ts`: calendar date ranges, task bucketing, Plan tray lists, overlap column layout, and
/// drag-to-time snapping.
public enum CalendarGrid {
    public typealias Span = API.CalendarSpan
    public typealias BlockInput = API.CalendarBlockInput
    public typealias BlockLayout = API.CalendarBlockLayout
    public typealias DayTasks = API.CalendarDayTasks
    public typealias Unscheduled = API.CalendarUnscheduled

    public static let defaultBlockMinutes = SharedConstants.calendarDefaultBlockMinutes
    public static let snapMinutesStep = SharedConstants.calendarSnapMinutes
    public static let slotMinutesStep = SharedConstants.calendarSlotMinutes
    public static let minEventMinutes = SharedConstants.calendarMinEventMinutes
    public static let defaultScrollMinute = SharedConstants.calendarDefaultScrollMinute

    private static let dayMinutes = 24 * 60

    private static let fullMonths = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ]
    private static let shortMonths = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]

    /// Monday of the week containing `date`, matching ProcrastiMate's Monday-first weeks.
    public static func weekStart(_ date: DateKey) -> DateKey {
        Dates.addDays(date, -Dates.mondayIndex(Dates.weekdayOf(date)))
    }

    /// Seven consecutive days Monday through Sunday for the week containing `anchor`.
    public static func weekStrip(_ anchor: DateKey) -> [DateKey] {
        let start = weekStart(anchor)
        return (0..<7).map { Dates.addDays(start, $0) }
    }

    /// Visible days for `span` anchored at `anchor`: 1 day, 3 consecutive days, or the Monday–Sunday week.
    public static func calendarDays(_ anchor: DateKey, _ span: Span) -> [DateKey] {
        switch span {
        case .day: [anchor]
        case .threeDays: [anchor, Dates.addDays(anchor, 1), Dates.addDays(anchor, 2)]
        case .week: weekStrip(anchor)
        }
    }

    /// Moves `anchor` forward or back by `delta` pages for `span`.
    public static func stepCalendar(_ anchor: DateKey, _ span: Span, _ delta: Int) -> DateKey {
        switch span {
        case .day: Dates.addDays(anchor, delta)
        case .threeDays: Dates.addDays(anchor, delta * 3)
        case .week: Dates.addDays(anchor, delta * 7)
        }
    }

    /// Header title for the visible range: `October 2026`, `Oct – Nov 2026`, or `Dec 2026 – Jan 2027`.
    public static func rangeTitle(_ days: [DateKey]) -> String {
        guard let first = days.first, let last = days.last else { return "" }
        let (y1, m1, _) = Dates.parts(first)
        let (y2, m2, _) = Dates.parts(last)
        if y1 == y2 && m1 == m2 { return "\(fullMonths[m1 - 1]) \(y1)" }
        if y1 == y2 { return "\(shortMonths[m1 - 1]) – \(shortMonths[m2 - 1]) \(y1)" }
        return "\(shortMonths[m1 - 1]) \(y1) – \(shortMonths[m2 - 1]) \(y2)"
    }

    public static func timeToMinutes(_ time: TimeOfDay) -> Int {
        let (h, m) = Format.hoursMinutes(time)
        return h * 60 + m
    }

    public static func minutesToTime(_ minutes: Double) -> TimeOfDay {
        minutesToTime(Int(minutes))
    }

    public static func minutesToTime(_ minutes: Int) -> TimeOfDay {
        let clamped = max(0, min(dayMinutes - 1, minutes))
        return Dates.toTimeOfDay(hours: clamped / 60, minutes: clamped % 60)
    }

    /// Rounds minutes to the nearest `step`, clamped so a dropped block stays inside the day.
    public static func snapMinutes(_ rawMinutes: Double, step: Int = snapMinutesStep) -> Int {
        let snapped = Int(floor(rawMinutes / Double(step) + 0.5)) * step
        return max(0, min(dayMinutes - step, snapped))
    }

    /// Floors minutes to the start of its `step`-minute slot, clamped inside the day.
    public static func floorMinutes(_ rawMinutes: Double, step: Int = slotMinutesStep) -> Int {
        let floored = Int(floor(rawMinutes / Double(step))) * step
        return max(0, min(dayMinutes - step, floored))
    }

    public static func minuteAtOffset(_ offsetY: Double, hourHeight: Double, step: Int = snapMinutesStep) -> Int {
        guard hourHeight > 0 else { return 0 }
        return snapMinutes((offsetY / hourHeight) * 60, step: step)
    }

    public static func slotTimeAtOffset(_ offsetY: Double, hourHeight: Double, step: Int = slotMinutesStep) -> TimeOfDay {
        guard hourHeight > 0 else { return "00:00" }
        return minutesToTime(floorMinutes((offsetY / hourHeight) * 60, step: step))
    }

    /// Event-anchored tasks follow their calendar event rather than an editable due date, so they cannot be dragged.
    public static func canDrag(_ task: TaskItem) -> Bool {
        task.event == nil
    }

    /// The `Due` written when a task drops on `date` at `minute` (or nil for the all-day strip).
    public static func dropDue(_ date: DateKey, minute: Double?) -> Due {
        Due(date: date, time: minute.map { minutesToTime(snapMinutes($0)) })
    }

    public static func dropDue(_ date: DateKey, minute: Int?) -> Due {
        dropDue(date, minute: minute.map(Double.init))
    }

    /// Initial vertical scroll anchor in minutes: 1 hour before now when viewing today, else 7:00 AM.
    public static func scrollMinute(viewingToday: Bool, nowMinutes: Int) -> Int {
        guard viewingToday else { return defaultScrollMinute }
        let hour = Int(floor(Double(nowMinutes - 60) / 60))
        return max(0, min(18 * 60, hour * 60))
    }

    /// Buckets open tasks into all-day and timed lists for each visible day.
    public static func dayTasks(
        _ tasks: [TaskItem],
        days: [DateKey],
        today: DateKey,
        filtered: Views.DueFilter? = nil,
        in zone: TimeZone
    ) -> [DayTasks] {
        let open = Triggers.openTasks(tasks)
        let visible = filtered.map { ListFilters.filterTasks(open, $0.filter, me: $0.me) } ?? open
        var allDayByDay = Dictionary(uniqueKeysWithValues: days.map { ($0, [TaskItem]()) })
        var timedByDay = Dictionary(uniqueKeysWithValues: days.map { ($0, [(task: TaskItem, minutes: Int)]()) })

        for task in visible {
            guard let due = Triggers.scheduledDue(task, today, in: zone), allDayByDay[due.date] != nil else { continue }
            if let time = due.time {
                timedByDay[due.date]!.append((task, timeToMinutes(time)))
            } else {
                allDayByDay[due.date]!.append(task)
            }
        }

        return days.map { date in
            let allDay = allDayByDay[date]!.sorted { a, b in
                if a.priority != b.priority { return a.priority.rawValue < b.priority.rawValue }
                if a.createdAt != b.createdAt { return a.createdAt < b.createdAt }
                return a.id < b.id
            }
            let timed = timedByDay[date]!.sorted { a, b in
                if a.minutes != b.minutes { return a.minutes < b.minutes }
                if a.task.priority != b.task.priority { return a.task.priority.rawValue < b.task.priority.rawValue }
                if a.task.createdAt != b.task.createdAt { return a.task.createdAt < b.task.createdAt }
                return a.task.id < b.task.id
            }.map(\.task)
            return DayTasks(date: date, allDay: allDay, timed: timed)
        }
    }

    /// Tasks for the Plan / Unscheduled panel: overdue tasks (oldest first, subtasks hidden when an ancestor is
    /// already overdue) and all undated top-level open tasks across Inbox and projects (newest first).
    public static func unscheduled(
        _ tasks: [TaskItem],
        today: DateKey,
        filtered: Views.DueFilter? = nil,
        in zone: TimeZone
    ) -> Unscheduled {
        let open = Triggers.openTasks(tasks)
        let visible = filtered.map { ListFilters.filterTasks(open, $0.filter, me: $0.me) } ?? open
        let byId = Dictionary(uniqueKeysWithValues: open.map { ($0.id, $0) })
        var overdueDues: [String: Due] = [:]
        for task in visible {
            if let due = Triggers.scheduledDue(task, today, in: zone), due.date < today {
                overdueDues[task.id] = due
            }
        }
        let overdue = visible.filter { task in
            overdueDues[task.id] != nil && !Triggers.ancestors(of: task, in: byId).contains { overdueDues[$0.id] != nil }
        }.sorted { a, b in
            let ad = overdueDues[a.id]!
            let bd = overdueDues[b.id]!
            let aKey = "\(ad.date) \(ad.time ?? "99:99")"
            let bKey = "\(bd.date) \(bd.time ?? "99:99")"
            if aKey != bKey { return aKey < bKey }
            if a.priority != b.priority { return a.priority.rawValue < b.priority.rawValue }
            if a.createdAt != b.createdAt { return a.createdAt < b.createdAt }
            return a.id < b.id
        }
        let noDate = visible.filter { task in
            task.parentId == nil && Triggers.scheduledDue(task, today, in: zone) == nil
        }.sorted { a, b in
            if a.createdAt != b.createdAt { return a.createdAt > b.createdAt }
            return a.id < b.id
        }
        return Unscheduled(overdue: overdue, noDate: noDate)
    }

    /// Open tasks relevant to the calendar filter menu: tasks on visible days, overdue tasks, and undated top-level tasks.
    public static func candidates(
        _ tasks: [TaskItem],
        days: [DateKey],
        today: DateKey,
        in zone: TimeZone
    ) -> [TaskItem] {
        let daySet = Set(days)
        return Triggers.openTasks(tasks).filter { task in
            guard let due = Triggers.scheduledDue(task, today, in: zone) else { return task.parentId == nil }
            return due.date < today || daySet.contains(due.date)
        }
    }

    /// Assigns side-by-side columns to overlapping timed blocks using connected overlap clusters.
    public static func layoutBlocks(_ items: [BlockInput]) -> [BlockLayout] {
        guard !items.isEmpty else { return [] }
        let normalized = items.map { item -> BlockInput in
            let start = max(0, min(dayMinutes - 1, item.startMinute))
            let end = max(start + 1, min(dayMinutes, item.endMinute))
            return BlockInput(id: item.id, startMinute: start, endMinute: end, rank: item.rank)
        }.sorted { a, b in
            if a.startMinute != b.startMinute { return a.startMinute < b.startMinute }
            if a.endMinute != b.endMinute { return a.endMinute > b.endMinute }
            if a.rank != b.rank { return a.rank < b.rank }
            return a.id < b.id
        }

        var out: [BlockLayout] = []
        var cluster: [BlockInput] = []
        var clusterEnd = -1

        func flush() {
            guard !cluster.isEmpty else { return }
            var columnEnds: [Int] = []
            var placed: [(item: BlockInput, column: Int)] = []
            for item in cluster {
                let col: Int
                if let reusable = columnEnds.firstIndex(where: { $0 <= item.startMinute }) {
                    col = reusable
                    columnEnds[col] = item.endMinute
                } else {
                    col = columnEnds.count
                    columnEnds.append(item.endMinute)
                }
                placed.append((item, col))
            }
            let columns = columnEnds.count
            for entry in placed {
                out.append(BlockLayout(
                    id: entry.item.id,
                    startMinute: entry.item.startMinute,
                    endMinute: entry.item.endMinute,
                    column: entry.column,
                    columns: columns
                ))
            }
            cluster.removeAll(keepingCapacity: true)
            clusterEnd = -1
        }

        for item in normalized {
            if !cluster.isEmpty && item.startMinute >= clusterEnd { flush() }
            cluster.append(item)
            clusterEnd = max(clusterEnd, item.endMinute)
        }
        flush()
        return out
    }
}
