/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Канал главного процесса `vibeide-channel-page-vision`: чтение страниц моделью, установка
 * своей модели и проверка внешнего движка.
 *
 * Почему в главном процессе: помощник MLX — это процесс Python с моделью в памяти, он должен
 * жить между страницами и переживать перерисовку окна; сеть к внешнему движку и скачивание с
 * huggingface.co тоже идут отсюда. Сеть — только на адрес, указанный человеком, и на
 * huggingface.co при установке; телеметрии нет.
 *
 * Картинка страницы приходит по IPC base64-строкой (см. `common/pageVision/pageVisionTransport.ts`),
 * но канал принимает и байты: так его зовут тесты и прямые вызовы в главном процессе.
 */

import { promises as fs } from 'fs';
// eslint-disable-next-line local/code-import-patterns -- node 'path' in an electron-main service (by design)
import { join } from 'path';
import { Event } from '../../../../../base/common/event.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IServerChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { doclangToMarkdown } from '../../common/pageVision/doclang.js';
import { BuiltinModel, readBuiltinModel, readExternalEndpoint, readExternalModel, readPageEngine } from '../../common/pageVision/engines.js';
import {
	BUILTIN_MODEL_KEY, EXTERNAL_ENDPOINT_KEY, EXTERNAL_MODEL_KEY, EXTERNAL_MODEL_KIND_KEY, PAGE_ENGINE_KEY, PageVisionExternalModelKind, readExternalModelKind,
} from '../../common/pageVision/pageVisionSettings.js';
import {
	PageVisionCheckExternalResult, PageVisionInstallDone, PageVisionInstallProgress, PageVisionInstallRequest,
	PageVisionInstallStartResult, PageVisionReadPageRequest, PageVisionReadPageResponse, PageVisionStatus,
	PageVisionUninstallResult,
} from '../../common/pageVision/pageVisionTransport.js';
import { BuiltinPageVisionClient } from './builtinPageVisionClient.js';
import { BuiltinPrerequisites, BuiltinSetupProgress, checkBuiltinPrerequisites, installBuiltinModel, uninstallBuiltinModel, verifyBuiltinModelFiles } from './builtinPageVisionSetup.js';
import { readPageWithExternalEngine } from './externalPageVisionClient.js';

/** Сколько ждём ответа внешнего движка на список моделей. */
const CHECK_EXTERNAL_TIMEOUT_MS = 8_000;

/** Минимальная часть службы настроек, нужная каналу (в тестах подменяется словарём). */
export interface PageVisionConfiguration {
	getValue<T>(section: string): T;
}

export interface PageVisionChannelOptions {
	/** Каталог page-vision: `venv/`, `models/`, временные страницы. */
	readonly dir: string;
	readonly configuration: PageVisionConfiguration;
	readonly log?: (message: string) => void;
	/** Для тестов и предсказуемости: по умолчанию — платформа процесса. */
	readonly platform?: string;
	readonly arch?: string;
}

interface PendingInstallError {
	readonly model: BuiltinModel;
	readonly error: string;
}

