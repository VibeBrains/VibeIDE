/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Текст и таблицы из офисных документов (docx/xlsx/pptx) без сети, Node API и новых зависимостей.
 *
 * WHY свой разбор: офисный файл — это zip с XML внутри, а в рендерере нет zip-библиотеки. Здесь
 * живёт минимальный читатель центрального каталога (STORE и DEFLATE через браузерный
 * `DecompressionStream('deflate-raw')`) и разбор XML через `DOMParser` с `application/xml`.
 * Если `DOMParser` недоступен (например, в node-тестах), используется небольшой встроенный
 * XML-парсер — результат тот же, ошибка разбора тоже честная.
 *
 * Ограничения форматов: шифрованные файлы, zip64 и многотомные архивы не поддерживаются и дают
 * явную ошибку. Размер распакованной XML-части и итоговый текст ограничены; превышение обрезает
 * вывод с пометкой в конце. Ничего не исполняется и наружу не отправляется.
 */

export type OfficeDocumentKind = 'docx' | 'xlsx' | 'pptx';

export type OfficeDocumentTextResult =
	| { text: string; truncated: boolean; sheets?: string[]; slides?: number }
	| { error: string };

/** Потолок распакованного XML одной части */
export const OFFICE_XML_PART_LIMIT_BYTES = 8 * 1024 * 1024;
/** Потолок итогового текста документа */
export const OFFICE_TEXT_LIMIT_CHARS = 200_000;

const MAX_SHEET_ROWS = 5000;
const MAX_SHEET_COLUMNS = 256;
const MAX_ZIP_ENTRIES = 20_000;

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;

const TRUNCATION_MARK = 'Документ обрезан:';

class OfficeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'OfficeError';
	}
}

// ---------------------------------------------------------------------------
// Минимальный читатель zip: EOCD → центральный каталог → локальный заголовок
// ---------------------------------------------------------------------------

interface ZipEntry {
	readonly name: string;
	readonly flags: number;
	readonly method: number;
	readonly compressedSize: number;
	readonly uncompressedSize: number;
	readonly localHeaderOffset: number;
}

interface ZipArchive {
	readonly bytes: Uint8Array;
	readonly entries: Map<string, ZipEntry>;
}

const u16 = (view: DataView, offset: number): number => view.getUint16(offset, true);
const u32 = (view: DataView, offset: number): number => view.getUint32(offset, true);

function findEocd(bytes: Uint8Array, view: DataView): number {
	const min = Math.max(0, bytes.length - 22 - 0xFFFF);
	for (let pos = bytes.length - 22; pos >= min; pos--) {
		if (u32(view, pos) === ZIP_EOCD_SIG && pos + 22 + u16(view, pos + 20) === bytes.length) {
			return pos;
		}
	}
	throw new OfficeError('файл не является zip-архивом: не найден центральный каталог');
}

function readZipArchive(bytes: Uint8Array): ZipArchive {
	if (bytes.length < 22) {
		throw new OfficeError('файл не является zip-архивом: слишком мало данных');
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const eocd = findEocd(bytes, view);

	const diskNumber = u16(view, eocd + 4);
	const cdDisk = u16(view, eocd + 6);
	const entriesOnDisk = u16(view, eocd + 8);
	const totalEntries = u16(view, eocd + 10);
	const cdSize = u32(view, eocd + 12);
	const cdOffset = u32(view, eocd + 16);

	if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
		throw new OfficeError('многотомные zip-архивы не поддерживаются');
	}
	if (totalEntries === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
		throw new OfficeError('zip64 не поддерживается');
	}
	if (cdOffset + cdSize > bytes.length) {
		throw new OfficeError('zip-архив повреждён: центральный каталог за пределами файла');
	}
	if (totalEntries > MAX_ZIP_ENTRIES) {
		throw new OfficeError('в zip-архиве слишком много записей');
	}

	const decoder = new TextDecoder('utf-8');
	const entries = new Map<string, ZipEntry>();
	let cursor = cdOffset;
	for (let i = 0; i < totalEntries; i++) {
		if (cursor + 46 > bytes.length || u32(view, cursor) !== ZIP_CENTRAL_SIG) {
			throw new OfficeError('zip-архив повреждён: неверный центральный каталог');
		}
		const flags = u16(view, cursor + 8);
		const method = u16(view, cursor + 10);
		const compressedSize = u32(view, cursor + 20);
		const uncompressedSize = u32(view, cursor + 24);
		const nameLen = u16(view, cursor + 28);
		const extraLen = u16(view, cursor + 30);
		const commentLen = u16(view, cursor + 32);
		const diskStart = u16(view, cursor + 34);
		const localHeaderOffset = u32(view, cursor + 42);
		const next = cursor + 46 + nameLen + extraLen + commentLen;
		if (next > bytes.length) {
			throw new OfficeError('zip-архив повреждён: запись каталога обрезана');
		}
		if ((flags & 0x0001) !== 0) {
			throw new OfficeError('зашифрованные офисные документы не поддерживаются');
		}
		if (method !== 0 && method !== 8) {
			throw new OfficeError('метод сжатия zip не поддерживается: ожидаются STORE или DEFLATE');
		}
		if (compressedSize === 0xFFFFFFFF || uncompressedSize === 0xFFFFFFFF || localHeaderOffset === 0xFFFFFFFF) {
			throw new OfficeError('zip64 не поддерживается');
		}
		if (diskStart !== 0) {
			throw new OfficeError('многотомные zip-архивы не поддерживаются');
		}
		const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
		if (!entries.has(name)) {
			entries.set(name, { name, flags, method, compressedSize, uncompressedSize, localHeaderOffset });
		}
		cursor = next;
	}
	return { bytes, entries };
}

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
	const result = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		result.set(chunk, offset);
		offset += chunk.length;
	}
	return result;
}

