import Foundation
import Observation

/// The batch of row writes one command produced, for the space it ran on. `version` counts commits, so the database
/// writer can say which one it has finished.
public struct RowBatch: Hashable, Sendable {
    public let version: Int
    public let owner: String
    public let writes: [RowWrite]
    /// When set, `LocalDatabase.write` records this id in its local-only ingested-feedback table in the same transaction.
    public let ingestedFeedbackID: String?

    public init(version: Int, owner: String, writes: [RowWrite], ingestedFeedbackID: String? = nil) {
        self.version = version
        self.owner = owner
        self.writes = writes
        self.ingestedFeedbackID = ingestedFeedbackID
    }
}

/// The app's one store: the local database's rows in memory, grouped into spaces, with every command from
/// `StoreRules`. A command applies to memory at once, and `commit` hands the rows it changed to `writer`, which writes
/// them to the local database in order. When the database changes, from a local write or from sync, the app reads it
/// again and calls `reload`.
@MainActor @Observable
public final class Store {
    /// The signed-in user: the owner of the own space and the `user_id` of every row written to it.
    public private(set) var me: String
    /// The user's own data and settings.
    public private(set) var snapshot: Snapshot {
        didSet { index = StoreIndex(own: snapshot, shared: spaces) }
    }
    /// Every space shared with the user, by owner id.
    public private(set) var spaces: [String: Snapshot] {
        didSet { index = StoreIndex(own: snapshot, shared: spaces) }
    }
    /// Observed, not ignored, so a view reading a lookup re-renders with the snapshot.
    private var index = StoreIndex()
    public private(set) var access: [Access]
    /// Names for the ids in shares, comments, and activity. Kept on the device, never synced.
    public private(set) var people: [Person]

    /// Writes each commit's rows to the local database, one batch after another, then calls `written`.
    @ObservationIgnored public var writer: ((RowBatch) -> Void)?
    @ObservationIgnored private let clock: AppClock
    @ObservationIgnored private let newId: () -> String
    @ObservationIgnored private var version = 0
    @ObservationIgnored private var writtenVersion = 0
    @ObservationIgnored private var reloadDeferred = false
    @ObservationIgnored private var savedWaiters: [(version: Int, resume: CheckedContinuation<Void, Never>)] = []
    /// Whether the local database holds the user's settings row. Until it does, a settings change waits in
    /// `unsavedSettings`, so no client ever writes a settings row of its own.
    @ObservationIgnored private var settingsStored: Bool
    @ObservationIgnored private var unsavedSettings: [String: JSONValue] = [:]
    @ObservationIgnored private var readOnly: Set<String> = []
    /// Where each deleted task lived, so undo puts it back in the same space.
    @ObservationIgnored private var deletedFrom: [String: SpaceKey] = [:]
    /// Undos still on offer, each with the space it runs in.
    @ObservationIgnored private var undos: [(id: Int, space: SpaceKey, undo: Undo)] = []
    @ObservationIgnored private var lastUndo = 0
    /// Picks a color for a new label from its name after it is created, such as the on-device model on iOS. Nil keeps
    /// `LabelColors.defaultLabelColor`, which every label starts with so creating one stays instant and offline.
    @ObservationIgnored public var labelColorSuggester: ((String) async -> LabelColor?)?
    /// Labels created this session that no local command has renamed or recolored since, because comparing values
    /// misses a color changed and changed back before the suggestion arrives.
    @ObservationIgnored private var untouchedLabels: Set<String> = []

    public init(
        me: String,
        spaces: Spaces = Spaces(),
        people: [Person] = [],
        clock: AppClock,
        newId: @escaping () -> String = { UUID().uuidString.lowercased() }
    ) {
        self.me = me
        self.clock = clock
        self.newId = newId
        self.people = people
        snapshot = spaces.own
        self.spaces = spaces.shared
        index = StoreIndex(own: spaces.own, shared: spaces.shared)
        access = spaces.access
        readOnly = Self.readOnly(spaces.access)
        settingsStored = spaces.settingsStored
    }

