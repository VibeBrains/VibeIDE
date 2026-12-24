/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Чем читать страницу и что делать при ошибке модели.
 *
 * Модуль чистый: никакого ввода-вывода, только выбор по настройке и исходу чтения. Его зовут
 * и путь PDF, и путь картинок — поэтому решение о выборе и откате одно на всех, и проверяется
 * оно без сети и без настоящего движка.
 *
 * Правила простые:
 * - `tesseract` — как раньше, модель не трогаем;
 * - `builtin` или `external` — страницу читает модель; при ошибке страница уходит в Tesseract,
 *   а человек один раз за сеанс получает уведомление с причиной.
 */

import { PageEngine } from './engines.js';

/** Что ответила модель: готовый Markdown либо причина отказа. */
export type ModelPageReadOutcome =
	| { readonly ok: true; readonly markdown: string }
	| { readonly ok: false; readonly error: string };

/** Откуда взят текст страницы. */
export type PageReadSource = 'model' | 'tesseract';

export interface PageReadChoice {
	/** Кто прочитал (или прочитает) страницу. */
	readonly source: PageReadSource;
	/** Готовый Markdown, когда страницу прочитала модель. */
	readonly markdown?: string;
	/** Уведомление человеку, если модель не ответила и страница ушла в Tesseract. */
	readonly notification?: string;
}

/** Выбрано ли чтение моделью, а не прежним Tesseract. */
export function isModelPageEngine(engine: PageEngine): boolean {
	return engine === 'builtin' || engine === 'external';
}

/** Текст единственного уведомления о том, что модель не ответила и был откат. */
export function pageReadFailureNotice(error: string): string {
	const reason = error.trim().length > 0 ? error.trim() : 'движок не ответил';
	return `Модель чтения страниц не ответила: ${reason} — страницы прочитаны как раньше`;
}

/**
 * Выбор чтения страницы и поведения при ошибке.
 *
 * `failureAlreadyNotified` — уведомление об откате уже показано в этом сеансе: второй раз
 * человеку оно не нужно. Для `tesseract` исход модели не смотрится вовсе.
 */
export function choosePageRead(
	engine: PageEngine,
	attempt: ModelPageReadOutcome | undefined,
	failureAlreadyNotified: boolean,
): PageReadChoice {
	if (!isModelPageEngine(engine)) {
		return { source: 'tesseract' };
	}
	if (attempt?.ok) {
		return { source: 'model', markdown: attempt.markdown };
	}
	const error = attempt && !attempt.ok ? attempt.error : 'движок не ответил';
	if (failureAlreadyNotified) {
		return { source: 'tesseract' };
	}
	return { source: 'tesseract', notification: pageReadFailureNotice(error) };
}
