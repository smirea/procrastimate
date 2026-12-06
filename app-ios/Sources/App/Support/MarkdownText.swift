import Core
import SwiftUI

/// Renders parsed Markdown blocks for comments with native typography, hanging list indents, inline code styling,
/// and clickable links carrying their site favicons.
struct MarkdownText: View {
    let text: String
    var icon: CGFloat = 15

    var body: some View {
        let blocks = Markdown.parseMarkdown(text)
        if !blocks.isEmpty {
            MarkdownBlocks(blocks: blocks, icon: icon)
        }
    }
}

private struct MarkdownBlocks: View {
    let blocks: [Markdown.Block]
    let icon: CGFloat
    var spacing: CGFloat = 8

    var body: some View {
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                blockView(block)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func blockView(_ block: Markdown.Block) -> some View {
        switch block {
        case let .paragraph(children):
            MarkdownInlineText(nodes: children, codeFont: .footnote.monospaced(), icon: icon)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)

        case let .heading(level, children):
            let font: Font = level == 1 ? .callout.weight(.semibold) : .subheadline.weight(.semibold)
            let codeFont: Font = level == 1 ? .subheadline.monospaced() : .footnote.monospaced()
            MarkdownInlineText(nodes: children, codeFont: codeFont, icon: icon)
                .font(font)
                .foregroundStyle(level >= 3 ? Palette.muted : Palette.ink)
                .padding(.top, 2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)

        case let .list(ordered, start, items):
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.offset) { index, itemBlocks in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(ordered ? "\(start + index)." : "•")
                            .foregroundStyle(.muted)
                            .monospacedDigit()
                            .frame(minWidth: ordered ? 18 : 10, alignment: ordered ? .trailing : .center)
                            .accessibilityHidden(!ordered)
                        MarkdownBlocks(blocks: itemBlocks, icon: icon, spacing: 4)
                    }
                    .padding(.leading, 4)
                }
            }

        case let .blockquote(inner):
            MarkdownBlocks(blocks: inner, icon: icon, spacing: 6)
                .foregroundStyle(.muted)
                .padding(.leading, 10)
                .padding(.vertical, 2)
                .overlay(alignment: .leading) {
                    Capsule()
                        .fill(.ink.opacity(0.22))
                        .frame(width: 2.5)
                }

        case let .code(_, code):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(verbatim: code)
                    .font(.footnote.monospaced())
                    .foregroundStyle(.ink)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.ink.opacity(0.05), in: .rect(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).stroke(.glassEdge, lineWidth: 1) }

        case .rule:
            Rectangle()
                .fill(.glassEdge)
                .frame(height: 1)
                .padding(.vertical, 4)
        }
    }
}

private struct MarkdownInlineText: View {
    let nodes: [Markdown.Inline]
    let codeFont: Font
    let icon: CGFloat

    private struct Style {
        var bold = false
        var italic = false
        var strike = false
        var link: URL?
    }

    var body: some View {
        let accent = ThemeSettings.shared.colors.tint
        render(nodes, style: Style(), accent: accent)
    }

    private func render(_ nodes: [Markdown.Inline], style: Style, accent: Color) -> Text {
        var out = Text(verbatim: "")
        for node in nodes {
            out = Text("\(out)\(renderNode(node, style: style, accent: accent))")
        }
        return out
    }

    private func renderNode(_ node: Markdown.Inline, style: Style, accent: Color) -> Text {
        switch node {
        case let .text(string):
            var piece = AttributedString(string)
            if let url = style.link {
                piece.link = url
                piece.foregroundColor = accent
                piece.underlineStyle = .single
            }
            if style.strike {
                piece.strikethroughStyle = .single
                if style.link == nil { piece.foregroundColor = Palette.muted }
            }
            var run = Text(piece)
            if style.bold { run = run.bold() }
            if style.italic { run = run.italic() }
            return run

        case .lineBreak:
            return Text(verbatim: "\n")

        case let .code(code):
            var piece = AttributedString("\u{202F}\(code)\u{202F}")
            piece.backgroundColor = Palette.ink.opacity(0.08)
            if let url = style.link {
                piece.link = url
                piece.foregroundColor = accent
                piece.underlineStyle = .single
            }
            if style.strike {
                piece.strikethroughStyle = .single
            }
            var run = Text(piece).font(codeFont)
            if style.bold { run = run.bold() }
            return run

        case let .bold(children):
            var next = style
            next.bold = true
            return render(children, style: next, accent: accent)

        case let .italic(children):
            var next = style
            next.italic = true
            return render(children, style: next, accent: accent)

        case let .strike(children):
            var next = style
            next.strike = true
            return render(children, style: next, accent: accent)

        case let .link(href, children):
            guard let url = URL(string: href) else {
                return render(children, style: style, accent: accent)
            }
            var next = style
            next.link = url
            let label = render(children, style: next, accent: accent)
            if let image = Favicons.shared.icon(href, side: icon) {
                let favicon = Text(Image(decorative: image, scale: UITraitCollection.current.displayScale))
                    .baselineOffset(-icon * 0.18)
                return Text("\(favicon)\u{202F}\(label)")
            }
            return label
        }
    }
}
