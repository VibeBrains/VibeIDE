/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { IVibeProviderStatusService, ProviderHealth } from '../common/vibeProviderStatusService.js';
import { IVibeTokenCostForecastService, ModelPricing } from '../common/vibeTokenCostForecastService.js';
import { IVibeideSettingsService } from '../common/vibeideSettingsService.js';
import { IVibeUnifiedStatusBarService } from '../common/vibeUnifiedStatusBarService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ChatLeader } from '../common/chatLeader.js';
import { IChatThreadService } from './chatThreadService.js';
import { currentChatLeader, onDidChangeChatLeader } from './chatLeaderWatcher.js';
import { IVibeAcpSessionsService, IVibeAcpSessionView } from './acp/vibeAcpSessionsService.js';
import { formatAcpQuotaPool, formatAcpQuotaStatus, formatAcpTokenSpend } from '../common/acp/acpCost.js';
import { VIBE_ACP_SHOW_COMMAND_ID } from './acp/vibeAcpAgentsCommand.js';
import { showTokenCostEntry } from '../common/tokenCostVisibility.js';

/** Тред с моделью чата — у него есть цена, у внешнего агента нет */
type ModelChatLeader = Exclude<ChatLeader, { kind: 'agent' }>;

/** Связь с внешним агентом треда: сессии ещё нет, она на связи, она оборвалась */
type AgentLink = 'idle' | 'connected' | 'disconnected';

/**
 * VibeIDE Provider Status Widget.
 * Shows real-time provider health in statusbar.
 * Also shows token cost forecast for last request — only while the model has a price.
 */
