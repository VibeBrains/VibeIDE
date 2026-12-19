/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	allStepsDone,
	chooseTransition,
	DEFAULT_TRANSITION_MAX,
	MAX_TOTAL_STEP_VISITS,
	PipelineFlow,
	requiresExplicitMax,
	resolveTransitionGraph,
	skippedByTransitionOutcome,
	skippedStepIndices,
	transitionAllowedAfter,
} from '../../common/pipeline/pipelineFlow.js';
import { PipelineStepOutcome, shouldRunStep, stepCountsAsDone } from '../../common/pipeline/vibePipelineFile.js';

const outcome = (step: number, over: Partial<PipelineStepOutcome> = {}): PipelineStepOutcome => ({
	role: 'coder', step, status: 'success', summary: `шаг ${step}`, artifacts: [], ...over,
});

/**
 * Переходы между шагами: граф, выбор перехода, счётчики и потолок посещений.
 *
 * Один и тот же `.vibe/pipelines.json` читают оба продукта, поэтому правила обязаны быть
 * однозначными: цель вне диапазона и переход назад без `max` — отказ загрузки, а не догадка.
 */
suite('pipelineFlow — переходы шагов', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('цель по id разрешается в номер, условие обрезается, max сохраняется', () => {
		const graph = resolveTransitionGraph([
			{ id: 'review', to: [{ step: 'fix', when: ' есть замечания ', max: 2 }] },
			{ id: 'fix' },
		]);
		assert.deepStrictEqual(graph, { ok: true, transitions: [[{ step: 2, when: 'есть замечания', max: 2 }], undefined] });
	});

	test('цель вне диапазона, неизвестный id и дубль id — отказ загрузки с причиной', () => {
		const reasons = [
			resolveTransitionGraph([{ to: [{ step: 3, when: 'да' }] }]),
			resolveTransitionGraph([{ to: [{ step: 'нет-такого', when: 'да' }] }]),
			resolveTransitionGraph([{ id: 'шаг', to: [] }, { id: 'шаг' }]),
			resolveTransitionGraph([{ to: [{ step: 1.5, when: 'да' }] }]),
		].map(result => result.ok ? 'ok' : result.reason);
		assert.deepStrictEqual(reasons, [
			'шаг 1, переход 1: цель 3 вне диапазона шагов 1..1',
			'шаг 1, переход 1: шага с id «нет-такого» нет',
			'id «шаг» у шагов 1 и 2 — id должен быть уникальным',
			'шаг 1, переход 1: цель 1.5 вне диапазона шагов 1..1',
		]);
	});

	test('переход назад и на самого себя — только с явным max', () => {
		const back = resolveTransitionGraph([{ to: [] }, { to: [{ step: 1, when: 'ещё раз' }] }]);
		const self = resolveTransitionGraph([{ to: [{ step: 1, when: 'ещё раз' }] }]);
		const allowed = resolveTransitionGraph([{ to: [] }, { to: [{ step: 1, when: 'ещё раз', max: 2 }] }]);
		assert.deepStrictEqual({
			back: back.ok ? 'ok' : back.reason,
			self: self.ok ? 'ok' : self.reason,
			allowed: allowed.ok ? allowed.transitions : 'отказ',
			needsExplicit: [requiresExplicitMax(1, 0), requiresExplicitMax(0, 0), requiresExplicitMax(0, 1)],
			defaultMax: DEFAULT_TRANSITION_MAX,
		}, {
			back: 'шаг 2, переход 1: переход назад требует явного max',
			self: 'шаг 1, переход 1: переход на самого себя требует явного max',
			allowed: [undefined, [{ step: 1, when: 'ещё раз', max: 2 }]],
			needsExplicit: [true, true, false],
			defaultMax: 1,
		});
	});

	test('пустое условие и max меньше единицы или не целый — отказ загрузки', () => {
		const reasons = [
			resolveTransitionGraph([{ to: [{ step: 1, when: '   ', max: 1 }] }]),
			resolveTransitionGraph([{ to: [{ step: 1, when: 'да', max: 0 }] }]),
			resolveTransitionGraph([{ to: [{ step: 1, when: 'да', max: 1.5 }] }]),
		].map(result => result.ok ? 'ok' : result.reason);
		assert.deepStrictEqual(reasons, [
			'шаг 1, переход 1: пустое условие when',
			'шаг 1, переход 1: max должен быть целым числом не меньше 1',
			'шаг 1, переход 1: max должен быть целым числом не меньше 1',
		]);
	});

	test('пустой массив to разрешён и ничего не значит', () => {
		const graph = resolveTransitionGraph([{ to: [] }]);
		const flow = new PipelineFlow(1);
		assert.deepStrictEqual({
			graph: graph.ok ? graph.transitions : undefined,
			choice: chooseTransition({ to: [] }, 0, [true], flow),
		}, { graph: [undefined], choice: undefined });
	});

	test('срабатывает первый по порядку переход с «да», у которого не исчерпан max', () => {
		const step = { to: [{ step: 2, when: 'первое', max: 1 }, { step: 3, when: 'второе' }, { step: 2, when: 'третье' }] };
		const flow = new PipelineFlow(3);
		flow.visit(0);
		const first = chooseTransition(step, 0, [true, true, true], flow);
		assert.deepStrictEqual(first && { to: first.to, when: first.when, ordinal: first.ordinal }, { to: 2, when: 'первое', ordinal: 1 });
		flow.fire(first!.fromIndex, first!.transitionIndex);
		const second = chooseTransition(step, 0, [true, true, true], flow);
		assert.deepStrictEqual(second && { to: second.to, when: second.when, ordinal: second.ordinal }, { to: 3, when: 'второе', ordinal: 1 });
		flow.fire(second!.fromIndex, second!.transitionIndex);
		const third = chooseTransition(step, 0, [true, true, true], flow);
		assert.deepStrictEqual(third && { to: third.to, when: third.when, ordinal: third.ordinal }, { to: 2, when: 'третье', ordinal: 1 });
	});

	test('номер срабатывания растёт, исчерпанный max пропускает переход', () => {
		const step = { to: [{ step: 2, when: 'к первому', max: 2 }, { step: 2, when: 'ко второму' }] };
		const flow = new PipelineFlow(2);
		flow.visit(0);
		const ordinals: number[] = [];
		const chosen: string[] = [];
		for (let i = 0; i < 3; i++) {
			const choice = chooseTransition(step, 0, [true, true], flow);
			if (!choice) {
				break;
			}
			chosen.push(choice.when);
			ordinals.push(flow.fire(choice.fromIndex, choice.transitionIndex));
		}
		assert.deepStrictEqual({ chosen, ordinals, fired: flow.transitionsFired }, {
			chosen: ['к первому', 'к первому', 'ко второму'],
			ordinals: [1, 2, 1],
			fired: 3,
		});
	});

	test('«нет» и отсутствие вердикта — перехода нет', () => {
		const step = { to: [{ step: 2, when: 'раз' }, { step: 2, when: 'два' }] };
		const flow = new PipelineFlow(2);
		assert.deepStrictEqual({
			no: chooseTransition(step, 0, [false, false], flow),
			short: chooseTransition(step, 0, [], flow),
			partial: chooseTransition(step, 0, [false, true], flow)?.when,
		}, { no: undefined, short: undefined, partial: 'два' });
	});

	test('общий потолок 40 посещений: исчерпан — переходы больше не срабатывают', () => {
		const step = { to: [{ step: 2, when: 'дальше', max: 50 }] };
		const flow = new PipelineFlow(2);
		for (let i = 0; i < MAX_TOTAL_STEP_VISITS - 1; i++) {
			flow.visit(0);
		}
		const beforeCap = { cap: flow.capReached, visited: flow.totalVisits };
		const choice = chooseTransition(step, 0, [true], flow);
		flow.fire(choice!.fromIndex, choice!.transitionIndex);
		flow.visit(1);
		assert.deepStrictEqual({
			beforeCap,
			fired: choice?.to,
			afterCap: flow.capReached,
			visited: flow.totalVisits,
			atCap: chooseTransition(step, 0, [true], flow),
			ceiling: MAX_TOTAL_STEP_VISITS,
		}, {
			beforeCap: { cap: false, visited: 39 },
			fired: 2,
			afterCap: true,
			visited: 40,
			atCap: undefined,
			ceiling: 40,
		});
	});

	test('посещения считаются по шагам, повторный визит виден', () => {
		const flow = new PipelineFlow(3);
		[0, 1, 1, 2].forEach(index => flow.visit(index));
		flow.visit(7);
		assert.deepStrictEqual({
			visits: flow.visitCounts(),
			ofSecond: flow.visitsOf(1),
			total: flow.totalVisits,
			revisits: flow.hasRevisits,
		}, { visits: [1, 2, 1], ofSecond: 2, total: 4, revisits: true });
	});

	test('переход вперёд перепрыгивает промежуточные шаги, назад — никого', () => {
		assert.deepStrictEqual({
			forward: skippedStepIndices(0, 3, 4),
			adjacent: skippedStepIndices(0, 1, 4),
			backward: skippedStepIndices(2, 1, 4),
			self: skippedStepIndices(1, 1, 4),
		}, { forward: [1, 2], adjacent: [], backward: [], self: [] });
	});

	test('шаг, пропущенный переходом вперёд: статус «пропущен», причина «переход», считается выполненным', () => {
		const skipped = skippedByTransitionOutcome({ role: 'qa' }, 1, 1, 4);
		assert.deepStrictEqual({
			outcome: skipped,
			countsAsDone: stepCountsAsDone(skipped),
			nextStepRuns: shouldRunStep({ role: 'code-reviewer', task: 'проверь' }, [skipped]),
		}, {
			outcome: { role: 'qa', step: 2, status: 'skipped', summary: 'Пропущен: переход шага 1 к шагу 4', artifacts: [], skippedByTransition: true },
			countsAsDone: true,
			nextStepRuns: true,
		});
	});

	test('allStepsDone: пропуск переходом — сделанная работа, провал и неполный набор — нет', () => {
		const skipped = skippedByTransitionOutcome({ role: 'qa' }, 1, 1, 3);
		assert.deepStrictEqual({
			withSkip: allStepsDone([outcome(1), skipped, outcome(3)], 3),
			withFailed: allStepsDone([outcome(1), outcome(2, { status: 'failed' }), outcome(3)], 3),
			missing: allStepsDone([outcome(1), outcome(2)], 3),
			revisited: allStepsDone([outcome(1), outcome(2), outcome(1), outcome(2), outcome(3)], 3),
			empty: allStepsDone([], 3),
		}, { withSkip: true, withFailed: false, missing: false, revisited: true, empty: false });
	});

	test('переходы проверяются после успеха и пропуска гейтом, но не после провала, остановки и пропуска', () => {
		assert.deepStrictEqual({
			success: transitionAllowedAfter(outcome(1)),
			gate: transitionAllowedAfter(outcome(1, { status: 'skipped', skippedByGate: true })),
			failed: transitionAllowedAfter(outcome(1, { status: 'failed' })),
			stopped: transitionAllowedAfter(outcome(1, { status: 'stopped' })),
			skippedAfterFailure: transitionAllowedAfter(outcome(1, { status: 'skipped' })),
			skippedByTransition: transitionAllowedAfter(outcome(1, { status: 'skipped', skippedByTransition: true })),
		}, { success: true, gate: true, failed: false, stopped: false, skippedAfterFailure: false, skippedByTransition: false });
	});
});