    /// Replaces the data with what the local database holds. A reload read while a local commit was still on its way
    /// to the database would undo that commit on screen, so it waits until the writer catches up.
    public func reload(_ next: Spaces) {
        guard writtenVersion == version else {
            reloadDeferred = true
            return
        }
        settingsStored = next.settingsStored
        var own = next.own
        if !unsavedSettings.isEmpty, let settings = try? own.settings.merging(unsavedSettings) { own.settings = settings }
        if settingsStored, !unsavedSettings.isEmpty {
            unsavedSettings = [:]
            write(own, over: next.own, in: .own)
        } else if snapshot != own {
            snapshot = own
        }
        if spaces != next.shared { spaces = next.shared }
        if access != next.access {
            access = next.access
            readOnly = Self.readOnly(next.access)
        }
    }

    /// The writer finished every batch up to `version`. True when a reload was held back meanwhile, so the caller
    /// reads the database again.
    public func written(_ version: Int) -> Bool {
        writtenVersion = max(writtenVersion, version)
        let done = savedWaiters.filter { $0.version <= writtenVersion }
        savedWaiters.removeAll { $0.version <= writtenVersion }
        for waiter in done { waiter.resume.resume() }
        guard writtenVersion == self.version, reloadDeferred else { return false }
        reloadDeferred = false
        return true
    }

    /// Returns once the writer finished every commit made before the call, for work the process may not outlive, like
    /// an App Intent the system runs without the app on screen.
    public func saved() async {
        let target = version
        guard writtenVersion < target else { return }
        await withCheckedContinuation { savedWaiters.append((target, $0)) }
    }

    /// Starts over empty for another user, after the app cleared the local database.
    public func switchUser(to me: String) {
        self.me = me
        snapshot = .empty
        spaces = [:]
        access = []
        people = []
        readOnly = []
        deletedFrom = [:]
        undos = []
        settingsStored = false
        unsavedSettings = [:]
    }

    private static func readOnly(_ access: [Access]) -> Set<String> {
        Set(access.filter { $0.kind == .task && $0.role == .view }.map(\.entityId))
    }

    /// The user's own tasks, projects (in their order), and labels, which the personal views (Inbox, Today, No date,
    /// places, search) show.
    public var tasks: [TaskItem] { snapshot.tasks }
    /// `tasks` without the completed ones, for every view that only lists open tasks.
    public var openTasks: [TaskItem] { index.openTasks }
    public var projects: [Project] { StoreRules.projectsInOrder(snapshot.projects) }
    public var labels: [Label] { snapshot.labels }
    public var sections: [ProjectSection] { snapshot.sections }

    public var allTasks: [TaskItem] { index.allTasks }
    public var allProjects: [Project] { index.allProjects }
    public var allLabels: [Label] { index.allLabels }
    public var allSections: [ProjectSection] { index.allSections }

    /// Shared spaces by owner name, with their ids. An owner the people cache does not know yet shows as `Someone`.
    public var sharedSpaces: [SharedSpace] {
        spaces.map { id, data in
            SharedSpace(id: id, owner: person(id) ?? Person(id: id, name: "Someone", kind: .human), data: data)
        }
        .sorted { ($0.owner.name, $0.id) < ($1.owner.name, $1.id) }
    }

    public func task(_ id: String) -> TaskItem? { index.tasks[id] }

    /// When `task` counts as done: its own completion, or its nearest completed ancestor's.
    public func completedAt(_ task: TaskItem) -> Int? { Triggers.completedAt(of: task, lookup: self.task) }

    public func project(_ id: String?) -> Project? { id.flatMap { index.projects[$0] } }

    public func section(_ id: String?) -> ProjectSection? { id.flatMap { index.sections[$0] } }

