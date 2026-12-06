import { z } from 'zod';

/**
 * Markdown parser for task comments with no external Markdown library, ported to Swift as `Markdown` in
 * `app-ios/Sources/Core/Markdown.swift` and locked by `shared/vectors/markdown.json`.
 *
 * Links follow `shared/links.ts`: only `http(s)://` and `www.` URLs and Markdown `[label](url)` with a web URL
 * become links, never inside inline code or fenced code blocks.
 */

export type MarkdownInline =
	| { kind: 'text'; text: string }
	| { kind: 'break' }
	| { kind: 'code'; text: string }
	| { kind: 'bold'; children: MarkdownInline[] }
	| { kind: 'italic'; children: MarkdownInline[] }
	| { kind: 'strike'; children: MarkdownInline[] }
	| { kind: 'link'; href: string; children: MarkdownInline[] };

export const markdownInlineSchema: z.ZodType<MarkdownInline> = z
	.discriminatedUnion('kind', [
		z.object({ kind: z.literal('text'), text: z.string() }),
		z.object({ kind: z.literal('break') }),
		z.object({ kind: z.literal('code'), text: z.string() }),
		z.object({
			kind: z.literal('bold'),
			get children(): z.ZodArray<z.ZodType<MarkdownInline>> {
				return z.array(markdownInlineSchema);
			},
		}),
		z.object({
			kind: z.literal('italic'),
			get children(): z.ZodArray<z.ZodType<MarkdownInline>> {
				return z.array(markdownInlineSchema);
			},
		}),
		z.object({
			kind: z.literal('strike'),
			get children(): z.ZodArray<z.ZodType<MarkdownInline>> {
				return z.array(markdownInlineSchema);
			},
		}),
		z.object({
			kind: z.literal('link'),
			href: z.string(),
			get children(): z.ZodArray<z.ZodType<MarkdownInline>> {
				return z.array(markdownInlineSchema);
			},
		}),
	])
	.meta({
		id: 'MarkdownInline',
		'x-inline': true,
		description: 'An inline Markdown node inside a paragraph, heading, or formatted run.',
	});

export type MarkdownBlock =
	| { kind: 'paragraph'; children: MarkdownInline[] }
	| { kind: 'heading'; level: 1 | 2 | 3; children: MarkdownInline[] }
	| { kind: 'list'; ordered: boolean; start: number; items: MarkdownBlock[][] }
	| { kind: 'blockquote'; blocks: MarkdownBlock[] }
	| { kind: 'code'; language: string | null; text: string }
	| { kind: 'rule' };

export const markdownBlockSchema: z.ZodType<MarkdownBlock> = z
	.discriminatedUnion('kind', [
		z.object({ kind: z.literal('paragraph'), children: z.array(markdownInlineSchema) }),
		z.object({ kind: z.literal('heading'), level: z.literal([1, 2, 3]), children: z.array(markdownInlineSchema) }),
		z.object({
			kind: z.literal('list'),
			ordered: z.boolean(),
			start: z.number().int(),
			get items(): z.ZodArray<z.ZodArray<z.ZodType<MarkdownBlock>>> {
				return z.array(z.array(markdownBlockSchema));
			},
		}),
		z.object({
			kind: z.literal('blockquote'),
			get blocks(): z.ZodArray<z.ZodType<MarkdownBlock>> {
				return z.array(markdownBlockSchema);
			},
		}),
		z.object({ kind: z.literal('code'), language: z.string().nullable(), text: z.string() }),
		z.object({ kind: z.literal('rule') }),
	])
	.meta({
		id: 'MarkdownBlock',
		'x-inline': true,
		description: 'A parsed Markdown block in a task comment.',
	});

const MAX_DEPTH = 8;

