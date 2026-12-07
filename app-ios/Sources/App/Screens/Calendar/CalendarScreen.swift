import Core
import Feedback
import SwiftUI

struct CalendarScreen: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(TaskActions.self) private var actions
    @Environment(CalendarSync.self) private var calendar
    @Environment(\.today) private var today
    @Environment(\.tabRoot) private var tabRoot
    @Environment(\.horizontalSizeClass) private var sizeClass

    @StoredFilter(.calendar()) private var filter
    @State private var anchor: DateKey?
    @State private var pickedSpan: CalendarGrid.Span?
    @State private var planOpen = false
    @State private var drag = CalendarDragState()
    @State private var scrollTrigger = 0
    @State private var eventsByDay: [DateKey: [CalendarEventItem]] = [:]
    @State private var showingAppleCalendar = false

    private struct EventQueryKey: Equatable {
        let days: [DateKey]
        let revision: Int
        let showsAppleCalendar: Bool
    }

    private var activeAnchor: DateKey { anchor ?? today }
    private var span: CalendarGrid.Span { pickedSpan ?? (sizeClass == .regular ? .week : .day) }
    private var spanChoices: [CalendarGrid.Span] { sizeClass == .regular ? [.day, .threeDays, .week] : [.day, .threeDays] }

    var body: some View {
        let days = CalendarGrid.calendarDays(activeAnchor, span)
        let title = CalendarGrid.rangeTitle(days)
        let dueFilter = Views.DueFilter(filter: filter, me: store.me)
        let candidates = CalendarGrid.candidates(store.openTasks, days: days, today: today, in: store.timeZone)
        let dayTasks = CalendarGrid.dayTasks(store.openTasks, days: days, today: today, filtered: dueFilter, in: store.timeZone)
        let plan = CalendarGrid.unscheduled(store.openTasks, today: today, filtered: dueFilter, in: store.timeZone)
        let planCount = plan.overdue.count + plan.noDate.count
        let busyDays = computeBusyDays(for: activeAnchor)
        let stripDays = CalendarGrid.weekStrip(activeAnchor)
        let queryDays = span == .week ? days : Array(Set(days + stripDays)).sorted()

        ZStack(alignment: .topLeading) {
            VStack(spacing: 8) {
                if tabRoot {
                    rootHeader(title: title, candidates: candidates)
                }

                controlRow(planCount: planCount)

                if span != .week {
                    CalendarWeekStrip(
                        anchor: activeAnchor,
                        today: today,
                        busyDays: busyDays,
                        onSelect: { date in
                            withAnimation(.snappy) { anchor = date }
                        },
                        onStepWeek: { delta in
                            withAnimation(.snappy) { anchor = Dates.addDays(activeAnchor, delta * 7) }
                        }
                    )
                }

                if calendar.needsAccessPrompt && calendar.appleCalendarConnected {
                    appleCalendarConnectPill
                }

                if planOpen {
                    CalendarPlanTray(
                        plan: plan,
                        today: today,
                        drag: drag,
                        onDrop: handleDrop
                    )
                    .transition(.move(edge: .top).combined(with: .opacity))
                }

                CalendarTimeline(
                    days: days,
                    today: today,
                    dayTasks: dayTasks,
                    eventsByDay: eventsByDay,
                    drag: drag,
                    scrollTrigger: scrollTrigger,
                    onSelectDay: { date in
                        withAnimation(.snappy) {
                            anchor = date
                            if span == .week { pickedSpan = .day }
                        }
                    },
                    onAddSlot: openSlotQuickAdd,
                    onDrop: handleDrop
                )
            }
            .padding(.top, tabRoot ? 4 : 6)
            .padding(.bottom, 6)

            if let active = drag.active {
                dragPreview(active)
                    .position(x: active.location.x, y: max(36, active.location.y - 44))
                    .allowsHitTesting(false)
            }
        }
        .coordinateSpace(name: CalendarDragState.space)
        .background { CanvasBackground() }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !tabRoot {
                ToolbarItem(placement: .principal) {
                    Text(title)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                }
                ToolbarItem(placement: .topBarLeading) {
                    FilterMenu(filter: $filter, tasks: candidates)
                }
                ToolbarItemGroup(placement: .primaryAction) {
                    Button("Today", action: goToday)
                        .font(.subheadline.weight(.medium))
                        .accessibilityIdentifier("calendar-today")
                    appleCalendarButton(floating: false)
                }
            }
        }
        .toolbarVisibility(tabRoot ? .hidden : .automatic, for: .navigationBar)
        .sheet(isPresented: $showingAppleCalendar) {
            AppleCalendarSheet()
        }
        .onChange(of: days, initial: true) { _, next in
            drag.days = next
        }
        .task(id: EventQueryKey(days: queryDays, revision: calendar.revision, showsAppleCalendar: calendar.showsAppleCalendar)) {
            eventsByDay = calendar.events(for: queryDays)
        }
        .sensoryFeedback(.impact(weight: .light), trigger: drag.liftCount)
        .sensoryFeedback(.selection, trigger: drag.snapKey)
        .animation(.snappy(duration: 0.22), value: planOpen)
        .animation(.snappy(duration: 0.2), value: span)
        .feedback(self)
    }

    private func rootHeader(title: String, candidates: [TaskItem]) -> some View {
        HStack(spacing: 8) {
            FilterMenu(filter: $filter, tasks: candidates, floating: true)
            Text(title)
                .font(.title3.weight(.semibold))
                .foregroundStyle(.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.65)
            Spacer(minLength: 4)
            Button("Today", action: goToday)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(.ink)
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 14)
                .frame(height: 44)
                .glassEffect(.regular.interactive(), in: .capsule)
                .accessibilityIdentifier("calendar-today")
            appleCalendarButton(floating: true)
        }
        .padding(.horizontal, 16)
    }

    private func appleCalendarButton(floating: Bool) -> some View {
        let counts = calendar.calendarCounts()
        let symbol: String
        let tone: Color
        if calendar.showsAppleCalendar {
            symbol = counts.visible > 0 ? "calendar.badge.checkmark" : "calendar"
            tone = counts.visible > 0 ? .accent : .muted
        } else if calendar.accessDenied {
            symbol = "calendar.badge.exclamationmark"
            tone = .toneOverdue
        } else {
            symbol = "calendar.badge.plus"
            tone = .ink
        }

        return Button {
            showingAppleCalendar = true
        } label: {
            if floating {
                Image(systemName: symbol)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(tone)
                    .frame(width: 44, height: 44)
                    .contentShape(.circle)
                    .glassEffect(.regular.interactive(), in: .circle)
            } else {
                SwiftUI.Label("Apple Calendar", systemImage: symbol)
                    .foregroundStyle(tone)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Apple Calendar")
        .accessibilityValue(appleCalendarStatus(counts: counts))
        .accessibilityIdentifier("calendar-apple-options")
    }

    private func appleCalendarStatus(counts: (visible: Int, total: Int)) -> String {
        if calendar.showsAppleCalendar {
            if counts.total == 0 { return "Connected" }
            if counts.visible == counts.total { return "Connected, all \(counts.total) calendars" }
            if counts.visible == 0 { return "Connected, none shown" }
            return "Connected, \(counts.visible) of \(counts.total) calendars"
        }
        if calendar.granted { return "Disconnected" }
        if calendar.accessDenied { return "No access" }
        return "Not connected"
    }

    private func controlRow(planCount: Int) -> some View {
        HStack(spacing: 8) {
            HStack(spacing: 2) {
                Button { step(-1) } label: {
                    Image(systemName: "chevron.left")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.muted)
                        .frame(width: 32, height: 32)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Previous")
                .accessibilityIdentifier("calendar-prev")

                Button { step(1) } label: {
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.muted)
                        .frame(width: 32, height: 32)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Next")
                .accessibilityIdentifier("calendar-next")
            }

            HStack(spacing: 2) {
                ForEach(spanChoices, id: \.self) { choice in
                    let active = span == choice
                    Button {
                        withAnimation(.snappy) { pickedSpan = choice }
                    } label: {
                        Text(spanLabel(choice))
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(active ? Color.ink : Color.muted)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                            .padding(.horizontal, 10)
                            .frame(height: 30)
                            .background(active ? Color.surface : Color.clear, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(active ? .isSelected : [])
                    .accessibilityIdentifier("calendar-span-\(choice.rawValue)")
                }
            }
            .padding(3)
            .background(Color.fillControl, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.glassEdge, lineWidth: 1))

            Spacer(minLength: 4)

            Button {
                withAnimation(.snappy) { planOpen.toggle() }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "sidebar.right")
                        .font(.caption.weight(.semibold))
                    Text("Plan")
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                    if planCount > 0 {
                        Text("\(planCount)")
                            .font(.caption2.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(.accent)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1)
                            .background(Color.accent.opacity(0.14), in: Capsule())
                    }
                }
                .foregroundStyle(planOpen ? Color.accent : Color.ink)
                .padding(.horizontal, 11)
                .frame(height: 34)
                .background(planOpen ? Color.accent.opacity(0.10) : Color.fillControl, in: Capsule())
                .overlay(
                    Capsule().strokeBorder(planOpen ? Color.accent.opacity(0.35) : Color.glassEdge, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(planOpen ? .isSelected : [])
            .accessibilityIdentifier("calendar-plan-button")
        }
        .padding(.horizontal, 12)
    }

    private var appleCalendarConnectPill: some View {
        Button {
            Task { await calendar.connectAppleCalendar() }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "calendar.badge.plus")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.accent)
                Text("Show Apple Calendar events")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.ink)
                Spacer(minLength: 4)
                Text("Connect")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.accent)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Color.fillControl, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(Color.glassEdge, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .accessibilityIdentifier("calendar-connect-apple")
    }

    private func dragPreview(_ active: CalendarDragState.Active) -> some View {
        let bar = active.task.priority != .p4 ? active.task.priority.tone : Color.accent
        return HStack(spacing: 8) {
            Capsule()
                .fill(bar)
                .frame(width: 3.5, height: 26)
            VStack(alignment: .leading, spacing: 1) {
                Text(active.task.title)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.ink)
                    .lineLimit(1)
                Text(targetSummary(active.target))
                    .font(.caption2.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(.accent)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: 230)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .shadow(color: Color.glassShadowStrong.opacity(0.35), radius: 10, y: 6)
    }

    private func targetSummary(_ target: CalendarDragState.Target?) -> String {
        guard let target else { return "Drop on calendar" }
        switch target {
        case let .allDay(date):
            let day = Format.weekdayNames[Dates.weekdayOf(date)]
            return "\(day) · All day"
        case let .timed(date, minute):
            let day = Format.weekdayNames[Dates.weekdayOf(date)]
            return "\(day) · \(Format.formatTime(CalendarGrid.minutesToTime(minute)))"
        }
    }

    private func spanLabel(_ choice: CalendarGrid.Span) -> String {
        switch choice {
        case .day: "Day"
        case .threeDays: "3 Days"
        case .week: "Week"
        }
    }

    private func goToday() {
        withAnimation(.snappy) { anchor = today }
        scrollTrigger += 1
    }

    private func step(_ delta: Int) {
        withAnimation(.snappy) {
            anchor = CalendarGrid.stepCalendar(activeAnchor, span, delta)
        }
    }

    private func openSlotQuickAdd(_ date: DateKey, _ time: TimeOfDay?) {
        navigator.sheet = .quickAdd(store.quickAddDefaults(.calendar(date: date, time: time)))
    }

    private func handleDrop(_ task: TaskItem, _ target: CalendarDragState.Target) {
        let original = task.due
        let next: Due = switch target {
        case let .allDay(date): CalendarGrid.dropDue(date, minute: nil as Int?)
        case let .timed(date, minute): CalendarGrid.dropDue(date, minute: minute)
        }
        guard original != next else { return }
        actions.setDue(task, next)
        actions.toastPostponed(task, from: original)
    }

    private func computeBusyDays(for anchor: DateKey) -> Set<DateKey> {
        let strip = Set(CalendarGrid.weekStrip(anchor))
        var busy = Set<DateKey>()
        for task in store.openTasks {
            if let due = Triggers.scheduledDue(task, today, in: store.timeZone), strip.contains(due.date) {
                busy.insert(due.date)
            }
        }
        for (date, items) in eventsByDay where strip.contains(date) && !items.isEmpty {
            busy.insert(date)
        }
        return busy
    }
}