interface ExternalCheckResult {
	readonly endpoint: string;
	readonly model: string;
	readonly ok: boolean;
	readonly detail: string;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Сообщение об ошибке человеку: чужой текст без кириллицы получает русскую приставку. */
function russianError(prefix: string, error: unknown): string {
	const message = messageOf(error).trim();
	if (message.length === 0) {
		return prefix;
	}
	return /[а-яё]/i.test(message) ? message : `${prefix}: ${message}`;
}

function normalizeEndpoint(value: string): string {
	return value.trim().replace(/\/+$/, '');
}

/**
 * Ход установки — короткими русскими фразами, как их ждёт уведомление и экран настроек.
 * Подробности установщика (имена файлов, мегабайты) остаются в журнале: человеку важно
 * «что сейчас происходит», а не имена шардов.
 */
export function mapInstallProgress(progress: BuiltinSetupProgress): PageVisionInstallProgress {
	if (progress.stage === 'venv') {
		return { stage: 'venv', detail: 'Создаю окружение' };
	}
	if (progress.stage === 'verify') {
		return { stage: 'verify', detail: 'Проверяю файлы' };
	}
	if (typeof progress.percent === 'number' && Number.isFinite(progress.percent)) {
		const percent = Math.max(0, Math.min(100, Math.round(progress.percent)));
		return { stage: 'download', percent, detail: `Скачиваю модель — ${percent} %` };
	}
	return { stage: 'download', detail: 'Скачиваю модель' };
}

/**
 * Картинка страницы из запроса: байты, base64-строка, `VSBuffer`-подобный объект или
 * разобранный сериализацией объект с числовыми ключами.
 */
export function decodePagePng(input: unknown): Uint8Array | undefined {
	if (!input || typeof input !== 'object' && typeof input !== 'string') {
		return undefined;
	}
	if (typeof input === 'string') {
		const base64 = input.replace(/^data:[^;,]+;base64,/i, '').trim();
		if (base64.length === 0) {
			return undefined;
		}
		const decoded = Buffer.from(base64, 'base64');
		return decoded.byteLength > 0 ? decoded : undefined;
	}
	if (Buffer.isBuffer(input)) {
		return input.byteLength > 0 ? input : undefined;
	}
	if (input instanceof Uint8Array) {
		return input.byteLength > 0 ? input : undefined;
	}
	if (input instanceof ArrayBuffer) {
		return input.byteLength > 0 ? new Uint8Array(input) : undefined;
	}
	const record = input as Record<string, unknown>;
	// VSBuffer и подобные переносят байты в поле `buffer`.
	if (record['buffer'] instanceof Uint8Array || Buffer.isBuffer(record['buffer'])) {
		return decodePagePng(record['buffer']);
	}
	// JSON-сериализация Uint8Array: {"0":137,"1":80,...}.
	const keys = Object.keys(record).filter(key => /^\d+$/.test(key));
	if (keys.length > 0) {
		keys.sort((a, b) => Number(a) - Number(b));
		const bytes = new Uint8Array(keys.length);
		for (let i = 0; i < keys.length; i++) {
			const value = record[keys[i]];
			if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 255) {
				return undefined;
			}
			bytes[i] = value;
		}
		return bytes;
	}
	return undefined;
}

/** Совпадает ли имя модели в движке с настроенным (без учёта неявного `:latest` у Ollama). */
export function engineHasModel(available: readonly string[], wanted: string): boolean {
	const target = wanted.trim();
	if (target.length === 0) {
		return false;
	}
	for (const name of available) {
		if (name === target) {
			return true;
		}
		// В Ollama `qwen:latest` и `qwen` — одна и та же модель.
		if (!target.includes(':') && name === `${target}:latest`) {
			return true;
		}
		if (target.endsWith(':latest') && name === target.slice(0, -':latest'.length)) {
			return true;
		}
	}
	return false;
}

function modelNamesFrom(json: unknown, kind: PageVisionExternalModelKind): string[] {
	if (!json || typeof json !== 'object') {
		return [];
	}
	const record = json as Record<string, unknown>;
	if (kind === 'ollama') {
		const models = record['models'];
		if (!Array.isArray(models)) {
			return [];
		}
		return models.map(item => {
			const name = (item as { name?: unknown } | undefined)?.name;
			return typeof name === 'string' ? name : '';
		}).filter(name => name.length > 0);
	}
	const data = record['data'];
	if (!Array.isArray(data)) {
		return [];
	}
	return data.map(item => {
		const id = (item as { id?: unknown } | undefined)?.id;
		return typeof id === 'string' ? id : '';
	}).filter(id => id.length > 0);
}

export class PageVisionChannel implements IServerChannel {

	private readonly _onProgress = new Emitter<PageVisionInstallProgress>();
	private readonly _onDone = new Emitter<PageVisionInstallDone>();
	private readonly _platform: string;
	private readonly _arch: string;
	private _installing: BuiltinModel | undefined;
	private _installError: PendingInstallError | undefined;
	private _client: { readonly model: BuiltinModel; readonly client: BuiltinPageVisionClient } | undefined;
	private _lastExternalCheck: ExternalCheckResult | undefined;
	private _tmpSeq = 0;

