import Core
import Feedback
import SwiftUI

/// Each value that changes on a tap (the tab, the open sheet, the store, the completion count) is read by the smallest
/// view that shows it, never here: a read in this body made every sheet, tab switch, and completion rebuild the tabs.
struct RootView: View {
    @Environment(Navigator.self) private var navigator
    @Environment(Session.self) private var session
    @Environment(SyncClient.self) private var sync

    var body: some View {
        Group {
            if session.signedIn, sync.unreadable {
                ContentUnavailableView {
                    SwiftUI.Label("Couldn’t open your tasks", systemImage: "externaldrive.badge.exclamationmark")
                } description: {
                    Text("This device could not read its copy of your tasks. Nothing you change would be saved until it can.")
                } actions: {
                    Button("Try again") { sync.retryRead() }.buttonStyle(.borderedProminent)
                }
            } else if session.signedIn {
                SignedIn()
            } else {
                SignInView()
            }
        }
        // Signing out from Settings, or a rejected token, must not leave a signed-in sheet over the sign-in screen.
        .onChange(of: session.signedIn) { _, signedIn in
            if !signedIn, navigator.sheet?.keepsWhenSignedOut != true { navigator.sheet = nil }
        }
    }
}

/// The open sheet, presented from the sheets' own window (see `SheetWindow`) and outside the sign-in gate, so a share
/// link opens its read-only page signed out too.
struct AppSheets: View {
    @Environment(Navigator.self) private var navigator
    /// Read from this window rather than shared with the tabs' one: the two windows are the same size, and a shared value
    /// set mid-rotation stalled both.
    @State private var splits = false

    var body: some View {
        let sheet = shown ? navigator.sheet : nil
        Color.clear
            .sheet(item: Binding(
                get: { sheet },
                // Unfolding moves open details from this sheet into the pane, and the sheet's dismissal must not close them.
                set: { if $0 != nil || shown { navigator.sheet = $0 } }
            )) { SheetView(sheet: $0) }
            .background { SheetCover(covering: sheet != nil) }
            .onGeometryChange(for: Bool.self, of: { SplitMetrics.splits(window: SplitMetrics.window($0)) }) { splits = $0 }
    }

    /// Quick add and Ramble are overlays, and details are a pane while the window splits.
    private var shown: Bool {
        navigator.quickAdd == nil && navigator.ramble == nil && !(splits && navigator.sheet?.detailsTaskID != nil)
    }
}

private struct SignedIn: View {
    var body: some View {
        // Quick add and Ramble are `Navigator.sheet` cases too, so the pane is closed and this column spans the window
        // whenever they are up, and the toasts stay above their scrims.
        SplitLayout {
            Tabs()
                // An overlay, not a `safeAreaInset`, so the bar floats over the lists; each tab's screens make room with
                // `tabBarClearance()` instead.
                .overlay(alignment: .bottom) { TabBar() }
                .overlay(alignment: .bottom) { QuickAddOverlay() }
                .overlay { RambleOverlay() }
                .overlay { ToastLayer() }
        }
        .background { CompletionFeedback() }
        .searchShortcuts()
    }
}

/// Where the screen splits into the tabs and the details pane.
enum SplitMetrics {
    /// Two phone-width columns: an unfolded iPhone Duo held landscape (951 pt) splits, while its outer screen, either
    /// way up (466 or 678 pt), and its inner screen held portrait (669 pt) keep the one column and the details sheet.
    static let minWindowWidth: CGFloat = 800

    static func window(_ proxy: GeometryProxy) -> CGFloat {
        proxy.size.width + proxy.safeAreaInsets.leading + proxy.safeAreaInsets.trailing
    }

    static func splits(window: CGFloat) -> Bool { window >= minWindowWidth }
}

/// The tabs, and beside them the open task's details once the window is wide enough. The two columns meet at the
/// window's middle, which on an unfolded iPhone Duo is the hinge, so neither column's content sits on the fold, and a
/// half-open Duo reads like a book: the list on one page, the task on the other.
private struct SplitLayout<Main: View>: View {
    @Environment(Navigator.self) private var navigator
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ViewBuilder let main: () -> Main
    @State private var trailing: CGFloat = 0
    @State private var window: CGFloat = 0

