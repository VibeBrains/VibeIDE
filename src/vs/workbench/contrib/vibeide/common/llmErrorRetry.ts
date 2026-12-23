/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ModelUnavailability } from './modelAvailability.js';
import { isContextOverflow, parseContextOverflowError, REGION_RESTRICTION_PATTERN } from './sendLLMMessageTypes.js';

/** What the chat knows about a failed model call when it decides whether to ask again */
export interface LlmErrorFacts {
	/** Error text as the LLM layer reported it, before any translation */
	message: string;
	/** HTTP status the provider answered with, when it answered at all */
	httpStatus?: number;
	/** Verdict the provider put into the response body itself (`quota`, `rate-limit`) */
	refusalKind?: string;
	/** The vendor's safety filter declined the request */
	safetyRefusal: boolean;
	/** The empty-response circuit breaker tripped on this very error */
	emptyBreakerTripped: boolean;
	/** Another model may answer the turn (the Auto mode), as opposed to a model the person pinned */
	canSwitchModel: boolean;
	/** The provider said «slow down»: a 429, or a throttling verdict buried in a body that came with a 200 */
	rateLimit: boolean;
	/** Seconds the provider asked to wait before the next request (`Retry-After`), when it sent a usable value */
	retryAfterSeconds?: number;
}

/** Where the turn stands in its attempts, and what the person configured for them */
export interface LlmRetryContext {
	/** Number of the send that just failed, counted from 1 on the model the turn is on */
	attempt: number;
	/** A local server fails fast when it is down, so its repeats start sooner */
	isLocalProvider: boolean;
	/** The visible rate-limit pause can still be taken: it is switched on, its streak is not spent and the wait fits its cap */
	rateLimitWaitAvailable: boolean;
	/** The visible rate-limit pause has already run for this thread without an answer in between */
	rateLimitPaused: boolean;
	/** `vibeide.chat.maxRetries` */
	maxRetries: number;
	/** `vibeide.chat.retryInitialDelayMs` */
	retryInitialDelayMs: number;
	/** `vibeide.chat.retryMaxDelayMs` */
	retryMaxDelayMs: number;
}

/** Why a repeat is scheduled: what the pause shows the person, and how Auto picks the next model */
export type LlmRetryCause = 'rateLimit' | 'serverError' | 'network' | 'transient';

export type LlmRetryDecision =
	/** `retryAfterTooLong`: the provider asked for a wait longer than the agent is willing to sit out */
	| { kind: 'stop'; reason: 'notRetryable' | 'retryAfterTooLong' | 'retriesSpent' }
	| { kind: 'retry'; delayMs: number; cause: LlmRetryCause; retryNumber: number; retriesPlanned: number }
	/** The visible rate-limit pause takes the turn over: it waits out the provider's window and resumes the turn itself */
	| { kind: 'autoWait' }
	/** `skipFailedProvider`: the provider is down, not the model, so its other models are no way out */
	| { kind: 'nextModel'; skipFailedProvider: boolean };

/** 4xx answers that a repeat can still fix: the request timed out, collided, came too early or was throttled */
const TRANSIENT_CLIENT_STATUSES: ReadonlySet<number> = new Set([408, 409, 425, 429]);

/** The longest `Retry-After` the agent sits out itself; a longer ask ends the turn with its length said aloud */
export const MAX_RETRY_AFTER_WAIT_SECONDS = 30;

/** A 429 that names no wait gets quick repeats first, one delay per repeat, before the visible pause takes over */
const RATE_LIMIT_QUICK_RETRY_DELAYS_MS: readonly number[] = [2_000, 4_000];

/** First repeat delay of a local provider: it fails fast when it is down, so a short wait is enough */
const LOCAL_PROVIDER_FIRST_RETRY_DELAY_MS = 500;

/** The server of the provider answered with an error: the provider is down, or its upstream is */
const SERVER_ERROR_STATUSES = { from: 500, to: 599 } as const;

/** Statuses that say the key, the plan or the balance does not reach the model */
const UNAUTHORIZED_STATUS = 401;
const PAYMENT_REQUIRED_STATUS = 402;
const FORBIDDEN_STATUS = 403;

