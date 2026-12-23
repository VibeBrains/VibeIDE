/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the License. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Классы достоверности записи памяти.
 *
 * WHY классы, а не одно число доверия: «проверено», «мне сказали» и «я предполагаю» выглядят в памяти
 * одинаково, и агент опирается на слух так же, как на проверенный факт. Класс говорит, чем запись является
 * по происхождению, а не насколько она «похожа на правду».
 *
 * Два правила, которые здесь не нарушаются никогда:
 *   1. Результат внешнего движка памяти не получает класс «проверенный факт» автоматически —
 *      его ставит только детерминированная проверка с указанными источниками.
 *   2. Степень доверия направляет запись на проверку, но не даёт права на действие. Право даёт класс.
 *
 * Поставщик классов переключаемый: VibeMemory — первый, с таким же контрактом подключается любая другая
 * память. Пользовательские строки — по-русски.
 */

export type MemoryTrustClass = 'verified-fact' | 'reported-fact' | 'hypothesis' | 'approved-decision' | 'observation';

/** Порядок для показа: от надёжного к предположению. */
export const MEMORY_TRUST_CLASSES: readonly MemoryTrustClass[] = ['verified-fact', 'approved-decision', 'observation', 'reported-fact', 'hypothesis'];

export function memoryTrustClassLabel(clazz: MemoryTrustClass): string {
	switch (clazz) {
		case 'verified-fact': return 'Проверенный факт';
		case 'approved-decision': return 'Утверждённое решение';
		case 'observation': return 'Наблюдение';
		case 'reported-fact': return 'Сообщённый факт';
		case 'hypothesis': return 'Гипотеза';
	}
}

/** Что известно о происхождении записи. Отсутствующее поле — «неизвестно», а не «нет». */
export interface MemoryTrustEvidence {
	/** Детерминированная проверка пройдена (тест, замер, сверка с первоисточником без модели). */
	readonly deterministicCheckPassed?: boolean;
	/** Сколько источников с цитатой подтверждают запись. */
	readonly citedSources?: number;
	/** Сколько независимых подтверждений и сколько противоречий. */
	readonly confirmations?: number;
	readonly contradictions?: number;
	/** Решение утверждено человеком явно. */
	readonly humanApproved?: boolean;
}

/** Пороги классов — в одном месте: поменять правило можно, не ища его по коду. */
export const MEMORY_TRUST_RULES = {
	/** Столько цитат-источников нужно для «наблюдения» и для «проверенного факта». */
	minCitedSources: 1,
	/** Столько независимых подтверждений нужно, чтобы сообщение с источником стало наблюдением. */
	minConfirmationsForObservation: 2,
} as const;

export interface MemoryTrustVerdict {
	readonly class: MemoryTrustClass;
	/** По-русски, для экрана и журнала: почему запись получила этот класс. */
	readonly reason: string;
}

export interface MemoryTrustProvider<TRecord = MemoryTrustEvidence> {
	/** Идентификатор поставщика: `builtin`, `vibememory` — или свой у другой памяти. */
	readonly id: string;
	classify(record: TRecord): MemoryTrustVerdict;
}

function classifyEvidence(evidence: MemoryTrustEvidence): MemoryTrustVerdict {
	if (evidence.humanApproved === true) {
		return { class: 'approved-decision', reason: 'Решение утверждено человеком.' };
	}
	const sources = evidence.citedSources ?? 0;
	if (evidence.deterministicCheckPassed === true && sources >= MEMORY_TRUST_RULES.minCitedSources) {
		return { class: 'verified-fact', reason: 'Пройдена детерминированная проверка, источник указан.' };
	}
	const confirmations = evidence.confirmations ?? 0;
	const contradictions = evidence.contradictions ?? 0;
	if (sources >= MEMORY_TRUST_RULES.minCitedSources && confirmations >= MEMORY_TRUST_RULES.minConfirmationsForObservation && contradictions < confirmations) {
		return { class: 'observation', reason: `Есть источник и ${confirmations} подтверждения; противоречий меньше.` };
	}
	if (sources >= MEMORY_TRUST_RULES.minCitedSources && contradictions <= confirmations) {
		return { class: 'reported-fact', reason: 'Источник указан, независимой проверки не было.' };
	}
	if (contradictions > confirmations) {
		return { class: 'hypothesis', reason: 'Противоречий больше, чем подтверждений.' };
	}
	return { class: 'hypothesis', reason: 'Нет источника и проверки — предположение.' };
}

