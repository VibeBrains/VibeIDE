/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Benchmark orientations for the model council.
 *
 * The table lives in the shared VibeBrains set (`.vibe-defaults/testVectors/modelCouncil.json`) and is embedded
 * into the build by `scripts/gen-model-council.ts`. A project gets no copy: `products.json` addresses the file
 * to no product. Numbers without a source and date are worse than no numbers — every row names where it came
 * from and when, and the table says in plain words not to trust a single benchmark.
 *
 * Pure parsing and formatting only; `common/modelCouncil.ts` puts the text into prompts and the report.
 */

export type CouncilOrientationKind = 'independent' | 'vendor' | 'disputed';

export type CouncilOrientationPriority = 'primary' | 'secondary';

export interface CouncilOrientationRow {
	readonly model: string;
	/** Key of `CouncilOrientations.benchmarks`. */
	readonly benchmark: string;
	/** Kept as text so trailing zeros of the published number (`30.30`, `57.0`) survive. */
	readonly value: string;
	readonly spread?: string;
	readonly rank?: number;
	readonly kind: CouncilOrientationKind;
	readonly priority?: CouncilOrientationPriority;
	readonly source: string;
	readonly date: string;
	readonly note?: string;
}

export interface CouncilOrientations {
	readonly version: number;
	readonly asOf: string;
	/** The "do not trust a single benchmark" warning, shown with the table. */
	readonly caution: string;
	readonly conclusion: string;
	readonly benchmarks: Readonly<Record<string, string>>;
	readonly rows: readonly CouncilOrientationRow[];
}

export interface CouncilOrientationsParseResult {
	/** Absent when there are problems. */
	readonly orientations?: CouncilOrientations;
	readonly problems: readonly string[];
}

const ROOT_KEYS = new Set(['_comment', 'version', 'asOf', 'caution', 'conclusion', 'benchmarks', 'rows']);
const ROW_KEYS = new Set(['model', 'benchmark', 'value', 'spread', 'rank', 'kind', 'priority', 'source', 'date', 'note']);
const KINDS = new Set<CouncilOrientationKind>(['independent', 'vendor', 'disputed']);
const PRIORITIES = new Set<CouncilOrientationPriority>(['primary', 'secondary']);
const NUMBER = /^\d+(?:\.\d+)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

