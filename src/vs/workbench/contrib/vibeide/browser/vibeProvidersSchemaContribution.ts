/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


/**
 * Editing experience for `.vibe/providers/*.jsonc` and `.vibe/providers.json` (user-defined LLM providers):
 *   1) JSON Schema → IntelliSense (field autocomplete, value enums, hovers, validation).
 *   2) `files.associations` → the file opens as `jsonc`, so `//` comments are valid + highlighted.
 *
 * Schema content is registered with the JSON contribution registry; the file→schema and
 * file→language associations are shipped as configuration DEFAULTS (an explicit user setting still
 * wins). The schema mirrors `common/vibeProvidersFile.ts` — keep them in sync.
 */

import { Registry } from '../../../../platform/registry/common/platform.js';
import { IJSONSchema } from '../../../../base/common/jsonSchema.js';
import * as jsonContributionRegistry from '../../../../platform/jsonschemas/common/jsonContributionRegistry.js';
import { IConfigurationRegistry, Extensions as ConfigurationExtensions } from '../../../../platform/configuration/common/configurationRegistry.js';
import { providerNames } from '../common/vibeideSettingsTypes.js';
import { BUNDLED_PROVIDER_IDS } from '../common/bundledProviders.js';

const SCHEMA_ID = 'vscode://schemas/vibeide-providers';
/** Схема действует на оба вида файлов: каталог `providers/*.jsonc` (основной) и прежний одиночный `providers.json`. */
const FILE_GLOBS = ['**/.vibe/providers.json', '**/.vibe/providers/*.json', '**/.vibe/providers/*.jsonc'];

/** Provider ids surfaced as autocomplete proposals for `id` / `extends` / `apiKeyRef`: built-ins and the set's bundled files.
 *  `examples` (not `enum`) so suggestions appear WITHOUT forbidding brand-new/custom ids. */
const BUILTIN_PROVIDER_IDS: string[] = [...providerNames, ...BUNDLED_PROVIDER_IDS];

/** `cost` and `costAfter` share one shape, the long-prompt surcharge included. */
const costSchema = (description: string): IJSONSchema => ({
	type: 'object', additionalProperties: false, description,
	properties: {
		input: { type: 'number' }, output: { type: 'number' }, cacheRead: { type: 'number' }, cacheWrite: { type: 'number' },
		longContext: {
			type: 'object', additionalProperties: false,
			description: 'Надбавка за длинный промпт: когда промпт длиннее overInputTokens, весь запрос считается по ставкам, умноженным на input / cache / output.',
			properties: {
				overInputTokens: { type: 'number', description: 'Порог по длине промпта (свежий вход, чтение и запись кэша), срабатывает строго выше.' },
				input: { type: 'number', description: 'Множитель ставки свежего входа. Не указан — 1.' },
				cache: { type: 'number', description: 'Множитель ставок кэша — и чтения, и записи. Не указан — 1.' },
				output: { type: 'number', description: 'Множитель ставки выхода. Не указан — 1.' },
			},
		},
		timeOfDay: {
			type: 'object', additionalProperties: false, required: ['peakUtc', 'offPeakFactor'],
			description: 'Цена по часу: ставки в cost — пиковые, вне пика все они умножаются на offPeakFactor.',
			properties: {
				peakUtc: { type: 'array', items: { type: 'string', pattern: '^\\d{2}:\\d{2}-\\d{2}:\\d{2}$' }, description: 'Окна пика «ЧЧ:ММ-ЧЧ:ММ» по UTC, конец не входит; окно через полночь пишется как есть, конец суток — 24:00.' },
				peakDays: { type: 'array', items: { enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }, description: 'Дни, в которые действуют окна. Не указано — каждый день.' },
				offPeakDates: { type: 'array', items: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, description: 'Даты «ГГГГ-ММ-ДД» по UTC, которые целиком вне пика, — например, праздники, которые вендор исключает из пика.' },
				offPeakFactor: { type: 'number', exclusiveMinimum: 0, description: 'Множитель всех ставок вне пика, например 0.5.' },
			},
		},
	},
});