/** Statuses the adapter writes into its own 5xx message when the response itself carries none */
const STATUS_IN_MESSAGE = /\(HTTP (?<status>\d{3})\)/;

/** No answer came at all: the connection was refused, reset, cut or never resolved */
const NETWORK_FAILURE = /APIConnectionError|Failed to connect|fetch failed|Connection error|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|socket hang ?up|network error|getaddrinfo|\bterminated\b/i;

type LlmErrorClass = 'fatal' | 'unavailable' | 'rejected' | 'rateLimit' | 'serverError' | 'network' | 'transient';

function statusOf(facts: LlmErrorFacts): number | undefined {
	if (facts.httpStatus !== undefined) {
		return facts.httpStatus;
	}
	const fromMessage = STATUS_IN_MESSAGE.exec(facts.message)?.groups?.status;
	return fromMessage === undefined ? undefined : Number(fromMessage);
}

/** Only the person can change the outcome, and the model and the provider are not what failed */
function isFatal(facts: LlmErrorFacts): boolean {
	return facts.safetyRefusal
		|| facts.emptyBreakerTripped
		|| !!parseContextOverflowError(facts.message)
		|| isContextOverflow(facts.message);
}

/**
 * Does the error show the model closed to this person, and what does it prove about the rest of the provider
 * A spent quota is the account's, so it closes the whole provider
 * A region lock, a refused key (401, 403) and a model outside the plan close only the model that answered with them
 * A safety refusal and a context that does not fit say nothing about access, whatever status they came with
 * The same fact the retry policy acts on and «Авто» remembers, so the two cannot disagree
 */
export function unavailabilityOf(facts: LlmErrorFacts): ModelUnavailability | undefined {
	if (isFatal(facts)) {
		return undefined;
	}
	if (REGION_RESTRICTION_PATTERN.test(facts.message)) {
		return { scope: 'model', reason: 'region' };
	}
	const status = statusOf(facts);
	if (facts.refusalKind === 'quota' || status === PAYMENT_REQUIRED_STATUS) {
		return { scope: 'provider', reason: 'quota' };
	}
	if (facts.refusalKind === 'auth' || status === UNAUTHORIZED_STATUS || status === FORBIDDEN_STATUS) {
		return { scope: 'model', reason: 'access' };
	}
	return undefined;
}

/**
 * `fatal`: only the person can change the outcome
 * That is a context that does not fit, a safety refusal and a tripped breaker
 * Those errors also carry a recovery action in the chat, and a retry behind the person's back would hide it
 *
 * `unavailable`: the model is closed to this person (see {@link unavailabilityOf})
 * That is a spent quota, a region lock, a refused key or a model outside the plan
 * The same model refuses the same way, but another one may answer, so Auto moves on and a pinned model stops
 *
 * `rejected`: any other 4xx answer is about the request itself, so the same model answers the same way
 *
 * Everything else is transient: an unreadable successful response, a gateway 5xx, a dropped connection
 */
function classifyLlmError(facts: LlmErrorFacts): LlmErrorClass {
	if (isFatal(facts)) {
		return 'fatal';
	}
	if (unavailabilityOf(facts)) {
		return 'unavailable';
	}
	const status = statusOf(facts);
	if (status !== undefined && status >= 400 && status < 500 && !TRANSIENT_CLIENT_STATUSES.has(status)) {
		return 'rejected';
	}
	if (facts.rateLimit || status === 429) {
		return 'rateLimit';
	}
	if (status !== undefined && status >= SERVER_ERROR_STATUSES.from && status <= SERVER_ERROR_STATUSES.to) {
		return 'serverError';
	}
	return NETWORK_FAILURE.test(facts.message) ? 'network' : 'transient';
}

/**
 * What to do with a failed model call: one policy for the whole chat, so no layer under it repeats on its own
 *
 * Ends the turn at once on an error only the person can fix
 * A model closed to this person (quota, region, key, plan) ends a pinned turn too, and in Auto the next model takes it
 * A 429 that names no wait is repeated twice quickly, then the visible rate-limit pause takes over
 * Everything else is repeated up to the configured count with a growing delay
 * The provider's `Retry-After` raises that delay, and a longer ask than the agent sits out ends the turn
 * In the Auto mode the next model takes the turn, unless the error means the provider itself is down
 */
