/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Чтение страницы моделью, которая уже работает на машине пользователя: Ollama или любой
 * OpenAI-совместимый сервер (llama.cpp, LM Studio).
 *
 * Сеть — только на адрес, который указал человек: других запросов и телеметрии здесь нет.
 * Ошибки различимы словами: «движок не запущен», «модели нет», «тайм-аут», «пустой ответ» —
 * иначе окно не отличит «модель не установлена» от «страница пустая».
 */

import { PAGE_VISION_MAX_TOKENS, PAGE_VISION_PROMPT } from '../../common/pageVision/engines.js';

/** Протокол внешнего движка. */
export type ExternalModelKind = 'ollama' | 'openai';

export interface ExternalPageVisionRequest {
	/** Адрес движка, например `http://127.0.0.1:11434`. */
	readonly endpoint: string;
	/** Имя модели в движке. */
	readonly model: string;
	/** Какой протокол у движка. */
	readonly modelKind: ExternalModelKind;
}

export interface ExternalPageVisionResult {
	readonly doclang: string;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const MODEL_MISSING_RE = /model[^.]*(not found|does not exist|not installed|unknown)|not found[^.]*model|no such model|try pulling|модел[ьи][^.]*не найден/i;

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function errorTextOf(json: unknown): string {
	if (!json || typeof json !== 'object') {
		return '';
	}
	const record = json as Record<string, unknown>;
	const direct = record['error'];
	if (typeof direct === 'string') {
		return direct.trim();
	}
	if (direct && typeof direct === 'object') {
		const nested = (direct as Record<string, unknown>)['message'];
		if (typeof nested === 'string') {
			return nested.trim();
		}
	}
	const message = record['message'];
	return typeof message === 'string' ? message.trim() : '';
}

function ollamaContent(json: unknown): string | undefined {
	if (!json || typeof json !== 'object') {
		return undefined;
	}
	const message = (json as { message?: unknown }).message;
	if (!message || typeof message !== 'object') {
		return undefined;
	}
	const content = (message as { content?: unknown }).content;
	return typeof content === 'string' ? content : undefined;
}

function openaiContent(json: unknown): string | undefined {
	if (!json || typeof json !== 'object') {
		return undefined;
	}
	const choices = (json as { choices?: unknown }).choices;
	if (!Array.isArray(choices) || choices.length === 0) {
		return undefined;
	}
	const message = (choices[0] as { message?: unknown })?.message;
	if (!message || typeof message !== 'object') {
		return undefined;
	}
	const content = (message as { content?: unknown }).content;
	if (typeof content === 'string') {
		return content;
	}
	if (Array.isArray(content)) {
		return content.map(part => {
			if (typeof part === 'string') {
				return part;
			}
			const text = (part as { text?: unknown } | undefined)?.text;
			return typeof text === 'string' ? text : '';
		}).join('');
	}
	return undefined;
}

function buildRequestBody(request: ExternalPageVisionRequest, base64: string): unknown {
	if (request.modelKind === 'ollama') {
		return {
			model: request.model,
			stream: false,
			options: { temperature: 0, num_predict: PAGE_VISION_MAX_TOKENS },
			messages: [{ role: 'user', content: PAGE_VISION_PROMPT, images: [base64] }],
		};
	}
	return {
		model: request.model,
		stream: false,
		temperature: 0,
		max_tokens: PAGE_VISION_MAX_TOKENS,
		messages: [{
			role: 'user',
			content: [
				{ type: 'text', text: PAGE_VISION_PROMPT },
				{ type: 'image_url', image_url: { url: `data:image/png;base64,${base64}` } },
			],
		}],
	};
}

/**
 * Прочитанную страницу в DocLang отдаёт внешний движок.
 *
 * Картинка уходит base64: у обоих протоколов это стандартная форма, а лишних зависимостей
 * для multipart не нужно. Обрыв по времени — свой `AbortController`, а не только внешний сигнал:
 * главный процесс Electron даёт `fetch`, но не обязан давать чужие обёртки.
 */
export async function readPageWithExternalEngine(
	request: ExternalPageVisionRequest,
	png: Uint8Array,
	timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<ExternalPageVisionResult> {
	const endpoint = request.endpoint.trim().replace(/\/+$/, '');
	const base64 = Buffer.from(png).toString('base64');
	const url = request.modelKind === 'ollama'
		? `${endpoint}/api/chat`
		: `${endpoint}/v1/chat/completions`;
	const controller = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, Math.max(1, timeoutMs));
	const timeoutError = () => new Error(`Тайм-аут: движок не ответил за ${timeoutMs} мс по адресу ${endpoint}`);
	const unavailableError = (error: unknown) => new Error(`Движок не запущен или недоступен по адресу ${endpoint}: ${messageOf(error)}`);

	try {
		let response: Response;
		try {
			response = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(buildRequestBody(request, base64)),
				signal: controller.signal,
			});
		} catch (error) {
			if (timedOut || controller.signal.aborted) {
				throw timeoutError();
			}
			throw unavailableError(error);
		}

		let text: string;
		try {
			text = await response.text();
		} catch (error) {
			if (timedOut || controller.signal.aborted) {
				throw timeoutError();
			}
			throw unavailableError(error);
		}

		let json: unknown;
		try {
			json = text.trim().length > 0 ? JSON.parse(text) : undefined;
		} catch {
			json = undefined;
		}

		if (!response.ok) {
			const detail = errorTextOf(json) || text.trim().slice(0, 300);
			if (response.status === 404 || MODEL_MISSING_RE.test(detail)) {
				throw new Error(`В движке нет модели «${request.model}» по адресу ${endpoint}${detail ? ` (${detail})` : ''}`);
			}
			throw new Error(`Движок ответил ошибкой HTTP ${response.status} по адресу ${endpoint}${detail ? `: ${detail}` : ''}`);
		}

		if (json === undefined) {
			throw new Error(`Движок вернул неразборчивый ответ по адресу ${endpoint}`);
		}
		const content = request.modelKind === 'ollama' ? ollamaContent(json) : openaiContent(json);
		if (content === undefined) {
			throw new Error(`Движок вернул ответ без текста страницы по адресу ${endpoint}`);
		}
		if (content.trim().length === 0) {
			throw new Error(`Движок вернул пустой ответ по адресу ${endpoint} — модель не прочитала страницу`);
		}
		return { doclang: content };
	} finally {
		clearTimeout(timer);
	}
}