	constructor(private readonly _options: PageVisionChannelOptions) {
		this._platform = _options.platform ?? process.platform;
		this._arch = _options.arch ?? process.arch;
	}

	listen<T>(_ctx: string, event: string): Event<T> {
		if (event === 'progress') {
			return this._onProgress.event as Event<T>;
		}
		if (event === 'done') {
			return this._onDone.event as Event<T>;
		}
		throw new Error(`PageVisionChannel: событий «${event}» нет`);
	}

	async call<T>(_ctx: string, command: string, arg?: unknown): Promise<T> {
		if (command === 'status') {
			return await this._status() as T;
		}
		if (command === 'readPage') {
			return await this._readPage((arg ?? {}) as PageVisionReadPageRequest) as T;
		}
		if (command === 'install') {
			return this._startInstall((arg ?? {}) as PageVisionInstallRequest) as T;
		}
		if (command === 'uninstall') {
			return await this._uninstall() as T;
		}
		if (command === 'checkExternal') {
			return await this._checkExternal() as T;
		}
		throw new Error(`PageVisionChannel: неизвестная команда ${command}`);
	}

	dispose(): void {
		this._disposeClient();
		this._onProgress.dispose();
		this._onDone.dispose();
	}

	private _log(message: string): void {
		this._options.log?.(`[PageVision] ${message}`);
	}

	private _value<T>(key: string): unknown {
		try {
			return this._options.configuration.getValue<T>(key);
		} catch {
			return undefined;
		}
	}

	private _engine() {
		return readPageEngine(this._value(PAGE_ENGINE_KEY));
	}

	private _builtinModel(): BuiltinModel {
		return readBuiltinModel(this._value(BUILTIN_MODEL_KEY));
	}

	private _externalSettings(): { endpoint: string; model: string; modelKind: PageVisionExternalModelKind } {
		return {
			endpoint: normalizeEndpoint(readExternalEndpoint(this._value(EXTERNAL_ENDPOINT_KEY))),
			model: readExternalModel(this._value(EXTERNAL_MODEL_KEY)),
			modelKind: readExternalModelKind(this._value(EXTERNAL_MODEL_KIND_KEY)),
		};
	}

	private _prerequisites(): BuiltinPrerequisites {
		return checkBuiltinPrerequisites({ platform: this._platform, arch: this._arch });
	}

	private _platformSupported(): boolean {
		return this._platform === 'darwin' && this._arch === 'arm64';
	}

	private async _status(): Promise<PageVisionStatus> {
		const engine = this._engine();
		const model = this._builtinModel();
		let builtin: PageVisionStatus['builtin'];
		if (this._installing) {
			builtin = { state: 'installing', model: this._installing };
		} else if (!this._platformSupported()) {
			const prerequisites = this._prerequisites();
			builtin = { state: 'unsupported', model, detail: prerequisites.ok ? undefined : prerequisites.reason };
		} else {
			const verification = await verifyBuiltinModelFiles(this._options.dir, model);
			if (verification.ok) {
				builtin = { state: 'installed', model };
			} else if (this._installError && this._installError.model === model) {
				builtin = { state: 'error', model, detail: this._installError.error };
			} else {
				const prerequisites = this._prerequisites();
				builtin = { state: 'not-installed', model, detail: prerequisites.ok ? undefined : prerequisites.reason };
			}
		}

		const external = this._externalSettings();
		const last = this._lastExternalCheck;
		const checked = last !== undefined && last.endpoint === external.endpoint && last.model === external.model;
		// Наружу — только то, что описано договором: протокол движка (`modelKind`) остаётся внутри.
		return {
			engine,
			builtin,
			external: checked
				? { endpoint: external.endpoint, model: external.model, checked: true, ok: last.ok, detail: last.detail }
				: { endpoint: external.endpoint, model: external.model },
		};
	}

	private async _readPage(request: PageVisionReadPageRequest): Promise<PageVisionReadPageResponse> {
		const engine = this._engine();
		if (engine === 'tesseract') {
			return { error: 'Движок чтения страниц не выбран — выберите способ в настройках «Чтение сканов»' };
		}
		const png = decodePagePng(request.png);
		if (!png) {
			return { error: 'Не удалось прочитать картинку страницы: пришёл пустой или неразборчивый запрос' };
		}
		if (engine === 'external') {
			return await this._readPageExternal(png);
		}
		return await this._readPageBuiltin(png);
	}