async function inflateRaw(data: Uint8Array, maxBytes: number, entryName: string): Promise<{ bytes: Uint8Array; truncated: boolean }> {
	const ctor = (globalThis as { DecompressionStream?: typeof DecompressionStream }).DecompressionStream;
	if (typeof ctor !== 'function') {
		throw new OfficeError('распаковка DEFLATE недоступна: среда не поддерживает DecompressionStream');
	}
	const copy = new Uint8Array(data);
	let reader: ReadableStreamDefaultReader<Uint8Array>;
	try {
		const stream = new Blob([copy]).stream().pipeThrough(new ctor('deflate-raw'));
		reader = stream.getReader();
	} catch {
		throw new OfficeError(`не удалось распаковать часть ${entryName}: данные повреждены`);
	}
	const chunks: Uint8Array[] = [];
	let total = 0;
	let truncated = false;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			if (!value || value.length === 0) {
				continue;
			}
			const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
			if (total + chunk.length > maxBytes) {
				chunks.push(chunk.subarray(0, maxBytes - total));
				total = maxBytes;
				truncated = true;
				try {
					await reader.cancel();
				} catch {
					// поток уже закрыт
				}
				break;
			}
			chunks.push(chunk);
			total += chunk.length;
		}
	} catch {
		throw new OfficeError(`не удалось распаковать часть ${entryName}: данные повреждены`);
	}
	return { bytes: concatChunks(chunks, total), truncated };
}

async function readEntryData(zip: ZipArchive, entry: ZipEntry): Promise<{ bytes: Uint8Array; truncated: boolean }> {
	const view = new DataView(zip.bytes.buffer, zip.bytes.byteOffset, zip.bytes.byteLength);
	const offset = entry.localHeaderOffset;
	if (offset + 30 > zip.bytes.length || u32(view, offset) !== ZIP_LOCAL_SIG) {
		throw new OfficeError(`zip-архив повреждён: нет заголовка записи ${entry.name}`);
	}
	const nameLen = u16(view, offset + 26);
	const extraLen = u16(view, offset + 28);
	const dataStart = offset + 30 + nameLen + extraLen;
	const dataEnd = dataStart + entry.compressedSize;
	if (dataEnd > zip.bytes.length) {
		throw new OfficeError(`zip-архив повреждён: данные записи ${entry.name} обрезаны`);
	}
	const compressed = zip.bytes.subarray(dataStart, dataEnd);
	if (entry.method === 0) {
		const truncated = compressed.length > OFFICE_XML_PART_LIMIT_BYTES;
		return { bytes: truncated ? compressed.subarray(0, OFFICE_XML_PART_LIMIT_BYTES) : compressed, truncated };
	}
	return inflateRaw(compressed, OFFICE_XML_PART_LIMIT_BYTES, entry.name);
}

// ---------------------------------------------------------------------------
// XML: DOMParser в рендерере, встроенный парсер там, где его нет
// ---------------------------------------------------------------------------

type XmlChild = XmlElement | string;

interface XmlElement {
	readonly name: string;
	readonly localName: string;
	readonly attrs: Map<string, string>;
	readonly children: XmlChild[];
}

const stripPrefix = (name: string): string => {
	const colon = name.indexOf(':');
	return colon < 0 ? name : name.slice(colon + 1);
};

function domToXml(node: Element): XmlElement {
	const attrs = new Map<string, string>();
	const attributes = node.attributes;
	for (let i = 0; i < attributes.length; i++) {
		const attr = attributes.item(i);
		if (attr) {
			attrs.set(attr.name, attr.value);
		}
	}
	const children: XmlChild[] = [];
	for (let child = node.firstChild; child; child = child.nextSibling) {
		if (child.nodeType === 1) {
			children.push(domToXml(child as Element));
		} else if (child.nodeType === 3 || child.nodeType === 4) {
			children.push(child.nodeValue ?? '');
		}
	}
	return {
		name: node.nodeName,
		localName: node.localName || stripPrefix(node.nodeName),
		attrs,
		children,
	};
}

function decodeXmlEntities(text: string): string {
	if (!text.includes('&')) {
		return text;
	}
	return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][\w.-]*);/g, (whole, entity: string) => {
		if (entity.startsWith('#x')) {
			const code = parseInt(entity.slice(2), 16);
			return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : whole;
		}
		if (entity.startsWith('#')) {
			const code = parseInt(entity.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : whole;
		}
		switch (entity) {
			case 'amp': return '&';
			case 'lt': return '<';
			case 'gt': return '>';
			case 'quot': return '"';
			case 'apos': return '\'';
			default: return whole;
		}
	});
}

