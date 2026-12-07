import Foundation

public typealias ListHeader = API.ListHeader

/// Ports `shared/list-header.ts`: one header for every list. The filter menu sits at the top left when the list has
/// one, a `Show completed` toggle sits just left of the `…` menu where the list shows completed tasks, and the `…` menu
/// at the top right leads with what every list shares, in one order, then the list's own entries
/// after a separator, with delete last.
public enum ListHeaders {
    /// A top-level list as its header sees it. `own` is false for a project or label another space shared with the
    /// user, which only its owner changes; `place` marks a label that is a saved place, and `saveable` an unsaved place
    /// whose tasks still name a spot to save.
    public enum List: Hashable, Sendable {
        case inbox, tomorrow, thisWeek, calendar, noDate, completed, event
        case project(own: Bool)
        case label(own: Bool, place: Bool, priority: Bool = false)
        case place(saveable: Bool)
    }

    public static func listHeader(_ list: List) -> ListHeader {
        switch list {
        case .inbox, .tomorrow, .thisWeek, .calendar, .event:
            ListHeader(filters: true, showCompleted: false)
        case .noDate:
            ListHeader(filters: true, showCompleted: false, specific: [.sort])
        case .completed:
            ListHeader(filters: false, showCompleted: false)
        case let .project(own):
            own
                ? ListHeader(filters: true, showCompleted: true, common: [.share], specific: [.addSection, .rename, .icon, .delete])
                : ListHeader(filters: true, showCompleted: true)
        case let .label(own, place, priority):
            // Sharing goes by the tasks carrying a label, and a saved place's tasks carry none.
            !own
                ? ListHeader(filters: true, showCompleted: true)
                : place
                ? ListHeader(filters: true, showCompleted: true, specific: [.rename, .color, .editPlace, .delete])
                : priority
                ? ListHeader(filters: true, showCompleted: true, common: [.share], specific: [.rename, .color, .editPriority, .delete])
                : ListHeader(filters: true, showCompleted: true, common: [.share], specific: [.rename, .color, .delete])
        case let .place(saveable):
            ListHeader(filters: true, showCompleted: false, specific: saveable ? [.savePlace] : [])
        }
    }
}

extension ListHeader {
    /// A list whose `…` menu would be empty shows no menu.
    public var hasMenu: Bool { !common.isEmpty || !specific.isEmpty }
}
