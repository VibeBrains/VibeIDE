/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Служба окна для чтения сканов моделью (договор — `browser/pageVisionService.ts`).
 *
 * Как и у установщика Ollama, здесь держится сырой канал, а не `ProxyChannel`: канал шлёт
 * события хода установки (`progress`) и её конца (`done`), их надо переложить в местные Emitter.
 * Картинка страницы уходит base64-строкой — так её переживает сериализация IPC.
 *
 * Подключается из `vs/workbench/workbench.desktop.main.ts`: модуль слоя `browser` не имеет
 * права импортировать `electron-browser`.
 */

import { encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { IVibePageVisionService } from '../../browser/pageVisionService.js';
import { BuiltinModel } from '../../common/pageVision/engines.js';
import {
	PageVisionCheckExternalResult, PageVisionInstallDone, PageVisionInstallProgress, PageVisionInstallStartResult,
	PageVisionReadPageResponse, PageVisionStatus, PageVisionUninstallResult,
	VIBE_PAGE_VISION_CHANNEL,
} from '../../common/pageVision/pageVisionTransport.js';

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export class VibePageVisionService implements IVibePageVisionService {
	declare readonly _serviceBrand: undefined;

	private readonly _onInstallProgress = new Emitter<PageVisionInstallProgress>();
	readonly onInstallProgress = this._onInstallProgress.event;

	private readonly _onInstallDone = new Emitter<PageVisionInstallDone>();
	readonly onInstallDone = this._onInstallDone.event;

	private readonly _channel: IChannel;

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
	) {
		this._channel = mainProcessService.getChannel(VIBE_PAGE_VISION_CHANNEL);
		this._channel.listen<PageVisionInstallProgress>('progress')(progress => this._onInstallProgress.fire(progress));
		this._channel.listen<PageVisionInstallDone>('done')(done => this._onInstallDone.fire(done));
	}

	async status(): Promise<PageVisionStatus> {
		return await this._channel.call<PageVisionStatus>('status');
	}

	async readPage(png: Uint8Array): Promise<PageVisionReadPageResponse> {
		const request = { png: encodeBase64(VSBuffer.wrap(png)) };
		try {
			return await this._channel.call<PageVisionReadPageResponse>('readPage', request);
		} catch (error) {
			return { error: `Канал чтения страниц не ответил: ${messageOf(error)}` };
		}
	}

	async install(model: BuiltinModel): Promise<PageVisionInstallStartResult> {
		try {
			return await this._channel.call<PageVisionInstallStartResult>('install', { model });
		} catch (error) {
			return { ok: false, error: `Не удалось запустить установку модели: ${messageOf(error)}` };
		}
	}

	async uninstall(): Promise<PageVisionUninstallResult> {
		try {
			return await this._channel.call<PageVisionUninstallResult>('uninstall');
		} catch (error) {
			return { ok: false, error: `Не удалось удалить модель: ${messageOf(error)}` };
		}
	}

	async checkExternal(): Promise<PageVisionCheckExternalResult> {
		try {
			return await this._channel.call<PageVisionCheckExternalResult>('checkExternal');
		} catch (error) {
			return { ok: false, detail: `Проверка внешнего движка не удалась: ${messageOf(error)}` };
		}
	}
}

registerSingleton(IVibePageVisionService, VibePageVisionService, InstantiationType.Delayed);
