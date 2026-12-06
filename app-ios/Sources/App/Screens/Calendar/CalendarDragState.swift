import Core
import SwiftUI

@MainActor @Observable
final class CalendarDragState {
    nonisolated static let space = "calendarRoot"

    enum Target: Equatable {
        case allDay(DateKey)
        case timed(DateKey, Int)

        var snapKey: String {
            switch self {
            case let .allDay(date): "allday-\(date)"
            case let .timed(date, minute): "timed-\(date)-\(minute)"
            }
        }
    }

    struct Active: Equatable {
        let task: TaskItem
        var location: CGPoint
        var target: Target?
    }

    private(set) var active: Active?
    private(set) var liftCount = 0
    private(set) var snapKey = ""

    @ObservationIgnored var allDayFrames: [DateKey: CGRect] = [:]
    @ObservationIgnored var timelineViewport: CGRect = .zero
    @ObservationIgnored var columnsMinX: CGFloat = 0
    @ObservationIgnored var columnsWidth: CGFloat = 0
    @ObservationIgnored var scrollOffsetY: CGFloat = 0
    @ObservationIgnored var days: [DateKey] = []
    @ObservationIgnored var hourHeight: CGFloat = 64

    func begin(task: TaskItem, at location: CGPoint) {
        guard CalendarGrid.canDrag(task) else { return }
        let target = hitTest(location)
        active = Active(task: task, location: location, target: target)
        liftCount += 1
        snapKey = target?.snapKey ?? ""
    }

    func update(location: CGPoint) {
        guard var current = active else { return }
        current.location = location
        let target = hitTest(location)
        current.target = target
        active = current
        let nextSnap = target?.snapKey ?? ""
        if nextSnap != snapKey { snapKey = nextSnap }
    }

    func end() -> (TaskItem, Target)? {
        guard let current = active else { return nil }
        active = nil
        snapKey = ""
        guard let target = current.target else { return nil }
        return (current.task, target)
    }

    func cancel() {
        active = nil
        snapKey = ""
    }

    func hitTest(_ point: CGPoint) -> Target? {
        for date in days {
            guard let frame = allDayFrames[date] else { continue }
            if frame.insetBy(dx: -2, dy: -6).contains(point) {
                return .allDay(date)
            }
        }
        guard timelineViewport.contains(point), columnsWidth > 0, !days.isEmpty else { return nil }
        let colWidth = columnsWidth / CGFloat(days.count)
        let rawCol = Int(floor((point.x - columnsMinX) / colWidth))
        let colIndex = max(0, min(days.count - 1, rawCol))
        let contentY = (point.y - timelineViewport.minY) + scrollOffsetY - 16
        let minute = CalendarGrid.minuteAtOffset(
            Double(contentY),
            hourHeight: Double(hourHeight),
            step: CalendarGrid.snapMinutesStep
        )
        return .timed(days[colIndex], minute)
    }

    func autoScrollDelta() -> CGFloat {
        guard let point = active?.location, timelineViewport.height > 120 else { return 0 }
        if point.y >= timelineViewport.minY - 24 && point.y < timelineViewport.minY + 48 {
            return -8
        }
        if point.y > timelineViewport.maxY - 64 && point.y <= timelineViewport.maxY + 24 {
            return 8
        }
        return 0
    }
}

extension View {
    func calendarDraggable(
        task: TaskItem,
        drag: CalendarDragState,
        onDrop: @escaping (TaskItem, CalendarDragState.Target) -> Void
    ) -> some View {
        modifier(CalendarDraggableModifier(task: task, drag: drag, onDrop: onDrop))
    }
}

private struct CalendarDraggableModifier: ViewModifier {
    let task: TaskItem
    let drag: CalendarDragState
    let onDrop: (TaskItem, CalendarDragState.Target) -> Void

    @State private var engaged = false
    @State private var cardCenter: CGPoint = .zero
    @GestureState private var gestureActive = false

    func body(content: Content) -> some View {
        if CalendarGrid.canDrag(task) {
            content
                .onGeometryChange(for: CGPoint.self) { proxy in
                    let frame = proxy.frame(in: .named(CalendarDragState.space))
                    return CGPoint(x: frame.midX, y: frame.midY)
                } action: { cardCenter = $0 }
                .gesture(
                    LongPressGesture(minimumDuration: 0.22)
                        .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named(CalendarDragState.space)))
                        .updating($gestureActive) { value, state, _ in
                            if case .second(true, _) = value { state = true }
                        }
                        .onChanged { value in
                            guard case let .second(true, dragValue) = value else { return }
                            let location = dragValue?.location ?? (engaged ? drag.active?.location ?? cardCenter : cardCenter)
                            if !engaged {
                                engaged = true
                                drag.begin(task: task, at: location)
                            } else {
                                drag.update(location: location)
                            }
                        }
                        .onEnded { value in
                            guard engaged else { return }
                            engaged = false
                            if case let .second(true, dragValue) = value, let location = dragValue?.location {
                                drag.update(location: location)
                            }
                            if let dropped = drag.end() {
                                onDrop(dropped.0, dropped.1)
                            }
                        }
                )
                .onChange(of: gestureActive) { _, isActive in
                    if !isActive && engaged {
                        Task { @MainActor in
                            if engaged {
                                engaged = false
                                drag.cancel()
                            }
                        }
                    }
                }
        } else {
            content
        }
    }
}

/// Compact circular priority checkbox sized for calendar blocks and all-day pills.
struct CalendarCheckbox: View {
    let checked: Bool
    let tone: Color
    var size: CGFloat = 16
    var hitSize: CGFloat = 28
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                Circle().fill(checked ? tone : tone.opacity(0.10))
                Circle().strokeBorder(tone, lineWidth: 1.5)
                Image(systemName: "checkmark")
                    .font(.system(size: size * 0.52, weight: .bold))
                    .foregroundStyle(.white)
                    .scaleEffect(checked ? 1 : 0.4)
                    .opacity(checked ? 1 : 0)
            }
            .frame(width: size, height: size)
            .animation(.spring(duration: Checkbox.play / .seconds(1)), value: checked)
            .frame(width: hitSize, height: hitSize)
            .contentShape(.circle)
        }
        .buttonStyle(.borderless)
    }
}
