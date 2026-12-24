/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Превращение ответа Granite Docling (DocLang) в обычный Markdown.
 *
 * Модель отдаёт страницу XML-подобными тегами: блоки текста, таблицы по ячейкам, списки и
 * координаты рамки `<location value="…"/>`. Человеку и модели нужен текст, а таблицы — таблицами:
 * иначе строки склеиваются в одну и смысл теряется.
 *
 * Модуль чистый: никакого ввода-вывода, только строки. Секции CDATA раскрываются до разбора тегов
 * и прячутся за метками: код в них может содержать `<`, и разбор принял бы его за тег.
 */

/** Предел длины готового текста страницы. */
export const DOCLANG_MAX_CHARS = 200_000;

export interface DoclangMarkdown {
	readonly markdown: string;
	readonly tables: number;
	readonly truncated: boolean;
}

interface ProtectedText {
	readonly text: string;
	readonly parts: readonly string[];
}

interface ParsedTag {
	readonly name: string;
	readonly attrs: string;
	readonly closing: boolean;
	readonly selfClosing: boolean;
}

type BlockKind = 'none' | 'paragraph' | 'heading' | 'list_item' | 'formula' | 'code' | 'picture';

const PARAGRAPH_TAGS = new Set(['page_header', 'page_footer', 'text', 'caption']);
const IGNORED_TAGS = new Set(['location', 'layer', 'ched', 'fcel', 'ecel', 'doclang', 'table']);

const TAG_RE = /<[^>]*>/g;
const CDATA_RE = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
const TABLE_RE = /<table(?:\s[^>]*)?>([\s\S]*?)<\/table>/gi;
const CDATA_PLACEHOLDER_RE = /\u0000CDATA(\d+)\u0000/g;

/** Секции CDATA убираются из разбора целиком: их содержимое вернётся как есть. */
function protectCdata(input: string): ProtectedText {
	const parts: string[] = [];
	const text = input.replace(CDATA_RE, (_match, content: string) => {
		const index = parts.length;
		parts.push(content);
		return `\u0000CDATA${index}\u0000`;
	});
	return { text, parts };
}

function restoreCdata(input: string, parts: readonly string[]): string {
	return input.replace(CDATA_PLACEHOLDER_RE, (_match, index: string) => parts[Number(index)] ?? '');
}

/** Раскрытие сущностей XML. Незнакомая сущность остаётся как есть. */
function decodeEntities(input: string): string {
	return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, body: string) => {
		if (body.startsWith('#x') || body.startsWith('#X')) {
			const code = Number.parseInt(body.slice(2), 16);
			return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match;
		}
		if (body.startsWith('#')) {
			const code = Number.parseInt(body.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match;
		}
		switch (body) {
			case 'lt': return '<';
			case 'gt': return '>';
			case 'amp': return '&';
			case 'quot': return '"';
			case 'apos': return '\'';
			default: return match;
		}
	});
}

function parseTag(raw: string): ParsedTag | undefined {
	const match = /^<\s*(\/?)\s*([A-Za-z][\w:.-]*)([\s\S]*?)\s*>$/.exec(raw);
	if (!match) {
		return undefined;
	}
	const closing = match[1] === '/';
	const name = match[2].toLowerCase();
	let attrs = match[3] ?? '';
	let selfClosing = false;
	if (!closing && /\/\s*$/.test(attrs)) {
		selfClosing = true;
		attrs = attrs.replace(/\/\s*$/, '');
	}
	return { name, attrs, closing, selfClosing };
}