    var body: some View {
        let taskID = SplitMetrics.splits(window: window) ? navigator.sheet?.detailsTaskID : nil
        HStack(spacing: 0) {
            main()
                .frame(maxWidth: .infinity)
            if let taskID {
                DetailsPane(taskID: taskID)
                    // The pane starts at the middle of the whole window, safe areas included.
                    .frame(width: max(0, window / 2 - trailing))
                    .transition(.move(edge: .trailing))
            }
        }
        .animation(reduceMotion ? nil : .snappy(duration: 0.3), value: taskID == nil)
        .onGeometryChange(for: CGFloat.self, of: { $0.safeAreaInsets.trailing }) { trailing = $0 }
        .onGeometryChange(for: CGFloat.self, of: SplitMetrics.window) { window = $0 }
    }
}

/// Task details in their own column, the way they open in a sheet otherwise.
private struct DetailsPane: View {
    @Environment(Store.self) private var store
    let taskID: String

    var body: some View {
        TaskDetailsSheet(stack: store.ancestors(of: taskID).map(\.id) + [taskID])
            .environment(\.detailsPane, true)
            // Another task replaces the one shown rather than keeping its subtask path.
            .id(taskID)
            .background(Color(uiColor: .systemBackground).ignoresSafeArea())
            .overlay(alignment: .leading) {
                Rectangle().fill(.separator).frame(width: 1 / 3).ignoresSafeArea()
            }
    }
}

/// Every tab stays in the window once mounted, and switching only shows another. A `TabView` took each hidden tab out of
/// the window, so every switch ran a view controller transition and rebuilt the visible rows of the list it brought
/// back, for a system tab bar the app hides anyway.
private struct Tabs: View {
    @Environment(Navigator.self) private var navigator
    @State private var mounted: Set<AppTab> = []

    var body: some View {
        ZStack {
            ForEach(navigator.pins, id: \.self) { pin in
                mounted(.pin(pin)) { TabStack(tab: .pin(pin)) { RouteView(route: pin.route) } }
            }
            mounted(.browse) { TabStack(tab: .browse) { BrowseScreen().tracedScreen("Browse") } }
        }
        .task { await mountHidden() }
    }

    @ViewBuilder private func mounted(_ tab: AppTab, @ViewBuilder _ content: () -> some View) -> some View {
        let shown = navigator.tab == tab
        if shown || mounted.contains(tab) {
            content()
                .id(navigator.resets[tab, default: 0])
                .opacity(shown ? 1 : 0)
                .allowsHitTesting(shown)
                .accessibilityHidden(!shown)
                .zIndex(shown ? 1 : 0)
                .onAppear { mounted.insert(tab) }
        }
    }

    /// Building a tab's screen the first time costs 150 to 300 ms of main thread, nearly all of it SwiftUI making the
    /// navigation stack, toolbar menus, and list cells, so a first tap on each tab hitched. The hidden tabs mount one at a
    /// time once launch settles, with a gap between them for any tap, so a tap only ever shows a tab.
    private func mountHidden() async {
        try? await Task.sleep(for: .milliseconds(600))
        for tab in navigator.pins.map(AppTab.pin) + [.browse] where !mounted.contains(tab) {
            mounted.insert(tab)
            try? await Task.sleep(for: .milliseconds(150))
        }
    }
}

/// Quick add covers the bottom of the screen, so toasts move to the top while it is open, as on the web. They glide there
/// rather than jump, so a toast doesn't leave from under a finger reaching for Undo.
private struct ToastLayer: View {
    @Environment(Navigator.self) private var navigator
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ToastStack()
            .padding(.top, navigator.quickAdd == nil ? 0 : 8)
            .tabBarClearance()
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: navigator.quickAdd == nil ? .bottom : .top)
            .animation(reduceMotion ? nil : .snappy(duration: 0.3), value: navigator.quickAdd == nil)
    }
}

private struct CompletionFeedback: View {
    @Environment(TaskActions.self) private var actions

    var body: some View {
        Color.clear.sensoryFeedback(.success, trigger: actions.completions)
    }
}

/// The floating tab bar's size and place, shared by the bar and the inset that keeps every tab's content clear of it.
enum TabBarMetrics {
    static let height: CGFloat = 62
    /// From the screen's bottom edge, where the system tab bar sits, whatever the home indicator inset.
    static let bottomMargin: CGFloat = 21
    static let sideMargin: CGFloat = 21
    static let maxWidth: CGFloat = 520
    static let contentGap: CGFloat = 12
    static let inset: CGFloat = 4
    /// The narrowest a tab gets, which still reads a short project name. 68 rather than 70 fits five tabs (four pins and
    /// Browse) across a 393 pt iPhone, whose bar is 351 pt wide.
    static let tabMinWidth: CGFloat = 68

    static func barWidth(screen: CGFloat) -> CGFloat { min(screen - 2 * sideMargin, maxWidth) }

