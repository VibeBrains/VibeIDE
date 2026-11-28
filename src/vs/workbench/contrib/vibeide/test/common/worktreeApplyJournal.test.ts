/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	applySourceTree, isSafeWorktreeApplyPath, parseWorktreeApplyJournal, pendingOfWorktreeApply, selectApplyRemovals, selectApplyWrites,
	serializeWorktreeApplyJournal, WORKTREE_APPLY_ARGV, WORKTREE_APPLY_JOURNAL_VERSION, WORKTREE_APPLY_OPERATION, WORKTREE_APPLY_REF_PREFIX,
	worktreeApplyRef, type WorktreeApplyJournal,
} from '../../common/worktreeApplyJournal.js';

const FROM = 'a'.repeat(40);
const TARGET = 'b'.repeat(40);
const FROM_COMMIT = 'c'.repeat(40);
const TARGET_COMMIT = 'd'.repeat(40);
const BRANCH = 'vibe-agent-перенос';

const journal = (overrides: Partial<WorktreeApplyJournal> = {}): WorktreeApplyJournal => ({
	version: WORKTREE_APPLY_JOURNAL_VERSION,
	operation: WORKTREE_APPLY_OPERATION,
	branch: BRANCH,
	root: '/проект',
	fromTree: FROM,
	targetTree: TARGET,
	fromCommit: FROM_COMMIT,
	targetCommit: TARGET_COMMIT,
	changes: [
		{ status: 'added', path: 'src/new.ts' },
		{ status: 'modified', path: 'src/a.ts' },
		{ status: 'deleted', path: 'src/gone.ts' },
	],
	appliedPaths: [],
	state: 'applying',
	startedAt: 1000,
	updatedAt: 2000,
	...overrides,
});

