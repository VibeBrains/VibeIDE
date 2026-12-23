/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { asVibeLayer, otherVibeLayer, planVibeLayerTransfer, planVibeMcpCopy } from '../../common/vibeLayerMigration.js';

/**
 * Перенос навыков и MCP между слоями `.vibe/`: список переносимого и новый текст целевого `mcp.json`.
 *
 * Главное — что в список переносимого попадает только то, чего в целевом слое нет, что совпавший по имени
 * навык и конфликтующий сервер не затираются, а сломанный файл не приводит к молчаливой потере серверов.
 */
suite('vibeLayerMigration — перенос навыков и MCP между слоями .vibe', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const server = (command: string) => JSON.stringify({ mcpServers: { [command]: { command, args: ['run.js'] } } });

	test('навыки: в перенос попадает только то, чего нет в целевом слое, порядок — по имени', () => {
		const plan = planVibeLayerTransfer({
			sourceSkills: ['release-notes', 'deploy', 'alpha'],
			targetSkills: ['deploy'],
		});
		assert.deepStrictEqual(plan.transferable, [
			{ kind: 'skill', name: 'alpha' },
			{ kind: 'skill', name: 'release-notes' },
		]);
		assert.deepStrictEqual(plan.alreadyInTarget, [{ kind: 'skill', name: 'deploy' }]);
		assert.deepStrictEqual(plan.conflicts, []);
		assert.strictEqual(plan.targetMcpText, undefined);
	});

	test('MCP: одинаковый сервер — уже есть, новый — переносится, разный под тем же именем — конфликт', () => {
		const sourceMcpText = JSON.stringify({
			mcpServers: {
				memory: { command: '/bin/memory', args: ['mcp'] },
				tracker: { command: '/bin/tracker', args: ['mcp'] },
				jira: { command: '/bin/jira', args: ['new'] },
			},
		});
		const targetMcpText = JSON.stringify({
			version: 1,
			mcpServers: {
				memory: { args: ['mcp'], command: '/bin/memory' },
				jira: { command: '/bin/jira', args: ['old'] },
			},
		});
		const plan = planVibeLayerTransfer({ sourceSkills: [], targetSkills: [], sourceMcpText, targetMcpText });
		assert.deepStrictEqual(plan.transferable, [{ kind: 'mcpServer', name: 'tracker' }]);
		assert.deepStrictEqual(plan.alreadyInTarget, [{ kind: 'mcpServer', name: 'memory' }]);
		assert.deepStrictEqual(plan.conflicts, [{ kind: 'mcpServer', name: 'jira' }]);
		assert.strictEqual(plan.sourceMcpProblem, undefined);
		assert.strictEqual(plan.targetMcpProblem, undefined);

		const written = JSON.parse(plan.targetMcpText!);
		assert.strictEqual(written.version, 1, 'посторонние ключи целевого файла сохраняются');
		assert.deepStrictEqual(written.mcpServers.memory, { args: ['mcp'], command: '/bin/memory' });
		assert.deepStrictEqual(written.mcpServers.jira, { command: '/bin/jira', args: ['old'] }, 'конфликт не перезаписывает целевой сервер');
		assert.deepStrictEqual(written.mcpServers.tracker, { command: '/bin/tracker', args: ['mcp'] });
	});

	test('целевого mcp.json нет — переносятся все серверы исходного, файл создаётся с ними', () => {
		const plan = planVibeLayerTransfer({
			sourceSkills: [],
			targetSkills: [],
			sourceMcpText: server('one'),
		});
		assert.deepStrictEqual(plan.transferable, [{ kind: 'mcpServer', name: 'one' }]);
		assert.deepStrictEqual(JSON.parse(plan.targetMcpText!), { mcpServers: { one: { command: 'one', args: ['run.js'] } } });
	});

	test('переносить серверы нечего — целевой mcp.json не переписывается', () => {
		const targetMcpText = server('one');
		const plan = planVibeLayerTransfer({ sourceSkills: [], targetSkills: [], sourceMcpText: server('one'), targetMcpText });
		assert.deepStrictEqual(plan.transferable, []);
		assert.deepStrictEqual(plan.alreadyInTarget, [{ kind: 'mcpServer', name: 'one' }]);
		assert.strictEqual(plan.targetMcpText, undefined);
	});

	test('исходный mcp.json сломан — серверы не переносятся, навыки переносятся, причина названа', () => {
		const notJson = planVibeLayerTransfer({ sourceSkills: ['alpha'], targetSkills: [], sourceMcpText: '{' });
		assert.deepStrictEqual(notJson.transferable, [{ kind: 'skill', name: 'alpha' }]);
		assert.strictEqual(notJson.sourceMcpProblem, 'NOT_JSON');
		assert.strictEqual(notJson.targetMcpText, undefined);

		const noSection = planVibeLayerTransfer({ sourceSkills: [], targetSkills: [], sourceMcpText: '{"servers":{}}' });
		assert.strictEqual(noSection.sourceMcpProblem, 'NO_SECTION');
		assert.deepStrictEqual(noSection.transferable, []);
	});

	test('целевой mcp.json сломан — серверы в него не пишутся, навыки переносятся', () => {
		const plan = planVibeLayerTransfer({
			sourceSkills: ['alpha'],
			targetSkills: [],
			sourceMcpText: server('one'),
			targetMcpText: 'not json',
		});
		assert.deepStrictEqual(plan.transferable, [{ kind: 'skill', name: 'alpha' }]);
		assert.strictEqual(plan.targetMcpProblem, 'NOT_JSON');
		assert.strictEqual(plan.targetMcpText, undefined);
	});

	test('planVibeMcpCopy: onlyNames сужает перенос до отмеченных серверов', () => {
		const sourceText = JSON.stringify({ mcpServers: { one: { command: 'one' }, two: { command: 'two' } } });
		const copy = planVibeMcpCopy(sourceText, undefined, ['two']);
		assert.deepStrictEqual(copy.copied, ['two']);
		assert.deepStrictEqual(Object.keys(JSON.parse(copy.text!).mcpServers), ['two']);

		const none = planVibeMcpCopy(sourceText, undefined, []);
		assert.deepStrictEqual(none.copied, []);
		assert.strictEqual(none.text, undefined);
	});

	test('слои: противоположный слой и разбор значения настройки', () => {
		assert.strictEqual(otherVibeLayer('user'), 'project');
		assert.strictEqual(otherVibeLayer('project'), 'user');
		assert.strictEqual(asVibeLayer('user'), 'user');
		assert.strictEqual(asVibeLayer('project'), 'project');
		assert.strictEqual(asVibeLayer('workspace'), undefined);
		assert.strictEqual(asVibeLayer(undefined), undefined);
	});
});
