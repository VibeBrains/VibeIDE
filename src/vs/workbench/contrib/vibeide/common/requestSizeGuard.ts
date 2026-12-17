/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the License.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Размер тела запроса ДО отправки
 *
 * Провайдер отказывает слишком большому телу уже после того, как мегабайты ушли в сеть,
 * а агент не видит, из чего сложился вес. Проверка стоит до `fetch` и называет размер
 *
 * Модуль чистый: строка тела и предел на входе, разбор на выходе
 */

/** Предел по умолчанию в настройке `vibeide.agent.maxRequestBytes`: 0 — не проверять */
export const REQUEST_MAX_BYTES_OFF = 0;

/** Строка длиннее этого считается крупным вложением — картинкой или файлом в base64 */
const LARGE_STRING_CHARS = 100_000;

export interface IRequestSizeBreakdown {
	/** Байтов в теле запроса, как оно уйдёт в сеть */
	readonly bytes: number;
	/** Крупные вложения: сколько их и сколько байтов они занимают */
	readonly blobs: { readonly count: number; readonly bytes: number };
}

/** Сколько байтов занимает строка в UTF-8 */
export function utf8BytesOf(text: string): number {
	return new TextEncoder().encode(text).length;
}

/** Разобрать вес тела запроса: всё тело и крупные вложения в нём */
export function requestSizeBreakdown(body: string, bytes: number): IRequestSizeBreakdown {
	let count = 0;
	let blobBytes = 0;
	const visit = (value: unknown): void => {
		if (typeof value === 'string') {
			if (value.length >= LARGE_STRING_CHARS) {
				count++;
				blobBytes += utf8BytesOf(value);
			}
			return;
		}
		if (Array.isArray(value)) { value.forEach(visit); return; }
		if (value && typeof value === 'object') { Object.values(value).forEach(visit); }
	};
	try {
		visit(JSON.parse(body));
	} catch {
		// Тело не JSON — остаётся общий вес
	}
	return { bytes, blobs: { count, bytes: blobBytes } };
}

/**
 * Превышен ли предел: `undefined` — тело влезает или предел не задан
 *
 * Кодирование нужно только телу, которое может не влезть: байт в строке не больше трёх на кодовую единицу,
 * поэтому тело, втрое более длинное, чем предел, влезает наверняка — без подсчёта. Остальное кодируется точно:
 * по числу символов предела не угадать, кириллица занимает два байта на символ
 */
export function requestSizeExceeded(body: string, maxBytes: number | undefined): IRequestSizeBreakdown | undefined {
	if (!maxBytes || maxBytes <= REQUEST_MAX_BYTES_OFF || typeof body !== 'string') { return undefined; }
	if (body.length * 3 <= maxBytes) { return undefined; }
	const bytes = utf8BytesOf(body);
	return bytes > maxBytes ? requestSizeBreakdown(body, bytes) : undefined;
}

const megabytes = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Начало сообщения о нашем собственном отказе: по нему чат отличает вес запроса от переполнения контекста */
export const REQUEST_TOO_LARGE_PREFIX = 'VibeRequestTooLarge';

export interface IRequestTooLarge {
	readonly bytes: number;
	readonly limit: number;
	readonly blobs: { readonly count: number; readonly bytes: number };
}

/** Сообщение об отказе: разбираемая шапка с числами и затем читаемое пояснение */
export function requestTooLargeMessage(breakdown: IRequestSizeBreakdown, limit: number): string {
	return `${REQUEST_TOO_LARGE_PREFIX} bytes=${breakdown.bytes} limit=${limit} blobs=${breakdown.blobs.count} blobsBytes=${breakdown.blobs.bytes}: ${describeRequestSize(breakdown, limit)}`;
}

/** Прочитать наш отказ из сообщения об ошибке; `undefined` — ошибка другая */
export function parseRequestTooLarge(message: string | null | undefined): IRequestTooLarge | undefined {
	if (!message || !message.startsWith(REQUEST_TOO_LARGE_PREFIX)) { return undefined; }
	const nums = (key: string): number => Number(new RegExp(`(?:^|\\s)${key}=(\\d+)`).exec(message)?.[1] ?? NaN);
	const count = nums('blobs');
	const value: IRequestTooLarge = { bytes: nums('bytes'), limit: nums('limit'), blobs: { count: Number.isNaN(count) ? 0 : count, bytes: nums('blobsBytes') } };
	return Number.isFinite(value.bytes) && Number.isFinite(value.limit) ? value : undefined;
}

/** Текст отказа для ответа 413, который увидит вызывающий: размер, предел и доля вложений */
export function describeRequestSize(breakdown: IRequestSizeBreakdown, maxBytes: number): string {
	const blobs = breakdown.blobs.count > 0
		? ` ${breakdown.blobs.count} large attachment(s) take ${megabytes(breakdown.blobs.bytes)} of it.`
		: '';
	return `Request body is ${megabytes(breakdown.bytes)}, above the limit of ${megabytes(maxBytes)} set by vibeide.agent.maxRequestBytes; it was not sent.${blobs}`;
}
