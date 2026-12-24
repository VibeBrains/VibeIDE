/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Подключает чтение страниц моделью к общему распознаванию текста.
 *
 * Одна точка установки, как у `vibeOcrRemote.contribution.ts`: распознавание лежит в `common`
 * и вызывается из React-хуков, у которых нет сервисов воркбенча. Здесь — единственное место, где
 * известно и про службу чтения сканов, и про настройки.
 *
 * Уведомление об откате на Tesseract показывается один раз за сеанс окна; решение «чем читать и
 * что делать при ошибке» принимает чистый `common/pageVision/pageReader.ts`.
 */

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { readPageEngine } from '../../common/pageVision/engines.js';
import { PAGE_ENGINE_KEY } from '../../common/pageVision/pageVisionSettings.js';
import { setPageVisionReader } from '../../common/pageVision/pageVisionReader.js';
import { IVibePageVisionService } from '../../browser/pageVisionService.js';

export class VibePageVisionReaderContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.vibePageVisionReader';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IVibePageVisionService pageVisionService: IVibePageVisionService,
		@INotificationService notificationService: INotificationService,
	) {
		super();

		setPageVisionReader({
			engine: () => readPageEngine(configurationService.getValue(PAGE_ENGINE_KEY)),
			read: async png => {
				const response = await pageVisionService.readPage(png);
				return 'markdown' in response
					? { ok: true, markdown: response.markdown }
					: { ok: false, error: response.error };
			},
			notify: message => notificationService.warn(message),
		});

		this._register({ dispose: () => setPageVisionReader(undefined) });
	}
}

registerWorkbenchContribution2(VibePageVisionReaderContribution.ID, VibePageVisionReaderContribution, WorkbenchPhase.AfterRestored);