	private async _readPageExternal(png: Uint8Array): Promise<PageVisionReadPageResponse> {
		try {
			const { endpoint, model, modelKind } = this._externalSettings();
			if (endpoint.length === 0) {
				return { error: 'Не указан адрес внешнего движка — заполните его в настройках «Чтение сканов»' };
			}
			const { doclang } = await readPageWithExternalEngine({ endpoint, model, modelKind }, png);
			return { markdown: doclangToMarkdown(doclang).markdown };
		} catch (error) {
			this._log(`внешний движок не прочитал страницу: ${messageOf(error)}`);
			return { error: russianError('Не удалось прочитать страницу внешним движком', error) };
		}
	}

	private async _readPageBuiltin(png: Uint8Array): Promise<PageVisionReadPageResponse> {
		const model = this._builtinModel();
		const prerequisites = this._prerequisites();
		if (!prerequisites.ok) {
			return { error: prerequisites.reason };
		}
		const verification = await verifyBuiltinModelFiles(this._options.dir, model);
		if (!verification.ok) {
			return { error: `Модель чтения страниц не установлена — установите её в настройках «Чтение сканов» (${verification.problems.join('; ')})` };
		}
		const tmpDir = join(this._options.dir, 'tmp');
		const file = join(tmpDir, `page-${process.pid}-${Date.now()}-${++this._tmpSeq}.png`);
		try {
			await fs.mkdir(tmpDir, { recursive: true });
			await fs.writeFile(file, png);
			const client = this._ensureClient(model);
			const { doclang } = await client.readPage(file);
			return { markdown: doclangToMarkdown(doclang).markdown };
		} catch (error) {
			this._log(`модель не прочитала страницу: ${messageOf(error)}`);
			return { error: russianError('Не удалось прочитать страницу моделью', error) };
		} finally {
			try { await fs.rm(file, { force: true }); } catch { /* временный файл уберёт следующий запуск */ }
		}
	}

	/** Помощник MLX один на модель и живёт между страницами: модель грузится один раз. */
	private _ensureClient(model: BuiltinModel): BuiltinPageVisionClient {
		if (this._client?.model === model) {
			return this._client.client;
		}
		this._disposeClient();
		const client = new BuiltinPageVisionClient({ dir: this._options.dir, model });
		this._client = { model, client };
		return client;
	}

	private _disposeClient(): void {
		const current = this._client;
		this._client = undefined;
		if (current) {
			try { current.client.dispose(); } catch { /* уже остановлен */ }
		}
	}

	private _startInstall(request: PageVisionInstallRequest): PageVisionInstallStartResult {
		const model = request.model === '500m' || request.model === '2b' ? request.model : undefined;
		if (!model) {
			return { ok: false, error: 'Неизвестная модель чтения страниц' };
		}
		if (this._installing) {
			return { ok: false, error: 'Установка уже идёт — дождитесь её окончания' };
		}
		const prerequisites = this._prerequisites();
		if (!prerequisites.ok) {
			return { ok: false, error: prerequisites.reason };
		}
		this._disposeClient();
		this._installing = model;
		if (this._installError?.model === model) {
			this._installError = undefined;
		}
		this._log(`начинаю установку модели ${model} в ${this._options.dir}`);
		this._runInstall(model, prerequisites.uv);
		return { ok: true };
	}

	private async _runInstall(model: BuiltinModel, uv: string): Promise<void> {
		try {
			await installBuiltinModel({
				model,
				dir: this._options.dir,
				uv,
				onProgress: progress => {
					if (this._installing === model) {
						this._log(`установка ${model}: ${progress.detail}`);
						this._onProgress.fire(mapInstallProgress(progress));
					}
				},
			});
			if (this._installing === model) {
				this._installing = undefined;
			}
			this._installError = undefined;
			this._log(`модель ${model} установлена`);
			this._onDone.fire({ ok: true });
		} catch (error) {
			const message = russianError('Не удалось установить модель чтения страниц', error);
			if (this._installing === model) {
				this._installing = undefined;
			}
			this._installError = { model, error: message };
			this._log(`установка ${model} не удалась: ${message}`);
			this._onDone.fire({ ok: false, error: message });
		}
	}

