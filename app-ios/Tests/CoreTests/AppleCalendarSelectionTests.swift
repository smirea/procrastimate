import Core
import Testing

@Suite struct AppleCalendarSelectionTests {
    @Test func disconnectingHidesAllCalendarsWhileKeepingSavedPreferences() {
        let all = ["work", "personal", "holidays"]
        let hidden: Set<String> = ["holidays"]
        #expect(AppleCalendarSelection.visibleIDs(from: all, connected: false, hiddenIDs: hidden).isEmpty)
        #expect(AppleCalendarSelection.visibleIDs(from: all, connected: true, hiddenIDs: hidden) == ["work", "personal"])
    }

    @Test func newlyAddedCalendarsShowByDefaultAndStaleHiddenIDsAreIgnored() {
        let all = ["work", "personal", "new-cal"]
        let hidden: Set<String> = ["deleted-cal", "personal"]
        #expect(AppleCalendarSelection.visibleIDs(from: all, connected: true, hiddenIDs: hidden) == ["work", "new-cal"])
    }

    @Test func togglingAndBulkActionsUpdateHiddenSet() {
        var hidden: Set<String> = []
        hidden = AppleCalendarSelection.setVisible("holidays", visible: false, hiddenIDs: hidden)
        #expect(hidden == ["holidays"])
        hidden = AppleCalendarSelection.hideAll(["work", "holidays"])
        #expect(hidden == ["work", "holidays"])
        hidden = AppleCalendarSelection.setVisible("work", visible: true, hiddenIDs: hidden)
        #expect(hidden == ["holidays"])
        hidden = AppleCalendarSelection.showAll()
        #expect(hidden.isEmpty)
    }

    @Test func calendarsGroupBySourceWithAccountsBeforeSubscribedAndBirthdays() {
        let entries = [
            AppleCalendarSelection.Entry(id: "b1", title: "Birthdays", sourceID: "s-bday", sourceTitle: "Other", sourceKind: .birthdays),
            AppleCalendarSelection.Entry(id: "h1", title: "Holidays in Germany", sourceID: "s-sub", sourceTitle: "Subscribed Calendars", sourceKind: .subscribed),
            AppleCalendarSelection.Entry(id: "i2", title: "Work", sourceID: "s-icloud", sourceTitle: "iCloud", sourceKind: .account),
            AppleCalendarSelection.Entry(id: "i1", title: "Yael’s calendar ", sourceID: "s-icloud", sourceTitle: "iCloud", sourceKind: .account),
            AppleCalendarSelection.Entry(id: "g1", title: "   ", sourceID: "s-gmail", sourceTitle: "Gmail", sourceKind: .account),
        ]
        let groups = AppleCalendarSelection.grouped(entries)
        #expect(groups.map(\.id) == ["s-gmail", "s-icloud", "s-sub", "s-bday"])
        #expect(groups[0].calendars.map(\.title) == ["Calendar"])
        #expect(groups[1].calendars.map(\.title) == ["Work", "Yael’s calendar"])
    }
}