    public func sections(of projectId: String) -> [ProjectSection] { StoreRules.sectionsOf(allSections, projectId) }

    public func label(_ id: String) -> Label? { index.labels[id] }

    public func labels(of task: TaskItem) -> [Label] { task.labelIds.compactMap(label) }

    /// A task's subtasks in sibling order, from the index, so a row never groups the whole list.
    public func children(of taskID: String) -> [TaskItem] { index.children[taskID] ?? [] }

    /// From the root down to the task's parent, walked through the index, as `Subtasks.ancestorsOf` does over a list.
    public func ancestors(of taskID: String) -> [TaskItem] {
        task(taskID).map { Triggers.ancestors(of: $0, lookup: task).reversed() } ?? []
    }

    public func space(ofTask id: String) -> SpaceKey? { index.tasks[id] == nil ? nil : index.spaces[id] }
    public func space(ofProject id: String) -> SpaceKey? { index.projects[id] == nil ? nil : index.spaces[id] }
    public func space(ofLabel id: String) -> SpaceKey? { index.labels[id] == nil ? nil : index.spaces[id] }

    /// This user's `access` rows in the space someone shared with them that `screen`'s project or label lives in. Nil
    /// on the user's own lists and on every other screen, which always take a task.
    public func access(of screen: ListScreen?) -> [Access]? {
        let space: SpaceKey? = switch screen {
        case let .project(id, _)?: self.space(ofProject: id)
        case let .label(id)?: self.space(ofLabel: id)
        default: nil
        }
        guard case let .shared(owner)? = space else { return nil }
        return access.filter { $0.owner == owner }
    }

    /// The space someone shared with this user that `screen`'s project or label lives in, as adding reads it.
    public func addSpace(of screen: ListScreen?) -> Screens.Space? {
        guard let access = access(of: screen) else { return nil }
        let sections = access.first.flatMap { spaces[$0.owner]?.data.sections } ?? []
        return Screens.Space(access: access, sections: sections.map { (id: $0.id, projectId: $0.projectId) })
    }

    /// Whether `screen` takes new tasks. A project or label shared with this user to view only takes none.
    public func canAdd(to screen: ListScreen?) -> Bool { Screens.canAdd(to: screen, addSpace(of: screen)) }

    /// What quick add starts with on `screen`, as `Screens.defaults` maps it.
    public func quickAddDefaults(_ screen: ListScreen?) -> QuickAddDraft.Defaults {
        Screens.defaults(screen, tasks, addSpace(of: screen), today: clock.today)
    }

    /// Where a new task in `projectId` lands, as `Screens.landingSection` decides for a project shared by its sections.
    public func landing(projectId: String?, sectionId: String?) -> (sectionId: String?, missing: Bool) {
        Screens.landingSection(projectId, sectionId, projectId.flatMap { addSpace(of: .project(id: $0)) })
    }

    /// The projects of `everySpace` a task may land in without picking a section, which Ramble offers, since it picks none.
    public var sectionFreeProjects: [Project] {
        everySpace.projects.filter { !landing(projectId: $0.id, sectionId: nil).missing }
    }

    private var homes: SpaceRouting.Homes { index.homes }

    public func data(in space: SpaceKey) -> StoreData {
        switch space {
        case .own: snapshot.data
        case let .shared(id): spaces[id]?.data ?? StoreData()
        }
    }

    /// Every space's rows that a new task may land on, which quick add parses and suggests from, since its task can
    /// land in any space. A project or label shared to view only is left out, because the server refuses a task there.
    public var everySpace: StoreData {
        let projects = allProjects.filter { canAdd(to: .project(id: $0.id)) }
        // Nil for a project a task may land anywhere in, else the sections it may land in.
        let only = Dictionary(uniqueKeysWithValues: projects.map { ($0.id, Screens.sectionsOnly($0.id, addSpace(of: .project(id: $0.id)))) })
        return StoreData(
            tasks: allTasks,
            projects: projects,
            sections: allSections.filter { section in
                guard let entry = only[section.projectId] else { return false }
                return entry?.contains(section.id) ?? true
            },
            labels: allLabels.filter { canAdd(to: .label(id: $0.id)) }
        )
    }