const FENCE_OPEN = /^ {0,3}(`{3,})([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/;
const RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const UNORDERED_ITEM = /^( {0,3})([-*+])([ \t]+)(.*)$/;
const ORDERED_ITEM = /^( {0,3})(\d{1,9})([.)])([ \t]+)(.*)$/;

const ESCAPABLE = new Set('\\`*_{}[]()#+-.!~>|');
const TRAILING_URL = new Set('.,;:!?\'"*_~');
const PUNCT = new Set(`!"#$%&'()*+,-./:;<=>?@[\\]^_\`{|}~“”‘’—–…`);
const BARE_URL_BEFORE = /[A-Za-z0-9_.@/]/;

type ListMarker = {
	ordered: boolean;
	start: number;
	delimiter: string;
	indent: number;
	contentIndent: number;
	content: string;
};

function expandLeadingTabs(line: string): string {
	let i = 0;
	let prefix = '';
	while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
		prefix += line[i] === '\t' ? '  ' : ' ';
		i++;
	}
	return prefix + line.slice(i);
}

function leadingSpaces(line: string): number {
	let n = 0;
	while (n < line.length && line[n] === ' ') n++;
	return n;
}

function isBlank(line: string): boolean {
	return line.trim().length === 0;
}

function matchListItem(line: string): ListMarker | null {
	if (RULE.test(line)) return null;
	const unordered = UNORDERED_ITEM.exec(line);
	if (unordered && unordered[4]!.trim().length > 0) {
		const indent = unordered[1]!.length;
		return {
			ordered: false,
			start: 1,
			delimiter: unordered[2]!,
			indent,
			contentIndent: indent + unordered[2]!.length + unordered[3]!.length,
			content: unordered[4]!,
		};
	}
	const ordered = ORDERED_ITEM.exec(line);
	if (ordered && ordered[5]!.trim().length > 0) {
		const indent = ordered[1]!.length;
		return {
			ordered: true,
			start: Number.parseInt(ordered[2]!, 10),
			delimiter: ordered[3]!,
			indent,
			contentIndent: indent + ordered[2]!.length + ordered[3]!.length + ordered[4]!.length,
			content: ordered[5]!,
		};
	}
	return null;
}

function matchHeading(line: string): { level: 1 | 2 | 3; text: string } | null {
	const match = HEADING.exec(line);
	if (!match) return null;
	const text = match[2]!.trim();
	if (!text) return null;
	return { level: Math.min(match[1]!.length, 3) as 1 | 2 | 3, text };
}

function canInterruptParagraph(line: string): boolean {
	if (FENCE_OPEN.test(line) || matchHeading(line) !== null || RULE.test(line) || QUOTE.test(line)) return true;
	const item = matchListItem(line);
	return item !== null && (!item.ordered || item.start === 1);
}

function isFenceClose(line: string, count: number): boolean {
	const spaces = leadingSpaces(line);
	if (spaces > 3) return false;
	const rest = line.slice(spaces).trimEnd();
	return rest.length >= count && [...rest].every(ch => ch === '`');
}

