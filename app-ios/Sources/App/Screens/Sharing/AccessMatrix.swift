import Core
import Feedback
import SwiftUI

/// Interactive permission matrix for a project with sections: sticky user column on the left, horizontally scrollable
/// Whole project + section columns on the right, tap any cell to cycle Edit (green) -> View (amber) -> None (clear).
struct AccessMatrix: View {
    typealias PersonRow = OptimisticList<API.PersonAccess>.Row

    let sections: [ProjectSection]
    let rows: [PersonRow]
    let emailOf: (Person) -> String?
    let onCycle: (PersonRow, String?) -> Void
    let onRemove: (PersonRow) -> Void

    @ScaledMetric(relativeTo: .caption2) private var headerHeight: CGFloat = 36
    @ScaledMetric(relativeTo: .body) private var rowHeight: CGFloat = 56
    @State private var taps = 0

    private let personWidth: CGFloat = 116
    private let columnWidth: CGFloat = 82
    private let removeWidth: CGFloat = 44

    private struct Column: Identifiable {
        let id: String
        let sectionId: String?
        let label: String
    }

    private var columns: [Column] {
        [Column(id: "whole", sectionId: nil, label: "Whole project")]
            + sections.map { Column(id: $0.id, sectionId: $0.id, label: $0.name) }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Color.clear
                    .frame(height: headerHeight)
                ForEach(rows) { row in
                    Divider()
                    personCell(row.value.grantee)
                        .frame(maxWidth: .infinity, minHeight: rowHeight, maxHeight: rowHeight, alignment: .leading)
                }
            }
            .frame(width: personWidth)
            .overlay(alignment: .trailing) { Divider() }

            ScrollView(.horizontal, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 0) {
                    headerRow
                    ForEach(rows) { row in
                        Divider()
                        permissionRow(row)
                    }
                }
            }
        }
        .sensoryFeedback(.selection, trigger: taps)
        .feedback(self)
    }

    private var headerRow: some View {
        HStack(spacing: 6) {
            ForEach(columns) { column in
                Text(column.label)
                    .font(.caption2.weight(column.sectionId == nil ? .semibold : .medium))
                    .foregroundStyle(column.sectionId == nil ? .ink : .muted)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(width: columnWidth, height: headerHeight, alignment: .center)
                if column.sectionId == nil {
                    Divider().frame(height: max(headerHeight - 12, 16))
                }
            }
            Color.clear.frame(width: removeWidth, height: headerHeight)
        }
        .padding(.horizontal, 8)
    }

    private func personCell(_ person: Person) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            PersonName(person: person)
                .font(.subheadline.weight(.medium))
            if let email = emailOf(person) {
                Text(email)
                    .font(.caption2)
                    .foregroundStyle(.faint)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, 8)
        .accessibilityElement(children: .combine)
    }

    private func permissionRow(_ row: PersonRow) -> some View {
        let access = row.value
        let grant = access.grant
        return HStack(spacing: 6) {
            ForEach(columns) { column in
                let role = Sharing.cellRole(grant, sectionId: column.sectionId)
                let inherited = Sharing.isInheritedCell(grant, sectionId: column.sectionId)
                cellButton(person: access.grantee, column: column, role: role, inherited: inherited) {
                    taps += 1
                    onCycle(row, column.sectionId)
                }
                if column.sectionId == nil {
                    Divider().frame(height: 28)
                }
            }
            Button {
                onRemove(row)
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .foregroundStyle(.faint)
                    .frame(width: removeWidth, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove \(access.grantee.name)")
        }
        .padding(.horizontal, 8)
        .frame(height: rowHeight)
    }

    private func cellButton(
        person: Person,
        column: Column,
        role: API.Role?,
        inherited: Bool,
        action: @escaping () -> Void
    ) -> some View {
        let label = role == .edit ? "Edit" : role == .view ? "View" : ""
        let value = switch (role, inherited) {
        case (.edit, true): "Edit via whole project"
        case (.edit, false): "Edit"
        case (.view, true): "View via whole project"
        case (.view, false): "View"
        case (nil, _): "No access"
        }
        return Button(action: action) {
            ZStack {
                cellBackground(role: role, inherited: inherited)
                if !label.isEmpty {
                    Text(label)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(role == .edit ? .labelGreen : .labelAmber)
                }
            }
            .frame(width: columnWidth - 8, height: 32)
            .frame(width: columnWidth, height: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(person.name), \(column.label)")
        .accessibilityValue(value)
        .accessibilityHint("Cycles edit, view, and no access")
        .accessibilityIdentifier("access-cell-\(person.id)-\(column.id)")
    }

    @ViewBuilder
    private func cellBackground(role: API.Role?, inherited: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        switch (role, inherited) {
        case (.edit, false):
            shape.fill(.labelGreenFill)
                .overlay(shape.strokeBorder(Palette.labelGreen.opacity(0.28), lineWidth: 1))
        case (.edit, true):
            shape.fill(Palette.labelGreenFill.opacity(0.45))
                .overlay(shape.strokeBorder(Palette.labelGreen.opacity(0.34), style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
        case (.view, false):
            shape.fill(.labelAmberFill)
                .overlay(shape.strokeBorder(Palette.labelAmber.opacity(0.28), lineWidth: 1))
        case (.view, true):
            shape.fill(Palette.labelAmberFill.opacity(0.45))
                .overlay(shape.strokeBorder(Palette.labelAmber.opacity(0.34), style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
        case (nil, _):
            shape.fill(Color.clear)
                .overlay(shape.strokeBorder(Palette.ink.opacity(0.08), lineWidth: 1))
        }
    }
}
