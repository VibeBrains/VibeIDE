/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	buildProactiveHintPrompt,
	cleanProactiveHint,
	evaluateProactiveLaunch,
	formatProactiveHint,
	PROACTIVE_AGENT_DEFAULT_IDLE_MINUTES,
	PROACTIVE_AGENT_HINT_LIMIT,
	PROACTIVE_AGENT_MAX_IDLE_MINUTES,
	PROACTIVE_AGENT_MIN_IDLE_MINUTES,
	PROACTIVE_AGENT_TASK_LIMIT,
	proactiveIdleThresholdMs,
	ProactiveLaunchInput,
	ProactiveThreadMessage,
	taskFromTaskFile,
	taskFromThreadPlan,
} from '../../common/proactiveAgent.js';
import { serializeBrief } from '../../common/taskBriefFile.js';

const MINUTE = 60_000;

suite('Проактивный агент — условия запуска', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const task = { kind: 'task-file', text: 'Починить тесты' } as const;

	const input = (over: Partial<ProactiveLaunchInput>): ProactiveLaunchInput => ({
		enabled: true,
		idleMinutes: 15,
		nowMs: 100 * MINUTE,
		lastActivityAtMs: 0,
		task,
		...over,
	});

	test('выключенная настройка — запуска нет, даже если тред неактивен и задача есть', () => {
		assert.deepStrictEqual(
			evaluateProactiveLaunch(input({ enabled: false })),
			{ allowed: false, reason: 'disabled', idleMs: 100 * MINUTE },
		);
		// Та же ситуация с включённой настройкой проходит дальше — отказывает именно настройка
		assert.strictEqual(evaluateProactiveLaunch(input({})).allowed, true);
		assert.strictEqual(evaluateProactiveLaunch(input({ enabled: false, task: undefined })).allowed, false);
		assert.deepStrictEqual(evaluateProactiveLaunch(input({ enabled: false, task: undefined })), { allowed: false, reason: 'disabled', idleMs: 100 * MINUTE });
	});

	test('без задачи запуска нет: ни файла задачи, ни плана треда', () => {
		assert.deepStrictEqual(evaluateProactiveLaunch(input({ task: undefined })), { allowed: false, reason: 'no-task', idleMs: 100 * MINUTE });
		assert.deepStrictEqual(evaluateProactiveLaunch(input({ task: { kind: 'task-file', text: '' } })), { allowed: false, reason: 'no-task', idleMs: 100 * MINUTE });
		assert.deepStrictEqual(evaluateProactiveLaunch(input({ task: { kind: 'thread-plan', text: '   \n ' } })), { allowed: false, reason: 'no-task', idleMs: 100 * MINUTE });
	});

	test('неактивность: ровно N минут — можно, на миллисекунду меньше и без наблюдения — нельзя', () => {
		const nowMs = 100 * MINUTE;
		assert.strictEqual(evaluateProactiveLaunch(input({ nowMs, lastActivityAtMs: nowMs - 15 * MINUTE })).allowed, true);
		assert.deepStrictEqual(
			evaluateProactiveLaunch(input({ nowMs, lastActivityAtMs: nowMs - 15 * MINUTE + 1 })),
			{ allowed: false, reason: 'not-idle', idleMs: 15 * MINUTE - 1 },
		);
		assert.deepStrictEqual(
			evaluateProactiveLaunch(input({ nowMs, lastActivityAtMs: undefined })),
			{ allowed: false, reason: 'not-idle', idleMs: 0 },
		);
		// Порог берётся из настройки, а не из константы
		assert.strictEqual(evaluateProactiveLaunch(input({ idleMinutes: 30, nowMs, lastActivityAtMs: nowMs - 20 * MINUTE })).allowed, false);
		assert.strictEqual(evaluateProactiveLaunch(input({ idleMinutes: 30, nowMs, lastActivityAtMs: nowMs - 30 * MINUTE })).allowed, true);
	});

	test('идущий ход — не запускать, даже если тред молчит дольше порога', () => {
		assert.deepStrictEqual(
			evaluateProactiveLaunch(input({ running: true })),
			{ allowed: false, reason: 'busy', idleMs: 100 * MINUTE },
		);
	});

	test('один период неактивности — одна подсказка; после новой активности можно снова', () => {
		const nowMs = 100 * MINUTE;
		// Подсказка уже была в этом периоде — та же точка отсчёта не повторяется
		assert.deepStrictEqual(
			evaluateProactiveLaunch(input({ nowMs, lastActivityAtMs: 0, lastRunAtMs: 0 })),
			{ allowed: false, reason: 'already-ran', idleMs: 100 * MINUTE },
		);
		assert.strictEqual(evaluateProactiveLaunch(input({ nowMs, lastActivityAtMs: 0, lastRunAtMs: 50 * MINUTE })).allowed, false);
		// Тред ожил после прошлой подсказки, снова выждал порог — следующий запуск разрешён
		assert.strictEqual(evaluateProactiveLaunch(input({ nowMs, lastActivityAtMs: 80 * MINUTE, lastRunAtMs: 30 * MINUTE, idleMinutes: 15 })).allowed, true);
		// Но не раньше, чем пройдёт порог с новой активности
		assert.strictEqual(evaluateProactiveLaunch(input({ nowMs, lastActivityAtMs: 95 * MINUTE, lastRunAtMs: 30 * MINUTE, idleMinutes: 15 })).allowed, false);
	});

	test('порог зажимается в 1–240 минут, нечисловое значение — умолчание', () => {
		assert.strictEqual(proactiveIdleThresholdMs(0), PROACTIVE_AGENT_MIN_IDLE_MINUTES * MINUTE);
		assert.strictEqual(proactiveIdleThresholdMs(-5), PROACTIVE_AGENT_MIN_IDLE_MINUTES * MINUTE);
		assert.strictEqual(proactiveIdleThresholdMs(2.9), 2 * MINUTE);
		assert.strictEqual(proactiveIdleThresholdMs(999), PROACTIVE_AGENT_MAX_IDLE_MINUTES * MINUTE);
		assert.strictEqual(proactiveIdleThresholdMs(Number.NaN), PROACTIVE_AGENT_DEFAULT_IDLE_MINUTES * MINUTE);
		assert.strictEqual(proactiveIdleThresholdMs(undefined as unknown as number), PROACTIVE_AGENT_DEFAULT_IDLE_MINUTES * MINUTE);
	});

	test('задача из плана треда: последний план, отметки шагов, выключенные и пропущенные не входят', () => {
		const messages: ProactiveThreadMessage[] = [
			{ role: 'user', displayContent: 'почини сборку' },
			{ role: 'plan', type: 'agent_plan', summary: 'Старый план', steps: [{ stepNumber: 1, description: 'Старый шаг', status: 'queued' }] },
			{
				role: 'plan',
				type: 'agent_plan',
				summary: 'Починить сборку',
				steps: [
					{ stepNumber: 1, description: 'Прогнать тесты', status: 'succeeded' },
					{ stepNumber: 2, description: 'Исправить ошибку', status: 'failed', error: 'TS2322' },
					{ stepNumber: 3, description: 'Идёт сейчас', status: 'running' },
					{ stepNumber: 4, description: 'Выключенный шаг', status: 'queued', disabled: true },
					{ stepNumber: 5, description: 'Пропущенный шаг', status: 'skipped' },
				],
			},
		];
		assert.deepStrictEqual(taskFromThreadPlan(messages), {
			kind: 'thread-plan',
			text: [
				'Починить сборку',
				'Шаги плана:',
				'- [x] 1. Прогнать тесты',
				'- [!] 2. Исправить ошибку (ошибка: TS2322)',
				'- [ ] 3. Идёт сейчас (выполняется)',
			].join('\n'),
		});

		// Плана нет, план без содержания, план другого типа — задачи нет
		assert.strictEqual(taskFromThreadPlan([{ role: 'user', displayContent: 'просто болтаем' }]), undefined);
		assert.strictEqual(taskFromThreadPlan([{ role: 'plan', type: 'agent_plan', summary: '  ', steps: [] }]), undefined);
		assert.strictEqual(taskFromThreadPlan([{ role: 'plan', type: 'other', summary: 'Не наш план', steps: [] }]), undefined);
	});

	test('задача из файла: текст как есть, бриф — только текст задачи, пустой файл — не задача', () => {
		assert.deepStrictEqual(taskFromTaskFile('  Починить тесты\n'), { kind: 'task-file', text: 'Починить тесты' });
		const brief = serializeBrief({ id: 'b1', createdAt: 1700000000000, text: 'Сделай X дословно', requirements: [] });
		assert.deepStrictEqual(taskFromTaskFile(brief), { kind: 'task-file', text: 'Сделай X дословно' });
		assert.strictEqual(taskFromTaskFile(''), undefined);
		assert.strictEqual(taskFromTaskFile('   \n\t'), undefined);
		// Служебные пометки брифа не попадают в задачу
		assert.ok(!taskFromTaskFile(brief)!.text.includes('vibe:brief'));
		// Слишком длинная задача обрезается
		const long = taskFromTaskFile('a'.repeat(PROACTIVE_AGENT_TASK_LIMIT * 2))!;
		assert.strictEqual(long.text.length, PROACTIVE_AGENT_TASK_LIMIT);
		assert.ok(long.text.endsWith('…'));
	});

	test('подсказка: запрос про следующие шаги, чистка, обрезка и заголовок для чата и Telegram', () => {
		const prompt = buildProactiveHintPrompt({ kind: 'task-file', text: 'Починить тесты' });
		assert.ok(prompt.includes('Починить тесты'));
		assert.ok(prompt.includes('следующих шагов'));

		assert.strictEqual(cleanProactiveHint('  \n '), undefined);
		assert.strictEqual(cleanProactiveHint('  Шаг 1: прогнать тесты  '), 'Шаг 1: прогнать тесты');

		const clipped = cleanProactiveHint('x'.repeat(PROACTIVE_AGENT_HINT_LIMIT * 2))!;
		assert.strictEqual(clipped.length, PROACTIVE_AGENT_HINT_LIMIT);
		assert.ok(clipped.endsWith('…'));

		// Обрезка не рвёт суррогатную пару
		const surrogate = cleanProactiveHint('a'.repeat(PROACTIVE_AGENT_HINT_LIMIT - 2) + '😀' + 'b'.repeat(10))!;
		assert.strictEqual(surrogate, 'a'.repeat(PROACTIVE_AGENT_HINT_LIMIT - 2) + '…');

		assert.strictEqual(formatProactiveHint('  Шаг 1  '), '💡 Что можно сделать дальше\n\nШаг 1');
		assert.strictEqual(formatProactiveHint('   '), '');
	});
});
