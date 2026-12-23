/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Voice input — `vibeide.voice.*` settings. Registered on module load; the module is
 * imported (side effect) from `browser/vibeide.contribution.ts` so the keys exist in the
 * Settings UI regardless of whether the desktop STT services are running.
 *
 * The dictation LANGUAGE deliberately has no own key: the upstream
 * `accessibility.voice.speechLanguage` (appears once a speech provider is registered,
 * `auto` → display language) drives editor/terminal dictation and our chat facade alike.
 */

import { localize } from '../../../../../nls.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IConfigurationRegistry, Extensions as ConfigurationExtensions } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { VoiceEnglishBatchTier, VOICE_ENGLISH_BATCH_TIERS, VOICE_ENGLISH_BATCH_TIER_DEFAULT } from './vibeVoiceModels.js';

export const VOICE_ENABLED_KEY = 'vibeide.voice.enabled';
export const VOICE_MODELS_PATH_KEY = 'vibeide.voice.modelsPath';
export const VOICE_THREADS_KEY = 'vibeide.voice.threads';
export const VOICE_ENDPOINT_SILENCE_KEY = 'vibeide.voice.endpointSilenceMs';
export const VOICE_KEEP_ALIVE_KEY = 'vibeide.voice.keepAliveSec';
export const VOICE_ENGLISH_BATCH_MODEL_KEY = 'vibeide.voice.englishBatchModel';
export const VOICE_ENGINE_KEY = 'vibeide.voice.engine';
export const VOICE_CLOUD_MODE_KEY = 'vibeide.voice.cloudMode';
export const VOICE_CLOUD_VOCABULARY_KEY = 'vibeide.voice.cloudVocabulary';

/** Who turns dictation into text: the local engine (default, audio stays here) or Gemini Live Transcribe. */
export type VoiceEngine = 'local' | 'gemini';

/**
 * How the cloud engine writes what it heard.
 *
 * `smart` is the vendor's post-processed transcript: punctuation, capitals, no «э-э», numbers and lists
 * formatted. `verbatim` is the vendor's default — every word as said, which is what a transcript for
 * review wants and what dictation into an editor usually does not.
 */
export type VoiceCloudMode = 'smart' | 'verbatim';

/** Unknown value → `smart`: the setting exists to turn the tidying OFF, so its default is «on». */
export function resolveVoiceCloudMode(configured: unknown): VoiceCloudMode {
	return configured === 'verbatim' ? 'verbatim' : 'smart';
}

/** The vendor accepts up to 1000 terms and recommends far fewer; beyond that recognition drifts. */
export const VOICE_VOCABULARY_MAX_TERMS = 1000;

/**
 * Project terms the cloud engine should expect to hear.
 *
 * Trimmed, de-duplicated case-insensitively, empty entries dropped, capped. A non-array (a string in
 * the settings file) yields an empty list rather than one term made of the whole line.
 */
export function resolveVoiceCloudVocabulary(configured: unknown): string[] {
	if (!Array.isArray(configured)) {
		return [];
	}
	const seen = new Set<string>();
	const terms: string[] = [];
	for (const raw of configured) {
		if (typeof raw !== 'string') {
			continue;
		}
		const term = raw.trim();
		const key = term.toLowerCase();
		if (!term || seen.has(key)) {
			continue;
		}
		seen.add(key);
		terms.push(term);
		if (terms.length === VOICE_VOCABULARY_MAX_TERMS) {
			break;
		}
	}
	return terms;
}

/** Anything but the explicit `gemini` is local: sending audio out must be a deliberate choice. */
export function resolveVoiceEngine(configured: unknown): VoiceEngine {
	return configured === 'gemini' ? 'gemini' : 'local';
}

/** Normalize the raw `englishBatchModel` setting to a known tier (default `small`). */
export function resolveVoiceEnglishBatchTier(configured: unknown): VoiceEnglishBatchTier {
	return VOICE_ENGLISH_BATCH_TIERS.includes(configured as VoiceEnglishBatchTier)
		? configured as VoiceEnglishBatchTier
		: VOICE_ENGLISH_BATCH_TIER_DEFAULT;
}

export const VOICE_ENDPOINT_SILENCE_DEFAULT_MS = 800;
export const VOICE_KEEP_ALIVE_DEFAULT_SEC = 300;

const THREADS_MIN = 1;
const THREADS_MAX = 8;
const ENDPOINT_SILENCE_MIN_MS = 300;
const ENDPOINT_SILENCE_MAX_MS = 5000;
const KEEP_ALIVE_MIN_SEC = 0;
const KEEP_ALIVE_MAX_SEC = 3600;

/** Effective inference thread count: `0` (auto) → half the cores, clamped to 1..8. */
export function resolveVoiceThreads(configured: number, cpuCount: number): number {
	const wanted = configured > 0 ? configured : Math.floor(cpuCount / 2);
	return Math.min(THREADS_MAX, Math.max(THREADS_MIN, wanted));
}

export function clampVoiceEndpointSilenceMs(configured: number): number {
	if (!Number.isFinite(configured)) {
		return VOICE_ENDPOINT_SILENCE_DEFAULT_MS;
	}
	return Math.min(ENDPOINT_SILENCE_MAX_MS, Math.max(ENDPOINT_SILENCE_MIN_MS, configured));
}

