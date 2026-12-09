import Core
import Foundation
import Testing

@MainActor @Suite struct FeedbackBridgeTests {
    private static func access(_ owner: String, _ kind: API.AccessKind, _ id: String, _ role: API.Role) -> Access {
        Access(id: "me:\(kind.rawValue):\(id)", grantee: "me", owner: owner, kind: kind, entityId: id, role: role)
    }

    private static func makePost(
        id: String = "11111111-1111-4111-8111-111111111111",
        projectId: String,
        sectionId: String? = nil,
        sectionName: String? = nil,
        space: String? = nil
    ) -> FeedbackInboxPost {
        FeedbackInboxPost(
            id: id,
            accountId: "me",
            title: "Lists Feedback: 1 change tomorrow",
            naming: nil,
            place: .init(projectId: projectId, sectionId: sectionId, sectionName: sectionName, space: space),
            image: .init(id: "22222222-2222-4222-8222-222222222222", width: 800, height: 1200),
            report: .init(id: "33333333-3333-4333-8333-333333333333", name: "feedback.json", type: "application/json", bytes: 42),
            files: [],
            createdAt: 1_700_000_000_000
        )
    }

    @Test func catalogIncludesOwnEditSharedAndEditableSectionSharedProjectsNeverViewOnly() {
        var rows = StoredRows()
        rows.projects = [
            Owned(owner: "me", value: Project(id: "p-own", name: "Feedback", order: 1, icon: .code, createdAt: 1)),
            Owned(owner: "ann", value: Project(id: "p-edit", name: "Shared Edit", order: 1, createdAt: 1)),
            Owned(owner: "ann", value: Project(id: "p-sec", name: "Shared Sections", order: 2, createdAt: 2)),
            Owned(owner: "ann", value: Project(id: "p-view", name: "View Only", order: 3, createdAt: 3)),
        ]
        rows.sections = [
            Owned(owner: "me", value: ProjectSection(id: "s-vp", projectId: "p-own", name: "VelociPod", order: 1, createdAt: 1)),
            Owned(owner: "ann", value: ProjectSection(id: "s-e1", projectId: "p-edit", name: "Bugs", order: 1, createdAt: 1)),
            Owned(owner: "ann", value: ProjectSection(id: "s-ok", projectId: "p-sec", name: "Editable", order: 1, createdAt: 1)),
            Owned(owner: "ann", value: ProjectSection(id: "s-ro", projectId: "p-sec", name: "ReadOnly", order: 2, createdAt: 2)),
        ]
        rows.access = [
            Self.access("ann", .project, "p-edit", .edit),
            Self.access("ann", .project, "p-sec", .view),
            Self.access("ann", .section, "s-ok", .edit),
            Self.access("ann", .section, "s-ro", .view),
            Self.access("ann", .project, "p-view", .view),
        ]
        let (store, _) = recordingStore(me: "me", rows: rows)
        store.rememberPeople([Person(id: "ann", name: "Ann", kind: .human)])

        let catalog = FeedbackBridgeCore.buildCatalog(from: store)
        #expect(catalog.accountId == "me")
        #expect(catalog.projects == [
            .init(id: "p-own", name: "Feedback", icon: "code", owner: nil, top: true, sections: [.init(id: "s-vp", name: "VelociPod")]),
            .init(id: "p-edit", name: "Shared Edit", icon: nil, owner: .init(id: "ann", name: "Ann"), top: true, sections: [.init(id: "s-e1", name: "Bugs")]),
            .init(id: "p-sec", name: "Shared Sections", icon: nil, owner: .init(id: "ann", name: "Ann"), top: false, sections: [.init(id: "s-ok", name: "Editable")]),
        ])
    }

    @Test func ingestDefersMissingProjectsBeforeQuiescenceAndFallsBackToInboxOnlyOnceQuiescent() {
        var rows = StoredRows()
        rows.projects = [
            Owned(owner: "me", value: Project(id: "p-own", name: "Feedback", order: 1, createdAt: 1)),
            Owned(owner: "ann", value: Project(id: "p-sec", name: "Shared", order: 1, createdAt: 1)),
        ]
        rows.sections = [
            Owned(owner: "me", value: ProjectSection(id: "s-vp", projectId: "p-own", name: "VelociPod", order: 1, createdAt: 1)),
            Owned(owner: "ann", value: ProjectSection(id: "s-only", projectId: "p-sec", name: "Only", order: 1, createdAt: 1)),
        ]
        // Simulate mid-snapshot: shared project row arrived, its `access` rows have not yet.
        let (midSnapshot, _) = recordingStore(me: "me", rows: rows)
        let sharedPost = Self.makePost(projectId: "p-sec", sectionId: "s-only", space: "ann")
        #expect(FeedbackBridgeCore.resolveDestination(for: sharedPost, in: midSnapshot, quiescent: false) == .deferWait)
        #expect(FeedbackBridgeCore.resolveDestination(for: sharedPost, in: midSnapshot, quiescent: true) ==
            .file(space: .own, projectId: nil, sectionId: nil, createSectionName: nil, fallbackToInbox: true))

        // Own project missing a section requests creating it only in own space, and reuses existing match ignoring case.
        let existingCasePost = Self.makePost(projectId: "p-own", sectionName: "velocipod")
        #expect(FeedbackBridgeCore.resolveDestination(for: existingCasePost, in: midSnapshot, quiescent: true) ==
            .file(space: .own, projectId: "p-own", sectionId: "s-vp", createSectionName: nil, fallbackToInbox: false))

        let newSectionPost = Self.makePost(projectId: "p-own", sectionName: "ShopALotl")
        #expect(FeedbackBridgeCore.resolveDestination(for: newSectionPost, in: midSnapshot, quiescent: true) ==
            .file(space: .own, projectId: "p-own", sectionId: nil, createSectionName: "ShopALotl", fallbackToInbox: false))

        // Missing project defers before quiescence, falls back to own Inbox once quiescent.
        let missingProject = Self.makePost(projectId: "deleted-project")
        #expect(FeedbackBridgeCore.resolveDestination(for: missingProject, in: midSnapshot, quiescent: false) == .deferWait)
        #expect(FeedbackBridgeCore.resolveDestination(for: missingProject, in: midSnapshot, quiescent: true) ==
            .file(space: .own, projectId: nil, sectionId: nil, createSectionName: nil, fallbackToInbox: true))
    }

    @Test func addFeedbackTaskWritesCallerIdLiteralTitleAndAttachmentsInOneAtomicCommit() throws {
        var rows = StoredRows()
        rows.projects = [Owned(owner: "me", value: Project(id: "p-own", name: "Feedback", order: 1, createdAt: 1))]
        let (store, written) = recordingStore(me: "me", rows: rows)
        let post = Self.makePost(projectId: "p-own")
        let attachments = FeedbackBridgeCore.coreAttachments(for: post)

        let task = try #require(store.addFeedbackTask(
            id: post.id,
            title: post.title,
            projectId: "p-own",
            sectionId: nil,
            attachments: attachments
        ))

        #expect(task.id == post.id)
        #expect(task.titleMode == .literal)
        #expect(task.due == nil)
        #expect(task.attachments == attachments)
        #expect(written.batches.count == 1)
        #expect(written.batches[0].ingestedFeedbackID == post.id)
        #expect(written.writes.count == 1)
        #expect(written.writes[0].op == .put)
        #expect(written.writes[0].id == post.id)
    }

    @Test func virginRenameActionDropsWhenEditedDeletedExpiredOrCappedAndThrottlesWithinCooldown() {
        let entry = FeedbackPendingName(
            taskId: "t1",
            space: nil,
            placeholder: "Lists Feedback: 1 change",
            suggestion: API.TitleSuggestion(subject: "Lists Feedback", count: 1, prompt: "- fix"),
            queuedAt: 1_000_000
        )

        #expect(FeedbackBridgeCore.nextRenameAction(for: entry, currentTitle: entry.placeholder, nowMs: 1_000_500) == .send)
        #expect(FeedbackBridgeCore.nextRenameAction(for: entry, currentTitle: "Edited by user", nowMs: 1_000_500) == .drop)
        #expect(FeedbackBridgeCore.nextRenameAction(for: entry, currentTitle: nil, nowMs: 1_000_500) == .drop)
        #expect(FeedbackBridgeCore.nextRenameAction(for: entry, currentTitle: entry.placeholder, nowMs: 1_000_000 + FeedbackBridgeCore.renameMaxAgeMs + 1) == .drop)

        var tried = entry
        tried.attempts = 1
        tried.lastAttemptAt = 1_010_000
        #expect(FeedbackBridgeCore.nextRenameAction(for: tried, currentTitle: entry.placeholder, nowMs: 1_020_000) == .wait)
        #expect(FeedbackBridgeCore.nextRenameAction(for: tried, currentTitle: entry.placeholder, nowMs: 1_070_000) == .send)

        tried.attempts = FeedbackBridgeCore.maxRenameAttempts
        #expect(FeedbackBridgeCore.nextRenameAction(for: tried, currentTitle: entry.placeholder, nowMs: 2_000_000) == .drop)
    }
}
