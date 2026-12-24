/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { promises as fs } from 'fs';
import type { IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { getRandomTestPath } from '../../../../../base/test/node/testUtils.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { BUILTIN_MODEL_FILES } from '../../common/pageVision/engines.js';
import { EXTERNAL_ENDPOINT_KEY, EXTERNAL_MODEL_KEY, EXTERNAL_MODEL_KIND_KEY, PAGE_ENGINE_KEY } from '../../common/pageVision/pageVisionSettings.js';
import type {
	PageVisionCheckExternalResult, PageVisionInstallStartResult, PageVisionReadPageResponse, PageVisionStatus, PageVisionUninstallResult,
} from '../../common/pageVision/pageVisionTransport.js';
import { doclangToMarkdown } from '../../common/pageVision/doclang.js';
import { skipInElectronRenderer } from './nodeOnly.js';
// Канал живёт в electron-main и ходит в сеть через Node `fetch`: в окне модуль не загрузить,
// поэтому он подтягивается в `suiteSetup` после пропуска рендерера.
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import type * as ChannelModule from '../../electron-main/pageVision/pageVisionChannel.js';

/**
 * Канал `vibeide-channel-page-vision` проверяется на настоящем локальном сервере и настоящем
 * каталоге: важно, каким запросом проверяется внешний движок, каким словом приходит отказ и что
 * `status` честно различает «не установлена», «установлена» и «не поддерживается».
 */

suite('pageVision: канал главного процесса — status, чтение страницы, внешний движок', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let PageVisionChannel: typeof ChannelModule.PageVisionChannel;
	let mapInstallProgress: typeof ChannelModule.mapInstallProgress;
	let decodePagePng: typeof ChannelModule.decodePagePng;
	let engineHasModel: typeof ChannelModule.engineHasModel;

	let server: Server;
	let port = 0;
	let handler: (req: IncomingMessage, res: ServerResponse) => void = () => { };
	const requests: { url: string; method: string }[] = [];
	let values: Record<string, unknown>;
	let tempRoot: string;
	const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

	suiteSetup(async function () {
		skipInElectronRenderer(this);
		({
			PageVisionChannel,
			mapInstallProgress,
			decodePagePng,
			engineHasModel,
		} = await import('../../electron-main/pageVision/pageVisionChannel.js'));
		const { createServer } = await import('http');
		server = createServer((req: IncomingMessage, res: ServerResponse) => {
			req.resume();
			req.on('end', () => {
				requests.push({ url: req.url ?? '', method: req.method ?? '' });
				handler(req, res);
			});
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
		port = (server.address() as AddressInfo).port;
	});

	suiteTeardown(async () => {
		if (!server) {
			return;
		}
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
	});

	setup(async () => {
		tempRoot = getRandomTestPath(tmpdir(), 'vsctests', 'pagevisionchannel');
		await fs.mkdir(tempRoot, { recursive: true });
		values = {};
		requests.length = 0;
		handler = (_req, res) => {
			res.writeHead(500, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ error: 'обработчик не назначен' }));
		};
	});

	teardown(async () => {
		await fs.rm(tempRoot, { recursive: true, force: true });
	});

	const respondJson = (res: ServerResponse, status: number, payload: unknown) => {
		res.writeHead(status, { 'content-type': 'application/json' });
		res.end(JSON.stringify(payload));
	};

	const createChannel = (overrides: { platform?: string; arch?: string; dir?: string } = {}) => new PageVisionChannel({
		dir: overrides.dir ?? tempRoot,
		configuration: { getValue: <T>(key: string) => values[key] as T },
		platform: overrides.platform ?? 'darwin',
		arch: overrides.arch ?? 'arm64',
	});

	test('status: по умолчанию — Tesseract, модель не установлена, внешний движок из умолчаний', async () => {
		const channel = createChannel();
		try {
			const status = await channel.call<PageVisionStatus>('test', 'status');
			assert.strictEqual(status.engine, 'tesseract');
			assert.strictEqual(status.builtin.state, 'not-installed');
			assert.strictEqual(status.builtin.model, '500m');
			assert.deepStrictEqual(status.external, { endpoint: 'http://127.0.0.1:11434', model: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp' });
		} finally {
			channel.dispose();
		}
	});

	test('status и install: не macOS arm64 — «unsupported» и отказ с русской причиной', async () => {
		values[PAGE_ENGINE_KEY] = 'builtin';
		values[EXTERNAL_ENDPOINT_KEY] = `http://127.0.0.1:${port}/`;
		values[EXTERNAL_MODEL_KEY] = 'hf.co/mohammadamindhm/granite-docling-v2-2b-llama.cpp';
		values[EXTERNAL_MODEL_KIND_KEY] = 'openai';
		const channel = createChannel({ platform: 'linux', arch: 'x64' });
		try {
			const status = await channel.call<PageVisionStatus>('test', 'status');
			assert.strictEqual(status.engine, 'builtin');
			assert.strictEqual(status.builtin.state, 'unsupported');
			assert.match(status.builtin.detail ?? '', /только на macOS с Apple Silicon/);
			assert.deepStrictEqual(status.external, {
				endpoint: `http://127.0.0.1:${port}`,
				model: 'hf.co/mohammadamindhm/granite-docling-v2-2b-llama.cpp',
			});
			const started = await channel.call<PageVisionInstallStartResult>('test', 'install', { model: '500m' });
			assert.strictEqual(started.ok, false);
			assert.match(started.error ?? '', /только на macOS с Apple Silicon/);
		} finally {
			channel.dispose();
		}
	});

	test('status и uninstall: установленная модель видна, удаляется и снова числится неустановленной', async () => {
		for (const file of BUILTIN_MODEL_FILES['500m']) {
			const parts = file.split('/');
			const dir = join(tempRoot, 'models', '500m', ...parts.slice(0, -1));
			await fs.mkdir(dir, { recursive: true });
			await fs.writeFile(join(dir, parts[parts.length - 1]), 'x');
		}
		await fs.mkdir(join(tempRoot, 'venv'), { recursive: true });
		const channel = createChannel();
		try {
			const before = await channel.call<PageVisionStatus>('test', 'status');
			assert.strictEqual(before.builtin.state, 'installed');
			assert.strictEqual(before.builtin.model, '500m');

			const removed = await channel.call<PageVisionUninstallResult>('test', 'uninstall');
			assert.strictEqual(removed.ok, true);

			const after = await channel.call<PageVisionStatus>('test', 'status');
			assert.strictEqual(after.builtin.state, 'not-installed');
		} finally {
			channel.dispose();
		}
	});

	test('readPage: при прежнем движке страница моделью не читается — русская причина', async () => {
		const channel = createChannel();
		try {
			const response = await channel.call<PageVisionReadPageResponse>('test', 'readPage', { png });
			assert.ok('error' in response);
			assert.match(response.error, /не выбран/);
			assert.strictEqual(requests.length, 0);
		} finally {
			channel.dispose();
		}
	});

	test('readPage: своя модель не установлена — русская причина без запуска помощника', async () => {
		values[PAGE_ENGINE_KEY] = 'builtin';
		const channel = createChannel();
		try {
			const response = await channel.call<PageVisionReadPageResponse>('test', 'readPage', { png });
			assert.ok('error' in response);
			assert.match(response.error, /не установлена/);
		} finally {
			channel.dispose();
		}
	});

	test('readPage: внешний движок — байты и base64 читаются одинаково, ответ становится Markdown', async () => {
		const doclang = '<doclang><section_header_level_1>Заголовок</section_header_level_1><text>Привет</text></doclang>';
		values[PAGE_ENGINE_KEY] = 'external';
		values[EXTERNAL_ENDPOINT_KEY] = `http://127.0.0.1:${port}`;
		values[EXTERNAL_MODEL_KEY] = 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp';
		values[EXTERNAL_MODEL_KIND_KEY] = 'ollama';
		handler = (_req, res) => respondJson(res, 200, { message: { role: 'assistant', content: doclang } });
		const expected = doclangToMarkdown(doclang).markdown;
		const channel = createChannel();
		try {
			const fromBytes = await channel.call<PageVisionReadPageResponse>('test', 'readPage', { png });
			assert.deepStrictEqual(fromBytes, { markdown: expected });
			const fromBase64 = await channel.call<PageVisionReadPageResponse>('test', 'readPage', { png: Buffer.from(png).toString('base64') });
			assert.deepStrictEqual(fromBase64, { markdown: expected });
			assert.strictEqual(requests.length, 2);
			assert.deepStrictEqual(requests.map(r => `${r.method} ${r.url}`), ['POST /api/chat', 'POST /api/chat']);
		} finally {
			channel.dispose();
		}
	});

	test('decodePagePng: байты, base64, data-URL, VSBuffer-подобное и объект с числовыми ключами', () => {
		const bytes = new Uint8Array([1, 2, 3]);
		const decoded = (...args: Parameters<typeof decodePagePng>) => Array.from(decodePagePng(...args) ?? []);
		assert.deepStrictEqual(decoded(bytes), [1, 2, 3]);
		assert.deepStrictEqual(decoded('AQID'), [1, 2, 3]);
		assert.deepStrictEqual(decoded('data:image/png;base64,AQID'), [1, 2, 3]);
		assert.deepStrictEqual(decoded({ buffer: bytes }), [1, 2, 3]);
		assert.deepStrictEqual(decoded({ '0': 1, '1': 2, '2': 3 }), [1, 2, 3]);
		assert.strictEqual(decodePagePng(''), undefined);
		assert.strictEqual(decodePagePng(undefined), undefined);
		assert.strictEqual(decodePagePng({ '0': 300 }), undefined);
	});

	test('checkExternal (Ollama): GET /api/tags, модель на месте — «Всё готово», и это видно в status', async () => {
		values[EXTERNAL_ENDPOINT_KEY] = `http://127.0.0.1:${port}`;
		values[EXTERNAL_MODEL_KEY] = 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp';
		values[EXTERNAL_MODEL_KIND_KEY] = 'ollama';
		handler = (_req, res) => respondJson(res, 200, { models: [{ name: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp' }, { name: 'qwen3:8b' }] });
		const channel = createChannel();
		try {
			const result = await channel.call<PageVisionCheckExternalResult>('test', 'checkExternal');
			assert.deepStrictEqual(result, { ok: true, detail: 'Всё готово' });
			assert.deepStrictEqual(requests.map(r => `${r.method} ${r.url}`), ['GET /api/tags']);
			const status = await channel.call<PageVisionStatus>('test', 'status');
			assert.strictEqual(status.external.checked, true);
			assert.strictEqual(status.external.ok, true);
			assert.strictEqual(status.external.detail, 'Всё готово');
		} finally {
			channel.dispose();
		}
	});

	test('checkExternal (Ollama): модели нет — подсказка с ollama pull, модель не запускается', async () => {
		values[EXTERNAL_ENDPOINT_KEY] = `http://127.0.0.1:${port}`;
		values[EXTERNAL_MODEL_KEY] = 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp';
		values[EXTERNAL_MODEL_KIND_KEY] = 'ollama';
		handler = (_req, res) => respondJson(res, 200, { models: [{ name: 'qwen3:8b' }] });
		const channel = createChannel();
		try {
			const result = await channel.call<PageVisionCheckExternalResult>('test', 'checkExternal');
			assert.strictEqual(result.ok, false);
			assert.match(result.detail, /Модели «hf.co\/mohammadamindhm\/granite-docling-v2-500m-llama.cpp» нет в движке/);
			assert.match(result.detail, /ollama pull hf.co\/mohammadamindhm\/granite-docling-v2-500m-llama.cpp/);
			// Проверка читает только список моделей: ни /api/chat, ни /api/generate не зовутся.
			assert.deepStrictEqual(requests.map(r => r.url), ['/api/tags']);
		} finally {
			channel.dispose();
		}
	});

	test('engineHasModel: неявный :latest у Ollama — та же модель', () => {
		assert.strictEqual(engineHasModel(['qwen3:latest'], 'qwen3'), true);
		assert.strictEqual(engineHasModel(['qwen3'], 'qwen3:latest'), true);
		assert.strictEqual(engineHasModel(['qwen3:8b'], 'qwen3'), false);
		assert.strictEqual(engineHasModel(['hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp'], 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp'), true);
		assert.strictEqual(engineHasModel([], 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp'), false);
	});

	test('checkExternal (OpenAI-совместимый): GET /v1/models, ищем data[].id', async () => {
		values[EXTERNAL_ENDPOINT_KEY] = `http://127.0.0.1:${port}`;
		values[EXTERNAL_MODEL_KEY] = 'hf.co/mohammadamindhm/granite-docling-v2-2b-llama.cpp';
		values[EXTERNAL_MODEL_KIND_KEY] = 'openai';
		handler = (_req, res) => respondJson(res, 200, { data: [{ id: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp' }] });
		const channel = createChannel();
		try {
			const missing = await channel.call<PageVisionCheckExternalResult>('test', 'checkExternal');
			assert.strictEqual(missing.ok, false);
			assert.match(missing.detail, /Модели «hf.co\/mohammadamindhm\/granite-docling-v2-2b-llama.cpp» нет в движке/);
			assert.deepStrictEqual(requests.map(r => `${r.method} ${r.url}`), ['GET /v1/models']);

			handler = (_req, res) => respondJson(res, 200, { data: [{ id: 'hf.co/mohammadamindhm/granite-docling-v2-2b-llama.cpp' }] });
			const found = await channel.call<PageVisionCheckExternalResult>('test', 'checkExternal');
			assert.deepStrictEqual(found, { ok: true, detail: 'Всё готово' });
		} finally {
			channel.dispose();
		}
	});

	test('checkExternal: движок не запущен — «Движок не запущен по адресу …»', async () => {
		const { createServer } = await import('http');
		const closedPort = await new Promise<number>(resolve => {
			const probe = createServer();
			probe.listen(0, '127.0.0.1', () => {
				const probePort = (probe.address() as AddressInfo).port;
				probe.close(() => resolve(probePort));
			});
		});
		values[EXTERNAL_ENDPOINT_KEY] = `http://127.0.0.1:${closedPort}`;
		const channel = createChannel();
		try {
			const result = await channel.call<PageVisionCheckExternalResult>('test', 'checkExternal');
			assert.strictEqual(result.ok, false);
			assert.strictEqual(result.detail, `Движок не запущен по адресу http://127.0.0.1:${closedPort}`);
		} finally {
			channel.dispose();
		}
	});

	test('mapInstallProgress: русские фразы стадий и проценты только при скачивании', () => {
		assert.deepStrictEqual(mapInstallProgress({ stage: 'venv', detail: 'Создаю окружение Python…' }), { stage: 'venv', detail: 'Создаю окружение' });
		assert.deepStrictEqual(mapInstallProgress({ stage: 'download', percent: 43, detail: 'Скачиваю model.safetensors (1/3)' }), { stage: 'download', percent: 43, detail: 'Скачиваю модель — 43 %' });
		assert.deepStrictEqual(mapInstallProgress({ stage: 'download', detail: 'Скачано 12 МБ: model.safetensors' }), { stage: 'download', detail: 'Скачиваю модель' });
		assert.deepStrictEqual(mapInstallProgress({ stage: 'verify', detail: 'Проверяю установленные файлы…' }), { stage: 'verify', detail: 'Проверяю файлы' });
	});
});
