/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Договор между окном и главным процессом о чтении страниц моделью.
 *
 * Канал один на приложение: он держит помощника MLX (процесс живёт между страницами), следит
 * за установкой модели и проверяет внешний движок. Сеть — только на адрес, который указал
 * человек, и на huggingface.co при установке; телеметрии здесь нет.
 */

import { BuiltinModel, PageEngine } from './engines.js';

/** Имя канала главного процесса. */
export const VIBE_PAGE_VISION_CHANNEL = 'vibeide-channel-page-vision';

/** Состояние своей модели, которую VibeIDE ставит и запускает сама. */
export type BuiltinModelState = 'not-installed' | 'installed' | 'installing' | 'unsupported' | 'error';

export interface PageVisionBuiltinStatus {
	readonly state: BuiltinModelState;
	readonly model?: BuiltinModel;
	readonly detail?: string;
}

export interface PageVisionExternalStatus {
	readonly endpoint: string;
	readonly model: string;
	readonly checked?: boolean;
	readonly ok?: boolean;
	readonly detail?: string;
}

/** Что сейчас выбрано в настройках и что из этого готово к работе. */
export interface PageVisionStatus {
	readonly engine: PageEngine;
	readonly builtin: PageVisionBuiltinStatus;
	readonly external: PageVisionExternalStatus;
}

/**
 * Картинка страницы.
 *
 * По каналу едет base64-строкой: `Uint8Array` внутри объекта сериализация превращает в
 * объект с числовыми ключами (та же причина, что у `common/imageQA/ocrTransport.ts`).
 * Сам канал принимает и байты — так его зовут тесты и прямой вызов в главном процессе.
 */
export interface PageVisionReadPageRequest {
	readonly png: Uint8Array | string;
}

/** Ответ чтения страницы: готовый Markdown либо русская причина отказа. */
export type PageVisionReadPageResponse =
	| { readonly markdown: string }
	| { readonly error: string };

export interface PageVisionInstallRequest {
	readonly model: BuiltinModel;
}

/** Ответ на запуск установки: `ok: false` — установка не началась, причина названа. */
export interface PageVisionInstallStartResult {
	readonly ok: boolean;
	readonly error?: string;
}

export type PageVisionInstallStage = 'venv' | 'download' | 'verify';

export interface PageVisionInstallProgress {
	readonly stage: PageVisionInstallStage;
	readonly percent?: number;
	readonly detail: string;
}

export interface PageVisionInstallDone {
	readonly ok: boolean;
	readonly error?: string;
}

export interface PageVisionUninstallResult {
	readonly ok: boolean;
	readonly error?: string;
}

export interface PageVisionCheckExternalResult {
	readonly ok: boolean;
	readonly detail: string;
}