    /// The space a new task with this project and these labels lands in, as `addTask` routes it.
    public func creationSpace(projectId: String?, labelIds: [String], parentId: String? = nil) -> SpaceKey {
        SpaceRouting.creationHome(homes, projectId: projectId, labelIds: labelIds, parentId: parentId).map { .shared($0) } ?? .own
    }

    /// The projects and labels a task in this space can pick. A task never leaves its space.
    public func projects(in space: SpaceKey) -> [Project] { StoreRules.projectsInOrder(data(in: space).projects) }
    public func labels(in space: SpaceKey) -> [Label] { data(in: space).labels }

    /// The owner of a shared space, or nil for the user's own.
    public func owner(of space: SpaceKey) -> Person? {
        space.query.map { person($0) ?? Person(id: $0, name: "Someone", kind: .human) }
    }

    public func isReadOnly(_ taskID: String) -> Bool { readOnly.contains(taskID) }

    /// Who `id` names when it is someone else, under a placeholder name until they are known. Nil for the user or no one.
    public func otherPerson(_ id: String?) -> Person? {
        guard let id, id != me else { return nil }
        return person(id) ?? Person(id: id, name: "Someone", kind: .human)
    }

    public func person(_ id: String?) -> Person? {
        guard let id else { return nil }
        return people.first { $0.id == id }
    }

    /// Only the people search carries an email, so a person seen without one keeps the email already known.
    public func rememberPeople(_ known: [Person]) {
        var next = people
        for seen in known {
            if let index = next.firstIndex(where: { $0.id == seen.id }) {
                var person = seen
                person.email = seen.email ?? next[index].email
                next[index] = person
            } else {
                next.append(seen)
            }
        }
        if next != people { people = next }
    }

    public func commit(_ next: StoreData) { commit(next, in: .own) }

    /// Commits into the space the command ran on, so its rows keep that space's owner.
    public func commit(_ next: StoreData, in space: SpaceKey, ingestedFeedbackID: String? = nil) {
        let before: Snapshot
        switch space {
        case .own: before = snapshot
        case let .shared(id):
            guard let shared = spaces[id] else { return }
            before = shared
        }
        var after = before
        after.data = next
        after.tasks = StoreRules.sortTasks(next.tasks)
        write(after, over: before, in: space, ingestedFeedbackID: ingestedFeedbackID)
    }

    private func write(_ after: Snapshot, over before: Snapshot, in space: SpaceKey, ingestedFeedbackID: String? = nil) {
        switch space {
        case .own: snapshot = after
        case let .shared(id): spaces[id] = after
        }
        let writes = Rows.rowWrites(before, after)
        guard writer != nil, !writes.isEmpty else { return }
        version += 1
        writer?(RowBatch(version: version, owner: space.query ?? me, writes: writes, ingestedFeedbackID: ingestedFeedbackID))
    }

    /// Deletes every row of the user's own space. Settings stay, since every user has them, and so do the comments and
    /// reactions others wrote: the server refuses their deletion, and its purge removes them once the space is empty.
    public func deleteAll() {
        var empty = StoreData()
        empty.comments = snapshot.data.comments.filter { $0.authorId != nil && $0.authorId != me }
        empty.reactions = snapshot.data.reactions.filter { $0.authorId != me }
        commit(empty)
    }

    /// A change before the settings row arrived shows at once and patches the row once a reload brings it.
    private func setSettings(_ change: (inout API.Settings) -> Void) {
        var after = snapshot
        change(&after.settings)
        guard after != snapshot else { return }
        guard settingsStored else {
            for write in Rows.rowWrites(snapshot, after) { unsavedSettings.merge(write.values ?? [:]) { _, new in new } }
            snapshot = after
            return
        }
        write(after, over: snapshot, in: .own)
    }

