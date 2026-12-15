import Core
import ImageIO
import Feedback
import SwiftUI
import UIKit

/// Quick add: a glass card attached to the top of the keyboard with the smart input, the chips that spell out what
/// the text set, and the project picker. It is an overlay rather than a sheet, because a sheet floats above the
/// keyboard with a gap. Saving keeps it open for the next task; dismissing discards the draft.
struct QuickAddSheet: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(\.clock) private var clock
    @Environment(TaskAttachments.self) private var attachments

    /// Quick add names every space's projects and labels a task may land on, and a picked one moves the task there.
    private var spaceProjects: [Project] { store.everySpace.projects }
    private var spaceSections: [ProjectSection] { store.everySpace.sections }
    private var spaceLabels: [Core.Label] { store.everySpace.labels }

    @State private var draft: QuickAddDraft
    @State private var listAt: Int?
    @State private var subtasks: [DraftSubtask] = []
    @State private var subtaskText = ""
    @State private var subtaskLiteral = false
    @State private var subtasksOpen = false
    /// Buttons opened from the `+` menu stay in the row for this draft, so their picker has a chip to hang from.
    @State private var opened: [QuickAddButton] = []
    @State private var openTriggers: [QuickAddButton: Int] = [:]
    @State private var scrollTarget: QuickAddButton?
    @State private var fade = RowFade()
    /// Images and files wait here until the task exists, then attach through task details' offline upload path.
    @State private var drafted: [DraftImage] = []
    @State private var draftedFiles: [PickedFile] = []
    /// Drafted files a saved task took, which `TaskAttachments` discards; the rest are discarded with the draft.
    @State private var attaching: Set<UUID> = []
    @State private var imageSource: ImageSource?
    /// Images and files still loading, or images making their thumbnail. Saving waits for them, so none is lost.
    @State private var loadingImages = 0
    /// How far the finger has moved the grabber, up negative. Up grows the card toward the top of the screen, down
    /// lowers it, both 1:1.
    @State private var pull: CGFloat = 0
    /// How far the card can grow before it reaches the top, measured while it rests.
    @State private var room: CGFloat = 0
    @State private var saves = 0
    @FocusState private var focused: Bool
    @FocusState private var subtaskFocused: Bool

    init(defaults: QuickAddDefaults) {
        _draft = State(initialValue: QuickAddDraft(defaults: defaults))
    }

    private var showMic: Bool { draft.text.isEmpty }
    private var hasDrafted: Bool { !drafted.isEmpty || !draftedFiles.isEmpty }
    private var draftedCount: Int { drafted.count + draftedFiles.count }
    private var context: QuickAddDraft.Context {
        QuickAddDraft.Context(now: clock.now, projects: spaceProjects, sections: spaceSections, labels: spaceLabels, zone: clock.timeZone)
    }

    var body: some View {
        let parsed = draft.parse(context)
        let resolved = draft.resolved(parsed)
        let landing = store.landing(projectId: resolved.projectId, sectionId: resolved.sectionId)
        VStack(alignment: .leading, spacing: 12) {
            SmartInput(
                text: Binding(get: { draft.text }, set: { draft.setText($0) }),
                tokens: parsed.tokens,
                label: "Task name",
                placeholder: "Call mom tomorrow 5pm p1 remind me 30m before",
                suggestNames: !draft.literal,
                projectId: resolved.projectId,
                listAt: $listAt,
                // Ten lines, so a long dictated title stays readable. With the subtask list open the card has to fit it
                // above the keyboard too, so the title goes back to four lines and the subtask field stays at three.
                maxHeight: subtasksOpen || !subtasks.isEmpty ? 104 : 240,
                focused: $focused,
                onPasteImages: { addImages($0) },
                onSubmit: { submit() }
            )
            .font(.body.weight(.medium))
            .padding(.trailing, showMic ? QuickAddMetrics.cornerButton + 4 : 0)
            .overlay(alignment: .trailing) {
                if showMic { micButton.transition(.scale(scale: 0.6).combined(with: .opacity)) }
            }
            .animation(.snappy(duration: 0.16), value: showMic)
            if hasDrafted || loadingImages > 0 {
                draftedImages.transition(.opacity.combined(with: .move(edge: .top)))
            }
            if subtasksOpen || !subtasks.isEmpty {
                QuickAddSubtasks(spaceLabels: spaceLabels, subtasks: $subtasks, text: $subtaskText, literal: $subtaskLiteral, focused: $subtaskFocused) { submit() }
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
            HStack(spacing: 6) {
                chipRow(parsed, resolved)
                QuickAddMenu(
                    buttons: supported,
                    priority: resolved.priority,
                    onPriority: { draft.pick(priority: $0, context) },
                    onImage: { imageSource = $0 },
                    run: { run($0) }
                )
            }
            .animation(.snappy(duration: 0.16), value: parsed.tokens)
            // The room a drag up adds, so the chips and footer stay on the keyboard while the card grows.
            .padding(.top, grow)

            HStack(spacing: 8) {
                ProjectChip(projectId: resolved.projectId, sectionId: landing.sectionId, missingSection: landing.missing) { projectId, sectionId in
                    draft.pick(projectId: projectId, sectionId: sectionId, context)
                }
                Spacer(minLength: 0)
                Button("Cancel") { navigator.sheet = nil }
                    .buttonStyle(.plain)
                    .foregroundStyle(.muted)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                Button("Add task") { submit() }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .disabled((parsed.title.isEmpty && !hasDrafted) || loadingImages > 0 || landing.missing)
            }
        }
        .animation(.snappy(duration: 0.2), value: subtasksOpen)
        .animation(.snappy(duration: 0.2), value: drafted)
        .animation(.snappy(duration: 0.2), value: draftedFiles)
        .onDisappear {
            for file in draftedFiles where !attaching.contains(file.id) { file.discard() }
        }
        .imageSource($imageSource) { addImages($0) } onFiles: { addFiles($0) }
        .padding(.horizontal, 16)
        .padding(.top, 20)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .top) { grabber }
        .background {
            // Runs under the home indicator when the keyboard is down, and on behind the keyboard when it is up, so the
            // keyboard's rounded top corners show the card instead of the scrim.
            Color.clear
                .glassEffect(.regular, in: UnevenRoundedRectangle(topLeadingRadius: 32, topTrailingRadius: 32, style: .continuous))
                .ignoresSafeArea(edges: .bottom)
        }
        // A tap between controls, or just beside the plain mic glyph, would otherwise reach the scrim and close the card.
        .contentShape(.rect)
        // Above the card, so the list behind stays still while each saved task shows here. After the content shape,
        // which would otherwise keep taps from reaching it outside the card.
        .overlay(alignment: .top) {
            if let added = navigator.added {
                // A zero-height frame on the card's top edge, with the card hanging above it at its own height.
                AddedTaskCard(taskID: added)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 8)
                    .padding(.bottom, 10)
                    .frame(height: 0, alignment: .bottom)
            }
        }
        .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).minY }) { top in
            if pull == 0 { room = max(0, top - 70) }
        }
        .offset(y: max(pull, 0))
        // The labels picker lists, and creates in, the space the task will land in, as the web's draft home does.
        .environment(\.space, store.creationSpace(projectId: resolved.projectId, labelIds: resolved.labelIds))
        .environment(\.namesFromEverySpace, true)
        .sensoryFeedback(.selection, trigger: draft.picked)
        .sensoryFeedback(.success, trigger: saves)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("Quick add")
        .onAppear {
            focused = true
            draft.startAtPlace(spaceLabels)
        }
        .onChange(of: subtaskFocused) {
            if !subtaskFocused, subtaskText.isEmpty, subtasks.isEmpty { subtasksOpen = false }
        }
        .feedback(self)
    }

    private var plainTextChip: some View {
        Button {
            draft.literal.toggle()
        } label: {
            Chip(systemImage: "textformat", text: "", tone: draft.literal ? .accent : .muted, fill: draft.literal ? .accent : nil)
                .contentShape(.rect.inset(by: -6))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Plain text")
        .accessibilityValue(draft.literal ? "On" : "Off")
        .accessibilityAddTraits(draft.literal ? .isSelected : [])
    }

    private var subtaskChip: some View {
        Button {
            subtasksOpen = true
            subtaskFocused = true
        } label: {
            Chip(
                systemImage: "checklist",
                text: subtasks.isEmpty ? "" : "\(subtasks.count)",
                tone: subtasksOpen || !subtasks.isEmpty ? .ink : .muted
            )
            .contentShape(.rect.inset(by: -6))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(subtasks.isEmpty ? "Add subtask" : "Add subtask, \(subtasks.count) added")
    }

    private var imagesChip: some View {
        Menu {
            ImageSourceButtons { imageSource = $0 }
        } label: {
            Chip(systemImage: QuickAddButton.images.systemImage, text: hasDrafted ? "\(draftedCount)" : "", tone: hasDrafted ? .ink : .muted)
                .contentShape(.rect.inset(by: -6))
        }
        .accessibilityLabel(hasDrafted ? "Add attachment, \(draftedCount) added" : "Add attachment")
    }

    private var draftedImages: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(Array(drafted.enumerated()), id: \.element.id) { index, image in
                    Group {
                        if let preview = image.preview {
                            Image(uiImage: preview).resizable().aspectRatio(contentMode: .fill)
                        } else {
                            Color.ink.opacity(0.06)
                        }
                    }
                    .frame(width: 56, height: 56)
                    .clipShape(.rect(cornerRadius: 12))
                    .accessibilityElement()
                    .accessibilityLabel("Image \(index + 1) of \(drafted.count)")
                    .overlay(alignment: .topTrailing) {
                        Button {
                            drafted.removeAll { $0.id == image.id }
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 9, weight: .bold))
                                .foregroundStyle(.background)
                                .frame(width: 20, height: 20)
                                .background(.ink, in: .circle)
                                .frame(width: 44, height: 44)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .offset(x: 14, y: -14)
                        .accessibilityLabel("Remove image \(index + 1)")
                    }
                    .transition(.scale(scale: 0.85).combined(with: .opacity))
                }
                ForEach(Array(draftedFiles.enumerated()), id: \.element.id) { index, file in
                    HStack(spacing: 6) {
                        Image(systemName: file.kind.systemImage)
                            .foregroundStyle(file.kind.color.tone)
                        Text(file.name)
                            .font(.footnote.weight(.medium))
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .frame(maxWidth: 140, alignment: .leading)
                        Button {
                            draftedFiles.removeAll { $0.id == file.id }
                            file.discard()
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 9, weight: .bold))
                                .foregroundStyle(.muted)
                                .frame(width: 32, height: 44)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Remove attachment \(index + 1)")
                    }
                    .padding(.leading, 10)
                    .frame(height: 56)
                    .background(file.kind.color.fill.opacity(0.5), in: .rect(cornerRadius: 12))
                    .accessibilityElement(children: .contain)
                    .transition(.scale(scale: 0.85).combined(with: .opacity))
                }
                ForEach(0 ..< loadingImages, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: 12)
                        .fill(.ink.opacity(0.06))
                        .frame(width: 56, height: 56)
                        .overlay { ProgressView() }
                        .accessibilityLabel("Adding attachment")
                }
            }
            .padding(.vertical, 8)
            .padding(.trailing, 8)
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Attachments to attach")
    }

    private func addImages(_ load: @escaping ImageLoad) {
        focused = true
        loadingImages += 1
        Task {
            defer { loadingImages -= 1 }
            for data in await load() {
                let preview = await Task.detached(priority: .userInitiated) { ImageEncoder.preview(data) }.value
                drafted.append(DraftImage(data: data, preview: preview.map(UIImage.init)))
            }
        }
    }

    /// A picked file the image path can read joins the drafted images; any other waits as a file.
    private func addFiles(_ load: @escaping FileLoad) {
        focused = true
        loadingImages += 1
        Task {
            defer { loadingImages -= 1 }
            for file in await load() {
                let image = file.isImage
                    ? await Task.detached(priority: .userInitiated) { file.data().flatMap { data in ImageEncoder.preview(data).map { (data, $0) } } }.value
                    : nil
                if let (data, preview) = image {
                    file.discard()
                    drafted.append(DraftImage(data: data, preview: UIImage(cgImage: preview)))
                } else {
                    draftedFiles.append(file)
                }
            }
        }
    }

    /// The card's extra height while dragged up, past its room rubber-banded like a scroll view.
    private var grow: CGFloat {
        guard pull < 0 else { return 0 }
        let over = -pull - room
        return over <= 0 ? -pull : room + (1 - 1 / (over * 0.55 / 120 + 1)) * 120
    }

    /// The grabber drags the card with the finger. Released, it grows into task details, closes, or springs back,
    /// by how far it went or how fast it was thrown. A tap expands too.
    private var grabber: some View {
        Capsule()
            .fill(Color.ink.opacity(0.25))
            .frame(width: 36, height: 5)
            .frame(maxWidth: .infinity, minHeight: 24)
            .contentShape(.rect)
            .gesture(
                // Global, because the grabber rides on the card it moves, and local translations would feed back.
                DragGesture(minimumDistance: 4, coordinateSpace: .global)
                    .onChanged { pull = $0.translation.height }
                    .onEnded { value in
                        let velocity = value.velocity.height
                        if pull < -8, -pull > room * 0.3 || velocity < -500 {
                            withAnimation(.snappy(duration: 0.26)) { pull = -room } completion: {
                                if !expand() { withAnimation(.spring(duration: 0.35, bounce: 0.15)) { pull = 0 } }
                            }
                        } else if pull > 8, pull > 120 || velocity > 500 {
                            navigator.sheet = nil
                        } else {
                            withAnimation(.spring(duration: 0.35, bounce: 0.15)) { pull = 0 }
                        }
                    }
            )
            .onTapGesture { expand() }
            .accessibilityElement()
            .accessibilityLabel("Open in task details")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { expand() }
            .accessibilityIdentifier("Quick add grabber")
    }

    private var micButton: some View {
        Button {
            navigator.sheet = .ramble(draft.defaults)
        } label: {
            Image(systemName: "mic.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: QuickAddMetrics.cornerButton, height: QuickAddMetrics.cornerButton)
                .glassEffect(.regular.tint(.accent).interactive(), in: .circle)
                // Flush right, so it sits on the same edge as the `+` below it.
                .frame(width: 44, height: 44, alignment: .trailing)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Ramble")
    }

    /// One line that scrolls sideways, faded at whichever end has more chips past it.
    private func chipRow(_ parsed: QuickAdd.Parsed, _ resolved: Resolved) -> some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                HStack(spacing: 6) {
                    chips(parsed, resolved)
                }
                .padding(.vertical, 6)
            }
            .scrollIndicators(.hidden)
            .onScrollGeometryChange(for: RowFade.self) { geometry in
                RowFade(
                    start: geometry.contentOffset.x > 1,
                    end: geometry.contentOffset.x + geometry.containerSize.width < geometry.contentSize.width - 1
                )
            } action: { _, value in
                fade = value
            }
            .mask {
                HStack(spacing: 0) {
                    LinearGradient(colors: [.clear, .black], startPoint: .leading, endPoint: .trailing)
                        .frame(width: fade.start ? 20 : 0)
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                        .frame(width: fade.end ? 20 : 0)
                }
            }
            .onChange(of: scrollTarget) {
                guard let scrollTarget else { return }
                withAnimation(.snappy) { proxy.scrollTo(scrollTarget) }
                self.scrollTarget = nil
            }
        }
        .padding(.vertical, -6)
    }

    private typealias Resolved = (due: Due?, priority: Priority, projectId: String?, sectionId: String?, labelIds: [String])

    /// Each attribute that holds something shows in the row even when it is not pinned.
    private func filled(_ parsed: QuickAdd.Parsed, _ resolved: Resolved) -> [QuickAddButton] {
        var buttons: [QuickAddButton] = []
        if resolved.due != nil { buttons.append(.date) }
        if resolved.priority != .default { buttons.append(.priority) }
        if !draft.picked.reminders.isEmpty || !parsed.reminders.isEmpty { buttons.append(.reminders) }
        if parsed.recurrence ?? draft.picked.recurrence != nil { buttons.append(.repeat) }
        if !resolved.labelIds.isEmpty { buttons.append(.labels) }
        if subtasksOpen || !subtasks.isEmpty { buttons.append(.subtasks) }
        if hasDrafted { buttons.append(.images) }
        if (parsed.location ?? draft.picked.location) != nil { buttons.append(.location) }
        if draft.picked.event != nil { buttons.append(.event) }
        return buttons
    }

    /// An event stands in for the date and the repeat, as in task details.
    private var supported: [QuickAddButton] {
        draft.picked.event == nil ? QuickAddButton.allCases : QuickAddButton.allCases.filter { $0 != .date && $0 != .repeat }
    }

    @ViewBuilder
    private func chips(_ parsed: QuickAdd.Parsed, _ resolved: Resolved) -> some View {
        let buttons = QuickAddButtons.rowButtons(store.quickAddButtons, opened + filled(parsed, resolved), supported)
        plainTextChip
        ForEach(buttons) { button in
            chip(button, parsed, resolved).id(button)
        }
        // The name the suggestion list is open on already offers to create it there.
        ForEach(draft.literal ? [] : NameSearch.unknownNames(draft.text, parsed.tokens, spaceProjects, spaceLabels).filter { $0.start != listAt }, id: \.self) { name in
            let title = "Create \(name.sigil.rawValue)\(name.name)"
            Button { create(name) } label: {
                Chip(systemImage: "plus", text: title, tone: .accent)
                    .frame(minHeight: 44)
                    .contentShape(.rect)
            }
                .buttonStyle(.plain)
                .accessibilityLabel(title)
        }
    }

    @ViewBuilder
    private func chip(_ button: QuickAddButton, _ parsed: QuickAdd.Parsed, _ resolved: Resolved) -> some View {
        let trigger = openTriggers[button, default: 0]
        switch button {
        case .date:
            DueChip(due: resolved.due, openTrigger: trigger) { draft.pick(due: $0, context) }
        case .priority:
            PriorityChip(priority: resolved.priority, iconOnly: true) { draft.pick(priority: $0, context) }
        case .reminders:
            ReminderChip(reminders: draft.picked.reminders, due: resolved.due, openTrigger: trigger) {
                draft.picked.reminders = $0
            }
            let reminders = zip(parsed.tokens.filter { $0.kind == .reminder }, parsed.reminders).map(ParsedReminder.init)
            ForEach(reminders, id: \.self) { item in
                Chip(systemImage: "bell.fill", text: Format.formatReminder(item.reminder, clock.today), tone: .toneWeek)
            }
        case .repeat:
            RepeatChip(recurrence: parsed.recurrence ?? draft.picked.recurrence, due: resolved.due, openTrigger: trigger) {
                draft.pick(recurrence: $0, start: $1, due: resolved.due, context)
            }
        case .labels:
            let place = parsed.location ?? draft.picked.location
            LabelsChip(labelIds: Triggers.pickedLabels(spaceLabels, labelIds: resolved.labelIds, location: place), openTrigger: trigger) {
                let applied = Triggers.applyPickedLabels(spaceLabels, $0, place)
                draft.pick(labelIds: applied.labelIds, parsed, context)
                if applied.location != place { draft.pick(location: applied.location, context) }
            }
        case .subtasks:
            subtaskChip
        case .images:
            imagesChip
        case .location:
            LocationChip(location: parsed.location ?? draft.picked.location, openTrigger: trigger) { draft.pick(location: $0, context) }
        case .event:
            EventChip(event: draft.picked.event, openTrigger: trigger) { draft.picked.event = $0 }
        }
    }

    /// Runs a `+` menu action: the checklist opens its field, and every other button opens its picker in the row.
    private func run(_ button: QuickAddButton) {
        if button == .subtasks {
            subtasksOpen = true
            subtaskFocused = true
            return
        }
        if !opened.contains(button) { opened.append(button) }
        scrollTarget = button
        Task {
            // The menu has to finish closing before a popover can present from the chip.
            try? await Task.sleep(for: .milliseconds(350))
            openTriggers[button, default: 0] += 1
        }
    }

    /// Creates a typed name only when its chip is tapped, so the parser then reads it like any other.
    private func create(_ name: NameSearch.UnknownName) {
        switch name.sigil {
        case .project: _ = store.addProject(name.name)
        case .label: _ = store.addLabel(name.name)
        case .section: break
        }
        focused = true
    }

    private func save(untitled: Bool = false) -> TaskItem? {
        guard loadingImages == 0 else { return nil }
        let resolved = draft.resolved(draft.parse(context))
        guard !store.landing(projectId: resolved.projectId, sectionId: resolved.sectionId).missing else { return nil }
        guard let task = draft.resolve(draft.parse(context), untitled: untitled, images: drafted.count, files: draftedFiles.map(\.name)) else { return nil }
        let typing = DraftSubtask(text: subtaskText, literal: subtaskLiteral)
            .parsed(now: clock.now, labels: spaceLabels, in: clock.timeZone, literal: subtaskLiteral)
        let children = subtasks.compactMap { $0.task(now: clock.now, labels: spaceLabels, in: clock.timeZone) } + (typing.map { [$0] } ?? [])
        let added: TaskItem? = withAnimation(.snappy) {
            guard let added = store.addTask(task) else { return nil }
            for child in children { _ = store.addTask(child, parentId: added.id) }
            return added
        }
        guard let added else { return nil }
        let sources = drafted.map(\.data)
        let files = draftedFiles
        attaching.formUnion(files.map(\.id))
        if !sources.isEmpty || !files.isEmpty {
            Task { [attachments] in
                await attachments.attach(added.id, sources)
                await attachments.attach(added.id, files: files)
            }
        }
        navigator.reuseAdded(added)
        return added
    }

    /// Quick add stays open for the next task, which starts where this one went, with the keyboard still up.
    private func submit() {
        guard let added = save() else { return }
        withAnimation(AddedTaskCard.arrival) { navigator.added = added.id }
        announce(added)
        saves += 1
        focused = true
        withAnimation(.snappy(duration: 0.2)) {
            draft = QuickAddDraft(defaults: Screens.reusedDefaults(added, store.labels, date: draft.defaults.date))
            draft.startAtPlace(spaceLabels)
            subtasks = []
            subtaskText = ""
            subtaskLiteral = false
            subtasksOpen = false
            opened = []
            drafted = []
            draftedFiles = []
        }
    }

    /// The card stands in for the toast that used to name where the task went, so VoiceOver still hears it.
    private func announce(_ task: TaskItem) {
        let route = navigator.destination(of: task, labels: store.labels, today: clock.today, in: clock.timeZone)
        let text = route.map { "Added to \(Screens.addedName($0.screen, store.projects))" } ?? "Added \(task.title)"
        AccessibilityNotification.Announcement(text).post()
    }

    /// The full editor is task details, so expanding saves the draft, even untitled, closes quick add, and opens it there.
    @discardableResult
    private func expand() -> Bool {
        guard let added = save(untitled: true) else { return false }
        navigator.openAdded(added.id)
        return true
    }
}

private struct DraftImage: Identifiable, Equatable {
    let id = UUID()
    let data: Data
    let preview: UIImage?

    static func == (a: DraftImage, b: DraftImage) -> Bool { a.id == b.id }
}

/// The mic and the `+` are one size, so the two read as a column on the card's right edge.
enum QuickAddMetrics {
    static let cornerButton: CGFloat = 32
    static let maxWidth: CGFloat = 600
}

private struct RowFade: Equatable {
    var start = false
    var end = false
}

private struct ParsedReminder: Hashable {
    let token: QuickAdd.Token
    let reminder: Reminder
}
