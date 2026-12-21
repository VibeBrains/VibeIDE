/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the LICENSE.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SpendEntry, SpendTotals, totalsOf } from './spendLedger.js';
import { implicitFeedbackLabel, ImplicitFeedbackTally } from './implicitFeedback.js';
import { ProblemReport } from './problemReports.js';

const money = (usd: number): string => usd >= 0.01 || usd === 0 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(4)}`;
const tokens = (n: number): string => n.toLocaleString('ru-RU');

const costCell = (t: SpendTotals): string => t.hasUnpriced ? `${money(t.costUsd)} + неизвестно` : money(t.costUsd);

/** True when at least one bucket had a price: only then is there a sum to show. */
export function hasPricedEntries(entries: readonly SpendEntry[]): boolean {
	return entries.some(e => e.costUsd !== undefined);
}

export type SpendReportKeysRow = { title: string; providerId: string; totals: SpendTotals | undefined };
export type SpendReportKeyRow = { keyRef: string; providerIds: string[]; totals: SpendTotals };
export type SpendReportAnomaly = { keyRef: string; providerIds: string[]; todayUsd: number; baselineUsd: number };
export type SpendReportModelRow = { providerId: string; modelId: string; totals: SpendTotals };
export type SpendReportToolRow = { tool: string; calls: number; produced: number; carried: number };

/** Everything the report says, already read from the services; nothing here reaches a service. */
export type SpendReportData = {
	/** 30 days of the ledger, plus the same cut totals per window in `windows` */
	ledgerWindow: readonly SpendEntry[];
	/** Сегодня / за 7 дней / за 30 дней, in that order */
	windowTotals: readonly SpendTotals[];
	/** 14 days of the ledger, for the per-day table */
	dayWindow: readonly SpendEntry[];
	keys: readonly SpendReportKeysRow[];
	perKey: readonly SpendReportKeyRow[];
	anomalies: readonly SpendReportAnomaly[];
	perModel: readonly SpendReportModelRow[];
	toolTokensProduced: number;
	toolTokensCarried: number;
	topTools: readonly SpendReportToolRow[];
	feedbackTallies: readonly ImplicitFeedbackTally[];
	/** The newest last; the report shows the last `PROBLEM_REPORT_ROWS` */
	problemReports: readonly ProblemReport[];
	harnessMetricsLines: readonly string[];
};

const WINDOW_LABELS = ['Сегодня', 'За 7 дней', 'За 30 дней'] as const;

/**
 * The text of «Ключи и расход».
 *
 * Money is shown only where something was priced. With local models alone there is no sum to
 * print — every cell would read «неизвестно» — so the money columns and the totals go, and tokens
 * and request counts stay. As soon as one priced model is in the window, the tables are whole
 * again: a mixed month is a bill, and hiding its priced half would understate it.
 */
export function buildSpendReport(d: SpendReportData): string {
	const showCost = hasPricedEntries(d.ledgerWindow);
	const lines: string[] = ['# Ключи и расход', ''];

	lines.push(...keysSection(d.keys, showCost), '');
	lines.push(...perKeySection(d.perKey, d.anomalies, showCost), '');
	lines.push(...spendSection(d, showCost));
	lines.push('', ...contextTaxSection(d));
	lines.push('', ...feedbackSection(d.feedbackTallies));
	lines.push('', ...problemReportsSection(d.problemReports));
	lines.push('', '## Замеры харнеса', '', ...d.harnessMetricsLines.map(line => `- ${line}`));

	lines.push(
		'',
		'---',
		'',
		...(showCost
			? [
				'Стоимость считается по ценам каталога моделей и реальным токенам, которые вернул провайдер;',
				'попадания в кэш промпта тарифицируются по своей ставке. Там, где цена модели неизвестна,',
				'в отчёте стоит «неизвестно» — это не ноль, а отсутствие данных.',
			]
			: [
				'Цена ни одной из моделей за эти 30 дней не известна — например, модели локальные, поэтому',
				'стоимость в отчёте не показывается, только токены и число запросов.',
			]),
		'Учёт локальный: история живёт только на этом компьютере и никуда не отправляется.',
	);

	return lines.join('\n');
}

function keysSection(rows: readonly SpendReportKeysRow[], showCost: boolean): string[] {
	if (!rows.length) {
		return ['## Ключи', '', 'Ни один провайдер пока не настроен — добавьте ключ в настройках VibeIDE.'];
	}
	return [
		'## Ключи',
		'',
		showCost ? '| Провайдер | id | Расход за 30 дней | Запросов |' : '| Провайдер | id | Запросов |',
		showCost ? '|---|---|---|---|' : '|---|---|---|',
		...rows.map(r => showCost
			? `| ${r.title} | \`${r.providerId}\` | ${r.totals ? costCell(r.totals) : '—'} | ${r.totals?.requests ?? 0} |`
			: `| ${r.title} | \`${r.providerId}\` | ${r.totals?.requests ?? 0} |`),
	];
}

