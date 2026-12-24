/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Ключи настроек чтения сканов и разбор тех значений, которых нет в `engines.ts`.
 *
 * Модуль чистый: только строки и константы, без реестра настроек и ввода-вывода — его берут
 * и главный процесс, и окно, и тесты.
 */

import { BUILTIN_MODEL_DEFAULT, EXTERNAL_ENDPOINT_DEFAULT, EXTERNAL_MODEL_DEFAULT, PAGE_ENGINE_DEFAULT } from './engines.js';

export const PAGE_ENGINE_KEY = 'vibeide.ocr.pageEngine';
export const BUILTIN_MODEL_KEY = 'vibeide.ocr.builtinModel';
export const EXTERNAL_ENDPOINT_KEY = 'vibeide.ocr.externalEndpoint';
export const EXTERNAL_MODEL_KEY = 'vibeide.ocr.externalModel';
export const EXTERNAL_MODEL_KIND_KEY = 'vibeide.ocr.externalModelKind';

/** Протокол внешнего движка, который указал человек. */
export type PageVisionExternalModelKind = 'ollama' | 'openai';

/** Незнакомое значение читается как Ollama: этот движок ставят по умолчанию. */
export function readExternalModelKind(value: unknown): PageVisionExternalModelKind {
	return value === 'openai' ? 'openai' : 'ollama';
}

/** Умолчания всех пяти ключей — одни и те же в схеме настроек, в канале и в окне. */
export const PAGE_VISION_SETTING_DEFAULTS = {
	pageEngine: PAGE_ENGINE_DEFAULT,
	builtinModel: BUILTIN_MODEL_DEFAULT,
	externalEndpoint: EXTERNAL_ENDPOINT_DEFAULT,
	externalModel: EXTERNAL_MODEL_DEFAULT,
	externalModelKind: 'ollama',
} as const;
