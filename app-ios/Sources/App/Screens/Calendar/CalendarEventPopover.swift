import Core
import Feedback
import SwiftUI

struct CalendarEventPopover: View {
    let event: CalendarEventItem
    let today: DateKey

    var body: some View {
        let tint = event.color ?? .toneWeek
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Circle()
                    .fill(tint)
                    .frame(width: 10, height: 10)
                Text(event.calendarName)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.muted)
                    .lineLimit(1)
            }

            Text(event.title)
                .font(.headline)
                .foregroundStyle(.ink)
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 6) {
                Image(systemName: "clock")
                    .font(.caption)
                    .foregroundStyle(.muted)
                Text(timeDescription)
                    .font(.subheadline)
                    .foregroundStyle(.ink)
                    .monospacedDigit()
            }

            if let location = event.location {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: "mappin.and.ellipse")
                        .font(.caption)
                        .foregroundStyle(.muted)
                        .padding(.top, 2)
                    Text(location)
                        .font(.subheadline)
                        .foregroundStyle(.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            Divider()

            HStack(spacing: 6) {
                Image(systemName: "calendar")
                    .font(.caption2)
                Text("Read-only from Apple Calendar")
                    .font(.caption)
            }
            .foregroundStyle(.faint)
        }
        .padding(16)
        .frame(minWidth: 240, maxWidth: 300, alignment: .leading)
        .feedback(self)
    }

    private var timeDescription: String {
        let day = Format.calendarDay(event.date, today)
        if event.isAllDay {
            return "\(day) · All day"
        }
        guard let start = event.startMinute, let end = event.endMinute else { return day }
        let startStr = Format.formatTime(CalendarGrid.minutesToTime(start))
        if end <= start { return "\(day) · \(startStr)" }
        let endStr = end >= 1440 ? "12am" : Format.formatTime(CalendarGrid.minutesToTime(end))
        return "\(day) · \(startStr) – \(endStr)"
    }
}
