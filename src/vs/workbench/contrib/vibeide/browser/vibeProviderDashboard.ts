/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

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
import { SpendTotals } from '../common/spendLedger.js';
import { IVibeHarnessMetricsService } from './vibeHarnessMetricsService.js';
import { cacheMissPenalty } from '../common/harnessMetrics.js';import { IVibeImplicitFeedbackService } from './vibeImplicitFeedbackService.js';
import { implicitFeedbackLabel } from '../common/implicitFeedback.js';import { IVibeToolContextCostService } from './vibeToolContextCostService.js';

export const IVibeProviderDashboardService = createDecorator<IVibeProviderDashboardService>('vibeProviderDashboardService');

export interface IVibeProviderDashboardService {
	readonly _serviceBrand: undefined;
	/** Markdown report: which keys are configured, what they cost and, where declared, what the subscription has left. */
	generateReport(): Promise<string>;
}

/** How many tools the context-tax table names before the tail stops being actionable. */
const CONTEXT_TAX_ROWS = 10;

/** Windows the report breaks the spending into. */
const WINDOWS: Array<{ days: number; label: string }> = [
	{ days: 1, label: 'Сегодня' },
	{ days: 7, label: 'За 7 дней' },
	{ days: 30, label: 'За 30 дней' },
];

const money = (usd: number): string => usd >= 0.01 || usd === 0 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(4)}`;
const tokens = (n: number): string => n.toLocaleString('ru-RU');

const costCell = (t: SpendTotals): string => t.hasUnpriced ? `${money(t.costUsd)} + неизвестно` : money(t.costUsd);

/**
 * Personal key and spending panel.
 *
 * Reads the persisted spend ledger. The previous version read an in-memory fingerprint buffer
 * that no code ever wrote to and never filled in `estimatedCostUsd`, so the report was an empty
 * table with `$0.0000` — it looked like "you spent nothing" while meaning "nothing was measured".
 */
class VibeProviderDashboardService extends Disposable implements IVibeProviderDashboardService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IVibeSpendLedgerService private readonly _ledger: IVibeSpendLedgerService,
		@IVibeideSettingsService private readonly _settingsService: IVibeideSettingsService,
		@IVibeToolContextCostService private readonly _toolCost: IVibeToolContextCostService,
		@IVibeImplicitFeedbackService private readonly _feedback: IVibeImplicitFeedbackService,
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
		const lines: string[] = ['# Ключи и расход', ''];

		lines.push(...this._keysSection(), '');
		lines.push(...this._perKeySection(), '');
		lines.push(...this._spendSection());
		lines.push('', ...this._contextTaxSection());
		lines.push('', ...this._implicitFeedbackSection());
		lines.push('', ...this._harnessMetricsSection());

		lines.push(
			'',
			'---',
			'',
			'Стоимость считается по ценам каталога моделей и реальным токенам, которые вернул провайдер;',
			'попадания в кэш промпта тарифицируются по своей ставке. Там, где цена модели неизвестна,',
			'в отчёте стоит «неизвестно» — это не ноль, а отсутствие данных. Учёт локальный: история',
			'живёт только на этом компьютере и никуда не отправляется.',
		);

		return lines.join('\n');
	}

	/** Which keys are configured, where each came from, and how much it has cost. */
	private _keysSection(): string[] {
		const state = this._settingsService.state;
		const perProviderMonth = new Map(this._ledger.perProvider(30).map(p => [p.providerId, p.totals]));

		const rows: string[] = [];
		for (const providerId of Object.keys(state.settingsOfProvider) as ProviderId[]) {
			const settings = state.settingsOfProvider[providerId];
			if (!settings?._didFillInProviderSettings) {
				continue;
			}
			const title = displayInfoOfProviderName(providerId).title;
			const spent = perProviderMonth.get(providerId);
			rows.push(`| ${title} | \`${providerId}\` | ${spent ? costCell(spent) : '—'} | ${spent ? spent.requests : 0} |`);
		}

		if (!rows.length) {
			return ['## Ключи', '', 'Ни один провайдер пока не настроен — добавьте ключ в настройках VibeIDE.'];
		}

		return [
			'## Ключи',
			'',
			'| Провайдер | id | Расход за 30 дней | Запросов |',
			'|---|---|---|---|',
			...rows,
		];
	}

	/**
	 * Ключ, а не провайдер.
	 *
	 * WHY a section of its own next to «Ключи»: one key can back several provider entries (the seeded
	 * MiniMax pair shares a single `apiKeyRef`), so the per-provider table above splits that key's
	 * spend in two. After a key leaks the question is what THIS key cost, wherever it was used.
	 */
	private _perKeySection(): string[] {
		// A dynamic entry names its key explicitly; a built-in provider has one key of its own, so its
		// id IS the key. Same shape either way, no special case downstream.
		const refs = new Map<string, string | undefined>(this._dynamicProviders.getState().providers.map(p => [p.id, p.entry.apiKeyRef]));
		const keyRefOf = (providerId: string) => refs.get(providerId) ?? providerId;

		const rows = this._ledger.perKey(30, keyRefOf);
		const shared = rows.filter(r => r.providerIds.length > 1);
		if (shared.length === 0) {
			// Every key backs exactly one provider — the table above already answers the question, and a
			// second identical table would be noise.
			return this._anomalySection(keyRefOf);
		}

		return [
			'## Расход по ключу',
			'',
			'| Ключ | Провайдеры | Расход за 30 дней | Запросов |',
			'|---|---|---|---|',
			...rows.map(r => `| \`${r.keyRef}\` | ${r.providerIds.map(id => `\`${id}\``).join(', ')} | ${costCell(r.totals)} | ${r.totals.requests} |`),
			...this._anomalySection(keyRefOf),
		];
	}

	/** Said only when there is something to say: a permanent «всё в порядке» badge is noise. */
	private _anomalySection(keyRefOf: (providerId: string) => string | undefined): string[] {
		const anomalies = this._ledger.keyAnomalies(keyRefOf);
		if (anomalies.length === 0) {
			return [];
		}
		return [
			'',
			'> **Сегодня расход непохож на обычный.**',
			...anomalies.map(a => `> Ключ \`${a.keyRef}\` (${a.providerIds.join(', ')}): сегодня $${a.todayUsd.toFixed(2)} против обычных $${a.baselineUsd.toFixed(2)} в день.`),
			'>',
			'> Это не приговор: тяжёлый рабочий день выглядит так же. Но если день был обычный —',
			'> отзовите ключ у провайдера и заведите новый, не дожидаясь отчёта по почте.',
		];
	}

	private _spendSection(): string[] {
		const lines: string[] = ['## Расход', ''];

		const summary = WINDOWS.map(w => {
			const t = this._ledger.totals(w.days);
			// Доля описаний инструментов во входе — цена харнеса; «—» там, где схемы ещё не измерялись
			const schemas = t.schemaTokens > 0 && t.inputTokens > 0
				? `${tokens(t.schemaTokens)} (${Math.round(t.schemaTokens / t.inputTokens * 100)}%)`
				: '—';
			return `| ${w.label} | ${costCell(t)} | ${t.requests} | ${tokens(t.inputTokens)} | ${tokens(t.outputTokens)} | ${tokens(t.cachedInputTokens)} | ${schemas} |`;
		});

		lines.push(
			'| Период | Стоимость | Запросов | Входные | Выходные | Из кэша | Схемы инструментов |',
			'|---|---|---|---|---|---|---|',
			...summary,
			'',
		);

		const models = this._ledger.perModel(30);
		if (!models.length) {
			lines.push('_Пока ничего не потрачено — история появится после первого ответа модели._');
			return lines;
		}

		lines.push(
			'### По моделям за 30 дней',
			'',
			'| Провайдер | Модель | Стоимость | Запросов | Входные | Выходные |',
			'|---|---|---|---|---|---|',
			...models.slice(0, 20).map(m =>
				`| ${m.providerId} | ${m.modelId} | ${costCell(m.totals)} | ${m.totals.requests} | ${tokens(m.totals.inputTokens)} | ${tokens(m.totals.outputTokens)} |`),
		);

		const days = [...new Set(this._ledger.window(14).map(e => e.day))].slice(0, 14);
		if (days.length) {
			lines.push('', '### По дням', '', '| День | Стоимость | Запросов |', '|---|---|---|');
			for (const day of days) {
				const entries = this._ledger.window(14).filter(e => e.day === day);
				const t = entries.reduce<SpendTotals>((acc, e) => ({
					requests: acc.requests + e.requests,
					inputTokens: acc.inputTokens + e.inputTokens,
					outputTokens: acc.outputTokens + e.outputTokens,
					cachedInputTokens: acc.cachedInputTokens + e.cachedInputTokens,
					schemaTokens: acc.schemaTokens + (e.schemaTokens ?? 0),
					costUsd: acc.costUsd + (e.costUsd ?? 0),
					hasUnpriced: acc.hasUnpriced || e.costUsd === undefined,
				}), { requests: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, schemaTokens: 0, costUsd: 0, hasUnpriced: false });
				lines.push(`| ${day} | ${costCell(t)} | ${t.requests} |`);
			}
		}

		return lines;
	}

	/**
	 * Числа, по которым решается, менять ли предел вывода и порог отложенной загрузки
	 */
	private _harnessMetricsSection(): string[] {
		const m = this._harnessMetrics.totals();
		const capped = m.cappedOutputs;
		const penalty = cacheMissPenalty(m);
		return [
			'## Замеры харнеса',
			'',
			`- Вывод команд, обрезанный пределом: **${capped.count}**${capped.count > 0 ? `, в среднем до обрезки ${tokens(Math.round(capped.charsBeforeSum / capped.count))} токенов, максимум ${tokens(capped.charsBeforeMax)}` : ''}.`,
			`- Подгрузок отложенных инструментов: **${m.toolSearchLoads}**; ответов модели после подгрузки: ${m.turnsAfterLoad.count}, промах кеша в ${m.turnsAfterLoad.cacheMiss}.`,
			`- Промах кеша после подгрузки против обычного: ${penalty ? `**${penalty.afterLoad}% против ${penalty.baseline}%**` : 'пока мало ответов для сравнения (нужно по 10 и больше)'}.`,
		];
	}

	/**
	 * Неявная обратная связь: сколько раз человек молча исправлял работу агента
	 */
	private _implicitFeedbackSection(): string[] {
		const tallies = this._feedback.totals().tallies;
		return [
			'## Неявная обратная связь',
			'',
			...(tallies.length
				? [
					'| Действие | Раз | Шагов до него в среднем |',
					'|---|---|---|',
					...tallies.map(t => `| ${implicitFeedbackLabel(t.kind)} | ${t.count} | ${t.count > 0 ? Math.round(t.toolSteps / t.count) : 0} |`),
				]
				: ['_Пока пусто — счёт появится после первого перезапуска шага или смены модели на зависшем ходе._']),
		];
	}

	/**
	 * Which tools the model keeps paying for.
	 *
	 * The spend table above says what a month cost and the tool log says which tool ran; neither says
	 * which tool's output is being re-sent on every step. That connection exists only in the bill,
	 * and it is the one number that changes behaviour: a tool at the top of this table is a tool
	 * worth narrowing, not a month worth economising.
	 */
	private _contextTaxSection(): string[] {
		const { produced, carried } = this._toolCost.totals();
		if (produced === 0) {
			return [
				'## Контекстный налог',
				'',
				'_Пока нечего показать — счёт появится после первого вызова инструмента._',
			];
		}
		const top = this._toolCost.top(CONTEXT_TAX_ROWS);
		const share = produced + carried > 0 ? Math.round((carried / (produced + carried)) * 100) : 0;
		return [
			'## Контекстный налог',
			'',
			`Результаты инструментов принесли **${tokens(produced)}** токенов, а перечитывание их же обошлось`,
			`в **${tokens(carried)}** — это ${share}% всего, что заняли инструменты в промптах.`,
			'',
			'| Инструмент | Вызовов | Принёс | Перечитано | Всего |',
			'|---|---|---|---|---|',
			...top.map(t => `| ${t.tool} | ${t.calls} | ${tokens(t.produced)} | ${tokens(t.carried)} | ${tokens(t.produced + t.carried)} |`),
			'',
			'«Принёс» — токены результата, оплаченные один раз. «Перечитано» — те же токены, уехавшие',
			'снова с каждым следующим запросом хода: результат на втором шаге сорокашагового хода',
			'оплачивается тридцать восемь раз. Результат, выброшенный обрезкой истории, дальше не',
			'считается — учитывается то, что реально ушло в запрос. Объём в токенах при этом оценочный:',
			'провайдер тарифицирует промпт целиком и не говорит, чья это часть.',
		];
	}
}

registerSingleton(IVibeProviderDashboardService, VibeProviderDashboardService, InstantiationType.Delayed);
