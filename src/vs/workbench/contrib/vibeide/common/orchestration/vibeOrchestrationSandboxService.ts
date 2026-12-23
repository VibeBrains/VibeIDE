/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Сервис песочниц шагов оркестрации: по одной песочнице на прогон роли.
 *
 * Оркестратор (субагенты, пайплайны) не держит правил доступа у себя: он просит у сервиса
 * песочницу с корнем в рабочей папке проекта и правами по списку инструментов роли, а затем
 * выпускает вызовы инструментов через неё. Сервис ведёт открытые песочницы и закрывает их вместе
 * с прогоном; чужая песочница прогону не выдаётся.
 */

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh, isWindows } from '../../../../../base/common/platform.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { registerSingleton, InstantiationType } from '../../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import type { WriteScope } from '../pipeline/vibePipelineFile.js';
import { evaluateOrchestrationSandboxCall, IOrchestrationSandboxDecision, IOrchestrationSandboxSpec, IOrchestrationToolCall } from './sandbox.js';

/** Что оркестратор сообщает о прогоне, открывая ему песочницу */
export interface IOrchestrationSandboxOpenRequest {
	readonly runId: string;
	readonly role: string;
	readonly roleTitle?: string;
	/** Права роли: инструменты, которые ей разрешено выпускать */
	readonly allowedTools: readonly string[];
	/** Корень песочницы; не задан — первая рабочая папка проекта */
	readonly root?: string;
	readonly writeScope?: WriteScope;
	/** Прогон в своём дереве: команды не уводят из него */
	readonly isolated?: boolean;
	readonly sharedFolders?: readonly string[];
}

/** Песочница одного прогона: через неё оркестратор выпускает вызовы инструментов */
export interface IVibeOrchestrationSandbox {
	readonly id: string;
	readonly spec: IOrchestrationSandboxSpec;
	/** Проверить вызов инструмента по корню и правам роли */
	authorize(call: IOrchestrationToolCall): IOrchestrationSandboxDecision;
	/** Закрыть песочницу вместе с прогоном; повторный вызов ничего не меняет */
	release(): void;
}

export const IVibeOrchestrationSandboxService = createDecorator<IVibeOrchestrationSandboxService>('vibeOrchestrationSandboxService');

export interface IVibeOrchestrationSandboxService {
	readonly _serviceBrand: undefined;

	/** Открыть песочницу прогону роли */
	open(request: IOrchestrationSandboxOpenRequest): IVibeOrchestrationSandbox;

	/** Открытые сейчас песочницы — по одной на живой прогон */
	list(): readonly IVibeOrchestrationSandbox[];
}

class OrchestrationSandbox implements IVibeOrchestrationSandbox {

	constructor(
		readonly id: string,
		readonly spec: IOrchestrationSandboxSpec,
		private readonly _onRelease: () => void,
	) { }

	authorize(call: IOrchestrationToolCall): IOrchestrationSandboxDecision {
		return evaluateOrchestrationSandboxCall(this.spec, call);
	}

	release(): void {
		this._onRelease();
	}

	get runId(): string { return this.spec.runId; }
	get role(): string { return this.spec.role; }
	get root(): string { return this.spec.root; }
	get allowedTools(): readonly string[] { return this.spec.allowedTools; }
}

export class VibeOrchestrationSandboxService extends Disposable implements IVibeOrchestrationSandboxService {

	declare readonly _serviceBrand: undefined;

	private readonly _sandboxes = new Map<string, IVibeOrchestrationSandbox>();

	constructor(
		@ILogService private readonly _log: ILogService,
		@IWorkspaceContextService private readonly _workspace: IWorkspaceContextService,
	) {
		super();
	}

	open(request: IOrchestrationSandboxOpenRequest): IVibeOrchestrationSandbox {
		const folders = this._workspace.getWorkspace().folders.map(folder => folder.uri.fsPath).filter(Boolean);
		const root = request.root ?? folders[0] ?? '';
		const spec: IOrchestrationSandboxSpec = {
			runId: request.runId,
			role: request.role,
			...(request.roleTitle ? { roleTitle: request.roleTitle } : {}),
			root,
			allowedTools: [...request.allowedTools],
			...(request.writeScope ? { writeScope: request.writeScope } : {}),
			...(request.isolated ? { isolated: true } : {}),
			...(request.sharedFolders && request.sharedFolders.length > 0 ? { sharedFolders: [...request.sharedFolders] } : {}),
			// Команде разрешены те же корни, что и прежде: корень прогона и папки проекта
			commandRoots: [...new Set([...(root ? [root] : []), ...folders])],
			caseInsensitivePaths: isMacintosh || isWindows,
		};
		const id = this._nextId(request.runId);
		const sandbox = new OrchestrationSandbox(id, spec, () => { this._sandboxes.delete(id); });
		this._sandboxes.set(id, sandbox);
		this._log.trace(`[OrchestrationSandbox] открыта ${id}: роль ${request.role}, корень ${root || '(не задан)'}, инструменты ${spec.allowedTools.join(',')}`);
		return sandbox;
	}

	list(): readonly IVibeOrchestrationSandbox[] {
		return [...this._sandboxes.values()];
	}

	private _nextId(runId: string): string {
		const base = `sandbox-${runId}`;
		if (!this._sandboxes.has(base)) {
			return base;
		}
		let suffix = 2;
		while (this._sandboxes.has(`${base}-${suffix}`)) {
			suffix++;
		}
		return `${base}-${suffix}`;
	}

	override dispose(): void {
		this._sandboxes.clear();
		super.dispose();
	}
}

registerSingleton(IVibeOrchestrationSandboxService, VibeOrchestrationSandboxService, InstantiationType.Delayed);