function parseBlocks(lines: readonly string[], depth: number): MarkdownBlock[] {
	const blocks: MarkdownBlock[] = [];
	let i = 0;

	while (i < lines.length) {
		const raw = lines[i]!;
		if (isBlank(raw)) {
			i++;
			continue;
		}
		const line = expandLeadingTabs(raw);

		const fence = FENCE_OPEN.exec(line);
		if (fence) {
			const ticks = fence[1]!.length;
			const indent = leadingSpaces(line);
			const info = fence[2]!.trim().split(/\s+/)[0] || null;
			const codeLines: string[] = [];
			i++;
			while (i < lines.length && !isFenceClose(lines[i]!, ticks)) {
				const codeLine = lines[i]!;
				let strip = 0;
				while (strip < indent && strip < codeLine.length && codeLine[strip] === ' ') strip++;
				codeLines.push(codeLine.slice(strip));
				i++;
			}
			if (i < lines.length) i++;
			blocks.push({ kind: 'code', language: info, text: codeLines.join('\n') });
			continue;
		}

		const heading = matchHeading(line);
		if (heading) {
			blocks.push({ kind: 'heading', level: heading.level, children: parseInlines(heading.text, true) });
			i++;
			continue;
		}

		if (RULE.test(line)) {
			blocks.push({ kind: 'rule' });
			i++;
			continue;
		}

		if (depth < MAX_DEPTH && QUOTE.test(line)) {
			const quoted: string[] = [];
			while (i < lines.length) {
				const m = QUOTE.exec(expandLeadingTabs(lines[i]!));
				if (!m) break;
				quoted.push(m[1]!);
				i++;
			}
			const inner = parseBlocks(quoted, depth + 1);
			if (inner.length > 0) {
				blocks.push({ kind: 'blockquote', blocks: inner });
			} else {
				blocks.push({ kind: 'paragraph', children: parseInlines(quoted.map(() => '>').join('\n'), true) });
			}
			continue;
		}

		const firstItem = depth < MAX_DEPTH ? matchListItem(line) : null;
		if (firstItem) {
			const items: MarkdownBlock[][] = [];
			const ordered = firstItem.ordered;
			const start = firstItem.start;
			const delimiter = firstItem.delimiter;

			while (i < lines.length) {
				const expanded = expandLeadingTabs(lines[i]!);
				const item = matchListItem(expanded);
				if (!item || item.ordered !== ordered || (ordered && item.delimiter !== delimiter)) break;

				const itemLines: string[] = [item.content];
				const minIndent = item.indent + 2;
				i++;

				while (i < lines.length) {
					if (isBlank(lines[i]!)) {
						let look = i + 1;
						while (look < lines.length && isBlank(lines[look]!)) look++;
						if (look < lines.length) {
							const nextExpanded = expandLeadingTabs(lines[look]!);
							if (leadingSpaces(nextExpanded) >= minIndent) {
								itemLines.push('');
								i++;
								continue;
							}
						}
						break;
					}
					const cont = expandLeadingTabs(lines[i]!);
					const spaces = leadingSpaces(cont);
					if (spaces < minIndent) break;
					const strip = Math.min(spaces, item.contentIndent);
					itemLines.push(cont.slice(strip));
					i++;
				}

				items.push(parseBlocks(itemLines, depth + 1));

				// Loose list: consume blank lines only when another item of the same list follows.
				let look = i;
				while (look < lines.length && isBlank(lines[look]!)) look++;
				if (look > i && look < lines.length) {
					const nextItem = matchListItem(expandLeadingTabs(lines[look]!));
					if (nextItem && nextItem.ordered === ordered && (!ordered || nextItem.delimiter === delimiter)) {
						i = look;
					}
				}
			}

			blocks.push({ kind: 'list', ordered, start, items });
			continue;
		}

		const paraLines: string[] = [raw];
		i++;
		while (i < lines.length && !isBlank(lines[i]!)) {
			const nextLine = expandLeadingTabs(lines[i]!);
			if (canInterruptParagraph(nextLine)) break;
			paraLines.push(lines[i]!);
			i++;
		}
		blocks.push({ kind: 'paragraph', children: parseInlines(paraLines.join('\n'), true) });
	}

	return blocks;
}

type DelimChar = '*' | '_' | '~';

type Atom =
	| { kind: 'node'; node: MarkdownInline; depth: number }
	| { kind: 'delim'; char: DelimChar; count: number; orig: number; canOpen: boolean; canClose: boolean };

function inlineDepth(nodes: readonly MarkdownInline[]): number {
	let max = 0;
	for (const node of nodes) {
		if (node.kind === 'bold' || node.kind === 'italic' || node.kind === 'strike' || node.kind === 'link') {
			const d = 1 + inlineDepth(node.children);
			if (d > max) max = d;
		}
	}
	return max;
}

function isSpace(ch: string | undefined): boolean {
	return ch === undefined || /\s/.test(ch);
}

function isPunct(ch: string | undefined): boolean {
	return ch !== undefined && PUNCT.has(ch);
}

function trimBareUrl(url: string): string {
	let end = url.length;
	while (end > 0) {
		const last = url[end - 1]!;
		const body = url.slice(0, end);
		if (TRAILING_URL.has(last)) end--;
		else if (last === ')' && body.split('(').length < body.split(')').length) end--;
		else if (last === ']' && body.split('[').length < body.split(']').length) end--;
		else return body;
	}
	return '';
}

function readCodeSpan(text: string, start: number): { text: string; end: number } | null {
	let ticks = 0;
	while (start + ticks < text.length && text[start + ticks] === '`') ticks++;
	let i = start + ticks;
	while (i < text.length) {
		if (text[i] === '`') {
			let run = 0;
			while (i + run < text.length && text[i + run] === '`') run++;
			if (run === ticks) {
				let content = text.slice(start + ticks, i).replaceAll('\n', ' ');
				if (content.length >= 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim().length > 0) {
					content = content.slice(1, -1);
				}
				return { text: content, end: i + run };
			}
			i += run;
			continue;
		}
		i++;
	}
	return null;
}