function headingLevelOf(name: string, attrs: string): number {
	const named = /^section_header_level_(\d+)$/.exec(name);
	const raw = named ? Number(named[1]) : Number(/level\s*=\s*["']?(\d+)/i.exec(attrs)?.[1] ?? 1);
	return Math.min(6, Math.max(1, Number.isFinite(raw) ? raw : 1));
}

/** Ячейка таблицы: сущности раскрыты, пробелы сжаты, вертикальная черта экранирована. */
function tableCell(raw: string, parts: readonly string[]): string {
	return restoreCdata(decodeEntities(raw), parts)
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/\|/g, '\\|');
}

/** Разбор `<table>…</table>`: первая непустая строка — заголовок Markdown-таблицы. */
function renderTable(inner: string, parts: readonly string[]): string | undefined {
	const rows: string[][] = [];
	let cells: string[] = [];
	let cellOpen = false;
	let cellText = '';

	const pushCell = () => {
		cells.push(tableCell(cellText, parts));
		cellText = '';
	};

	let lastIndex = 0;
	TAG_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = TAG_RE.exec(inner)) !== null) {
		if (cellOpen && match.index > lastIndex) {
			cellText += inner.slice(lastIndex, match.index);
		}
		lastIndex = match.index + match[0].length;
		const tag = parseTag(match[0]);
		if (!tag || tag.closing) {
			continue;
		}
		if (tag.name === 'ched' || tag.name === 'fcel' || tag.name === 'ecel') {
			if (cellOpen) {
				pushCell();
			}
			cellOpen = true;
			cellText = '';
			continue;
		}
		if (tag.name === 'nl') {
			if (cellOpen) {
				pushCell();
				cellOpen = false;
			}
			if (cells.length > 0) {
				rows.push(cells);
				cells = [];
			}
		}
	}
	if (cellOpen && inner.length > lastIndex) {
		cellText += inner.slice(lastIndex);
	}
	if (cellOpen) {
		pushCell();
	}
	if (cells.length > 0) {
		rows.push(cells);
	}

	const filled = rows.filter(row => row.some(cell => cell.trim().length > 0));
	if (filled.length === 0) {
		return undefined;
	}
	const columns = Math.max(1, ...filled.map(row => row.length));
	const pad = (row: readonly string[]): string[] => {
		const next = row.slice();
		while (next.length < columns) {
			next.push('');
		}
		return next;
	};
	const line = (row: readonly string[]): string => `|${pad(row).map(cell => ` ${cell} `).join('|')}|`;
	const header = filled[0];
	const out = [line(header), line(new Array(columns).fill('---'))];
	for (const row of filled.slice(1)) {
		out.push(line(row));
	}
	return out.join('\n');
}