function parseXmlFallback(xml: string): XmlElement {
	const len = xml.length;
	let pos = 0;
	let root: XmlElement | undefined;
	const stack: XmlElement[] = [];

	const appendText = (text: string) => {
		if (text.length === 0) {
			return;
		}
		if (stack.length === 0) {
			if (text.trim() !== '') {
				throw new Error('текст вне корневого элемента');
			}
			return;
		}
		stack[stack.length - 1].children.push(text);
	};

	while (pos < len) {
		const lt = xml.indexOf('<', pos);
		if (lt < 0) {
			appendText(decodeXmlEntities(xml.slice(pos)));
			pos = len;
			break;
		}
		if (lt > pos) {
			appendText(decodeXmlEntities(xml.slice(pos, lt)));
		}
		pos = lt;
		if (xml.startsWith('<!--', pos)) {
			const end = xml.indexOf('-->', pos + 4);
			if (end < 0) {
				throw new Error('незакрытый комментарий');
			}
			pos = end + 3;
			continue;
		}
		if (xml.startsWith('<![CDATA[', pos)) {
			const end = xml.indexOf(']]>', pos + 9);
			if (end < 0) {
				throw new Error('незакрытая секция CDATA');
			}
			appendText(xml.slice(pos + 9, end));
			pos = end + 3;
			continue;
		}
		if (xml.startsWith('<?', pos)) {
			const end = xml.indexOf('?>', pos + 2);
			if (end < 0) {
				throw new Error('незакрытая инструкция обработки');
			}
			pos = end + 2;
			continue;
		}
		if (xml.startsWith('<!', pos)) {
			let depth = 0;
			let end = -1;
			for (let i = pos + 2; i < len; i++) {
				const ch = xml[i];
				if (ch === '[') {
					depth++;
				} else if (ch === ']') {
					depth = Math.max(0, depth - 1);
				} else if (ch === '>' && depth === 0) {
					end = i;
					break;
				}
			}
			if (end < 0) {
				throw new Error('незакрытая декларация');
			}
			pos = end + 1;
			continue;
		}
		if (xml.startsWith('</', pos)) {
			const end = xml.indexOf('>', pos + 2);
			if (end < 0) {
				throw new Error('незакрытый закрывающий тег');
			}
			const name = xml.slice(pos + 2, end).trim();
			const top = stack.pop();
			if (!top || top.name !== name) {
				throw new Error('несовпадающий закрывающий тег');
			}
			pos = end + 1;
			continue;
		}

		pos++;
		const nameStart = pos;
		while (pos < len && !/[\s/>]/.test(xml[pos])) {
			pos++;
		}
		const name = xml.slice(nameStart, pos);
		if (name === '') {
			throw new Error('пустое имя тега');
		}
		const attrs = new Map<string, string>();
		let selfClosing = false;
		for (;;) {
			while (pos < len && /\s/.test(xml[pos])) {
				pos++;
			}
			if (pos >= len) {
				throw new Error('незакрытый тег');
			}
			if (xml[pos] === '>') {
				pos++;
				break;
			}
			if (xml[pos] === '/' && xml[pos + 1] === '>') {
				selfClosing = true;
				pos += 2;
				break;
			}
			const attrStart = pos;
			while (pos < len && !/[\s=/>]/.test(xml[pos])) {
				pos++;
			}
			const attrName = xml.slice(attrStart, pos);
			if (attrName === '') {
				throw new Error('пустое имя атрибута');
			}
			while (pos < len && /\s/.test(xml[pos])) {
				pos++;
			}
			if (xml[pos] !== '=') {
				throw new Error('атрибут без значения');
			}
			pos++;
			while (pos < len && /\s/.test(xml[pos])) {
				pos++;
			}
			const quote = xml[pos];
			if (quote !== '"' && quote !== '\'') {
				throw new Error('значение атрибута без кавычек');
			}
			pos++;
			const valueEnd = xml.indexOf(quote, pos);
			if (valueEnd < 0) {
				throw new Error('незакрытая кавычка атрибута');
			}
			attrs.set(attrName, decodeXmlEntities(xml.slice(pos, valueEnd)));
			pos = valueEnd + 1;
		}
		const element: XmlElement = {
			name,
			localName: stripPrefix(name),
			attrs,
			children: [],
		};
		if (stack.length > 0) {
			stack[stack.length - 1].children.push(element);
		} else {
			if (root) {
				throw new Error('несколько корневых элементов');
			}
			root = element;
		}
		if (!selfClosing) {
			stack.push(element);
		}
	}
	if (stack.length > 0) {
		throw new Error('незакрытый тег в конце документа');
	}
	if (!root) {
		throw new Error('нет корневого элемента');
	}
	return root;
}

function parseXml(xml: string, partName: string): XmlElement {
	const ParserCtor = typeof DOMParser !== 'undefined' ? DOMParser : undefined;
	if (ParserCtor) {
		let doc: Document;
		try {
			doc = new ParserCtor().parseFromString(xml, 'application/xml');
		} catch {
			throw new OfficeError(`не удалось разобрать XML части ${partName}: повреждённый документ`);
		}
		const root = doc.documentElement;
		if (!root) {
			throw new OfficeError(`не удалось разобрать XML части ${partName}: пустой документ`);
		}
		const errorNodes = doc.getElementsByTagName('parsererror');
		if (errorNodes.length > 0 || root.localName === 'parsererror' || root.nodeName === 'parsererror') {
			throw new OfficeError(`не удалось разобрать XML части ${partName}: повреждённый документ`);
		}
		return domToXml(root);
	}
	try {
		return parseXmlFallback(xml);
	} catch {
		throw new OfficeError(`не удалось разобрать XML части ${partName}: повреждённый документ`);
	}
}

function allText(el: XmlElement): string {
	let text = '';
	for (const child of el.children) {
		text += typeof child === 'string' ? child : allText(child);
	}
	return text;
}

function elements(el: XmlElement, localName?: string): XmlElement[] {
	const result: XmlElement[] = [];
	for (const child of el.children) {
		if (typeof child !== 'string' && (!localName || child.localName === localName)) {
			result.push(child);
		}
	}
	return result;
}

