/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Клиент помощника `graniteRunner.py` для модели, которую VibeIDE поставила сама.
 *
 * Помощник — долгоживущий процесс Python: модель грузится один раз и остаётся в памяти между
 * страницами. Обмен — строки JSON через stdin/stdout, ответы сопоставляются по `id`.
 * Падение процесса не валит окно: текущий запрос получает русское сообщение, а следующий
 * запрос поднимает процесс заново.
 */

import { ChildProcess, spawn } from 'child_process';
// eslint-disable-next-line local/code-import-patterns -- node 'path' in an electron-main service (by design)
import { join } from 'path';
import { FileAccess } from '../../../../../base/common/network.js';
import { BuiltinModel, PAGE_VISION_PROMPT } from '../../common/pageVision/engines.js';

/** Где в приложении лежит помощник. */
// Помощник — ресурс приложения (`resources/vibeide/`), а не исходник: в собранном приложении рядом с
// скомпилированным кодом лежат только .js, и файл из каталога исходников туда не попадает.
const GRANITE_RUNNER_RESOURCE = 'resources/vibeide/page-vision/graniteRunner.py';

/** Загрузка модели на диск читается один раз, но может занять заметное время. */
const DEFAULT_LOAD_TIMEOUT_MS = 300_000;
/** Страница на 2b читается дольше, чем на 500m; запас на медленную машину. */
const DEFAULT_READ_TIMEOUT_MS = 300_000;

export interface BuiltinPageVisionClientOptions {
	/** Каталог установки page-vision: в нём лежат `venv/` и `models/`. */
	readonly dir: string;
	/** Какая модель установлена. */
	readonly model: BuiltinModel;
	/** Путь к помощнику; по умолчанию — файл внутри ресурсов приложения. */
	readonly scriptPath?: string;
	/** Путь к питону окружения; по умолчанию `<dir>/venv/bin/python`. */
	readonly pythonPath?: string;
	/** Путь к весам; по умолчанию `<dir>/models/<model>`. */
	readonly modelDir?: string;
	readonly loadTimeoutMs?: number;
}

export interface BuiltinPageVisionResult {
	readonly doclang: string;
}

interface PendingRead {
	readonly timer: ReturnType<typeof setTimeout>;
	readonly resolve: (doclang: string) => void;
	readonly reject: (error: Error) => void;
}

interface LoadWaiter {
	readonly resolve: () => void;
	readonly reject: (error: Error) => void;
}