    public var dictation: DictationChoice { snapshot.settings.dictation }

    public func setDictation(_ choice: DictationChoice) { setSettings { $0.dictation = choice } }

    public var rambleMode: RambleMode { snapshot.settings.rambleMode }

    public func setRambleMode(_ mode: RambleMode) { setSettings { $0.rambleMode = mode } }

    public var quickAddButtons: [QuickAddButton] { snapshot.settings.quickAddButtons }

    public func setQuickAddButtons(_ buttons: [QuickAddButton]) { setSettings { $0.quickAddButtons = buttons } }

    /// Writes this device's zone into the settings when it differs, so the server plans notifications in it.
    public func noteTimeZone(_ timeZone: String) { setSettings { $0.timeZone = timeZone } }

    private func creation() -> Creation { Creation(id: newId(), now: clock.now.epochMilliseconds) }

    /// Adds the task to its parent's space, else its project's, else the space of a shared label it carries (as from a
    /// shared label's screen), else the user's own. A project or label from another space is dropped from it, and a
    /// read-only parent takes no subtasks.
    @discardableResult
    public func addTask(_ input: NewTask, parentId: String? = nil) -> TaskItem? {
        if let parentId, isReadOnly(parentId) { return nil }
        let space = creationSpace(projectId: input.projectId, labelIds: input.labelIds, parentId: parentId)
        let data = data(in: space)
        var input = input
        // The one section a guest may add to in a project shared by its sections, which the server requires.
        // A task that still needs a section is refused rather than queued, since the server would drop it on sync.
        if parentId == nil, case .shared = space {
            let landing = landing(projectId: input.projectId, sectionId: input.sectionId)
            if landing.missing { return nil }
            input.sectionId = landing.sectionId
        }
        let (next, task) = StoreRules.addTask(data, SpaceRouting.fitToSpace(data, input), parentId: parentId, creation())
        commit(next, in: space)
        return task
    }

    /// Creates a feedback task under a caller-chosen id with literal title mode and all attachments in one atomic write.
    @discardableResult
    public func addFeedbackTask(
        id: String,
        title: String,
        projectId: String?,
        sectionId: String?,
        attachments: [Attachment]
    ) -> TaskItem? {
        let space = creationSpace(projectId: projectId, labelIds: [])
        let base = data(in: space)
        var resolvedSection = sectionId
        if case .shared = space {
            let landing = landing(projectId: projectId, sectionId: sectionId)
            if landing.missing { return nil }
            resolvedSection = landing.sectionId
        }
        let input = NewTask(
            title: title,
            titleMode: .literal,
            projectId: projectId,
            sectionId: resolvedSection,
            labelIds: [],
            due: nil,
            recurrence: nil,
            priority: nil,
            reminders: [],
            location: nil,
            event: nil
        )
        let creation = Creation(id: id, now: clock.now.epochMilliseconds)
        let (added, task) = StoreRules.addTask(base, SpaceRouting.fitToSpace(base, input), parentId: nil, creation)
        let next = attachments.isEmpty ? added : StoreRules.updateTask(added, task.id, TaskPatch(attachments: attachments))
        commit(next, in: space, ingestedFeedbackID: id)
        return next.tasks.first { $0.id == task.id }
    }

    /// Runs a task command on the space that holds the task. A read-only task does not change.
    private func edit(_ taskID: String, _ command: (StoreData) -> StoreData) {
        guard let space = space(ofTask: taskID), !isReadOnly(taskID) else { return }
        commit(command(data(in: space)), in: space)
    }

    public var timeZone: TimeZone { clock.timeZone }

    public var today: DateKey { clock.today }

    public func updateTask(_ id: String, _ patch: TaskPatch) {
        guard let space = space(ofTask: id) else { return }
        let patch = SpaceRouting.fitPatch(data(in: space), patch)
        edit(id) { StoreRules.updateTask($0, id, patch) }
    }