function attr(el: XmlElement, name: string): string | undefined {
	const direct = el.attrs.get(name);
	if (direct !== undefined) {
		return direct;
	}
	for (const [key, value] of el.attrs) {
		if (stripPrefix(key) === name) {
			return value;
		}
	}
	return undefined;
}

/** `r:id` и любой другой префикс:id, но не обычный атрибут `id` */
function relationshipId(el: XmlElement): string | undefined {
	for (const [key, value] of el.attrs) {
		if (key.includes(':') && stripPrefix(key) === 'id') {
			return value;
		}
	}
	return undefined;
}

function findFirst(el: XmlElement, localName: string): XmlElement | undefined {
	for (const child of elements(el)) {
		if (child.localName === localName) {
			return child;
		}
		const nested = findFirst(child, localName);
		if (nested) {
			return nested;
		}
	}
	return undefined;
}

function collectDescendants(el: XmlElement, localName: string, out: XmlElement[]): void {
	for (const child of elements(el)) {
		if (child.localName === localName) {
			out.push(child);
		}
		collectDescendants(child, localName, out);
	}
}

function firstChild(el: XmlElement, localName: string): XmlElement | undefined {
	for (const child of el.children) {
		if (typeof child !== 'string' && child.localName === localName) {
			return child;
		}
	}
	return undefined;
}

function normalizeNewlines(text: string): string {
	return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

// ---------------------------------------------------------------------------
// Обрезка XML-части и текста
// ---------------------------------------------------------------------------

/** Закрывает незакрытые теги у обрезанного префикса XML, чтобы разбор не падал на лимите */
function repairTruncatedXml(xml: string): string {
	const lastGt = xml.lastIndexOf('>');
	const prefix = lastGt >= 0 ? xml.slice(0, lastGt + 1) : '';
	const stack: string[] = [];
	const tagRe = /<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
	let match: RegExpExecArray | null;
	while ((match = tagRe.exec(prefix)) !== null) {
		const closing = match[1] === '/';
		const name = match[2];
		const selfClosing = match[4] === '/';
		if (closing) {
			if (stack[stack.length - 1] === name) {
				stack.pop();
			}
		} else if (!selfClosing) {
			stack.push(name);
		}
	}
	let suffix = '';
	for (let i = stack.length - 1; i >= 0; i--) {
		suffix += `</${stack[i]}>`;
	}
	return prefix + suffix;
}

function safeSliceLength(text: string, available: number): number {
	let cut = Math.max(0, Math.min(text.length, available));
	if (cut > 0) {
		const code = text.charCodeAt(cut - 1);
		if (code >= 0xD800 && code <= 0xDBFF) {
			cut--;
		}
	}
	return cut;
}

class TextCollector {
	private readonly blocks: string[] = [];
	private length = 0;
	private truncated = false;
	private reason: string | undefined;

	append(block: string): void {
		if (this.truncated || block.length === 0) {
			return;
		}
		const separator = this.blocks.length > 0 ? '\n\n' : '';
		const used = this.length + separator.length;
		const available = OFFICE_TEXT_LIMIT_CHARS - used;
		if (available <= 0) {
			this.markTruncated(`показаны первые ${OFFICE_TEXT_LIMIT_CHARS} символов`);
			return;
		}
		if (block.length <= available) {
			this.blocks.push(block);
			this.length = used + block.length;
			return;
		}
		const cut = safeSliceLength(block, available);
		if (cut > 0) {
			this.blocks.push(block.slice(0, cut));
			this.length = used + cut;
		}
		this.markTruncated(`показаны первые ${OFFICE_TEXT_LIMIT_CHARS} символов`);
	}

	markTruncated(reason: string): void {
		this.truncated = true;
		if (this.reason === undefined) {
			this.reason = reason;
		}
	}

	get isTruncated(): boolean {
		return this.truncated;
	}

	finish(): string {
		let text = this.blocks.join('\n\n');
		if (this.truncated) {
			const reason = this.reason ?? 'показана только часть содержимого';
			text += `${text.length > 0 ? '\n\n' : ''}[${TRUNCATION_MARK} ${reason}]`;
		}
		return text;
	}
}

// ---------------------------------------------------------------------------
// Загрузка XML-частей и общие таблицы Markdown
// ---------------------------------------------------------------------------

interface LoadedXml {
	readonly root: XmlElement;
	readonly truncated: boolean;
}

function decodeXmlBytes(bytes: Uint8Array): string {
	if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
		return new TextDecoder('utf-16le').decode(bytes.subarray(2));
	}
	if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
		return new TextDecoder('utf-16be').decode(bytes.subarray(2));
	}
	let text = new TextDecoder('utf-8').decode(bytes);
	if (text.charCodeAt(0) === 0xFEFF) {
		text = text.slice(1);
	}
	return text;
}

async function loadXmlPart(zip: ZipArchive, name: string): Promise<LoadedXml | undefined> {
	const entry = zip.entries.get(name);
	if (!entry) {
		return undefined;
	}
	const data = await readEntryData(zip, entry);
	let source = decodeXmlBytes(data.bytes);
	if (data.truncated) {
		source = repairTruncatedXml(source);
	}
	return { root: parseXml(source, name), truncated: data.truncated };
}

