/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { compactPipelineRunJournal, parsePipelineRunJournal, pipelineShapeOf, PipelineRunRecord, resumableRunOf, REVIEW_ANSWER_MAX_CHARS, reviewFindingsOf, runHadTransitions, serializePipelineRun } from '../../common/pipeline/pipelineRunJournal.js';
import { PipelineStepOutcome, VibePipeline } from '../../common/pipeline/vibePipelineFile.js';

/** An interrupted pipeline run continues from its unfinished steps — the numbers AND the outcomes of the finished ones are kept */
suite('pipeline run journal', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const pipeline: Pick<VibePipeline, 'id' | 'steps'> = {
		id: 'feature',
		steps: [{ role: 'planner', task: 'план' }, { role: 'frontend', task: 'экран', wave: 'build' }, { role: 'backend', task: 'api', wave: 'build' }, { role: 'qa', task: 'тесты', wave: 'build' }, { role: 'code-reviewer', task: 'ревью' }],
	};
	const outcome = (step: number, status: PipelineStepOutcome['status'] = 'success'): PipelineStepOutcome => ({ role: pipeline.steps[step - 1].role, step, status, summary: `шаг ${step}`, artifacts: [`f${step}.ts`] });
	const run = (extra: Partial<PipelineRunRecord>): PipelineRunRecord => ({
		runId: 'r1', pipelineId: 'feature', shape: pipelineShapeOf(pipeline), totalSteps: 5, status: 'stopped', epoch: 'old',
		startedAt: 1_000, heartbeatAt: 1_000, outcomes: [outcome(1), outcome(2), outcome(3, 'stopped'), outcome(4)], ...extra,
	});
	const now = 1_000_000;
	const stale = 90_000;

	test('the last line of a run wins, a torn line is skipped', () => {
		const text = serializePipelineRun(run({ status: 'running' })) + '{"runId": "torn' + '\n' + serializePipelineRun(run({ status: 'failed' }));
		assert.deepStrictEqual(parsePipelineRunJournal(text).map(r => r.status), ['failed']);
	});

	test('a run stopped mid-wave continues from its first unfinished step, finished wave members are kept', () => {
		const resumable = resumableRunOf([run({})], pipeline, 'now', now, stale);
		assert.deepStrictEqual(resumable && { from: resumable.fromStep, done: [...resumable.done].sort(), reason: resumable.reason }, { from: 2, done: [0, 1, 3], reason: 'stopped' });
	});

	test('which runs may be continued', () => {
		const cases: Array<[string, PipelineRunRecord[], Pick<VibePipeline, 'id' | 'steps'>]> = [
			['failed', [run({ status: 'failed' })], pipeline],
			['window closed', [run({ status: 'running', epoch: 'old', heartbeatAt: now - stale - 1 })], pipeline],
			['still running in another window', [run({ status: 'running', epoch: 'old', heartbeatAt: now - 1_000 })], pipeline],
			['running in this window', [run({ status: 'running', epoch: 'now', heartbeatAt: 0 })], pipeline],
			['completed', [run({ status: 'completed' })], pipeline],
			['nothing finished', [run({ outcomes: [outcome(1, 'failed')] })], pipeline],
			['steps changed since', [run({})], { id: 'feature', steps: [...pipeline.steps.slice(0, 4), { role: 'critic', task: 'ревью' }] }],
			['a newer run finished', [run({}), run({ runId: 'r2', startedAt: 2_000, status: 'completed' })], pipeline],
		];
		assert.deepStrictEqual(
			cases.map(([name, records, p]) => [name, resumableRunOf(records, p, 'now', now, stale)?.reason ?? null]),
			[['failed', 'failed'], ['window closed', 'orphaned'], ['still running in another window', null], ['running in this window', null], ['completed', null], ['nothing finished', null], ['steps changed since', null], ['a newer run finished', null]],
		);
	});

	test('a step the gate skipped is not done: a resumed run starts from it, the accepted draft before it is kept', () => {
		const spared: PipelineStepOutcome = { ...outcome(2, 'skipped'), skippedByGate: true, artifacts: [] };
		const resumable = resumableRunOf([run({ status: 'failed', outcomes: [outcome(1), spared, outcome(3, 'failed')] })], pipeline, 'now', now, stale);
		assert.deepStrictEqual(resumable && { from: resumable.fromStep, done: [...resumable.done], reason: resumable.reason }, { from: 1, done: [0], reason: 'failed' });
	});

	test('the journal keeps the newest runs within the retention, and never drops a run under way', () => {
		const day = 24 * 60 * 60 * 1000;
		const records = [run({ runId: 'old', startedAt: now - 40 * day }), run({ runId: 'live', startedAt: now - 40 * day, status: 'running' }), run({ runId: 'a', startedAt: now - day }), run({ runId: 'b', startedAt: now })];
		assert.deepStrictEqual(compactPipelineRunJournal(records, now, 1, 30).map(r => r.runId), ['live', 'b']);
	});

	test('прогон с переходом, повторным посещением или повтором шага в итогах помечен как непродолжаемый', () => {
		assert.deepStrictEqual({
			linear: runHadTransitions(run({})),
			fired: runHadTransitions(run({ transitions: 1 })),
			noFired: runHadTransitions(run({ transitions: 0 })),
			revisit: runHadTransitions(run({ visits: [1, 2, 1, 1, 1] })),
			singleVisits: runHadTransitions(run({ visits: [1, 1, 1, 1, 1] })),
			duplicateOutcome: runHadTransitions(run({ outcomes: [outcome(1), outcome(1), outcome(3, 'stopped'), outcome(4)] })),
		}, {
			linear: false,
			fired: true,
			noFired: false,
			revisit: true,
			singleVisits: false,
			duplicateOutcome: true,
		});
	});

	test('прерванный прогон с переходом не продолжают с середины, линейный — продолжают как раньше', () => {
		const cases: Array<[string, Partial<PipelineRunRecord>]> = [
			['сработал переход', { transitions: 1, visits: [1, 1, 1, 1, 1] }],
			['шаг посещён дважды', { visits: [2, 1, 1, 1, 1] }],
			['шаг повторён в итогах', { outcomes: [outcome(1), outcome(1), outcome(3, 'stopped'), outcome(4)] }],
		];
		const refused = cases.map(([name, extra]) => [name, resumableRunOf([run({ status: 'failed', ...extra })], pipeline, 'now', now, stale)?.reason ?? null]);
		const linear = resumableRunOf([run({ status: 'failed' })], pipeline, 'now', now, stale);
		assert.deepStrictEqual({ refused, linear: linear && { from: linear.fromStep, reason: linear.reason } }, {
			refused: [['сработал переход', null], ['шаг посещён дважды', null], ['шаг повторён в итогах', null]],
			linear: { from: 2, reason: 'failed' },
		});
	});

	test('линейная запись журнала сериализуется прежними полями, а запись с переходами их сохраняет', () => {
		const linear = run({});
		const line = serializePipelineRun(linear);
		const transited = run({ transitions: 2, visits: [2, 2, 1, 1, 1] });
		const reparsed = parsePipelineRunJournal(serializePipelineRun(transited));
		assert.deepStrictEqual({
			hasTransitions: line.includes('"transitions"'),
			hasVisits: line.includes('"visits"'),
			parsedLinear: parsePipelineRunJournal(line),
			transited: reparsed.length === 1 ? { transitions: reparsed[0].transitions, visits: reparsed[0].visits } : null,
		}, {
			hasTransitions: false,
			hasVisits: false,
			parsedLinear: [linear],
			transited: { transitions: 2, visits: [2, 2, 1, 1, 1] },
		});
	});

	test('старая запись шага без поля находок читается', () => {
		const old = '{"runId":"old","pipelineId":"feature","shape":"code-reviewer","totalSteps":1,"status":"completed","epoch":"e","startedAt":1,"heartbeatAt":2,"outcomes":[{"role":"code-reviewer","step":1,"status":"success","summary":"замечаний нет","artifacts":[]}]}\n';
		const parsed = parsePipelineRunJournal(old);
		assert.strictEqual(parsed[0]?.outcomes[0].findings, undefined);
	});

	test('ответ роли-ревьюера прозой хранится обрезанным текстом', () => {
		const found = reviewFindingsOf('code-reviewer', '  Найдено: деление на ноль в src/a.ts  ');
		assert.deepStrictEqual(found, { role: 'code-reviewer', text: 'Найдено: деление на ноль в src/a.ts' });
	});

	test('распознанный вердикт попадает в запись шага', () => {
		const verdict = reviewFindingsOf('code-reviewer', 'ВЕРДИКТ: принято')?.verdict;
		assert.strictEqual(verdict, 'accepted');
	});

	test('ответ роли обрезается до 400 символов', () => {
		const text = reviewFindingsOf('code-reviewer', 'а'.repeat(REVIEW_ANSWER_MAX_CHARS + 100))?.text;
		assert.deepStrictEqual({ length: text?.length, clipped: text?.endsWith('…') }, { length: REVIEW_ANSWER_MAX_CHARS, clipped: true });
	});
});
