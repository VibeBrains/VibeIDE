/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import type { IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PAGE_VISION_MAX_TOKENS, PAGE_VISION_PROMPT } from '../../common/pageVision/engines.js';
import { skipInElectronRenderer } from './nodeOnly.js';
// Клиент живёт в electron-main, но это обычный Node с `fetch`: в окне модуль не загрузить,
// поэтому он подтягивается в `suiteSetup` после пропуска рендерера.
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import type * as ClientModule from '../../electron-main/pageVision/externalPageVisionClient.js';

/**
 * Внешний движок (Ollama и OpenAI-совместимый) проверяется на настоящем локальном сервере:
 * важно, что уходит в теле запроса и каким словом приходит отказ.
 */

suite('pageVision: внешний движок — Ollama и OpenAI-совместимый', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let server: Server;
	let port = 0;
	let readPageWithExternalEngine: typeof ClientModule.readPageWithExternalEngine;
	let handler: (req: IncomingMessage, res: ServerResponse, body: string) => void = () => { };
	const requests: { url: string; method: string; body: string }[] = [];
	const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47]);

	suiteSetup(async function () {
		skipInElectronRenderer(this);
		({ readPageWithExternalEngine } = await import('../../electron-main/pageVision/externalPageVisionClient.js'));
		const { createServer } = await import('http');
		server = createServer((req: IncomingMessage, res: ServerResponse) => {
			let body = '';
			req.setEncoding('utf8');
			req.on('data', chunk => { body += chunk; });
			req.on('end', () => {
				requests.push({ url: req.url ?? '', method: req.method ?? '', body });
				handler(req, res, body);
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

	setup(() => {
		requests.length = 0;
		handler = (_req, res) => {
			res.writeHead(500, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ error: 'обработчик не назначен' }));
		};
	});

	const respondJson = (res: ServerResponse, status: number, payload: unknown) => {
		res.writeHead(status, { 'content-type': 'application/json' });
		res.end(JSON.stringify(payload));
	};

	test('Ollama: /api/chat с картинкой base64 и промптом <doclang>', async () => {
		handler = (_req, res) => respondJson(res, 200, { message: { role: 'assistant', content: '<doclang><text>страница</text></doclang>' } });
		const result = await readPageWithExternalEngine({ endpoint: `http://127.0.0.1:${port}/`, model: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp', modelKind: 'ollama' }, png, 5000);
		assert.deepStrictEqual(result, { doclang: '<doclang><text>страница</text></doclang>' });
		assert.strictEqual(requests.length, 1);
		assert.strictEqual(requests[0].url, '/api/chat');
		assert.deepStrictEqual(JSON.parse(requests[0].body), {
			model: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp',
			stream: false,
			options: { temperature: 0, num_predict: PAGE_VISION_MAX_TOKENS },
			messages: [{ role: 'user', content: PAGE_VISION_PROMPT, images: [Buffer.from(png).toString('base64')] }],
		});
	});

	test('OpenAI-совместимый: /v1/chat/completions с image_url data-URL', async () => {
		handler = (_req, res) => respondJson(res, 200, { choices: [{ message: { content: '<doclang><text>openai</text></doclang>' } }] });
		const result = await readPageWithExternalEngine({ endpoint: `http://127.0.0.1:${port}`, model: 'hf.co/mohammadamindhm/granite-docling-v2-2b-llama.cpp', modelKind: 'openai' }, png, 5000);
		assert.deepStrictEqual(result, { doclang: '<doclang><text>openai</text></doclang>' });
		assert.strictEqual(requests[0].url, '/v1/chat/completions');
		const body = JSON.parse(requests[0].body) as { model: string; stream: boolean; temperature: number; max_tokens: number; messages: { role: string; content: unknown[] }[] };
		assert.strictEqual(body.model, 'hf.co/mohammadamindhm/granite-docling-v2-2b-llama.cpp');
		assert.strictEqual(body.stream, false);
		assert.strictEqual(body.temperature, 0);
		assert.strictEqual(body.max_tokens, PAGE_VISION_MAX_TOKENS);
		assert.deepStrictEqual(body.messages[0].content, [
			{ type: 'text', text: PAGE_VISION_PROMPT },
			{ type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(png).toString('base64')}` } },
		]);
	});

	test('модели нет в движке — отказ называет модель', async () => {
		handler = (_req, res) => respondJson(res, 404, { error: 'model "hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp" not found, try pulling it first' });
		await assert.rejects(
			readPageWithExternalEngine({ endpoint: `http://127.0.0.1:${port}`, model: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp', modelKind: 'ollama' }, png, 5000),
			(error: Error) => {
				assert.match(error.message, /нет модели «hf.co\/mohammadamindhm\/granite-docling-v2-500m-llama.cpp»/);
				return true;
			},
		);
	});

	test('пустой ответ — отдельная ошибка, а не пустая страница', async () => {
		handler = (_req, res) => respondJson(res, 200, { message: { role: 'assistant', content: '   \n' } });
		await assert.rejects(
			readPageWithExternalEngine({ endpoint: `http://127.0.0.1:${port}`, model: 'm', modelKind: 'ollama' }, png, 5000),
			(error: Error) => {
				assert.match(error.message, /пустой ответ/);
				return true;
			},
		);
		handler = (_req, res) => respondJson(res, 200, { choices: [{ message: { content: '' } }] });
		await assert.rejects(
			readPageWithExternalEngine({ endpoint: `http://127.0.0.1:${port}`, model: 'm', modelKind: 'openai' }, png, 5000),
			(error: Error) => {
				assert.match(error.message, /пустой ответ/);
				return true;
			},
		);
	});

	test('движок не запущен — сообщение называет адрес', async () => {
		const { createServer } = await import('http');
		const probe = createServer();
		await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', () => resolve()));
		const deadPort = (probe.address() as AddressInfo).port;
		await new Promise<void>(resolve => probe.close(() => resolve()));
		const endpoint = `http://127.0.0.1:${deadPort}`;
		await assert.rejects(
			readPageWithExternalEngine({ endpoint, model: 'm', modelKind: 'ollama' }, png, 5000),
			(error: Error) => {
				assert.match(error.message, /не запущен или недоступен по адресу/);
				assert.ok(error.message.includes(endpoint));
				return true;
			},
		);
	});

	test('HTTP-ошибка движка остаётся отличимой', async () => {
		handler = (_req, res) => respondJson(res, 500, { error: 'внутренняя беда' });
		await assert.rejects(
			readPageWithExternalEngine({ endpoint: `http://127.0.0.1:${port}`, model: 'm', modelKind: 'openai' }, png, 5000),
			(error: Error) => {
				assert.match(error.message, /HTTP 500/);
				return true;
			},
		);
	});

	test('тайм-аут: медленный ответ не ждёт вечно', async function () {
		this.timeout(10_000);
		handler = (_req, res) => {
			setTimeout(() => {
				if (!res.writableEnded && !res.destroyed) {
					respondJson(res, 200, { message: { content: 'поздно' } });
				}
			}, 1500);
		};
		const endpoint = `http://127.0.0.1:${port}`;
		await assert.rejects(
			readPageWithExternalEngine({ endpoint, model: 'm', modelKind: 'ollama' }, png, 150),
			(error: Error) => {
				assert.match(error.message, /Тайм-аут/);
				assert.ok(error.message.includes(endpoint));
				return true;
			},
		);
	});
});