	private async _uninstall(): Promise<PageVisionUninstallResult> {
		if (this._installing) {
			return { ok: false, error: 'Установка уже идёт — дождитесь её окончания' };
		}
		const model = this._builtinModel();
		this._disposeClient();
		try {
			await uninstallBuiltinModel(this._options.dir, model);
			if (this._installError?.model === model) {
				this._installError = undefined;
			}
			this._log(`модель ${model} удалена`);
			return { ok: true };
		} catch (error) {
			return { ok: false, error: russianError('Не удалось удалить модель чтения страниц', error) };
		}
	}

	/**
	 * Проверка внешнего движка: отвечает ли он и есть ли в нём нужная модель. Модель не
	 * запускается — читается только список моделей (`/api/tags` у Ollama, `/v1/models` у
	 * OpenAI-совместимых).
	 */
	private async _checkExternal(): Promise<PageVisionCheckExternalResult> {
		const { endpoint, model, modelKind } = this._externalSettings();
		if (endpoint.length === 0) {
			return this._rememberExternalCheck({ endpoint, model, ok: false, detail: 'Не указан адрес внешнего движка — заполните поле «Адрес»' });
		}
		const url = modelKind === 'ollama' ? `${endpoint}/api/tags` : `${endpoint}/v1/models`;
		const controller = new AbortController();
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, CHECK_EXTERNAL_TIMEOUT_MS);
		try {
			let response: Response;
			try {
				response = await fetch(url, { method: 'GET', signal: controller.signal });
			} catch (error) {
				if (timedOut || controller.signal.aborted) {
					return this._rememberExternalCheck({ endpoint, model, ok: false, detail: `Движок не ответил за ${CHECK_EXTERNAL_TIMEOUT_MS} мс по адресу ${endpoint}` });
				}
				this._log(`внешний движок недоступен (${endpoint}): ${messageOf(error)}`);
				return this._rememberExternalCheck({ endpoint, model, ok: false, detail: `Движок не запущен по адресу ${endpoint}` });
			}
			let text: string;
			try {
				text = await response.text();
			} catch (error) {
				if (timedOut || controller.signal.aborted) {
					return this._rememberExternalCheck({ endpoint, model, ok: false, detail: `Движок не ответил за ${CHECK_EXTERNAL_TIMEOUT_MS} мс по адресу ${endpoint}` });
				}
				return this._rememberExternalCheck({ endpoint, model, ok: false, detail: `Движок не запущен по адресу ${endpoint}` });
			}
			if (!response.ok) {
				return this._rememberExternalCheck({ endpoint, model, ok: false, detail: `Движок ответил ошибкой HTTP ${response.status} по адресу ${endpoint}` });
			}
			let json: unknown;
			try {
				json = text.trim().length > 0 ? JSON.parse(text) : undefined;
			} catch {
				json = undefined;
			}
			if (json === undefined) {
				return this._rememberExternalCheck({ endpoint, model, ok: false, detail: `Движок вернул неразборчивый список моделей по адресу ${endpoint}` });
			}
			const names = modelNamesFrom(json, modelKind);
			if (engineHasModel(names, model)) {
				return this._rememberExternalCheck({ endpoint, model, ok: true, detail: 'Всё готово' });
			}
			const hint = modelKind === 'ollama'
				? `выполните ollama pull ${model}`
				: 'загрузите её в llama.cpp или LM Studio';
			return this._rememberExternalCheck({ endpoint, model, ok: false, detail: `Модели «${model}» нет в движке по адресу ${endpoint} — ${hint}` });
		} finally {
			clearTimeout(timer);
		}
	}

	private _rememberExternalCheck(result: ExternalCheckResult): PageVisionCheckExternalResult {
		this._lastExternalCheck = result;
		this._log(`проверка внешнего движка (${result.endpoint}, ${result.model}): ${result.ok ? 'готов' : result.detail}`);
		return { ok: result.ok, detail: result.detail };
	}
}