export function decideLlmRetry(facts: LlmErrorFacts, context: LlmRetryContext): LlmRetryDecision {
	const errorClass = classifyLlmError(facts);
	if (errorClass === 'fatal') {
		return { kind: 'stop', reason: 'notRetryable' };
	}
	if (errorClass === 'unavailable') {
		// Another model may answer what this one is closed for
		// The other models of a provider whose quota is spent are no way out
		return facts.canSwitchModel
			? { kind: 'nextModel', skipFailedProvider: unavailabilityOf(facts)?.scope === 'provider' }
			: { kind: 'stop', reason: 'notRetryable' };
	}
	if (errorClass === 'rejected') {
		// Another model may answer what this one refuses
		return facts.canSwitchModel ? { kind: 'nextModel', skipFailedProvider: false } : { kind: 'stop', reason: 'notRetryable' };
	}
	const retryAfter = facts.retryAfterSeconds;
	if (errorClass === 'rateLimit') {
		const quickDelay = retryAfter === undefined && !context.rateLimitPaused ? RATE_LIMIT_QUICK_RETRY_DELAYS_MS[context.attempt - 1] : undefined;
		if (quickDelay !== undefined && context.attempt <= context.maxRetries) {
			return {
				kind: 'retry',
				delayMs: quickDelay,
				cause: 'rateLimit',
				retryNumber: context.attempt,
				retriesPlanned: Math.min(RATE_LIMIT_QUICK_RETRY_DELAYS_MS.length, context.maxRetries),
			};
		}
		if (context.rateLimitWaitAvailable) {
			return { kind: 'autoWait' };
		}
	}
	if (facts.canSwitchModel) {
		return { kind: 'nextModel', skipFailedProvider: errorClass === 'serverError' || errorClass === 'network' };
	}
	if (retryAfter !== undefined && retryAfter > MAX_RETRY_AFTER_WAIT_SECONDS) {
		return { kind: 'stop', reason: 'retryAfterTooLong' };
	}
	if (context.attempt > context.maxRetries) {
		return { kind: 'stop', reason: 'retriesSpent' };
	}
	const firstDelay = context.isLocalProvider ? LOCAL_PROVIDER_FIRST_RETRY_DELAY_MS : context.retryInitialDelayMs;
	const backoffMs = Math.min(firstDelay * Math.pow(2, context.attempt - 1), context.retryMaxDelayMs);
	return {
		kind: 'retry',
		delayMs: retryAfter === undefined ? backoffMs : Math.max(retryAfter * 1000, backoffMs),
		cause: errorClass,
		retryNumber: context.attempt,
		retriesPlanned: context.maxRetries,
	};
}

/**
 * `Retry-After` as seconds: a number of seconds or an HTTP date
 * Anything else, zero and a moment already past are no usable ask
 */
export function parseRetryAfterSeconds(value: string | undefined, nowMs: number): number | undefined {
	const text = value?.trim();
	if (!text) {
		return undefined;
	}
	if (/^\d+(\.\d+)?$/.test(text)) {
		const seconds = Number(text);
		return seconds > 0 ? seconds : undefined;
	}
	const dateMs = Date.parse(text);
	if (Number.isNaN(dateMs)) {
		return undefined;
	}
	const seconds = Math.ceil((dateMs - nowMs) / 1000);
	return seconds > 0 ? seconds : undefined;
}

/** The first usable `Retry-After` among the header sets an error carries, lower-cased names as the SDK and the diagnostics give them */
export function firstRetryAfterSeconds(headerSets: ReadonlyArray<Readonly<Record<string, string>> | undefined>, nowMs: number): number | undefined {
	for (const headers of headerSets) {
		const seconds = parseRetryAfterSeconds(headers?.['retry-after'], nowMs);
		if (seconds !== undefined) {
			return seconds;
		}
	}
	return undefined;
}

/** A wait in words a person reads off a card: seconds, minutes, hours or days */
export function formatWaitDuration(seconds: number): string {
	if (seconds < 120) {
		return `${Math.round(seconds)} с`;
	}
	if (seconds < 2 * 3600) {
		return `${Math.round(seconds / 60)} мин`;
	}
	if (seconds < 48 * 3600) {
		return `${Math.round(seconds / 3600)} ч`;
	}
	return `${Math.round(seconds / 86400)} сут`;
}

