/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { AcpSessionLog } from '../../common/acp/acpSessionLog.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

suite('acpSessionLog', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const diff = { path: '/app/hello.txt', oldText: 'привет мир', newText: 'привет друг' };

	test('куски текста склеиваются в одну реплику', () => {
		const log = new AcpSessionLog();
		log.appendText('Гот', false);
		log.appendText('ово.', false);
		assert.deepStrictEqual(log.snapshot.entries, [{ kind: 'message', id: 'm1', text: 'Готово.', thought: false }]);
	});

	test('размышление и ответ не слипаются', () => {
		const log = new AcpSessionLog();
		log.appendText('думаю', true);
		log.appendText('отвечаю', false);
		assert.deepStrictEqual(
			log.snapshot.entries.map(entry => entry.kind === 'message' ? [entry.text, entry.thought] : entry.kind),
			[['думаю', true], ['отвечаю', false]]);
	});

	test('вызов инструмента разрывает склейку текста', () => {
		// Иначе сказанное до действия и сказанное после читались бы как одна мысль.
		const log = new AcpSessionLog();
		log.appendText('сейчас прочитаю', false);
		log.applyTool({ toolCallId: 't1', title: 'Read', name: '', toolKind: 'read', status: 'completed', paths: ['/app/a.ts'], diffs: [], output: '' });
		log.appendText('прочитал', false);
		assert.deepStrictEqual(log.snapshot.entries.map(entry => entry.id), ['m1', 't1', 'm2']);
	});

	/** Имя инструмента стабилизировано в ACP v1; в обновлении пустое значит «не менять». */
	test('имя инструмента запоминается и не затирается пустым кадром, отмена не читается как «неизвестно»', () => {
		const log = new AcpSessionLog();
		log.applyTool({ toolCallId: 't9', title: 'Читаю файл', name: 'read_file', toolKind: 'read', status: 'in_progress', paths: [], diffs: [], output: '' });
		log.applyTool({ toolCallId: 't9', title: '', name: '', toolKind: '', status: 'cancelled', paths: [], diffs: [], output: '' });
		const entry = log.snapshot.entries[0];
		assert.deepStrictEqual(
			entry.kind === 'tool' ? [entry.name, entry.title, entry.status] : [],
			['read_file', 'Читаю файл', 'cancelled'],
		);
	});

	test('кадры одного вызова сворачиваются в одну карточку, дифф доживает до конца', () => {
		// Порядок живого прогона: дифф в среднем кадре, завершающий приходит пустым.
		const log = new AcpSessionLog();
		log.applyTool({ toolCallId: 't1', title: 'Edit', name: '', toolKind: 'edit', status: 'pending', paths: [], diffs: [], output: '' });
		log.applyTool({ toolCallId: 't1', title: 'Edit /app/hello.txt', name: '', toolKind: 'edit', status: 'unknown', paths: ['/app/hello.txt'], diffs: [diff], output: '' });
		log.applyTool({ toolCallId: 't1', title: '', name: '', toolKind: '', status: 'completed', paths: [], diffs: [], output: '' });
		assert.deepStrictEqual(log.snapshot.entries, [{
			kind: 'tool',
			id: 't1',
			title: 'Edit /app/hello.txt',
			name: '',
			toolKind: 'edit',
			status: 'completed',
			paths: ['/app/hello.txt'],
			diffs: [diff],
			output: '',
		}]);
	});

	test('вывод и код выхода команды доживают до пустого завершающего кадра', () => {
		const log = new AcpSessionLog();
		log.applyTool({ toolCallId: 't1', title: 'git status', name: 'Bash', toolKind: 'execute', status: 'in_progress', paths: [], diffs: [], output: '' });
		log.applyTool({ toolCallId: 't1', title: '', name: '', toolKind: '', status: 'completed', paths: [], diffs: [], output: 'чисто\n', exitCode: 0 });
		log.applyTool({ toolCallId: 't1', title: '', name: '', toolKind: '', status: 'completed', paths: [], diffs: [], output: '' });
		const entry = log.snapshot.entries[0] as { output: string; exitCode?: number };
		assert.deepStrictEqual([entry.output, entry.exitCode], ['чисто\n', 0]);
	});

	test('провал вызова виден: стадия меняется в любую сторону', () => {
		const log = new AcpSessionLog();
		log.applyTool({ toolCallId: 't1', title: 'Edit', name: '', toolKind: 'edit', status: 'in_progress', paths: [], diffs: [diff], output: '' });
		log.applyTool({ toolCallId: 't1', title: '', name: '', toolKind: '', status: 'failed', paths: [], diffs: [], output: '' });
		assert.strictEqual((log.snapshot.entries[0] as { status: string }).status, 'failed');
	});

	test('конец хода снимает «идёт» с карточек без завершающего кадра и не трогает завершённые', () => {
		const log = new AcpSessionLog();
		log.applyTool({ toolCallId: 't1', title: 'curl', name: 'Bash', toolKind: 'execute', status: 'in_progress', paths: [], diffs: [], output: '' });
		log.applyTool({ toolCallId: 't2', title: 'Read', name: 'Read', toolKind: 'read', status: 'pending', paths: [], diffs: [], output: '' });
		log.applyTool({ toolCallId: 't3', title: 'Edit', name: 'Edit', toolKind: 'edit', status: 'failed', paths: [], diffs: [], output: '' });
		log.applyTool({ toolCallId: 't4', title: 'ls', name: 'Bash', toolKind: 'execute', status: 'completed', paths: [], diffs: [], output: '' });
		log.applyTool({ toolCallId: 't5', title: 'rm', name: 'Bash', toolKind: 'execute', status: 'unknown', paths: [], diffs: [], output: '' });
		log.settleTurn();
		assert.deepStrictEqual(log.snapshot.entries.map(entry => (entry as { status: string }).status), ['cancelled', 'cancelled', 'failed', 'completed', 'cancelled']);
	});

	test('карточка обновляется на месте, а не уезжает в конец ленты', () => {
		const log = new AcpSessionLog();
		log.applyTool({ toolCallId: 't1', title: 'Read', name: '', toolKind: 'read', status: 'pending', paths: [], diffs: [], output: '' });
		log.appendText('пишу', false);
		log.applyTool({ toolCallId: 't1', title: 'Read', name: '', toolKind: 'read', status: 'completed', paths: [], diffs: [], output: '' });
		assert.deepStrictEqual(log.snapshot.entries.map(entry => entry.id), ['t1', 'm1']);
	});

	test('расход заменяется последним значением, а не суммируется', () => {
		// Значения накопительные за сессию: сложение посчитало бы одни токены дважды.
		const log = new AcpSessionLog();
		log.applySpend(100, 1000000, 0.1);
		log.applySpend(30244, 1000000, 0.188698);
		assert.deepStrictEqual(log.snapshot.spend, { used: 30244, size: 1000000, costUsd: 0.188698 });
	});

	test('расход без цены не выдумывает нуля', () => {
		const log = new AcpSessionLog();
		log.applySpend(100, 200, undefined);
		assert.deepStrictEqual(log.snapshot.spend, { used: 100, size: 200 });
	});

	test('расход хранит единицу, которую назвал агент', () => {
		const log = new AcpSessionLog();
		log.applySpend(10, 20, 3, 'credits');
		assert.deepStrictEqual(log.snapshot.spend, { used: 10, size: 20, costUsd: 3, costCurrency: 'credits' });
	});

	test('пометка редактора стоит отдельно и разрывает склейку реплик агента', () => {
		const log = new AcpSessionLog();
		log.appendText('до обрыва', false);
		log.appendNotice('Связь восстановлена');
		log.appendText('после', false);
		assert.deepStrictEqual(log.snapshot.entries.map(entry => entry.kind === 'message' || entry.kind === 'notice' ? `${entry.kind}:${entry.text}` : entry.kind), [
			'message:до обрыва',
			'notice:Связь восстановлена',
			'message:после',
		]);
	});

	test('notice агента — своя строка рядом с пометкой редактора, семантика пометки не меняется', () => {
		const log = new AcpSessionLog();
		log.appendText('работаю', false);
		log.appendAcpNotice({ severity: 'warning', title: 'Задача остановлена', description: 'Человек остановил фоновую задачу.' });
		log.appendNotice('Связь восстановлена');
		assert.deepStrictEqual(log.snapshot.entries.map(entry => entry.kind === 'acpNotice'
			? [entry.kind, entry.severity, entry.title, entry.description]
			: entry.kind === 'message' || entry.kind === 'notice' ? `${entry.kind}:${entry.text}` : entry.kind), [
			'message:работаю',
			['acpNotice', 'warning', 'Задача остановлена', 'Человек остановил фоновую задачу.'],
			'notice:Связь восстановлена',
		]);
	});

	test('compaction: кадры одного compactionId сходятся в одну запись, а не плодят дубли', () => {
		// Живой порядок адаптера: открытие, поток chunk'ов, завершение со сводкой
		const log = new AcpSessionLog();
		log.applyCompaction({ compactionId: 'cmp-1', status: 'in_progress' });
		log.applyCompactionChunk('cmp-1', 'Обсудили сборку.');
		log.applyCompactionChunk('cmp-1', 'Чиним тесты.');
		log.applyCompaction({ compactionId: 'cmp-1', status: 'completed', summary: 'Обсудили сборку.\nЧиним тесты.' });
		assert.deepStrictEqual(log.snapshot.entries, [{
			kind: 'acpCompaction',
			id: 'cmp-1',
			status: 'completed',
			summary: 'Обсудили сборку.\nЧиним тесты.',
		}]);
	});

	test('compaction: завершающий кадр без сводки не стирает накопленные chunk\'и', () => {
		// Адаптер не дублирует сводку в завершении, если она уже ушла чанками: отсутствие поля — «не менять»
		const log = new AcpSessionLog();
		log.applyCompaction({ compactionId: 'cmp-1', status: 'in_progress' });
		log.applyCompactionChunk('cmp-1', 'Сводка по частям');
		log.applyCompaction({ compactionId: 'cmp-1', status: 'completed' });
		assert.deepStrictEqual(log.snapshot.entries, [{ kind: 'acpCompaction', id: 'cmp-1', status: 'completed', summary: 'Сводка по частям' }]);
	});

	test('compaction: явная пустая сводка очищает, ошибка доживает до пустого кадра', () => {
		const log = new AcpSessionLog();
		log.applyCompaction({ compactionId: 'cmp-1', status: 'in_progress' });
		log.applyCompactionChunk('cmp-1', 'будет стёрто');
		log.applyCompaction({ compactionId: 'cmp-1', status: 'completed', summary: '' });
		log.applyCompaction({ compactionId: 'cmp-2', status: 'failed', error: 'модель недоступна' });
		log.applyCompaction({ compactionId: 'cmp-2', status: 'failed' });
		assert.deepStrictEqual(log.snapshot.entries, [
			{ kind: 'acpCompaction', id: 'cmp-1', status: 'completed', summary: '' },
			{ kind: 'acpCompaction', id: 'cmp-2', status: 'failed', summary: '', error: 'модель недоступна' },
		]);
	});

	test('compaction: chunk первым создаёт сущность в работе, конец хода гасит незавершённую', () => {
		// По схеме первый увиденный id создаёт сущность; по семантике адаптера открытый на границе
		// хода compaction закрывается отменой — завершённый и проваленный не трогаем
		const log = new AcpSessionLog();
		log.applyCompactionChunk('cmp-1', 'появился из ниоткуда');
		log.applyCompaction({ compactionId: 'cmp-2', status: 'in_progress' });
		log.applyCompaction({ compactionId: 'cmp-3', status: 'completed' });
		log.settleTurn();
		assert.deepStrictEqual(log.snapshot.entries.map(entry => (entry as { status: string }).status), ['cancelled', 'cancelled', 'completed']);
	});

	test('compaction: повтор завершённого кадра не дублирует запись', () => {
		// SDK умеет слать терминальные compact_result дважды — схождение по compactionId это гасит
		const log = new AcpSessionLog();
		log.applyCompaction({ compactionId: 'cmp-1', status: 'completed', summary: 'Итог' });
		log.applyCompaction({ compactionId: 'cmp-1', status: 'completed', summary: 'Итог' });
		assert.deepStrictEqual(log.snapshot.entries, [{ kind: 'acpCompaction', id: 'cmp-1', status: 'completed', summary: 'Итог' }]);
	});

	test('token_usage: последний кадр заменяет значения, отсутствующее поле не стирает накопленное', () => {
		const log = new AcpSessionLog();
		log.applyTokenUsage({ usage: { inputTokens: 100, outputTokens: 20 }, cumulative: { inputTokens: 500, outputTokens: 80, totalTokens: 580 }, costUsd: 0.1, costCurrency: 'USD' });
		log.applyTokenUsage({ cumulative: { inputTokens: 700, outputTokens: 90, totalTokens: 790 } });
		assert.deepStrictEqual(log.snapshot.tokenSpend, {
			usage: { inputTokens: 100, outputTokens: 20 },
			cumulative: { inputTokens: 700, outputTokens: 90, totalTokens: 790 },
			costUsd: 0.1,
			costCurrency: 'USD',
		});
	});

	test('откат сессии: отдельная запись с диффом, не склеивается с текстом', () => {
		const log = new AcpSessionLog();
		log.appendText('до', false);
		log.applyRewind([diff]);
		log.appendText('после', false);
		assert.deepStrictEqual(log.snapshot.entries.map(entry => entry.kind), ['message', 'acpRewind', 'message']);
		const rewind = log.snapshot.entries[1];
		assert.deepStrictEqual(rewind.kind === 'acpRewind' ? rewind.diffs : [], [diff]);
	});
});