function resolvePartPath(baseDir: string, target: string): string {
	const normalized = target.replace(/\\/g, '/');
	const raw = normalized.startsWith('/') ? normalized.slice(1) : `${baseDir}${normalized}`;
	const segments: string[] = [];
	for (const segment of raw.split('/')) {
		if (segment === '' || segment === '.') {
			continue;
		}
		if (segment === '..') {
			segments.pop();
			continue;
		}
		segments.push(segment);
	}
	return segments.join('/');
}

function escapeTableCell(text: string): string {
	return text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

function renderMarkdownTable(rows: readonly (readonly string[])[]): string {
	// Целиком пустые строки не выводятся: в Excel с объединёнными ячейками их сотни, и агент читал бы мусор.
	// Первая непустая строка становится заголовком таблицы.
	const filled = rows.filter(row => row.some(cell => cell.trim() !== ''));
	const columnCount = filled.reduce((max, row) => Math.max(max, row.length), 0);
	if (columnCount === 0 || filled.length === 0) {
		return '';
	}
	const pad = (row: readonly string[]): string[] => {
		const cells = row.map(escapeTableCell);
		while (cells.length < columnCount) {
			cells.push('');
		}
		return cells;
	};
	const header = pad(filled[0]);
	const lines: string[] = [
		`| ${header.join(' | ')} |`,
		`| ${header.map(() => '---').join(' | ')} |`,
	];
	for (let i = 1; i < filled.length; i++) {
		lines.push(`| ${pad(filled[i]).join(' | ')} |`);
	}
	return lines.join('\n');
}

// ---------------------------------------------------------------------------
// docx: word/document.xml
// ---------------------------------------------------------------------------

interface DocumentBlock {
	readonly kind: 'paragraph';
	readonly text: string;
}

interface TableBlock {
	readonly kind: 'table';
	readonly rows: string[][];
}

type Block = DocumentBlock | TableBlock;

function wordParagraphText(paragraph: XmlElement): string {
	const parts: string[] = [];
	const visit = (el: XmlElement): void => {
		for (const child of el.children) {
			if (typeof child === 'string') {
				continue;
			}
			const name = child.localName;
			if (name === 't') {
				parts.push(allText(child));
			} else if (name === 'tab') {
				parts.push('\t');
			} else if (name === 'br' || name === 'cr') {
				parts.push('\n');
			} else if (name === 'pPr' || name === 'rPr' || name === 'instrText' || name === 'delText') {
				continue;
			} else {
				visit(child);
			}
		}
	};
	visit(paragraph);
	return normalizeNewlines(parts.join(''));
}

function wordCellText(cell: XmlElement): string {
	const paragraphs: string[] = [];
	const visit = (el: XmlElement): void => {
		for (const child of elements(el)) {
			if (child.localName === 'p') {
				const text = wordParagraphText(child).trim();
				if (text !== '') {
					paragraphs.push(text);
				}
			} else if (child.localName === 'tcPr') {
				continue;
			} else {
				visit(child);
			}
		}
	};
	visit(cell);
	return paragraphs.join(' ');
}

function collectWordTableRows(container: XmlElement, out: XmlElement[]): void {
	for (const child of elements(container)) {
		if (child.localName === 'tr') {
			out.push(child);
		} else if (child.localName === 'sdt' || child.localName === 'sdtContent' || child.localName === 'customXml' || child.localName === 'ins') {
			collectWordTableRows(child, out);
		}
	}
}

function collectWordTableCells(container: XmlElement, out: XmlElement[]): void {
	for (const child of elements(container)) {
		if (child.localName === 'tc') {
			out.push(child);
		} else if (child.localName === 'sdt' || child.localName === 'sdtContent' || child.localName === 'customXml' || child.localName === 'ins') {
			collectWordTableCells(child, out);
		}
	}
}

function readWordTable(table: XmlElement): string[][] {
	const rowElements: XmlElement[] = [];
	collectWordTableRows(table, rowElements);
	const rows: string[][] = [];
	for (const rowEl of rowElements) {
		const cellElements: XmlElement[] = [];
		collectWordTableCells(rowEl, cellElements);
		rows.push(cellElements.map(cell => wordCellText(cell)));
	}
	return rows;
}

function collectWordBlocks(container: XmlElement, blocks: Block[]): void {
	for (const child of elements(container)) {
		const name = child.localName;
		if (name === 'p') {
			const text = wordParagraphText(child).trim();
			if (text !== '') {
				blocks.push({ kind: 'paragraph', text });
			}
		} else if (name === 'tbl') {
			const rows = readWordTable(child);
			if (rows.length > 0) {
				blocks.push({ kind: 'table', rows });
			}
		} else if (name === 'sectPr' || name === 'tblPr' || name === 'trPr' || name === 'tcPr' || name === 'pPr') {
			continue;
		} else {
			collectWordBlocks(child, blocks);
		}
	}
}

async function extractDocx(zip: ZipArchive, collector: TextCollector): Promise<void> {
	const part = await loadXmlPart(zip, 'word/document.xml');
	if (!part) {
		throw new OfficeError('в документе Word нет части word/document.xml');
	}
	if (part.truncated) {
		collector.markTruncated('часть документа превысила лимит размера');
	}
	const body = part.root.localName === 'body' ? part.root : (findFirst(part.root, 'body') ?? part.root);
	const blocks: Block[] = [];
	collectWordBlocks(body, blocks);
	for (const block of blocks) {
		if (block.kind === 'paragraph') {
			collector.append(block.text);
		} else {
			const table = renderMarkdownTable(block.rows);
			if (table) {
				collector.append(table);
			}
		}
	}
}

// ---------------------------------------------------------------------------
// xlsx: workbook.xml + rels + sharedStrings.xml + worksheets/sheetN.xml
// ---------------------------------------------------------------------------

async function loadRelationships(zip: ZipArchive, path: string, baseDir: string): Promise<Map<string, string>> {
	const map = new Map<string, string>();
	const part = await loadXmlPart(zip, path);
	if (!part) {
		return map;
	}
	const relationships: XmlElement[] = [];
	collectDescendants(part.root, 'Relationship', relationships);
	for (const rel of relationships) {
		const id = attr(rel, 'Id');
		const target = attr(rel, 'Target');
		if (id && target) {
			map.set(id, resolvePartPath(baseDir, target));
		}
	}
	return map;
}

function richText(el: XmlElement): string {
	const parts: string[] = [];
	const visit = (node: XmlElement): void => {
		for (const child of elements(node)) {
			if (child.localName === 'rPh') {
				continue;
			}
			if (child.localName === 't') {
				parts.push(allText(child));
			} else {
				visit(child);
			}
		}
	};
	visit(el);
	return parts.join('');
}

async function loadSharedStrings(zip: ZipArchive, collector: TextCollector): Promise<string[]> {
	const part = await loadXmlPart(zip, 'xl/sharedStrings.xml');
	if (!part) {
		return [];
	}
	if (part.truncated) {
		collector.markTruncated('часть документа превысила лимит размера');
	}
	const strings: string[] = [];
	for (const child of elements(part.root, 'si')) {
		strings.push(richText(child));
	}
	return strings;
}

function columnIndex(letters: string): number {
	let index = 0;
	for (const ch of letters.toUpperCase()) {
		const code = ch.charCodeAt(0);
		if (code < 65 || code > 90) {
			return 0;
		}
		index = index * 26 + (code - 64);
	}
	return index;
}

function workbookCellValue(cell: XmlElement, sharedStrings: readonly string[]): string {
	const type = attr(cell, 't') ?? 'n';
	const valueEl = firstChild(cell, 'v');
	const valueText = valueEl ? allText(valueEl) : undefined;
	const formulaEl = firstChild(cell, 'f');
	const formulaText = formulaEl ? allText(formulaEl).trim() : '';
	if (type === 's') {
		const index = valueText !== undefined ? parseInt(valueText.trim(), 10) : NaN;
		return Number.isFinite(index) && index >= 0 && index < sharedStrings.length ? sharedStrings[index] : '';
	}
	if (type === 'inlineStr') {
		const inline = firstChild(cell, 'is');
		return inline ? richText(inline) : '';
	}
	if (type === 'b') {
		if (valueText === undefined || valueText === '') {
			return formulaText !== '' ? `(${formulaText})` : '';
		}
		return valueText.trim() === '1' ? 'TRUE' : 'FALSE';
	}
	if (valueText !== undefined && valueText !== '') {
		return valueText;
	}
	if (formulaText !== '') {
		return `(${formulaText})`;
	}
	return valueText ?? '';
}

function parseWorksheet(root: XmlElement, sharedStrings: readonly string[]): { rows: string[][]; truncated: boolean } {
	const sheetData = root.localName === 'sheetData' ? root : findFirst(root, 'sheetData');
	if (!sheetData) {
		return { rows: [], truncated: false };
	}
	const rowMaps = new Map<number, Map<number, string>>();
	let maxRow = 0;
	let maxCol = 0;
	let truncated = false;
	let nextRow = 1;

	for (const rowEl of elements(sheetData, 'row')) {
		const rowAttr = attr(rowEl, 'r');
		let rowNumber = rowAttr && /^\d+$/.test(rowAttr.trim()) ? parseInt(rowAttr.trim(), 10) : nextRow;
		if (!Number.isFinite(rowNumber) || rowNumber < 1) {
			rowNumber = nextRow;
		}
		nextRow = rowNumber + 1;
		if (rowNumber > MAX_SHEET_ROWS) {
			truncated = true;
			continue;
		}
		let rowMap = rowMaps.get(rowNumber);
		if (!rowMap) {
			rowMap = new Map<number, string>();
			rowMaps.set(rowNumber, rowMap);
		}
		maxRow = Math.max(maxRow, rowNumber);
		let nextCol = 1;

		for (const cellEl of elements(rowEl, 'c')) {
			const ref = attr(cellEl, 'r');
			let cellRow = rowNumber;
			let col = nextCol;
			if (ref) {
				const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
				if (match) {
					col = columnIndex(match[1]);
					cellRow = parseInt(match[2], 10);
				}
			}
			nextCol = col + 1;
			if (cellRow < 1 || cellRow > MAX_SHEET_ROWS || col < 1 || col > MAX_SHEET_COLUMNS) {
				truncated = true;
				continue;
			}
			let targetMap = rowMaps.get(cellRow);
			if (!targetMap) {
				targetMap = new Map<number, string>();
				rowMaps.set(cellRow, targetMap);
			}
			targetMap.set(col, workbookCellValue(cellEl, sharedStrings));
			maxRow = Math.max(maxRow, cellRow);
			maxCol = Math.max(maxCol, col);
		}
	}

	if (maxRow === 0 || maxCol === 0) {
		return { rows: [], truncated };
	}
	const rows: string[][] = [];
	for (let r = 1; r <= maxRow; r++) {
		const map = rowMaps.get(r);
		const row: string[] = [];
		for (let c = 1; c <= maxCol; c++) {
			row.push(map?.get(c) ?? '');
		}
		rows.push(row);
	}
	return { rows, truncated };
}

async function extractXlsx(zip: ZipArchive, collector: TextCollector): Promise<string[]> {
	const workbookPart = await loadXmlPart(zip, 'xl/workbook.xml');
	if (!workbookPart) {
		throw new OfficeError('в книге Excel нет части xl/workbook.xml');
	}
	if (workbookPart.truncated) {
		collector.markTruncated('часть документа превысила лимит размера');
	}
	const sheetElements: XmlElement[] = [];
	collectDescendants(workbookPart.root, 'sheet', sheetElements);
	const relationships = await loadRelationships(zip, 'xl/_rels/workbook.xml.rels', 'xl/');
	const sharedStrings = await loadSharedStrings(zip, collector);

	const names: string[] = [];
	const sheets: { name: string; path: string }[] = [];
	for (let i = 0; i < sheetElements.length; i++) {
		const sheetEl = sheetElements[i];
		const name = (attr(sheetEl, 'name') ?? `Лист ${i + 1}`).replace(/[\r\n]+/g, ' ');
		names.push(name);
		const relId = relationshipId(sheetEl);
		const target = (relId ? relationships.get(relId) : undefined) ?? resolvePartPath('xl/', `worksheets/sheet${i + 1}.xml`);
		sheets.push({ name, path: target });
	}

	for (const sheet of sheets) {
		if (collector.isTruncated) {
			break;
		}
		const part = await loadXmlPart(zip, sheet.path);
		if (!part) {
			throw new OfficeError(`в книге Excel нет листа «${sheet.name}» (${sheet.path})`);
		}
		if (part.truncated) {
			collector.markTruncated('часть документа превысила лимит размера');
		}
		collector.append(`## ${sheet.name}`);
		const parsed = parseWorksheet(part.root, sharedStrings);
		if (parsed.truncated) {
			collector.markTruncated('лист слишком большой: показана только часть ячеек');
		}
		if (parsed.rows.length === 0) {
			collector.append('(лист пуст)');
		} else {
			const table = renderMarkdownTable(parsed.rows);
			if (table) {
				collector.append(table);
			}
		}
	}
	return names;
}

// ---------------------------------------------------------------------------
// pptx: presentation.xml + rels + slides/slideN.xml
// ---------------------------------------------------------------------------

function drawingParagraphText(paragraph: XmlElement): string {
	const parts: string[] = [];
	const visit = (el: XmlElement): void => {
		for (const child of el.children) {
			if (typeof child === 'string') {
				continue;
			}
			const name = child.localName;
			if (name === 't') {
				parts.push(allText(child));
			} else if (name === 'br') {
				parts.push('\n');
			} else if (name === 'pPr' || name === 'rPr' || name === 'endParaRPr') {
				continue;
			} else {
				visit(child);
			}
		}
	};
	visit(paragraph);
	return normalizeNewlines(parts.join(''));
}

function isTitleShape(shape: XmlElement): boolean {
	const placeholder = findFirst(shape, 'ph');
	if (!placeholder) {
		return false;
	}
	const type = attr(placeholder, 'type');
	return type === 'title' || type === 'ctrTitle';
}

function readPptxTable(table: XmlElement): string[][] {
	const rows: string[][] = [];
	for (const rowEl of elements(table, 'tr')) {
		const cells: string[] = [];
		for (const cellEl of elements(rowEl, 'tc')) {
			const paragraphs: string[] = [];
			const visit = (el: XmlElement): void => {
				for (const child of elements(el)) {
					if (child.localName === 'p') {
						const text = drawingParagraphText(child).trim();
						if (text !== '') {
							paragraphs.push(text);
						}
					} else if (child.localName === 'tcPr') {
						continue;
					} else {
						visit(child);
					}
				}
			};
			visit(cellEl);
			cells.push(paragraphs.join(' '));
		}
		rows.push(cells);
	}
	return rows;
}

function collectSlideTree(container: XmlElement, titleParts: string[], blocks: Block[]): void {
	for (const child of elements(container)) {
		const name = child.localName;
		if (name === 'sp') {
			const isTitle = isTitleShape(child);
			const paragraphs: string[] = [];
			const paragraphElements: XmlElement[] = [];
			collectDescendants(child, 'p', paragraphElements);
			for (const paragraph of paragraphElements) {
				const text = drawingParagraphText(paragraph).trim();
				if (text !== '') {
					paragraphs.push(text);
				}
			}
			if (isTitle) {
				titleParts.push(...paragraphs);
			} else {
				for (const text of paragraphs) {
					blocks.push({ kind: 'paragraph', text });
				}
			}
		} else if (name === 'graphicFrame') {
			const table = findFirst(child, 'tbl');
			if (table) {
				const rows = readPptxTable(table);
				if (rows.length > 0) {
					blocks.push({ kind: 'table', rows });
				}
			}
		} else if (name === 'grpSp') {
			collectSlideTree(child, titleParts, blocks);
		}
	}
}

async function extractPptx(zip: ZipArchive, collector: TextCollector): Promise<number> {
	const presentationPart = await loadXmlPart(zip, 'ppt/presentation.xml');
	if (!presentationPart) {
		throw new OfficeError('в презентации PowerPoint нет части ppt/presentation.xml');
	}
	if (presentationPart.truncated) {
		collector.markTruncated('часть документа превысила лимит размера');
	}
	const slideIds: XmlElement[] = [];
	collectDescendants(presentationPart.root, 'sldId', slideIds);
	const relationships = await loadRelationships(zip, 'ppt/_rels/presentation.xml.rels', 'ppt/');
	const slidePaths: string[] = [];
	for (let i = 0; i < slideIds.length; i++) {
		const relId = relationshipId(slideIds[i]);
		const target = relId ? relationships.get(relId) : undefined;
		slidePaths.push(target ?? resolvePartPath('ppt/', `slides/slide${i + 1}.xml`));
	}
	for (let i = 0; i < slidePaths.length; i++) {
		if (collector.isTruncated) {
			break;
		}
		const part = await loadXmlPart(zip, slidePaths[i]);
		if (!part) {
			throw new OfficeError(`в презентации PowerPoint нет слайда ${i + 1} (${slidePaths[i]})`);
		}
		if (part.truncated) {
			collector.markTruncated('часть документа превысила лимит размера');
		}
		collector.append(`## Слайд ${i + 1}`);
		const tree = findFirst(part.root, 'spTree');
		const titleParts: string[] = [];
		const blocks: Block[] = [];
		if (tree) {
			collectSlideTree(tree, titleParts, blocks);
		}
		const title = titleParts.join(' ').replace(/\s+/g, ' ').trim();
		if (title !== '') {
			collector.append(`### ${title}`);
		}
		for (const block of blocks) {
			if (block.kind === 'paragraph') {
				collector.append(block.text);
			} else {
				const table = renderMarkdownTable(block.rows);
				if (table) {
					collector.append(table);
				}
			}
		}
	}
	return slidePaths.length;
}

// ---------------------------------------------------------------------------
// Публичный вход
// ---------------------------------------------------------------------------

/** Расширение .docx/.xlsx/.pptx → тип офисного документа */
export function officeDocumentKindFromFilename(filename: string): OfficeDocumentKind | undefined {
	const dot = filename.lastIndexOf('.');
	if (dot < 0) {
		return undefined;
	}
	const ext = filename.slice(dot + 1).toLowerCase();
	return ext === 'docx' || ext === 'xlsx' || ext === 'pptx' ? ext : undefined;
}

function containsAscii(bytes: Uint8Array, text: string): boolean {
	if (bytes.length < text.length) {
		return false;
	}
	const first = text.charCodeAt(0);
	outer: for (let i = 0; i <= bytes.length - text.length; i++) {
		if (bytes[i] !== first) {
			continue;
		}
		for (let j = 1; j < text.length; j++) {
			if (bytes[i + j] !== text.charCodeAt(j)) {
				continue outer;
			}
		}
		return true;
	}
	return false;
}

/**
 * Является ли zip офисным документом: в каталоге есть `[Content_Types].xml`.
 * Сэмпл может быть обрезан — тогда достаточно найти имя части в сырых байтах.
 */
export function isOfficeZip(bytes: Uint8Array): boolean {
	if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4B || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
		return false;
	}
	try {
		const archive = readZipArchive(bytes);
		if (archive.entries.has('[Content_Types].xml')) {
			return true;
		}
	} catch {
		// сэмпл короткий или архив нестандартный — смотрим имя части в байтах
	}
	return containsAscii(bytes, '[Content_Types].xml');
}

