import Foundation

/// Pure selection and grouping rules for the iOS Calendar view's Apple Calendar overlay.
/// Only iOS reads EventKit calendars, so this has no TypeScript counterpart.
public enum AppleCalendarSelection {
    public enum SourceKind: Int, Hashable, Sendable {
        case account = 0
        case subscribed = 1
        case birthdays = 2
    }

    public struct Entry: Identifiable, Hashable, Sendable {
        public let id: String
        public let title: String
        public let sourceID: String
        public let sourceTitle: String
        public let sourceKind: SourceKind

        public init(
            id: String,
            title: String,
            sourceID: String,
            sourceTitle: String,
            sourceKind: SourceKind
        ) {
            self.id = id
            self.title = title
            self.sourceID = sourceID
            self.sourceTitle = sourceTitle
            self.sourceKind = sourceKind
        }
    }

    public struct Group: Identifiable, Hashable, Sendable {
        public let id: String
        public let title: String
        public let sourceKind: SourceKind
        public let calendars: [Entry]

        public init(id: String, title: String, sourceKind: SourceKind, calendars: [Entry]) {
            self.id = id
            self.title = title
            self.sourceKind = sourceKind
            self.calendars = calendars
        }
    }

    /// Groups calendars by source, ordering user accounts before subscribed and birthday sources, and sorts both
    /// sources and calendars alphabetically within each tier.
    public static func grouped(_ entries: [Entry]) -> [Group] {
        var buckets: [String: (title: String, kind: SourceKind, items: [Entry])] = [:]
        for entry in entries {
            let cleanTitle = clean(entry.title, fallback: "Calendar")
            let cleanSource = clean(entry.sourceTitle, fallback: "Other")
            let normalized = Entry(
                id: entry.id,
                title: cleanTitle,
                sourceID: entry.sourceID,
                sourceTitle: cleanSource,
                sourceKind: entry.sourceKind
            )
            if var bucket = buckets[entry.sourceID] {
                bucket.items.append(normalized)
                buckets[entry.sourceID] = bucket
            } else {
                buckets[entry.sourceID] = (cleanSource, entry.sourceKind, [normalized])
            }
        }
        return buckets.map { sourceID, bucket in
            let sorted = bucket.items.sorted { a, b in
                let cmp = a.title.localizedCaseInsensitiveCompare(b.title)
                return cmp != .orderedSame ? cmp == .orderedAscending : a.id < b.id
            }
            return Group(id: sourceID, title: bucket.title, sourceKind: bucket.kind, calendars: sorted)
        }.sorted { a, b in
            if a.sourceKind.rawValue != b.sourceKind.rawValue { return a.sourceKind.rawValue < b.sourceKind.rawValue }
            let cmp = a.title.localizedCaseInsensitiveCompare(b.title)
            return cmp != .orderedSame ? cmp == .orderedAscending : a.id < b.id
        }
    }

    /// Returns the calendar IDs that should be queried for the Calendar view. Storing hidden IDs rather than shown IDs
    /// keeps newly added Apple Calendars visible by default, and disconnecting hides everything without clearing them.
    public static func visibleIDs(from allIDs: [String], connected: Bool, hiddenIDs: Set<String>) -> Set<String> {
        guard connected else { return [] }
        return Set(allIDs).subtracting(hiddenIDs)
    }

    public static func setVisible(_ id: String, visible: Bool, hiddenIDs: Set<String>) -> Set<String> {
        var next = hiddenIDs
        if visible {
            next.remove(id)
        } else {
            next.insert(id)
        }
        return next
    }

    public static func showAll() -> Set<String> { [] }

    public static func hideAll(_ allIDs: [String]) -> Set<String> { Set(allIDs) }

    public static func clean(_ value: String, fallback: String) -> String {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? fallback : trimmed
    }
}
