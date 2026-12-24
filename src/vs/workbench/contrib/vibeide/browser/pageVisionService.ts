/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Договор службы чтения сканов для окна: обёртка над каналом главного процесса
 * `vibeide-channel-page-vision` (см. `common/pageVision/pageVisionTransport.ts`).
 *
 * Сам класс живёт в `electron-browser/pageVision/pageVisionService.ts`: он ходит через
 * `IMainProcessService`, которому не место в `browser`. Сюда его импортируют команды и экран
 * настроек.
 */

import { Event } from '../../../../base/common/event.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { BuiltinModel } from '../common/pageVision/engines.js';
import {
	PageVisionCheckExternalResult, PageVisionInstallDone, PageVisionInstallProgress, PageVisionInstallStartResult,
	PageVisionReadPageResponse, PageVisionStatus, PageVisionUninstallResult,
} from '../common/pageVision/pageVisionTransport.js';

export const IVibePageVisionService = createDecorator<IVibePageVisionService>('vibePageVisionService');

export interface IVibePageVisionService {
	readonly _serviceBrand: undefined;

	/** Ход установки своей модели: стадия, процент (если известен) и русская фраза. */
	readonly onInstallProgress: Event<PageVisionInstallProgress>;
	/** Конец установки: успех или причина отказа. */
	readonly onInstallDone: Event<PageVisionInstallDone>;

	/** Что выбрано в настройках и что из этого готово. */
	status(): Promise<PageVisionStatus>;
	/** Прочитать страницу моделью: готовый Markdown либо русская причина отказа. */
	readPage(png: Uint8Array): Promise<PageVisionReadPageResponse>;
	/** Запустить установку своей модели; `ok: false` — не началась, причина названа. */
	install(model: BuiltinModel): Promise<PageVisionInstallStartResult>;
	uninstall(): Promise<PageVisionUninstallResult>;
	/** Проверить внешний движок по адресу из настроек (модель не запускается). */
	checkExternal(): Promise<PageVisionCheckExternalResult>;
}
