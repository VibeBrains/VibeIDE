/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { PipelineStepOutcome, VibePipelineStep, VibePipelineTransition } from './vibePipelineFile.js';

/**
 * Переходы между шагами пайплайна: граф, выбор перехода, счётчики и потолок посещений.
 *
 * Шаг объявляет `to` — условия естественным языком и цели. После успешного шага (в том числе
 * пропущенного гейтом каскада) один вызов судьи отвечает по строке на каждое условие, и первый
 * по порядку переход с «да», у которого не исчерпан `max`, ведёт выполнение на свою цель.
 *
 * Правила общие для VibeIDE и VibeIDEA (`.vibe/pipelines.json` один на оба продукта):
 * - цель — номер шага с 1 или `id` шага; цель обязана существовать;
 * - `max` — сколько раз переход сработает за прогон, по умолчанию 1;
 * - переход назад (цель раньше текущего шага) или на самого себя — только с явным `max`;
 * - общий потолок — 40 посещений шагов за прогон; исчерпан — переходы не срабатывают, идём линейно;
 * - пропущенные переходом вперёд шаги получают статус «пропущен» с причиной «переход» и считаются
 *   выполненными для последующих шагов и итога.
 *
 * Файл чистый: без ввода-вывода, времени и глобального состояния.
 */

/** Общий потолок посещений шагов за прогон. */
export const MAX_TOTAL_STEP_VISITS = 40;

/** Сколько раз переход срабатывает за прогон, когда `max` не указан. */
export const DEFAULT_TRANSITION_MAX = 1;

/** Переход до разрешения `id`: `step` — номер шага с 1 или `id` шага. */
export interface RawPipelineTransition {
	readonly step: number | string;
	readonly when: string;
	readonly max?: number;
}

/** Шаг, каким его разобрал `parseStep`: `id` уже строка, цели `to` ещё не разрешены. */
export interface TransitionGraphStep {
	readonly id?: string;
	readonly to?: readonly RawPipelineTransition[];
}

export type TransitionGraphResolution =
	| { readonly ok: true; readonly transitions: readonly (readonly VibePipelineTransition[] | undefined)[] }
	| { readonly ok: false; readonly reason: string };

/** Нужен ли переходу явный `max`: цель раньше текущего шага или это тот же шаг. */
export function requiresExplicitMax(fromIndex: number, toIndex: number): boolean {
	return toIndex <= fromIndex;
}

/**
 * Проверка графа переходов и разрешение id в номера шагов.
 *
 * Опечатка в цели или дубль `id` — ошибка пайплайна на загрузке, а не поле, молча отброшенное:
 * переход в ниоткуда или в чужой шаг менял бы прогон без единого слова.
 */
export function resolveTransitionGraph(steps: readonly TransitionGraphStep[]): TransitionGraphResolution {
	const byId = new Map<string, number>();
	for (let index = 0; index < steps.length; index++) {
		const id = steps[index].id;
		if (id === undefined) {
			continue;
		}
		const previous = byId.get(id);
		if (previous !== undefined) {
			return { ok: false, reason: `id «${id}» у шагов ${previous + 1} и ${index + 1} — id должен быть уникальным` };
		}
		byId.set(id, index);
	}
	const transitions: (readonly VibePipelineTransition[] | undefined)[] = new Array(steps.length).fill(undefined);
	for (let index = 0; index < steps.length; index++) {
		const raw = steps[index].to;
		if (raw === undefined || raw.length === 0) {
			continue;
		}
		const resolved: VibePipelineTransition[] = [];
		for (let k = 0; k < raw.length; k++) {
			const transition = raw[k];
			const where = `шаг ${index + 1}, переход ${k + 1}`;
			const when = transition.when.trim();
			if (when.length === 0) {
				return { ok: false, reason: `${where}: пустое условие when` };
			}
			if (transition.max !== undefined && (!Number.isInteger(transition.max) || transition.max < 1)) {
				return { ok: false, reason: `${where}: max должен быть целым числом не меньше 1` };
			}
			let targetIndex: number;
			if (typeof transition.step === 'number') {
				if (!Number.isInteger(transition.step) || transition.step < 1 || transition.step > steps.length) {
					return { ok: false, reason: `${where}: цель ${transition.step} вне диапазона шагов 1..${steps.length}` };
				}
				targetIndex = transition.step - 1;
			} else {
				const found = byId.get(transition.step);
				if (found === undefined) {
					return { ok: false, reason: `${where}: шага с id «${transition.step}» нет` };
				}
				targetIndex = found;
			}
			if (requiresExplicitMax(index, targetIndex) && transition.max === undefined) {
				return { ok: false, reason: `${where}: ${targetIndex === index ? 'переход на самого себя требует явного max' : 'переход назад требует явного max'}` };
			}
			resolved.push({
				step: targetIndex + 1,
				when,
				...(transition.max !== undefined ? { max: transition.max } : {}),
			});
		}
		transitions[index] = resolved;
	}
	return { ok: true, transitions };
}

/** Выбранный переход: сработал и куда ведёт. */
export interface TransitionChoice {
	/** Номер шага, откуда идёт переход, с 1. */
	readonly from: number;
	/** Номер шага, куда идёт переход, с 1. */
	readonly to: number;
	readonly fromIndex: number;
	readonly toIndex: number;
	/** Номер перехода в `to` шага, от 0. */
	readonly transitionIndex: number;
	readonly when: string;
	readonly max: number;
	/** Номер срабатывания этого перехода за прогон, с 1. */
	readonly ordinal: number;
}

