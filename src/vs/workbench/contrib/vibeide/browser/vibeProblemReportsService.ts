/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the LICENSE.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { addProblemReport, deserializeProblemReports, EMPTY_PROBLEM_REPORTS, ProblemReport, serializeProblemReports } from '../common/problemReports.js';
import { vibeLog } from '../common/vibeLog.js';

/**
 * Отчёты ролей о проблемах с задачей или окружением, переживают перезапуск
 *
 * Дефект харнеса, о котором роль сообщила раз в неделю, в журнале одного окна не найти
 */

export const IVibeProblemReportsService = createDecorator<IVibeProblemReportsService>('vibeProblemReportsService');

export interface IVibeProblemReportsService {
	readonly _serviceBrand: undefined;
	note(role: string, problem: string, stepsDone: number): void;
	all(): readonly ProblemReport[];
	/** Forget everything recorded so far — for starting a clean comparison. */
	reset(): void;
}

const STORAGE_KEY = 'vibeide.problemReports';

class VibeProblemReportsService extends Disposable implements IVibeProblemReportsService {

	declare readonly _serviceBrand: undefined;

	private _reports: readonly ProblemReport[] = EMPTY_PROBLEM_REPORTS;

	constructor(
		@IStorageService private readonly _storage: IStorageService,
	) {
		super();
		try {
			this._reports = deserializeProblemReports(JSON.parse(this._storage.get(STORAGE_KEY, StorageScope.PROFILE, '{}')));
		} catch {
			vibeLog.warn('problemReports', 'сохранённые отчёты нечитаемы — начинаю заново');
		}
	}

	note(role: string, problem: string, stepsDone: number): void {
		this._reports = addProblemReport(this._reports, { atMs: Date.now(), role, problem, stepsDone });
		this._persist();
	}

	all(): readonly ProblemReport[] {
		return this._reports;
	}

	reset(): void {
		this._reports = EMPTY_PROBLEM_REPORTS;
		this._storage.remove(STORAGE_KEY, StorageScope.PROFILE);
	}

	private _persist(): void {
		this._storage.store(STORAGE_KEY, serializeProblemReports(this._reports), StorageScope.PROFILE, StorageTarget.USER);
	}
}

registerSingleton(IVibeProblemReportsService, VibeProblemReportsService, InstantiationType.Delayed);
