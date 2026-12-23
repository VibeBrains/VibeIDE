/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildTaskSourceBlock, buildPreCompactionSummary, PRESERVE_NOTE_MAX_CHARS, PRE_SUMMARY_MAX_CHARS } from '../../common/compactionAnchor.js';

suite('compactionAnchor — опора задачи после сжатия', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('короткий бриф попадает в блок целиком', () => {
		assert.deepStrictEqual(
			buildTaskSourceBlock({ text: 'Починить кнопку «Отправить».\nНе менять API.', path: '.vibe/plans/abc.brief.md' }),
			'<task_source>\nБриф задачи (полный текст — .vibe/plans/abc.brief.md):\nПочинить кнопку «Отправить».\nНе менять API.\n</task_source>',
		);
	});

	test('длинный бриф режется по строке и называет путь к полному тексту', () => {
		const line = 'я'.repeat(100);
		const text = Array.from({ length: 80 }, () => line).join('\n');
		const kept = Array.from({ length: 59 }, () => line).join('\n');
		assert.deepStrictEqual(
			buildTaskSourceBlock({ text, path: '.vibe/plans/big.brief.md' }),
			`<task_source>\nБриф задачи (полный текст — .vibe/plans/big.brief.md):\n${kept}\nбриф обрезан, полный текст — .vibe/plans/big.brief.md\n</task_source>`,
		);
	});

	test('пустой ввод не создаёт блок', () => {
		assert.deepStrictEqual({
			безБрифа: buildTaskSourceBlock(undefined),
			пустойТекст: buildTaskSourceBlock({ text: '   ', path: '.vibe/plans/empty.brief.md' }),
			пустаяЗаметка: buildTaskSourceBlock(undefined, ' \n '),
		}, { безБрифа: '', пустойТекст: '', пустаяЗаметка: '' });
	});

	test('заметка «что сохранить» идёт тем же блоком после брифа', () => {
		assert.deepStrictEqual(
			buildTaskSourceBlock({ text: 'Сделать X.', path: '.vibe/plans/note.brief.md' }, 'Не трогать Y.'),
			'<task_source>\nБриф задачи (полный текст — .vibe/plans/note.brief.md):\nСделать X.\n\nЧто сохранить после сжатия:\nНе трогать Y.\n</task_source>',
		);
	});

	test('длинная заметка тоже режется по лимиту', () => {
		const block = buildTaskSourceBlock(undefined, 'я'.repeat(PRESERVE_NOTE_MAX_CHARS + 10));
		assert.deepStrictEqual({
			влезло: block.includes('я'.repeat(PRESERVE_NOTE_MAX_CHARS)),
			хвост: block.includes('заметка обрезана'),
		}, { влезло: true, хвост: true });
	});

	test('предсуммаризация: цель первой, синтетические подсказки пропущены, шаги идут по порядку', () => {
		const summary = buildPreCompactionSummary([
			{ role: 'user', text: 'Починить вход в OAuth' },
			{ role: 'user', text: '⚙️ Авто-продолжение', synthetic: true },
			{ role: 'assistant', text: 'Нашёл причину: истёк токен' },
			{ role: 'tool', label: 'edit_file', text: 'Правка src/auth.ts' },
		]);
		assert.deepStrictEqual(
			summary.split('\n'),
			[
				'Заранее подготовленная сводка хода:',
				'Цель: Починить вход в OAuth',
				'Шаги хода:',
				'• Ассистент: Нашёл причину: истёк токен',
				'• Инструмент (edit_file): Правка src/auth.ts',
			],
		);
	});

	test('предсуммаризация: блок пере-подхвата идёт следом и всё влезает в потолок', () => {
		const messages = [
			{ role: 'user', text: 'Цель '.repeat(400) },
			...Array.from({ length: 15 }, (_, i) => ({ role: 'assistant', text: `Шаг ${i}: ${'подробности '.repeat(60)}` })),
		];
		const extra = '<goal_pickup>\n• Роль backend-dev. Задача: доделать API\n</goal_pickup>';
		const summary = buildPreCompactionSummary(messages, extra);
		assert.deepStrictEqual(
			{
				hasGoal: summary.includes('Цель: Цель'),
				hasPickup: summary.includes('<goal_pickup>'),
				hasOmitted: summary.includes('опущено'),
				withinCap: summary.length <= PRE_SUMMARY_MAX_CHARS,
			},
			{ hasGoal: true, hasPickup: true, hasOmitted: true, withinCap: true },
		);
	});

	test('предсуммаризация: пустой ввод не рождает заголовок', () => {
		assert.deepStrictEqual(
			{
				пусто: buildPreCompactionSummary([]),
				толькоSynthetic: buildPreCompactionSummary([{ role: 'user', text: 'нудж', synthetic: true }]),
				пустыеТексты: buildPreCompactionSummary([{ role: 'assistant', text: '   ' }]),
			},
			{ пусто: '', толькоSynthetic: '', пустыеТексты: '' },
		);
	});
});
