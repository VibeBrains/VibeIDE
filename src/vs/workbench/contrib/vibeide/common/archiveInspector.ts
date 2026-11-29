/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Архив как данные: список записей и текстовые члены, без распаковки дерева на диск.
 *
 * WHY отдельный слой: вложение-архив раньше доезжало до промпта пустым манифестом («архив,
 * распаковки нет»), и человек не понимал, что внутри. Здесь живёт вся чистая логика чтения:
 * распознавание формата по магии, проверка имён на выход за пределы каталога, капы (число
 * записей, распакованный объём, степень сжатия, бюджет текста) и разбор вывода `7z l -slt -ba`.
 * Побочные эффекты — временный файл, `spawn`, `yauzl`, `tar` — остаются в главном процессе:
 * `electron-main/archiveInspectorMainService.ts`.
 *
 * Безопасность: всё, что похоже на попытку выйти наружу или раздуть память, становится записью
 * `skipped` с причиной и `warning`, но не роняет вложение целиком. Вложенные архивы не
 * открываются — только верхний уровень.
 */

/** IPC канал главного процесса: `inspect` — единственная команда */
export const VIBE_ARCHIVE_INSPECTOR_CHANNEL = 'vibeide-channel-archiveInspector';

export type ArchiveFormat = 'zip' | 'tar' | '7z' | 'rar' | 'gzip' | 'bzip2' | 'xz' | 'unknown';

/** Запись архива, как её видит человек: имя, распакованный размер, почему не прочитана */
export interface ArchiveEntry {
	readonly name: string;
	/** Распакованный размер в байтах; у каталогов 0 */
	readonly size: number;
	/** Содержимое прочитано не полностью (кап записи или кап текста) */
	readonly truncated?: boolean;
	/** Запись только упомянута, содержимое не читалось — здесь причина */
	readonly skipped?: string;
}

/** Текстовый член архива. Только строгий UTF-8/UTF-16LE с BOM — сырые байты в промпт не идут */
export interface ArchiveTextBlock {
	readonly name: string;
	readonly text: string;
	readonly truncated?: boolean;
}

/** Результат осмотра архива. Готов как источник для `ChatFileAttachment.entries` / `.text` */
export interface ArchiveInspection {
	readonly format: ArchiveFormat;
	readonly entries: readonly ArchiveEntry[];
	readonly textBlocks: readonly ArchiveTextBlock[];
	/** Что не так, но вложение всё равно принято (нет бинаря, запись пропущена, кап достигнут) */
	readonly warnings: readonly string[];
	/** Архив не прочитан вовсе: пустой файл, битый контейнер, отказ по капу входных байт */
	readonly errors: readonly string[];
	/** Чем читали: `zip`, `tar`, `7z`, `7zz` — для честного манифеста */
	readonly tool?: string;
	/** Список неполный: сработал таймаут или кап записей */
	readonly truncated?: boolean;
}

/** Вход осмотра: имя файла (для расширения и манифеста) и сами байты. Путь не используется */
export interface ArchiveInspectRequest {
	readonly filename: string;
	readonly bytes: Uint8Array;
}

/**
 * Вход по проводу IPC. Сериализатор `ProxyChannel` не умеет типизированные массивы, поэтому
 * байты едут base64; `Uint8Array` собирается на стороне главного процесса.
 */
export interface ArchiveInspectWireRequest {
	readonly filename: string;
	readonly bytesBase64: string;
}

