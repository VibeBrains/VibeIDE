/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Осмотр архива в главном процессе: единственное место, где есть диск и процессы.
 *
 * Почему именно здесь: `yauzl` и `tar` — обычные Node-библиотеки, а 7z/rar читает системный
 * распаковщик. Окну такое недоступно, и это правильно: там нет ни диска, ни права запускать
 * процессы.
 *
 * Что мы НЕ делаем:
 *  - не распаковываем дерево в каталог пользователя: 7z/rar читаются `x -so` (поток в stdout),
 *    zip/tar — потоково, и содержимое живёт только в памяти до капа;
 *  - не запускаем через оболочку: только `spawn(binary, args)`, `shell: false`;
 *  - не открываем вложенные архивы: осматривается только верхний уровень;
 *  - не превращаем сбой одной записи в отказ от всего архива: причина становится `warning`.
 *
 * Временный файл нужен библиотекам (yauzl/tar/7z берут путь, а не память). Он лежит в
 * собственном каталоге внутри `os.tmpdir()` с случайным именем от `mkdtemp` и удаляется в
 * `finally` — на диске пользователя не остаётся ничего.
 */

import { spawn } from 'child_process';
import { constants as fsConstants, promises as fs } from 'fs';
import { tmpdir } from 'os';
import * as tar from 'tar';
import type { Entry, ZipFile } from 'yauzl';
import { dirname, join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import {
	ArchiveBudget,
	ArchiveEntry,
	ArchiveFormat,
	ArchiveInspectRequest,
	ArchiveInspectWireRequest,
	ArchiveInspection,
	ArchiveLimits,
	ArchiveTextBlock,
	ZipExcludedEntry,
	DEFAULT_ARCHIVE_LIMITS,
	MAX_SEVEN_ZIP_TEXT_READS,
	decodeArchiveText,
	detectArchiveFormat,
	formatBytes,
	isArchiveTextName,
	isSelfReadableArchive,
	limitInspectionEntries,
	needsSevenZip,
	parseSevenZipListing,
	prepareZipForYauzl,
	tempFileExtensionFor,
} from '../common/archiveInspector.js';

/** Сколько предупреждений показываем: остальное — счётчиком, иначе манифест превращается в лог */
const MAX_WARNINGS = 64;
/** Сколько байт stderr 7-Zip попадает в текст ошибки */
const STDERR_TAIL_BYTES = 2048;
/** Сколько байт stdout одного запуска 7-Zip держим в памяти */
const MAX_TOOL_STDOUT_BYTES = 32 * 1024 * 1024;

export interface ArchiveToolRunResult {
	readonly code: number;
	readonly stdout: Uint8Array;
	readonly stderr: string;
}

/** Найденный системный распаковщик: имя нужно для честного манифеста (`7z` или `7zz`) */
export interface ArchiveToolBinary {
	readonly binary: string;
	readonly name: string;
}

/**
 * Запуск системного 7z/7zz. Вынесен в интерфейс, чтобы тесты проверяли «бинаря нет» и
 * «бинарь ответил ошибкой» без установленного 7-Zip.
 */
export interface ArchiveToolRunner {
	locate(): Promise<ArchiveToolBinary | undefined>;
	run(binary: string, args: readonly string[], signal: AbortSignal): Promise<ArchiveToolRunResult>;
}

export interface ArchiveInspectorDeps {
	readonly limits?: ArchiveLimits;
	readonly runner?: ArchiveToolRunner;
	/** Куда класть временный каталог — по умолчанию `os.tmpdir()` */
	readonly tempRoot?: string;
	readonly log?: (message: string) => void;
}

/** То, что видит главный процесс по проводу IPC: байты едут base64 (см. `ArchiveInspectWireRequest`) */
export class ArchiveInspectorMainService {

	private readonly _deps: ArchiveInspectorDeps;

	constructor(deps: ArchiveInspectorDeps = {}) {
		this._deps = deps;
	}

	async inspect(request: ArchiveInspectWireRequest): Promise<ArchiveInspection> {
		const filename = typeof request?.filename === 'string' ? request.filename : '';
		const bytesBase64 = typeof request?.bytesBase64 === 'string' ? request.bytesBase64 : '';
		return inspectArchive({ filename, bytes: decodeBase64(bytesBase64) }, this._deps);
	}
}

function decodeBase64(value: string): Uint8Array {
	if (value === '') {
		return new Uint8Array(0);
	}
	return new Uint8Array(Buffer.from(value, 'base64'));
}

interface InspectionState {
	format: ArchiveFormat;
	tool: string | undefined;
	readonly entries: ArchiveEntry[];
	readonly textBlocks: ArchiveTextBlock[];
	readonly warnings: string[];
	readonly errors: string[];
	truncated: boolean;
}

function addWarning(state: InspectionState, message: string): void {
	// Одинаковые причины повторяются на каждой записи: список предупреждений — не счётчик
	if (state.warnings.includes(message)) {
		return;
	}
	if (state.warnings.length < MAX_WARNINGS) {
		state.warnings.push(message);
		return;
	}
	if (state.warnings.length === MAX_WARNINGS) {
		state.warnings.push('дальше предупреждения не записывались: достигнут предел их числа');
	}
}

function finish(state: InspectionState, limits: ArchiveLimits): ArchiveInspection {
	return {
		format: state.format,
		entries: limitInspectionEntries(state.entries, limits),
		textBlocks: [...state.textBlocks],
		warnings: [...state.warnings],
		errors: [...state.errors],
		tool: state.tool,
		truncated: state.truncated || undefined,
	};
}

function reasonOf(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}

/**
 * Осмотр архива по байтам. Путь не принимается вовсе: браузер отдаёт `File`, у него есть только
 * имя и содержимое, и полагаться на серверный путь было бы неверно в вебе.
 */
export async function inspectArchive(request: ArchiveInspectRequest, deps: ArchiveInspectorDeps = {}): Promise<ArchiveInspection> {
	const limits = deps.limits ?? DEFAULT_ARCHIVE_LIMITS;
	const bytes = request.bytes;
	const state: InspectionState = {
		format: detectArchiveFormat(request.filename, bytes.subarray(0, 512)),
		tool: undefined,
		entries: [],
		textBlocks: [],
		warnings: [],
		errors: [],
		truncated: false,
	};

	if (bytes.length === 0) {
		state.errors.push('архив пуст: в файле нет ни одного байта');
		return finish(state, limits);
	}
	if (bytes.length > limits.maxArchiveBytes) {
		state.errors.push(`архив больше капа ${formatBytes(limits.maxArchiveBytes)} (${formatBytes(bytes.length)})`);
		return finish(state, limits);
	}

	const controller = new AbortController();
	const budget = new ArchiveBudget(limits);
	const runner = deps.runner ?? createSystemArchiveToolRunner();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, limits.timeoutMs);

	// Свой каталог на каждый осмотр: `mkdtemp` гарантирует случайность и уникальность имени,
	// поэтому подсунуть чужой файл на место нашего нельзя.
	const work = (async () => {
		const dir = await fs.mkdtemp(join(deps.tempRoot ?? tmpdir(), 'vibeide-archive-'));
		const file = join(dir, `content${tempFileExtensionFor(request.filename)}`);
		try {
			await fs.writeFile(file, bytes);
			await readArchive(file, bytes, state, budget, controller.signal, runner);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	})().catch(error => {
		state.errors.push(`архив не прочитан: ${reasonOf(error)}`);
		deps.log?.(`[VibeArchiveInspector] осмотр не удался: ${reasonOf(error)}`);
	});

	try {
		await Promise.race([
			work,
			new Promise<void>(resolve => controller.signal.addEventListener('abort', () => resolve(), { once: true })),
		]);
	} finally {
		clearTimeout(timer);
		controller.abort();
	}

	if (timedOut) {
		state.truncated = true;
		addWarning(state, `чтение архива прервано по таймауту ${limits.timeoutMs} мс — список неполный`);
	}
	if (budget.stopped !== undefined) {
		state.truncated = true;
		addWarning(state, `${budget.stopped}: остальные записи не смотрели`);
	}
	return finish(state, limits);
}

async function readArchive(
	file: string,
	bytes: Uint8Array,
	state: InspectionState,
	budget: ArchiveBudget,
	signal: AbortSignal,
	runner: ArchiveToolRunner,
): Promise<void> {
	if (isSelfReadableArchive(state.format)) {
		try {
			if (state.format === 'zip') {
				await readZip(file, bytes, state, budget, signal);
			} else {
				await readTar(file, state, budget, signal);
			}
			return;
		} catch (error) {
			state.errors.push(`${state.format} не прочитан: ${reasonOf(error)}`);
			// Битый контейнер ещё может поддаться 7-Zip: пробуем, но не выдаём это за успех
			if (await readWithSevenZip(file, state, budget, signal, runner)) {
				addWarning(state, `${state.format} не прочитан собственной библиотекой — список взят у 7-Zip`);
			}
			return;
		}
	}
	if (needsSevenZip(state.format)) {
		await readWithSevenZip(file, state, budget, signal, runner);
	}
}

// --- zip -------------------------------------------------------------------

/**
 * Открытие zip. `validateEntrySizes: false` — чтобы завышенный размер в заголовке (бомба) не рвал
 * поток: размер всё равно проверяет бюджет, а несоответствие не должно обнулять весь архив.
 */
async function openZip(file: string): Promise<ZipFile> {
	const { open } = await import('yauzl');
	return new Promise<ZipFile>((resolve, reject) => {
		open(file, { lazyEntries: true, autoClose: true, decodeStrings: true, validateEntrySizes: false }, (error: Error | null | undefined, opened: ZipFile | undefined) => {
			if (error ?? !opened) {
				reject(error ?? new Error('zip не открылся'));
				return;
			}
			resolve(opened);
		});
	});
}

/**
 * Чтение zip. Опасные записи (`..`, абсолютный путь, подмена имени в локальном заголовке)
 * вырезаются из центрального каталога заранее: `yauzl` падает на них сам, до нашего `classify`,
 * и унёс бы с собой все остальные записи. Исключённые записи попадают в список как `skipped` с
 * причиной, безопасные читаются из копии как обычно.
 */
async function readZip(file: string, bytes: Uint8Array, state: InspectionState, budget: ArchiveBudget, signal: AbortSignal): Promise<void> {
	let path = file;
	const prepared = prepareZipForYauzl(bytes);
	if (prepared !== undefined && prepared.excluded.length > 0) {
		for (const excluded of prepared.excluded) {
			reportExcludedZipEntry(state, excluded);
		}
		path = join(dirname(file), 'safe.zip');
		await fs.writeFile(path, prepared.bytes);
	}
	const zipfile = await openZip(path);
	state.tool = 'zip';

	await new Promise<void>((resolve, reject) => {
		let settled = false;
		const done = (error?: unknown): void => {
			if (settled) {
				return;
			}
			settled = true;
			try {
				zipfile.close();
			} catch {
				// архив уже закрыт — закрывать нечего
			}
			if (error === undefined) {
				resolve();
			} else {
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		};

		zipfile.on('error', (error: Error) => done(error));
		zipfile.on('end', () => done());
		zipfile.on('entry', (entry: Entry) => {
			void handleZipEntry(zipfile, entry, state, budget, signal).then(
				() => {
					if (!settled) {
						zipfile.readEntry();
					}
				},
				(error: unknown) => {
					// Одна запись не должна обнулять архив: битый поток или бомба — это `skipped`
					state.entries.push({ name: entry.fileName, size: entry.uncompressedSize, skipped: `запись не прочитана: ${reasonOf(error)}` });
					addWarning(state, `${entry.fileName}: запись не прочитана: ${reasonOf(error)}`);
					if (!settled) {
						zipfile.readEntry();
					}
				},
			);
		});
		zipfile.readEntry();
	});
}

/** Исключённая из копии запись: причина уже сформулирована классификатором имён */
function reportExcludedZipEntry(state: InspectionState, excluded: ZipExcludedEntry): void {
	state.entries.push({ name: excluded.name, size: excluded.size, skipped: excluded.reason });
	addWarning(state, `${excluded.name}: ${excluded.reason}`);
}

/** POSIX-режим из внешних атрибутов zip: 0xA000 — символическая ссылка */
const ZIP_UNIX_MODE_MASK = 0xF000;
const ZIP_UNIX_SYMLINK = 0xA000;

async function handleZipEntry(
	zipfile: ZipFile,
	entry: Entry,
	state: InspectionState,
	budget: ArchiveBudget,
	signal: AbortSignal,
): Promise<void> {
	if (signal.aborted) {
		return;
	}
	const name = entry.fileName;
	const size = entry.uncompressedSize;
	const directory = name.endsWith('/');
	const link = ((entry.externalFileAttributes >>> 16) & ZIP_UNIX_MODE_MASK) === ZIP_UNIX_SYMLINK;
	const verdict = budget.admit({ name, size, compressedSize: entry.compressedSize, link, directory });

	if (verdict.kind === 'stop') {
		state.truncated = true;
		addWarning(state, `${verdict.reason}: остальные записи не смотрели`);
		return;
	}
	if (verdict.kind === 'skip') {
		state.entries.push({ name, size, skipped: verdict.reason });
		addWarning(state, `${name}: ${verdict.reason}`);
		return;
	}
	if (directory) {
		state.entries.push({ name, size: 0, skipped: 'каталог' });
		return;
	}
	if (!isArchiveTextName(name)) {
		state.entries.push({ name, size });
		return;
	}

	const textVerdict = budget.admitText(size);
	if (!textVerdict.include) {
		state.entries.push({ name, size, skipped: textVerdict.reason });
		addWarning(state, `${name}: ${textVerdict.reason}`);
		return;
	}
	const read = await readZipStream(zipfile, entry, textVerdict.cap);
	const decoded = decodeArchiveText(read.bytes);
	if (decoded.text === undefined) {
		state.entries.push({ name, size, skipped: decoded.reason });
		addWarning(state, `${name}: ${decoded.reason}`);
		return;
	}
	const truncated = read.truncated || textVerdict.truncated;
	state.entries.push({ name, size, truncated: truncated || undefined });
	state.textBlocks.push({ name, text: decoded.text, truncated: truncated || undefined });
}

interface CappedRead {
	readonly bytes: Uint8Array;
	readonly truncated: boolean;
}

/** Чтение записи zip потоком: собираем не больше `cap` байт, остальное дочитываем в пустоту */
function readZipStream(zipfile: ZipFile, entry: Entry, cap: number): Promise<CappedRead> {
	return new Promise<CappedRead>((resolve, reject) => {
		zipfile.openReadStream(entry, (error: Error | null | undefined, stream) => {
			if (error ?? !stream) {
				reject(error ?? new Error('поток записи не открылся'));
				return;
			}
			const chunks: Buffer[] = [];
			let collected = 0;
			let truncated = false;
			let settled = false;
			const settle = (failure?: unknown): void => {
				if (settled) {
					return;
				}
				settled = true;
				if (failure === undefined) {
					resolve({ bytes: Buffer.concat(chunks, collected), truncated });
				} else {
					reject(failure instanceof Error ? failure : new Error(String(failure)));
				}
			};
			stream.on('data', (chunk: Buffer) => {
				const room = cap - collected;
				if (chunk.length > room) {
					if (room > 0) {
						chunks.push(chunk.subarray(0, room));
						collected += room;
					}
					truncated = true;
					return;
				}
				chunks.push(chunk);
				collected += chunk.length;
			});
			stream.on('error', (streamError: Error) => settle(streamError));
			stream.on('end', () => settle());
		});
	});
}

// --- tar -------------------------------------------------------------------

/** Минимум от `tar.ReadEntry`, которым мы пользуемся: так тест не тянет типы node-tar */
interface TarEntryLike {
	readonly path: string;
	readonly size: number;
	readonly type: string;
	on(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
	on(event: 'end', listener: () => void): unknown;
	resume(): unknown;
}

async function readTar(file: string, state: InspectionState, budget: ArchiveBudget, signal: AbortSignal): Promise<void> {
	state.tool = 'tar';
	let stopped = false;
	await tar.list({
		file,
		onentry: (raw: unknown) => {
			const entry = raw as TarEntryLike;
			if (signal.aborted || stopped) {
				entry.resume();
				return;
			}
			stopped = handleTarEntry(entry, state, budget) === 'stop';
		},
	});
}

function handleTarEntry(entry: TarEntryLike, state: InspectionState, budget: ArchiveBudget): 'continue' | 'stop' {
	const name = String(entry.path ?? '');
	const directory = entry.type === 'Directory' || name.endsWith('/');
	const link = entry.type === 'SymbolicLink' || entry.type === 'Link';
	const size = Number.isFinite(entry.size) ? entry.size : 0;
	const verdict = budget.admit({ name, size, link, directory });

	if (verdict.kind === 'stop') {
		state.truncated = true;
		addWarning(state, `${verdict.reason}: остальные записи не смотрели`);
		entry.resume();
		return 'stop';
	}
	if (verdict.kind === 'skip') {
		state.entries.push({ name, size, skipped: verdict.reason });
		addWarning(state, `${name}: ${verdict.reason}`);
		entry.resume();
		return 'continue';
	}
	if (directory) {
		state.entries.push({ name, size: 0, skipped: 'каталог' });
		entry.resume();
		return 'continue';
	}
	if (link) {
		entry.resume();
		return 'continue';
	}
	if (!isArchiveTextName(name)) {
		state.entries.push({ name, size });
		entry.resume();
		return 'continue';
	}

	const textVerdict = budget.admitText(size);
	if (!textVerdict.include) {
		state.entries.push({ name, size, skipped: textVerdict.reason });
		addWarning(state, `${name}: ${textVerdict.reason}`);
		entry.resume();
		return 'continue';
	}

	const chunks: Uint8Array[] = [];
	let collected = 0;
	let truncated = textVerdict.truncated;
	entry.on('data', (chunk: Uint8Array) => {
		const room = textVerdict.cap - collected;
		if (chunk.length > room) {
			if (room > 0) {
				chunks.push(chunk.subarray(0, room));
				collected += room;
			}
			// Дальше только дочитываем: обрывать поток на середине значит ломать разбор архива
			truncated = true;
			return;
		}
		chunks.push(chunk);
		collected += chunk.length;
	});
	entry.on('end', () => {
		const decoded = decodeArchiveText(Buffer.concat(chunks, collected));
		if (decoded.text === undefined) {
			state.entries.push({ name, size, skipped: decoded.reason });
			addWarning(state, `${name}: ${decoded.reason}`);
			return;
		}
		state.entries.push({ name, size, truncated: truncated || undefined });
		state.textBlocks.push({ name, text: decoded.text, truncated: truncated || undefined });
	});
	return 'continue';
}

// --- 7z / rar --------------------------------------------------------------

/**
 * Листинг и чтение записей системным 7-Zip. Ничего не распаковывается в каталог: `x -so`
 * отдаёт содержимое записи в stdout. Нет бинаря — честное предупреждение, архив остаётся принятым.
 */
async function readWithSevenZip(
	file: string,
	state: InspectionState,
	budget: ArchiveBudget,
	signal: AbortSignal,
	runner: ArchiveToolRunner,
): Promise<boolean> {
	let located: ArchiveToolBinary | undefined;
	try {
		located = await runner.locate();
	} catch (error) {
		addWarning(state, `поиск 7z/7zz не удался: ${reasonOf(error)}`);
		return false;
	}
	if (located === undefined) {
		addWarning(state, '7z/7zz не найден в системе: список записей и текст не прочитаны, архив принят без содержимого');
		return false;
	}
	state.tool = located.name;

	const listing = await runner.run(located.binary, ['l', '-slt', '-ba', '--', file], signal);
	if (listing.code !== 0) {
		state.errors.push(`${located.name} не смог прочитать архив (код ${listing.code})${stderrTail(listing.stderr)}`);
		return false;
	}

	const parsed = parseSevenZipListing(Buffer.from(listing.stdout).toString('utf8'));
	if (parsed.length === 0) {
		addWarning(state, `${located.name} не показал ни одной записи — возможно, архив пуст или формат не поддержан`);
	}

	let textReads = 0;
	for (const item of parsed) {
		if (signal.aborted) {
			state.truncated = true;
			return true;
		}
		const verdict = budget.admit({
			name: item.name,
			size: item.size,
			compressedSize: item.compressedSize,
			link: item.linkTarget !== undefined,
			directory: item.directory,
		});
		if (verdict.kind === 'stop') {
			state.truncated = true;
			addWarning(state, `${verdict.reason}: остальные записи не смотрели`);
			return true;
		}
		if (verdict.kind === 'skip') {
			state.entries.push({ name: item.name, size: item.size, skipped: verdict.reason });
			addWarning(state, `${item.name}: ${verdict.reason}`);
			continue;
		}
		if (item.directory) {
			state.entries.push({ name: item.name, size: 0, skipped: 'каталог' });
			continue;
		}
		if (!isArchiveTextName(item.name)) {
			state.entries.push({ name: item.name, size: item.size });
			continue;
		}
		if (textReads >= MAX_SEVEN_ZIP_TEXT_READS) {
			state.entries.push({ name: item.name, size: item.size, skipped: `текст читается не больше чем из ${MAX_SEVEN_ZIP_TEXT_READS} записей` });
			continue;
		}
		const textVerdict = budget.admitText(item.size);
		if (!textVerdict.include) {
			state.entries.push({ name: item.name, size: item.size, skipped: textVerdict.reason });
			addWarning(state, `${item.name}: ${textVerdict.reason}`);
			continue;
		}
		textReads += 1;

		const read = await runner.run(located.binary, ['x', '-so', '-y', '--', file, item.name], signal);
		if (read.code !== 0) {
			addWarning(state, `${item.name}: ${located.name} не отдал содержимое (код ${read.code})${stderrTail(read.stderr)}`);
			state.entries.push({ name: item.name, size: item.size, skipped: 'содержимое не прочитано' });
			continue;
		}
		const capped = read.stdout.length > textVerdict.cap ? read.stdout.subarray(0, textVerdict.cap) : read.stdout;
		const decoded = decodeArchiveText(capped);
		if (decoded.text === undefined) {
			state.entries.push({ name: item.name, size: item.size, skipped: decoded.reason });
			addWarning(state, `${item.name}: ${decoded.reason}`);
			continue;
		}
		const truncated = read.stdout.length > textVerdict.cap || textVerdict.truncated;
		state.entries.push({ name: item.name, size: item.size, truncated: truncated || undefined });
		state.textBlocks.push({ name: item.name, text: decoded.text, truncated: truncated || undefined });
	}
	return true;
}

function stderrTail(stderr: string): string {
	const trimmed = stderr.trim();
	if (trimmed === '') {
		return '';
	}
	return `: ${trimmed.length > STDERR_TAIL_BYTES ? trimmed.slice(-STDERR_TAIL_BYTES) : trimmed}`;
}

// --- системный 7z/7zz ------------------------------------------------------

const SEVEN_ZIP_NAMES = isWindows ? ['7z.exe', '7zz.exe', '7za.exe'] : ['7zz', '7z', '7za'];
/** Где Homebrew и системные пакеты кладут бинарь, даже если PATH у приложения урезан (запуск из Dock) */
const SEVEN_ZIP_EXTRA_DIRS = isWindows
	? ['C:\\Program Files\\7-Zip', 'C:\\Program Files (x86)\\7-Zip']
	: ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/opt/local/bin'];

/**
 * Реализация запуска: `spawn` без оболочки. `shell: false` здесь не украшение — имя записи
 * внутри архива приходит из файла и не должно попадать в командную строку оболочки.
 */
export function createSystemArchiveToolRunner(env: NodeJS.ProcessEnv = process.env): ArchiveToolRunner {
	return {
		async locate(): Promise<ArchiveToolBinary | undefined> {
			const dirs = new Set<string>();
			for (const dir of (env.PATH ?? '').split(isWindows ? ';' : ':')) {
				if (dir !== '') {
					dirs.add(dir);
				}
			}
			for (const dir of SEVEN_ZIP_EXTRA_DIRS) {
				dirs.add(dir);
			}
			for (const dir of dirs) {
				for (const name of SEVEN_ZIP_NAMES) {
					const candidate = join(dir, name);
					if (await isExecutable(candidate)) {
						return { binary: candidate, name: name.replace(/\.exe$/i, '') };
					}
				}
			}
			return undefined;
		},
		async run(binary: string, args: readonly string[], signal: AbortSignal): Promise<ArchiveToolRunResult> {
			return await runProcess(binary, args, signal);
		},
	};
}

async function isExecutable(file: string): Promise<boolean> {
	try {
		await fs.access(file, isWindows ? fsConstants.F_OK : fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function runProcess(binary: string, args: readonly string[], signal: AbortSignal): Promise<ArchiveToolRunResult> {
	return new Promise<ArchiveToolRunResult>((resolve, reject) => {
		if (signal.aborted) {
			resolve({ code: -1, stdout: new Uint8Array(0), stderr: 'aborted' });
			return;
		}
		const child = spawn(binary, [...args], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
		const stdout: Buffer[] = [];
		let stdoutBytes = 0;
		const stderr: Buffer[] = [];
		let stderrBytes = 0;
		let settled = false;
		const settle = (code: number, extraStderr?: string): void => {
			if (settled) {
				return;
			}
			settled = true;
			signal.removeEventListener('abort', onAbort);
			if (extraStderr !== undefined) {
				stderr.push(Buffer.from(extraStderr, 'utf8'));
				stderrBytes += extraStderr.length;
			}
			resolve({ code, stdout: Buffer.concat(stdout, stdoutBytes), stderr: Buffer.concat(stderr, stderrBytes).toString('utf8') });
		};
		const onAbort = (): void => {
			child.kill('SIGKILL');
			settle(-1, 'aborted');
		};

		signal.addEventListener('abort', onAbort, { once: true });
		child.stdout?.on('data', (chunk: Buffer) => {
			if (stdoutBytes >= MAX_TOOL_STDOUT_BYTES) {
				return;
			}
			const room = MAX_TOOL_STDOUT_BYTES - stdoutBytes;
			const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
			stdout.push(slice);
			stdoutBytes += slice.length;
		});
		child.stderr?.on('data', (chunk: Buffer) => {
			if (stderrBytes >= STDERR_TAIL_BYTES * 4) {
				return;
			}
			stderr.push(chunk);
			stderrBytes += chunk.length;
		});
		child.on('error', (error: Error) => {
			if (settled) {
				return;
			}
			settled = true;
			signal.removeEventListener('abort', onAbort);
			reject(error);
		});
		child.on('close', (code: number | null) => settle(code ?? -1));
	});
}