    /// Whether the add button moves above the tabs, because `tabs` (Browse included) don't fit beside it. It counts
    /// every pin, shown or not, so a pin hiding or coming back never moves the button.
    static func stacked(tabs: Int, screen: CGFloat) -> Bool {
        CGFloat(tabs) * tabMinWidth + 2 * inset + contentGap + height > barWidth(screen: screen)
    }

    /// How many pins fit beside Browse in a full-width bar on a screen this wide.
    static func maxPins(screen: CGFloat) -> Int {
        max(0, Int((barWidth(screen: screen) - 2 * inset) / tabMinWidth) - 1)
    }

    /// How far above the screen's bottom edge content must end to clear the bar, and the add button above it.
    static func clearance(stacked: Bool) -> CGFloat {
        bottomMargin + height + contentGap + (stacked ? height + contentGap : 0)
    }
}

extension Navigator {
    /// The pins the bar can name. A project or label that is gone keeps its pin stored, out of sight.
    func barPins(_ store: Store) -> [Pin] { pins.filter { store.label(of: $0) != nil } }
}

extension View {
    /// Lets a tab's screen scroll its last content above the floating tab bar and add button. The room shrinks by the
    /// safe area already below the content and goes away while the keyboard, which hides the bar, takes that space.
    func tabBarClearance() -> some View { modifier(TabBarClearance()) }
}

private struct TabBarClearance: ViewModifier {
    @Environment(Navigator.self) private var navigator
    @Environment(Store.self) private var store
    @State private var bottomInset: CGFloat = 0
    @State private var width: CGFloat = 0

    func body(content: Content) -> some View {
        let stacked = TabBarMetrics.stacked(tabs: navigator.barPins(store).count + 1, screen: width)
        content
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Color.clear
                    .frame(height: max(0, TabBarMetrics.clearance(stacked: stacked) - bottomInset))
                    .allowsHitTesting(false)
            }
            .onGeometryChange(for: CGFloat.self, of: { $0.safeAreaInsets.bottom }) { bottomInset = $0 }
            .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
    }
}

/// The app draws its own tab bar so quick add is one accent circle beside the tabs. The system bar cannot tint a tab,
/// and the role that gets a separate circle changed between iOS 26 (`.search`) and 27 (`.prominent`).
private struct TabBar: View {
    @Environment(Navigator.self) private var navigator
    @State private var keyboardShown = false

    var body: some View {
        let hidden = keyboardShown || navigator.quickAdd != nil
        TabBarItems()
            .opacity(hidden ? 0 : 1)
            .allowsHitTesting(!hidden)
            .animation(.snappy(duration: 0.2), value: hidden)
            .onMessage(of: UIScreen.self, for: .keyboardWillShow) { keyboardShown = $0.covers }
            .onMessage(of: UIScreen.self, for: .keyboardWillHide) { _ in keyboardShown = false }
        .feedback(self)
    }
}

/// Apart from `TabBar`, which reads the open sheet to hide while quick add is up, so opening details never rebuilds the
/// tabs and their menus. It reads the store for the pins, badge, and swap menus but not the open tab, so a switch
/// rebuilds only `TabItems` and never the list catalog behind the menus.
private struct TabBarItems: View {
    @Environment(Navigator.self) private var navigator
    @Environment(Store.self) private var store
    @Environment(\.today) private var today
    @State private var width: CGFloat = 0

    private var inboxBadge: Int {
        let due = Views.dueDays(store.openTasks, today, .inbox, in: store.timeZone)
        return due.overdue.count + due.today.count
    }

    var body: some View {
        // Every list keeps its tab while it is empty, so the bar never changes under the user. A place or an event stops
        // existing with its last open task, so its pin hides then, but not while it is open. The open tab is read only
        // for such a pin, so switching tabs does not rebuild this view.
        let pins = navigator.barPins(store).filter { store.exists($0, today: today) || navigator.tab == .pin($0) }
        let items = pins.compactMap { pin in store.label(of: pin).map { TabItem(pin: pin, label: $0, badge: pin == .inbox ? inboxBadge : 0) } }
        let swaps = store.pinGroups(excluding: navigator.pins, today: today)
        let stacked = TabBarMetrics.stacked(tabs: navigator.barPins(store).count + 1, screen: width)
        GlassEffectContainer(spacing: TabBarMetrics.contentGap) {
            if stacked {
                VStack(alignment: .trailing, spacing: TabBarMetrics.contentGap) {
                    addButton
                    TabItems(items: items, swaps: swaps)
                }
            } else {
                HStack(spacing: TabBarMetrics.contentGap) {
                    TabItems(items: items, swaps: swaps)
                    addButton
                }
            }
        }
        .frame(maxWidth: TabBarMetrics.maxWidth)
        .padding(.horizontal, TabBarMetrics.sideMargin)
        .padding(.bottom, TabBarMetrics.bottomMargin)
        .ignoresSafeArea(.all, edges: .bottom)
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
    }

