/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the License.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { deserializeHarnessMetrics, EMPTY_HARNESS_METRICS, HarnessMetrics, noteCappedOutput, noteToolSearchLoad, noteTurn, serializeHarnessMetrics } from '../common/harnessMetrics.js';
import { vibeLog } from '../common/vibeLog.js';

/**
 * Сохраняемые счётчики харнеса — обрезанный вывод, подгрузка отложенных инструментов, промахи кеша после неё
 *
 * Переживают перезапуск: решение об умолчании принимается по неделе работы, а не по одному сеансу
 */

export const IVibeHarnessMetricsService = createDecorator<IVibeHarnessMetricsService>('vibeHarnessMetricsService');

export interface IVibeHarnessMetricsService {
	readonly _serviceBrand: undefined;
	noteCappedOutput(charsBefore: number): void;
	noteToolSearchLoad(): void;
	/** Ответ модели окончен в треде; сам сервис помнит, сколько подгрузок случилось с прошлого ответа в нём */
	noteTurn(threadId: string, cacheMiss: boolean): void;
	totals(): HarnessMetrics;
	/** Forget everything measured so far — for starting a clean comparison. */
	reset(): void;
}

const STORAGE_KEY = 'vibeide.harnessMetrics';

class VibeHarnessMetricsService extends Disposable implements IVibeHarnessMetricsService {

	declare readonly _serviceBrand: undefined;

	private _metrics: HarnessMetrics = EMPTY_HARNESS_METRICS;

	/** Сколько подгрузок видел каждый тред к своему прошлому ответу */
	private readonly _loadsSeen = new Map<string, number>();

	constructor(
		@IStorageService private readonly _storage: IStorageService,
	) {
		super();
		try {
			this._metrics = deserializeHarnessMetrics(JSON.parse(this._storage.get(STORAGE_KEY, StorageScope.PROFILE, '{}')));
		} catch {
			vibeLog.warn('harnessMetrics', 'сохранённые счётчики нечитаемы — начинаю заново');
		}
	}

	noteCappedOutput(charsBefore: number): void {
		this._metrics = noteCappedOutput(this._metrics, charsBefore);
		this._persist();
	}

	noteToolSearchLoad(): void {
		this._metrics = noteToolSearchLoad(this._metrics);
		this._persist();
	}

	noteTurn(threadId: string, cacheMiss: boolean): void {
		const since = this._metrics.toolSearchLoads - (this._loadsSeen.get(threadId) ?? 0);
		this._loadsSeen.set(threadId, this._metrics.toolSearchLoads);
		this._metrics = noteTurn(this._metrics, cacheMiss, since);
		this._persist();
	}

	totals(): HarnessMetrics {
		return this._metrics;
	}

	reset(): void {
		this._metrics = EMPTY_HARNESS_METRICS;
		this._loadsSeen.clear();
		this._storage.remove(STORAGE_KEY, StorageScope.PROFILE);
	}

	private _persist(): void {
		this._storage.store(STORAGE_KEY, serializeHarnessMetrics(this._metrics), StorageScope.PROFILE, StorageTarget.USER);
	}
}

registerSingleton(IVibeHarnessMetricsService, VibeHarnessMetricsService, InstantiationType.Delayed);
