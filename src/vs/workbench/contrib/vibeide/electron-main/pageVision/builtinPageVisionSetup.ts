/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Установка модели Granite Docling силами VibeIDE — только macOS с Apple Silicon.
 *
 * Модель запускается через MLX (`mlx-vlm` для Python), работает он только на Apple Silicon,
 * поэтому на других платформах установки нет: человеку предлагается внешний движок или прежний
 * Tesseract. Каталог установки — `<каталог данных приложения>/page-vision`: внутри `venv/` и
 * `models/<модель>/`. Скачивание идёт только с huggingface.co.
 */

import { accessSync, constants as fsConstants, existsSync, promises as fs } from 'fs';
import { spawn } from 'child_process';
import { homedir } from 'os';
// eslint-disable-next-line local/code-import-patterns -- node 'path' in an electron-main service (by design)
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'path';
import { BuiltinModel, BUILTIN_MODEL_FILES, BUILTIN_MODEL_REPOS } from '../../common/pageVision/engines.js';

/** Имя каталога установки внутри данных приложения. */
export const PAGE_VISION_DIR_NAME = 'page-vision';
/** Источник весов; других адресов установщик не знает. */
export const HUGGINGFACE_BASE_URL = 'https://huggingface.co';
/** Версия пакета запуска модели — та, на которой снят замер. */
export const MLX_VLM_VERSION = '0.8.6';
/** Версия Python для окружения. */
export const PYTHON_VERSION = '3.12';

/** Сколько молчания сервера считаем обрывом скачивания. */
const DOWNLOAD_STALL_MS = 120_000;
/** Сколько ждать ответа на вопрос о размере файла. */
const SIZE_REQUEST_TIMEOUT_MS = 10_000;
/** Текст отказа для платформ, где MLX не работает. */
const PLATFORM_REFUSAL = 'установка внутри VibeIDE доступна только на macOS с Apple Silicon; подключите внешний движок или оставьте как раньше';

export interface BuiltinPrerequisitesOk {
	readonly ok: true;
	readonly uv: string;
}

export interface BuiltinPrerequisitesFail {
	readonly ok: false;
	readonly reason: string;
}

export type BuiltinPrerequisites = BuiltinPrerequisitesOk | BuiltinPrerequisitesFail;

export interface PrerequisitesEnvironment {
	readonly platform: string;
	readonly arch: string;
	readonly pathEnv: string;
	readonly home: string;
	readonly extraDirs: readonly string[];
}

export type BuiltinSetupStage = 'venv' | 'download' | 'verify';

export interface BuiltinSetupProgress {
	readonly stage: BuiltinSetupStage;
	readonly percent?: number;
	readonly detail: string;
}

export interface InstallBuiltinModelOptions {
	readonly model: BuiltinModel;
	/** Каталог page-vision: в нём окажутся `venv/` и `models/<модель>/`. */
	readonly dir: string;
	/** Найденный установщик `uv`. */
	readonly uv: string;
	readonly onProgress?: (progress: BuiltinSetupProgress) => void;
}