/**
 * Счётчики прогона: сколько раз посещён каждый шаг и сколько раз сработал каждый переход.
 *
 * Посещение — приход курсора прогона к шагу; шаги, перепрыгнутые переходом вперёд, не посещаются.
 * Потолок общий на прогон: после `MAX_TOTAL_STEP_VISITS` переходы не срабатывают.
 */
export class PipelineFlow {
	private readonly _visits: number[];
	private readonly _fired = new Map<string, number>();
	private _totalVisits = 0;
	private _transitionsFired = 0;

	constructor(readonly stepCount: number) {
		this._visits = new Array<number>(Math.max(0, stepCount)).fill(0);
	}

	/** Отметить посещение шага. */
	visit(index: number): void {
		if (index < 0 || index >= this.stepCount) {
			return;
		}
		this._visits[index]++;
		this._totalVisits++;
	}

	get totalVisits(): number {
		return this._totalVisits;
	}

	get transitionsFired(): number {
		return this._transitionsFired;
	}

	/** Исчерпан общий потолок посещений — переходы больше не срабатывают. */
	get capReached(): boolean {
		return this._totalVisits >= MAX_TOTAL_STEP_VISITS;
	}

	/** Был ли какой-то шаг посещён больше одного раза. */
	get hasRevisits(): boolean {
		return this._visits.some(count => count > 1);
	}

	visitsOf(index: number): number {
		return this._visits[index] ?? 0;
	}

	/** Число посещений по шагам, от первого к последнему — как оно пишется в журнал. */
	visitCounts(): readonly number[] {
		return [...this._visits];
	}

	/** Сколько раз переход `transitionIndex` шага `stepIndex` уже сработал. */
	firedCount(stepIndex: number, transitionIndex: number): number {
		return this._fired.get(`${stepIndex}:${transitionIndex}`) ?? 0;
	}

	/** Записать срабатывание перехода; возвращает номер срабатывания, с 1. */
	fire(stepIndex: number, transitionIndex: number): number {
		const key = `${stepIndex}:${transitionIndex}`;
		const count = (this._fired.get(key) ?? 0) + 1;
		this._fired.set(key, count);
		this._transitionsFired++;
		return count;
	}
}

/**
 * Первый по порядку переход с «да», у которого не исчерпан `max` и не исчерпан общий потолок.
 *
 * `verdicts` — ответ судьи по условиям в порядке `to`; отсутствующий вердикт — «нет». Счётчики
 * не меняются: срабатывание пишется `flow.fire` после выбора, чтобы выбор оставался проверяемым.
 */
export function chooseTransition(
	step: Pick<VibePipelineStep, 'to'>,
	stepIndex: number,
	verdicts: readonly boolean[],
	flow: PipelineFlow,
): TransitionChoice | undefined {
	const transitions = step.to;
	if (!transitions || transitions.length === 0 || flow.capReached) {
		return undefined;
	}
	for (let index = 0; index < transitions.length; index++) {
		if (verdicts[index] !== true) {
			continue;
		}
		const transition = transitions[index];
		const max = transition.max ?? DEFAULT_TRANSITION_MAX;
		if (flow.firedCount(stepIndex, index) >= max) {
			continue;
		}
		const toIndex = transition.step - 1;
		if (toIndex < 0 || toIndex >= flow.stepCount) {
			continue;
		}
		return {
			from: stepIndex + 1,
			to: transition.step,
			fromIndex: stepIndex,
			toIndex,
			transitionIndex: index,
			when: transition.when,
			max,
			ordinal: flow.firedCount(stepIndex, index) + 1,
		};
	}
	return undefined;
}

/** Переходы проверяются только после успешного шага — в том числе пропущенного гейтом каскада. */
export function transitionAllowedAfter(outcome: PipelineStepOutcome): boolean {
	return outcome.status === 'success' || outcome.skippedByGate === true;
}

/** Индексы шагов между текущим и целевым, которые перепрыгивает переход вперёд. */
export function skippedStepIndices(fromIndex: number, toIndex: number, stepCount: number): number[] {
	const out: number[] = [];
	if (toIndex <= fromIndex) {
		return out;
	}
	for (let index = fromIndex + 1; index < toIndex && index < stepCount; index++) {
		out.push(index);
	}
	return out;
}

/** Итог шага, пропущенного переходом вперёд: «пропущен» с причиной «переход», считается выполненным. */
export function skippedByTransitionOutcome(step: Pick<VibePipelineStep, 'role'>, index: number, fromStep: number, toStep: number): PipelineStepOutcome {
	return {
		role: step.role,
		step: index + 1,
		status: 'skipped',
		summary: `Пропущен: переход шага ${fromStep} к шагу ${toStep}`,
		artifacts: [],
		skippedByTransition: true,
	};
}

/**
 * Весь пайплайн пройден: у каждого шага есть итог и каждый итог — сделанная работа
 * (успех, пропуск гейтом или переходом). Повторные посещения шагов не мешают итогу.
 */
export function allStepsDone(outcomes: readonly PipelineStepOutcome[], stepCount: number): boolean {
	if (outcomes.length === 0 || stepCount <= 0) {
		return false;
	}
	const done = new Set<number>();
	for (const outcome of outcomes) {
		if (!(outcome.status === 'success' || outcome.skippedByGate === true || outcome.skippedByTransition === true)) {
			return false;
		}
		done.add(outcome.step);
	}
	return done.size === stepCount;
}
