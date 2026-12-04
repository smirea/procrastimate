import Core
import Feedback
import SwiftUI
import UIKit

/// The toolbar's share button for something in the user's own space. Another space's owner decides who sees it, so
/// shared things show no button.
struct ShareButton: View {
    @Environment(Store.self) private var store
    let target: API.ShareTarget
    let name: String

    @State private var presented = false

    var body: some View {
        Button("Share", systemImage: "person.crop.circle.badge.plus") { presented = true }
            .sheet(isPresented: $presented) {
                ShareSheet(target: target, name: name)
                    .presentationDetents([.medium, .large])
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
    @State private var loaded = false
    @State private var query = ""
    @State private var found: [Person] = []
    @State private var searched = ""
    @State private var role = API.Role.edit
    @State private var scope: [String]?
    @State private var copied = false
    @State private var error: ErrorReport?

    private var link: LinkRow? { links.rows.first }
    private var people: [PersonRow] { granted.rows }
    /// A project shared by some of its sections offers them; any other target is shared whole.
    private var sections: [ProjectSection] { target.kind == .project ? store.sections(of: target.id) : [] }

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
            Picker("Access", selection: $role) {
                Text("Can edit").tag(API.Role.edit)
                Text("Can view").tag(API.Role.view)
            }
            .pickerStyle(.segmented)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
            if !sections.isEmpty {
                LabeledContent("Sections") {
                    SectionScopeMenu(sections: sections, value: scope) { scope = $0 }
                }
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
        Section("People with access") {
            if people.isEmpty {
                Text(loaded ? "Only you" : "Loading…").foregroundStyle(.muted)
            }
            ForEach(people) { row in
                let access = row.value
                HStack {
                    PersonLine(person: access.grantee, email: email(of: access.grantee))
                    Spacer(minLength: 8)
                    accessMenu(row)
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
    }

    /// A person's role and, in a project with sections, which of them they reach, changed in place.
    private func accessMenu(_ row: PersonRow) -> some View {
        let access = row.value
        let summary = Sharing.accessSummary(role: access.role, sectionIds: access.sectionIds, sections: sections)
        return Menu {
            Picker("Access", selection: Binding(get: { access.role }, set: { change(row, role: $0) })) {
                Text("Can edit").tag(API.Role.edit)
                Text("Can view").tag(API.Role.view)
            }
            if !sections.isEmpty {
                SectionScopeItems(sections: sections, value: access.sectionIds) { change(row, sectionIds: $0) }
            }
        } label: {
            HStack(spacing: 3) {
                Text(summary).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").imageScale(.small)
            }
            .font(.subheadline)
            .foregroundStyle(.muted)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .menuActionDismissBehavior(.disabled)
        .accessibilityLabel("\(access.grantee.name): \(summary)")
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
            API.Grant(target: target, userId: access.grantee.id, role: access.role, sectionIds: access.sectionIds)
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
        let access = API.PersonAccess(grantee: person, role: role, sectionIds: scope)
        granted.add(access, failure: "Could not share with \(person.name)", toasts: toasts) {
            try await grant(access)
        }
    }

    private func change(_ row: PersonRow, role: API.Role? = nil, sectionIds: [String]?? = nil) {
        var next = row.value
        if let role { next.role = role }
        if let sectionIds { next.sectionIds = sectionIds }
        Task {
            await granted.update(row, to: next, failure: "Could not change \(next.grantee.name)’s access", toasts: toasts) {
                try await grant($0)
            }
        }
    }

    private func remove(_ row: PersonRow) async {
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

/// Which of a project's sections a share reaches, picked from a menu that stays open: the whole project, or the
/// checked sections.
private struct SectionScopeMenu: View {
    let sections: [ProjectSection]
    let value: [String]?
    let onChange: ([String]?) -> Void

    var body: some View {
        Menu {
            SectionScopeItems(sections: sections, value: value, onChange: onChange)
        } label: {
            HStack(spacing: 3) {
                Text(label).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").imageScale(.small)
            }
        }
        .menuActionDismissBehavior(.disabled)
        .accessibilityLabel("Sections: \(label)")
    }

    private var label: String {
        guard let value else { return "Whole project" }
        return sections.filter { value.contains($0.id) }.map(\.name).joined(separator: ", ")
    }
}

private struct SectionScopeItems: View {
    let sections: [ProjectSection]
    let value: [String]?
    let onChange: ([String]?) -> Void

    var body: some View {
        Section("Sections") {
            Toggle("Whole project", isOn: Binding(get: { value == nil }, set: { _ in onChange(nil) }))
            ForEach(sections) { section in
                Toggle(section.name, isOn: Binding(
                    get: { value?.contains(section.id) == true },
                    set: { _ in onChange(Sharing.toggleSection(value, section.id)) }
                ))
            }
        }
    }
}
