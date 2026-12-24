/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Мост между общим распознаванием текста и чтением страниц моделью.
 *
 * Распознавание (`common/imageQA/ocrService.ts`) живёт в `common` и вызывается из React-хуков,
 * у которых нет сервисов воркбенча. Поэтому чтение моделью ставится снаружи — одной точкой в
 * `electron-browser/pageVision/pageVisionReaderContribution.ts`, как и распознаватель OCR.
 *
 * Пока движок не выбран (`tesseract`) или чтение моделью не установлено, `readPageForOcr`
 * возвращает `undefined`, и путь Tesseract остаётся ровно прежним.
 */

import { PageEngine } from './engines.js';
import { choosePageRead, ModelPageReadOutcome } from './pageReader.js';

export interface PageVisionReader {
	/** Кто читает страницу по настройкам — читается на каждый вызов. */
	engine(): PageEngine;
	/** Прочитать страницу моделью. */
	read(png: Uint8Array): Promise<ModelPageReadOutcome>;
	/** Показать человеку уведомление об откате на Tesseract. */
	notify(message: string): void;
}

let configuredReader: PageVisionReader | undefined;
/** Уведомление об откате показывается один раз за сеанс окна. */
let failureNotified = false;

export function setPageVisionReader(reader: PageVisionReader | undefined): void {
	configuredReader = reader;
	failureNotified = false;
}

/** Выбран ли движок чтения моделью (нужно гейтам, чтобы не требовать Tesseract). */
export function isPageVisionEngineSelected(): boolean {
	if (!configuredReader) {
		return false;
	}
	try {
		return configuredReader.engine() !== 'tesseract';
	} catch {
		return false;
	}
}

/**
 * Прочитать страницу моделью, если она выбрана в настройках.
 *
 * `undefined` — читать как раньше, Tesseract. Ошибка модели не пробрасывается: страница уходит
 * в Tesseract, а человек один раз за сеанс получает уведомление с причиной.
 */
export async function readPageForOcr(png: Uint8Array): Promise<string | undefined> {
	const reader = configuredReader;
	if (!reader) {
		return undefined;
	}
	let engine: PageEngine;
	try {
		engine = reader.engine();
	} catch {
		return undefined;
	}
	if (engine === 'tesseract') {
		return undefined;
	}
	let attempt: ModelPageReadOutcome;
	try {
		attempt = await reader.read(png);
	} catch (error) {
		attempt = { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
	const choice = choosePageRead(engine, attempt, failureNotified);
	if (choice.source === 'model') {
		return choice.markdown ?? '';
	}
	if (choice.notification) {
		failureNotified = true;
		try {
			reader.notify(choice.notification);
		} catch { /* уведомление не должно мешать откату на Tesseract */ }
	}
	return undefined;
}

/** Только для тестов: сброс «уведомление уже показано». */
export function resetPageVisionNotificationForTests(): void {
	failureNotified = false;
}
