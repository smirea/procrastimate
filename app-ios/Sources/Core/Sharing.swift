import Foundation

public typealias AccessGrant = API.AccessGrant

/// Ports `shared/sharing.ts`.
public enum Sharing {
    /// Who the share sheet offers for `q`, everyone for an empty one: people the space has already met match at once,
    /// and the server's answer for the same query joins them once it lands, its copy winning since it carries the
    /// email. Neither offers this user, anyone the list is already shared with, or someone else's AI account, which the
    /// server names for bylines but never lets anyone else share with.
    public static func suggestions(
        q: String,
        me: String?,
        known: [Person],
        found: (q: String, people: [Person])?,
        granted: [String]
    ) -> [Person] {
        let offered = { (person: Person) in person.id != me && (person.kind != .ai || person.ownerId == me) }
        let remote = found?.q == q ? found!.people.filter(offered) : []
        let local = known
            .filter { offered($0) && matches($0, q) }
            .map { person in remote.first { $0.id == person.id } ?? person }
        let all = local + remote.filter { person in !local.contains { $0.id == person.id } }
        return all.filter { !granted.contains($0.id) }
    }

    /// One tap's step in the permission matrix: none -> edit -> view -> none.
    public static func nextRole(_ role: API.Role?) -> API.Role? {
        switch role {
        case nil: .edit
        case .edit: .view
        case .view: nil
        }
    }

    /// The role a cell shows in the permission matrix: whole-target role for `nil`, else the section's own role falling
    /// back to the whole-project role when the whole project is shared.
    public static func cellRole(_ access: AccessGrant, sectionId: String?) -> API.Role? {
        guard let sectionId else { return access.role }
        return access.sections[sectionId] ?? access.role
    }

    /// Whether a section cell is covered only by a whole-project share rather than its own grant.
    public static func isInheritedCell(_ access: AccessGrant, sectionId: String?) -> Bool {
        guard let sectionId else { return false }
        return access.role != nil && access.sections[sectionId] == nil
    }

    /// Cycles one cell in the permission matrix (`none -> edit -> view -> none`). Tapping `Whole project` (`nil`) sets
    /// the whole-target role and clears per-section grants. Tapping a section while the whole project is shared expands
    /// that whole-project role across all current sections first, then steps the tapped section.
    public static func cycleAccess(_ access: AccessGrant, sectionId: String?, sectionIds: [String]) -> AccessGrant {
        guard let sectionId else {
            return AccessGrant(role: nextRole(access.role), sections: [:])
        }
        let next = nextRole(cellRole(access, sectionId: sectionId))
        var sections: [String: API.Role] = [:]
        if let whole = access.role {
            for id in sectionIds { sections[id] = access.sections[id] ?? whole }
        } else {
            let live = Set(sectionIds)
            for (id, role) in access.sections where live.contains(id) { sections[id] = role }
        }
        if let next { sections[sectionId] = next } else { sections.removeValue(forKey: sectionId) }
        return AccessGrant(role: nil, sections: sections)
    }

    /// Whether a person holds any access to the target (whole target or at least one section).
    public static func hasAccess(_ access: AccessGrant) -> Bool {
        access.role != nil || !access.sections.isEmpty
    }

    /// A name or email prefix, and everyone for an empty query.
    static func matches(_ person: Person, _ q: String) -> Bool {
        q.isEmpty || namePrefixed(person.name, q) || person.email.map { namePrefixed($0, q) } == true
    }

    static func namePrefixed(_ name: String, _ q: String) -> Bool {
        UTF16Text.hasPrefix(name.lowercased().utf16, q.lowercased().utf16)
    }
}

public extension API.PersonAccess {
    var grant: AccessGrant {
        AccessGrant(role: role, sections: sections)
    }
}