/** Parses the shared table, rejecting unknown fields so a typo in the seed fails the build instead of vanishing. */
export function parseCouncilOrientations(json: string): CouncilOrientationsParseResult {
	let raw: unknown;
	try {
		raw = JSON.parse(json);
	} catch (error) {
		return { problems: [`does not parse: ${error instanceof Error ? error.message : String(error)}`] };
	}
	if (!isRecord(raw)) {
		return { problems: ['the root is not an object'] };
	}

	const problems: string[] = [];
	for (const key of Object.keys(raw)) {
		if (!ROOT_KEYS.has(key)) {
			problems.push(`unknown root field «${key}»`);
		}
	}
	if (raw['version'] !== 1) {
		problems.push(`version ${String(raw['version'])} — this code reads version 1`);
	}
	for (const field of ['asOf', 'caution', 'conclusion'] as const) {
		if (!text(raw[field])) {
			problems.push(`${field} is not a non-empty string`);
		}
	}

	const benchmarks: Record<string, string> = {};
	if (!isRecord(raw['benchmarks'])) {
		problems.push('benchmarks is not an object');
	} else {
		for (const [id, name] of Object.entries(raw['benchmarks'])) {
			if (!text(name)) {
				problems.push(`benchmarks.${id} is not a non-empty string`);
			} else {
				benchmarks[id] = name;
			}
		}
		if (Object.keys(benchmarks).length === 0) {
			problems.push('benchmarks is empty');
		}
	}

	const rows: CouncilOrientationRow[] = [];
	const rawRows = raw['rows'];
	if (!Array.isArray(rawRows) || rawRows.length === 0) {
		problems.push('rows is not a non-empty list');
	} else {
		rawRows.forEach((rawRow: unknown, index: number) => {
			const where = `rows[${index}]`;
			if (!isRecord(rawRow)) {
				problems.push(`${where}: not an object`);
				return;
			}
			for (const key of Object.keys(rawRow)) {
				if (!ROW_KEYS.has(key)) {
					problems.push(`${where}: unknown field «${key}»`);
				}
			}
			const model = rawRow['model'];
			const benchmark = rawRow['benchmark'];
			const value = rawRow['value'];
			const spread = rawRow['spread'];
			const rank = rawRow['rank'];
			const kind = rawRow['kind'];
			const priority = rawRow['priority'];
			const source = rawRow['source'];
			const date = rawRow['date'];
			const note = rawRow['note'];
			let ok = true;
			if (!text(model)) { problems.push(`${where}: model is not a non-empty string`); ok = false; }
			if (!text(benchmark)) {
				problems.push(`${where}: benchmark is not a non-empty string`);
				ok = false;
			} else if (!(benchmark in benchmarks)) {
				problems.push(`${where}: benchmark «${benchmark}» is not in benchmarks`);
				ok = false;
			}
			if (!text(value) || !NUMBER.test(value)) {
				problems.push(`${where}: value «${String(value)}» is not a non-negative decimal`);
				ok = false;
			}
			if (spread !== undefined && (!text(spread) || !NUMBER.test(spread))) {
				problems.push(`${where}: spread «${String(spread)}» is not a non-negative decimal`);
				ok = false;
			}
			if (rank !== undefined && (typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1)) {
				problems.push(`${where}: rank is not a positive integer`);
				ok = false;
			}
			if (!KINDS.has(kind as CouncilOrientationKind)) {
				problems.push(`${where}: kind «${String(kind)}» is not independent, vendor or disputed`);
				ok = false;
			}
			if (priority !== undefined && !PRIORITIES.has(priority as CouncilOrientationPriority)) {
				problems.push(`${where}: priority «${String(priority)}» is not primary or secondary`);
				ok = false;
			}
			if (!text(source)) { problems.push(`${where}: source is not a non-empty string`); ok = false; }
			if (!text(date)) { problems.push(`${where}: date is not a non-empty string`); ok = false; }
			if (note !== undefined && !text(note)) {
				problems.push(`${where}: note is not a non-empty string`);
				ok = false;
			}
			if (ok) {
				rows.push({
					model: model as string,
					benchmark: benchmark as string,
					value: value as string,
					...(spread !== undefined ? { spread: spread as string } : {}),
					...(rank !== undefined ? { rank: rank as number } : {}),
					kind: kind as CouncilOrientationKind,
					...(priority !== undefined ? { priority: priority as CouncilOrientationPriority } : {}),
					source: source as string,
					date: date as string,
					...(note !== undefined ? { note: note as string } : {}),
				});
			}
		});
	}

	if (problems.length > 0) {
		return { problems };
	}
	return {
		orientations: {
			version: raw['version'] as number,
			asOf: raw['asOf'] as string,
			caution: raw['caution'] as string,
			conclusion: raw['conclusion'] as string,
			benchmarks,
			rows,
		},
		problems,
	};
}

function kindLabel(row: CouncilOrientationRow): string {
	if (row.kind === 'vendor') {
		return 'вендорская цифра';
	}
	if (row.kind === 'disputed') {
		return 'спорная запись';
	}
	return row.priority === 'primary' ? 'независимо (основной ориентир)' : 'независимо';
}

/** Renders the shared table as Markdown, Russian on screen, ready for a prompt or the council report. */
export function formatCouncilOrientations(orientations: CouncilOrientations): string {
	const lines = [
		`Ориентиры моделей из общего набора (данные на ${orientations.asOf}).`,
		orientations.caution,
		'',
		'| Модель | Бенчмарк | Результат | Место | Вид | Источник и дата | Примечание |',
		'|---|---|---|---|---|---|---|',
	];
	for (const row of orientations.rows) {
		const benchmark = orientations.benchmarks[row.benchmark] ?? row.benchmark;
		const value = row.spread !== undefined ? `${row.value} ± ${row.spread}` : row.value;
		const rank = row.rank !== undefined ? `#${row.rank}` : '—';
		lines.push(`| ${row.model} | ${benchmark} | ${value} | ${rank} | ${kindLabel(row)} | ${row.source}, ${row.date} | ${row.note ?? '—'} |`);
	}
	lines.push('', `Итог: ${orientations.conclusion}`);
	return lines.join('\n');
}
