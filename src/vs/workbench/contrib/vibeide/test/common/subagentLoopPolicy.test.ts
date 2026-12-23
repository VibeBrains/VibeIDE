/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { decideStop, estimateTokensFromChars, hopTokenCost, truncateSummary, summaryTail, RESULT_SUMMARY_MAX_CHARS, chatModeForAllowedTools, collectPathsFromRawParams, buildExploreReport, buildSubagentTaskMessage, reportedProblem, stopReasonToRussian, subagentBudgetNote, shouldAppendBudgetNote } from '../../common/subagentLoopPolicy.js';

const LIMITS = { maxSteps: 5, maxTokensEst: 1000, deadlineAtMs: 10_000, maxDeniedActions: 3 };
const OK_STATE = { stepsDone: 1, tokensUsedEst: 100, deniedActions: 0, nowMs: 5000, cancelled: false };

suite('subagentLoopPolicy — headless tool-loop decisions (Phase 3b)', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('decideStop: continue in bounds; each limit trips its reason; 0 = unlimited for deadline/tokens', () => {
		assert.deepStrictEqual(
			[
				decideStop(OK_STATE, LIMITS),
				decideStop({ ...OK_STATE, stepsDone: 5 }, LIMITS),
				decideStop({ ...OK_STATE, nowMs: 10_000 }, LIMITS),
				decideStop({ ...OK_STATE, tokensUsedEst: 1000 }, LIMITS),
				decideStop({ ...OK_STATE, deniedActions: 3 }, LIMITS),
				decideStop({ ...OK_STATE, nowMs: 999_999, tokensUsedEst: 999_999 }, { ...LIMITS, deadlineAtMs: 0, maxTokensEst: 0 }),
				decideStop({ ...OK_STATE, cancelled: true }, LIMITS),
			],
			[undefined, 'max-steps', 'deadline', 'token-budget', 'denied-actions', undefined, 'cancelled'],
		);
	});

	test('chatModeForAllowedTools: read-only whitelist → gather; any approval tool → agent', () => {
		assert.deepStrictEqual(
			[
				chatModeForAllowedTools(['read_file', 'ls_dir', 'grep', 'glob', 'search_for_files']),
				chatModeForAllowedTools(['read_file', 'edit_file']),
				chatModeForAllowedTools(['read_file', 'run_command']),
			],
			['gather', 'agent', 'agent'],
		);
	});

	test('helpers: token estimate, summary truncation, path collection, explore report, task message', () => {
		const report = buildExploreReport(['a.ts', 'a.ts', 'b.ts'], false);
		const truncatedReport = buildExploreReport([], true);
		const msg = buildSubagentTaskMessage({ displayName: 'Ревьюер', systemAppendix: 'Только чтение.', goal: 'Проверь дифф', contextItems: ['src/x.ts'] });
		assert.deepStrictEqual(
			[
				estimateTokensFromChars(10),
				truncateSummary('x'.repeat(600), 500).length,
				collectPathsFromRawParams({ uri: '/a b/c.ts', pageNumber: 1, path: '' }),
				[report.paths, report.confidence, report.truncated],
				[truncatedReport.confidence, truncatedReport.truncationSuggestion],
				[msg.includes('Ревьюер'), msg.includes('Проверь дифф'), msg.includes('src/x.ts'), msg.includes('vibe_complete')],
			],
			[
				3,
				500,
				['/a b/c.ts'],
				[['a.ts', 'b.ts'], 0.7, false],
				[0.35, 'retry'],
				[true, true, true, true],
			],
		);
	});

	/** A reviewer ends with its verdict: the part a head cut used to throw away. */
	test('a role answer travels as its end, and a diff rides as a block after the context', () => {
		const review = `${'замечание. '.repeat(400)}\nВЕРДИКТ: доработать`;
		const tail = summaryTail(review, RESULT_SUMMARY_MAX_CHARS);
		const msg = buildSubagentTaskMessage({ displayName: 'Критик', systemAppendix: '', goal: 'Сведи замечания', contextItems: ['src/x.ts'], diff: 'Дифф прогона:\n```diff\n+x\n```' });
		assert.deepStrictEqual({
			length: tail.length,
			keepsVerdict: tail.endsWith('ВЕРДИКТ: доработать'),
			marksCut: tail.startsWith('…'),
			short: summaryTail('  коротко  ', 10),
			diffAfterContext: msg.indexOf('Дифф прогона:') > msg.indexOf('src/x.ts') && msg.indexOf('Дифф прогона:') < msg.indexOf('vibe_complete'),
		}, { length: RESULT_SUMMARY_MAX_CHARS, keepsVerdict: true, marksCut: true, short: 'коротко', diffAfterContext: true });
	});

	test('reportedProblem: строка с содержимым — проблема, пустая и нестроковая — обычное завершение; длинная режется с хвостом', () => {
		assert.strictEqual(reportedProblem(undefined), undefined);
		assert.strictEqual(reportedProblem({ problem: '   ' }), undefined);
		assert.strictEqual(reportedProblem({ problem: 42 }), undefined);
		assert.strictEqual(reportedProblem({ summary: 'сделано' }), undefined);
		assert.strictEqual(reportedProblem({ problem: '  Нет доступа к базе  ' }), 'Нет доступа к базе');
		const long = reportedProblem({ problem: `голова. ${'проба. '.repeat(200)}хвост пробы` }) ?? '';
		assert.ok(long.length <= 600 && long.startsWith('голова.') && long.endsWith('хвост пробы'), long.slice(-40));
	});

	test('stopReasonToRussian: заявленная проблема — своя причина остановки', () => {
		assert.match(stopReasonToRussian('problem-reported'), /проблем/);
	});

	test('subagentBudgetNote: names the limits the loop enforces, omits unlimited ones, asks to wrap up near the first exhausted one', () => {
		assert.deepStrictEqual(
			[
				// after hop 2 of 20, 30K of 100K tokens, 4.5 minutes left
				subagentBudgetNote({ stepsDone: 2, tokensUsedEst: 30_000, nowMs: 15_000 }, { ...LIMITS, maxSteps: 20, maxTokensEst: 100_000, deadlineAtMs: 285_000 }),
				// unlimited tokens and time are not mentioned
				subagentBudgetNote({ stepsDone: 2, tokensUsedEst: 30_000, nowMs: 15_000 }, { ...LIMITS, maxSteps: 20, maxTokensEst: 0, deadlineAtMs: 0 }),
				// one step left: the last hop, say so
				subagentBudgetNote({ stepsDone: 19, tokensUsedEst: 30_000, nowMs: 15_000 }, { ...LIMITS, maxSteps: 20, maxTokensEst: 100_000, deadlineAtMs: 0 }),
				// a quarter of the tokens left
				subagentBudgetNote({ stepsDone: 2, tokensUsedEst: 78_000, nowMs: 15_000 }, { ...LIMITS, maxSteps: 20, maxTokensEst: 100_000, deadlineAtMs: 0 }),
				// under a minute left
				subagentBudgetNote({ stepsDone: 2, tokensUsedEst: 30_000, nowMs: 50_000 }, { ...LIMITS, maxSteps: 20, maxTokensEst: 100_000, deadlineAtMs: 80_000 }),
				// 7 minutes in, 5 left: the role sees both, and can judge its own pace
				subagentBudgetNote({ stepsDone: 2, tokensUsedEst: 30_000, nowMs: 450_000 }, { ...LIMITS, maxSteps: 20, maxTokensEst: 100_000, deadlineAtMs: 750_000, startedAtMs: 30_000 }),
				// no wall-clock limit, but the start is known: elapsed time alone still helps
				subagentBudgetNote({ stepsDone: 2, tokensUsedEst: 30_000, nowMs: 130_000 }, { ...LIMITS, maxSteps: 20, maxTokensEst: 100_000, deadlineAtMs: 0, startedAtMs: 30_000 }),
			],
			[
				'[Бюджет VibeIDE на этот прогон: шаг 3 из 20, токенов ~30K из 100K (оценка), времени осталось ~5 мин. Роль будет остановлена, когда какой-то из лимитов исчерпается; частичный результат сохраняется.]',
				'[Бюджет VibeIDE на этот прогон: шаг 3 из 20. Роль будет остановлена, когда какой-то из лимитов исчерпается; частичный результат сохраняется.]',
				'[Бюджет VibeIDE на этот прогон: шаг 20 из 20, токенов ~30K из 100K (оценка). Роль будет остановлена, когда какой-то из лимитов исчерпается; частичный результат сохраняется.] Почти исчерпан лимит шагов: не начинай новую работу — зафиксируй, что сделано и что осталось, и заверши ход инструментом vibe_complete.',
				'[Бюджет VibeIDE на этот прогон: шаг 3 из 20, токенов ~78K из 100K (оценка). Роль будет остановлена, когда какой-то из лимитов исчерпается; частичный результат сохраняется.] Почти исчерпан лимит токенов: не начинай новую работу — зафиксируй, что сделано и что осталось, и заверши ход инструментом vibe_complete.',
				'[Бюджет VibeIDE на этот прогон: шаг 3 из 20, токенов ~30K из 100K (оценка), времени осталось меньше минуты. Роль будет остановлена, когда какой-то из лимитов исчерпается; частичный результат сохраняется.] Почти исчерпан лимит времени: не начинай новую работу — зафиксируй, что сделано и что осталось, и заверши ход инструментом vibe_complete.',
				'[Бюджет VibeIDE на этот прогон: шаг 3 из 20, токенов ~30K из 100K (оценка), времени прошло ~7 мин, осталось ~5 мин. Роль будет остановлена, когда какой-то из лимитов исчерпается; частичный результат сохраняется.]',
				'[Бюджет VibeIDE на этот прогон: шаг 3 из 20, токенов ~30K из 100K (оценка), времени прошло ~1 мин. Роль будет остановлена, когда какой-то из лимитов исчерпается; частичный результат сохраняется.]',
			],
		);
	});

	test('shouldAppendBudgetNote: автономно без дедлайна — заметки нет', () => {
		assert.strictEqual(shouldAppendBudgetNote(true, { deadlineAtMs: 0 }), false);
	});

	test('shouldAppendBudgetNote: автономно с дедлайном — заметка есть', () => {
		assert.strictEqual(shouldAppendBudgetNote(true, { deadlineAtMs: 10_000 }), true);
	});

	test('hopTokenCost: real usage charges uncached input + output; excludes cache hits; falls back to char estimate', () => {
		assert.deepStrictEqual(
			[
				// usage present: (promptTokens - cachedInputTokens) + completionTokens
				hopTokenCost({ promptTokens: 7480, completionTokens: 110, cachedInputTokens: 128 }, 99999),
				// no cache field → full prompt + completion
				hopTokenCost({ promptTokens: 1000, completionTokens: 50 }, 99999),
				// cache hit never drives the charge below zero
				hopTokenCost({ promptTokens: 100, completionTokens: 0, cachedInputTokens: 500 }, 99999),
				// usage absent → char estimate fallback (chars/4)
				hopTokenCost(undefined, 40),
			],
			[7462, 1050, 0, 10],
		);
	});
});