const modelSchema: IJSONSchema = {
	type: 'object',
	required: ['id'],
	additionalProperties: false,
	properties: {
		id: { type: 'string', description: 'Идентификатор модели, отправляемый в API.' },
		name: { type: 'string', description: 'Отображаемое имя.' },
		active: { type: 'boolean', default: true, description: 'false — скрыть модель из выбора.' },
		default: { type: 'boolean', description: 'Пометить как модель по умолчанию (авто-выбор).' },
		pinned: { type: 'boolean', description: 'Показывать вверху списка.' },
		protocol: { enum: ['openai', 'openai-responses', 'anthropic', 'gemini'], description: 'Формат API для ЭТОЙ модели — сильнее protocol провайдера. Нужен агрегаторам, которые на одном ключе отдают разные модели разными форматами.' },
		floating: { type: 'boolean', description: 'id — плавающий алиас: вендор без предупреждения переводит его на новые снапшоты. «Автовыбор» предпочитает ему закреплённую модель, совет моделей и план это отмечают.' },
		deprecation: {
			type: 'object',
			description: 'Вендор объявил отключение модели. Показывается при выборе модели; отключённая не участвует в авто-выборе.',
			properties: {
				date: { type: 'string', description: 'День отключения, ISO YYYY-MM-DD.' },
				replacedBy: { type: 'string', description: 'Id модели, на которую переходить.' },
				note: { type: 'string', description: 'Где объявлено — ссылка или фраза.' },
			},
		},
		contextWindow: { type: 'number', description: 'Размер контекстного окна (входные токены).' },
		maxOutputTokens: { type: 'number', description: 'Резерв на вывод (токены).' },
		toolFormat: { enum: ['openai', 'anthropic', 'gemini', 'none'], description: 'Формат tool-calling.' },
		vision: { type: 'boolean', description: 'Поддержка изображений.' },
		systemMessage: { enum: ['system', 'developer', 'separated', false], description: 'Как доставляется system-сообщение.' },
		fim: { type: 'boolean', description: 'Поддержка fill-in-the-middle (автодополнение).' },
		cacheTtl: { type: 'string', enum: ['5m', '1h'], description: 'Срок жизни кэша промпта Anthropic: `5m` (по умолчанию у вендора) или `1h`. Час дороже при записи и избавляет от полного перечитывания после паузы длиннее пяти минут. Только протокол anthropic; `cost.cacheWrite` объявляйте по ставке выбранного срока, иначе отчёт о расходе занизит счёт.' },
		maxTools: { type: 'number', minimum: 1, description: 'Сколько инструментов давать модели за раз. Не указано — без ограничения. Для слабых и локальных моделей: они мажут по вызовам не потому, что не знают протокол, а потому что тонут в четырёх десятках инструментов. Базовые инструменты (чтение, правка, поиск, запуск команды, завершение) не урезаются никогда.' },
		maxPromptDirectoryChars: { type: 'number', minimum: 1, description: 'Сколько символов обзора файлов проекта вставлять в системный промпт. Не указано — глобальная настройка `vibeide.prompt.directoryOverviewChars`. Обзор — единственная часть промпта, растущая с размером репозитория, а не с задачей.' },
		reasoning: {
			description: 'false — без reasoning; объект — параметры размышления.',
			oneOf: [
				{ type: 'boolean', enum: [false] },
				{
					type: 'object', additionalProperties: false, properties: {
						canTurnOff: { type: 'boolean' },
						field: { type: 'string', description: 'Поле payload с тумблером/усилием (thinking, reasoning_effort).' },
						effort: { type: 'array', items: { type: 'string' }, description: 'Допустимые значения усилия, напр. ["low","high"].' },
						thinkTags: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2, description: 'Пара think-тегов, напр. ["<think>","</think>"].' },
					},
				},
			],
		},
		cost: costSchema('$/1M токенов — для индикатора бюджета.'),
		costValidUntil: { type: 'string', description: 'До какого момента действует cost. ISO-дата (2026-09-25) или момент с зоной (2026-09-09T16:00:00Z) — дедлайны вендоров объявляются в местном времени.' },
		costAfter: costSchema('Цена после costValidUntil. Без неё дата ничего не меняет: срок без новой ставки нечего применять.'),
		costNote: { type: 'string', description: 'Где объявлено изменение цены — ссылка или фраза.' },
		temperature: { type: 'number' },
		topP: { type: 'number' },
		topK: { type: 'number' },
		extraBody: { type: 'object', description: 'Доп. поля в тело запроса (квирки провайдера/модели).' },
		note: { type: 'string' },
	},
};

