import Foundation

/// Ports `shared/markdown.ts`: zero-dependency Markdown parser for task comments.
/// Links follow `Links`: only `http(s)://` and `www.` URLs and Markdown `[label](url)` with a web URL
/// become links, never inside inline code or fenced code blocks.
public enum Markdown {
    public typealias Inline = API.MarkdownInline
    public typealias Block = API.MarkdownBlock

    private static let maxDepth = 8

    private static let fenceOpen = JSRegex(#"^ {0,3}(`{3,})([^`]*)$"#)
    private static let headingPattern = JSRegex(#"^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$"#)
    private static let rulePattern = JSRegex(#"^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$"#)
    private static let quotePattern = JSRegex(#"^ {0,3}> ?(.*)$"#)
    private static let unorderedItem = JSRegex(#"^( {0,3})([-*+])([ \t]+)(.*)$"#)
    private static let orderedItem = JSRegex(#"^( {0,3})(\d{1,9})([.)])([ \t]+)(.*)$"#)

    private static let escapable = Set(#"\`*_{}[]()#+-.!~>|"#.utf16)
    private static let trailingUrl = Set(".,;:!?'\"*_~".utf16)
    private static let punct = Set(##"!"#$%&'()*+,-./:;<=>?@[\]^_`{|}~“”‘’—–…"##.utf16)
    private static let bareUrlBefore = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.@/".utf16)

    private static let space: UInt16 = 0x20
    private static let tab: UInt16 = 0x09
    private static let newline: UInt16 = 0x0A
    private static let carriageReturn: UInt16 = 0x0D
    private static let backslash: UInt16 = 0x5C
    private static let backtick: UInt16 = 0x60
    private static let leftBracket: UInt16 = 0x5B
    private static let rightBracket: UInt16 = 0x5D
    private static let leftParen: UInt16 = 0x28
    private static let rightParen: UInt16 = 0x29
    private static let lessThan: UInt16 = 0x3C
    private static let greaterThan: UInt16 = 0x3E
    private static let quote: UInt16 = 0x22

    private struct ListMarker {
        let ordered: Bool
        let start: Int
        let delimiter: String
        let indent: Int
        let contentIndent: Int
        let content: String
    }

    private enum DelimChar: UInt16 {
        case star = 0x2A
        case underscore = 0x5F
        case tilde = 0x7E
    }

    private enum Atom {
        case node(Inline, depth: Int)
        case delim(char: DelimChar, count: Int, orig: Int, canOpen: Bool, canClose: Bool)
    }

    private static func inlineDepth(_ nodes: [Inline]) -> Int {
        var maxDepth = 0
        for node in nodes {
            let children: [Inline]
            switch node {
            case let .bold(c), let .italic(c), let .strike(c), let .link(_, c):
                children = c
            case .text, .break, .code:
                continue
            }
            let d = 1 + inlineDepth(children)
            if d > maxDepth { maxDepth = d }
        }
        return maxDepth
    }

    /// Parses Markdown comment text into block and inline nodes for display.
    public static func parseMarkdown(_ text: String) -> [Block] {
        let units = Array(text.utf16)
        var lines: [String] = []
        var lineUnits: [UInt16] = []
        var i = 0
        while i < units.count {
            let unit = units[i]
            if unit == carriageReturn {
                lines.append(UTF16Text.string(lineUnits))
                lineUnits.removeAll(keepingCapacity: true)
                if i + 1 < units.count, units[i + 1] == newline { i += 1 }
            } else if unit == newline {
                lines.append(UTF16Text.string(lineUnits))
                lineUnits.removeAll(keepingCapacity: true)
            } else {
                lineUnits.append(unit)
            }
            i += 1
        }
        lines.append(UTF16Text.string(lineUnits))
        return parseBlocks(lines, depth: 0)
    }

    private static func expandLeadingTabs(_ line: String) -> String {
        let units = Array(line.utf16)
        var i = 0
        var prefix: [UInt16] = []
        while i < units.count, units[i] == space || units[i] == tab {
            if units[i] == tab {
                prefix.append(space)
                prefix.append(space)
            } else {
                prefix.append(space)
            }
            i += 1
        }
        return i == 0 ? line : UTF16Text.string(prefix) + UTF16Text.string(units[i...])
    }

    private static func leadingSpaces(_ line: String) -> Int {
        var n = 0
        for unit in line.utf16 {
            if unit == space { n += 1 } else { break }
        }
        return n
    }

    private static func isBlank(_ line: String) -> Bool {
        UTF16Text.trim(line).isEmpty
    }

    private static func trimEnd(_ units: ArraySlice<UInt16>) -> ArraySlice<UInt16> {
        var end = units.endIndex
        while end > units.startIndex, UTF16Text.isWhitespace(units[end - 1]) { end -= 1 }
        return units[units.startIndex..<end]
    }

    private static func matchHeading(_ line: String) -> (level: Int, text: String)? {
        guard let found = headingPattern.first(in: line),
              let hashes = found[1], let raw = found[2] else { return nil }
        let text = UTF16Text.trim(raw)
        guard !text.isEmpty else { return nil }
        return (min(hashes.utf16.count, 3), text)
    }

    private static func matchListItem(_ line: String) -> ListMarker? {
        if rulePattern.test(line) { return nil }
        if let found = unorderedItem.first(in: line),
           let lead = found[1], let marker = found[2], let gap = found[3], let content = found[4],
           !UTF16Text.trim(content).isEmpty {
            let indent = lead.utf16.count
            return ListMarker(
                ordered: false,
                start: 1,
                delimiter: marker,
                indent: indent,
                contentIndent: indent + marker.utf16.count + gap.utf16.count,
                content: content
            )
        }
        if let found = orderedItem.first(in: line),
           let lead = found[1], let digits = found[2], let delim = found[3], let gap = found[4], let content = found[5],
           !UTF16Text.trim(content).isEmpty, let start = Int(digits) {
            let indent = lead.utf16.count
            return ListMarker(
                ordered: true,
                start: start,
                delimiter: delim,
                indent: indent,
                contentIndent: indent + digits.utf16.count + delim.utf16.count + gap.utf16.count,
                content: content
            )
        }
        return nil
    }

    private static func canInterruptParagraph(_ line: String) -> Bool {
        if fenceOpen.test(line) || matchHeading(line) != nil || rulePattern.test(line) || quotePattern.test(line) {
            return true
        }
        guard let item = matchListItem(line) else { return false }
        return !item.ordered || item.start == 1
    }

    private static func isFenceClose(_ line: String, count: Int) -> Bool {
        let units = Array(line.utf16)
        var spaces = 0
        while spaces < units.count, units[spaces] == space { spaces += 1 }
        if spaces > 3 { return false }
        let rest = trimEnd(units[spaces...])
        return rest.count >= count && rest.allSatisfy { $0 == backtick }
    }

    private static func parseBlocks(_ lines: [String], depth: Int) -> [Block] {
        var blocks: [Block] = []
        var i = 0

        while i < lines.count {
            let raw = lines[i]
            if isBlank(raw) {
                i += 1
                continue
            }
            let line = expandLeadingTabs(raw)

            if let fence = fenceOpen.first(in: line), let ticksStr = fence[1], let infoRaw = fence[2] {
                let ticks = ticksStr.utf16.count
                let indent = leadingSpaces(line)
                let trimmedInfo = UTF16Text.trim(infoRaw)
                let infoWord = UTF16Text.words(Array(trimmedInfo.utf16)).first.map(UTF16Text.string) ?? ""
                let language: String? = infoWord.isEmpty ? nil : infoWord
                var codeLines: [String] = []
                i += 1
                while i < lines.count, !isFenceClose(lines[i], count: ticks) {
                    let units = Array(lines[i].utf16)
                    var strip = 0
                    while strip < indent, strip < units.count, units[strip] == space { strip += 1 }
                    codeLines.append(UTF16Text.string(units[strip...]))
                    i += 1
                }
                if i < lines.count { i += 1 }
                blocks.append(.code(language: language, text: codeLines.joined(separator: "\n")))
                continue
            }

            if let heading = matchHeading(line) {
                blocks.append(.heading(level: heading.level, children: parseInlines(heading.text, allowLinks: true)))
                i += 1
                continue
            }

            if rulePattern.test(line) {
                blocks.append(.rule)
                i += 1
                continue
            }

            if depth < maxDepth, quotePattern.test(line) {
                var quoted: [String] = []
                while i < lines.count {
                    guard let match = quotePattern.first(in: expandLeadingTabs(lines[i])),
                          let content = match[1] else { break }
                    quoted.append(content)
                    i += 1
                }
                let inner = parseBlocks(quoted, depth: depth + 1)
                if !inner.isEmpty {
                    blocks.append(.blockquote(blocks: inner))
                } else {
                    let fallback = Array(repeating: ">", count: quoted.count).joined(separator: "\n")
                    blocks.append(.paragraph(children: parseInlines(fallback, allowLinks: true)))
                }
                continue
            }

            if depth < maxDepth, let firstItem = matchListItem(line) {
                var items: [[Block]] = []
                let ordered = firstItem.ordered
                let start = firstItem.start
                let delimiter = firstItem.delimiter

                while i < lines.count {
                    let expanded = expandLeadingTabs(lines[i])
                    guard let item = matchListItem(expanded),
                          item.ordered == ordered,
                          !ordered || item.delimiter == delimiter else { break }

                    var itemLines = [item.content]
                    let minIndent = item.indent + 2
                    i += 1

                    while i < lines.count {
                        if isBlank(lines[i]) {
                            var look = i + 1
                            while look < lines.count, isBlank(lines[look]) { look += 1 }
                            if look < lines.count, leadingSpaces(expandLeadingTabs(lines[look])) >= minIndent {
                                itemLines.append("")
                                i += 1
                                continue
                            }
                            break
                        }
                        let cont = expandLeadingTabs(lines[i])
                        let spaces = leadingSpaces(cont)
                        if spaces < minIndent { break }
                        let strip = min(spaces, item.contentIndent)
                        let units = Array(cont.utf16)
                        itemLines.append(UTF16Text.string(units[strip...]))
                        i += 1
                    }

                    items.append(parseBlocks(itemLines, depth: depth + 1))

                    var look = i
                    while look < lines.count, isBlank(lines[look]) { look += 1 }
                    if look > i, look < lines.count,
                       let nextItem = matchListItem(expandLeadingTabs(lines[look])),
                       nextItem.ordered == ordered,
                       !ordered || nextItem.delimiter == delimiter {
                        i = look
                    }
                }

                blocks.append(.list(ordered: ordered, start: start, items: items))
                continue
            }

            var paraLines = [raw]
            i += 1
            while i < lines.count, !isBlank(lines[i]) {
                let nextLine = expandLeadingTabs(lines[i])
                if canInterruptParagraph(nextLine) { break }
                paraLines.append(lines[i])
                i += 1
            }
            blocks.append(.paragraph(children: parseInlines(paraLines.joined(separator: "\n"), allowLinks: true)))
        }

        return blocks
    }

    private static func isSpace(_ unit: UInt16?) -> Bool {
        unit.map(UTF16Text.isWhitespace) ?? true
    }

    private static func isPunct(_ unit: UInt16?) -> Bool {
        unit.map { punct.contains($0) } ?? false
    }

    private static func count(_ units: ArraySlice<UInt16>, _ target: UInt16) -> Int {
        units.reduce(0) { $1 == target ? $0 + 1 : $0 }
    }

    /// Also trims bare URLs for `Links`, whose trailing punctuation leaves out `~`.
    static func trimBareUrl(_ units: ArraySlice<UInt16>, trailing: Set<UInt16> = trailingUrl) -> ArraySlice<UInt16> {
        var end = units.endIndex
        while end > units.startIndex {
            let last = units[end - 1]
            let body = units[units.startIndex..<end]
            if trailing.contains(last) {
                end -= 1
            } else if last == rightParen, count(body, leftParen) < count(body, rightParen) {
                end -= 1
            } else if last == rightBracket, count(body, leftBracket) < count(body, rightBracket) {
                end -= 1
            } else {
                return body
            }
        }
        return units[units.startIndex..<units.startIndex]
    }

    private static func readCodeSpan(_ units: [UInt16], start: Int) -> (text: String, end: Int)? {
        var ticks = 0
        while start + ticks < units.count, units[start + ticks] == backtick { ticks += 1 }
        var i = start + ticks
        while i < units.count {
            if units[i] == backtick {
                var run = 0
                while i + run < units.count, units[i + run] == backtick { run += 1 }
                if run == ticks {
                    var content = units[(start + ticks)..<i].map { $0 == newline ? space : $0 }
                    if content.count >= 2, content.first == space, content.last == space,
                       !UTF16Text.trim(UTF16Text.string(content)).isEmpty {
                        content = Array(content[1..<(content.count - 1)])
                    }
                    return (UTF16Text.string(content), i + run)
                }
                i += run
                continue
            }
            i += 1
        }
        return nil
    }

    private static func hasAsciiPrefix(_ units: [UInt16], at index: Int, _ expected: String) -> Bool {
        let target = Array(expected.utf16)
        guard index + target.count <= units.count else { return false }
        for offset in 0..<target.count {
            var u = units[index + offset]
            if u >= 0x41 && u <= 0x5A { u += 0x20 }
            if u != target[offset] { return false }
        }
        return true
    }

    private static func readMarkdownLink(_ units: [UInt16], start: Int) -> (label: String, href: String, end: Int)? {
        var i = start + 1
        while i < units.count {
            let unit = units[i]
            if unit == newline || unit == leftBracket { return nil }
            if unit == backtick, let code = readCodeSpan(units, start: i) {
                i = code.end
                continue
            }
            if unit == rightBracket { break }
            i += 1
        }
        guard i < units.count, units[i] == rightBracket, i > start + 1 else { return nil }
        guard i + 1 < units.count, units[i + 1] == leftParen else { return nil }

        let label = UTF16Text.string(units[(start + 1)..<i])
        let urlStart = i + 2
        guard hasAsciiPrefix(units, at: urlStart, "http://") || hasAsciiPrefix(units, at: urlStart, "https://") else {
            return nil
        }

        var j = urlStart
        var parenDepth = 0
        while j < units.count {
            let unit = units[j]
            if UTF16Text.isWhitespace(unit) || unit == lessThan || unit == greaterThan { return nil }
            if unit == leftParen {
                parenDepth += 1
            } else if unit == rightParen {
                if parenDepth == 0 { break }
                parenDepth -= 1
            }
            j += 1
        }
        guard j < units.count, units[j] == rightParen else { return nil }
        let href = UTF16Text.string(units[urlStart..<j])
        let lower = href.lowercased()
        if lower == "http://" || lower == "https://" { return nil }
        return (label, href, j + 1)
    }

    private static func readBareUrl(_ units: [UInt16], start: Int) -> (label: String, href: String, end: Int)? {
        if start > 0, bareUrlBefore.contains(units[start - 1]) { return nil }
        guard hasAsciiPrefix(units, at: start, "https://")
            || hasAsciiPrefix(units, at: start, "http://")
            || hasAsciiPrefix(units, at: start, "www.") else { return nil }
        var j = start
        while j < units.count {
            let unit = units[j]
            if UTF16Text.isWhitespace(unit) || unit == lessThan || unit == greaterThan || unit == quote || unit == backtick {
                break
            }
            j += 1
        }
        let trimmed = trimBareUrl(units[start..<j])
        guard !trimmed.isEmpty else { return nil }
        let url = UTF16Text.string(trimmed)
        let lower = url.lowercased()
        if lower == "http://" || lower == "https://" || lower == "www." { return nil }
        let href = lower.hasPrefix("www.") ? "https://\(url)" : url
        return (url, href, start + trimmed.count)
    }

    private static func flattenAtoms(_ atoms: ArraySlice<Atom>) -> [Inline] {
        var out: [Inline] = []
        for atom in atoms {
            let node: Inline = switch atom {
            case let .node(inline, _): inline
            case let .delim(char, count, _, _, _):
                .text(text: UTF16Text.string(Array(repeating: char.rawValue, count: count)))
            }
            if case let .text(next) = node, case let .text(prev)? = out.last {
                out[out.count - 1] = .text(text: prev + next)
            } else {
                out.append(node)
            }
        }
        return out
    }

    private static func parseInlines(_ text: String, allowLinks: Bool, depth: Int = 0) -> [Inline] {
        let units = Array(text.utf16)
        var atoms: [Atom] = []
        var textBuffer: [UInt16] = []

        func flushText() {
            guard !textBuffer.isEmpty else { return }
            let str = UTF16Text.string(textBuffer)
            textBuffer.removeAll(keepingCapacity: true)
            if case let .node(.text(prev), _)? = atoms.last {
                atoms[atoms.count - 1] = .node(.text(text: prev + str), depth: 0)
            } else {
                atoms.append(.node(.text(text: str), depth: 0))
            }
        }

        var i = 0
        while i < units.count {
            let unit = units[i]

            if unit == newline {
                flushText()
                atoms.append(.node(.break, depth: 0))
                i += 1
                continue
            }

            if unit == backslash, i + 1 < units.count, escapable.contains(units[i + 1]) {
                textBuffer.append(units[i + 1])
                i += 2
                continue
            }

            if unit == backtick {
                if let span = readCodeSpan(units, start: i) {
                    flushText()
                    atoms.append(.node(.code(text: span.text), depth: 0))
                    i = span.end
                    continue
                }
                var ticks = 0
                while i + ticks < units.count, units[i + ticks] == backtick { ticks += 1 }
                textBuffer.append(contentsOf: units[i..<(i + ticks)])
                i += ticks
                continue
            }

            if allowLinks, unit == leftBracket, let link = readMarkdownLink(units, start: i) {
                flushText()
                let children = parseInlines(link.label, allowLinks: false, depth: depth + 1)
                atoms.append(.node(.link(href: link.href, children: children), depth: 1 + inlineDepth(children)))
                i = link.end
                continue
            }

            if allowLinks, unit == 0x68 || unit == 0x48 || unit == 0x77 || unit == 0x57,
               let bare = readBareUrl(units, start: i) {
                flushText()
                atoms.append(.node(.link(href: bare.href, children: [.text(text: bare.label)]), depth: 1))
                i = bare.end
                continue
            }

            if let delimChar = DelimChar(rawValue: unit) {
                var run = 0
                while i + run < units.count, units[i + run] == unit { run += 1 }
                if delimChar == .tilde, run != 2 {
                    textBuffer.append(contentsOf: units[i..<(i + run)])
                    i += run
                    continue
                }
                let before: UInt16? = i > 0 ? units[i - 1] : nil
                let after: UInt16? = i + run < units.count ? units[i + run] : nil
                let leftFlanking = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before))
                let rightFlanking = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after))
                let canOpen = delimChar == .underscore ? leftFlanking && (!rightFlanking || isPunct(before)) : leftFlanking
                let canClose = delimChar == .underscore ? rightFlanking && (!leftFlanking || isPunct(after)) : rightFlanking
                if !canOpen && !canClose {
                    textBuffer.append(contentsOf: units[i..<(i + run)])
                } else {
                    flushText()
                    atoms.append(.delim(char: delimChar, count: run, orig: run, canOpen: canOpen, canClose: canClose))
                }
                i += run
                continue
            }

            textBuffer.append(unit)
            i += 1
        }
        flushText()

        let limit = maxDepth - depth
        if limit <= 0 { return flattenAtoms(atoms[...]) }

        var closerIdx = 0
        while closerIdx < atoms.count {
            guard case let .delim(cChar, cCount, cOrig, cCanOpen, cCanClose) = atoms[closerIdx], cCanClose else {
                closerIdx += 1
                continue
            }

            var openerIdx: Int?
            var innerDepth = 0
            var j = closerIdx - 1
            while j >= 0 {
                switch atoms[j] {
                case let .node(_, nodeDepth):
                    if nodeDepth > innerDepth { innerDepth = nodeDepth }
                    if innerDepth >= limit { j = -1 }
                case let .delim(oChar, oCount, oOrig, oCanOpen, oCanClose):
                    if oCanOpen, oChar == cChar {
                        if cChar == .tilde && (oCount != 2 || cCount != 2) {
                            break
                        }
                        if (oCanClose || cCanOpen) && cOrig % 3 != 0 && (oOrig + cOrig) % 3 == 0 {
                            break
                        }
                        if j + 1 != closerIdx {
                            openerIdx = j
                            j = -1
                        }
                    }
                }
                j -= 1
            }

            guard let openerIdx,
                  case let .delim(oChar, oCount, oOrig, oCanOpen, oCanClose) = atoms[openerIdx] else {
                closerIdx += 1
                continue
            }

            let use = cChar == .tilde ? 2 : (oCount >= 2 && cCount >= 2 ? 2 : 1)
            let inner = flattenAtoms(atoms[(openerIdx + 1)..<closerIdx])
            let wrapped: Atom = switch cChar {
            case .tilde: .node(.strike(children: inner), depth: innerDepth + 1)
            default: .node(use == 2 ? .bold(children: inner) : .italic(children: inner), depth: innerDepth + 1)
            }

            let nextOpenerCount = oCount - use
            let nextCloserCount = cCount - use
            if nextOpenerCount > 0 {
                atoms[openerIdx] = .delim(char: oChar, count: nextOpenerCount, orig: oOrig, canOpen: oCanOpen, canClose: oCanClose)
            }
            if nextCloserCount > 0 {
                atoms[closerIdx] = .delim(char: cChar, count: nextCloserCount, orig: cOrig, canOpen: cCanOpen, canClose: cCanClose)
            }

            let start = nextOpenerCount > 0 ? openerIdx + 1 : openerIdx
            let end = nextCloserCount > 0 ? closerIdx : closerIdx + 1
            atoms.replaceSubrange(start..<end, with: [wrapped])
            closerIdx = start + 1
        }

        return flattenAtoms(atoms[...])
    }
}
