/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Договор о том, кто читает страницы: прежний Tesseract, своя модель Granite Docling или
 * внешний движок, который уже работает на машине пользователя.
 *
 * Модуль чистый: разбор значений настроек и таблицы констант, без сети и ввода-вывода.
 * Значения по умолчанию выбраны в пользу прежнего поведения: пока человек не выбрал другое,
 * всё работает как раньше.
 */

/** Кто читает страницу. */
export type PageEngine = 'tesseract' | 'builtin' | 'external';

/** Модель, которую VibeIDE ставит и запускает сама. */
export type BuiltinModel = '500m' | '2b';

/** Движок по умолчанию — как раньше. */
export const PAGE_ENGINE_DEFAULT: PageEngine = 'tesseract';

/**
 * Модель по умолчанию — маленькая.
 *
 * Большая (2b) только явным выбором: иначе человек, не вдумываясь, скачает максимум —
 * и по объёму, и по времени на страницу.
 */
export const BUILTIN_MODEL_DEFAULT: BuiltinModel = '500m';

/** Адрес внешнего движка по умолчанию — Ollama на этой машине. */
export const EXTERNAL_ENDPOINT_DEFAULT = 'http://127.0.0.1:11434';

/** Модель внешнего движка по умолчанию. */
export const EXTERNAL_MODEL_DEFAULT = 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp';

/** Промпт чтения страницы: ровно тег DocLang. */
export const PAGE_VISION_PROMPT = '<doclang>';

/** Предел новых токенов на страницу. */
export const PAGE_VISION_MAX_TOKENS = 16384;

/** Репозитории весов на Hugging Face. */
export const BUILTIN_MODEL_REPOS: Readonly<Record<BuiltinModel, string>> = {
	'500m': 'ibm-granite/granite-docling-v2-500m-mlx',
	'2b': 'ibm-granite/granite-docling-v2-2b-mlx',
};

/** Файлы весов, общие для обеих моделей. */
const COMMON_MODEL_FILES: readonly string[] = [
	'config.json',
	'model.safetensors',
	'tokenizer.json',
	'tokenizer_config.json',
	'processor_config.json',
	'chat_template.jinja',
	'generation_config.json',
	'model.sig',
];

/** Файлы каждой модели: у 500m есть ещё каталог `mtp/`. */
export const BUILTIN_MODEL_FILES: Readonly<Record<BuiltinModel, readonly string[]>> = {
	'500m': [...COMMON_MODEL_FILES, 'mtp/config.json', 'mtp/model.safetensors'],
	'2b': [...COMMON_MODEL_FILES],
};

/** Объём весов на диске, мегабайты. */
export const BUILTIN_MODEL_SIZE_MB: Readonly<Record<BuiltinModel, number>> = {
	'500m': 1100,
	'2b': 2800,
};

/** Незнакомое значение читается как «как раньше». */
export function readPageEngine(value: unknown): PageEngine {
	return value === 'builtin' || value === 'external' || value === 'tesseract'
		? value
		: PAGE_ENGINE_DEFAULT;
}

/** Незнакомое значение читается как маленькая модель. */
export function readBuiltinModel(value: unknown): BuiltinModel {
	return value === '2b' ? '2b' : BUILTIN_MODEL_DEFAULT;
}

/** Адрес внешнего движка без хвостового слэша; пустое и незнакомое — умолчание. */
export function readExternalEndpoint(value: unknown): string {
	if (typeof value !== 'string') {
		return EXTERNAL_ENDPOINT_DEFAULT;
	}
	const trimmed = value.trim().replace(/\/+$/, '');
	return trimmed.length > 0 ? trimmed : EXTERNAL_ENDPOINT_DEFAULT;
}

/** Имя модели внешнего движка; пустое и незнакомое — умолчание. */
export function readExternalModel(value: unknown): string {
	if (typeof value !== 'string') {
		return EXTERNAL_MODEL_DEFAULT;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : EXTERNAL_MODEL_DEFAULT;
}
