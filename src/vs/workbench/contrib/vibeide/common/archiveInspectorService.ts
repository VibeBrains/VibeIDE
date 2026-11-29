/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Доступ окна к осмотру архива: договор без деталей транспорта.
 *
 * WHY отдельный интерфейс: сам осмотр живёт в главном процессе (`yauzl`/`tar`/системный 7z —
 * это Node и процессы), а окно получает только записи и текст. Служба ставится там, где известен
 * канал (`electron-browser/archiveInspectorService.ts`), а React-чат берёт её через accessor
 * (`util/services.tsx` → `getArchiveInspectorService()`), не зная ни про IPC, ни про байты.
 *
 * `inspectArchive` не бросает на «архив не прочитался»: причина возвращается полем
 * `ArchiveInspection.errors`, поэтому вложение остаётся в чате манифестом, а не исчезает.
 */

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ArchiveInspection } from './archiveInspector.js';

export const IVibeArchiveInspectorService = createDecorator<IVibeArchiveInspectorService>('vibeArchiveInspectorService');

export interface IVibeArchiveInspectorService {
	readonly _serviceBrand: undefined;

	/**
	 * Осмотреть архив: имя файла нужно для формата и манифеста, байты уходят base64 (кап входа
	 * проверяет главный процесс — окно не решает, что считать «слишком большим»).
	 */
	inspectArchive(filename: string, bytes: Uint8Array): Promise<ArchiveInspection>;
}
