/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the License.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { deserializeImplicitFeedback, EMPTY_IMPLICIT_FEEDBACK, ImplicitFeedbackKind, ImplicitFeedbackTotals, noteImplicitFeedback, serializeImplicitFeedback } from '../common/implicitFeedback.js';
import { vibeLog } from '../common/vibeLog.js';

/**
 * Счётчики неявной обратной связи — перезапусков, смен модели на зависшем ходе, остановок
 *
 * Пишется там же, где строка журнала, но переживает перезапуск: сбой, случающийся раз в неделю, в одном сеансе не виден
 */

export const IVibeImplicitFeedbackService = createDecorator<IVibeImplicitFeedbackService>('vibeImplicitFeedbackService');

export interface IVibeImplicitFeedbackService {
	readonly _serviceBrand: undefined;
	note(kind: ImplicitFeedbackKind, toolSteps: number): void;
	totals(): ImplicitFeedbackTotals;
	/** Forget everything counted so far — for starting a clean comparison. */
	reset(): void;
}

const STORAGE_KEY = 'vibeide.implicitFeedback';

class VibeImplicitFeedbackService extends Disposable implements IVibeImplicitFeedbackService {

	declare readonly _serviceBrand: undefined;

	private _totals: ImplicitFeedbackTotals = EMPTY_IMPLICIT_FEEDBACK;

	constructor(
		@IStorageService private readonly _storage: IStorageService,
	) {
		super();
		try {
			this._totals = deserializeImplicitFeedback(JSON.parse(this._storage.get(STORAGE_KEY, StorageScope.PROFILE, '{}')));
		} catch {
			vibeLog.warn('implicitFeedback', 'сохранённые счётчики нечитаемы — начинаю заново');
		}
	}

	note(kind: ImplicitFeedbackKind, toolSteps: number): void {
		this._totals = noteImplicitFeedback(this._totals, kind, toolSteps);
		this._storage.store(STORAGE_KEY, serializeImplicitFeedback(this._totals), StorageScope.PROFILE, StorageTarget.USER);
	}

	totals(): ImplicitFeedbackTotals {
		return this._totals;
	}

	reset(): void {
		this._totals = EMPTY_IMPLICIT_FEEDBACK;
		this._storage.remove(STORAGE_KEY, StorageScope.PROFILE);
	}
}

registerSingleton(IVibeImplicitFeedbackService, VibeImplicitFeedbackService, InstantiationType.Delayed);
