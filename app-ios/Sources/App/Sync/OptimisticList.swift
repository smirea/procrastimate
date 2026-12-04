import Observation
import SwiftUI

/// A list the server owns but the user changes instantly: an add shows its placeholder at once, a remove hides the row
/// at once, and a refusal puts things back and says so in a toast. Acting on a row that is still being created waits
/// for it. The web client's `OptimisticList` is the same.
@MainActor @Observable
final class OptimisticList<Value: Equatable & Sendable> {
    /// `id` stays the same from the placeholder to the server's copy, so the row never re-mounts.
    struct Row: Identifiable, Equatable {
        let id: String
        var value: Value
        var pending: Bool
    }

    private static var pending: String { "pending-" }

    private(set) var rows: [Row] = []
    @ObservationIgnored private var saving: [String: Task<Value?, Never>] = [:]
    /// Server ids being deleted, so a list read before the delete committed does not bring them back.
    @ObservationIgnored private var removing: Set<String> = []
    @ObservationIgnored private var tails: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var confirmed: [String: Value] = [:]
    @ObservationIgnored private var revisions: [String: Int] = [:]
    @ObservationIgnored private let keyOf: (Value) -> String

    init(key: @escaping (Value) -> String) {
        keyOf = key
    }

    /// The list can be read before or after an add commits, so a row added here survives a list without it, and a row
    /// the list already has keeps its id, so it never re-mounts or loses state tied to it, like a token on show.
    func load(_ values: [Value]) {
        let values = values.filter { !removing.contains(keyOf($0)) }
        let ids = Set(values.map(keyOf))
        let saved = Dictionary(rows.filter { !$0.pending }.map { (keyOf($0.value), $0) }, uniquingKeysWith: { first, _ in first })
        let loaded = values.map { value in
            let existing = saved[keyOf(value)]
            let id = existing?.id ?? keyOf(value)
            if tails[id] == nil { confirmed[id] = value }
            return Row(id: id, value: tails[id] != nil ? (existing?.value ?? value) : value, pending: false)
        }
        let added = rows.filter { $0.pending || ($0.id.hasPrefix(Self.pending) && !ids.contains(keyOf($0.value))) }
        rows = loaded + added
    }

    /// Adds a row locally with no server request yet, such as a matrix row waiting for its first cell tap.
    @discardableResult
    func insert(_ value: Value) -> Row {
        let row = Row(id: Self.pending + UUID().uuidString, value: value, pending: false)
        confirmed[row.id] = value
        rows.append(row)
        return row
    }

    /// Removes a local-only row without calling the server.
    func drop(_ row: Row) {
        rows.removeAll { $0.id == row.id }
        confirmed.removeValue(forKey: row.id)
        revisions.removeValue(forKey: row.id)
    }

    @discardableResult
    func add(
        _ placeholder: Value,
        failure: String,
        toasts: Toasts,
        request: @escaping @MainActor () async throws -> Value
    ) -> Row {
        let row = Row(id: Self.pending + UUID().uuidString, value: placeholder, pending: true)
        rows.append(row)
        saving[row.id] = Task {
            do {
                let value = try await request()
                let id = keyOf(value)
                confirmed[row.id] = value
                rows.removeAll { $0.id != row.id && !$0.pending && keyOf($0.value) == id }
                if let index = rows.firstIndex(where: { $0.id == row.id }) {
                    rows[index] = Row(id: row.id, value: value, pending: false)
                }
                return value
            } catch {
                ErrorReport.log("Could not save a new row", about: failure, error: error)
                if rows.contains(where: { $0.id == row.id }) { toasts.show(failure) }
                rows.removeAll { $0.id == row.id }
                confirmed.removeValue(forKey: row.id)
                revisions.removeValue(forKey: row.id)
                return nil
            }
        }
        return row
    }

    /// The server's copy of a row, or nil when the server refused to create it.
    func saved(_ row: Row) async -> Value? {
        if let task = saving[row.id] { return await task.value }
        return row.value
    }

    /// Shows `next` at once, then the server's copy, or puts back the last server-confirmed value when the server
    /// refuses it. A later change to the row wins over this one's answer, and its requests run after this one's, so it
    /// wins on the server too.
    func update(
        _ row: Row,
        to next: Value,
        failure: String,
        toasts: Toasts,
        request: @escaping @MainActor (Value) async throws -> Value
    ) async {
        let revision = (revisions[row.id] ?? 0) + 1
        revisions[row.id] = revision
        let show = { () -> Bool in
            guard let index = self.rows.firstIndex(where: { $0.id == row.id }) else { return false }
            if self.confirmed[row.id] == nil { self.confirmed[row.id] = self.rows[index].value }
            self.rows[index].value = next
            return true
        }
        var shown = rows.first(where: { $0.id == row.id })?.pending == false ? show() : false
        let settle = { (value: Value) in
            guard self.revisions[row.id] == revision,
                  let current = self.rows.firstIndex(where: { $0.id == row.id }) else { return }
            self.rows[current].value = value
        }
        await serial(row.id) {
            guard await self.saved(row) != nil else { return }
            if !shown { shown = show() }
            guard shown, self.rows.contains(where: { $0.id == row.id }) else { return }
            do {
                let value = try await request(next)
                self.confirmed[row.id] = value
                settle(value)
            } catch {
                ErrorReport.log("Could not change a row", about: failure, error: error)
                if self.revisions[row.id] == revision {
                    if let back = self.confirmed[row.id] { settle(back) }
                    toasts.show(failure)
                }
            }
        }
    }

    func remove(
        _ row: Row,
        failure: String,
        toasts: Toasts,
        request: @escaping @MainActor (Value) async throws -> Void
    ) async {
        guard let index = rows.firstIndex(where: { $0.id == row.id }) else { return }
        let shown = rows.remove(at: index)
        guard let value = await saved(row) else { return }
        let id = keyOf(value)
        removing.insert(id)
        rows.removeAll { !$0.pending && keyOf($0.value) == id }
        await serial(row.id) {
            defer { self.removing.remove(id) }
            do {
                try await request(value)
                self.confirmed.removeValue(forKey: row.id)
                self.revisions.removeValue(forKey: row.id)
            } catch {
                ErrorReport.log("Could not delete a row", about: failure, error: error)
                let back = Row(id: row.id, value: shown.pending ? value : shown.value, pending: false)
                self.rows.insert(back, at: min(index, self.rows.count))
                toasts.show(failure)
            }
        }
    }

    /// Runs a row's server requests one after another, so the user's last change to it is the server's last too.
    private func serial(_ id: String, _ work: @escaping @MainActor () async -> Void) async {
        let previous = tails[id]
        let run = Task { @MainActor in
            await previous?.value
            await work()
        }
        tails[id] = run
        await run.value
        if tails[id] == run { tails[id] = nil }
    }
}

/// Holds the place of a value only the server can make, like a new token or link, until it arrives.
struct PendingValue: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let label: String

    var body: some View {
        Capsule()
            .fill(.ink.opacity(0.09))
            .frame(maxWidth: 180, minHeight: 12, maxHeight: 12)
            .phaseAnimator(reduceMotion ? [1.0] : [0.45, 1.0]) { capsule, opacity in
                capsule.opacity(opacity)
            } animation: { _ in .easeInOut(duration: 0.9) }
            .accessibilityElement()
            .accessibilityLabel(label)
    }
}
