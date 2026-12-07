import Core
import Feedback
import SwiftUI

struct CalendarWeekStrip: View {
    let anchor: DateKey
    let today: DateKey
    let busyDays: Set<DateKey>
    let onSelect: (DateKey) -> Void
    let onStepWeek: (Int) -> Void

    private static let letters = ["S", "M", "T", "W", "T", "F", "S"]

    var body: some View {
        let days = CalendarGrid.weekStrip(anchor)
        HStack(spacing: 4) {
            ForEach(days, id: \.self) { date in
                let selected = date == anchor
                let isToday = date == today
                let busy = busyDays.contains(date)
                let dayNum = Int(date.suffix(2)) ?? 0
                let letter = Self.letters[Dates.weekdayOf(date)]

                Button {
                    onSelect(date)
                } label: {
                    VStack(spacing: 2) {
                        Text(letter)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(selected ? Color.onAccent.opacity(0.85) : (isToday ? Color.accent : Color.muted))
                        Text("\(dayNum)")
                            .font(.subheadline.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(selected ? Color.onAccent : (isToday ? Color.accent : Color.ink))
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                        Circle()
                            .fill(selected ? Color.onAccent : Color.accent)
                            .frame(width: 4, height: 4)
                            .opacity(busy ? 1 : 0)
                    }
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .padding(.vertical, 4)
                    .background {
                        if selected {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(Color.accent)
                        } else if isToday {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(Color.accent.opacity(0.10))
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Format.calendarDay(date, today))
                .accessibilityValue(busy ? "Has items" : "")
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("calendar-week-\(date)")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 4)
        .gesture(
            DragGesture(minimumDistance: 36)
                .onEnded { value in
                    guard abs(value.translation.width) > abs(value.translation.height) * 1.4 else { return }
                    onStepWeek(value.translation.width < 0 ? 1 : -1)
                }
        )
        .feedback(self)
    }
}