const providerSchema: IJSONSchema = {
	type: 'object',
	required: ['id'],
	additionalProperties: false,
	properties: {
		id: { type: 'string', examples: BUILTIN_PROVIDER_IDS, description: 'Уникальный ключ. Совпадение с id встроенного провайдера или провайдера набора — патч его; новый id — новый провайдер. Подсказки в списке — id встроенных и комплектных.' },
		extends: { type: 'string', examples: BUILTIN_PROVIDER_IDS, description: 'Унаследовать все поля от другого провайдера (built-in или из файла), затем переопределить ниже.' },
		name: { type: 'string', description: 'Отображаемое имя.' },
		active: { type: 'boolean', default: true, description: 'false — выключить провайдера и все его модели.' },
		order: { type: 'number', description: 'Порядок среди ВАШИХ провайдеров (меньше = выше); они показываются НАД встроенными в выборе модели. Без значения — в конец вашего блока, по имени. Встроенные между собой не двигаются.' },
		tags: { type: 'array', items: { type: 'string' } },
		note: { type: 'string' },
		protocol: { enum: ['openai', 'openai-responses', 'anthropic', 'gemini'], default: 'openai', description: 'Формат API провайдера по умолчанию. `openai-responses` — эндпоинт /v1/responses, это другой эндпоинт, а не диалект chat-completions.' },
		baseURL: { type: 'string', description: 'Базовый URL API.' },
		auth: {
			description: 'Куда уходит ключ. Не указан — родной заголовок протокола запроса: Bearer у openai, x-api-key у anthropic, x-goog-api-key у gemini. "bearer" — Authorization: Bearer на любом протоколе; "none" — сервер без ключа (ключ не отправляется ни в каком виде, каталог запрашивается без него); объект header/query — заголовок или параметр с именем name; "google-adc" — токен Google OAuth из Application Default Credentials вместо ключа (Vertex AI).',
			oneOf: [
				{ type: 'string', enum: ['bearer', 'none', 'google-adc'] },
				{ type: 'object', required: ['type'], additionalProperties: false, properties: { type: { enum: ['bearer', 'none', 'google-adc', 'header', 'query'] }, name: { type: 'string', description: 'Имя заголовка/параметра для header/query. Без него: header — родной заголовок протокола (у openai — x-api-key), query — key.' } } },
			],
		},
		apiKeyEnv: { type: 'string', description: 'Ключ из переменной окружения (в файле НЕ хранится).' },
		apiKeyRef: { type: 'string', examples: BUILTIN_PROVIDER_IDS, description: 'Ключ из защищённых настроек VibeIDE (по id провайдера).' },
		headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'Статические HTTP-заголовки: с каждым запросом и с запросом каталога. Слои сливаются по именам.' },
		query: { type: 'object', additionalProperties: { type: 'string' }, description: 'Статические query-параметры: с каждым запросом и с запросом каталога. Слои сливаются по именам.' },
		runsLocally: { type: 'boolean', description: 'Модели провайдера работают на этой машине: локальные таймауты, урезанный промпт, индикатор приватности. Без поля — по адресу (localhost, 127.0.0.1, [::1], 0.0.0.0). Локальный прокси к облачной модели объявляет false.' },
		interactiveOnly: { type: 'boolean', default: false, description: 'Тариф разрешает только ручную работу человека в IDE: true — «Автовыбор» не выбирает модели провайдера, роли оркестрации и шаги пайплайна их не получают автоматически, HTTP API и Telegram отвечают отказом; ручной выбор модели в чате работает как обычно.' },
		timeoutMs: { type: 'number', description: 'Сколько ждать, пока сервер начнёт отвечать (мс). Сильнее vibeide.llm.timeoutMs.*; идущий ответ рвёт только тишина потока.' },
		promptCacheKey: { type: 'boolean', description: 'Endpoint принимает `prompt_cache_key` (OpenAI, xAI): IDE шлёт ключ, постоянный в пределах разговора, и запросы попадают на сервер с их кэшем — иначе вход может быть оплачен по полной цене. Без объявления поле не отправляется: строгие OpenAI-совместимые вендоры отвечают 400 на незнакомое.' },
		reasoningDialect: { enum: ['openrouter'], description: 'Как endpoint пишет рассуждение на проводе OpenAI. `openrouter` — объект `reasoning` (`effort`, `max_tokens`, «выключено» — `effort: "none"`) вместо `reasoning_effort`, как у OpenRouter.' },
		params: {
			type: 'object',
			description: 'Значения, которые человек вводит в карточке провайдера (регион, проект, ресурс, адрес шлюза). `{имя}` в baseURL, строке models.fetch, значениях headers и query заменяется введённым значением. Без значения и без default обязательный параметр оставляет провайдера ненастроенным: моделей в списках нет.',
			additionalProperties: {
				type: 'object', additionalProperties: false,
				properties: {
					title: { type: 'string', description: 'Подпись поля в карточке. Без неё — имя параметра.' },
					placeholder: { type: 'string', description: 'Подсказка в пустом поле.' },
					default: { type: 'string', description: 'Значение, когда человек ничего не ввёл.' },
					optional: { type: 'boolean', default: false, description: 'true — без значения провайдер работает: подстановка пустая, заголовок или параметр запроса с пустым значением не уходит.' },
					as: { enum: ['headers'], description: '"headers" — значение есть JSON-объект заголовков ({"X-Team": "a"}), он вливается в headers провайдера.' },
				},
			},
		},
		docsUrl: { type: 'string' },
		apiKeyUrl: { type: 'string' },
		quota: {
			type: 'object', additionalProperties: false, required: ['url', 'format'],
			description: 'Где спросить у вендора остаток подписки. Спрашивается только при открытии отчёта «Ключи и расход», показывается ответ вендора.',
			properties: {
				url: { type: 'string', pattern: '^https://', description: 'Адрес запроса остатка, только https. Запрос уходит с ключом провайдера.' },
				format: { enum: ['minimax-token-plan', 'zai-monitor'], description: 'Как читать ответ: MiniMax Token Plan или Z.ai GLM Coding Plan.' },
			},
		},
		decisions: {
			type: 'object', additionalProperties: false,
			description: 'Бинарный классификатор «да/нет» (Gemini Decisions API) для хуков вида `gemini-decision`. Без `url` хук считается недоступным и не блокирует.',
			properties: {
				url: { type: 'string', pattern: '^https://', description: 'Адрес запроса Decisions API, только https. Если в адресе есть `{model}`, он заменяется на модель.' },
				model: { type: 'string', description: 'Модель-классификатор, например `gemini-decision-2`.' },
			},
		},
		models: {
			type: 'object', additionalProperties: false,
			properties: {
				fetch: { description: 'true — авто-список из <baseURL>/models; строка — URL; false — только static.', oneOf: [{ type: 'boolean' }, { type: 'string' }] },
				static: { type: 'array', items: modelSchema },
			},
		},
	},
};