/** Капы одного осмотра. Значения — потолки, а не цели: срабатывание даёт `warning`, не падение */
export interface ArchiveLimits {
	/** Сколько записей вообще смотрим */
	readonly maxEntries: number;
	/** Суммарный распакованный объём всех записей */
	readonly maxTotalUncompressedBytes: number;
	/** Распакованный размер одной записи */
	readonly maxEntryBytes: number;
	/** Отношение распакованного к сжатому: выше — подозрение на «бомбу» */
	readonly maxRatio: number;
	/** Общий дедлайн на весь осмотр */
	readonly timeoutMs: number;
	/** Сколько байт архива принимаем на входе */
	readonly maxArchiveBytes: number;
	/** Сколько текста берём из одной записи */
	readonly maxTextBlockBytes: number;
	/** Сколько текста берём из архива всего */
	readonly maxTextTotalBytes: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
	maxEntries: 5000,
	maxTotalUncompressedBytes: 64 * 1024 * 1024,
	maxEntryBytes: 10 * 1024 * 1024,
	maxRatio: 100,
	timeoutMs: 10 * 1000,
	maxArchiveBytes: 256 * 1024 * 1024,
	maxTextBlockBytes: 128 * 1024,
	maxTextTotalBytes: 512 * 1024,
};

const extensionOf = (name: string): string => {
	const base = name.slice(name.lastIndexOf('/') + 1).slice(name.lastIndexOf('\\') + 1);
	const dot = base.lastIndexOf('.');
	return dot < 0 ? '' : base.slice(dot + 1).toLowerCase();
};

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0): boolean => {
	if (bytes.length < offset + signature.length) {
		return false;
	}
	for (let index = 0; index < signature.length; index++) {
		if (bytes[offset + index] !== signature[index]) {
			return false;
		}
	}
	return true;
};

const EXTENSION_FORMATS: Readonly<Record<string, ArchiveFormat>> = {
	zip: 'zip', jar: 'zip', docx: 'zip', xlsx: 'zip', pptx: 'zip',
	tar: 'tar',
	'7z': '7z',
	rar: 'rar',
	gz: 'gzip', gzip: 'gzip', tgz: 'gzip',
	bz2: 'bzip2', tbz: 'bzip2', tbz2: 'bzip2',
	xz: 'xz', txz: 'xz',
};

/**
 * Формат архива: сначала магия байтов, потом расширение. Магия важнее — файл `.zip`, внутри
 * которого лежит 7z (или наоборот), читается тем, чем он на самом деле является.
 */
export function detectArchiveFormat(filename: string, head?: Uint8Array): ArchiveFormat {
	const bytes = head ?? new Uint8Array(0);
	if (startsWith(bytes, [0x50, 0x4B, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4B, 0x05, 0x06]) || startsWith(bytes, [0x50, 0x4B, 0x07, 0x08])) {
		return 'zip';
	}
	if (startsWith(bytes, [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C])) {
		return '7z';
	}
	if (startsWith(bytes, [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07])) {
		return 'rar';
	}
	if (startsWith(bytes, [0x1F, 0x8B])) {
		return 'gzip';
	}
	if (startsWith(bytes, [0x42, 0x5A, 0x68])) {
		return 'bzip2';
	}
	if (startsWith(bytes, [0xFD, 0x37, 0x7A, 0x58, 0x5A, 0x00])) {
		return 'xz';
	}
	// ustar кладёт метку на 257-й байт; старый tar её не имеет, и тогда решает расширение
	if (startsWith(bytes, [0x75, 0x73, 0x74, 0x61, 0x72], 257)) {
		return 'tar';
	}
	return EXTENSION_FORMATS[extensionOf(filename)] ?? 'unknown';
}

/** Расширение для временного файла: библиотекам нужно имя с правдоподобным хвостом */
export function tempFileExtensionFor(filename: string): string {
	const format = EXTENSION_FORMATS[extensionOf(filename)];
	if (format !== undefined) {
		return `.${extensionOf(filename)}`;
	}
	return '.archive';
}

export interface ArchiveNameVerdict {
	readonly safe: boolean;
	/** Человеческая причина отказа — она уходит в `skipped` и `warnings` */
	readonly reason?: string;
}

const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
const DRIVE_LETTER = /^[A-Za-z]:/;
const MAX_NAME_LENGTH = 4096;