function processDocumentSegment(segment: string, cdataParts: readonly string[], blocks: string[]): void {
	let kind: BlockKind = 'none';
	let level = 1;
	let parts: string[] = [];
	let inList = false;
	let listItems: string[] = [];
	let skipUntil: string | undefined;

	// Состояние меняют и `start`, и `flush`; функция не даёт компилятору сузить тип `kind` по старым веткам.
	const kindIs = (target: BlockKind): boolean => kind === target;

	const finishText = (raw: string, preserveWhitespace: boolean): string => {
		if (preserveWhitespace) {
			return restoreCdata(raw.trim(), cdataParts).trim();
		}
		const normalized = raw.replace(/\s+/g, ' ').trim();
		return restoreCdata(normalized, cdataParts).trim();
	};

	const flush = (): void => {
		if (kind === 'none') {
			return;
		}
		const currentKind = kind;
		const currentLevel = level;
		const text = finishText(parts.join(''), currentKind === 'code');
		kind = 'none';
		level = 1;
		parts = [];
		if (!text) {
			return;
		}
		if (currentKind === 'list_item') {
			if (inList) {
				listItems.push(text);
			} else {
				blocks.push(`- ${text}`);
			}
			return;
		}
		switch (currentKind) {
			case 'paragraph':
				blocks.push(text);
				break;
			case 'heading':
				blocks.push(`${'#'.repeat(currentLevel)} ${text}`);
				break;
			case 'formula':
				blocks.push(`$$\n${text}\n$$`);
				break;
			case 'code':
				blocks.push('```\n' + text + '\n```');
				break;
			case 'picture':
				blocks.push(text);
				break;
		}
	};

	const start = (next: BlockKind, nextLevel = 1): void => {
		flush();
		kind = next;
		level = nextLevel;
		parts = [];
	};

	const closeList = (): void => {
		flush();
		if (listItems.length > 0) {
			blocks.push(listItems.map(item => `- ${item}`).join('\n'));
			listItems = [];
		}
		inList = false;
	};

	let lastIndex = 0;
	TAG_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = TAG_RE.exec(segment)) !== null) {
		if (match.index > lastIndex) {
			const rawText = segment.slice(lastIndex, match.index);
			if (!skipUntil && rawText.length > 0) {
				if (kind === 'none' && rawText.trim().length > 0) {
					kind = inList ? 'list_item' : 'paragraph';
					level = 1;
					parts = [];
				}
				if (kind !== 'none') {
					parts.push(decodeEntities(rawText));
				}
			}
		}
		lastIndex = match.index + match[0].length;
		const tag = parseTag(match[0]);
		if (!tag) {
			continue;
		}
		if (skipUntil) {
			if (tag.closing && tag.name === skipUntil) {
				skipUntil = undefined;
			}
			continue;
		}
		const name = tag.name;
		if (name === 'marker') {
			if (!tag.closing && !tag.selfClosing) {
				skipUntil = 'marker';
			}
			continue;
		}
		if (name === 'ldiv') {
			if (!tag.closing) {
				start('list_item');
			}
			continue;
		}
		if (name === 'list') {
			if (tag.closing) {
				closeList();
			} else if (!tag.selfClosing) {
				flush();
				inList = true;
				listItems = [];
			}
			continue;
		}
		if (name === 'list_item') {
			if (tag.closing) {
				if (kind === 'list_item') {
					flush();
				}
			} else {
				start('list_item');
			}
			continue;
		}
		if (name === 'heading' || /^section_header_level_\d+$/.test(name)) {
			if (tag.closing) {
				if (kindIs('heading')) {
					flush();
				}
			} else if (!tag.selfClosing) {
				start('heading', headingLevelOf(name, tag.attrs));
			}
			continue;
		}
		if (PARAGRAPH_TAGS.has(name)) {
			if (tag.closing) {
				if (kind === 'paragraph') {
					flush();
				}
			} else if (!tag.selfClosing) {
				if (!(name === 'caption' && kindIs('picture'))) {
					start('paragraph');
				}
			}
			continue;
		}
		if (name === 'formula' || name === 'code' || name === 'picture') {
			const next: BlockKind = name === 'formula' ? 'formula' : name === 'code' ? 'code' : 'picture';
			if (tag.closing) {
				if (kindIs(next)) {
					flush();
				}
			} else if (!tag.selfClosing) {
				start(next);
			}
			continue;
		}
		if (name === 'nl') {
			flush();
			continue;
		}
		if (IGNORED_TAGS.has(name)) {
			continue;
		}
		// Остальные теги разметки не меняют блок: их текст остаётся содержимым.
	}

	if (segment.length > lastIndex && !skipUntil) {
		const rawText = segment.slice(lastIndex);
		if (kind === 'none' && rawText.trim().length > 0) {
			kind = inList ? 'list_item' : 'paragraph';
			level = 1;
			parts = [];
		}
		if (kind !== 'none') {
			parts.push(decodeEntities(rawText));
		}
	}
	flush();
	if (inList) {
		closeList();
	}
}

/**
 * Строки кода, выданные без тега `<code>`.
 *
 * Компактная модель (500M) помечает код не тегом, а отдельным блоком `<text>` на каждую строку — с координатами.
 * Признаки ряда: строки идут вплотную (просвет меньше половины высоты строки), выровнены по левому краю, каждая —
 * одна строка текста, и ряда не меньше трёх. Абзацы так не выглядят: между ними просвет, и многострочный абзац
 * приходит одним блоком с переносами внутри.
 */
const TEXT_BLOCK_RE = /<text\s*>([\s\S]*?)<\/text>/gi;
const LOCATION_VALUES_RE = /<location\s+value="(\d+)"\s*\/>/gi;
const CODE_RUN_MIN_LINES = 3;
const CODE_LINE_MAX_CHARS = 240;
const CODE_RUN_MAX_GAP_RATIO = 0.5;
const CODE_RUN_MAX_INDENT = 12;

