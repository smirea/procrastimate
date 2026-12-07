import Foundation

/// The port of `shared/priorities.ts`: time-boxed current priorities (up to 3 active, up to 3 words each).
public enum CurrentPriorities {
    public static let maxActive = SharedConstants.maxCurrentPriorities
    public static let maxWords = SharedConstants.maxPriorityWords
    public static let minDays = SharedConstants.minPriorityDays
    public static let maxDays = SharedConstants.maxPriorityDays
    public static let defaultDays = SharedConstants.defaultPriorityDays
    public static let durationPresets = SharedConstants.priorityDurationPresets

    public static func normalizeName(_ name: String) -> String {
        name.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    public static func wordCount(_ name: String) -> Int {
        let normalized = normalizeName(name)
        return normalized.isEmpty ? 0 : normalized.split(separator: " ").count
    }

    public static func isValidName(_ name: String) -> Bool {
        let count = wordCount(name)
        return count >= 1 && count <= maxWords
    }

    /// First day the priority is no longer active.
    public static func endDate(_ priority: CurrentPriority) -> DateKey {
        Dates.addDays(priority.startDate, priority.days)
    }

    /// Remaining days clamped to `[0, priority.days]`.
    public static func remainingDays(_ priority: CurrentPriority, today: DateKey) -> Int {
        let left = Dates.days(endDate(priority)) - Dates.days(today)
        return max(0, min(priority.days, left))
    }

    public static func isActive(_ label: Label, today: DateKey) -> Bool {
        guard let priority = label.priority else { return false }
        return remainingDays(priority, today: today) > 0
    }

    public static func isEnded(_ label: Label, today: DateKey) -> Bool {
        guard let priority = label.priority else { return false }
        return remainingDays(priority, today: today) == 0
    }

    /// `14/50 days` (or `1/1 day` for a 1-day priority).
    public static func formatCountdown(_ priority: CurrentPriority, today: DateKey) -> String {
        let left = remainingDays(priority, today: today)
        return "\(left)/\(priority.days) \(priority.days == 1 ? "day" : "days")"
    }

    /// Extends an active priority from its existing start date, or restarts an ended one from `today`.
    public static func extend(_ priority: CurrentPriority, addDays: Int, today: DateKey) -> CurrentPriority {
        let add = max(minDays, addDays)
        if remainingDays(priority, today: today) > 0 {
            return CurrentPriority(startDate: priority.startDate, days: min(maxDays, priority.days + add))
        }
        return CurrentPriority(startDate: today, days: min(maxDays, add))
    }

    /// Active current priorities in stable creation order so extending a duration never shuffles Browse.
    public static func active(_ labels: [Label], today: DateKey) -> [Label] {
        labels
            .filter { isActive($0, today: today) }
            .sorted { byCreation($0, $1) ?? false }
    }

    /// Ended priorities, most recently ended first.
    public static func ended(_ labels: [Label], today: DateKey) -> [Label] {
        labels
            .filter { isEnded($0, today: today) }
            .sorted { a, b in
                let endA = endDate(a.priority!)
                let endB = endDate(b.priority!)
                if endA != endB { return endB < endA }
                if a.createdAt != b.createdAt { return a.createdAt > b.createdAt }
                return a.id.utf16.lexicographicallyPrecedes(b.id.utf16)
            }
    }

    public static func errorMessage(_ error: PriorityError) -> String {
        switch error {
        case .empty: "Enter a priority name."
        case .tooManyWords: "Use up to \(maxWords) words."
        case .invalidDays: "Enter between \(minDays) and \(maxDays) days."
        case .limitReached: "You can have up to \(maxActive) current priorities."
        case .isPlace: "A saved place already has that name."
        case .nameTaken: "Another label already has that name."
        }
    }
}
