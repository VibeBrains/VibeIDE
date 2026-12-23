/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Как расход гостя записывается для человека
 *
 * ACP присылает сумму вместе с единицей: код ISO 4217 для денег или свободная единица вроде credits
 * Знак доллара над суммой в евро или над кредитами утверждает то, чего агент не говорил
 * Поэтому единица едет вместе с числом и показывается как пришла
 *
 * Чистая: только форматирование, ни сервисов, ни состояния
 */

import { IAcpQuotaPool, IAcpQuotaStatus, IAcpTokenCounts } from './acpProtocol.js';
import { IAcpTokenSpend } from './acpSessionLog.js';

/** Коды ISO 4217 — три буквы; всё прочее — свободная единица вроде credits */
const ISO_CURRENCY = /^[A-Za-z]{3}$/;

/**
 * Сумма и её единица
 * Без единицы остаётся прежняя запись в долларах: агент, не приславший её, имел в виду доллары,
 * а голое число прочиталось бы как любое
 */
export function formatAcpCost(amount: number, currency?: string): string {
	const value = amount.toFixed(4);
	const unit = currency?.trim();
	if (!unit) { return `$${value}`; }
	if (unit.toUpperCase() === 'USD') { return `$${value}`; }
	return `${value} ${ISO_CURRENCY.test(unit) ? unit.toUpperCase() : unit}`;
}

const fmtCount = (value: number): string => value.toLocaleString('ru-RU');

/** Один пул квоты гостя: остаток и предел, а если агент прислал ссылку — она тоже */
export function formatAcpQuotaPool(pool: IAcpQuotaPool): string {
	const unit = pool.unit ? ` ${pool.unit}` : '';
	let amount: string;
	if (pool.remaining !== undefined && pool.limit !== undefined) {
		amount = `осталось ${fmtCount(pool.remaining)} из ${fmtCount(pool.limit)}${unit}`;
	} else if (pool.remaining !== undefined) {
		amount = `осталось ${fmtCount(pool.remaining)}${unit}`;
	} else if (pool.used !== undefined && pool.limit !== undefined) {
		amount = `использовано ${fmtCount(pool.used)} из ${fmtCount(pool.limit)}${unit}`;
	} else if (pool.used !== undefined) {
		amount = `использовано ${fmtCount(pool.used)}${unit}`;
	} else {
		amount = `всего ${fmtCount(pool.limit ?? 0)}${unit}`;
	}
	const reset = pool.resetsAt ? `, сброс ${pool.resetsAt}` : '';
	const url = pool.url ? ` · ${pool.url}` : '';
	return `${pool.label}: ${amount}${reset}${url}`;
}

/** Снимок квот строкой для статуса агента */
export function formatAcpQuotaStatus(status: IAcpQuotaStatus): string {
	return status.pools.map(formatAcpQuotaPool).join('; ');
}

function formatAcpTokenCounts(counts: IAcpTokenCounts): string {
	const parts: string[] = [];
	if (counts.inputTokens !== undefined) { parts.push(`вход ${fmtCount(counts.inputTokens)}`); }
	if (counts.outputTokens !== undefined) { parts.push(`выход ${fmtCount(counts.outputTokens)}`); }
	if (counts.cacheReadTokens !== undefined) { parts.push(`кэш-чтение ${fmtCount(counts.cacheReadTokens)}`); }
	if (counts.cacheWriteTokens !== undefined) { parts.push(`кэш-запись ${fmtCount(counts.cacheWriteTokens)}`); }
	if (counts.totalTokens !== undefined) { parts.push(`всего ${fmtCount(counts.totalTokens)}`); }
	return parts.join(', ');
}

/** Расход токенов гостя из `token_usage` для журнала, телефона и строки состояния */
export function formatAcpTokenSpend(spend: IAcpTokenSpend): string {
	const parts: string[] = [];
	if (spend.cumulative) {
		const text = formatAcpTokenCounts(spend.cumulative);
		if (text) { parts.push(`за сессию: ${text}`); }
	}
	if (spend.usage) {
		const text = formatAcpTokenCounts(spend.usage);
		if (text) { parts.push(`за ход: ${text}`); }
	}
	if (spend.costUsd !== undefined) { parts.push(formatAcpCost(spend.costUsd, spend.costCurrency)); }
	return parts.join(' · ');
}