/** Встроенный поставщик: судит только по тому, что известно о происхождении записи. */
export const builtinMemoryTrustProvider: MemoryTrustProvider<MemoryTrustEvidence> = {
	id: 'builtin',
	classify: classifyEvidence,
};

/** Поля записи VibeMemory, по которым судит её поставщик. */
export interface VibeMemoryRecordFields {
	readonly trust?: 'trusted' | 'unverified' | 'untrusted' | string;
	readonly status?: 'active' | 'stale' | string;
	readonly security?: 'active' | 'quarantined' | string;
	/** Доказательства происхождения, если они известны; по одним полям VibeMemory «проверенным» запись не станет. */
	readonly evidence?: MemoryTrustEvidence;
}

/**
 * VibeMemory как поставщик классов.
 *
 * `trusted` у VibeMemory — это уровень доверия по умолчанию к всего лишь записанному, а не результат проверки:
 * такая запись остаётся «сообщённым фактом». Повышает класс только явное доказательство в `evidence`.
 */
export const vibeMemoryTrustProvider: MemoryTrustProvider<VibeMemoryRecordFields> = {
	id: 'vibememory',
	classify(record: VibeMemoryRecordFields): MemoryTrustVerdict {
		if (record.security === 'quarantined' || record.trust === 'untrusted') {
			return { class: 'hypothesis', reason: 'Запись не принята в оборот: карантин или недоверенный источник.' };
		}
		if (record.trust === 'unverified') {
			return { class: 'reported-fact', reason: 'Источник записи не проверен.' };
		}
		// Запись без сведений о происхождении — всё равно чьё-то сообщение, а не предположение
		const evidence = record.evidence ?? {};
		const hasEvidence = (Object.keys(evidence) as (keyof MemoryTrustEvidence)[]).some(key => evidence[key] !== undefined);
		const verdict = hasEvidence ? classifyEvidence(evidence) : { class: 'reported-fact' as const, reason: 'Записано без указания источника.' };
		if (record.status === 'stale') {
			return { class: verdict.class, reason: `${verdict.reason} Запись помечена устаревшей.` };
		}
		return verdict;
	},
};

/** Реестр поставщиков: один активный, остальные доступны по идентификатору. */
export class MemoryTrustRegistry {
	private readonly _providers = new Map<string, MemoryTrustProvider<any>>();
	private _activeId: string;

	constructor(initial: MemoryTrustProvider<any> = builtinMemoryTrustProvider) {
		this._providers.set(initial.id, initial);
		this._activeId = initial.id;
	}

	register<T>(provider: MemoryTrustProvider<T>): void {
		this._providers.set(provider.id, provider);
	}

	/** Сменить активного поставщика; незнакомый идентификатор не меняет ничего. */
	use(id: string): boolean {
		if (!this._providers.has(id)) {
			return false;
		}
		this._activeId = id;
		return true;
	}

	get active(): MemoryTrustProvider<any> {
		return this._providers.get(this._activeId)!;
	}

	get ids(): readonly string[] {
		return [...this._providers.keys()];
	}
}

/**
 * Может ли запись быть основанием необратимого действия.
 *
 * Второе правило модуля в коде: «сообщённое», «наблюдение» и «гипотеза» — повод проверить, а не повод действовать.
 */
export function canGroundIrreversibleAction(clazz: MemoryTrustClass): boolean {
	return clazz === 'verified-fact' || clazz === 'approved-decision';
}
