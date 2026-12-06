import { expect } from 'bun:test';
import * as markdown from './markdown.ts';
import type { MarkdownBlock, MarkdownInline } from './markdown.ts';
import { describe, recorded, test } from './vectors/record.ts';

const parseMarkdown = recorded('markdown', markdown.parseMarkdown);

function showInline(node: MarkdownInline): string {
	switch (node.kind) {
		case 'text':
			return node.text;
		case 'break':
			return '\\n';
		case 'code':
			return `\`${node.text}\``;
		case 'bold':
			return `<b>${node.children.map(showInline).join('')}</b>`;
		case 'italic':
			return `<i>${node.children.map(showInline).join('')}</i>`;
		case 'strike':
			return `<s>${node.children.map(showInline).join('')}</s>`;
		case 'link':
			return `<a href="${node.href}">${node.children.map(showInline).join('')}</a>`;
	}
}

function showBlocks(blocks: readonly MarkdownBlock[]): string {
	return blocks
		.map(block => {
			switch (block.kind) {
				case 'paragraph':
					return `p(${block.children.map(showInline).join('')})`;
				case 'heading':
					return `h${block.level}(${block.children.map(showInline).join('')})`;
				case 'list':
					return `${block.ordered ? `ol[${block.start}]` : 'ul'}(${block.items.map(showBlocks).join('; ')})`;
				case 'blockquote':
					return `quote(${showBlocks(block.blocks)})`;
				case 'code':
					return `code[${block.language ?? ''}](${block.text})`;
				case 'rule':
					return 'hr';
			}
		})
		.join(' | ');
}

function maxInlineDepth(nodes: readonly MarkdownInline[]): number {
	let max = 0;
	for (const node of nodes) {
		if (node.kind === 'bold' || node.kind === 'italic' || node.kind === 'strike' || node.kind === 'link') {
			const d = 1 + maxInlineDepth(node.children);
			if (d > max) max = d;
		}
	}
	return max;
}

