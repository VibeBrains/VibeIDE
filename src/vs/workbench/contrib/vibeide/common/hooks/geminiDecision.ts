/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { keyPlacement, VibeProviderEntry, withQueryParams } from '../vibeProvidersFile.js';
import { VIBE_HOOK_DEFAULT_TIMEOUT_MS, VIBE_HOOK_MAX_TIMEOUT_MS } from './hookConfig.js';

/**
 * Gemini Decisions API as a binary hook: one question, one word back.
 *
 * The model (`gemini-decision-2`, released on Decisions API v1beta on 15.12.2026) scores a text as
 * yes/no with zero output tokens (по сводке 17.12.2026). The digest names neither the exact
 * endpoint path nor the response schema, so nothing is guessed here: the provider file declares
 * the address in `decisions.url` (with an optional `{model}` placeholder), and the answer text is
 * read from the shapes Gemini already uses plus a plain `answer`/`text` field. An answer is only
 * accepted when it is exactly «да» or «нет» — anything else is "unavailable", never a refusal.
 *
 * Everything here is pure except `askGeminiDecision`, which takes the fetch implementation as an
 * argument so the timeout and answer parsing can be tested without a network or a live service.
 */

/** Strict answers a decision hook understands. Case and surrounding whitespace are forgiven; punctuation is not. */
export type VibeDecisionAnswer = 'да' | 'нет';

export type VibeDecisionUnavailableReason = 'config' | 'timeout' | 'network' | 'http' | 'unreadable-answer';

export type VibeDecisionOutcome =
	| { readonly kind: 'answered'; readonly answer: VibeDecisionAnswer }
	/** No usable answer: the hook behaves as if it did not exist and never blocks. */
	| { readonly kind: 'unavailable'; readonly reason: VibeDecisionUnavailableReason; readonly detail?: string };

/** What a hook needs from a `protocol: "gemini"` provider to ask the Decisions API. */
export interface VibeGeminiDecisionTarget {
	readonly url: string;
	readonly model?: string;
	readonly auth?: VibeProviderEntry['auth'];
	readonly headers?: Readonly<Record<string, string>>;
	readonly query?: Readonly<Record<string, string>>;
	/** Renderer-visible key (settings or `.vibe/.env`), resolved by the providers service. */
	readonly apiKey?: string;
	/** OS environment variable name, resolved in the main process — the value never reaches the window. */
	readonly apiKeyEnv?: string;
}

export interface VibeGeminiDecisionRequest {
	readonly target: VibeGeminiDecisionTarget;
	readonly question: string;
	readonly timeoutMs: number;
}

export interface VibeDecisionHttpRequest {
	readonly url: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
}

export interface VibeDecisionHttpResponse {
	readonly ok: boolean;
	readonly status: number;
	text(): Promise<string>;
}

export type VibeDecisionFetch = (
	url: string,
	init: { readonly method: 'POST'; readonly headers: Readonly<Record<string, string>>; readonly body: string; readonly signal: AbortSignal },
) => Promise<VibeDecisionHttpResponse>;

const defaultFetch: VibeDecisionFetch = (url, init) => fetch(url, init);

/** The one-word contract handed to the classifier. */
export function buildDecisionQuestion(question: string): string {
	return `Ответь строго одним словом — «да» или «нет» — на вопрос: ${question.trim()}`;
}

/**
 * Reads the model's word. Only «да» and «нет» count: an explanation, a punctuation mark or a
 * Latin yes/no means the classifier did not follow the contract, and guessing would turn a
 * broken check into a refusal or a silent pass.
 */
export function parseDecisionAnswer(text: string | undefined): VibeDecisionAnswer | undefined {
	const flat = (text ?? '').trim().toLowerCase();
	return flat === 'да' || flat === 'нет' ? flat : undefined;
}

/**
 * Pulls the answer text out of a response body. The Decisions API response schema is not named in
 * the digest (по сводке 17.12.2026), so read only shapes the product already knows: a plain string,
 * `answer`/`text`, and the Gemini `candidates[0].content.parts[*].text` envelope.
 */