function readMarkdownLink(text: string, start: number): { label: string; href: string; end: number } | null {
	let i = start + 1;
	while (i < text.length) {
		const ch = text[i]!;
		if (ch === '\n' || ch === '[') return null;
		if (ch === '`') {
			const code = readCodeSpan(text, i);
			if (code) {
				i = code.end;
				continue;
			}
		}
		if (ch === ']') break;
		i++;
	}
	if (i >= text.length || text[i] !== ']' || i === start + 1) return null;
	if (text[i + 1] !== '(') return null;

	const label = text.slice(start + 1, i);
	const urlStart = i + 2;
	const head = text.slice(urlStart, urlStart + 8).toLowerCase();
	if (!head.startsWith('http://') && !head.startsWith('https://')) return null;

	let j = urlStart;
	let parenDepth = 0;
	while (j < text.length) {
		const ch = text[j]!;
		if (isSpace(ch) || ch === '<' || ch === '>') return null;
		if (ch === '(') {
			parenDepth++;
		} else if (ch === ')') {
			if (parenDepth === 0) break;
			parenDepth--;
		}
		j++;
	}
	if (j >= text.length || text[j] !== ')') return null;
	const href = text.slice(urlStart, j);
	if (/^https?:\/\/$/i.test(href)) return null;
	return { label, href, end: j + 1 };
}

function readBareUrl(text: string, start: number): { label: string; href: string; end: number } | null {
	if (start > 0 && BARE_URL_BEFORE.test(text[start - 1]!)) return null;
	const head = text.slice(start, start + 8).toLowerCase();
	if (!head.startsWith('https://') && !head.startsWith('http://') && !head.startsWith('www.')) return null;
	let j = start;
	while (j < text.length) {
		const ch = text[j]!;
		if (isSpace(ch) || ch === '<' || ch === '>' || ch === '"' || ch === '`') break;
		j++;
	}
	const url = trimBareUrl(text.slice(start, j));
	if (!url || /^(?:https?:\/\/|www\.)$/i.test(url)) return null;
	const href = /^www\./i.test(url) ? `https://${url}` : url;
	return { label: url, href, end: start + url.length };
}

function flattenAtoms(atoms: readonly Atom[]): MarkdownInline[] {
	const out: MarkdownInline[] = [];
	for (const atom of atoms) {
		const node: MarkdownInline =
			atom.kind === 'node' ? atom.node : { kind: 'text', text: atom.char.repeat(atom.count) };
		const prev = out[out.length - 1];
		if (node.kind === 'text' && prev?.kind === 'text') {
			prev.text += node.text;
		} else {
			out.push(node);
		}
	}
	return out;
}

