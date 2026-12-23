/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { evaluateOrchestrationSandboxCall, IOrchestrationSandboxSpec } from '../../common/orchestration/sandbox.js';
import { VibeOrchestrationSandboxService } from '../../common/orchestration/vibeOrchestrationSandboxService.js';

const FULL_TOOLS = ['read_file', 'ls_dir', 'grep', 'edit_file', 'create_file_or_folder', 'delete_file_or_folder', 'run_command'];

function spec(overrides: Partial<IOrchestrationSandboxSpec> = {}): IOrchestrationSandboxSpec {
	return {
		runId: 'run-1',
		role: 'planner',
		roleTitle: 'Планировщик',
		root: '/project',
		allowedTools: FULL_TOOLS,
		...overrides,
	};
}

suite('orchestration/sandbox — границы песочницы роли', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('запрещённый инструмент не выпускается, разрешённый проходит', () => {
		const readOnly = spec({ allowedTools: ['read_file', 'grep'] });
		const forbidden = evaluateOrchestrationSandboxCall(readOnly, { tool: 'edit_file' });
		assert.deepStrictEqual({
			allowed: forbidden.allowed,
			code: forbidden.code,
			именуетРоль: forbidden.reason?.includes('«Планировщик»'),
			перечисляетРазрешённые: forbidden.reason?.includes('read_file, grep'),
			чтениеПроходит: evaluateOrchestrationSandboxCall(readOnly, { tool: 'read_file' }).allowed,
			чтениеНеПишет: evaluateOrchestrationSandboxCall(readOnly, { tool: 'read_file', writePaths: ['/project/a.ts'] }).allowed,
		}, {
			allowed: false,
			code: 'tool-not-allowed',
			именуетРоль: true,
			перечисляетРазрешённые: true,
			чтениеПроходит: true,
			чтениеНеПишет: true,
		});
	});

	test('запись вне корня отклоняется, внутри корня — разрешена', () => {
		const sandbox = spec();
		const outside = evaluateOrchestrationSandboxCall(sandbox, { tool: 'edit_file', writePaths: ['/other/a.ts'] });
		const prefix = evaluateOrchestrationSandboxCall(sandbox, { tool: 'edit_file', writePaths: ['/project2/a.ts'] });
		const up = evaluateOrchestrationSandboxCall(sandbox, { tool: 'edit_file', writePaths: ['/project/../other/a.ts'] });
		assert.deepStrictEqual({
			внутри: evaluateOrchestrationSandboxCall(sandbox, { tool: 'edit_file', writePaths: ['/project/src/a.ts'] }).allowed,
			внеКорня: outside.allowed,
			кодВнеКорня: outside.code,
			говоритПроКорень: outside.reason?.includes('вне корня песочницы'),
			соседнийКаталог: prefix.allowed,
			выходВверх: up.allowed,
		}, {
			внутри: true,
			внеКорня: false,
			кодВнеКорня: 'outside-root',
			говоритПроКорень: true,
			соседнийКаталог: false,
			выходВверх: false,
		});
	});

	test('границы записи шага сужают корень, удаление папки судится по файлам', () => {
		const scoped = spec({ writeScope: { paths: ['docs/**'], denyPaths: ['docs/secret.md'] } });
		const outsideScope = evaluateOrchestrationSandboxCall(scoped, { tool: 'edit_file', writePaths: ['/project/src/a.ts'] });
		const deniedFile = evaluateOrchestrationSandboxCall(scoped, { tool: 'edit_file', writePaths: ['/project/docs/secret.md'] });
		const deleteFolder = evaluateOrchestrationSandboxCall(scoped, {
			tool: 'delete_file_or_folder',
			writePaths: ['/project/docs'],
			folderContents: ['/project/docs/a.md', '/project/docs/secret.md'],
		});
		assert.deepStrictEqual({
			вГраницах: evaluateOrchestrationSandboxCall(scoped, { tool: 'edit_file', writePaths: ['/project/docs/a.md'] }).allowed,
			внеГраниц: outsideScope.allowed,
			код: outsideScope.code,
			запрещённыйФайл: deniedFile.allowed,
			удалениеПапкиСЗапрещённымФайлом: deleteFolder.allowed,
		}, {
			вГраницах: true,
			внеГраниц: false,
			код: 'write-scope',
			запрещённыйФайл: false,
			удалениеПапкиСЗапрещённымФайлом: false,
		});
	});

	test('команда: запись вне корня и побег из границ шага отклоняются, чтение снаружи не сужается', () => {
		const sandbox = spec();
		const redirect = evaluateOrchestrationSandboxCall(sandbox, { tool: 'run_command', command: 'echo x > /outside/file' });
		const scoped = spec({ writeScope: { paths: ['docs/**'] } });
		const cd = evaluateOrchestrationSandboxCall(scoped, { tool: 'run_command', command: 'cd /tmp && touch x' });
		const outside = evaluateOrchestrationSandboxCall(scoped, { tool: 'run_command', command: 'rm -rf /etc/hosts' });
		const shared = spec({ sharedFolders: ['node_modules'] });
		const install = evaluateOrchestrationSandboxCall(shared, { tool: 'run_command', command: 'npm install left-pad' });
		assert.deepStrictEqual({
			перенаправление: redirect.allowed,
			кодПеренаправления: redirect.code,
			чтениеСнаружи: evaluateOrchestrationSandboxCall(sandbox, { tool: 'run_command', command: 'cat /etc/hosts' }).allowed,
			сменаКаталога: cd.allowed,
			кодСмены: cd.code,
			путьВнеГраниц: outside.allowed,
			кодВнеГраниц: outside.code,
			установкаВОбщуюПапку: install.allowed,
			кодУстановки: install.code,
		}, {
			перенаправление: false,
			кодПеренаправления: 'outside-root',
			чтениеСнаружи: true,
			сменаКаталога: false,
			кодСмены: 'command-escape',
			путьВнеГраниц: false,
			кодВнеГраниц: 'command-outside-root',
			установкаВОбщуюПапку: false,
			кодУстановки: 'shared-folder-install',
		});
	});

	test('сервис выдаёт каждому прогону свою песочницу с корнем проекта и закрывает её по release', () => {
		const service = store.add(new VibeOrchestrationSandboxService(new NullLogService(), new TestContextService(testWorkspace(URI.file('/project')))));
		const first = service.open({ runId: 'run-1', role: 'code-reviewer', roleTitle: 'Ревьюер', allowedTools: ['read_file'] });
		const second = service.open({ runId: 'run-2', role: 'frontend-dev', roleTitle: 'Фронтенд', allowedTools: FULL_TOOLS });
		assert.deepStrictEqual({
			разныеПесочницы: first.id !== second.id,
			кореньПервого: first.spec.root,
			праваПервого: first.authorize({ tool: 'edit_file' }).allowed,
			праваВторого: second.authorize({ tool: 'edit_file', writePaths: ['/project/src/a.ts'] }).allowed,
			открыто: service.list().length,
		}, {
			разныеПесочницы: true,
			кореньПервого: '/project',
			праваПервого: false,
			праваВторого: true,
			открыто: 2,
		});
		first.release();
		first.release();
		assert.strictEqual(service.list().length, 1);
		second.release();
		assert.strictEqual(service.list().length, 0);
	});
});