export class VibeProviderStatusBarContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.vibeProviderStatusBar';

	private _providerEntry: IStatusbarEntryAccessor | undefined;
	private _costEntry: IStatusbarEntryAccessor | undefined;
	private _providerRow: IDisposable | undefined;
	private _costRow: IDisposable | undefined;
	/** Показан ли сейчас элемент стоимости: его нет у модели без цены */
	private _costShown = false;

	constructor(
		@IStatusbarService private readonly _statusbarService: IStatusbarService,
		@IVibeProviderStatusService private readonly _providerStatusService: IVibeProviderStatusService,
		@IVibeTokenCostForecastService private readonly _costForecastService: IVibeTokenCostForecastService,
		@IVibeideSettingsService private readonly _settingsService: IVibeideSettingsService,
		@IVibeUnifiedStatusBarService private readonly _unified: IVibeUnifiedStatusBarService,
		@IConfigurationService private readonly _config: IConfigurationService,
		@IChatThreadService private readonly _threads: IChatThreadService,
		@IVibeAcpSessionsService private readonly _sessions: IVibeAcpSessionsService,
	) {
		super();
		this._wire();
		this._registerListeners();
	}

	private _wire(): void {
		this._providerEntry?.dispose(); this._providerEntry = undefined;
		this._costEntry?.dispose(); this._costEntry = undefined;
		this._providerRow?.dispose(); this._providerRow = undefined;
		this._costRow?.dispose(); this._costRow = undefined;

		const unifiedOnly = this._config.getValue<boolean>('vibeide.statusBar.unifiedOnly') === true;
		const p = this._getProviderEntryProps();
		const { leader, pricing } = this._costState();
		this._registerProvider(p, unifiedOnly);
		if (showTokenCostEntry(pricing)) {
			this._costShown = true;
			this._registerCost(this._getCostEntryProps(leader, pricing), unifiedOnly);
		}
	}

	private _registerProvider(p: IStatusbarEntry, unifiedOnly: boolean): void {
		if (unifiedOnly) {
			this._providerRow = this._unified.registerRow({
				id: 'vibeide.providerStatus',
				label: p.text,
				tooltip: typeof p.tooltip === 'string' ? p.tooltip : undefined,
				priority: 190,
				command: 'vibeide.transparency.show',
			});
		} else {
			this._providerEntry = this._statusbarService.addEntry(p, 'vibeide.providerStatus', StatusbarAlignment.RIGHT,
				{ location: { id: 'status.editor.mode', priority: 190 }, alignment: StatusbarAlignment.RIGHT });
		}
	}

	private _registerCost(c: IStatusbarEntry, unifiedOnly: boolean): void {
		if (unifiedOnly) {
			this._costRow = this._unified.registerRow({
				id: 'vibeide.tokenCost',
				label: c.text,
				tooltip: typeof c.tooltip === 'string' ? c.tooltip : undefined,
				priority: 185,
				command: 'vibeide.tokenBudget.status',
			});
		} else {
			this._costEntry = this._statusbarService.addEntry(c, 'vibeide.tokenCost', StatusbarAlignment.RIGHT,
				{ location: { id: 'status.editor.mode', priority: 185 }, alignment: StatusbarAlignment.RIGHT });
		}
	}

	private _refresh(): void {
		const p = this._getProviderEntryProps();
		const { leader, pricing } = this._costState();
		// У модели появилась или пропала цена: элемент строки состояния появляется и исчезает целиком
		if (this._costShown !== showTokenCostEntry(pricing)) {
			this._wire();
			return;
		}
		const c = this._costShown && pricing ? this._getCostEntryProps(leader, pricing) : undefined;
		this._providerEntry?.update(p);
		if (c) { this._costEntry?.update(c); }
		if (this._providerRow) {
			this._unified.updateRow('vibeide.providerStatus', { label: p.text, tooltip: typeof p.tooltip === 'string' ? p.tooltip : undefined });
		}
		if (c && this._costRow) {
			this._unified.updateRow('vibeide.tokenCost', { label: c.text, tooltip: typeof c.tooltip === 'string' ? c.tooltip : undefined });
		}
	}

	private _registerListeners(): void {
		this._register(this._providerStatusService.onStatusChanged(() => this._refresh()));
		this._register(this._settingsService.onDidChangeState(() => this._refresh()));
		// Другой тред или другой ведущий: здоровье модели чата в треде агента ничего не говорит
		this._register(onDidChangeChatLeader(this._threads, this._settingsService, () => this._refresh()));
		// Связь с агентом оборвалась или вернулась, квоты и расход токенов изменились: сессии сообщают
		// о каждом куске хода, а показ меняется редко
		let signature = this._agentSignature();
		this._register(this._sessions.onDidChange(() => {
			const next = this._agentSignature();
			if (next !== signature) {
				signature = next;
				this._refresh();
			}
		}));
		this._register(this._config.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('vibeide.statusBar.unifiedOnly')) { this._wire(); }
		}));
	}

	override dispose(): void {
		this._providerRow?.dispose();
		this._costRow?.dispose();
		this._providerEntry?.dispose();
		this._costEntry?.dispose();
		super.dispose();
	}

	/** Сессия агента активного треда; у треда с моделью — нет */
	private _agentSession(): IVibeAcpSessionView | undefined {
		const { allThreads, currentThreadId } = this._threads.state;
		const sessionId = allThreads[currentThreadId]?.acpAgent?.sessionId;
		return sessionId ? this._sessions.sessions.find(session => session.sessionId === sessionId) : undefined;
	}

	/** Связь с агентом активного треда; у треда с моделью — `idle`, показ от неё не зависит */
	private _agentLink(): AgentLink {
		const view = this._agentSession();
		return !view ? 'idle' : view.disconnected ? 'disconnected' : 'connected';
	}

	/** Что именно показывать в строке состояния агента: связь, квоты и токены */
	private _agentSignature(): string {
		const view = this._agentSession();
		const quota = view?.quota ? formatAcpQuotaStatus(view.quota) : '';
		const tokens = view?.log.tokenSpend ? formatAcpTokenSpend(view.log.tokenSpend) : '';
		return `${this._agentLink()}|${quota}|${tokens}`;
	}

	private _getAgentEntryProps(leader: Extract<ChatLeader, { kind: 'agent' }>): IStatusbarEntry {
		const link = this._agentLink();
		const view = this._agentSession();
		const mark = link === 'connected' ? '✅' : link === 'disconnected' ? '⚠️' : '$(plug)';
		const state = link === 'connected'
			? localize('vibeProviderAgentConnected', 'на связи')
			: link === 'disconnected'
				? localize('vibeProviderAgentDisconnected', 'связь оборвалась, следующее сообщение поднимет агента заново')
				: localize('vibeProviderAgentIdle', 'сессия ещё не начата');
		const quota = view?.quota ? formatAcpQuotaStatus(view.quota) : '';
		const tokens = view?.log.tokenSpend ? formatAcpTokenSpend(view.log.tokenSpend) : '';
		const details = [state, quota ? `Квоты: ${quota}` : '', tokens ? `Токены: ${tokens}` : ''].filter(Boolean).join('. ');
		const brief = view?.quota?.pools[0] ? ` · ${formatAcpQuotaPool(view.quota.pools[0])}` : '';
		return {
			name: localize('vibeProviderStatus', 'Статус провайдера VibeIDE'),
			text: `${mark} ${leader.agentName}${brief}`,
			tooltip: localize('vibeProviderStatusAgentTooltip', 'Внешний агент: {0} — {1}. Нажмите, чтобы открыть реестр агентов.', leader.agentName, details),
			command: VIBE_ACP_SHOW_COMMAND_ID,
			ariaLabel: localize('vibeProviderStatusAgentAria', 'Внешний агент: {0}, {1}', leader.agentName, details),
		};
	}

	private _getProviderEntryProps(): IStatusbarEntry {
		const leader = currentChatLeader(this._threads, this._settingsService);
		if (leader.kind === 'agent') {
			return this._getAgentEntryProps(leader);
		}
		const modelSelection = leader.selection ?? undefined;
		const providerName = modelSelection?.providerName || 'unknown';
		const modelName = modelSelection?.modelName || '';

		const health = this._providerStatusService.isHealthy(providerName)
			? '✅' : '⚠️';

		const displayName = modelName
			? `${health} ${modelName.split('-').slice(0, 3).join('-')}`
			: `${health} ${providerName}`;

		const healthStatus = this._providerStatusService.getAllStatuses().get(providerName);
		const healthText = this._healthLabel(healthStatus?.health || 'unknown');

		// Phase 3 (provider diagnostics): a DEGRADED provider needs treatment, not a dashboard —
		// clicking the warning opens «Проверка провайдеров» (layered checks + reset-clients).
		// A healthy provider keeps the transparency view as before.
		const isUnhealthy = !this._providerStatusService.isHealthy(providerName);
		return {
			name: localize('vibeProviderStatus', 'Статус провайдера VibeIDE'),
			text: displayName,
			tooltip: isUnhealthy
				? localize('vibeProviderStatusTooltipSick', 'Провайдер: {0} — Статус: {1}. Нажмите, чтобы открыть «Проверку провайдеров».', providerName, healthText)
				: localize('vibeProviderStatusTooltip', 'Провайдер: {0} — Статус: {1}. Нажмите для проверки.', providerName, healthText),
			command: isUnhealthy ? 'vibeide.commands.checkProviders' : 'vibeide.transparency.show',
			ariaLabel: localize('vibeProviderStatusAria', 'Провайдер: {0} {1}', providerName, healthText),
		};
	}

	/** Ведущий треда и цена его модели; у внешнего агента цены нет — расход идёт по его подписке */
	private _costState(): { leader: ModelChatLeader; pricing: ModelPricing | null } {
		const leader = currentChatLeader(this._threads, this._settingsService);
		if (leader.kind === 'agent') {
			return { leader: { kind: 'model', selection: null }, pricing: null };
		}
		return { leader, pricing: this._costForecastService.getPricing(leader.selection?.modelName ?? '') };
	}

	private _getCostEntryProps(leader: ModelChatLeader, pricing: ModelPricing): IStatusbarEntry {
		// Audit C (Void legacy): pricing was hardcoded to 'gpt-4o-mini' regardless of the
		// model actually selected — price the CURRENT Chat model instead.
		const chatModelName = leader.selection?.modelName ?? '';
		const text = `$(symbol-currency) in ${pricing.inputPer1kTokens.toFixed(3)}/1k`;
		return {
			name: localize('vibeTokenCost', 'Стоимость токенов VibeIDE'),
			text,
			tooltip: chatModelName
				? localize('vibeTokenCostTooltipModel', 'Прогноз стоимости токенов для {0}.', chatModelName)
				: localize('vibeTokenCostTooltip', 'Прогноз стоимости токенов. Запустите задачу, чтобы увидеть оценку.'),
			command: 'vibeide.tokenBudget.status',
			ariaLabel: localize('vibeTokenCostAria', 'Прогноз стоимости токенов'),
		};
	}

	private _healthLabel(health: ProviderHealth): string {
		switch (health) {
			case 'operational': return localize('vibeProviderHealth.operational', 'Работает');
			case 'degraded': return localize('vibeProviderHealth.degraded', 'Деградирует');
			case 'outage': return localize('vibeProviderHealth.outage', 'Недоступен');
			default: return localize('vibeProviderHealth.notChecked', 'Не проверялся');
		}
	}
}

registerWorkbenchContribution2(
	VibeProviderStatusBarContribution.ID,
	VibeProviderStatusBarContribution,
	WorkbenchPhase.AfterRestored
);
