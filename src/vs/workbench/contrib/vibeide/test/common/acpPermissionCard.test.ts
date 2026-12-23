/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ACP_CARD_DIFF_LINES, allowOptionOf, formatAcpPermissionCard, formatAcpTurnEnd } from '../../common/acp/acpPermissionCard.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

suite('acpPermissionCard', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('карточка называет агента, действие, файл и размер правки', () => {
		const card = formatAcpPermissionCard({
			agentName: 'Claude Code',
			title: 'Edit /app/hello.txt',
			paths: ['/app/hello.txt'],
			diffs: [{ path: '/app/hello.txt', oldText: 'привет мир', newText: 'привет друг' }],
		});
		assert.deepStrictEqual(
			[card.includes('Claude Code'), card.includes('Edit /app/hello.txt'), card.includes('/app/hello.txt'), card.includes('−1/+1 строк'), card.includes('− привет мир'), card.includes('+ привет друг')],
			[true, true, true, true, true, true]);
	});

	test('длинная правка обрезается и об этом сказано', () => {
		// Правка на двести строк, вываленная в чат, решение обоснованнее не делает.
		const long = Array.from({ length: 40 }, (_, index) => `строка ${index}`).join('\n');
		const card = formatAcpPermissionCard({
			agentName: 'Агент', title: 'Edit', paths: [], diffs: [{ path: '/app/big.ts', oldText: long, newText: `${long}\nстрока 40` }],
		});
		const shownLines = card.split('\n').filter(line => line.startsWith('− ') || line.startsWith('+ '));
		assert.deepStrictEqual([shownLines.length, card.includes('Показано начало правки')], [ACP_CARD_DIFF_LINES * 2, true]);
	});

	// Гость вправе прислать дифф, где «стало» не отличается от «было» (ACP v1.33): окно «было → стало» на него пустое
	test('пустые диффы не попадают в карточку, а создание и удаление текста остаются', () => {
		const card = formatAcpPermissionCard({
			agentName: 'Агент', title: 'Правка', paths: [], diffs: [
				{ path: '/app/same.ts', oldText: 'одно и то же', newText: 'одно и то же' },
				{ path: '/app/none.ts', oldText: '', newText: '' },
				{ path: '/app/new.ts', oldText: '', newText: 'первая строка' },
			],
		});
		assert.deepStrictEqual(
			['/app/same.ts', '/app/none.ts', '/app/new.ts'].map(path => card.includes(`\`${path}\``)),
			[false, false, true]);
	});

	test('много файлов сворачиваются в счётчик, а не в простыню', () => {
		const paths = Array.from({ length: 9 }, (_, index) => `/app/file${index}.ts`);
		const card = formatAcpPermissionCard({ agentName: 'Агент', title: 'Правка', paths, diffs: [] });
		assert.deepStrictEqual([card.includes('/app/file4.ts'), card.includes('/app/file8.ts'), card.includes('…и ещё 4')], [true, false, true]);
	});

	test('стабильное имя инструмента видно рядом с заголовком, но не дублирует его', () => {
		// The title is the guest's free text; the name is what is actually called.
		const named = formatAcpPermissionCard({ agentName: 'Агент', title: 'Прочитать настройки', name: 'read_file', paths: [], diffs: [] });
		const same = formatAcpPermissionCard({ agentName: 'Агент', title: 'read_file', name: 'read_file', paths: [], diffs: [] });
		assert.deepStrictEqual(
			[named.includes('инструмент: `read_file`'), same.includes('инструмент:')],
			[true, false]);
	});

	test('действие без правки файлов остаётся понятным', () => {
		const card = formatAcpPermissionCard({ agentName: 'Агент', title: '', paths: [], diffs: [] });
		assert.ok(card.includes('действие без названия'), card);
	});

	test('«разрешить» — это разовое согласие агента, а не «разрешать всегда»', () => {
		const options = [
			{ optionId: 'reject', kind: 'reject_once' },
			{ optionId: 'allow', kind: 'allow_once' },
			{ optionId: 'allow_always', kind: 'allow_always' },
		];
		assert.strictEqual(allowOptionOf(options), 'allow');
	});

	test('без разового согласия берётся постоянное, иначе разрешать нечем', () => {
		assert.deepStrictEqual(
			[allowOptionOf([{ optionId: 'always', kind: 'allow_always' }]), allowOptionOf([{ optionId: 'no', kind: 'reject_once' }])],
			['always', undefined]);
	});

	test('итог хода несёт причину и расход', () => {
		// Разряды `toLocaleString('ru-RU')` разделяет неразрывным пробелом; сверяем содержание,
		// а не то, каким именно пробелом среда разделила тысячи.
		const plain = (text: string): string => text.replace(/ /g, ' ');
		assert.deepStrictEqual(
			[
				plain(formatAcpTurnEnd('completed', { used: 30244, size: 1000000, costUsd: 0.1849 }, { cumulative: { inputTokens: 100000, outputTokens: 5000, totalTokens: 105000 }, costUsd: 1.25, costCurrency: 'USD' })),
				plain(formatAcpTurnEnd('cancelled', undefined)),
				plain(formatAcpTurnEnd(undefined, undefined)),
			],
			[
				'✅ Готово.\n30 244 / 1 000 000 токенов · $0.1849\nза сессию: вход 100 000, выход 5 000, всего 105 000 · $1.2500',
				'⛔️ Ход прерван.',
				'ход закончился',
			]);
	});
});