export interface BuiltinModelVerification {
	readonly ok: boolean;
	readonly problems: readonly string[];
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Каталог установки внутри данных приложения. */
export function pageVisionDataDir(userDataPath: string): string {
	return join(userDataPath, PAGE_VISION_DIR_NAME);
}

function isExecutable(file: string): boolean {
	try {
		accessSync(file, fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * Проверка платформы и установщика `uv`: `uv` ищется в PATH, `~/.local/bin` и `/opt/homebrew/bin`.
 */
export function checkBuiltinPrerequisites(env: Partial<PrerequisitesEnvironment> = {}): BuiltinPrerequisites {
	const runtimePlatform = env.platform ?? process.platform;
	const runtimeArch = env.arch ?? process.arch;
	if (runtimePlatform !== 'darwin' || runtimeArch !== 'arm64') {
		return { ok: false, reason: PLATFORM_REFUSAL };
	}
	const home = env.home ?? homedir();
	const pathEnv = env.pathEnv ?? process.env['PATH'] ?? '';
	const extraDirs = env.extraDirs ?? [join(home, '.local', 'bin'), '/opt/homebrew/bin'];
	const candidates: string[] = [];
	for (const dir of pathEnv.split(delimiter)) {
		if (dir.trim().length > 0) {
			candidates.push(join(dir.trim(), 'uv'));
		}
	}
	for (const dir of extraDirs) {
		if (dir.trim().length > 0) {
			candidates.push(join(dir.trim(), 'uv'));
		}
	}
	const seen = new Set<string>();
	for (const candidate of candidates) {
		if (seen.has(candidate)) {
			continue;
		}
		seen.add(candidate);
		if (isExecutable(candidate)) {
			return { ok: true, uv: candidate };
		}
	}
	return { ok: false, reason: 'Не найден установщик uv — установите его командой brew install uv или выберите внешний движок' };
}

/** Процент скачивания по байтам; без известного размера процент не выдумывается. */
export function computeDownloadPercent(downloadedBytes: number, totalBytes: number | undefined): number | undefined {
	if (!Number.isFinite(downloadedBytes) || totalBytes === undefined || !Number.isFinite(totalBytes) || totalBytes <= 0) {
		return undefined;
	}
	const percent = Math.floor((downloadedBytes * 100) / totalBytes);
	return Math.min(100, Math.max(0, percent));
}

/** Проверка, что веса модели на месте и не пустые. */
export async function verifyBuiltinModelFiles(dir: string, model: BuiltinModel): Promise<BuiltinModelVerification> {
	const modelDir = join(dir, 'models', model);
	const problems: string[] = [];
	for (const file of BUILTIN_MODEL_FILES[model]) {
		const full = join(modelDir, ...file.split('/'));
		try {
			const info = await fs.stat(full);
			if (!info.isFile() || info.size <= 0) {
				problems.push(`${file}: файл пуст`);
			}
		} catch {
			problems.push(`${file}: файл не найден`);
		}
	}
	return { ok: problems.length === 0, problems };
}

async function runUv(uv: string, args: readonly string[], what: string): Promise<void> {
	await new Promise<void>((resolvePromise, rejectPromise) => {
		let stderr = '';
		let settled = false;
		let child;
		try {
			child = spawn(uv, [...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
		} catch (error) {
			rejectPromise(new Error(`Не удалось запустить uv: ${messageOf(error)}`));
			return;
		}
		child.stdout?.on('data', () => { /* вывод uv для хода установки не нужен */ });
		child.stderr?.on('data', (chunk: Buffer | string) => {
			stderr = (stderr + chunk.toString()).slice(-2000);
		});
		child.on('error', error => {
			if (settled) {
				return;
			}
			settled = true;
			rejectPromise(new Error(`Не удалось запустить uv (${uv}): ${messageOf(error)}`));
		});
		child.on('close', code => {
			if (settled) {
				return;
			}
			settled = true;
			if (code === 0) {
				resolvePromise();
			} else {
				rejectPromise(new Error(`${what}: uv завершился с кодом ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
			}
		});
	});
}

async function downloadFile(
	url: string,
	destination: string,
	onChunk: (downloadedBytes: number, totalBytes: number | undefined) => void,
): Promise<void> {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error(`Не адрес для скачивания: ${url}`);
	}
	if (parsed.protocol !== 'https:' || parsed.hostname !== 'huggingface.co') {
		throw new Error(`Скачивание разрешено только с huggingface.co: ${url}`);
	}
	await fs.mkdir(dirname(destination), { recursive: true });
	const temporary = `${destination}.part`;
	const controller = new AbortController();
	let stalled = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const arm = () => {
		if (timer) {
			clearTimeout(timer);
		}
		timer = setTimeout(() => {
			stalled = true;
			controller.abort();
		}, DOWNLOAD_STALL_MS);
	};
	arm();
	let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
	try {
		let response: Response;
		try {
			response = await fetch(url, {
				headers: { 'User-Agent': 'VibeIDE-PageVision', 'Accept': '*/*' },
				signal: controller.signal,
			});
		} catch (error) {
			if (stalled) {
				throw new Error(`Не удалось скачать ${url}: сервер молчит дольше ${DOWNLOAD_STALL_MS / 1000} с`);
			}
			throw new Error(`Не удалось скачать ${url}: ${messageOf(error)}`);
		}
		if (!response.ok || !response.body) {
			throw new Error(`Не удалось скачать ${url}: HTTP ${response.status}`);
		}
		const headerSize = Number(response.headers.get('content-length') ?? '');
		const total = Number.isFinite(headerSize) && headerSize > 0 ? headerSize : undefined;
		handle = await fs.open(temporary, 'w');
		let downloaded = 0;
		const reader = response.body.getReader();
		for (; ;) {
			const next = await reader.read();
			if (next.done) {
				break;
			}
			const chunk = next.value;
			if (chunk && chunk.byteLength > 0) {
				downloaded += chunk.byteLength;
				arm();
				await handle.write(chunk);
				onChunk(downloaded, total);
			}
		}
		await handle.close();
		handle = undefined;
		await fs.rename(temporary, destination);
	} catch (error) {
		if (handle) {
			try { await handle.close(); } catch { /* уже закрыт */ }
		}
		await fs.rm(temporary, { force: true }).catch(() => undefined);
		if (stalled) {
			throw new Error(`Не удалось скачать ${url}: сервер молчит дольше ${DOWNLOAD_STALL_MS / 1000} с`);
		}
		throw error;
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
}

/**
 * Размеры всех файлов модели одним запросом к списку файлов репозитория. У больших файлов `HEAD`
 * отвечает одним перенаправлением без размера (замер 24.12.2026: `307`, затем `404`), поэтому
 * размер спрашивается здесь. Не ответил или прислал не список — `undefined`, процент не выдумывается.
 */
async function remoteFileSizes(repo: string): Promise<Map<string, number> | undefined> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), SIZE_REQUEST_TIMEOUT_MS);
	try {
		const response = await fetch(`${HUGGINGFACE_BASE_URL}/api/models/${repo}/tree/main?recursive=true`, { headers: { 'User-Agent': 'VibeIDE-PageVision' }, signal: controller.signal });
		if (!response.ok) {
			return undefined;
		}
		const entries: unknown = await response.json();
		if (!Array.isArray(entries)) {
			return undefined;
		}
		const sizes = new Map<string, number>();
		for (const entry of entries) {
			const path = (entry as { path?: unknown } | undefined)?.path;
			const size = (entry as { size?: unknown } | undefined)?.size;
			if (typeof path === 'string' && typeof size === 'number' && Number.isFinite(size) && size >= 0) {
				sizes.set(path, size);
			}
		}
		return sizes;
	} catch {
		return undefined;
	} finally {
		clearTimeout(timer);
	}
}

/** Общий объём, когда часть файлов скачана, а размер не известен: их байты идут и в объём, и в скачанное. */
export function withUnknownBytes(knownTotalBytes: number, doneUnknownBytes: number, currentUnknownBytes: number): number {
	return knownTotalBytes + doneUnknownBytes + currentUnknownBytes;
}

/**
 * Установка модели по шагам: окружение, пакеты, файлы весов, проверка.
 *
 * Повторный вызов не качает уже скачанные файлы: они остаются на диске и проверяются на размер.
 */
export async function installBuiltinModel({ model, dir, uv, onProgress }: InstallBuiltinModelOptions): Promise<void> {
	const report = (stage: BuiltinSetupStage, detail: string, percent?: number): void => {
		if (!onProgress) {
			return;
		}
		onProgress(percent === undefined ? { stage, detail } : { stage, percent, detail });
	};
	await fs.mkdir(dir, { recursive: true });
	const venvDir = join(dir, 'venv');
	const python = join(venvDir, 'bin', 'python');
	report('venv', 'Создаю окружение Python…');
	if (!existsSync(python)) {
		await runUv(uv, ['venv', '--python', PYTHON_VERSION, venvDir], 'Не удалось создать окружение Python');
	}
	report('venv', 'Ставлю mlx-vlm и pillow…');
	await runUv(uv, ['pip', 'install', '--python', python, `mlx-vlm==${MLX_VLM_VERSION}`, 'pillow'], 'Не удалось установить mlx-vlm и pillow');

	const repo = BUILTIN_MODEL_REPOS[model];
	const files = BUILTIN_MODEL_FILES[model];
	const modelDir = join(dir, 'models', model);
	await fs.mkdir(modelDir, { recursive: true });
	// Общий процент — по байтам всех файлов: то, что уже на диске, меряем, остальное берём из списка репозитория.
	// Файл без размера входит в общий объём по мере скачивания — его байты идут и в объём, и в скачанное,
	// поэтому процент всё равно только растёт и доходит до ста в конце последнего файла.
	const destinations = files.map(file => join(modelDir, ...file.split('/')));
	const onDisk: boolean[] = [];
	const sizes: (number | undefined)[] = [];
	for (const destination of destinations) {
		let existingSize = 0;
		try {
			existingSize = (await fs.stat(destination)).size;
		} catch { /* файла ещё нет */ }
		onDisk.push(existingSize > 0);
		sizes.push(existingSize > 0 ? existingSize : undefined);
	}
	// `undefined` — списка нет: остаётся процент одного файла
	const listed = onDisk.every(Boolean) ? undefined : await remoteFileSizes(repo);
	for (let index = 0; index < files.length; index++) {
		if (sizes[index] === undefined) {
			sizes[index] = listed?.get(files[index]);
		}
	}
	const knownTotal = sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0);
	// Скачанные байты всех предыдущих файлов: с известным размером и без него
	let doneBytes = 0;
	// Байты предыдущих файлов, размера которых не было известно
	let doneUnknownBytes = 0;
	for (let index = 0; index < files.length; index++) {
		const file = files[index];
		const fileTotal = sizes[index];
		const percentNow = (current: number): number | undefined => computeDownloadPercent(doneBytes + current, withUnknownBytes(knownTotal, doneUnknownBytes, fileTotal === undefined ? current : 0));
		if (onDisk[index]) {
			doneBytes += fileTotal ?? 0;
			report('download', `Файл ${file} уже скачан (${index + 1}/${files.length})`, percentNow(0) ?? 100);
			continue;
		}
		const url = `${HUGGINGFACE_BASE_URL}/${repo}/resolve/main/${file}`;
		const label = `Скачиваю ${file} (${index + 1}/${files.length})`;
		report('download', label, percentNow(0) ?? 0);
		let lastPercent = -1;
		let lastMegabyte = -1;
		await downloadFile(url, destinations[index], (downloaded, total) => {
			// Список файлов недоступен и размер этого файла не известен — как раньше, процент одного файла
			const percent = listed !== undefined || fileTotal !== undefined ? percentNow(downloaded) : computeDownloadPercent(downloaded, total);
			if (percent !== undefined) {
				if (percent !== lastPercent) {
					lastPercent = percent;
					report('download', label, percent);
				}
				return;
			}
			const megabyte = Math.floor(downloaded / (1024 * 1024));
			if (megabyte !== lastMegabyte) {
				lastMegabyte = megabyte;
				report('download', `Скачано ${megabyte} МБ: ${file}`, undefined);
			}
		});
		const downloadedSize = fileTotal ?? (await fs.stat(destinations[index])).size;
		doneBytes += downloadedSize;
		if (fileTotal === undefined) {
			doneUnknownBytes += downloadedSize;
		}
		report('download', `Файл ${file} скачан (${index + 1}/${files.length})`, percentNow(0) ?? 100);
	}

	report('verify', 'Проверяю установленные файлы…');
	const verification = await verifyBuiltinModelFiles(dir, model);
	if (!verification.ok) {
		throw new Error(`Проверка установки не прошла: ${verification.problems.join('; ')}`);
	}
	report('verify', 'Модель установлена', 100);
}

/** Удаляет веса модели и окружение; только внутри переданного каталога page-vision. */
export async function uninstallBuiltinModel(dir: string, model: BuiltinModel): Promise<void> {
	if (!Object.prototype.hasOwnProperty.call(BUILTIN_MODEL_FILES, model)) {
		throw new Error(`Неизвестная модель: ${String(model)}`);
	}
	const root = resolve(dir);
	const targets = [resolve(root, 'models', model), resolve(root, 'venv')];
	for (const target of targets) {
		const rel = relative(root, target);
		if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel)) {
			throw new Error('Удаление разрешено только внутри каталога page-vision');
		}
	}
	for (const target of targets) {
		await fs.rm(target, { recursive: true, force: true });
	}
}