export function extractDecisionText(body: unknown): string | undefined {
	if (typeof body === 'string') {
		return body;
	}
	if (!body || typeof body !== 'object') {
		return undefined;
	}
	const root = body as Record<string, unknown>;
	for (const field of ['answer', 'text']) {
		const value = root[field];
		if (typeof value === 'string') {
			return value;
		}
	}
	const candidates = root['candidates'];
	if (!Array.isArray(candidates) || !candidates.length) {
		return undefined;
	}
	const first = candidates[0];
	if (!first || typeof first !== 'object') {
		return undefined;
	}
	const content = (first as Record<string, unknown>)['content'];
	if (!content || typeof content !== 'object') {
		return undefined;
	}
	const parts = (content as Record<string, unknown>)['parts'];
	if (!Array.isArray(parts)) {
		return undefined;
	}
	for (const part of parts) {
		if (part && typeof part === 'object') {
			const value = (part as Record<string, unknown>)['text'];
			if (typeof value === 'string') {
				return value;
			}
		}
	}
	return undefined;
}

/**
 * Builds the HTTP request for one question. `url` is required and must be https; `{model}` in it
 * is replaced by the provider's model (URL-encoded), so a vendor path that names the model can be
 * written without inventing query or body fields. The body is the ordinary Gemini `contents`
 * envelope with the single user text.
 */
export function buildDecisionHttpRequest(target: VibeGeminiDecisionTarget, question: string): VibeDecisionHttpRequest | undefined {
	const rawUrl = target.url?.trim();
	if (!rawUrl) {
		return undefined;
	}
	const model = target.model?.trim();
	const url = rawUrl.replaceAll('{model}', encodeURIComponent(model ?? ''));
	if (!model && rawUrl.includes('{model}')) {
		return undefined;
	}
	if (!/^https:\/\//i.test(url)) {
		return undefined;
	}
	const placement = keyPlacement(target.auth, target.apiKey, 'gemini');
	const headers: Record<string, string> = {
		...target.headers,
		...placement.headers,
		'Content-Type': 'application/json',
	};
	const body = JSON.stringify({
		contents: [{ role: 'user', parts: [{ text: buildDecisionQuestion(question) }] }],
	});
	return {
		url: withQueryParams(url, { ...target.query, ...placement.query }),
		headers,
		body,
	};
}

/** A time budget in the same bounds the hook config uses. */
function timeoutOf(timeoutMs: number): number {
	return Number.isFinite(timeoutMs) && timeoutMs > 0
		? Math.min(Math.floor(timeoutMs), VIBE_HOOK_MAX_TIMEOUT_MS)
		: VIBE_HOOK_DEFAULT_TIMEOUT_MS;
}

/**
 * Asks the Decisions API one yes/no question with a hard deadline.
 *
 * The timeout races the fetch itself rather than relying only on `AbortController`: a transport
 * or a test stub that ignores the signal must still finish on time. On any failure the outcome is
 * `unavailable` — never an answer — so the caller can let the action through as before the hook.
 */
export async function askGeminiDecision(
	target: VibeGeminiDecisionTarget,
	question: string,
	timeoutMs: number,
	fetchImpl: VibeDecisionFetch = defaultFetch,
): Promise<VibeDecisionOutcome> {
	const http = buildDecisionHttpRequest(target, question);
	if (!http) {
		return { kind: 'unavailable', reason: 'config', detail: 'адрес Decisions API не задан или не https' };
	}
	const limit = timeoutOf(timeoutMs);
	const controller = new AbortController();
	let timedOut = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
			reject(new Error('timeout'));
		}, limit);
	});
	try {
		const response = await Promise.race([
			fetchImpl(http.url, { method: 'POST', headers: http.headers, body: http.body, signal: controller.signal }),
			deadline,
		]);
		if (!response.ok) {
			return { kind: 'unavailable', reason: 'http', detail: `код ${response.status}` };
		}
		const raw = await Promise.race([response.text(), deadline]);
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			parsed = raw;
		}
		const answer = parseDecisionAnswer(extractDecisionText(parsed));
		if (!answer) {
			return { kind: 'unavailable', reason: 'unreadable-answer', detail: 'ответ не «да» и не «нет»' };
		}
		return { kind: 'answered', answer };
	} catch (e) {
		if (timedOut) {
			return { kind: 'unavailable', reason: 'timeout', detail: `${limit} мс` };
		}
		return { kind: 'unavailable', reason: 'network', detail: (e as Error).message };
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
}
