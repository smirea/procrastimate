import Core
import Feedback
import SwiftUI

struct AppleCalendarSheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            AppleCalendarSettingsView(presentedAsSheet: true) {
                dismiss()
            }
        }
    }
}

struct AppleCalendarSettingsLink: View {
    @Environment(CalendarSync.self) private var calendar

    var body: some View {
        let counts = calendar.calendarCounts()
        NavigationLink {
            AppleCalendarSettingsView(presentedAsSheet: false)
        } label: {
            LabeledContent {
                Text(summary(counts: counts))
                    .lineLimit(1)
            } label: {
                SwiftUI.Label("Apple Calendar", systemImage: "calendar")
            }
        }
        .accessibilityIdentifier("settings-apple-calendar")
        .feedback(self)
    }

    private func summary(counts: (visible: Int, total: Int)) -> String {
        if calendar.showsAppleCalendar {
            if counts.total == 0 { return "Connected" }
            if counts.visible == counts.total { return "All (\(counts.total))" }
            if counts.visible == 0 { return "None" }
            return "\(counts.visible) of \(counts.total)"
        }
        if calendar.granted { return "Off" }
        if calendar.accessDenied { return "No access" }
        return "Not connected"
    }
}

struct AppleCalendarSettingsView: View {
    @Environment(CalendarSync.self) private var calendar

    var presentedAsSheet = false
    var onDone: (() -> Void)?

    var body: some View {
        let groups = calendar.calendarGroups
        let counts = calendar.calendarCounts()
        let allVisible = counts.total > 0 && counts.visible == counts.total

        Form {
            if calendar.showsAppleCalendar {
                if groups.isEmpty {
                    Section {
                        statusView(
                            title: "No calendars",
                            systemImage: "calendar",
                            description: "Add a calendar in Apple Calendar to show its events here."
                        )
                    }
                } else {
                    ForEach(groups) { group in
                        Section(group.title) {
                            ForEach(group.calendars) { item in
                                AppleCalendarRow(calendarItem: item)
                            }
                        }
                    }
                }

                Section {
                    Button("Disconnect Apple Calendar", role: .destructive) {
                        withAnimation(.snappy) { calendar.disconnectAppleCalendar() }
                    }
                    .accessibilityIdentifier("apple-calendar-disconnect")
                } footer: {
                    Text("Apple Calendar events are read-only and stay on this device. Calendar selection applies only to this device.")
                }
            } else if calendar.granted {
                Section {
                    statusView(
                        title: "Disconnected",
                        systemImage: "calendar.badge.minus",
                        description: "Apple Calendar events are hidden from the Calendar view on this device."
                    )
                    Button("Reconnect Apple Calendar", systemImage: "calendar.badge.plus") {
                        Task {
                            await calendar.connectAppleCalendar()
                        }
                    }
                    .accessibilityIdentifier("apple-calendar-reconnect")
                }

                Section {
                    Button("Open iOS Settings", systemImage: "gear") {
                        Task { await UIApplication.shared.openAppSettings() }
                    }
                    .accessibilityIdentifier("apple-calendar-open-settings")
                } footer: {
                    Text("To remove system calendar access completely, turn off Calendars for ProcrastiMate in iOS Settings.")
                }
            } else if calendar.accessDenied {
                Section {
                    statusView(
                        title: "No calendar access",
                        systemImage: "calendar.badge.exclamationmark",
                        description: calendar.access == .restricted
                            ? "Calendar access is restricted on this device."
                            : "Allow full calendar access in iOS Settings to show Apple Calendar events."
                    )
                    if calendar.access == .denied {
                        Button("Open iOS Settings", systemImage: "gear") {
                            Task { await UIApplication.shared.openAppSettings() }
                        }
                        .accessibilityIdentifier("apple-calendar-open-settings")
                    }
                }
            } else {
                Section {
                    statusView(
                        title: "Not connected",
                        systemImage: "calendar.badge.plus",
                        description: "Show read-only events from Apple Calendar alongside your tasks in Calendar."
                    )
                    Button("Connect Apple Calendar", systemImage: "calendar.badge.plus") {
                        Task { await calendar.connectAppleCalendar() }
                    }
                    .accessibilityIdentifier("apple-calendar-connect")
                }
            }
        }
        .navigationTitle("Apple Calendar")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if calendar.showsAppleCalendar && counts.total > 1 {
                ToolbarItem(placement: presentedAsSheet ? .topBarLeading : .primaryAction) {
                    Button(allVisible ? "Hide all" : "Show all") {
                        if allVisible {
                            calendar.hideAllCalendars()
                        } else {
                            calendar.showAllCalendars()
                        }
                    }
                    .accessibilityIdentifier(allVisible ? "apple-calendar-hide-all" : "apple-calendar-show-all")
                }
            }
            if presentedAsSheet {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", role: .confirm) { onDone?() }
                        .accessibilityIdentifier("apple-calendar-done")
                }
            }
        }
        .animation(.snappy, value: calendar.showsAppleCalendar)
        .sensoryFeedback(.selection, trigger: calendar.hiddenCalendarIDs)
        .sensoryFeedback(.selection, trigger: calendar.appleCalendarConnected)
        .onAppear { calendar.reload() }
        .feedback(self)
    }

    private func statusView(title: String, systemImage: String, description: String) -> some View {
        ContentUnavailableView {
            SwiftUI.Label {
                Text(title)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: systemImage)
            }
        } description: {
            Text(description)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct AppleCalendarRow: View {
    @Environment(CalendarSync.self) private var calendar
    let calendarItem: AppleCalendarOption

    var body: some View {
        let visible = calendar.isCalendarVisible(calendarItem.id)
        Toggle(isOn: Binding(
            get: { visible },
            set: { calendar.setCalendarVisible(calendarItem.id, $0) }
        )) {
            HStack(spacing: 10) {
                Circle()
                    .fill(calendarItem.color)
                    .overlay(Circle().strokeBorder(.ink.opacity(0.15), lineWidth: 0.5))
                    .frame(width: 12, height: 12)
                    .accessibilityHidden(true)
                Text(calendarItem.title)
                    .foregroundStyle(.ink)
            }
        }
        .accessibilityIdentifier("apple-calendar-toggle-\(calendarItem.title)")
        .feedback(self)
    }
}
