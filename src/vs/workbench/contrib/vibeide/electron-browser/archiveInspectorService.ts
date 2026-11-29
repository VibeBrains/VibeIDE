/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Осмотр архива через главный процесс — единственная точка, где окно знает про канал.
 *
 * WHY здесь: `IMainProcessService` запрещён в `common/**` и `browser/**` правилами слоёв, а
 * React-чат (`common/chatFileAttachments.ts`) должен оставаться чистым и проверяемым без IPC.
 * Поэтому служба живёт в `electron-browser/`, а чат берёт её через accessor.
 *
 * Исход отказа приходит полем `errors`, а не исключением: `call` канала теряет тип ошибки, и
 * разница «архив пустой» / «канал не ответил» важна — в первом случае вложение принято с
 * предупреждением, во втором честно сказано, что содержимое не читалось.
 */

import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ArchiveInspectWireRequest, ArchiveInspection, VIBE_ARCHIVE_INSPECTOR_CHANNEL } from '../common/archiveInspector.js';
import { IVibeArchiveInspectorService } from '../common/archiveInspectorService.js';
import { vibeLog } from '../common/vibeLog.js';

/** Пустой осмотр: используется, когда канал недоступен, чтобы вложение осталось манифестом */
function unavailableInspection(reason: string): ArchiveInspection {
	return { format: 'unknown', entries: [], textBlocks: [], warnings: [], errors: [reason] };
}

export class VibeArchiveInspectorService implements IVibeArchiveInspectorService {

	declare readonly _serviceBrand: undefined;

	private readonly _channel: ReturnType<IMainProcessService['getChannel']>;

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
	) {
		this._channel = mainProcessService.getChannel(VIBE_ARCHIVE_INSPECTOR_CHANNEL);
	}

	async inspectArchive(filename: string, bytes: Uint8Array): Promise<ArchiveInspection> {
		const request: ArchiveInspectWireRequest = { filename, bytesBase64: encodeBase64(VSBuffer.wrap(bytes)) };
		try {
			return await this._channel.call<ArchiveInspection>('inspect', [request]);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			vibeLog.warn('archive', `канал осмотра архива не ответил: ${message}`);
			return unavailableInspection(`осмотр архива не удался: ${message}`);
		}
	}
}

registerSingleton(IVibeArchiveInspectorService, VibeArchiveInspectorService, InstantiationType.Delayed);