    private var addButton: some View {
        Button { navigator.sheet = .quickAdd(navigator.listDefaults(store)) } label: {
            Image(systemName: "plus")
                .font(.title2.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: TabBarMetrics.height, height: TabBarMetrics.height)
                .contentShape(.circle)
                // On the label, not the button: glass around a plain-style button shrinks its tap area to the glyph.
                .glassEffect(.regular.tint(.accent).interactive(), in: .circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Quick add")
        // The open quick add card's identifier is also `Quick add`, so a test matching the label can hit the card.
        .accessibilityIdentifier("quick-add-button")
    }
}

private struct TabItem: Equatable {
    let pin: Pin
    let label: PinLabel
    let badge: Int
}

/// The tabs themselves, the one view a switch rebuilds.
private struct TabItems: View {
    @Environment(Navigator.self) private var navigator
    @Environment(Store.self) private var store
    let items: [TabItem]
    let swaps: [PinGroup]
    @State private var width: CGFloat = 0

    var body: some View {
        let tabs = items.map { AppTab.pin($0.pin) } + [.browse]
        let selected = tabs.firstIndex(of: navigator.tab)
        HStack(spacing: 0) {
            ForEach(items, id: \.pin.key) { item in
                pinItem(item)
                    .transition(.scale(scale: 0.6).combined(with: .opacity))
            }
            browseItem
        }
        .background(alignment: .leading) { selection(selected, of: tabs.count) }
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
        .padding(TabBarMetrics.inset)
        .animation(.snappy(duration: 0.25), value: items.map(\.pin))
        .glassEffect(.regular.interactive(), in: .capsule)
    }

    /// One capsule behind the row that slides to the open tab. A capsule in each tab's label, matched with
    /// `matchedGeometryEffect`, popped instead: a pin's label is a `Menu`'s, which UIKit hosts on its own, so the
    /// labels share no geometry to animate between. The tabs split the row evenly, so the open one's frame is its index.
    @ViewBuilder private func selection(_ index: Int?, of count: Int) -> some View {
        if let index, count > 0 {
            let tabWidth = width / CGFloat(count)
            Capsule()
                .fill(.ink.opacity(0.08))
                .frame(width: tabWidth)
                .offset(x: CGFloat(index) * tabWidth)
                .animation(.snappy(duration: 0.25), value: index)
                .animation(.snappy(duration: 0.25), value: count)
        }
    }

    /// Tapping an open pin at its root, or long pressing any pin, lists the screens it can switch to. A plain `Menu`
    /// opens on tap, and one with a primary action opens only on a long press.
    @ViewBuilder private func pinItem(_ item: TabItem) -> some View {
        let tab = AppTab.pin(item.pin)
        let selected = navigator.tab == tab
        let label = itemLabel(tab, item.label.title, item.label.systemImage, badge: item.badge)
        let menu = swapMenu(item.pin)
        Group {
            if selected, navigator.paths[tab, default: []].isEmpty {
                Menu { menu } label: { label }
            } else {
                Menu { menu } label: { label } primaryAction: {
                    if selected { navigator.paths[tab] = [] } else { navigator.tab = tab }
                }
            }
        }
        .menuStyle(.button)
        // A menu opening up from the bar would put its first rows nearest the tab, so the fixed lists stay on top.
        .menuOrder(.fixed)
        .buttonStyle(.plain)
        .itemAccessibility(item.label.title, badge: item.badge, selected: selected)
    }

    @ViewBuilder private func swapMenu(_ pin: Pin) -> some View {
        ForEach(swaps) { group in
            Section(group.title) {
                ForEach(group.pins, id: \.key) { next in
                    if let label = store.label(of: next) {
                        Button(label.title, systemImage: label.systemImage) { navigator.swap(pin, to: next) }
                    }
                }
            }
        }
    }

    private var browseItem: some View {
        let selected = navigator.tab == .browse
        return Button {
            if selected { navigator.paths[.browse] = [] } else { navigator.tab = .browse }
        } label: {
            itemLabel(.browse, "Browse", "square.grid.2x2")
        }
        .buttonStyle(.plain)
        .itemAccessibility("Browse", badge: 0, selected: selected)
    }

    private func itemLabel(_ tab: AppTab, _ title: String, _ symbol: String, badge: Int = 0) -> some View {
        let selected = navigator.tab == tab
        return VStack(spacing: 2) {
            Image(systemName: symbol)
                .symbolVariant(selected ? .fill : .none)
                .font(.title3)
                .frame(height: 28)
                .overlay(alignment: .topTrailing) {
                    if badge > 0 {
                        Text("\(badge)")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 5)
                            .frame(minWidth: 18, minHeight: 18)
                            .background(.red, in: .capsule)
                            .offset(x: 12, y: -4)
                    }
                }
            Text(title)
                .font(.caption2.weight(.medium))
                .lineLimit(1)
                .padding(.horizontal, 2)
        }
        .foregroundStyle(selected ? Color.accent : Color.primary)
        .frame(maxWidth: .infinity, minHeight: 54)
        .contentShape(.capsule)
        .animation(.snappy(duration: 0.25), value: selected)
    }
}

private extension View {
    func itemAccessibility(_ title: String, badge: Int, selected: Bool) -> some View {
        accessibilityLabel(badge > 0 ? "\(title), \(badge)" : title)
            .accessibilityAddTraits(selected ? [.isSelected, .isButton] : .isButton)
    }
}

private struct QuickAddOverlay: View {
    @Environment(Navigator.self) private var navigator