    public func completeTask(_ id: String) -> Completion? {
        guard let space = space(ofTask: id), !isReadOnly(id), let result = StoreRules.completeTask(
            data(in: space), id, today: clock.today, now: clock.now.epochMilliseconds, in: clock.timeZone
        ) else { return nil }
        commit(result.data, in: space)
        return result.completion
    }

    @discardableResult
    public func reopenTask(_ id: String) -> [ReopenedTask] {
        var reopened: [ReopenedTask] = []
        edit(id) { data in
            let result = StoreRules.reopenTask(data, id)
            reopened = result.reopened
            return result.data
        }
        return reopened
    }

    public func moveSubtask(_ id: String, to index: Int) {
        edit(id) { StoreRules.moveSubtask($0, id, index) }
    }

    /// Turns the task's subtasks into tasks of their own, and returns them as they were for undo. Only in the user's own
    /// space: moving a subtask up can carry it out of what a share grants, and the server would refuse the edit.
    @discardableResult
    public func explodeSubtasks(_ id: String, _ method: ExplodeMethod) -> [ExplodedState] {
        var previous: [ExplodedState] = []
        guard space(ofTask: id) == .own else { return previous }
        edit(id) { data in
            let result = StoreRules.explodeSubtasks(data, id, method)
            previous = result.previous
            return result.data
        }
        return previous
    }

    /// Deletes the task with every subtask under it, and returns them for undo.
    public func deleteTask(_ id: String) -> [TaskItem] {
        guard let space = space(ofTask: id), !isReadOnly(id) else { return [] }
        let (data, removed) = StoreRules.deleteTask(data(in: space), id)
        commit(data, in: space)
        for task in removed { deletedFrom[task.id] = space }
        return removed
    }

    @discardableResult
    public func addProject(_ name: String) -> Project {
        let (data, project) = StoreRules.addProject(snapshot.data, name, creation())
        commit(data)
        return project
    }

    /// Guests never write another space's projects or labels, so these change only the user's own.
    public func renameProject(_ id: String, _ name: String) {
        guard space(ofProject: id) == .own else { return }
        commit(StoreRules.renameProject(snapshot.data, id, name))
    }

    public func setProjectIcon(_ id: String, _ icon: ProjectIcon?) {
        guard space(ofProject: id) == .own else { return }
        commit(StoreRules.setProjectIcon(snapshot.data, id, icon))
    }

    /// Returns what the delete removed, for `undelete`.
    @discardableResult
    public func deleteProject(_ id: String) -> Deleted? {
        guard space(ofProject: id) == .own else { return nil }
        return delete(StoreRules.deleteProject(snapshot.data, id))
    }

    public func moveProject(_ id: String, to index: Int) {
        guard space(ofProject: id) == .own else { return }
        commit(StoreRules.moveProject(snapshot.data, id, index))
    }

    /// Sections, like projects, are only ever written in the user's own space.
    @discardableResult
    public func addSection(_ projectId: String, _ name: String) -> ProjectSection? {
        guard space(ofProject: projectId) == .own else { return nil }
        let (data, section) = StoreRules.addSection(snapshot.data, projectId, name, creation())
        commit(data)
        return section
    }

    public func renameSection(_ id: String, _ name: String) {
        guard snapshot.sections.contains(where: { $0.id == id }) else { return }
        commit(StoreRules.renameSection(snapshot.data, id, name))
    }

    public func setSectionCounter(_ id: String, _ counter: SectionCounter) {
        guard snapshot.sections.contains(where: { $0.id == id }) else { return }
        commit(StoreRules.setSectionCounter(snapshot.data, id, counter))
    }

    public func moveSection(_ id: String, to index: Int) {
        guard snapshot.sections.contains(where: { $0.id == id }) else { return }
        commit(StoreRules.moveSection(snapshot.data, id, index))
    }

