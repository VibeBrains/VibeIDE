/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { actionTargetOf, detectPlanGoalDrift, pathMatchesPlanHint, planGoalFromPreFlight, PlanGoalLike } from '../../common/planGoalDrift.js';

const plan: PlanGoalLike = {
	summary: 'Поправить парсер и тесты',
	steps: [
		{ stepNumber: 1, description: 'Правка парсера', tools: ['read_file', 'edit_file'], files: ['src/parser.ts'] },
		{ stepNumber: 2, description: 'Тесты', tools: ['edit_file', 'run_command'], files: ['src/parser.test.ts'] },
	],
};

suite('planGoalDrift — сверка действия с планом задачи', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('actionTargetOf: путь из URI, строки и команда терминала', () => {
		assert.deepStrictEqual([
			actionTargetOf('edit_file', { uri: { fsPath: '/repo/src/app.ts' } }),
			actionTargetOf('edit_file', { path: 'src/app.ts' }),
			actionTargetOf('run_command', { command: 'npm test' }),
			actionTargetOf('run_nl_command', { nlInput: 'покажи статус git' }),
			actionTargetOf('grep', { pattern: 'foo' }),
			actionTargetOf('edit_file', { other: 1 }),
			actionTargetOf('edit_file', null),
		], ['/repo/src/app.ts', 'src/app.ts', 'npm test', 'покажи статус git', 'foo', undefined, undefined]);
	});

	test('pathMatchesPlanHint: точный путь, суффикс, папка и глоб', () => {
		assert.deepStrictEqual([
			pathMatchesPlanHint('src/app.ts', 'src/app.ts'),
			pathMatchesPlanHint('src/app.ts', '/repo/src/app.ts'),
			pathMatchesPlanHint('./src/app.ts', 'SRC\\app.ts'),
			pathMatchesPlanHint('src/', 'src/components/Button.tsx'),
			pathMatchesPlanHint('src/**/*.ts', '/repo/src/a/b.ts'),
			pathMatchesPlanHint('src/*.ts', 'src/a/b.ts'),
			pathMatchesPlanHint('src/app.ts', 'src/other.ts'),
		], [true, true, true, true, true, false, false]);
	});

	test('правка файла из плана — не дрейф; правка вне файлов плана — file-outside-plan', () => {
		const inside = detectPlanGoalDrift({ toolName: 'edit_file', target: '/repo/src/parser.test.ts' }, plan);
		const outside = detectPlanGoalDrift({ toolName: 'edit_file', target: '/repo/src/other.ts' }, plan);
		assert.strictEqual(inside, undefined);
		assert.strictEqual(outside?.kind, 'file-outside-plan');
		assert.deepStrictEqual(
			[outside?.toolName, outside?.target, outside?.plannedFiles, outside?.stepNumbers],
			['edit_file', '/repo/src/other.ts', ['src/parser.ts', 'src/parser.test.ts'], [1, 2]],
		);
	});

	test('инструмент вне шагов плана — tool-outside-plan', () => {
		const finding = detectPlanGoalDrift({ toolName: 'edit_file', target: 'src/parser.ts' }, {
			steps: [{ stepNumber: 3, tools: ['read_file'], files: ['src/parser.ts'] }],
		});
		assert.strictEqual(finding?.kind, 'tool-outside-plan');
		assert.deepStrictEqual(
			[finding?.plannedTools, finding?.stepNumbers],
			[['read_file'], [3]],
		);
	});

	test('чтение и служебные инструменты плана не считаются дрейфом', () => {
		assert.deepStrictEqual([
			detectPlanGoalDrift({ toolName: 'read_file', target: '/etc/hosts' }, plan),
			detectPlanGoalDrift({ toolName: 'vibe_complete' }, plan),
			detectPlanGoalDrift({ toolName: 'grep', target: 'parser' }, plan),
		], [undefined, undefined, undefined]);
	});

	test('терминал: команда не из шага — дрейф, из шага — нет', () => {
		assert.strictEqual(detectPlanGoalDrift({ toolName: 'run_command', target: 'npm test' }, plan), undefined,
			'run_command есть в шаге 2 — инструмент планом предусмотрен');
		const finding = detectPlanGoalDrift({ toolName: 'run_command', target: 'npm test' }, {
			steps: [{ stepNumber: 1, tools: ['edit_file'], files: ['src/a.ts'] }],
		});
		assert.strictEqual(finding?.kind, 'tool-outside-plan');
	});

	test('MCP allowlist: сервер и имя инструмента (включая originalName)', () => {
		const mcpPlan: PlanGoalLike = {
			steps: [{
				stepNumber: 1,
				tools: ['mcp_srv_create_issue'],
				mcpServersAllow: ['srv'],
				mcpToolsAllow: ['create_issue'],
			}],
		};
		assert.deepStrictEqual([
			detectPlanGoalDrift({ toolName: 'mcp_srv_create_issue', mcpServerName: 'srv', originalToolName: 'create_issue' }, mcpPlan),
			detectPlanGoalDrift({ toolName: 'mcp_srv_create_issue', mcpServerName: 'other', originalToolName: 'create_issue' }, mcpPlan)?.kind,
			detectPlanGoalDrift({ toolName: 'mcp_srv_create_issue', mcpServerName: 'srv', originalToolName: 'delete_issue' }, mcpPlan)?.kind,
		], [undefined, 'mcp-outside-allowlist', 'mcp-outside-allowlist']);
	});

	test('MCP-инструмент, не названный в шагах, — tool-outside-plan', () => {
		const finding = detectPlanGoalDrift({ toolName: 'mcp_srv_create_issue', mcpServerName: 'srv', originalToolName: 'create_issue' }, plan);
		assert.strictEqual(finding?.kind, 'tool-outside-plan');
	});

	test('выключенные шаги не учитываются; пустой план — не дрейф', () => {
		const disabledPlan: PlanGoalLike = {
			steps: [
				{ stepNumber: 1, tools: ['edit_file'], files: ['src/a.ts'], disabled: true },
				{ stepNumber: 2, tools: ['edit_file'], files: ['src/b.ts'] },
			],
		};
		assert.strictEqual(detectPlanGoalDrift({ toolName: 'edit_file', target: 'src/b.ts' }, disabledPlan), undefined);
		assert.strictEqual(detectPlanGoalDrift({ toolName: 'edit_file', target: 'src/a.ts' }, disabledPlan)?.kind, 'file-outside-plan');
		assert.deepStrictEqual([
			detectPlanGoalDrift({ toolName: 'edit_file', target: 'src/a.ts' }, { steps: [] }),
			detectPlanGoalDrift({ toolName: 'edit_file', target: 'src/a.ts' }, undefined),
		], [undefined, undefined]);
	});

	test('план без файловых подсказок не ловит файлы, но ловит инструмент вне шагов', () => {
		const noFiles: PlanGoalLike = { steps: [{ stepNumber: 1, tools: ['edit_file'] }] };
		assert.strictEqual(detectPlanGoalDrift({ toolName: 'edit_file', target: 'src/any.ts' }, noFiles), undefined);
		assert.strictEqual(detectPlanGoalDrift({ toolName: 'run_command', target: 'npm test' }, noFiles)?.kind, 'tool-outside-plan');
	});

	test('pre-flight план адаптируется: file_write, shell_command, file_read', () => {
		const preFlight = planGoalFromPreFlight({
			steps: [
				{ type: 'file_write', description: 'Правка', filePaths: ['src/a.ts'] },
				{ type: 'shell_command', description: 'Проверка', command: 'npm test' },
			],
		});
		const writeOnly = planGoalFromPreFlight({
			steps: [{ type: 'file_write', description: 'Правка', filePaths: ['src/a.ts'] }],
		});
		assert.deepStrictEqual([
			detectPlanGoalDrift({ toolName: 'rewrite_file', target: 'src/a.ts' }, preFlight),
			detectPlanGoalDrift({ toolName: 'rewrite_file', target: 'src/b.ts' }, preFlight)?.kind,
			detectPlanGoalDrift({ toolName: 'run_command', target: 'npm test' }, preFlight),
			detectPlanGoalDrift({ toolName: 'run_command', target: 'npm test' }, writeOnly)?.kind,
			detectPlanGoalDrift({ toolName: 'read_file', target: 'src/a.ts' }, preFlight),
		], [undefined, 'file-outside-plan', undefined, 'tool-outside-plan', undefined]);
	});
});