function perKeySection(rows: readonly SpendReportKeyRow[], anomalies: readonly SpendReportAnomaly[], showCost: boolean): string[] {
	const shared = rows.filter(r => r.providerIds.length > 1);
	if (!shared.length) {
		// Every key backs exactly one provider — the table above already answers the question, and a
		// second identical table would be noise.
		return anomalySection(anomalies);
	}
	const providers = (ids: readonly string[]): string => ids.map(id => `\`${id}\``).join(', ');
	return [
		'## Расход по ключу',
		'',
		showCost ? '| Ключ | Провайдеры | Расход за 30 дней | Запросов |' : '| Ключ | Провайдеры | Запросов |',
		showCost ? '|---|---|---|---|' : '|---|---|---|',
		...shared.map(r => showCost
			? `| \`${r.keyRef}\` | ${providers(r.providerIds)} | ${costCell(r.totals)} | ${r.totals.requests} |`
			: `| \`${r.keyRef}\` | ${providers(r.providerIds)} | ${r.totals.requests} |`),
		...anomalySection(anomalies),
	];
}

/** Said only when there is something to say: a permanent «всё в порядке» badge is noise. */
function anomalySection(anomalies: readonly SpendReportAnomaly[]): string[] {
	if (!anomalies.length) {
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

function spendSection(d: SpendReportData, showCost: boolean): string[] {
	const lines: string[] = ['## Расход', ''];

	// Доля описаний инструментов во входе — цена харнеса; «—» там, где схемы ещё не измерялись
	const windows = WINDOW_LABELS.map((label, i) => {
		const t = d.windowTotals[i];
		const schemas = t.schemaTokens > 0 && t.inputTokens > 0
			? `${tokens(t.schemaTokens)} (${Math.round(t.schemaTokens / t.inputTokens * 100)}%)`
			: '—';
		return { label, t, schemas };
	});

	lines.push(
		showCost ? '| Период | Стоимость | Запросов | Входные | Выходные | Из кэша | Схемы инструментов |' : '| Период | Запросов | Входные | Выходные | Из кэша | Схемы инструментов |',
		showCost ? '|---|---|---|---|---|---|---|' : '|---|---|---|---|---|---|',
		...windows.map(w => showCost
			? `| ${w.label} | ${costCell(w.t)} | ${w.t.requests} | ${tokens(w.t.inputTokens)} | ${tokens(w.t.outputTokens)} | ${tokens(w.t.cachedInputTokens)} | ${w.schemas} |`
			: `| ${w.label} | ${w.t.requests} | ${tokens(w.t.inputTokens)} | ${tokens(w.t.outputTokens)} | ${tokens(w.t.cachedInputTokens)} | ${w.schemas} |`),
		'',
	);

	if (!d.perModel.length) {
		lines.push(showCost
			? '_Пока ничего не потрачено — история появится после первого ответа модели._'
			: '_Пока нет ни одного запроса — история появится после первого ответа модели._');
		return lines;
	}

	lines.push(
		'### По моделям за 30 дней',
		'',
		showCost ? '| Провайдер | Модель | Стоимость | Запросов | Входные | Выходные |' : '| Провайдер | Модель | Запросов | Входные | Выходные |',
		showCost ? '|---|---|---|---|---|---|' : '|---|---|---|---|---|',
		...d.perModel.slice(0, 20).map(m => showCost
			? `| ${m.providerId} | ${m.modelId} | ${costCell(m.totals)} | ${m.totals.requests} | ${tokens(m.totals.inputTokens)} | ${tokens(m.totals.outputTokens)} |`
			: `| ${m.providerId} | ${m.modelId} | ${m.totals.requests} | ${tokens(m.totals.inputTokens)} | ${tokens(m.totals.outputTokens)} |`),
	);

	const days = [...new Set(d.dayWindow.map(e => e.day))].slice(0, 14);
	if (days.length) {
		lines.push('', '### По дням', '', showCost ? '| День | Стоимость | Запросов |' : '| День | Запросов |', showCost ? '|---|---|---|' : '|---|---|');
		for (const day of days) {
			const t = totalsOf(d.dayWindow.filter(e => e.day === day));
			lines.push(showCost ? `| ${day} | ${costCell(t)} | ${t.requests} |` : `| ${day} | ${t.requests} |`);
		}
	}

	return lines;
}

function contextTaxSection(d: SpendReportData): string[] {
	const { toolTokensProduced: produced, toolTokensCarried: carried } = d;
	if (produced === 0) {
		return [
			'## Контекстный налог',
			'',
			'_Пока нечего показать — счёт появится после первого вызова инструмента._',
		];
	}
	const share = Math.round((carried / (produced + carried)) * 100);
	return [
		'## Контекстный налог',
		'',
		`Результаты инструментов принесли **${tokens(produced)}** токенов, а перечитывание их же обошлось`,
		`в **${tokens(carried)}** — это ${share}% всего, что заняли инструменты в промптах.`,
		'',
		'| Инструмент | Вызовов | Принёс | Перечитано | Всего |',
		'|---|---|---|---|---|',
		...d.topTools.map(t => `| ${t.tool} | ${t.calls} | ${tokens(t.produced)} | ${tokens(t.carried)} | ${tokens(t.produced + t.carried)} |`),
		'',
		'«Принёс» — токены результата, оплаченные один раз. «Перечитано» — те же токены, уехавшие',
		'снова с каждым следующим запросом хода: результат на втором шаге сорокашагового хода',
		'оплачивается тридцать восемь раз. Результат, выброшенный обрезкой истории, дальше не',
		'считается — учитывается то, что реально ушло в запрос. Объём в токенах при этом оценочный:',
		'провайдер тарифицирует промпт целиком и не говорит, чья это часть.',
	];
}

/** How many reports the report names: this is a reading list, the store keeps more. */
const PROBLEM_REPORT_ROWS = 10;

/** How much of a problem survives in a table row; the full text is in the activity log. */
const PROBLEM_CELL_CHARS = 160;

function flattenCell(text: string): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > PROBLEM_CELL_CHARS ? `${flat.slice(0, PROBLEM_CELL_CHARS)}…` : flat;
}

function problemReportsSection(reports: readonly ProblemReport[]): string[] {
	if (!reports.length) {
		return [
			'## Сообщения о проблемах',
			'',
			'_Пока пусто — строка появится, когда роль завершит прогон с полем `problem` инструмента `vibe_complete`._',
		];
	}
	const newest = reports.slice(-PROBLEM_REPORT_ROWS).reverse();
	return [
		'## Сообщения о проблемах',
		'',
		'Роль без человека не может переспросить, поэтому она сообщает, что мешает работе: нет файла, не работает',
		'ключ, инструмент падает без ошибки. Частые отчёты об одном и том же — дефект харнеса или окружения,',
		'а не сбой роли. Полный текст — в журнале активности.',
		'',
		'| Когда | Роль | Шагов | Проблема |',
		'|---|---|---|---|',
		...newest.map(r => `| ${new Date(r.atMs).toLocaleString('ru-RU')} | ${r.role || '—'} | ${r.stepsDone} | ${flattenCell(r.problem).replace(/\|/g, '\\|')} |`),
	];
}

function feedbackSection(tallies: readonly ImplicitFeedbackTally[]): string[] {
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
