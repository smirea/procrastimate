import Core
import Foundation
import Testing

@MainActor @Suite struct SpaceTests {
    let ann = Person(id: "ann", name: "Ann", kind: .human)

    static func annRows() -> StoredRows {
        var rows = StoredRows()
        rows.tasks = [
            Owned(owner: "ann", value: TaskItem(id: "paint", title: "Paint", projectId: "house", createdAt: 1)),
            Owned(owner: "ann", value: TaskItem(id: "roof", title: "Fix roof", projectId: "house", createdAt: 2)),
        ]
        rows.projects = [Owned(owner: "ann", value: Project(id: "house", name: "House", createdAt: 1))]
        rows.labels = [Owned(owner: "ann", value: Label(id: "urgent", name: "urgent", createdAt: 1))]
        rows.access = [
            access("task", "paint", .edit), access("task", "roof", .view),
            access("project", "house", .view), access("label", "urgent", .view),
        ]
        return rows
    }

    static func access(_ kind: API.AccessKind.RawValue, _ id: String, _ role: API.Role) -> Access {
        Access(id: "me:\(kind):\(id)", grantee: "me", owner: "ann", kind: API.AccessKind(rawValue: kind)!, entityId: id, role: role)
    }

    func store(_ rows: StoredRows = annRows()) -> (Store, WrittenRows) {
        let (store, written) = recordingStore(rows: rows)
        store.rememberPeople([ann])
        store.addProject("Errands")
        store.addLabel("home")
        written.batches = []
        return (store, written)
    }

    @Test func aSharedTaskChangesInItsSpaceAndWritesWithItsOwner() {
        let (store, written) = store()
        _ = store.completeTask("paint")

        #expect(store.task("paint")?.completedAt == pinned.epochMilliseconds)
        #expect(store.tasks.isEmpty)
        #expect(written.batches.map(\.owner) == ["ann"])
        #expect(written.writes == [patch(.task, "paint", ["completedAt": pinnedMs, "lastCompletedAt": pinnedMs])])
    }

    @Test func aCommentOnASharedTaskGoesToItsSpaceAndReadingItStaysAtHome() throws {
        let (store, written) = store()
        let mine = try #require(store.addComment("paint", "  Two coats ", by: "me"))
        #expect(store.addComment("roof", "Read only", by: "me") == nil)
        #expect(written.batches.map(\.owner) == ["ann"])
        #expect(written.writes == [put(.comment, mine.id, [
            "taskId": .string("paint"), "body": .string("Two coats"), "authorId": .string("me"), "createdAt": pinnedMs,
            "editedAt": .null,
        ])])

        let at = pinned.epochMilliseconds + 5
        var rows = Self.annRows()
        rows.projects += store.snapshot.projects.map { Owned(owner: "me", value: $0) }
        rows.labels += store.snapshot.labels.map { Owned(owner: "me", value: $0) }
        rows.comments = [
            Owned(owner: "ann", value: mine),
            Owned(owner: "ann", value: Comment(id: "c-ann", taskId: "paint", body: "Thanks", authorId: "ann", createdAt: at)),
        ]
        store.reload(Spaces(rows, me: "me"))
        #expect(store.comments(on: "paint").map(\.id) == [mine.id, "c-ann"])
        #expect(store.commentBadge("paint", me: "me") == CommentBadge(count: 2, unread: 1))

        store.markCommentsRead("paint", by: "me")
        #expect(store.commentBadge("paint", me: "me") == CommentBadge(count: 2, unread: 0))
        #expect(written.batches.last?.owner == "me")
        #expect(written.batches.last?.writes == [put(.read, "paint", ["readAt": .number(Double(at))])])
    }

    @Test func aReadOnlyTaskDoesNotChange() {
        let (store, written) = store()
        #expect(store.completeTask("roof") == nil)
        store.updateTask("roof", TaskPatch(title: "Ignore roof"))
        #expect(store.deleteTask("roof") == [])
        #expect(store.addTask(NewTask(title: "Ladder"), parentId: "roof") == nil)

        #expect(store.task("roof")?.title == "Fix roof")
        #expect(store.task("roof")?.completedAt == nil)
        #expect(written.batches == [])
    }

    @Test func aProjectSharedBySeveralSectionsTakesATaskOnlyInOneAndBySingleSectionWithoutAPick() throws {
        var rows = Self.annRows()
        rows.sections = ["kitchen", "attic"].map {
            Owned(owner: "ann", value: ProjectSection(id: $0, projectId: "house", name: $0, createdAt: 1))
        }
        rows.access += [Self.access("section", "kitchen", .edit), Self.access("section", "attic", .edit)]
        let (store, written) = store(rows)

        #expect(store.addTask(NewTask(title: "Lamp", projectId: "house")) == nil)
        #expect(written.batches == [])
        #expect(!store.sectionFreeProjects.map(\.id).contains("house"))
        #expect(store.addTask(NewTask(title: "Lamp", projectId: "house", sectionId: "attic"))?.sectionId == "attic")

        rows.access.removeAll { $0.entityId == "attic" }
        let (single, _) = self.store(rows)
        #expect(single.sectionFreeProjects.map(\.id).contains("house"))
        #expect(single.addTask(NewTask(title: "Lamp", projectId: "house"))?.sectionId == "kitchen")
    }

    @Test func aGuestDoesNotRenameOrDeleteSharedProjectsAndLabels() {
        let (store, written) = store()
        store.renameProject("house", "Cabin")
        store.deleteProject("house")
        store.renameLabel("urgent", "later")
        store.deleteLabel("urgent")

        #expect(store.project("house")?.name == "House")
        #expect(store.label("urgent")?.name == "urgent")
        #expect(written.batches == [])
    }

    @Test func undoingADeletePutsTheTaskBackInItsSpace() {
        let (store, written) = store()
        let removed = store.deleteTask("paint")
        #expect(store.task("paint") == nil)
        store.undo(store.offerUndo(.delete(.init(deleted: Deleted(tasks: removed)))))

        #expect(store.space(ofTask: "paint") == .shared("ann"))
        #expect(store.tasks.isEmpty)
        #expect(written.batches.map(\.owner) == ["ann", "ann"])
        #expect(written.writes.map(\.op) == [.delete, .put])
    }

    @Test func onlyAShareLinkOnTheAppsDomainNamesAToken() {
        func token(_ link: String) -> String? { SharedLinks.token(in: URL(string: link)!) }
        #expect(token("https://procrastimate.stf.lol/s/u1.abc") == "u1.abc")
        #expect(token("https://procrastimate.stf.lol/s/") == nil)
        #expect(token("https://procrastimate.stf.lol/s/u1.abc/more") == nil)
        #expect(token("https://example.com/s/u1.abc") == nil)
        #expect(token("procrastimate://task/abc") == nil)
    }

    @Test func aSpaceNoLongerSharedLeavesWithItsRows() {
        let (store, _) = store()
        var rows = StoredRows()
        rows.tasks = [Owned(owner: "bo", value: TaskItem(id: "bo-task", title: "Bo's", createdAt: 1))]
        store.rememberPeople([Person(id: "bo", name: "Bo", kind: .ai, ownerId: "me")])
        store.reload(Spaces(rows, me: "me"))

        #expect(store.task("paint") == nil)
        #expect(store.sharedSpaces.map(\.id) == ["bo"])
        #expect(store.owner(of: .shared("bo"))?.kind == .ai)
        #expect(store.owner(of: .shared("cy"))?.name == "Someone")
    }
}