// ── Сбой хода внешнего агента ─────────────────────────────────────────────────
// Гость (ACP-агент) сообщает о сбое провайдера своим текстом, а не нашими фактами вызова:
// класс восстанавливается из текста теми же признаками, по которым мы судим свои вызовы.
// Классы названы так, как их называет Hermes Agent в turn-end хуке: лимит, авторизация,
// сервер, сеть; таймаут вынесен отдельно, чтобы его длительность читалась человеком
// (по сводке 17.12.2026: Hermes Agent 1.0.5/1.0.6 — восстановление после сбоя и понятные таймауты).

export type GuestFailureClass = 'rateLimit' | 'auth' | 'serverError' | 'network' | 'timeout' | 'unknown';

/** Таймаут ответа: провайдер или шлюз не прислали ответ за отведённое время */
const GUEST_TIMEOUT_FAILURE = /timed?\s*out|timeout|ETIMEDOUT|deadline exceeded|не ответил|истекло время ожидания|истёк таймаут|таймаут/i;

/** Авторизация: ключ, план или баланс не пускают к модели */
const GUEST_AUTH_FAILURE = /unauthori[sz]ed|invalid\s+(?:x-)?api[-_ ]?key|incorrect api key|authentication|permission denied|forbidden|invalid token|auth(?:entication)? required|access denied|quota|insufficient (?:balance|credits)|payment required|биллинг|баланс|ключ(?:а)? не принят|авторизац/i;

/** Лимит запросов: провайдер просит сбавить темп */
const GUEST_RATE_LIMIT_FAILURE = /rate[ -]?limit|too many requests|throttl|quota exceeded|превышен лимит|слишком много запросов/i;

/** Сервер провайдера: 5xx или его словесный эквивалент */
const GUEST_SERVER_FAILURE = /internal server error|bad gateway|service unavailable|gateway time-?out|server error|overloaded|upstream error|сбой сервера|сервер недоступен/i;