/**
 * Проверка имени записи перед тем, как считать её содержимое.
 *
 * Каталоги (`dir/`) проходят: они безопасны и полезны в списке. Опасны абсолютные пути,
 * `..`, буква диска, обратный слэш (в zip он и есть разделитель — та же попытка выйти наружу),
 * NUL и управляющие символы в имени.
 */
export function classifyArchiveEntryName(name: string): ArchiveNameVerdict {
	if (name.length === 0) {
		return { safe: false, reason: 'пустое имя записи' };
	}
	if (name.length > MAX_NAME_LENGTH) {
		return { safe: false, reason: `слишком длинное имя записи (${name.length} символов)` };
	}
	if (name.includes('\u0000')) {
		return { safe: false, reason: 'NUL в имени записи' };
	}
	if (CONTROL_CHARS.test(name)) {
		return { safe: false, reason: 'управляющие символы в имени записи' };
	}
	if (name.includes('\\')) {
		return { safe: false, reason: 'обратный слэш в имени записи — попытка выйти за пределы распаковки' };
	}
	if (name.startsWith('/') || name.startsWith('~')) {
		return { safe: false, reason: 'абсолютный путь в имени записи' };
	}
	if (DRIVE_LETTER.test(name)) {
		return { safe: false, reason: 'буква диска в имени записи' };
	}
	const segments = name.split('/');
	if (segments.includes('..')) {
		return { safe: false, reason: 'выход из каталога (..) в имени записи' };
	}
	return { safe: true };
}

/** Решение по записи: смотреть / пропустить с причиной / остановиться совсем */
export type EntryVerdict =
	| { readonly kind: 'keep' }
	| { readonly kind: 'skip'; readonly reason: string }
	| { readonly kind: 'stop'; readonly reason: string };

/** Решение по тексту записи: читать (возможно, обрезанным) или не читать */
export type TextVerdict =
	| { readonly include: false; readonly reason: string }
	| { readonly include: true; readonly cap: number; readonly truncated: boolean };

export interface ArchiveEntryFacts {
	readonly name: string;
	/** Распакованный размер */
	readonly size: number;
	/** Сжатый размер, если контейнер его знает: нужен для проверки степени сжатия */
	readonly compressedSize?: number;
	/** Символическая или жёсткая ссылка — содержимое не читается никогда */
	readonly link?: boolean;
	readonly directory?: boolean;
}

/**
 * Бюджет одного осмотра: число записей, распакованный объём, текст. Считает только чистую
 * арифметику — сам архив не открывает, поэтому проверяется без диска.
 */
export class ArchiveBudget {

	private _count = 0;
	private _bytes = 0;
	private _textBytes = 0;
	private _stopped: string | undefined;

	constructor(private readonly _limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS) { }

	get limits(): ArchiveLimits {
		return this._limits;
	}

	get count(): number {
		return this._count;
	}

	get uncompressedBytes(): number {
		return this._bytes;
	}

	get stopped(): string | undefined {
		return this._stopped;
	}

	/** Запись попадает в список или пропускается с причиной */
	admit(facts: ArchiveEntryFacts): EntryVerdict {
		if (this._stopped !== undefined) {
			return { kind: 'stop', reason: this._stopped };
		}
		const nameVerdict = classifyArchiveEntryName(facts.name);
		if (!nameVerdict.safe) {
			return { kind: 'skip', reason: nameVerdict.reason ?? 'недопустимое имя записи' };
		}
		if (facts.link) {
			return { kind: 'skip', reason: 'символическая или жёсткая ссылка — содержимое не читается' };
		}
		if (facts.directory) {
			return { kind: 'keep' };
		}
		if (facts.size > this._limits.maxEntryBytes) {
			return { kind: 'skip', reason: `запись больше капа ${formatBytes(this._limits.maxEntryBytes)} (${formatBytes(facts.size)})` };
		}
		if (facts.compressedSize !== undefined && facts.compressedSize > 0 && facts.size / facts.compressedSize > this._limits.maxRatio) {
			return { kind: 'skip', reason: `подозрительная степень сжатия ${Math.round(facts.size / facts.compressedSize)}× при капе ${this._limits.maxRatio}×` };
		}
		if (this._count >= this._limits.maxEntries) {
			this._stopped = `достигнут кап ${this._limits.maxEntries} записей`;
			return { kind: 'stop', reason: this._stopped };
		}
		if (this._bytes + facts.size > this._limits.maxTotalUncompressedBytes) {
			this._stopped = `достигнут кап распакованного объёма ${formatBytes(this._limits.maxTotalUncompressedBytes)}`;
			return { kind: 'stop', reason: this._stopped };
		}
		this._count += 1;
		this._bytes += facts.size;
		return { kind: 'keep' };
	}

