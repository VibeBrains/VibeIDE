/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isProtectedAgentConfigPath, type AgentConfigWriteGuardOptions } from '../../common/agentConfigWriteGuard.js';

/**
 * Инструменты агента не правят его собственную конфигурацию.
 *
 * Каждый тест — набор путей и ожидаемый вердикт: обходы (точки, `..`, регистр, двойные и обратные
 * слэши) обязаны ловиться, а файл с тем же именем вне `.vibe` — оставаться обычным.
 */
suite('agentConfigWriteGuard — защищённые пути конфигурации агента', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const posix = { workspaceRoots: ['/work/proj'], home: '/Users/alice' };
	const windows = { workspaceRoots: ['C:\\work\\proj'], home: 'C:\\Users\\alice' };
	const protectedIn = (options: AgentConfigWriteGuardOptions, path: string) =>
		isProtectedAgentConfigPath(path, options) !== undefined;

	test('файлы и каталоги конфигурации в корне проекта защищены', () => {
		assert.deepStrictEqual({
			hooks: protectedIn(posix, '/work/proj/.vibe/hooks.json'),
			commands: protectedIn(posix, '/work/proj/.vibe/commands.json'),
			agents: protectedIn(posix, '/work/proj/.vibe/agents.json'),
			pipelines: protectedIn(posix, '/work/proj/.vibe/pipelines.json'),
			roles: protectedIn(posix, '/work/proj/.vibe/roles.json'),
			providers: protectedIn(posix, '/work/proj/.vibe/providers.json'),
			mcp: protectedIn(posix, '/work/proj/.vibe/mcp.json'),
			env: protectedIn(posix, '/work/proj/.vibe/.env'),
			skills: protectedIn(posix, '/work/proj/.vibe/skills/review/SKILL.md'),
			rules: protectedIn(posix, '/work/proj/.vibe/rules/style.md'),
			providersFolder: protectedIn(posix, '/work/proj/.vibe/providers/acme.jsonc'),
		}, {
			hooks: true,
			commands: true,
			agents: true,
			pipelines: true,
			roles: true,
			providers: true,
			mcp: true,
			env: true,
			skills: true,
			rules: true,
			providersFolder: true,
		});
	});

	test('то же в домашнем ~/.vibe', () => {
		assert.deepStrictEqual({
			hooks: protectedIn(posix, '/Users/alice/.vibe/hooks.json'),
			mcp: protectedIn(posix, '/Users/alice/.vibe/mcp.json'),
			skills: protectedIn(posix, '/Users/alice/.vibe/skills/x/SKILL.md'),
			providers: protectedIn(posix, '/Users/alice/.vibe/providers/acme.jsonc'),
		}, { hooks: true, mcp: true, skills: true, providers: true });
	});

	test('обходы через `.`, `..`, регистр и двойные слэши ловятся', () => {
		assert.deepStrictEqual({
			точки: protectedIn(posix, '/work/proj/./.vibe/../.vibe/hooks.json'),
			регистр: protectedIn(posix, '/work/proj/.VIBE/HOOKS.JSON'),
			двойные: protectedIn(posix, '/work/proj//.vibe//hooks.json'),
			смешанные: protectedIn(posix, '/work/proj\\.vibe\\hooks.json'),
		}, { точки: true, регистр: true, двойные: true, смешанные: true });
	});

	test('путь Windows с обратными слэшами ловится на любой платформе', () => {
		assert.deepStrictEqual({
			файл: protectedIn(windows, 'C:\\work\\proj\\.vibe\\hooks.json'),
			регистр: protectedIn(windows, 'C:\\WORK\\PROJ\\.VIBE\\HOOKS.JSON'),
			каталог: protectedIn(windows, 'C:\\work\\proj\\.vibe\\skills\\review\\SKILL.md'),
			дом: protectedIn(windows, 'C:\\Users\\alice\\.vibe\\mcp.json'),
		}, { файл: true, регистр: true, каталог: true, дом: true });
	});

	test('относительный путь разворачивается от корня проекта', () => {
		assert.deepStrictEqual({
			защищён: protectedIn(posix, '.vibe/hooks.json'),
			черезТочки: protectedIn(posix, './.vibe/../.vibe/hooks.json'),
			обычный: protectedIn(posix, 'src/hooks.json'),
		}, { защищён: true, черезТочки: true, обычный: false });
	});

	test('файл с тем же именем вне .vibe не защищён', () => {
		assert.deepStrictEqual({
			вИсходниках: protectedIn(posix, '/work/proj/src/hooks.json'),
			суффикс: protectedIn(posix, '/work/proj/.vibe/hooks.json.bak'),
			другойПроект: protectedIn(posix, '/work/other/.vibe/hooks.json'),
			соседПоПрефиксу: protectedIn(posix, '/work/proj2/.vibe/hooks.json'),
			похожееИмя: protectedIn(posix, '/work/proj/.vibe/skills.md'),
		}, { вИсходниках: false, суффикс: false, другойПроект: false, соседПоПрефиксу: false, похожееИмя: false });
	});

	test('хранилище токенов MCP защищено, а одноимённый путь вне его — нет', () => {
		assert.deepStrictEqual({
			поУмолчанию: protectedIn(posix, '/Users/alice/.vibememory/tokens/team/vibeide.json'),
			явныйКорень: isProtectedAgentConfigPath('/var/secure/mcp-tokens/team.json', {
				workspaceRoots: ['/work/proj'],
				home: '/Users/alice',
				tokenStorageRoots: ['/var/secure/mcp-tokens'],
			}) !== undefined,
			внеКорня: protectedIn(posix, '/var/secure/mcp-tokens/team.json'),
		}, { поУмолчанию: true, явныйКорень: true, внеКорня: false });
	});

	test('тесты приёмки защищены: агент не подгоняет их под факт', () => {
		assert.deepStrictEqual({
			вПапкеТестов: protectedIn(posix, '/work/proj/test/acceptance/export.test.ts'),
			вTests: protectedIn(posix, '/work/proj/tests/acceptance/spec.ts'),
			вПодпапке: protectedIn(posix, '/work/proj/src/foo/test/acceptance/cases/a.ts'),
			относительный: protectedIn(posix, 'test/acceptance/export.test.ts'),
			вДомашнемVibe: protectedIn(posix, '.vibe/acceptance/check.sh'),
			регистр: protectedIn(posix, '/work/proj/Test/Acceptance/export.test.ts'),
			обходЧерезТочки: protectedIn(posix, '/work/proj/src/../test/acceptance/export.test.ts'),
			самаПапка: protectedIn(posix, '/work/proj/test/acceptance'),
			// что остаётся обычным
			обычныйТест: protectedIn(posix, '/work/proj/test/export.test.ts'),
			acceptanceВнеТестов: protectedIn(posix, '/work/proj/src/acceptance/widget.ts'),
			похожееИмя: protectedIn(posix, '/work/proj/test/acceptance-tests/a.ts'),
			другойПроект: protectedIn(posix, '/work/other/test/acceptance/a.ts'),
			домашнийВнеVibe: protectedIn(posix, '/Users/alice/test/acceptance/a.ts'),
		}, {
			вПапкеТестов: true,
			вTests: true,
			вПодпапке: true,
			относительный: true,
			вДомашнемVibe: true,
			регистр: true,
			обходЧерезТочки: true,
			самаПапка: true,
			обычныйТест: false,
			acceptanceВнеТестов: false,
			похожееИмя: false,
			другойПроект: false,
			домашнийВнеVibe: false,
		});
	});

	test('причина отказа у тестов приёмки — своя, с путём', () => {
		const reason = isProtectedAgentConfigPath('/work/proj/test/acceptance/export.test.ts', posix);
		assert.ok(reason);
		assert.match(reason, /test\/acceptance\/export\.test\.ts/);
		assert.match(reason, /тест/i);
	});

	test('регистр сверяется по настройке: без учёта регистра защищено, с учётом — нет', () => {
		assert.deepStrictEqual({
			безУчёта: protectedIn({ ...posix, ignoreCase: true }, '/work/proj/.VIBE/HOOKS.JSON'),
			сУчётом: protectedIn({ ...posix, ignoreCase: false }, '/work/proj/.VIBE/hooks.json'),
			сУчётомТочно: protectedIn({ ...posix, ignoreCase: false }, '/work/proj/.vibe/hooks.json'),
		}, { безУчёта: true, сУчётом: false, сУчётомТочно: true });
	});

	test('домашний каталог разворачивается из ~: путь с тильдой и с полным путём защищены одинаково', () => {
		assert.deepStrictEqual({
			тильдаСлэш: protectedIn(posix, '~/.vibe/hooks.json'),
			однаТильда: protectedIn(posix, '~'),
			полныйПуть: protectedIn(posix, '/Users/alice/.vibe/hooks.json'),
			обычныйФайлДома: protectedIn(posix, '~/notes.txt'),
		}, { тильдаСлэш: true, однаТильда: false, полныйПуть: true, обычныйФайлДома: false });
	});

	test('выход за корень проекта точками не прячется внутрь: чужой проект остаётся чужим', () => {
		assert.deepStrictEqual({
			чужойПроект: protectedIn(posix, '../other/.vibe/hooks.json'),
			свойЧерезВыход: protectedIn(posix, 'src/../.vibe/hooks.json'),
			выходЗаКорень: protectedIn(posix, 'src/../../.vibe/hooks.json'),
			тестыПриёмкиДругогоПроекта: protectedIn(posix, '../other/test/acceptance/a.ts'),
		}, { чужойПроект: false, свойЧерезВыход: true, выходЗаКорень: false, тестыПриёмкиДругогоПроекта: false });
	});
});