suite('worktreeApplyJournal — журнал переноса работы роли в папку', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('журнал переживает запись и чтение целиком', () => {
		const written = journal({ appliedPaths: ['src/gone.ts'], state: 'recovering' });
		assert.deepStrictEqual(parseWorktreeApplyJournal(serializeWorktreeApplyJournal(written)), written);
	});

	test('испорченное и чужое не разбирается: молча считать «журнала нет» нельзя', () => {
		const broken = {
			неJson: () => parseWorktreeApplyJournal('не json'),
			чужаяВерсия: () => parseWorktreeApplyJournal(JSON.stringify({ ...journal(), version: 2 })),
			чужаяОперация: () => parseWorktreeApplyJournal(JSON.stringify({ ...journal(), operation: 'pipeline:run' })),
			абсолютныйПуть: () => parseWorktreeApplyJournal(JSON.stringify(journal({ changes: [{ status: 'modified', path: '/etc/passwd' }] }))),
			выходИзКорня: () => parseWorktreeApplyJournal(JSON.stringify(journal({ changes: [{ status: 'modified', path: '../../вне/проекта' }] }))),
			путьСДиском: () => parseWorktreeApplyJournal(JSON.stringify(journal({ changes: [{ status: 'modified', path: 'C:/Windows/win.ini' }] }))),
			неизвестныйСтатус: () => parseWorktreeApplyJournal(JSON.stringify(journal({ changes: [{ status: 'renamed', path: 'src/a.ts' }] }))),
			// Прогресс, называющий путь вне списка изменений, — это журнал, по которому нельзя работать
			прогрессМимо: () => parseWorktreeApplyJournal(JSON.stringify(journal({ appliedPaths: ['src/чужой.ts'] }))),
			битоеДерево: () => parseWorktreeApplyJournal(JSON.stringify({ ...journal(), targetTree: 'HEAD; rm -rf /' })),
			битаяВетка: () => parseWorktreeApplyJournal(JSON.stringify({ ...journal(), branch: '--force' })),
			битоеСостояние: () => parseWorktreeApplyJournal(JSON.stringify({ ...journal(), state: 'готово' })),
			массив: () => parseWorktreeApplyJournal('[]'),
		};
		assert.deepStrictEqual(Object.fromEntries(Object.entries(broken).map(([name, read]) => [name, read()])), {
			неJson: undefined,
			чужаяВерсия: undefined,
			чужаяОперация: undefined,
			абсолютныйПуть: undefined,
			выходИзКорня: undefined,
			путьСДиском: undefined,
			неизвестныйСтатус: undefined,
			прогрессМимо: undefined,
			битоеДерево: undefined,
			битаяВетка: undefined,
			битоеСостояние: undefined,
			массив: undefined,
		});
	});

	test('путь переноса — только относительный путь внутри проекта', () => {
		assert.deepStrictEqual({
			обычный: isSafeWorktreeApplyPath('src/a.ts'),
			вложенный: isSafeWorktreeApplyPath('пакет/файл с пробелом.ts'),
			абсолютный: isSafeWorktreeApplyPath('/src/a.ts'),
			обратныйСлэш: isSafeWorktreeApplyPath('\\src\\a.ts'),
			диск: isSafeWorktreeApplyPath('C:\\temp\\a.ts'),
			вверх: isSafeWorktreeApplyPath('src/../../a.ts'),
			точка: isSafeWorktreeApplyPath('src/./a.ts'),
			пустой: isSafeWorktreeApplyPath(''),
			папка: isSafeWorktreeApplyPath('src/'),
		}, {
			обычный: true,
			вложенный: true,
			абсолютный: false,
			обратныйСлэш: false,
			диск: false,
			вверх: false,
			точка: false,
			пустой: false,
			папка: false,
		});
	});

	test('стороны переноса: вперёд убирает отсутствующее в цели, назад — появившееся в ней', () => {
		const changes = journal().changes;
		const ничегоНеСделано = new Set<string>();
		const удалениеСделано = new Set(['src/gone.ts']);
		assert.deepStrictEqual({
			вперёдУбрать: selectApplyRemovals(changes, 'forward', ничегоНеСделано).map(change => change.path),
			вперёдЗаписать: selectApplyWrites(changes, 'forward', ничегоНеСделано).map(change => change.path),
			// После удаления оно уже в прогрессе — второй раз не повторяется
			вперёдЕщёРаз: selectApplyRemovals(changes, 'forward', удалениеСделано).map(change => change.path),
			назадУбрать: selectApplyRemovals(changes, 'back', ничегоНеСделано).map(change => change.path),
			назадЗаписать: selectApplyWrites(changes, 'back', ничегоНеСделано).map(change => change.path),
			источникВперёд: applySourceTree(journal(), 'forward'),
			источникНазад: applySourceTree(journal(), 'back'),
		}, {
			вперёдУбрать: ['src/gone.ts'],
			вперёдЗаписать: ['src/new.ts', 'src/a.ts'],
			вперёдЕщёРаз: [],
			назадУбрать: ['src/new.ts'],
			назадЗаписать: ['src/a.ts', 'src/gone.ts'],
			источникВперёд: TARGET,
			источникНазад: FROM,
		});
	});

	test('сводка для окна называет ветку, состояние и прогресс', () => {
		assert.deepStrictEqual(pendingOfWorktreeApply(journal({ appliedPaths: ['src/gone.ts'] })), {
			branch: BRANCH,
			state: 'applying',
			applied: 1,
			total: 3,
			startedAt: 1000,
			updatedAt: 2000,
		});
	});

	test('ссылки журнала: своё пространство имён, имя ветки очищено', () => {
		assert.deepStrictEqual({
			резерв: worktreeApplyRef('vibe-agent-1', 'from'),
			цель: worktreeApplyRef('vibe-agent-1', 'target'),
			// Имя, негодное для ссылки, не должно доехать до git как есть
			очищенное: worktreeApplyRef('agent/../злая ветка', 'from'),
			префикс: WORKTREE_APPLY_REF_PREFIX,
			каталогGit: WORKTREE_APPLY_ARGV.gitDir,
			снять: WORKTREE_APPLY_ARGV.unpin('refs/vibe/worktree-apply/from/x'),
		}, {
			резерв: 'refs/vibe/worktree-apply/from/vibe-agent-1',
			цель: 'refs/vibe/worktree-apply/target/vibe-agent-1',
			очищенное: 'refs/vibe/worktree-apply/from/agent-.-злая-ветка',
			префикс: 'refs/vibe/worktree-apply',
			каталогGit: ['rev-parse', '--absolute-git-dir'],
			снять: ['update-ref', '-d', 'refs/vibe/worktree-apply/from/x'],
		});
	});
});