function parseInlines(text: string, allowLinks: boolean, depth = 0): MarkdownInline[] {
	const atoms: Atom[] = [];
	const pushText = (s: string) => {
		if (!s) return;
		const last = atoms[atoms.length - 1];
		if (last?.kind === 'node' && last.node.kind === 'text') {
			last.node.text += s;
		} else {
			atoms.push({ kind: 'node', node: { kind: 'text', text: s }, depth: 0 });
		}
	};

	let i = 0;
	while (i < text.length) {
		const ch = text[i]!;

		if (ch === '\n') {
			atoms.push({ kind: 'node', node: { kind: 'break' }, depth: 0 });
			i++;
			continue;
		}

		if (ch === '\\' && i + 1 < text.length && ESCAPABLE.has(text[i + 1]!)) {
			pushText(text[i + 1]!);
			i += 2;
			continue;
		}

		if (ch === '`') {
			const span = readCodeSpan(text, i);
			if (span) {
				atoms.push({ kind: 'node', node: { kind: 'code', text: span.text }, depth: 0 });
				i = span.end;
				continue;
			}
			let ticks = 0;
			while (i + ticks < text.length && text[i + ticks] === '`') ticks++;
			pushText(text.slice(i, i + ticks));
			i += ticks;
			continue;
		}

		if (allowLinks && ch === '[') {
			const link = readMarkdownLink(text, i);
			if (link) {
				const children = parseInlines(link.label, false, depth + 1);
				atoms.push({
					kind: 'node',
					node: { kind: 'link', href: link.href, children },
					depth: 1 + inlineDepth(children),
				});
				i = link.end;
				continue;
			}
		}

		if (allowLinks && (ch === 'h' || ch === 'H' || ch === 'w' || ch === 'W')) {
			const bare = readBareUrl(text, i);
			if (bare) {
				atoms.push({
					kind: 'node',
					node: { kind: 'link', href: bare.href, children: [{ kind: 'text', text: bare.label }] },
					depth: 1,
				});
				i = bare.end;
				continue;
			}
		}

		if (ch === '*' || ch === '_' || ch === '~') {
			let run = 0;
			while (i + run < text.length && text[i + run] === ch) run++;
			if (ch === '~' && run !== 2) {
				pushText(text.slice(i, i + run));
				i += run;
				continue;
			}
			const before = i > 0 ? text[i - 1] : undefined;
			const after = i + run < text.length ? text[i + run] : undefined;
			const leftFlanking = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
			const rightFlanking = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
			const canOpen = ch === '_' ? leftFlanking && (!rightFlanking || isPunct(before)) : leftFlanking;
			const canClose = ch === '_' ? rightFlanking && (!leftFlanking || isPunct(after)) : rightFlanking;
			if (!canOpen && !canClose) {
				pushText(text.slice(i, i + run));
			} else {
				atoms.push({ kind: 'delim', char: ch, count: run, orig: run, canOpen, canClose });
			}
			i += run;
			continue;
		}

		pushText(ch);
		i++;
	}

	const limit = MAX_DEPTH - depth;
	if (limit <= 0) return flattenAtoms(atoms);

	let closerIdx = 0;
	while (closerIdx < atoms.length) {
		const closer = atoms[closerIdx]!;
		if (closer.kind !== 'delim' || !closer.canClose) {
			closerIdx++;
			continue;
		}
		let openerIdx = -1;
		let innerDepth = 0;
		for (let j = closerIdx - 1; j >= 0; j--) {
			const cand = atoms[j]!;
			if (cand.kind === 'node') {
				if (cand.depth > innerDepth) innerDepth = cand.depth;
				if (innerDepth >= limit) break;
				continue;
			}
			if (!cand.canOpen || cand.char !== closer.char) continue;
			if (closer.char === '~' && (cand.count !== 2 || closer.count !== 2)) continue;
			if ((cand.canClose || closer.canOpen) && closer.orig % 3 !== 0 && (cand.orig + closer.orig) % 3 === 0) {
				continue;
			}
			if (j + 1 === closerIdx) continue;
			openerIdx = j;
			break;
		}
		if (openerIdx === -1) {
			closerIdx++;
			continue;
		}
		const opener = atoms[openerIdx] as Extract<Atom, { kind: 'delim' }>;
		const use = closer.char === '~' ? 2 : opener.count >= 2 && closer.count >= 2 ? 2 : 1;
		const kind: 'bold' | 'italic' | 'strike' = closer.char === '~' ? 'strike' : use === 2 ? 'bold' : 'italic';
		const inner = flattenAtoms(atoms.slice(openerIdx + 1, closerIdx));
		const wrapped: Atom = { kind: 'node', node: { kind, children: inner }, depth: innerDepth + 1 };

		opener.count -= use;
		closer.count -= use;
		const keepOpener = opener.count > 0;
		const keepCloser = closer.count > 0;
		const start = keepOpener ? openerIdx + 1 : openerIdx;
		const deleteCount = (keepCloser ? closerIdx : closerIdx + 1) - start;
		atoms.splice(start, deleteCount, wrapped);
		closerIdx = start + 1;
	}

	return flattenAtoms(atoms);
}

/** Parses Markdown comment text into block and inline nodes for display. */
export function parseMarkdown(text: string): MarkdownBlock[] {
	const normalized = text.replaceAll(/\r\n?/g, '\n');
	return parseBlocks(normalized.split('\n'), 0);
}
