/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the License.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Неявная обратная связь: человек ничего не писал, но перезапустил шаг, сменил модель на зависшем ходе
 * или остановил всё сразу. Каждое такое действие — сбой, который иначе нигде не учтён
 *
 * Модуль чистый: считает по записям, сериализация — одна JSON-строка
 */

export const IMPLICIT_FEEDBACK_KINDS = ['step-retry', 'model-switch-on-stall', 'emergency-stop'] as const;
export type ImplicitFeedbackKind = typeof IMPLICIT_FEEDBACK_KINDS[number];

export type ImplicitFeedbackTally = {
	readonly kind: ImplicitFeedbackKind;
	/** Сколько раз произошло */
	readonly count: number;
	/** Сумма шагов до того по всем случаям: среднее говорит, рано или поздно случился сбой */
	readonly toolSteps: number;
};

export type ImplicitFeedbackTotals = {
	readonly tallies: readonly ImplicitFeedbackTally[];
};

export const EMPTY_IMPLICIT_FEEDBACK: ImplicitFeedbackTotals = { tallies: [] };

/** Заголовок для отчёта */
export function implicitFeedbackLabel(kind: ImplicitFeedbackKind): string {
	switch (kind) {
		case 'step-retry': return 'Перезапуск шага';
		case 'model-switch-on-stall': return 'Смена модели на зависшем ходе';
		case 'emergency-stop': return 'Экстренная остановка';
	}
}

export function isImplicitFeedbackKind(value: unknown): value is ImplicitFeedbackKind {
	return typeof value === 'string' && (IMPLICIT_FEEDBACK_KINDS as readonly string[]).includes(value);
}

export function noteImplicitFeedback(totals: ImplicitFeedbackTotals, kind: ImplicitFeedbackKind, toolSteps: number): ImplicitFeedbackTotals {
	const known = IMPLICIT_FEEDBACK_KINDS.includes(kind) ? kind : 'step-retry';
	const steps = Number.isFinite(toolSteps) && toolSteps >= 0 ? toolSteps : 0;
	const present = totals.tallies.find(t => t.kind === known);
	const tally: ImplicitFeedbackTally = present
		? { kind: known, count: present.count + 1, toolSteps: present.toolSteps + steps }
		: { kind: known, count: 1, toolSteps: steps };
	return { tallies: [...totals.tallies.filter(t => t.kind !== known), tally] };
}

export function serializeImplicitFeedback(totals: ImplicitFeedbackTotals): string {
	return JSON.stringify({ version: 1, tallies: totals.tallies });
}

export function deserializeImplicitFeedback(raw: unknown): ImplicitFeedbackTotals {
	if (!raw || typeof raw !== 'object') { return EMPTY_IMPLICIT_FEEDBACK; }
	const tallies = (raw as { tallies?: unknown }).tallies;
	if (!Array.isArray(tallies)) { return EMPTY_IMPLICIT_FEEDBACK; }
	const kept = tallies.flatMap(t => {
		const kind = (t as { kind?: unknown })?.kind;
		const count = (t as { count?: unknown })?.count;
		const toolSteps = (t as { toolSteps?: unknown })?.toolSteps;
		return isImplicitFeedbackKind(kind) && typeof count === 'number' && typeof toolSteps === 'number'
			? [{ kind, count, toolSteps }]
			: [];
	});
	return { tallies: kept };
}
