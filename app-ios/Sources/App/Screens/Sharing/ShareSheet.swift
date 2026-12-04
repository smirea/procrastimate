import Core
import Feedback
import SwiftUI
import UIKit

/// The toolbar's share button for something in the user's own space. Another space's owner decides who sees it, so
/// shared things show no button.
struct ShareButton: View {
    let target: API.ShareTarget
    let name: String

    @State private var presented = false

    var body: some View {
        Button("Share", systemImage: "person.crop.circle.badge.plus") { presented = true }
            .sheet(isPresented: $presented) {
                ShareSheet(target: target, name: name)
            }
    }
}

/// A person's name over their email, where the search gave one.
private struct PersonLine: View {
    let person: Person
    let email: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            PersonName(person: person)
            if let email {
                Text(email)
                    .font(.caption)
                    .foregroundStyle(.muted)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct ShareSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(Store.self) private var store
    @Environment(SyncClient.self) private var sync
    @Environment(Toasts.self) private var toasts
    let target: API.ShareTarget
    let name: String

    private typealias LinkRow = OptimisticList<API.ShareView>.Row
    private typealias PersonRow = OptimisticList<API.PersonAccess>.Row

    @State private var links = OptimisticList<API.ShareView>(key: \.id)
    @State private var granted = OptimisticList<API.PersonAccess>(key: \.grantee.id)
    @State private var persisted: Set<String> = []
    @State private var loaded = false
    @State private var query = ""
    @State private var found: [Person] = []
    @State private var searched = ""
    @State private var role = API.Role.edit
    @State private var copied = false
    @State private var error: ErrorReport?

    private var link: LinkRow? { links.rows.first }
    private var people: [PersonRow] { granted.rows }
    private var sections: [ProjectSection] { target.kind == .project ? store.sections(of: target.id) : [] }
    private var hasSections: Bool { !sections.isEmpty }

    /// Everyone, before anything is typed; the people this space has met match at once and the server's answer joins them.
    private var suggestions: [Person] {
        Sharing.suggestions(
            q: trimmedQuery,
            me: store.me,
            known: store.people,
            found: (searched, found),
            granted: people.map(\.value.grantee.id)
        )
    }

    var body: some View {
        NavigationStack {
            Form {
                linkSection
                addSection
                peopleSection
                if let error {
                    Section { ErrorText(report: error) }
                }
            }
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.immediately)
            .background(.canvas)
            .navigationTitle("Share “\(name)”")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", role: .confirm) { dismiss() }
                }
            }
            .animation(.snappy, value: links.rows)
            .animation(.snappy, value: granted.rows)
            .animation(.snappy, value: suggestions)
            .sensoryFeedback(.success, trigger: copied) { _, new in new }
            .task { await load() }
            .task(id: query) { await search() }
        }
        .overlay(alignment: .bottom) { ToastStack() }
        .presentationDetents(hasSections ? [.large] : [.medium, .large])
        .feedback(self)
    }

    private var linkSection: some View {
        Section {
            Button {
                Task { await copyLink() }
            } label: {
                SwiftUI.Label(copied ? "Copied" : "Copy link", systemImage: copied ? "checkmark" : "link")
                    .contentTransition(.symbolEffect(.replace))
            }
            .disabled(!loaded)
            if let link, link.value.url == nil {
                PendingValue(label: "Making the link")
                Button("Stop sharing the link", role: .destructive) { Task { await stopLink(link) } }
            }
            if let url = link?.value.url.flatMap(URL.init(string:)) {
                ShareLink(item: url) {
                    SwiftUI.Label("Send link…", systemImage: "square.and.arrow.up")
                }
                Text(url.absoluteString)
                    .font(.footnote)
                    .foregroundStyle(.muted)
                    .textSelection(.enabled)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Button("Stop sharing the link", role: .destructive) {
                    if let link { Task { await stopLink(link) } }
                }
            }
        } header: {
            Text("Link")
        } footer: {
            Text("Anyone with the link can view, without signing in.")
        }
    }

    private var addSection: some View {
        Section("Add people") {
            if !hasSections {
                Picker("Access", selection: $role) {
                    Text("Can edit").tag(API.Role.edit)
                    Text("Can view").tag(API.Role.view)
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }
            TextField("Email or name", text: $query)
                .keyboardType(.emailAddress)
                .textContentType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .accessibilityLabel("Email or name")
            ForEach(suggestions) { person in
                Button {
                    add(person)
                } label: {
                    HStack {
                        PersonLine(person: person, email: email(of: person)).foregroundStyle(.ink)
                        Spacer()
                        Image(systemName: "plus.circle.fill").foregroundStyle(.accent)
                    }
                    .frame(minHeight: 44)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Add \(person.name)")
            }
            if suggestions.isEmpty, !trimmedQuery.isEmpty, searched == trimmedQuery {
                Text("No one by that name or email uses ProcrastiMate yet.")
                    .font(.footnote)
                    .foregroundStyle(.muted)
            }
        }
    }

    private var peopleSection: some View {
        Section {
            if people.isEmpty {
                Text(loaded ? "Only you" : "Loading…").foregroundStyle(.muted)
            } else if hasSections {
                AccessMatrix(
                    sections: sections,
                    rows: people,
                    emailOf: email(of:),
                    onCycle: cycle,
                    onRemove: { row in Task { await remove(row) } }
                )
                .listRowInsets(EdgeInsets())
            } else {
                ForEach(people) { row in
                    let access = row.value
                    HStack {
                        PersonLine(person: access.grantee, email: email(of: access.grantee))
                        Spacer(minLength: 8)
                        roleMenu(row)
                        Button {
                            Task { await remove(row) }
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .foregroundStyle(.faint)
                                .frame(width: 44, height: 44)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Remove \(access.grantee.name)")
                    }
                }
            }
        } header: {
            HStack {
                Text("Who has access")
                Spacer()
                if hasSections, !people.isEmpty {
                    HStack(spacing: 4) {
                        Text("Edit").foregroundStyle(.labelGreen).fontWeight(.medium)
                        Text("·").foregroundStyle(.faint)
                        Text("View").foregroundStyle(.labelAmber).fontWeight(.medium)
                        Text("·").foregroundStyle(.faint)
                        Text("None").foregroundStyle(.faint)
                    }
                    .font(.caption2)
                    .textCase(nil)
                    .accessibilityHidden(true)
                }
            }
        }
    }

    /// A person's role on a non-section target (project without sections, label, or task).
    private func roleMenu(_ row: PersonRow) -> some View {
        let access = row.value
        let current = access.role ?? .view
        let label = current == .edit ? "Can edit" : "Can view"
        return Menu {
            Picker("Access", selection: Binding(get: { current }, set: { changeRole(row, to: $0) })) {
                Text("Can edit").tag(API.Role.edit)
                Text("Can view").tag(API.Role.view)
            }
        } label: {
            HStack(spacing: 4) {
                Text(label).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").imageScale(.small)
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(current == .edit ? .labelGreen : .labelAmber)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(current == .edit ? .labelGreenFill : .labelAmberFill, in: Capsule())
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .accessibilityLabel("\(access.grantee.name): \(label)")
    }

    /// A grantee comes without an email; the people the search returned carry theirs.
    private func email(of person: Person) -> String? {
        person.email ?? store.person(person.id)?.email
    }

    private var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func load() async {
        do {
            let shared = try await APIClient.send(
                API.Endpoints.SharesTarget.self, NoInput(), query: ["kind": target.kind.rawValue, "id": target.id]
            )
            links.load(shared.link.map { [$0] } ?? [])
            granted.load(shared.people)
            let loadedIds = Set(shared.people.map(\.grantee.id))
            for row in granted.rows where loadedIds.contains(row.value.grantee.id) {
                persisted.insert(row.id)
            }
            store.rememberPeople(shared.people.map(\.grantee))
            error = nil
        } catch {
            self.error = ErrorReport("Could not load who has access", error: error)
        }
        loaded = true
    }

    private func search() async {
        let q = trimmedQuery
        // An empty query lists everyone, asked at once so the sheet opens with them.
        if !q.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
        guard !Task.isCancelled,
              let people = try? await APIClient.send(API.Endpoints.PeopleSearch.self, NoInput(), query: ["q": q]),
              !Task.isCancelled else { return }
        store.rememberPeople(people.people)
        found = people.people
        searched = q
    }

    /// The server shares only a target it holds, so one made a moment ago uploads first.
    private func createLink() async throws -> API.ShareView {
        await sync.flush()
        return try await APIClient.send(API.Endpoints.SharesCreate.self, API.NewShare(target: target, audience: .link))
    }

    private func grant(_ access: API.PersonAccess) async throws -> API.PersonAccess {
        await sync.flush()
        return try await APIClient.send(
            API.Endpoints.SharesGrant.self,
            API.Grant(role: access.role, sections: access.sections, target: target, userId: access.grantee.id)
        )
    }

    private func copyLink() async {
        let placeholder = API.ShareView(id: "", target: target, grantee: nil, role: .view, createdAt: 0, url: nil)
        let row = link ?? links.add(placeholder, failure: "Could not make a link", toasts: toasts) {
            try await createLink()
        }
        // Stopping the link while it was made leaves nothing worth copying.
        guard let url = await links.saved(row)?.url, link?.id == row.id else { return }
        UIPasteboard.general.string = url
        copied = true
        try? await Task.sleep(for: .seconds(1.5))
        copied = false
    }

    private func add(_ person: Person) {
        query = ""
        store.rememberPeople([person])
        if hasSections {
            granted.insert(API.PersonAccess(role: nil, sections: [:], grantee: person))
            return
        }
        let access = API.PersonAccess(role: role, sections: [:], grantee: person)
        let row = granted.add(access, failure: "Could not share with \(person.name)", toasts: toasts) {
            try await grant(access)
        }
        persisted.insert(row.id)
    }

    private func cycle(_ row: PersonRow, sectionId: String?) {
        let stepped = Sharing.cycleAccess(row.value.grant, sectionId: sectionId, sectionIds: sections.map(\.id))
        let next = API.PersonAccess(role: stepped.role, sections: stepped.sections, grantee: row.value.grantee)
        persisted.insert(row.id)
        Task {
            await granted.update(row, to: next, failure: "Could not change \(next.grantee.name)’s access", toasts: toasts) {
                try await grant($0)
            }
        }
    }

    private func changeRole(_ row: PersonRow, to nextRole: API.Role) {
        let next = API.PersonAccess(role: nextRole, sections: [:], grantee: row.value.grantee)
        persisted.insert(row.id)
        Task {
            await granted.update(row, to: next, failure: "Could not change \(next.grantee.name)’s access", toasts: toasts) {
                try await grant($0)
            }
        }
    }

    private func remove(_ row: PersonRow) async {
        if !persisted.contains(row.id) {
            granted.drop(row)
            return
        }
        await granted.remove(row, failure: "Could not stop sharing", toasts: toasts) { access in
            _ = try await APIClient.send(
                API.Endpoints.SharesRevoke.self,
                NoInput(),
                query: ["kind": target.kind.rawValue, "id": target.id, "userId": access.grantee.id]
            )
        }
    }

    private func stopLink(_ row: LinkRow) async {
        await links.remove(row, failure: "Could not stop sharing", toasts: toasts) { share in
            _ = try await APIClient.send(API.Endpoints.SharesDelete.self, NoInput(), query: ["id": share.id])
        }
    }
}
