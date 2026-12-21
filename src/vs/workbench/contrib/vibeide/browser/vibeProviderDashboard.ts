import { formatQuotaSection } from '../common/subscriptionQuota.js';
import { IVibeSubscriptionQuotaService } from '../common/vibeSubscriptionQuotaService.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { vibeLog } from '../common/vibeLog.js';
import { IVibeSpendLedgerService } from './vibeSpendLedgerService.js';
import { IVibeDynamicProvidersService } from './vibeDynamicProvidersService.js';
import { IVibeideSettingsService } from '../common/vibeideSettingsService.js';
import { displayInfoOfProviderName, ProviderId } from '../common/vibeideSettingsTypes.js';
import { IVibeHarnessMetricsService } from './vibeHarnessMetricsService.js';
import { cacheMissPenalty } from '../common/harnessMetrics.js';import { IVibeImplicitFeedbackService } from './vibeImplicitFeedbackService.js';
import { IVibeToolContextCostService } from './vibeToolContextCostService.js';
import { IVibeProblemReportsService } from './vibeProblemReportsService.js';
import { buildSpendReport } from '../common/spendReport.js';

export const IVibeProviderDashboardService = createDecorator<IVibeProviderDashboardService>('vibeProviderDashboardService');

export interface IVibeProviderDashboardService {
	readonly _serviceBrand: undefined;
	/** Markdown report: which keys are configured, what they cost and, where declared, what the subscription has left. */
	generateReport(): Promise<string>;
}

/** How many tools the context-tax table names before the tail stops being actionable. */
const CONTEXT_TAX_ROWS = 10;

/**
 * Personal key and spending panel.
 *
 * Reads the persisted spend ledger. The previous version read an in-memory fingerprint buffer
 * that no code ever wrote to and never filled in `estimatedCostUsd`, so the report was an empty
 * table with `$0.0000` — it looked like "you spent nothing" while meaning "nothing was measured".
 * The text itself is built by `buildSpendReport`; this class only reads the services.
 */
class VibeProviderDashboardService extends Disposable implements IVibeProviderDashboardService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IVibeSpendLedgerService private readonly _ledger: IVibeSpendLedgerService,
		@IVibeideSettingsService private readonly _settingsService: IVibeideSettingsService,
		@IVibeToolContextCostService private readonly _toolCost: IVibeToolContextCostService,
		@IVibeImplicitFeedbackService private readonly _feedback: IVibeImplicitFeedbackService,
		@IVibeProblemReportsService private readonly _problemReports: IVibeProblemReportsService,
		@IVibeHarnessMetricsService private readonly _harnessMetrics: IVibeHarnessMetricsService,
		@IVibeDynamicProvidersService private readonly _dynamicProviders: IVibeDynamicProvidersService,
		@IVibeSubscriptionQuotaService private readonly _quota: IVibeSubscriptionQuotaService,
	) {
		super();
		vibeLog.debug('ProviderDashboard', 'ready');
	}

	async generateReport(): Promise<string> {
		const report = this._baseReport();
		// Asked only now, when the person opened the report: no background polling of a subscription.
		const targets = this._dynamicProviders.getQuotaTargets();
		if (targets.length === 0) {
			return report;
		}
		const askedAt = Date.now();
		const rows = await this._quota.fetchAll(targets).catch(error => targets.map(t => ({ providerId: t.providerId, displayName: t.displayName, format: t.format, outcome: { kind: 'failed' as const, reason: String(error) } })));
		const section = formatQuotaSection(rows, askedAt);
		return section.length > 0 ? `${report}\n\n${section.join('\n')}\n` : report;
	}

	private _baseReport(): string {
		const state = this._settingsService.state;
		const perProviderMonth = new Map(this._ledger.perProvider(30).map(p => [p.providerId, p.totals]));
		// A dynamic entry names its key explicitly; a built-in provider has one key of its own, so its
		// id IS the key. Same shape either way, no special case downstream.
		const refs = new Map<string, string | undefined>(this._dynamicProviders.getState().providers.map(p => [p.id, p.entry.apiKeyRef]));
		const keyRefOf = (providerId: string) => refs.get(providerId) ?? providerId;
		const { produced, carried } = this._toolCost.totals();
		const m = this._harnessMetrics.totals();
		const capped = m.cappedOutputs;
		const penalty = cacheMissPenalty(m);
		const tokens = (n: number): string => n.toLocaleString('ru-RU');

		return buildSpendReport({
			ledgerWindow: this._ledger.window(30),
			windowTotals: [this._ledger.totals(1), this._ledger.totals(7), this._ledger.totals(30)],
			dayWindow: this._ledger.window(14),
			keys: (Object.keys(state.settingsOfProvider) as ProviderId[])
				.filter(providerId => state.settingsOfProvider[providerId]?._didFillInProviderSettings)
				.map(providerId => ({ title: displayInfoOfProviderName(providerId).title, providerId, totals: perProviderMonth.get(providerId) })),
			perKey: this._ledger.perKey(30, keyRefOf),
			anomalies: this._ledger.keyAnomalies(keyRefOf),
			perModel: this._ledger.perModel(30),
			toolTokensProduced: produced,
			toolTokensCarried: carried,
			topTools: this._toolCost.top(CONTEXT_TAX_ROWS).map(t => ({ tool: t.tool, calls: t.calls, produced: t.produced, carried: t.carried })),
			feedbackTallies: this._feedback.totals().tallies,
			problemReports: this._problemReports.all(),
			// Вывод команд, обрезанный пределом; подгрузки отложенных инструментов и промахи кеша после них
			harnessMetricsLines: [
				`Вывод команд, обрезанный пределом: **${capped.count}**${capped.count > 0 ? `, в среднем до обрезки ${tokens(Math.round(capped.charsBeforeSum / capped.count))} токенов, максимум ${tokens(capped.charsBeforeMax)}` : ''}.`,
				`Подгрузок отложенных инструментов: **${m.toolSearchLoads}**; ответов модели после подгрузки: ${m.turnsAfterLoad.count}, промах кеша в ${m.turnsAfterLoad.cacheMiss}.`,
				`Промах кеша после подгрузки против обычного: ${penalty ? `**${penalty.afterLoad}% против ${penalty.baseline}%**` : 'пока мало ответов для сравнения (нужно по 10 и больше)'}.`,
			],
		});
	}
}

registerSingleton(IVibeProviderDashboardService, VibeProviderDashboardService, InstantiationType.Delayed);