	/** Сколько текста можно взять из записи: бюджет резервируется сразу */
	admitText(size: number): TextVerdict {
		const remaining = this._limits.maxTextTotalBytes - this._textBytes;
		if (remaining <= 0) {
			return { include: false, reason: `бюджет текста ${formatBytes(this._limits.maxTextTotalBytes)} уже израсходован` };
		}
		const cap = Math.min(size, this._limits.maxTextBlockBytes, remaining);
		if (cap <= 0) {
			return { include: false, reason: 'запись пуста' };
		}
		this._textBytes += cap;
		return { include: true, cap, truncated: cap < size };
	}
}

export function formatBytes(size: number): string {
	if (size < 1024) {
		return `${size} B`;
	}
	if (size < 1024 * 1024) {
		return `${(size / 1024).toFixed(1)} KiB`;
	}
	return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Расширения, которые почти всегда текст. Список закрытый: остальное читается как двоичное */
const TEXT_EXTENSIONS = new Set([
	'txt', 'text', 'md', 'markdown', 'mdx', 'rst', 'adoc', 'json', 'jsonc', 'json5', 'ndjson',
	'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties', 'env', 'csv', 'tsv', 'log',
	'xml', 'html', 'htm', 'xhtml', 'css', 'scss', 'sass', 'less',
	'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'vue', 'svelte',
	'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cc', 'cpp', 'hpp', 'cxx', 'cs',
	'php', 'pl', 'lua', 'r', 'jl', 'scala', 'clj', 'dart', 'sql', 'graphql', 'gql',
	'sh', 'bash', 'zsh', 'fish', 'bat', 'cmd', 'ps1', 'psm1',
	'diff', 'patch', 'gitignore', 'gitattributes', 'editorconfig', 'dockerignore', 'npmrc', 'nvmrc',
	'mk', 'gradle', 'csproj', 'sln', 'plist', 'lock', 'sum', 'mod', 'workflow',
]);

/** Имена без расширения, которые всё равно текст */
const TEXT_BASENAMES = new Set([
	'license', 'licence', 'notice', 'readme', 'changelog', 'changes', 'authors', 'contributors',
	'makefile', 'dockerfile', 'procfile', 'justfile', 'gemfile', 'rakefile', 'codeowners',
]);

/** Стоит ли вообще пытаться прочитать запись как текст */
export function isArchiveTextName(name: string): boolean {
	const clean = name.endsWith('/') ? name.slice(0, -1) : name;
	const base = clean.slice(clean.lastIndexOf('/') + 1).toLowerCase();
	const extension = extensionOf(base);
	if (extension !== '' && TEXT_EXTENSIONS.has(extension)) {
		return true;
	}
	return TEXT_BASENAMES.has(base);
}

/** Управляющие байты, которых не бывает в тексте (табуляция и переводы строк разрешены) */
const DISALLOWED_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const normalizeNewlines = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

export interface ArchiveTextDecode {
	readonly text?: string;
	/** Причина, по которой байты не текст */
	readonly reason?: string;
}

/**
 * Строгий разбор текста записи: UTF-8 (с BOM или без) либо UTF-16LE с BOM. Невалидный байт —
 * это не текст: «почти utf-8» в промпте читается моделью как мусор и утекает как данные.
 */
export function decodeArchiveText(bytes: Uint8Array): ArchiveTextDecode {
	const hasUtf16Bom = bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE;
	const hasUtf8Bom = bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF;
	let decoded: string;
	try {
		if (hasUtf16Bom) {
			decoded = new TextDecoder('utf-16le').decode(bytes.subarray(2));
		} else {
			decoded = new TextDecoder('utf-8', { fatal: true }).decode(hasUtf8Bom ? bytes.subarray(3) : bytes);
		}
	} catch {
		return { reason: 'запись не текст: не UTF-8 и не UTF-16LE' };
	}
	if (DISALLOWED_CONTROLS.test(decoded)) {
		return { reason: 'запись не текст: в содержимом управляющие байты' };
	}
	return { text: normalizeNewlines(decoded) };
}

/** Запись листинга 7z: то, что нужно для бюджета и чтения `x -so` */
export interface SevenZipListEntry {
	readonly name: string;
	readonly size: number;
	readonly compressedSize?: number;
	readonly directory: boolean;
	readonly linkTarget?: string;
}

/** `Attributes` в 7z: старший бит каталога плюс POSIX-режим, если архив его сохранил */
const SEVEN_ZIP_BLOCK_SEPARATOR = /\r?\n\r?\n/;

/**
 * Разбор `7z l -slt -ba`: блоки «ключ = значение», разделённые пустой строкой.
 *
 * `-ba` убирает шапку, но разные сборки 7-Zip всё равно печатают свои строки, поэтому блок без
 * `Path` просто игнорируется: неизвестный ключ не должен ломать список.
 */
export function parseSevenZipListing(stdout: string): SevenZipListEntry[] {
	const entries: SevenZipListEntry[] = [];
	for (const block of stdout.split(SEVEN_ZIP_BLOCK_SEPARATOR)) {
		const fields = new Map<string, string>();
		for (const line of block.split(/\r?\n/)) {
			const eq = line.indexOf('=');
			if (eq <= 0) {
				continue;
			}
			const key = line.slice(0, eq).trim();
			if (key === '') {
				continue;
			}
			fields.set(key, line.slice(eq + 1).trim());
		}
		const name = fields.get('Path');
		if (name === undefined || name === '') {
			continue;
		}
		const linkTarget = fields.get('Symbolic Link') ?? fields.get('Hard Link') ?? '';
		const attributes = fields.get('Attributes') ?? '';
		// 7z помечает каталоги буквой D в атрибутах и `+` в поле Folder
		const directory = fields.get('Folder') === '+' || attributes.startsWith('D');
		entries.push({
			name,
			size: toByteCount(fields.get('Size')),
			compressedSize: fields.has('Packed Size') ? toByteCount(fields.get('Packed Size')) : undefined,
			directory,
			linkTarget: linkTarget === '' ? undefined : linkTarget,
		});
	}
	return entries;
}

function toByteCount(value: string | undefined): number {
	if (value === undefined || value === '') {
		return 0;
	}
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/** Формат понимаем сами, без системного бинаря */
export function isSelfReadableArchive(format: ArchiveFormat): boolean {
	return format === 'zip' || format === 'tar';
}

/** Формат читается только системным 7z/7zz */
export function needsSevenZip(format: ArchiveFormat): boolean {
	return format === '7z' || format === 'rar' || format === 'gzip' || format === 'bzip2' || format === 'xz' || format === 'unknown';
}

/** Сколько текстовых членов вообще пытаемся прочитать через `x -so` — один процесс на запись */
export const MAX_SEVEN_ZIP_TEXT_READS = 20;

/** Ограничить список записей перед возвратом: даже при сбое капа окно не должно получить мегабайты JSON */
export function limitInspectionEntries(entries: readonly ArchiveEntry[], limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS): ArchiveEntry[] {
	return entries.length <= limits.maxEntries ? [...entries] : entries.slice(0, limits.maxEntries);
}

// --- центральный каталог zip ------------------------------------------------

/**
 * Разбор центрального каталога zip до `yauzl`.
 *
 * WHY: `yauzl` с `lazyEntries` падает целиком на первой же записи с именем вида `../evil.txt`
 * (`invalid relative path` — проверка живёт внутри библиотеки, до нашего `classify`), и вместе с
 * опасной записью теряются все безопасные: `ok.txt` просто не доезжает до списка. Поэтому
 * каталог читается заранее: опасные записи уходят в `skipped` с причиной, а библиотеке достаётся
 * копия без них.
 *
 * Разбор намеренно узкий: zip64 и всё нестандартное не переписывается — тогда `yauzl` получает
 * исходные байты, и поведение остаётся прежним, а не превращается в «архив не открылся».
 */

const ZIP_LOCAL_HEADER_SIGNATURE = 0x04034B50;
const ZIP_CENTRAL_HEADER_SIGNATURE = 0x02014B50;
const ZIP_EOCD_SIGNATURE = 0x06054B50;
const ZIP_EOCD_BYTES = 22;
const ZIP_LOCAL_HEADER_BYTES = 30;
const ZIP_CENTRAL_HEADER_BYTES = 46;
const ZIP_MAX_COMMENT_BYTES = 0xFFFF;
/** Флаг «имя в UTF-8» в general purpose bit flag */
const ZIP_NAME_UTF8_FLAG = 0x0800;
/** Заглушка zip64 в 32-битных полях: такие записи сами не переписываем */
const ZIP_WIDE_SENTINEL = 0xFFFFFFFF;

/** Запись, исключённая из копии: в отчёте она получает причину пропуска */
export interface ZipExcludedEntry {
	readonly name: string;
	readonly size: number;
	readonly reason: string;
}

export interface PreparedZip {
	/** Байты для `yauzl`: исходные, если исключать нечего, иначе копия без опасных записей */
	readonly bytes: Uint8Array;
	/** Записи, которых в копии нет; их судьбу решает вызывающий */
	readonly excluded: readonly ZipExcludedEntry[];
}

interface ZipCentralRecord {
	readonly name: string;
	readonly size: number;
	/** Смещение заголовка этой записи в центральном каталоге */
	readonly centralOffset: number;
	/** Полная длина записи каталога вместе с именем, extra и комментарием */
	readonly centralLength: number;
	readonly nameLength: number;
	readonly localOffset: number;
	readonly compressedSize: number;
	/** Причина, по которой имя записи нельзя отдавать библиотеке */
	readonly unsafeReason?: string;
}

function readZipUint16(bytes: Uint8Array, offset: number): number {
	return bytes[offset] | (bytes[offset + 1] << 8);
}

function readZipUint32(bytes: Uint8Array, offset: number): number {
	return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function writeZipUint16(bytes: Uint8Array, offset: number, value: number): void {
	bytes[offset] = value & 0xFF;
	bytes[offset + 1] = (value >>> 8) & 0xFF;
}

function writeZipUint32(bytes: Uint8Array, offset: number, value: number): void {
	bytes[offset] = value & 0xFF;
	bytes[offset + 1] = (value >>> 8) & 0xFF;
	bytes[offset + 2] = (value >>> 16) & 0xFF;
	bytes[offset + 3] = (value >>> 24) & 0xFF;
}

function asciiOfBytes(bytes: Uint8Array): string {
	let text = '';
	for (const byte of bytes) {
		text += String.fromCharCode(byte);
	}
	return text;
}

/**
 * Имя записи в том виде, в каком его увидит `yauzl`: при флаге 0x800 — UTF-8, иначе байты
 * один-к-одному. Для поиска `..`, `\` и `/` байтовое чтение точнее любой таблицы CP437.
 */
function zipNameOfBytes(bytes: Uint8Array, flags: number): string {
	if ((flags & ZIP_NAME_UTF8_FLAG) === 0) {
		return asciiOfBytes(bytes);
	}
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		return new TextDecoder('utf-8').decode(bytes);
	}
}

/** EOCD ищется с конца: комментарий архива бывает любой длины, до 64 KiB */
function findZipEndOfCentralDirectory(bytes: Uint8Array): number | undefined {
	if (bytes.length < ZIP_EOCD_BYTES) {
		return undefined;
	}
	const last = bytes.length - ZIP_EOCD_BYTES;
	const first = Math.max(0, last - ZIP_MAX_COMMENT_BYTES);
	for (let offset = last; offset >= first; offset--) {
		if (readZipUint32(bytes, offset) !== ZIP_EOCD_SIGNATURE) {
			continue;
		}
		const commentLength = readZipUint16(bytes, offset + 20);
		if (offset + ZIP_EOCD_BYTES + commentLength <= bytes.length) {
			return offset;
		}
	}
	return undefined;
}

/**
 * Записи центрального каталога с вердиктом по имени. `undefined` — каталог не разобрался
 * (zip64, битый контейнер): тогда решает `yauzl`, как раньше.
 */
function scanZipCentralDirectory(bytes: Uint8Array): ZipCentralRecord[] | undefined {
	const eocd = findZipEndOfCentralDirectory(bytes);
	if (eocd === undefined) {
		return undefined;
	}
	const total = readZipUint16(bytes, eocd + 10);
	const size = readZipUint32(bytes, eocd + 12);
	const start = readZipUint32(bytes, eocd + 16);
	if (total === 0xFFFF || size === ZIP_WIDE_SENTINEL || start === ZIP_WIDE_SENTINEL || start + size > bytes.length) {
		return undefined;
	}

	const records: ZipCentralRecord[] = [];
	let cursor = start;
	for (let index = 0; index < total; index++) {
		if (cursor + ZIP_CENTRAL_HEADER_BYTES > bytes.length || readZipUint32(bytes, cursor) !== ZIP_CENTRAL_HEADER_SIGNATURE) {
			return undefined;
		}
		const flags = readZipUint16(bytes, cursor + 8);
		const compressedSize = readZipUint32(bytes, cursor + 20);
		const uncompressedSize = readZipUint32(bytes, cursor + 24);
		const nameLength = readZipUint16(bytes, cursor + 28);
		const extraLength = readZipUint16(bytes, cursor + 30);
		const commentLength = readZipUint16(bytes, cursor + 32);
		const localOffset = readZipUint32(bytes, cursor + 42);
		const centralLength = ZIP_CENTRAL_HEADER_BYTES + nameLength + extraLength + commentLength;
		if (cursor + centralLength > bytes.length) {
			return undefined;
		}
		if (compressedSize === ZIP_WIDE_SENTINEL || uncompressedSize === ZIP_WIDE_SENTINEL || localOffset === ZIP_WIDE_SENTINEL) {
			return undefined;
		}
		const nameStart = cursor + ZIP_CENTRAL_HEADER_BYTES;
		const name = zipNameOfBytes(bytes.subarray(nameStart, nameStart + nameLength), flags);
		const verdict = classifyArchiveEntryName(name);
		records.push({
			name,
			size: uncompressedSize,
			centralOffset: cursor,
			centralLength,
			nameLength,
			localOffset,
			compressedSize,
			unsafeReason: verdict.safe ? undefined : (verdict.reason ?? 'недопустимое имя записи'),
		});
		cursor += centralLength;
	}
	return records;
}

/**
 * Локальный заголовок должен сходиться с каталогом: имя в нём — то, что читает распаковщик, и
 * расхождение («в каталоге `ok.txt`, в заголовке `../../.bashrc`») это подмена, а не мелочь.
 */
function localHeaderProblem(bytes: Uint8Array, record: ZipCentralRecord): string | undefined {
	if (record.localOffset + ZIP_LOCAL_HEADER_BYTES > bytes.length) {
		return 'локальный заголовок записи выходит за пределы архива';
	}
	if (readZipUint32(bytes, record.localOffset) !== ZIP_LOCAL_HEADER_SIGNATURE) {
		return 'локальный заголовок записи не найден';
	}
	const nameLength = readZipUint16(bytes, record.localOffset + 26);
	const localNameStart = record.localOffset + ZIP_LOCAL_HEADER_BYTES;
	const localNameEnd = localNameStart + nameLength;
	if (localNameEnd > bytes.length) {
		return 'имя в локальном заголовке выходит за пределы архива';
	}
	const centralNameStart = record.centralOffset + ZIP_CENTRAL_HEADER_BYTES;
	if (nameLength !== record.nameLength) {
		return 'имя в локальном заголовке не совпадает с центральным каталогом';
	}
	for (let index = 0; index < nameLength; index++) {
		if (bytes[localNameStart + index] !== bytes[centralNameStart + index]) {
			return 'имя в локальном заголовке не совпадает с центральным каталогом';
		}
	}
	return undefined;
}

function concatZipBytes(parts: readonly Uint8Array[]): Uint8Array {
	let total = 0;
	for (const part of parts) {
		total += part.length;
	}
	const result = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

/**
 * Подготовка zip для `yauzl`: если опасные имена есть, собирается копия без них (локальные
 * заголовки и данные безопасных записей переносятся байт в байт, центральный каталог
 * пересобирается со сдвинутыми смещениями). Если исключать нечего, возвращаются исходные байты —
 * лишняя копия на каждый обычный архив не нужна.
 */
export function prepareZipForYauzl(bytes: Uint8Array): PreparedZip | undefined {
	const records = scanZipCentralDirectory(bytes);
	if (records === undefined) {
		return undefined;
	}
	const screened = records.map(record => ({ record, problem: record.unsafeReason ?? localHeaderProblem(bytes, record) }));
	if (screened.every(item => item.problem === undefined)) {
		return { bytes, excluded: [] };
	}

	const excluded: ZipExcludedEntry[] = [];
	const parts: Uint8Array[] = [];
	const centralParts: Uint8Array[] = [];
	let offset = 0;

	for (const item of screened) {
		if (item.problem !== undefined) {
			excluded.push({ name: item.record.name, size: item.record.size, reason: item.problem });
			continue;
		}
		const localLength = ZIP_LOCAL_HEADER_BYTES + readZipUint16(bytes, item.record.localOffset + 26) + readZipUint16(bytes, item.record.localOffset + 28);
		const dataEnd = item.record.localOffset + localLength + item.record.compressedSize;
		if (dataEnd > bytes.length || offset + localLength + item.record.compressedSize > ZIP_WIDE_SENTINEL) {
			// Структура не сходится — копию не делаем, пусть архив читается как раньше
			return undefined;
		}
		parts.push(bytes.subarray(item.record.localOffset, item.record.localOffset + localLength));
		parts.push(bytes.subarray(item.record.localOffset + localLength, dataEnd));
		const central = new Uint8Array(item.record.centralLength);
		central.set(bytes.subarray(item.record.centralOffset, item.record.centralOffset + item.record.centralLength));
		writeZipUint32(central, 42, offset);
		centralParts.push(central);
		offset += localLength + item.record.compressedSize;
	}

	const centralBytes = concatZipBytes(centralParts);
	const end = new Uint8Array(ZIP_EOCD_BYTES);
	writeZipUint32(end, 0, ZIP_EOCD_SIGNATURE);
	writeZipUint16(end, 8, centralParts.length);
	writeZipUint16(end, 10, centralParts.length);
	writeZipUint32(end, 12, centralBytes.length);
	writeZipUint32(end, 16, offset);
	return { bytes: concatZipBytes([...parts, centralBytes, end]), excluded };
}