/** Статус, названный в тексте ошибки: `(HTTP 429)`, `HTTP 503`, `status code 502`, голый 429 */
const GUEST_STATUS = /(?:\(HTTP\s+|\bHTTP\s+|\bstatus(?:\s+code)?\s*[:=]?\s*|\bкод\s+)(?<status>[45]\d\d)\b|\b(?<bare429>429)\b/i;

function statusFromGuestMessage(message: string): number | undefined {
	const match = GUEST_STATUS.exec(message);
	const raw = match?.groups?.['status'] ?? match?.groups?.['bare429'];
	return raw === undefined ? undefined : Number(raw);
}

/** Сбой хода гостя: класс по тексту ошибки и статусу, если он пришёл отдельно */
export function classifyGuestFailure(message: string, httpStatus?: number): GuestFailureClass {
	const text = message.trim();
	if (!text && httpStatus === undefined) {
		return 'unknown';
	}
	const status = httpStatus ?? statusFromGuestMessage(text);
	if (status === 408 || GUEST_TIMEOUT_FAILURE.test(text)) {
		return 'timeout';
	}
	if (status === 429 || GUEST_RATE_LIMIT_FAILURE.test(text)) {
		return 'rateLimit';
	}
	if (status === 401 || status === 402 || status === 403 || GUEST_AUTH_FAILURE.test(text)) {
		return 'auth';
	}
	if (status !== undefined && status >= SERVER_ERROR_STATUSES.from && status <= SERVER_ERROR_STATUSES.to || GUEST_SERVER_FAILURE.test(text)) {
		return 'serverError';
	}
	if (NETWORK_FAILURE.test(text)) {
		return 'network';
	}
	return 'unknown';
}

/** Длительность ожидания, названная в тексте таймаута: `timed out after 30 s`, `timeout 120000ms`, `таймаут 2 мин` */
/** Единицы длительности — общие для первого значения и последующих частей составной записи */
const TIMEOUT_UNIT_PATTERN = 'ms|мс|milliseconds?|s|sec(?:onds?)?|с|сек(?:унд\\p{L}*)?|min(?:utes?)?|мин|m|h|hours?|ч';
/** Составная длительность после первой части: `1 min 30 s`, `2 ч и 10 мин` */
const GUEST_TIMEOUT_DURATION_REST = new RegExp(`^[\\sи]*(?<value>\\d+(?:\\.\\d+)?)\\s*(?<unit>${TIMEOUT_UNIT_PATTERN})(?![a-zа-яё])`, 'iu');

/** Длительность ожидания, названная в тексте таймаута: `timed out after 30 s`, `timeout 120000ms`, `таймаут 2 мин`, `1 min 30 s` */
const GUEST_TIMEOUT_DURATION = new RegExp(`(?:timed?\\s*out|timeout|таймаут\\p{L}*)[^0-9\\n]{0,24}(?<value>\\d+(?:\\.\\d+)?)\\s*(?<unit>${TIMEOUT_UNIT_PATTERN})(?![a-zа-яё])`, 'iu');

const TIMEOUT_UNIT_MS: Readonly<Record<string, number>> = {
	ms: 1, мс: 1, millisecond: 1, milliseconds: 1,
	s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000, с: 1000, сек: 1000, секунда: 1000, секунд: 1000,
	m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000, мин: 60_000,
	h: 3_600_000, hour: 3_600_000, hours: 3_600_000, ч: 3_600_000,
};

/** Сколько ждали ответа, если длительность названа в тексте ошибки */
export function parseFailureTimeoutMs(message: string): number | undefined {
	const match = GUEST_TIMEOUT_DURATION.exec(message);
	if (!match?.groups) {
		return undefined;
	}
	const first = timeoutPartMs(match.groups['value'], match.groups['unit']);
	if (first === undefined) {
		return undefined;
	}
	// The rest of a compound duration: «1 min 30 s» is 90 s, not the first part alone.
	let total = first;
	let rest = message.slice(match.index + match[0].length);
	let part = GUEST_TIMEOUT_DURATION_REST.exec(rest);
	while (part?.groups) {
		const partMs = timeoutPartMs(part.groups['value'], part.groups['unit']);
		if (partMs === undefined) {
			break;
		}
		total += partMs;
		rest = rest.slice(part[0].length);
		part = GUEST_TIMEOUT_DURATION_REST.exec(rest);
	}
	return total;
}

function timeoutPartMs(valueText: string | undefined, unitText: string | undefined): number | undefined {
	const value = Number(valueText);
	const unit = unitText === undefined ? undefined : TIMEOUT_UNIT_MS[unitText.toLowerCase()];
	if (!Number.isFinite(value) || value <= 0 || unit === undefined) {
		return undefined;
	}
	return Math.round(value * unit);
}

/** Ожидание словами человека: миллисекунды до секунды, дальше секунды, минуты и часы без лишних нулей */
export function formatTimeoutDuration(ms: number): string {
	const totalMs = Math.max(0, Math.round(ms));
	if (totalMs < 1000) {
		return `${totalMs} мс`;
	}
	const totalSeconds = Math.round(totalMs / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	const parts: string[] = [];
	if (hours > 0) { parts.push(`${hours} ч`); }
	if (minutes > 0) { parts.push(`${minutes} мин`); }
	if (seconds > 0) { parts.push(`${seconds} с`); }
	return parts.join(' ');
}

/** После чего агент восстановился — словами для строки «восстановился после …» */
export function guestFailureReason(failureClass: GuestFailureClass, timeoutMs?: number): string {
	switch (failureClass) {
		case 'rateLimit': return 'лимита запросов';
		case 'auth': return 'отказа в авторизации';
		case 'serverError': return 'сбоя сервера провайдера';
		case 'network': return 'обрыва связи с провайдером';
		case 'timeout': return timeoutMs === undefined ? 'таймаута ожидания' : `таймаута ожидания (${formatTimeoutDuration(timeoutMs)})`;
		case 'unknown': return 'сбоя провайдера';
	}
}

/** Сообщение человеку, когда следующий ход гостя после сбоя прошёл: «восстановился после X» */
export function guestRecoveryMessage(failureClass: GuestFailureClass, timeoutMs?: number): string {
	return `Внешний агент восстановился после ${guestFailureReason(failureClass, timeoutMs)}.`;
}