    @discardableResult
    public func deleteSection(_ id: String) -> Deleted? {
        guard snapshot.sections.contains(where: { $0.id == id }) else { return nil }
        return delete(StoreRules.deleteSection(snapshot.data, id))
    }

    @discardableResult
    public func addLabel(_ name: String) -> Label {
        let (data, label) = StoreRules.addLabel(snapshot.data, name, creation())
        commit(data)
        untouchedLabels.insert(label.id)
        if labelColorSuggester != nil { Task { await suggestColor(for: label) } }
        return label
    }

    /// Applies `labelColorSuggester`'s color to a label created as `label`, per `StoreRules.suggestLabelColor`.
    public func suggestColor(for label: Label) async {
        guard let suggester = labelColorSuggester, let color = await suggester(label.name),
              untouchedLabels.remove(label.id) != nil,
              let next = StoreRules.suggestLabelColor(snapshot.data, label, color)
        else { return }
        commit(next)
    }

    public func renameLabel(_ id: String, _ name: String) {
        guard space(ofLabel: id) == .own else { return }
        untouchedLabels.remove(id)
        commit(StoreRules.renameLabel(snapshot.data, id, name))
    }

    /// Nil when a label already has the name.
    @discardableResult
    public func savePlace(_ name: String, _ place: SavedPlace) -> Label? {
        let (data, label) = StoreRules.savePlace(snapshot.data, name, place, creation())
        if label != nil { commit(data) }
        return label
    }

    public func setPlaceRadius(_ id: String, _ radius: Double) {
        guard space(ofLabel: id) == .own else { return }
        commit(StoreRules.setPlaceRadius(snapshot.data, id, radius))
    }

    @discardableResult
    public func setCurrentPriority(_ name: String, days: Int, today: DateKey? = nil) -> (label: Label?, error: PriorityError?) {
        let day = today ?? clock.today
        let existed = snapshot.labels.contains { $0.name.lowercased() == CurrentPriorities.normalizeName(name).lowercased() }
        let result = StoreRules.setCurrentPriority(snapshot.data, name, days: days, today: day, creation())
        if let label = result.label, result.error == nil {
            commit(result.data)
            if !existed {
                untouchedLabels.insert(label.id)
                if labelColorSuggester != nil { Task { await suggestColor(for: label) } }
            }
        }
        return (result.label, result.error)
    }

    @discardableResult
    public func updateCurrentPriority(
        _ id: String,
        name: String? = nil,
        priority: CurrentPriority? = nil,
        today: DateKey? = nil
    ) -> PriorityError? {
        guard space(ofLabel: id) == .own else { return nil }
        let result = StoreRules.updateCurrentPriority(snapshot.data, id, name: name, priority: priority, today: today ?? clock.today)
        if result.error == nil {
            if name != nil { untouchedLabels.remove(id) }
            commit(result.data)
        }
        return result.error
    }

    public func removeCurrentPriority(_ id: String) {
        guard space(ofLabel: id) == .own else { return }
        untouchedLabels.remove(id)
        commit(StoreRules.removeCurrentPriority(snapshot.data, id))
    }

    public func setLabelColor(_ id: String, _ color: LabelColor) {
        guard space(ofLabel: id) == .own else { return }
        untouchedLabels.remove(id)
        commit(StoreRules.setLabelColor(snapshot.data, id, color))
    }

    @discardableResult
    public func deleteLabel(_ id: String) -> Deleted? {
        guard space(ofLabel: id) == .own else { return nil }
        return delete(StoreRules.deleteLabel(snapshot.data, id))
    }

    private func delete(_ after: StoreData) -> Deleted {
        let deleted = StoreRules.deletedBetween(snapshot.data, after)
        commit(after)
        return deleted
    }