    var body: some View {
        ZStack(alignment: .bottom) {
            if let defaults = navigator.quickAdd {
                Color.scrim
                    .ignoresSafeArea()
                    .onTapGesture { navigator.sheet = nil }
                    .accessibilityHidden(true)
                    .transition(.opacity)
                QuickAddSheet(defaults: defaults)
                    // A phone's width at most, so the field and its chips stay together on a wide screen.
                    .frame(maxWidth: QuickAddMetrics.maxWidth)
                    .transition(.move(edge: .bottom))
            }
        }
        .animation(.snappy(duration: 0.3), value: navigator.quickAdd)
    }
}

private struct RambleOverlay: View {
    @Environment(Navigator.self) private var navigator

    var body: some View {
        ZStack {
            if let defaults = navigator.ramble {
                RambleDrawer(defaults: defaults)
                    .transition(.move(edge: .bottom))
            }
        }
        .animation(.spring(duration: 0.45, bounce: 0.12), value: navigator.ramble)
    }
}

extension EnvironmentValues {
    /// True for the screen at the bottom of a tab's stack, which has no back button.
    @Entry var tabRoot = false
    /// True for task details shown in the split layout's pane rather than in a sheet.
    @Entry var detailsPane = false
}

private struct TabStack<Content: View>: View {
    @Environment(Navigator.self) private var navigator
    let tab: AppTab
    @ViewBuilder let content: () -> Content

    var body: some View {
        NavigationStack(path: Binding(get: { navigator.paths[tab] ?? [] }, set: { navigator.paths[tab] = $0 })) {
            content()
                .environment(\.tabRoot, true)
                .tabBarClearance()
                .navigationDestination(for: Route.self) { RouteView(route: $0).tabBarClearance() }
        }
    }
}

private struct RouteView: View {
    let route: Route

    var body: some View {
        switch route {
        case .inbox: DueScreen(list: .inbox).tracedScreen("Inbox")
        case .tomorrow: DueScreen(list: .tomorrow).tracedScreen("Tomorrow")
        case .thisWeek: DueScreen(list: .thisWeek).tracedScreen("This week")
        case .calendar: CalendarScreen().tracedScreen("Calendar")
        case .noDate: NoDateScreen().tracedScreen("No date")
        case let .project(id): ProjectScreen(projectID: id)
        case let .label(id): LabelScreen(labelID: id)
        case let .place(key): PlaceScreen(key: key)
        case let .event(id): EventScreen(eventID: id)
        case .completed: CompletedScreen()
        }
    }
}

private struct SheetView: View {
    @Environment(Store.self) private var store
    let sheet: Sheet

    var body: some View {
        switch sheet {
        case let .quickAdd(defaults): QuickAddSheet(defaults: defaults)
        case let .ramble(defaults): RambleDrawer(defaults: defaults)
        case let .details(taskID): TaskDetailsSheet(stack: store.ancestors(of: taskID).map(\.id) + [taskID])
        case .settings: SettingsSheet()
        case let .sharedLink(token): SharedLinkSheet(token: token)
        }
    }
}