const providersFileSchema: IJSONSchema = {
	$id: SCHEMA_ID,
	type: 'object',
	additionalProperties: false,
	description: 'VibeIDE — определения LLM-провайдеров и моделей (.vibe/providers/*.jsonc и .vibe/providers.json).',
	properties: {
		version: { type: 'number', default: 1, description: 'Версия схемы.' },
		providers: { type: 'array', description: 'Список провайдеров.', items: providerSchema },
		routes: {
			type: 'object',
			additionalProperties: { type: ['string', 'null'] },
			description: 'Логические имена моделей: { "fast": "minimax/MiniMax-M3" } — в шагах пайплайна и правилах «путь → модель» пишется «@fast». Блоки всех файлов складываются слоями: глобальные providers/*, глобальный providers.json, проектные providers/*, проектный providers.json, сверху настройка vibeide.model.routes. null — имя запрещено, слой ниже его не вернёт.',
		},
	},
	required: ['providers'],
};

Registry.as<jsonContributionRegistry.IJSONContributionRegistry>(jsonContributionRegistry.Extensions.JSONContribution)
	.registerSchema(SCHEMA_ID, providersFileSchema);

// Ship the file→schema (IntelliSense) and file→jsonc (comments + highlighting) associations as
// defaults — an explicit user setting still wins.
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerDefaultConfigurations([
	{
		overrides: {
			'files.associations': Object.fromEntries(FILE_GLOBS.map(glob => [glob, 'jsonc'])),
			'json.schemas': [{ fileMatch: FILE_GLOBS, url: SCHEMA_ID }],
		},
	},
]);
