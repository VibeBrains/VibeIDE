/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IAuxiliaryWindow, IAuxiliaryWindowService, AuxiliaryWindowMode } from '../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { editorBackground, descriptionForeground, errorForeground, foreground } from '../../../../platform/theme/common/colorRegistry.js';
import { IVibeSubagentRegistryService } from '../common/vibeSubagentRegistryService.js';
import { IVibeSubagentService, SubagentEntry } from '../common/vibeSubagentService.js';
import {
	AgentObservationGuestInput, AgentObservationRoleInput, AgentObservationRow, buildAgentObservationRows,
	countActiveAgentObservationRows,
} from '../common/agentObservation.js';
import { VIBE_COMMAND_CATEGORY } from '../common/vibeCommandCategory.js';
import { IVibeAcpSessionsService } from './acp/vibeAcpSessionsService.js';

/** Команда палитры: открыть отдельное окно наблюдения за агентами */
export const VIBE_AGENTS_WINDOW_COMMAND_ID = 'vibeide.agentWindow.open';

export const IVibeAgentsWindowService = createDecorator<IVibeAgentsWindowService>('vibeAgentsWindowService');

export interface IVibeAgentsWindowService {
	readonly _serviceBrand: undefined;
	readonly isOpen: boolean;
	openWindow(): Promise<void>;
	closeWindow(): void;
	toggleWindow(): Promise<void>;
}

/**
 * Отдельное окно наблюдения за агентами.
 *
 * Окно ничего не запускает и не меняет: оно читает уже существующие сервисы — роли из `IVibeSubagentService`
 * (их запускает `vibeSubagentRunnerService.ts`) и живые сессии гостей ACP из `IVibeAcpSessionsService`
 * (`acp/vibeAcpSessionsService.ts`) — и перерисовывает список по их событиям. Перевод состояния в подпись
 * и сборка строк живут в `common/agentObservation.ts`; здесь только окно и DOM.
 */
export class VibeAgentsWindowService extends Disposable implements IVibeAgentsWindowService {
	declare readonly _serviceBrand: undefined;

	private _window: IAuxiliaryWindow | undefined;
	private _content: HTMLElement | undefined;
	private readonly _windowDisposables = this._register(new DisposableStore());

	get isOpen(): boolean {
		return !!this._window;
	}

	constructor(
		@IAuxiliaryWindowService private readonly _auxiliaryWindowService: IAuxiliaryWindowService,
		@IThemeService private readonly _themeService: IThemeService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IVibeSubagentService private readonly _subagents: IVibeSubagentService,
		@IVibeSubagentRegistryService private readonly _roleRegistry: IVibeSubagentRegistryService,
		@IVibeAcpSessionsService private readonly _acpSessions: IVibeAcpSessionsService,
	) {
		super();
	}

	async openWindow(): Promise<void> {
		if (this._window) {
			return;
		}

		const theme = this._themeService.getColorTheme();
		const background = theme.getColor(editorBackground)?.toString() ?? '#1e1e1e';
		const auxiliaryWindow = await this._auxiliaryWindowService.open({
			mode: AuxiliaryWindowMode.Normal,
			bounds: { width: 560, height: 640 },
			nativeTitlebar: true,
			disableFullscreen: true,
			backgroundColor: background,
		});
		this._window = auxiliaryWindow;
		this._windowDisposables.clear();

		const document = auxiliaryWindow.window.document;
		const projectName = this._workspaceContextService.getWorkspace().folders[0]?.name;
		document.title = projectName
			? localize('vibeide.agentWindow.titleWithProject', "Агенты — {0}", projectName)
			: localize('vibeide.agentWindow.title', "Агенты");
		document.body.style.setProperty('margin', '0', 'important');
		auxiliaryWindow.container.classList.add('vibe-scroll'); auxiliaryWindow.container.style.overflow = 'auto'; // vibe-scroll: класс задан здесь

		this._content = document.createElement('div');
		this._content.style.boxSizing = 'border-box';
		this._content.style.padding = '12px 16px';
		this._content.style.fontFamily = 'var(--vscode-font-family, sans-serif)';
		this._content.style.fontSize = 'var(--vscode-font-size, 13px)';
		auxiliaryWindow.container.appendChild(this._content);

		this._windowDisposables.add(this._subagents.onSubagentStatusChanged(() => this._render()));
		this._windowDisposables.add(this._acpSessions.onDidChange(() => this._render()));
		this._windowDisposables.add(this._themeService.onDidColorThemeChange(() => this._render()));
		this._windowDisposables.add(Event.once(auxiliaryWindow.onUnload)(() => this._onClosed()));

		this._render();
	}

	closeWindow(): void {
		if (!this._window) {
			return;
		}
		this._window.window.close();
		this._onClosed();
	}

	async toggleWindow(): Promise<void> {
		if (this.isOpen) {
			this.closeWindow();
		} else {
			await this.openWindow();
		}
	}

	private _onClosed(): void {
		this._window = undefined;
		this._content = undefined;
		this._windowDisposables.clear();
	}

