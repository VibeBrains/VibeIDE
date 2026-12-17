/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the License.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Счётчики, по которым решается, менять ли умолчания харнеса
 *
 * Строки журнала уровня info не попадают ни в один файл, поэтому замер держится в сохраняемых числах:
 * обрезанный вывод команды — для предела вывода, подгрузка отложенного инструмента и промах кеша после неё — для порога отложенной загрузки
 *
 * Модуль чистый: считает по числам, сериализация — одна JSON-строка
 */

export type HarnessMetrics = {
	/** Вывод команд, обрезанный пределом */
	readonly cappedOutputs: { readonly count: number; readonly charsBeforeSum: number; readonly charsBeforeMax: number };
	/** Подгрузки отложенных инструментов через `tool_search` */
	readonly toolSearchLoads: number;
	/** Ответы модели после подгрузки: все и с промахом кеша */
	readonly turnsAfterLoad: { readonly count: number; readonly cacheMiss: number };
	/** Ответы модели без подгрузки с прошлого ответа — базовая частота промахов */
	readonly turnsNoLoad: { readonly count: number; readonly cacheMiss: number };
};

export const EMPTY_HARNESS_METRICS: HarnessMetrics = {
	cappedOutputs: { count: 0, charsBeforeSum: 0, charsBeforeMax: 0 },
	toolSearchLoads: 0,
	turnsAfterLoad: { count: 0, cacheMiss: 0 },
	turnsNoLoad: { count: 0, cacheMiss: 0 },
};

const nonNegative = (n: number): number => Number.isFinite(n) && n >= 0 ? n : 0;

export function noteCappedOutput(m: HarnessMetrics, charsBefore: number): HarnessMetrics {
	const before = nonNegative(charsBefore);
	return { ...m, cappedOutputs: { count: m.cappedOutputs.count + 1, charsBeforeSum: m.cappedOutputs.charsBeforeSum + before, charsBeforeMax: Math.max(m.cappedOutputs.charsBeforeMax, before) } };
}

export function noteToolSearchLoad(m: HarnessMetrics): HarnessMetrics {
	return { ...m, toolSearchLoads: m.toolSearchLoads + 1 };
}

/** Ответ модели окончен; `loadsSincePrevious` — сколько подгрузок случилось с прошлого ответа в этом треде */
export function noteTurn(m: HarnessMetrics, cacheMiss: boolean, loadsSincePrevious: number): HarnessMetrics {
	const missed = cacheMiss ? 1 : 0;
	return loadsSincePrevious > 0
		? { ...m, turnsAfterLoad: { count: m.turnsAfterLoad.count + 1, cacheMiss: m.turnsAfterLoad.cacheMiss + missed } }
		: { ...m, turnsNoLoad: { count: m.turnsNoLoad.count + 1, cacheMiss: m.turnsNoLoad.cacheMiss + missed } };
}

/** Доля промахов после подгрузки против обычной, в процентах; `undefined`, пока ответов после подгрузки меньше `minTurns` */
export function cacheMissPenalty(m: HarnessMetrics, minTurns = 10): { readonly afterLoad: number; readonly baseline: number } | undefined {
	if (m.turnsAfterLoad.count < minTurns || m.turnsNoLoad.count < minTurns) { return undefined; }
	return {
		afterLoad: Math.round(m.turnsAfterLoad.cacheMiss / m.turnsAfterLoad.count * 100),
		baseline: Math.round(m.turnsNoLoad.cacheMiss / m.turnsNoLoad.count * 100),
	};
}

export function serializeHarnessMetrics(m: HarnessMetrics): string {
	return JSON.stringify({ version: 1, ...m });
}

function bucket(raw: unknown): { count: number; cacheMiss: number } {
	const r = (raw ?? {}) as { count?: unknown; cacheMiss?: unknown };
	return { count: nonNegative(typeof r.count === 'number' ? r.count : NaN), cacheMiss: nonNegative(typeof r.cacheMiss === 'number' ? r.cacheMiss : NaN) };
}

export function deserializeHarnessMetrics(raw: unknown): HarnessMetrics {
	if (!raw || typeof raw !== 'object') { return EMPTY_HARNESS_METRICS; }
	const r = raw as Record<string, unknown>;
	const capped = (r.cappedOutputs ?? {}) as Record<string, unknown>;
	const num = (v: unknown): number => nonNegative(typeof v === 'number' ? v : NaN);
	return {
		cappedOutputs: { count: num(capped.count), charsBeforeSum: num(capped.charsBeforeSum), charsBeforeMax: num(capped.charsBeforeMax) },
		toolSearchLoads: num(r.toolSearchLoads),
		turnsAfterLoad: bucket(r.turnsAfterLoad),
		turnsNoLoad: bucket(r.turnsNoLoad),
	};
}