/** Путь к помощнику в ресурсах приложения. */
export function graniteRunnerScriptPath(): string {
	return FileAccess.asFileUri(GRANITE_RUNNER_RESOURCE).fsPath;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export class BuiltinPageVisionClient {

	private _child: ChildProcess | undefined;
	private _stdoutBuffer = '';
	private _stderrTail = '';
	private _modelLoaded = false;
	private _loaded: Promise<void> | undefined;
	private _loadWaiter: LoadWaiter | undefined;
	private _loadTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly _pending = new Map<string, PendingRead>();
	private _nextId = 0;
	private _disposed = false;

	constructor(private readonly _options: BuiltinPageVisionClientOptions) { }

	/** Читает страницу установленной моделью; помощник поднимается и грузит модель по требованию. */
	async readPage(imagePath: string, timeoutMs: number = DEFAULT_READ_TIMEOUT_MS): Promise<BuiltinPageVisionResult> {
		await this._ensureLoaded();
		if (this._disposed) {
			throw new Error('Клиент чтения страниц закрыт');
		}
		const id = `page-${++this._nextId}`;
		return await new Promise<BuiltinPageVisionResult>((resolve, reject) => {
			const timer = setTimeout(() => {
				this._teardown(`Модель не прочитала страницу за ${timeoutMs} мс — помощник остановлен`);
			}, Math.max(1, timeoutMs));
			this._pending.set(id, {
				timer,
				resolve: doclang => resolve({ doclang }),
				reject,
			});
			this._send({ id, op: 'read', image: imagePath, prompt: PAGE_VISION_PROMPT });
		});
	}

	/** Останавливает помощник и отклоняет всё, что ещё ждёт ответа. */
	dispose(): void {
		if (this._disposed) {
			return;
		}
		this._disposed = true;
		this._teardown('Клиент чтения страниц закрыт');
	}

	private _pythonPath(): string {
		return this._options.pythonPath ?? join(this._options.dir, 'venv', 'bin', 'python');
	}

	private _scriptPath(): string {
		return this._options.scriptPath ?? graniteRunnerScriptPath();
	}

	private _modelDir(): string {
		return this._options.modelDir ?? join(this._options.dir, 'models', this._options.model);
	}

	private _ensureLoaded(): Promise<void> {
		if (this._disposed) {
			return Promise.reject(new Error('Клиент чтения страниц закрыт'));
		}
		if (this._child && this._modelLoaded) {
			return Promise.resolve();
		}
		if (this._loaded) {
			return this._loaded;
		}
		let promise: Promise<void>;
		promise = this._load().catch(error => {
			if (this._loaded === promise) {
				this._loaded = undefined;
			}
			throw error;
		});
		this._loaded = promise;
		return promise;
	}

	private _load(): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			const python = this._pythonPath();
			const script = this._scriptPath();
			this._ensureChild(python, script);
			this._modelLoaded = false;
			this._loadWaiter = { resolve, reject };
			const timeoutMs = this._options.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS;
			this._loadTimer = setTimeout(() => {
				this._teardown(`Модель не загрузилась за ${timeoutMs} мс — помощник остановлен`);
			}, Math.max(1, timeoutMs));
			this._send({ op: 'load', model_dir: this._modelDir() });
		});
	}

	private _ensureChild(python: string, script: string): ChildProcess {
		if (this._child) {
			return this._child;
		}
		const child = spawn(python, [script], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
		this._child = child;
		this._stdoutBuffer = '';
		this._stderrTail = '';
		child.stdout?.setEncoding('utf8');
		child.stderr?.setEncoding('utf8');
		child.stdout?.on('data', (chunk: string) => {
			if (this._child === child) {
				this._onStdout(chunk);
			}
		});
		child.stderr?.on('data', (chunk: string) => {
			if (this._child === child) {
				// Диагностика помощника нужна только для сообщения об ошибке.
				this._stderrTail = (this._stderrTail + chunk).slice(-2000);
			}
		});
		child.stdin?.on('error', () => { /* падение трубы придёт событием exit */ });
		child.on('error', error => {
			if (this._child === child) {
				this._teardown(`Помощник чтения страниц не запустился (${python}): ${messageOf(error)}`);
			}
		});
		child.on('exit', (code, signal) => {
			if (this._child !== child) {
				return;
			}
			const tail = this._stderrTail.trim();
			const how = code !== null ? `код ${code}` : signal ? `сигнал ${signal}` : 'неизвестно';
			this._teardown(`Помощник чтения страниц завершился неожиданно (${how})${tail ? `: ${tail}` : ''}`);
		});
		return child;
	}

	private _send(payload: unknown): void {
		const child = this._child;
		if (!child || !child.stdin) {
			this._teardown('Помощник чтения страниц не запущен');
			return;
		}
		try {
			child.stdin.write(JSON.stringify(payload) + '\n', 'utf8');
		} catch (error) {
			this._teardown(`Не удалось передать запрос помощнику: ${messageOf(error)}`);
		}
	}

	private _onStdout(chunk: string): void {
		this._stdoutBuffer += chunk;
		let newline = this._stdoutBuffer.indexOf('\n');
		while (newline >= 0) {
			const line = this._stdoutBuffer.slice(0, newline).trim();
			this._stdoutBuffer = this._stdoutBuffer.slice(newline + 1);
			if (line) {
				this._onLine(line);
			}
			newline = this._stdoutBuffer.indexOf('\n');
		}
	}

	private _onLine(line: string): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			// Чужой вывод в stdout не должен ломать обмен: ответы помощника — только JSON.
			return;
		}
		if (!parsed || typeof parsed !== 'object') {
			return;
		}
		const record = parsed as Record<string, unknown>;
		const id = record['id'];
		if (typeof id === 'string') {
			const pending = this._pending.get(id);
			if (!pending) {
				return;
			}
			this._pending.delete(id);
			clearTimeout(pending.timer);
			if (typeof record['error'] === 'string') {
				pending.reject(new Error(record['error']));
			} else if (typeof record['doclang'] === 'string') {
				pending.resolve(record['doclang']);
			} else {
				pending.reject(new Error('Помощник вернул ответ без текста страницы'));
			}
			return;
		}
		const operation = record['op'];
		if (operation === 'loaded') {
			this._modelLoaded = true;
			this._settleLoad();
			return;
		}
		if (operation === 'error') {
			const detail = typeof record['error'] === 'string' ? record['error'] : 'неизвестная ошибка';
			if (this._loadWaiter) {
				this._teardown(`Не удалось загрузить модель: ${detail}`);
			} else {
				this._teardown(`Помощник сообщил об ошибке: ${detail}`);
			}
		}
	}

	private _settleLoad(error?: Error): void {
		if (this._loadTimer) {
			clearTimeout(this._loadTimer);
			this._loadTimer = undefined;
		}
		const waiter = this._loadWaiter;
		this._loadWaiter = undefined;
		if (!waiter) {
			return;
		}
		if (error) {
			waiter.reject(error);
		} else {
			waiter.resolve();
		}
	}

	/** Остановка процесса и отказ всем ожидающим — с одной понятной причиной. */
	private _teardown(reason: string): void {
		const child = this._child;
		this._child = undefined;
		this._stdoutBuffer = '';
		this._stderrTail = '';
		this._modelLoaded = false;
		this._loaded = undefined;
		this._settleLoad(new Error(reason));
		for (const pending of this._pending.values()) {
			clearTimeout(pending.timer);
			pending.reject(new Error(reason));
		}
		this._pending.clear();
		if (child) {
			try { child.stdin?.end(); } catch { /* уже закрыт */ }
			try { child.kill(); } catch { /* уже завершился */ }
		}
	}
}