interface TextLineBlock {
	readonly start: number;
	readonly end: number;
	readonly content: string;
	readonly x0: number;
	readonly y0: number;
	readonly y1: number;
}

function mergeCodeRuns(segment: string): string {
	const lines: TextLineBlock[] = [];
	TEXT_BLOCK_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = TEXT_BLOCK_RE.exec(segment)) !== null) {
		const values: number[] = [];
		const content = match[1].replace(LOCATION_VALUES_RE, (_whole, value: string) => {
			if (values.length < 4) {
				values.push(Number(value));
			}
			return '';
		}).trim();
		const whole = match[0];
		lines.push({
			start: match.index,
			end: match.index + whole.length,
			content,
			x0: values[0] ?? 0,
			y0: values[1] ?? 0,
			y1: values[3] ?? 0,
		});
	}
	LOCATION_VALUES_RE.lastIndex = 0;

	const isCodeLine = (line: TextLineBlock): boolean => line.content.length > 0 && line.content.length <= CODE_LINE_MAX_CHARS && !line.content.includes('\n');
	const adjacent = (previous: TextLineBlock, next: TextLineBlock): boolean => {
		// Между блоками нет ничего, кроме пробелов: ряд не разрывается другими элементами
		if (segment.slice(previous.end, next.start).trim().length > 0) {
			return false;
		}
		const height = Math.max(1, previous.y1 - previous.y0);
		return next.y0 - previous.y1 <= CODE_RUN_MAX_GAP_RATIO * height && Math.abs(next.x0 - previous.x0) <= CODE_RUN_MAX_INDENT;
	};

	const runs: TextLineBlock[][] = [];
	let run: TextLineBlock[] = [];
	for (const line of lines) {
		if (run.length > 0 && !(isCodeLine(run[run.length - 1]) && isCodeLine(line) && adjacent(run[run.length - 1], line))) {
			runs.push(run);
			run = [];
		}
		run.push(line);
	}
	if (run.length > 0) {
		runs.push(run);
	}

	let out = '';
	let cursor = 0;
	for (const items of runs) {
		if (items.length < CODE_RUN_MIN_LINES) {
			continue;
		}
		const first = items[0];
		const last = items[items.length - 1];
		out += segment.slice(cursor, first.start);
		out += `<code>${items.map(item => item.content).join('\n')}</code>`;
		cursor = last.end;
	}
	return out + segment.slice(cursor);
}

export function doclangToMarkdown(text: string): DoclangMarkdown {
	const { text: protectedText, parts } = protectCdata(text);
	const withCodeRuns = mergeCodeRuns(protectedText);
	// Координаты и служебный слой — не текст страницы.
	const cleaned = withCodeRuns
		.replace(/<location\b[^>]*\/?>/gi, '')
		.replace(/<layer\b[^>]*\/?>/gi, '');

	const blocks: string[] = [];
	let tables = 0;
	let lastIndex = 0;
	TABLE_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = TABLE_RE.exec(cleaned)) !== null) {
		if (match.index > lastIndex) {
			processDocumentSegment(cleaned.slice(lastIndex, match.index), parts, blocks);
		}
		lastIndex = match.index + match[0].length;
		const table = renderTable(match[1], parts);
		if (table) {
			tables++;
			blocks.push(table);
		}
	}
	if (lastIndex < cleaned.length) {
		processDocumentSegment(cleaned.slice(lastIndex), parts, blocks);
	}

	let markdown = blocks.join('\n\n').trim();
	let truncated = false;
	if (markdown.length > DOCLANG_MAX_CHARS) {
		truncated = true;
		const note = `\n\n[вывод обрезан по лимиту ${DOCLANG_MAX_CHARS} знаков]`;
		const keep = Math.max(0, DOCLANG_MAX_CHARS - note.length);
		let cut = markdown.slice(0, keep);
		const lastCode = cut.charCodeAt(cut.length - 1);
		if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
			cut = cut.slice(0, -1);
		}
		markdown = cut + note;
	}
	return { markdown, tables, truncated };
}
