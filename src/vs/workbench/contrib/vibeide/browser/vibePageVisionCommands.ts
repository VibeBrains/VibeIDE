/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Команды чтения сканов для палитры команд.
 *
 * Экран настроек — основное место, но те же три действия доступны и командой: проверить внешний
 * движок по адресу из настроек, установить свою модель (с ходом установки в уведомлении) и
 * удалить установленную. Ничего не скачивается без явного запуска команды.
 */

import { IDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { VIBE_COMMAND_CATEGORY } from '../common/vibeCommandCategory.js';
import { readBuiltinModel } from '../common/pageVision/engines.js';
import { BUILTIN_MODEL_KEY } from '../common/pageVision/pageVisionSettings.js';
import { PageVisionInstallDone } from '../common/pageVision/pageVisionTransport.js';
import { IVibePageVisionService } from './pageVisionService.js';

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

registerAction2(class VibePageVisionCheckExternalCommand extends Action2 {
	constructor() {
		super({
			id: 'vibeide.pageVision.checkExternal',
			title: localize2('vibeide.pageVision.checkExternal', 'Чтение сканов: проверить внешний движок'),
			category: VIBE_COMMAND_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const pageVision = accessor.get(IVibePageVisionService);
		const notifications = accessor.get(INotificationService);
		try {
			const result = await pageVision.checkExternal();
			if (result.ok) {
				notifications.info(result.detail);
			} else {
				notifications.warn(result.detail);
			}
		} catch (error) {
			notifications.error(localize('vibeide.pageVision.checkFailed', 'Не удалось проверить внешний движок: {0}', messageOf(error)));
		}
	}
});

registerAction2(class VibePageVisionInstallModelCommand extends Action2 {
	constructor() {
		super({
			id: 'vibeide.pageVision.installModel',
			title: localize2('vibeide.pageVision.installModel', 'Чтение сканов: установить модель'),
			category: VIBE_COMMAND_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const pageVision = accessor.get(IVibePageVisionService);
		const configurationService = accessor.get(IConfigurationService);
		const progressService = accessor.get(IProgressService);
		const notifications = accessor.get(INotificationService);
		const model = readBuiltinModel(configurationService.getValue(BUILTIN_MODEL_KEY));
		try {
			await progressService.withProgress({
				location: ProgressLocation.Notification,
				title: localize('vibeide.pageVision.installing', 'Установка модели чтения страниц…'),
			}, async progress => {
				let lastPercent = 0;
				let doneListener: IDisposable | undefined;
				const done = new Promise<PageVisionInstallDone>(resolve => {
					doneListener = pageVision.onInstallDone(result => {
						doneListener?.dispose();
						resolve(result);
					});
				});
				const progressListener = pageVision.onInstallProgress(step => {
					if (typeof step.percent === 'number') {
						const advance = Math.max(0, step.percent - lastPercent);
						lastPercent = Math.max(lastPercent, step.percent);
						progress.report({ increment: advance, message: step.detail });
					} else {
						progress.report({ message: step.detail });
					}
				});
				try {
					const started = await pageVision.install(model);
					if (!started.ok) {
						throw new Error(started.error ?? 'установка не началась');
					}
					const result = await done;
					if (!result.ok) {
						throw new Error(result.error ?? 'неизвестная ошибка');
					}
				} finally {
					progressListener.dispose();
					doneListener?.dispose();
				}
			});
			notifications.info(localize('vibeide.pageVision.installed', 'Модель чтения страниц установлена'));
		} catch (error) {
			notifications.error(localize('vibeide.pageVision.installFailed', 'Не удалось установить модель чтения страниц: {0}', messageOf(error)));
		}
	}
});

registerAction2(class VibePageVisionUninstallModelCommand extends Action2 {
	constructor() {
		super({
			id: 'vibeide.pageVision.uninstallModel',
			title: localize2('vibeide.pageVision.uninstallModel', 'Чтение сканов: удалить установленную модель'),
			category: VIBE_COMMAND_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const pageVision = accessor.get(IVibePageVisionService);
		const notifications = accessor.get(INotificationService);
		try {
			const result = await pageVision.uninstall();
			if (result.ok) {
				notifications.info(localize('vibeide.pageVision.uninstalled', 'Установленная модель чтения страниц удалена'));
			} else {
				notifications.error(localize('vibeide.pageVision.uninstallFailed', 'Не удалось удалить модель чтения страниц: {0}', result.error ?? 'неизвестная ошибка'));
			}
		} catch (error) {
			notifications.error(localize('vibeide.pageVision.uninstallFailed', 'Не удалось удалить модель чтения страниц: {0}', messageOf(error)));
		}
	}
});
