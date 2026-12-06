import Core

/// A pinned screen's tab, or Browse, which always sits last.
enum AppTab: Hashable {
    case pin(Pin)
    case browse
}

enum Route: Hashable {
    /// The fixed lists push from Browse while they are not pinned.
    case inbox
    case tomorrow
    case thisWeek
    case calendar
    case noDate
    case project(id: String)
    case label(id: String)
    case place(key: String)
    case event(id: String)
    case completed

    init(_ screen: ListScreen) {
        self = switch screen {
        case .inbox: .inbox
        case .tomorrow: .tomorrow
        case .thisWeek: .thisWeek
        case .calendar: .calendar
        case .noDate: .noDate
        case let .project(id, _): .project(id: id)
        case let .label(id): .label(id: id)
        case let .place(key): .place(key: key)
        case let .event(id): .event(id: id)
        case .completed: .completed
        }
    }

    var screen: ListScreen {
        switch self {
        case .inbox: .inbox()
        case .tomorrow: .tomorrow
        case .thisWeek: .thisWeek()
        case .calendar: .calendar()
        case .noDate: .noDate
        case let .project(id): .project(id: id)
        case let .label(id): .label(id: id)
        case let .place(key): .place(key: key)
        case let .event(id): .event(id: id)
        case .completed: .completed
        }
    }
}