	private _roleInputs(): AgentObservationRoleInput[] {
		return this._subagents.getAll()
			.filter(entry => entry.status !== 'disposed')
			.map(entry => this._roleInput(entry));
	}

	private _roleInput(entry: SubagentEntry): AgentObservationRoleInput {
		return {
			id: entry.id,
			roleName: this._roleRegistry.getPreset(entry.type).displayName,
			status: entry.status,
			goal: entry.handoff?.goal ?? '',
			...(entry.liveStepsDone === undefined ? {} : { liveStepsDone: entry.liveStepsDone }),
			...(entry.maxSteps === undefined ? {} : { maxSteps: entry.maxSteps }),
			...(entry.liveTokensUsed === undefined ? {} : { liveTokensUsed: entry.liveTokensUsed }),
			...(entry.tokenQuota === undefined ? {} : { tokenQuota: entry.tokenQuota }),
		};
	}

	private _guestInputs(): AgentObservationGuestInput[] {
		return this._acpSessions.sessions.map(view => ({
			sessionId: view.sessionId,
			agentName: view.agentName,
			busy: view.busy,
			disconnected: view.disconnected,
			reconnecting: view.reconnecting,
			pendingPermissions: view.pendingPermissions.length,
			configuring: view.configuring,
			...(view.error === undefined ? {} : { error: view.error }),
		}));
	}

	private _render(): void {
		const window = this._window;
		const content = this._content;
		if (!window || !content) {
			return;
		}
		const theme = this._themeService.getColorTheme();
		const background = theme.getColor(editorBackground)?.toString() ?? '#1e1e1e';
		const textColor = theme.getColor(foreground)?.toString() ?? '#cccccc';
		const mutedColor = theme.getColor(descriptionForeground)?.toString() ?? '#9d9d9d';
		const errorColor = theme.getColor(errorForeground)?.toString() ?? '#f48771';
		window.window.document.body.style.setProperty('background-color', background, 'important');
		window.container.style.backgroundColor = background;
		content.style.color = textColor;
		content.textContent = '';

		const doc = window.window.document;
		const rows = buildAgentObservationRows({ roles: this._roleInputs(), guests: this._guestInputs() });

		const summary = doc.createElement('div');
		summary.textContent = localize('vibeide.agentWindow.summary', "В работе сейчас: {0}", countActiveAgentObservationRows(rows));
		summary.style.color = mutedColor;
		summary.style.marginBottom = '12px';
		content.appendChild(summary);

		this._appendSection(doc, content, localize('vibeide.agentWindow.roles', "Роли"), rows.filter(row => row.group === 'role'),
			localize('vibeide.agentWindow.noRoles', "Запущенных ролей нет."), textColor, mutedColor, errorColor);
		this._appendSection(doc, content, localize('vibeide.agentWindow.guests', "Гости ACP"), rows.filter(row => row.group === 'guest'),
			localize('vibeide.agentWindow.noGuests', "Гостей ACP нет."), textColor, mutedColor, errorColor);
	}

	private _appendSection(
		doc: Document,
		parent: HTMLElement,
		title: string,
		rows: readonly AgentObservationRow[],
		emptyText: string,
		textColor: string,
		mutedColor: string,
		errorColor: string,
	): void {
		const heading = doc.createElement('div');
		heading.textContent = title;
		heading.style.fontWeight = '600';
		heading.style.marginTop = '12px';
		heading.style.marginBottom = '4px';
		parent.appendChild(heading);

		if (rows.length === 0) {
			const empty = doc.createElement('div');
			empty.textContent = emptyText;
			empty.style.color = mutedColor;
			empty.style.padding = '4px 0';
			parent.appendChild(empty);
			return;
		}

		for (const row of rows) {
			const item = doc.createElement('div');
			item.style.padding = '6px 0';
			item.style.borderBottom = '1px solid rgba(128, 128, 128, 0.25)';

			const line = doc.createElement('div');
			line.style.display = 'flex';
			line.style.gap = '8px';
			line.style.alignItems = 'baseline';

			const name = doc.createElement('span');
			name.textContent = row.title;
			name.style.fontWeight = row.active ? '600' : '400';
			name.style.color = textColor;
			line.appendChild(name);

			const state = doc.createElement('span');
			state.textContent = row.state;
			state.style.color = row.isError ? errorColor : mutedColor;
			line.appendChild(state);
			item.appendChild(line);

			if (row.detail) {
				const detail = doc.createElement('div');
				detail.textContent = row.detail;
				detail.style.color = mutedColor;
				detail.style.marginTop = '2px';
				detail.style.wordBreak = 'break-word';
				item.appendChild(detail);
			}
			parent.appendChild(item);
		}
	}
}

registerSingleton(IVibeAgentsWindowService, VibeAgentsWindowService, InstantiationType.Delayed);

registerAction2(class VibeOpenAgentsWindowAction extends Action2 {
	constructor() {
		super({
			id: VIBE_AGENTS_WINDOW_COMMAND_ID,
			title: localize2('vibeide.agentWindow.open', 'Окно наблюдения за агентами'),
			category: VIBE_COMMAND_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IVibeAgentsWindowService).openWindow();
	}
});