function resolveOfficeKind(zip: ZipArchive, hint?: string): OfficeDocumentKind | undefined {
	if (hint === 'docx' || hint === 'xlsx' || hint === 'pptx') {
		return hint;
	}
	if (zip.entries.has('word/document.xml')) {
		return 'docx';
	}
	if (zip.entries.has('xl/workbook.xml')) {
		return 'xlsx';
	}
	if (zip.entries.has('ppt/presentation.xml')) {
		return 'pptx';
	}
	return hint ? officeDocumentKindFromFilename(hint) : undefined;
}

/**
 * Читает офисный документ (docx/xlsx/pptx) из байтов и возвращает Markdown-текст с таблицами.
 * `hint` — имя файла или явный тип (`docx`/`xlsx`/`pptx`); тип проверяется и по содержимому архива.
 */
export async function extractOfficeDocumentText(bytes: Uint8Array, hint?: string): Promise<OfficeDocumentTextResult> {
	try {
		if (bytes.length === 0) {
			throw new OfficeError('пустой файл: офисный документ не распознан');
		}
		const zip = readZipArchive(bytes);
		const kind = resolveOfficeKind(zip, hint);
		if (!kind) {
			throw new OfficeError('не удалось определить тип офисного документа: ожидается docx, xlsx или pptx');
		}
		const collector = new TextCollector();
		let sheets: string[] | undefined;
		let slides: number | undefined;
		if (kind === 'docx') {
			await extractDocx(zip, collector);
		} else if (kind === 'xlsx') {
			sheets = await extractXlsx(zip, collector);
		} else {
			slides = await extractPptx(zip, collector);
		}
		const result: { text: string; truncated: boolean; sheets?: string[]; slides?: number } = {
			text: collector.finish(),
			truncated: collector.isTruncated,
		};
		if (sheets !== undefined) {
			result.sheets = sheets;
		}
		if (slides !== undefined) {
			result.slides = slides;
		}
		return result;
	} catch (error) {
		if (error instanceof OfficeError) {
			return { error: error.message };
		}
		const reason = error instanceof Error ? error.message : String(error);
		return { error: `не удалось прочитать офисный документ: ${reason}` };
	}
}

/** Синоним основного входа: чтение офисного документа в текст */
export const readOfficeDocumentText = extractOfficeDocumentText;
