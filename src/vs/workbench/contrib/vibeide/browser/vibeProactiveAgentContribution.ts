/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Будит проактивного агента после восстановления окна.
 *
 * Сам сервис ленивый (как фоновые), а таймер наблюдения должен пойти без действий человека —
 * поэтому его создаёт вклад вклада, а не первый обратившийся.
 */

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IVibeProactiveAgentService } from './vibeProactiveAgentService.js';

export class VibeProactiveAgentContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.vibeProactiveAgent';

	constructor(
		@IVibeProactiveAgentService private readonly _service: IVibeProactiveAgentService,
	) {
		super();
		// Сервис поднимает таймер в конструкторе; здесь он только нужен как повод его создать.
		void this._service;
	}
}

registerWorkbenchContribution2(VibeProactiveAgentContribution.ID, VibeProactiveAgentContribution, WorkbenchPhase.AfterRestored);
