/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Чтение сканов — настройки `vibeide.ocr.*`. Регистрируются при загрузке модуля; модуль
 * импортируется (побочным эффектом) из `browser/vibeide.contribution.ts`, чтобы ключи были
 * видны в настройках и в окне, и в главном процессе.
 *
 * Умолчание — прежний Tesseract: пока человек сам не выбрал модель, распознавание идёт как раньше.
 */

import { localize } from '../../../../../nls.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IConfigurationPropertySchema, IConfigurationRegistry, Extensions as ConfigurationExtensions } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { BUILTIN_MODEL_DEFAULT, EXTERNAL_ENDPOINT_DEFAULT, EXTERNAL_MODEL_DEFAULT, PAGE_ENGINE_DEFAULT } from './engines.js';
import { PAGE_VISION_SETTING_DEFAULTS } from './pageVisionSettings.js';

/**
 * Схема настроек отдельным объектом: тест читает её отсюда, а не из глобального реестра —
 * в общем прогоне реестр к моменту теста уже подменён другими наборами.
 */
export const PAGE_VISION_CONFIGURATION_PROPERTIES: Record<string, IConfigurationPropertySchema> = {
		'vibeide.ocr.pageEngine': {
			type: 'string',
			enum: ['tesseract', 'builtin', 'external'],
			enumDescriptions: [
				localize('vibeide.ocr.pageEngine.tesseract', 'Как раньше: Tesseract на этом компьютере. Быстро, ничего скачивать не нужно, но таблицы в сканах теряют строки.'),
				localize('vibeide.ocr.pageEngine.builtin', 'Установить в VibeIDE: модель Granite Docling ставится и запускается силами VibeIDE (только macOS с Apple Silicon). Таблицы сохраняются, но первая страница ждёт загрузки модели.'),
				localize('vibeide.ocr.pageEngine.external', 'Подключить свой движок: Ollama, llama.cpp или LM Studio по вашему адресу. VibeIDE только подключается к нему и ничего не скачивает.'),
			],
			default: PAGE_ENGINE_DEFAULT,
			description: localize('vibeide.ocr.pageEngine', 'Чем читать страницы сканов и картинок (PDF без текстового слоя, фото документов). «Как раньше» — Tesseract; «Подключить свой движок» — ваш Ollama или OpenAI-совместимый сервер; «Установить в VibeIDE» — своя модель Granite Docling, сохраняющая таблицы.'),
		},
		'vibeide.ocr.builtinModel': {
			type: 'string',
			enum: ['500m', '2b'],
			enumDescriptions: [
				localize('vibeide.ocr.builtinModel.500m', 'Малая модель Granite Docling 500M: около 1,1 ГБ на диске, быстрее. Обычный выбор для чтения сканов.'),
				localize('vibeide.ocr.builtinModel.2b', 'Большая модель Granite Docling 2B: около 2,8 ГБ на диске, точнее, но заметно медленнее — выбирайте осознанно.'),
			],
			default: BUILTIN_MODEL_DEFAULT,
			description: localize('vibeide.ocr.builtinModel', 'Какую модель ставить и запускать в VibeIDE. По умолчанию малая (500M, ~1,1 ГБ); большая (2B, ~2,8 ГБ) — только по явному выбору.'),
		},
		'vibeide.ocr.externalEndpoint': {
			type: 'string',
			default: EXTERNAL_ENDPOINT_DEFAULT,
			description: localize('vibeide.ocr.externalEndpoint', 'Адрес вашего внешнего движка (Ollama, llama.cpp, LM Studio), например http://127.0.0.1:11434. VibeIDE обращается только по этому адресу.'),
		},
		'vibeide.ocr.externalModel': {
			type: 'string',
			default: EXTERNAL_MODEL_DEFAULT,
			description: localize('vibeide.ocr.externalModel', 'Имя модели в вашем внешнем движке, например hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp. В библиотеке Ollama этой модели нет: имя вида hf.co/… берёт сборку с Hugging Face, для Ollama её подтягивают один раз командой ollama pull; LM Studio и llama.cpp загружают GGUF напрямую.'),
		},
		'vibeide.ocr.externalModelKind': {
			type: 'string',
			enum: ['ollama', 'openai'],
			enumDescriptions: [
				localize('vibeide.ocr.externalModelKind.ollama', 'Ollama: свой протокол (`/api/chat`, список моделей — `/api/tags`). Подходит для Ollama на этом или другом компьютере.'),
				localize('vibeide.ocr.externalModelKind.openai', 'OpenAI-совместимый (llama.cpp, LM Studio): запросы как у OpenAI (`/v1/chat/completions`, список моделей — `/v1/models`).'),
			],
			default: PAGE_VISION_SETTING_DEFAULTS.externalModelKind,
			description: localize('vibeide.ocr.externalModelKind', 'Какой протокол у вашего внешнего движка: родной протокол Ollama или OpenAI-совместимый (llama.cpp, LM Studio).'),
		},
	};

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'vibeide',
	properties: PAGE_VISION_CONFIGURATION_PROPERTIES,
});
