/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Таблица ориентиров совета моделей и правило о ломателе живут в наборе `.vibe` (`.vibe-defaults/`), а в сборку
 * таблица едет сгенерированным модулем. Здесь две вещи: модуль и файл набора — один и тот же текст, и в таблице
 * ровно те цифры, источники и даты, что читает код; правило попало в общий манифест, а сама таблица — нет.
 * Файлы читаются через `fs`, поэтому тест живёт в `test/node/`
 */

import * as assert from 'assert';
import { fileURLToPath } from 'url';
import { readFileSync } from 'fs';
// eslint-disable-next-line local/code-import-patterns -- node 'fs'/'path' в node-тесте (by design)
import { join } from 'path';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MODEL_COUNCIL_ORIENTATIONS_JSON } from '../../common/modelCouncilData.generated.js';
import { formatCouncilOrientations, parseCouncilOrientations } from '../../common/modelCouncilOrientations.js';
import { VIBE_DEFAULTS_MANIFEST } from '../../common/vibeDefaultsManifest.generated.js';

/** Корень репозитория от `out/vs/workbench/contrib/vibeide/test/node/` — как в sttModelsFromSet.test.ts */
const REPO_ROOT = join(fileURLToPath(import.meta.url), '..', '..', '..', '..', '..', '..', '..', '..');

suite('таблица ориентиров совета моделей — набор .vibe и сборка', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const fromSet = readFileSync(join(REPO_ROOT, '.vibe-defaults', 'testVectors', 'modelCouncil.json'), 'utf8').replace(/\r\n/g, '\n');
	const ruleFromSet = readFileSync(join(REPO_ROOT, '.vibe-defaults', 'rules', 'adversarial-verification.mdc'), 'utf8').replace(/\r\n/g, '\n');

	test('модуль сборки — тот же текст, что файл набора: после правки набора нужен npm run gen:model-council', () => {
		assert.strictEqual(MODEL_COUNCIL_ORIENTATIONS_JSON, fromSet);
	});

	test('таблица проходит строгий разбор и несёт цифры 13–17.12 с источником и датой', () => {
		const { orientations, problems } = parseCouncilOrientations(fromSet);
		assert.deepStrictEqual(problems, []);
		assert.ok(orientations);
		const rows = orientations.rows;
		const find = (model: string, benchmark: string, kind: string) => rows.find(r => r.model === model && r.benchmark === benchmark && r.kind === kind);
		assert.deepStrictEqual({
			version: orientations.version,
			asOf: orientations.asOf,
			warning: orientations.caution.includes('Не верить одному бенчу') && fromSet.includes('не верить одному бенчу'),
			conclusion: orientations.conclusion.includes('независимый tbench 57.0')
				&& orientations.conclusion.includes('61.1 вторичны')
				&& orientations.conclusion.includes('пересмотреть класс дешёвого исполнителя'),
			astraTbench: find('GPT-6.3 Astra', 'tbench-tb-4-1', 'independent')?.value === '68.2'
				&& find('GPT-6.3 Astra', 'tbench-tb-4-1', 'independent')?.spread === '2.1'
				&& find('GPT-6.3 Astra', 'tbench-tb-4-1', 'independent')?.rank === 2,
			astraVals40: find('GPT-6.3 Astra', 'vals-tb-4-0', 'independent')?.value === '68.69'
				&& find('GPT-6.3 Astra', 'vals-tb-4-0', 'independent')?.rank === 1,
			vals41: find('GPT-6.3 Astra', 'vals-tb-4-1', 'independent')?.value === '71.72'
				&& find('Fable 5.2', 'vals-tb-4-1', 'independent')?.value === '66.16'
				&& find('Kimi K3.1 Pro', 'vals-tb-4-1', 'independent')?.value === '64.14'
				&& find('Claude Opus 5.5', 'vals-tb-4-1', 'independent')?.value === '62.12',
			m4: find('MiniMax M4', 'vals-tb-4-1', 'independent')?.value === '44.95'
				&& find('MiniMax M4', 'vals-tb-4-1', 'independent')?.rank === 30
				&& find('MiniMax M4', 'vals-tb-4-0', 'independent')?.value === '44.95'
				&& find('MiniMax M4', 'vals-tb-4-0', 'independent')?.rank === 36
				&& find('MiniMax M4', 'vals-tb-4-1', 'disputed')?.value === '58.54',
			deepseek1017: find('DeepSeek V4.1 Flash 1017', 'vals-tb-4-1', 'independent')?.value === '30.30',
			deepseek1214: find('DeepSeek V4.1 Flash 1214', 'tbench-tb-4-1', 'independent')?.value === '57.0'
				&& find('DeepSeek V4.1 Flash 1214', 'tbench-tb-4-1', 'independent')?.spread === '3.6'
				&& find('DeepSeek V4.1 Flash 1214', 'tbench-tb-4-1', 'independent')?.priority === 'primary'
				&& find('DeepSeek V4.1 Flash 1214', 'tbench-tb-4-1', 'vendor')?.value === '61.1'
				&& find('DeepSeek V4.1 Flash 1214', 'tbench-tb-4-1', 'vendor')?.priority === 'secondary',
			everyRowSourced: rows.every(r => r.source.startsWith('https://') && /^\d{2}\.\d{2}\.\d{4}$/.test(r.date)),
		}, {
			version: 1,
			asOf: '17.12.2026',
			warning: true,
			conclusion: true,
			astraTbench: true,
			astraVals40: true,
			vals41: true,
			m4: true,
			deepseek1017: true,
			deepseek1214: true,
			everyRowSourced: true,
		});
		const rendered = formatCouncilOrientations(orientations);
		assert.ok(rendered.includes('Не верить одному бенчу'));
		assert.ok(rendered.includes('https://www.vals.ai/benchmarks/terminal-bench-4-1, 12.12.2026'));
		assert.ok(rendered.includes('https://api-docs.deepseek.com/news/news261214, 14.12.2026'));
	});

	test('правило о ломателе и механическом верификаторе есть в наборе и в общем манифесте, а таблица — нет', () => {
		assert.deepStrictEqual({
			frontmatter: ruleFromSet.startsWith('---\ndescription:') && ruleFromSet.includes('\nalwaysApply: true\n') && ruleFromSet.includes('\nvibeVersion: "1.0.0"\n'),
			roles: ruleFromSet.includes('**Ломатель.**') && ruleFromSet.includes('**Механический верификатор.**'),
			lean: ruleFromSet.includes('Lean 4') && ruleFromSet.includes('ядр'),
			proofFinder: ruleFromSet.includes('Proof Finder') && ruleFromSet.includes('по сводке 15.12.2026'),
			notSelfCheck: ruleFromSet.includes('Самооценка модели не считается доказательством'),
			inManifest: VIBE_DEFAULTS_MANIFEST.some(f => f.path === 'rules/adversarial-verification.mdc' && f.contents.replace(/\r\n/g, '\n') === ruleFromSet),
			tableNotSeeded: !VIBE_DEFAULTS_MANIFEST.some(f => f.path === 'testVectors/modelCouncil.json'),
		}, {
			frontmatter: true,
			roles: true,
			lean: true,
			proofFinder: true,
			notSelfCheck: true,
			inManifest: true,
			tableNotSeeded: true,
		});
	});
});