export function clampVoiceKeepAliveSec(configured: number): number {
	if (!Number.isFinite(configured)) {
		return VOICE_KEEP_ALIVE_DEFAULT_SEC;
	}
	return Math.min(KEEP_ALIVE_MAX_SEC, Math.max(KEEP_ALIVE_MIN_SEC, configured));
}

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'vibeide',
	properties: {
		[VOICE_ENABLED_KEY]: {
			type: 'boolean',
			default: true,
			description: localize('vibeide.voice.enabled', 'Голосовой ввод (диктовка): локальное распознавание речи без сети — модели работают на этом компьютере. Выключение убирает провайдер речи и все точки входа (кнопка в чате, диктовка в редакторе и терминале).'),
		},
		[VOICE_ENGINE_KEY]: {
			type: 'string',
			enum: ['local', 'gemini'],
			enumDescriptions: [
				localize('vibeide.voice.engine.local', 'Локально: модели на этом компьютере, звук никуда не уходит.'),
				localize('vibeide.voice.engine.gemini', 'Облако Gemini (gemini-transcribe-live-1): звук уходит в Google, модели скачивать не нужно. Ключ — тот, что введён у провайдера Gemini, или переменная GEMINI_API_KEY. Около $0.0064 за минуту.'),
			],
			default: 'local',
			description: localize('vibeide.voice.engine', 'Кто распознаёт диктовку. Переключается в любой момент, следующая диктовка идёт уже новым движком; при первом облачном запуске IDE спросит согласие. Разбор аудио командой /watch всегда локальный.'),
		},
		[VOICE_CLOUD_MODE_KEY]: {
			type: 'string',
			enum: ['smart', 'verbatim'],
			enumDescriptions: [
				localize('vibeide.voice.cloudMode.smart', 'Причёсанный текст: пунктуация, заглавные, без «э-э», числа и списки оформлены.'),
				localize('vibeide.voice.cloudMode.verbatim', 'Дословно: каждое слово так, как сказано (умолчание вендора).'),
			],
			default: 'smart',
			description: localize('vibeide.voice.cloudMode', 'Как облачный движок записывает услышанное. На локальное распознавание не влияет: там текст всегда строчными и без пунктуации.'),
		},
		[VOICE_CLOUD_VOCABULARY_KEY]: {
			type: 'array',
			items: { type: 'string' },
			default: [],
			description: localize('vibeide.voice.cloudVocabulary', 'Термины проекта, которые облачный движок должен ожидать услышать: имена библиотек, команды, названия. Смещают распознавание к ним — короткий список работает лучше длинного (вендор принимает до {0}).', VOICE_VOCABULARY_MAX_TERMS),
		},
		[VOICE_MODELS_PATH_KEY]: {
			type: 'string',
			default: '',
			description: localize('vibeide.voice.modelsPath', 'Каталог с моделями распознавания речи. Пустая строка — стандартное расположение в данных пользователя. Для офлайн-переноса: скачайте модели на машине с интернетом и укажите путь к скопированному каталогу здесь.'),
		},
		[VOICE_THREADS_KEY]: {
			type: 'number',
			default: 0,
			minimum: 0,
			maximum: THREADS_MAX,
			description: localize('vibeide.voice.threads', 'Потоки CPU для распознавания речи. 0 — автоматически (половина ядер, не более {0}).', THREADS_MAX),
		},
		[VOICE_ENDPOINT_SILENCE_KEY]: {
			type: 'number',
			default: VOICE_ENDPOINT_SILENCE_DEFAULT_MS,
			minimum: ENDPOINT_SILENCE_MIN_MS,
			maximum: ENDPOINT_SILENCE_MAX_MS,
			description: localize('vibeide.voice.endpointSilenceMs', 'Пауза в речи (мс), после которой фраза считается законченной и фиксируется финальный текст.'),
		},
		[VOICE_KEEP_ALIVE_KEY]: {
			type: 'number',
			default: VOICE_KEEP_ALIVE_DEFAULT_SEC,
			minimum: KEEP_ALIVE_MIN_SEC,
			maximum: KEEP_ALIVE_MAX_SEC,
			description: localize('vibeide.voice.keepAliveSec', 'Сколько секунд держать процесс распознавания с загруженными моделями после окончания диктовки (быстрый повторный старт ценой памяти). 0 — выгружать сразу.'),
		},
		[VOICE_ENGLISH_BATCH_MODEL_KEY]: {
			type: 'string',
			enum: [...VOICE_ENGLISH_BATCH_TIERS],
			enumDescriptions: [
				localize('vibeide.voice.englishBatchModel.small', 'Небольшая модель (~19 МБ загрузки) — быстрее и легче, для английского подкаста обычно достаточно.'),
				localize('vibeide.voice.englishBatchModel.medium', 'Модель побольше (~38 МБ загрузки) — точнее ценой скорости и памяти.'),
				localize('vibeide.voice.englishBatchModel.cohere-nano', 'Cohere Transcribe 2 Nano (~590 МБ загрузки) — английский и ещё 13 языков; русского среди них нет. Тяжелее остальных моделей.'),
			],
			default: VOICE_ENGLISH_BATCH_TIER_DEFAULT,
			description: localize('vibeide.voice.englishBatchModel', 'Какую модель распознавания использовать для разбора АНГЛИЙСКОГО аудио командой /watch без субтитров. На русский не влияет (там используется GigaAM).'),
		},
	},
});