    /// Holds an undo until `dropUndo`, so that `undo` applies it, and every other one held, in any order.
    public func offerUndo(_ undo: Undo) -> Int {
        let target = StoreRules.undoTargets(undo).first ?? ""
        let space: SpaceKey = if case .delete = undo { deletedFrom[target] ?? .own } else { space(ofTask: target) ?? .own }
        lastUndo += 1
        undos.append((lastUndo, space, undo))
        return lastUndo
    }

    public func undo(_ id: Int) {
        guard let taken = undos.first(where: { $0.id == id }) else { return }
        let held = undos.filter { $0.space == taken.space }
        let result = StoreRules.undo(
            data(in: taken.space), held.map(\.undo), held.firstIndex { $0.id == id }!
        )
        var left = result.pending.makeIterator()
        undos = undos.compactMap { entry in
            if entry.id == id { return nil }
            return entry.space == taken.space ? (entry.id, entry.space, left.next()!) : entry
        }
        commit(result.data, in: taken.space)
    }

    public func dropUndo(_ id: Int) {
        undos.removeAll { $0.id == id }
    }

    /// Adds a Todoist backup in one command and one write, skipping tasks an earlier import already added.
    public func importTodoist(_ backup: Todoist.Backup) -> Todoist.Summary {
        let (data, summary) = Todoist.mergeBackup(snapshot.data, backup, newId: newId, now: clock.now.epochMilliseconds)
        commit(data)
        return summary
    }

    public var allComments: [Comment] { index.allComments }

    public var allReactions: [Reaction] { index.allReactions }

    /// One task's comments, newest first.
    public func comments(on taskID: String) -> [Comment] { index.comments[taskID] ?? [] }

    /// A task's comment count and how many of them someone else wrote since `me` last read it, or nil without any.
    public func commentBadge(_ taskID: String, me: String?) -> CommentBadge? {
        guard let comments = index.comments[taskID] else { return nil }
        return Comments.commentBadges(comments, snapshot.reads, me)[taskID]
    }

    /// Comments are written in the task's space, so only someone who may edit the task can comment on it.
    @discardableResult
    public func addComment(_ taskID: String, _ body: String, by me: String) -> Comment? {
        guard let space = space(ofTask: taskID), !isReadOnly(taskID) else { return nil }
        let (next, comment) = Comments.addComment(data(in: space), taskID, body, me, creation())
        guard comment != nil else { return nil }
        commit(next, in: space)
        return comment
    }

    public func editComment(_ id: String, _ body: String, by me: String) {
        guard let comment = allComments.first(where: { $0.id == id }) else { return }
        let now = clock.now.epochMilliseconds
        edit(comment.taskId) { Comments.editComment($0, id, body, me, now) }
    }

    /// Deletes `me`'s own comment and returns it for undo.
    @discardableResult
    public func deleteComment(_ id: String, by me: String) -> Comment? {
        guard let comment = allComments.first(where: { $0.id == id && $0.authorId == me }) else { return nil }
        edit(comment.taskId) { Comments.deleteComment($0, id, me) }
        return comment
    }

    public func undeleteComment(_ comment: Comment) {
        edit(comment.taskId) { data in
            guard !data.comments.contains(where: { $0.id == comment.id }) else { return data }
            var next = data
            next.comments.append(comment)
            return next
        }
    }

    /// A task's reactions in the picker's order, or nil without any.
    public func reactions(on taskID: String) -> [ReactionGroup]? { index.reactions[taskID] }

    /// A reaction is written in the task's space, so only someone who may edit the task can react to it.
    public func react(_ taskID: String, _ emoji: ReactionEmoji, by me: String) {
        let now = clock.now.epochMilliseconds
        edit(taskID) { Reactions.react($0, taskID, emoji, me, now) }
    }

    /// The marker goes into the user's own space, whichever space holds the task.
    public func markCommentsRead(_ taskID: String, by me: String) {
        let next = Comments.markRead(snapshot.data, taskID, allComments, me, clock.now.epochMilliseconds)
        guard next != snapshot.data else { return }
        commit(next)
    }
}
