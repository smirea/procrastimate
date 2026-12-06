import Core
import Feedback
import SwiftUI

struct CalendarTimeline: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(TaskActions.self) private var actions
    @Environment(\.clock) private var clock

    let days: [DateKey]
    let today: DateKey
    let dayTasks: [CalendarGrid.DayTasks]
    let eventsByDay: [DateKey: [CalendarEventItem]]
    let drag: CalendarDragState
    let scrollTrigger: Int
    let onSelectDay: (DateKey) -> Void
    let onAddSlot: (DateKey, TimeOfDay?) -> Void
    let onDrop: (TaskItem, CalendarDragState.Target) -> Void

    @State private var scrollPosition = ScrollPosition(y: 0)
    @State private var didInitialScroll = false
    @State private var selectedEvent: CalendarEventItem?

    private let hourHeight: CGFloat = 64
    private let gutterWidth: CGFloat = 52
    private let gridHeight: CGFloat = 24 * 64

    private var tasksByDate: [DateKey: CalendarGrid.DayTasks] {
        Dictionary(uniqueKeysWithValues: dayTasks.map { ($0.date, $0) })
    }

    var body: some View {
        VStack(spacing: 0) {
            if days.count > 1 {
                dayHeaderRow
                Divider().overlay(Color.glassEdge)
            }

            allDayStrip
            Divider().overlay(Color.glassEdge)

            ScrollView(.vertical) {
                HStack(alignment: .top, spacing: 0) {
                    hourGutter
                    dayColumns
                }
                .frame(height: gridHeight)
                .padding(.trailing, 6)
                .padding(.bottom, 24)
            }
            .scrollPosition($scrollPosition)
            .scrollDisabled(drag.active != nil)
            .onGeometryChange(for: CGRect.self) { proxy in
                proxy.frame(in: .named(CalendarDragState.space))
            } action: { rect in
                drag.timelineViewport = rect
                drag.columnsMinX = rect.minX + gutterWidth
                drag.columnsWidth = max(1, rect.width - gutterWidth - 6)
            }
            .onScrollGeometryChange(for: CGFloat.self) { geo in
                geo.contentOffset.y + geo.contentInsets.top
            } action: { _, offset in
                drag.scrollOffsetY = offset
            }
            .onAppear {
                drag.hourHeight = hourHeight
                if !didInitialScroll {
                    didInitialScroll = true
                    scrollToDefault(animated: false)
                }
            }
            .onChange(of: scrollTrigger) { _, _ in
                scrollToDefault(animated: true)
            }
            .task(id: drag.active != nil) {
                guard drag.active != nil else { return }
                while !Task.isCancelled && drag.active != nil {
                    let delta = drag.autoScrollDelta()
                    if delta != 0 {
                        let next = max(0, min(gridHeight - 200, drag.scrollOffsetY + delta))
                        scrollPosition.scrollTo(y: next)
                        if let loc = drag.active?.location {
                            drag.update(location: loc)
                        }
                    }
                    try? await Task.sleep(for: .milliseconds(24))
                }
            }
        }
        .background(Color.glassBg)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(Color.glassEdge, lineWidth: 1)
        )
        .padding(.horizontal, 12)
        .popover(item: $selectedEvent) { event in
            CalendarEventPopover(event: event, today: today)
                .presentationCompactAdaptation(.popover)
        }
        .feedback(self)
    }

    private var dayHeaderRow: some View {
        HStack(spacing: 0) {
            Color.clear.frame(width: gutterWidth, height: 1)
            HStack(spacing: 0) {
                ForEach(days, id: \.self) { date in
                    let isToday = date == today
                    let dayNum = Int(date.suffix(2)) ?? 0
                    let weekday = Format.weekdayNames[Dates.weekdayOf(date)]
                    Button {
                        onSelectDay(date)
                    } label: {
                        HStack(spacing: 4) {
                            Text(weekday)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(isToday ? Color.accent : Color.muted)
                            Text("\(dayNum)")
                                .font(.caption.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(isToday ? Color.onAccent : Color.ink)
                                .frame(width: 24, height: 24)
                                .background(isToday ? Color.accent : Color.clear, in: Circle())
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Format.calendarDay(date, today))
                }
            }
            .padding(.trailing, 6)
        }
    }

    private var maxAllDayItems: Int {
        days.reduce(0) { best, date in
            let tasks = tasksByDate[date]?.allDay.count ?? 0
            let events = (eventsByDay[date] ?? []).filter(\.isAllDay).count
            return max(best, tasks + events)
        }
    }

    @ViewBuilder private var allDayStrip: some View {
        if maxAllDayItems > 3 {
            ScrollView(.vertical) {
                allDayStripContent
            }
            .scrollDisabled(drag.active != nil)
            .frame(maxHeight: 132)
        } else {
            allDayStripContent
        }
    }

    private var allDayStripContent: some View {
        HStack(alignment: .top, spacing: 0) {
            Text("ALL DAY")
                .font(.system(size: 9.5, weight: .semibold))
                .tracking(0.4)
                .foregroundStyle(.faint)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .frame(width: gutterWidth, alignment: .trailing)
                .padding(.trailing, 6)
                .padding(.top, 10)

            HStack(alignment: .top, spacing: 0) {
                ForEach(Array(days.enumerated()), id: \.element) { index, date in
                    let allDayTasks = tasksByDate[date]?.allDay ?? []
                    let allDayEvents = (eventsByDay[date] ?? []).filter(\.isAllDay)
                    let dropActive = drag.active?.target == .allDay(date)

                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(allDayEvents) { event in
                            CalendarAllDayEventPill(event: event) { selectedEvent = event }
                        }
                        ForEach(allDayTasks) { task in
                            CalendarAllDayTaskPill(task: task, drag: drag, onDrop: onDrop)
                        }
                        Button {
                            onAddSlot(date, nil)
                        } label: {
                            Image(systemName: "plus")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(.faint)
                                .frame(maxWidth: .infinity, minHeight: allDayTasks.isEmpty && allDayEvents.isEmpty ? 26 : 18)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Add all-day task on \(Format.calendarDay(date, today))")
                        .accessibilityIdentifier("calendar-allday-add-\(date)")
                    }
                    .padding(.horizontal, 4)
                    .padding(.vertical, 5)
                    .frame(maxWidth: .infinity, minHeight: 36, alignment: .topLeading)
                    .background(dropActive ? Color.accent.opacity(0.14) : Color.clear)
                    .overlay(alignment: .leading) {
                        if index > 0 {
                            Rectangle().fill(Color.glassEdge).frame(width: 1)
                        }
                    }
                    .overlay {
                        if dropActive {
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .stroke(Color.accent, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                                .padding(2)
                        }
                    }
                    .onGeometryChange(for: CGRect.self) { proxy in
                        proxy.frame(in: .named(CalendarDragState.space))
                    } action: { rect in
                        drag.allDayFrames[date] = rect
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("calendar-allday-\(date)")
                }
            }
            .padding(.trailing, 6)
        }
    }

    private var hourGutter: some View {
        ZStack(alignment: .topTrailing) {
            Color.clear.frame(width: gutterWidth, height: gridHeight)
            ForEach(1..<24, id: \.self) { hour in
                Text(hourLabel(hour))
                    .font(.system(size: 10.5, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(.faint)
                    .padding(.trailing, 6)
                    .offset(y: CGFloat(hour) * hourHeight - 6)
            }
        }
        .accessibilityHidden(true)
    }

    private var dayColumns: some View {
        HStack(spacing: 0) {
            ForEach(Array(days.enumerated()), id: \.element) { index, date in
                dayColumn(date: date, showDivider: index > 0)
            }
        }
    }

    private func dayColumn(date: DateKey, showDivider: Bool) -> some View {
        let isToday = date == today
        let timedTasks = tasksByDate[date]?.timed ?? []
        let timedEvents = (eventsByDay[date] ?? []).filter { !$0.isAllDay && $0.startMinute != nil && $0.endMinute != nil }
        let blocks = combinedLayout(tasks: timedTasks, events: timedEvents)
        let dropMinute: Int? = {
            if case let .timed(targetDate, minute) = drag.active?.target, targetDate == date { return minute }
            return nil
        }()

        return GeometryReader { geo in
            let colWidth = geo.size.width
            ZStack(alignment: .topLeading) {
                if isToday {
                    Color.accent.opacity(0.035)
                }

                VStack(spacing: 0) {
                    ForEach(0..<24, id: \.self) { hour in
                        VStack(spacing: 0) {
                            slotButton(date: date, hour: hour, minute: 0, primaryId: true)
                            slotButton(date: date, hour: hour, minute: 30, primaryId: false)
                        }
                        .frame(height: hourHeight)
                        .overlay(alignment: .top) {
                            Rectangle().fill(Color.glassEdge).frame(height: 1)
                        }
                        .overlay(alignment: .center) {
                            Line()
                                .stroke(Color.glassEdge.opacity(0.75), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
                                .frame(height: 1)
                        }
                    }
                }

                if isToday {
                    TimelineView(.periodic(from: .now, by: 60)) { _ in
                        let mins = currentMinutes()
                        let y = (CGFloat(mins) / 60) * hourHeight
                        HStack(spacing: 0) {
                            Circle()
                                .fill(Color.toneOverdue)
                                .frame(width: 8, height: 8)
                                .offset(x: -4)
                            Rectangle()
                                .fill(Color.toneOverdue)
                                .frame(height: 1.5)
                        }
                        .offset(y: y - 4)
                        .allowsHitTesting(false)
                    }
                }

                if let dropMinute, let active = drag.active {
                    let y = (CGFloat(dropMinute) / 60) * hourHeight + 1
                    let h = max(28, (CGFloat(CalendarGrid.defaultBlockMinutes) / 60) * hourHeight - 2)
                    HStack(spacing: 6) {
                        Text(active.task.title)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.accent)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Text(Format.formatTime(CalendarGrid.minutesToTime(dropMinute)))
                            .font(.caption2.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(.accent)
                    }
                    .padding(.horizontal, 8)
                    .frame(width: max(0, colWidth - 4), height: h)
                    .background(Color.accent.opacity(0.16), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(Color.accent, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                    )
                    .offset(x: 2, y: y)
                    .allowsHitTesting(false)
                }

                ForEach(blocks) { block in
                    let y = (CGFloat(block.layout.startMinute) / 60) * hourHeight + 1
                    let h = max(28, (CGFloat(block.layout.endMinute - block.layout.startMinute) / 60) * hourHeight - 2)
                    let slotW = colWidth / CGFloat(max(1, block.layout.columns))
                    let x = CGFloat(block.layout.column) * slotW + 2
                    let w = max(20, slotW - 4)

                    switch block.kind {
                    case let .event(event):
                        CalendarTimedEventCard(
                            event: event,
                            width: w,
                            height: h,
                            singleDay: days.count == 1,
                            columns: block.layout.columns
                        ) {
                            selectedEvent = event
                        }
                        .offset(x: x, y: y)
                    case let .task(task):
                        CalendarTimedTaskCard(
                            task: task,
                            today: today,
                            showTime: days.count == 1 && block.layout.columns == 1,
                            compact: w < 90,
                            narrow: w < 54,
                            drag: drag,
                            onDrop: onDrop
                        )
                        .frame(width: w, height: h)
                        .offset(x: x, y: y)
                    }
                }
            }
            .overlay(alignment: .leading) {
                if showDivider {
                    Rectangle().fill(Color.glassEdge).frame(width: 1)
                }
            }
        }
        .frame(maxWidth: .infinity, minHeight: gridHeight, maxHeight: gridHeight)
    }

    private func slotButton(date: DateKey, hour: Int, minute: Int, primaryId: Bool) -> some View {
        let time = Dates.toTimeOfDay(hours: hour, minutes: minute)
        return Button {
            onAddSlot(date, time)
        } label: {
            Color.clear
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Add task on \(Format.calendarDay(date, today)) at \(Format.formatTime(time))")
        .accessibilityIdentifier(primaryId ? "calendar-slot-\(date)-\(hour)" : "calendar-slot-\(date)-\(hour)-30")
    }

    private func combinedLayout(tasks: [TaskItem], events: [CalendarEventItem]) -> [LaidBlock] {
        var inputs: [CalendarGrid.BlockInput] = []
        var eventMap: [String: CalendarEventItem] = [:]
        var taskMap: [String: TaskItem] = [:]

        for event in events {
            guard let start = event.startMinute, let end = event.endMinute else { continue }
            let displayEnd = min(24 * 60, max(start + CalendarGrid.minEventMinutes, end))
            let key = "ev:\(event.id)"
            eventMap[key] = event
            inputs.append(CalendarGrid.BlockInput(id: key, startMinute: start, endMinute: displayEnd, rank: 0))
        }
        for task in tasks {
            guard let time = Triggers.scheduledDue(task, today, in: store.timeZone)?.time else { continue }
            let start = CalendarGrid.timeToMinutes(time)
            let end = min(24 * 60, start + CalendarGrid.defaultBlockMinutes)
            let key = "tk:\(task.id)"
            taskMap[key] = task
            inputs.append(CalendarGrid.BlockInput(id: key, startMinute: start, endMinute: end, rank: 1))
        }

        return CalendarGrid.layoutBlocks(inputs).compactMap { layout in
            if let event = eventMap[layout.id] {
                return LaidBlock(id: layout.id, layout: layout, kind: .event(event))
            }
            if let task = taskMap[layout.id] {
                return LaidBlock(id: layout.id, layout: layout, kind: .task(task))
            }
            return nil
        }
    }

    private func scrollToDefault(animated: Bool) {
        let mins = CalendarGrid.scrollMinute(viewingToday: days.contains(today), nowMinutes: currentMinutes())
        let targetY = max(0, (CGFloat(mins) / 60) * hourHeight - 12)
        if animated {
            withAnimation(.snappy) { scrollPosition.scrollTo(y: targetY) }
        } else {
            scrollPosition.scrollTo(y: targetY)
        }
    }

    private func currentMinutes() -> Int {
        var cal = Foundation.Calendar(identifier: .gregorian)
        cal.timeZone = clock.timeZone
        let comps = cal.dateComponents([.hour, .minute], from: clock.now)
        return (comps.hour ?? 0) * 60 + (comps.minute ?? 0)
    }

    private func hourLabel(_ hour: Int) -> String {
        let suffix = hour < 12 ? "AM" : "PM"
        let h = hour % 12 == 0 ? 12 : hour % 12
        return "\(h) \(suffix)"
    }
}

private struct LaidBlock: Identifiable {
    enum Kind {
        case event(CalendarEventItem)
        case task(TaskItem)
    }
    let id: String
    let layout: CalendarGrid.BlockLayout
    let kind: Kind
}

private struct Line: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        return path
    }
}

private struct CalendarAllDayEventPill: View {
    @Environment(\.colorScheme) private var colorScheme

    let event: CalendarEventItem
    let onTap: () -> Void

    var body: some View {
        let tint = event.color ?? .toneWeek
        Button(action: onTap) {
            HStack(spacing: 4) {
                Image(systemName: "calendar")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(tint)
                Text(event.title)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.ink)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 6)
            .padding(.vertical, 4)
            .background(tint.opacity(colorScheme == .dark ? 0.22 : 0.13))
            .overlay(alignment: .leading) {
                Rectangle().fill(tint).frame(width: 3)
            }
            .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .stroke(tint.opacity(0.45), style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(event.title), Apple Calendar event, All day")
        .accessibilityIdentifier("calendar-event-\(event.title)")
        .feedback(self)
    }
}

private struct CalendarTimedEventCard: View {
    @Environment(\.colorScheme) private var colorScheme

    let event: CalendarEventItem
    let width: CGFloat
    let height: CGFloat
    let singleDay: Bool
    let columns: Int
    let onTap: () -> Void

    var body: some View {
        let tint = event.color ?? .toneWeek
        let rangeText: String = {
            guard let s = event.startMinute, let e = event.endMinute else { return "" }
            let start = Format.formatTime(CalendarGrid.minutesToTime(s))
            if e <= s { return start }
            let end = e >= 1440 ? "12am" : Format.formatTime(CalendarGrid.minutesToTime(e))
            return "\(start) – \(end)"
        }()

        Button(action: onTap) {
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Image(systemName: "calendar")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(tint)
                    Text(event.title)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.ink)
                        .lineLimit(1)
                    if height < 44 && singleDay && columns == 1 && !rangeText.isEmpty {
                        Spacer(minLength: 4)
                        Text(rangeText)
                            .font(.caption2)
                            .monospacedDigit()
                            .foregroundStyle(.muted)
                            .lineLimit(1)
                    }
                }
                if height >= 44 && !rangeText.isEmpty {
                    Text(singleDay ? "\(rangeText) · \(event.calendarName)" : rangeText)
                        .font(.caption2)
                        .monospacedDigit()
                        .foregroundStyle(.muted)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, width < 54 ? 4 : 7)
            .padding(.vertical, 4)
            .frame(width: width, height: height, alignment: .topLeading)
            .background(tint.opacity(colorScheme == .dark ? 0.22 : 0.13))
            .overlay(alignment: .leading) {
                Rectangle().fill(tint).frame(width: 3)
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(tint.opacity(0.45), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(event.title), Apple Calendar event, \(rangeText)")
        .accessibilityIdentifier("calendar-event-\(event.title)")
        .feedback(self)
    }
}

private struct CalendarAllDayTaskPill: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(TaskActions.self) private var actions
    @Environment(\.colorScheme) private var colorScheme

    let task: TaskItem
    let drag: CalendarDragState
    let onDrop: (TaskItem, CalendarDragState.Target) -> Void

    @State private var checking = false

    var body: some View {
        let bar = task.priority != .p4 ? task.priority.tone : Color.accent
        let isDragging = drag.active?.task.id == task.id

        HStack(spacing: 2) {
            CalendarCheckbox(checked: checking, tone: task.priority.tone, size: 14) {
                check()
            }
            .accessibilityLabel("Complete \(task.title)")
            .accessibilityIdentifier("calendar-complete-\(task.title)")

            HStack(spacing: 3) {
                Text(task.title)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.ink)
                    .strikethrough(checking)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if task.event != nil {
                    Image(systemName: "calendar.badge.clock")
                        .font(.system(size: 9))
                        .foregroundStyle(.faint)
                }
            }
            .contentShape(.rect)
            .onTapGesture { navigator.sheet = .details(taskID: task.id) }
            .calendarDraggable(task: task, drag: drag, onDrop: onDrop)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { navigator.sheet = .details(taskID: task.id) }
            .accessibilityValue("All day")
            .accessibilityIdentifier("calendar-task-\(task.title)")
        }
        .padding(.trailing, 6)
        .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
        .background(colorScheme == .dark ? Color.glassSolid : Color.surface)
        .overlay(bar.opacity(0.08).allowsHitTesting(false))
        .overlay(alignment: .leading) {
            Rectangle().fill(bar).frame(width: 3)
        }
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(bar.opacity(0.32), lineWidth: 1)
        )
        .opacity(isDragging ? 0.3 : 1)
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
}

private struct CalendarTimedTaskCard: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(TaskActions.self) private var actions
    @Environment(\.colorScheme) private var colorScheme

    let task: TaskItem
    let today: DateKey
    let showTime: Bool
    let compact: Bool
    let narrow: Bool
    let drag: CalendarDragState
    let onDrop: (TaskItem, CalendarDragState.Target) -> Void

    @State private var checking = false

    var body: some View {
        let bar = task.priority != .p4 ? task.priority.tone : Color.accent
        let due = Triggers.scheduledDue(task, today, in: store.timeZone)
        let timeText = due?.time.map(Format.formatTime)
        let isDragging = drag.active?.task.id == task.id

        HStack(spacing: narrow ? 0 : 2) {
            if !narrow {
                CalendarCheckbox(checked: checking, tone: task.priority.tone, size: compact ? 13 : 15, hitSize: compact ? 24 : 28) {
                    check()
                }
                .accessibilityLabel("Complete \(task.title)")
                .accessibilityIdentifier("calendar-complete-\(task.title)")
            }

            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text(task.title)
                    .font(compact ? .caption2.weight(.semibold) : .caption.weight(.semibold))
                    .foregroundStyle(.ink)
                    .strikethrough(checking)
                    .lineLimit(1)
                if showTime, let timeText {
                    Text(timeText)
                        .font(.caption2)
                        .monospacedDigit()
                        .foregroundStyle(.muted)
                        .lineLimit(1)
                        .fixedSize()
                }
                Spacer(minLength: 0)
                if task.event != nil && !narrow {
                    Image(systemName: "calendar.badge.clock")
                        .font(.system(size: 10))
                        .foregroundStyle(.faint)
                }
            }
            .padding(.leading, narrow ? 6 : 0)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .contentShape(.rect)
            .onTapGesture { navigator.sheet = .details(taskID: task.id) }
            .calendarDraggable(task: task, drag: drag, onDrop: onDrop)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { navigator.sheet = .details(taskID: task.id) }
            .accessibilityValue(timeText ?? "All day")
            .accessibilityIdentifier("calendar-task-\(task.title)")
        }
        .padding(.trailing, narrow ? 3 : 6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(colorScheme == .dark ? Color.glassSolid : Color.surface)
        .overlay(bar.opacity(colorScheme == .dark ? 0.14 : 0.08).allowsHitTesting(false))
        .overlay(alignment: .leading) {
            Rectangle().fill(bar).frame(width: 3.5)
        }
        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .strokeBorder(bar.opacity(0.35), lineWidth: 1)
        )
        .shadow(color: Color.glassShadow.opacity(colorScheme == .dark ? 0.35 : 0.12), radius: 3, y: 1)
        .opacity(isDragging ? 0.28 : 1)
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
}