describe('parseMarkdown', () => {
	test('blank input produces no blocks', () => {
		expect(parseMarkdown('')).toEqual([]);
		expect(parseMarkdown('   \n\t\n  ')).toEqual([]);
	});

	test('single newlines inside a paragraph become line breaks and blank lines split paragraphs', () => {
		expect(showBlocks(parseMarkdown('Line one\nLine two\r\n\r\nSecond paragraph'))).toBe(
			'p(Line one\\nLine two) | p(Second paragraph)',
		);
	});

	test('headings require whitespace after hashes and cap at level three', () => {
		expect(showBlocks(parseMarkdown('# Top\n## Mid ##\n### Sub\n##### Deep\n#work #123\n##   '))).toBe(
			'h1(Top) | h2(Mid) | h3(Sub) | h3(Deep) | p(#work #123\\n##   )',
		);
	});

	test('unordered and ordered lists group items, support nested lists, and keep loose lists together', () => {
		expect(showBlocks(parseMarkdown('- First\n  - Nested a\n  - Nested b\n* Second\n+ Third'))).toBe(
			'ul(p(First) | ul(p(Nested a); p(Nested b)); p(Second); p(Third))',
		);
		expect(showBlocks(parseMarkdown('3. Third\n\n4. Fourth'))).toBe('ol[3](p(Third); p(Fourth))');
		expect(showBlocks(parseMarkdown('In\n2026. We launched\n\nSteps:\n1. First\n2. Second'))).toBe(
			'p(In\\n2026. We launched) | p(Steps:) | ol[1](p(First); p(Second))',
		);
	});

	test('blockquotes parse nested blocks and standalone markers stay text', () => {
		expect(showBlocks(parseMarkdown('> Quoted **text**\n>\n> - Item\n\n>'))).toBe(
			'quote(p(Quoted <b>text</b>) | ul(p(Item))) | p(>)',
		);
	});

	test('fenced code blocks keep raw text without inline formatting or links', () => {
		const input = 'Before\n```ts\nconst url = "https://example.com";\n// **not bold**\n```\nAfter';
		expect(showBlocks(parseMarkdown(input))).toBe(
			'p(Before) | code[ts](const url = "https://example.com";\n// **not bold**) | p(After)',
		);
		expect(showBlocks(parseMarkdown('```inline```'))).toBe('p(`inline`)');
		expect(showBlocks(parseMarkdown('```\nunclosed'))).toBe('code[](unclosed)');
		expect(showBlocks(parseMarkdown('- Example\n  ```js\n  const x = 1;\n  ```'))).toBe(
			'ul(p(Example) | code[js](const x = 1;))',
		);
	});

	test('horizontal rules separate blocks without colliding with bullet lists', () => {
		expect(showBlocks(parseMarkdown('Above\n---\nBelow\n- - -\nEnd'))).toBe('p(Above) | hr | p(Below) | hr | p(End)');
	});

	test('bold, italic, bold italic, and strikethrough handle punctuation and nesting', () => {
		expect(
			showBlocks(
				parseMarkdown(
					'**Hourly timeline (recommended):** *italic* and _also_ and __bold__ and ***both*** and ~~struck~~ and **outer *inner* end**',
				),
			),
		).toBe(
			'p(<b>Hourly timeline (recommended):</b> <i>italic</i> and <i>also</i> and <b>bold</b> and <i><b>both</b></i> and <s>struck</s> and <b>outer <i>inner</i> end</b>)',
		);
		expect(showBlocks(parseMarkdown('***bold** and italic* / ***italic* and bold** / *unclosed *ok*'))).toBe(
			'p(<i><b>bold</b> and italic</i> / <b><i>italic</i> and bold</b> / *unclosed <i>ok</i>)',
		);
		expect(showBlocks(parseMarkdown('**🎉 Ship it!** and “_quoted_” and ~~https://a.com~~'))).toBe(
			'p(<b>🎉 Ship it!</b> and “<i>quoted</i>” and <s><a href="https://a.com">https://a.com</a></s>)',
		);
	});

	test('snake_case identifiers, spaced asterisks, and single tildes stay literal text', () => {
		expect(showBlocks(parseMarkdown('Check public_registration, OWNER_USER_ID, 2 * 3 * 4, and ~30 min'))).toBe(
			'p(Check public_registration, OWNER_USER_ID, 2 * 3 * 4, and ~30 min)',
		);
	});

	test('inline code preserves literal markers, links, and multi-backtick spans', () => {
		expect(showBlocks(parseMarkdown('Use `**bold**` and `` `https://example.com` `` and `unclosed'))).toBe(
			'p(Use `**bold**` and ``https://example.com`` and `unclosed)',
		);
		expect(showBlocks(parseMarkdown('**foo `bar**` baz**'))).toBe('p(<b>foo `bar**` baz</b>)');
	});

	test('backslash escapes prevent formatting while keeping ordinary backslashes', () => {
		expect(showBlocks(parseMarkdown('\\*literal\\* and \\`code\\` and C:\\Users\\stefan'))).toBe(
			'p(*literal* and `code` and C:\\Users\\stefan)',
		);
	});

	test('links follow web-only rules, trim bare punctuation, and allow formatted labels', () => {
		expect(
			showBlocks(
				parseMarkdown(
					'See [**docs** `v2`](https://example.com/a_(b)), www.site.com/path., **https://a.com/x_y**, and [task](https://procrastimate.stf.lol/inbox?task=dc6e909b-fe1a-4c00-b59d-65b2802962e4).',
				),
			),
		).toBe(
			'p(See <a href="https://example.com/a_(b)"><b>docs</b> `v2`</a>, <a href="https://www.site.com/path">www.site.com/path</a>., <b><a href="https://a.com/x_y">https://a.com/x_y</a></b>, and <a href="https://procrastimate.stf.lol/inbox?task=dc6e909b-fe1a-4c00-b59d-65b2802962e4">task</a>.)',
		);
		expect(
			showBlocks(parseMarkdown('Ignore example.com, me@www.site.com, [app](todoist://x), [bad](javascript:alert(1))')),
		).toBe('p(Ignore example.com, me@www.site.com, [app](todoist://x), [bad](javascript:alert(1)))');
	});

	test('renders a multi-paragraph bulleted agent comment with bold lead-ins and inline code', () => {
		const botly = [
			"Do you want to build a Calendar view for web and iOS (in the sidebar, Browse, and pinnable tabs) from aerelia's request, or park it? Tasks currently store only a due date and optional time, with no durations (time spans come from linking a task to a calendar event or place).",
			'',
			'- **Hourly timeline with fixed slots (recommended if building):** Day and week hourly grid where timed tasks appear as fixed-length blocks (e.g. 30 min) and untimed tasks sit at the top. Dragging changes due date and time without adding durations to tasks.',
			'- **Full time-blocking with durations:** Same day and week hourly grid, plus a new synced duration on tasks so blocks can be resized. Reverses the no-durations decision and adds duration controls across web and iOS.',
			'- **Day-level calendar only:** Month and week grid with no hourly timeline. Drag tasks between days to reschedule, without scheduling specific time slots.',
			'- **Skip for now:** Mark as `idea` or close it instead of building a new view.',
			'',
			"If you pick an hourly timeline, should iOS also show Apple Calendar events read-only behind tasks so you can schedule around meetings (web can't read Apple Calendar, so it would show tasks only), or show ProcrastiMate tasks only on both?",
		].join('\n');

		const blocks = parseMarkdown(botly);
		expect(blocks.map(b => b.kind)).toEqual(['paragraph', 'list', 'paragraph']);
		const list = blocks[1]!;
		expect(list.kind).toBe('list');
		if (list.kind === 'list') {
			expect(list.ordered).toBe(false);
			expect(list.items).toHaveLength(4);
			expect(showBlocks(list.items[0]!)).toMatch(
				/^p\(<b>Hourly timeline with fixed slots \(recommended if building\):<\/b> Day/,
			);
			expect(showBlocks(list.items[3]!)).toBe(
				'p(<b>Skip for now:</b> Mark as `idea` or close it instead of building a new view.)',
			);
		}
		expect(markdown.markdownBlockSchema.array().parse(blocks)).toEqual(blocks);
	});

	test('caps inline emphasis nesting and leaves excess delimiters as literal text', () => {
		const capped = parseMarkdown(`${'*'.repeat(20)}x${'*'.repeat(20)}`);
		expect(showBlocks(capped)).toBe('p(****<b><b><b><b><b><b><b><b>x</b></b></b></b></b></b></b></b>****)');

		const inLink = parseMarkdown(`**[${'*'.repeat(18)}x${'*'.repeat(18)}](https://a.com)**`);
		expect(showBlocks(inLink)).toBe(
			'p(**<a href="https://a.com">****<b><b><b><b><b><b><b>x</b></b></b></b></b></b></b>****</a>**)',
		);

		// Stress input kept off the vector file so it stays compact while proving no unbounded recursion.
		const huge = markdown.parseMarkdown(`${'*'.repeat(10_000)}x${'*'.repeat(10_000)}`);
		expect(huge).toHaveLength(1);
		expect(huge[0]!.kind).toBe('paragraph');
		if (huge[0]!.kind === 'paragraph') {
			expect(maxInlineDepth(huge[0]!.children)).toBe(8);
		}
	});
});
