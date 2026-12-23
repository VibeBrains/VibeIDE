/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AuditEvent } from '../../common/auditLogService.js';
import { buildTurnSummary, formatTurnSummary, parseGitDiffStat } from '../../common/agentTurnSummary.js';

function ev(over: Partial<AuditEvent>): AuditEvent {
	return { ts: 1, actor: 'agent', action: 'llm_turn', ok: true, ...over };
}

suite('agentTurnSummary — сводка хода поверх журнала и диффа', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('чужие треды не попадают в сводку, свои — по traceId, actorId и meta.threadId', () => {
		const summary = buildTurnSummary({
			threadId: 't1',
			events: [
				ev({ ts: 1, action: 'prompt', actor: 'human', meta: { threadId: 't1', requestId: 'r1' } }),
				ev({ ts: 2, action: 'reply', meta: { threadId: 't1', requestId: 'r1' } }),
				ev({ ts: 3, action: 'tool_call:done', traceId: 't1', files: ['src/a.ts'], meta: { tool: 'edit_file' } }),
				ev({ ts: 4, action: 'reply', meta: { threadId: 't2', requestId: 'r2' } }),
				ev({ ts: 5, action: 'tool_call:done', traceId: 't2', files: ['src/чужой.ts'], meta: { tool: 'edit_file' } }),
			],
		});
		const text = formatTurnSummary(summary);
		assert.deepStrictEqual(
			{
				count: summary.events.length,
				done: summary.done,
				touched: summary.touchedFiles,
				foreign: text.includes('чужой'),
			},
			{
				count: 3,
				done: ['Изменён файл: src/a.ts'],
				touched: ['src/a.ts'],
				foreign: false,
			},
		);
	});

	test('что сделано, почему и что осталось раскладываются по своим разделам', () => {
		const summary = buildTurnSummary({
			threadId: 't1',
			events: [
				ev({ ts: 1, action: 'plan_started', meta: { threadId: 't1', planId: 'p1', stepsTotal: 2 } }),
				ev({ ts: 2, action: 'plan_step_completed', traceId: 't1', meta: { stepId: 's1' } }),
				ev({ ts: 3, action: 'tool_call:done', traceId: 't1', files: ['src/a.ts'], meta: { tool: 'edit_file' } }),
				ev({ ts: 4, action: 'run_tests:complete', traceId: 't1', ok: false, meta: { command: 'npm test', exitCode: 1 } }),
				ev({ ts: 5, action: 'llm_turn', traceId: 't1', model: 'model-a', meta: { answeredModel: 'model-b' } }),
				ev({ ts: 6, action: 'prompt', actor: 'human', meta: { threadId: 't1', requestId: 'r-open' } }),
			],
		});
		const text = formatTurnSummary(summary);
		assert.deepStrictEqual(
			{
				doneHasStep: summary.done.includes('Шаг плана выполнен: s1'),
				doneHasFile: summary.done.includes('Изменён файл: src/a.ts'),
				reasonTests: summary.reasons.some(r => r.includes('Тесты не прошли: npm test')),
				reasonModel: summary.reasons.includes('Ответила другая модель: просили model-a, ответила model-b'),
				remainingSteps: summary.remaining.includes('Шагов плана осталось: 1'),
				remainingRequest: summary.remaining.includes('Запросов без ответа: 1'),
				sections: ['**Что сделано:**', '**Почему (по журналу):**', '**Что осталось:**'].every(s => text.includes(s)),
			},
			{
				doneHasStep: true,
				doneHasFile: true,
				reasonTests: true,
				reasonModel: true,
				remainingSteps: true,
				remainingRequest: true,
				sections: true,
			},
		);
	});

	test('вывод git diff --stat: итоги из строки summary, строки файлов — ориентир, бинарный без числа', () => {
		const diff = parseGitDiffStat([
			' src/a.ts | 12 ++++++------',
			' src/b.ts | Bin 0 -> 128 bytes',
			' 2 files changed, 8 insertions(+), 4 deletions(-)',
		].join('\n'));
		assert.deepStrictEqual(
			{
				available: diff.available,
				filesChanged: diff.filesChanged,
				insertions: diff.insertions,
				deletions: diff.deletions,
				files: diff.files,
			},
			{
				available: true,
				filesChanged: 2,
				insertions: 8,
				deletions: 4,
				files: [
					{ path: 'src/a.ts', changes: 12 },
					{ path: 'src/b.ts', binary: true },
				],
			},
		);
		assert.deepStrictEqual(parseGitDiffStat('   '), { available: false, filesChanged: 0, insertions: 0, deletions: 0, files: [] });
	});

	test('пустой тред даёт честную строку, а не пустой шаблон', () => {
		const text = formatTurnSummary(buildTurnSummary({ threadId: 't1', events: [] }));
		assert.deepStrictEqual(
			{ text, hasSections: text.includes('**Что сделано:**') },
			{ text: 'Сводка хода: по этому треду в журнале аудита пока ничего нет.', hasSections: false },
		);
	});
});
