/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { execFile as execFileCallback } from 'child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, rmdir, symlink, unlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { promisify } from 'util';
import { join } from '../../../../../base/common/path.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
// The service is plain Node — git through `execFile` — so the Node runner is where it actually runs.
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import { VibeideSCMService } from '../../electron-main/vibeideSCMMainService.js';
import { DEFAULT_WORKTREE_INCLUDE_FILES, IWorktreeIncludeOptions } from '../../common/worktreeIncludePolicy.js';
import { WORKTREE_BASE_REF_PREFIX } from '../../common/worktreeBasePolicy.js';
import { worktreeRelativePath } from '../../common/worktreeNaming.js';

const execFile = promisify(execFileCallback);

const BRANCH = 'vibe-agent-тест';

/**
 * Дерево роли на настоящем репозитории: что git на самом деле видит в ссылке, что попадает в коммит и в дифф,
 * и как работа возвращается в папку, где пользователь продолжал править
 */
suite('VibeideSCMService — дерево роли от рабочей папки, с зависимостями', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let root: string;
	const git = async (...args: string[]) => (await execFile('git', args, { cwd: root })).stdout.trim();
	const put = async (path: string, text: string) => {
		await mkdir(join(path, '..'), { recursive: true });
		await writeFile(path, text);
	};
	const read = async (path: string) => readFile(path, 'utf8').catch(() => undefined);
	const include = (mode: IWorktreeIncludeOptions['mode']): IWorktreeIncludeOptions => ({ files: DEFAULT_WORKTREE_INCLUDE_FILES, folders: ['node_modules'], mode });

	setup(async function () {
		this.timeout(30_000);
		root = await realpath(await mkdtemp(join(tmpdir(), 'vibe-worktree-')));
		await git('init', '-q', '-b', 'main');
		await git('config', 'user.name', 't');
		await git('config', 'user.email', 't@t');
		await put(join(root, '.gitignore'), 'node_modules/\n.env\n');
		await put(join(root, 'src/a.ts'), 'a1\n');
		await put(join(root, 'src/b.ts'), 'b1\n');
		await git('add', '-A');
		await git('commit', '-q', '-m', 'init');
		await put(join(root, 'node_modules/pkg/index.js'), 'dependency\n');
		await put(join(root, '.env'), 'SECRET=1\n');
	});

	teardown(async () => {
		await rm(root, { recursive: true, force: true });
	});

	/** Незакоммиченная правка и новый файл пользователя, затем дерево от рабочей папки. */
	const startFromDirtyFolder = async (scm: VibeideSCMService, mode: IWorktreeIncludeOptions['mode']) => {
		await put(join(root, 'src/a.ts'), 'a2 user\n');
		await put(join(root, 'src/new.ts'), 'user new\n');
		const base = await scm.pinWorktreeBase(root, BRANCH);
		const created = await scm.addWorktree(root, BRANCH, worktreeRelativePath(BRANCH), { ...(base ? { baseRef: base } : {}), include: include(mode) });
		return { base, created };
	};

	test('ссылка: дерево видит правки пользователя, ссылка не коммитится, дифф роли — только её работа, удаление не трогает общую папку', async function () {
		this.timeout(60_000);
		const scm = store.add(new VibeideSCMService());
		const { base, created } = await startFromDirtyFolder(scm, 'link');
		const tree = created.path;
		await put(join(tree, 'src/role.ts'), 'role work\n');
		const committed = await scm.commitWorktree(tree, 'роль');
		const changes = await scm.listChanges(root, { kind: 'branch', branch: BRANCH });
		const snapshot = {
			baseIsCommit: typeof base === 'string',
			brought: { linked: created.linked, cloned: created.cloned, copied: created.copied, failed: created.failed },
			seesUserEdit: await read(join(tree, 'src/a.ts')),
			seesUserNewFile: await read(join(tree, 'src/new.ts')),
			isLink: (await lstat(join(tree, 'node_modules'))).isSymbolicLink(),
			env: await read(join(tree, '.env')),
			committed,
			branchFiles: (await git('show', '--name-only', '--format=', BRANCH)).split('\n'),
			roleDiff: changes?.files,
		};
		await scm.removeWorktree(root, tree);
		assert.deepStrictEqual({
			...snapshot,
			dependencyIntact: await read(join(root, 'node_modules/pkg/index.js')),
			treeGone: await read(join(tree, 'src/role.ts')),
		}, {
			baseIsCommit: true,
			brought: { linked: ['node_modules'], cloned: [], copied: ['.env'], failed: [] },
			seesUserEdit: 'a2 user\n',
			seesUserNewFile: 'user new\n',
			isLink: true,
			env: 'SECRET=1\n',
			committed: true,
			branchFiles: ['src/role.ts'],
			roleDiff: [{ status: 'added', path: 'src/role.ts' }],
			dependencyIntact: 'dependency\n',
			treeGone: undefined,
		});
	});

	test('копия: папка зависимостей своя, а не ссылка', async function () {
		this.timeout(60_000);
		const scm = store.add(new VibeideSCMService());
		const { created } = await startFromDirtyFolder(scm, 'clone');
		await put(join(created.path, 'node_modules/pkg/index.js'), 'changed in the role\n');
		assert.deepStrictEqual({
			cloned: created.cloned,
			linked: created.linked,
			isLink: (await lstat(join(created.path, 'node_modules'))).isSymbolicLink(),
			userCopy: await read(join(root, 'node_modules/pkg/index.js')),
		}, {
			cloned: ['node_modules'],
			linked: [],
			isLink: false,
			userCopy: 'dependency\n',
		});
		await scm.removeWorktree(root, created.path, true);
	});

	test('возврат: папка не менялась — работа ложится незакоммиченной, HEAD на месте', async function () {
		this.timeout(60_000);
		const scm = store.add(new VibeideSCMService());
		const { created } = await startFromDirtyFolder(scm, 'none');
		const head = await git('rev-parse', 'HEAD');
		await put(join(created.path, 'src/b.ts'), 'b role\n');
		await rm(join(created.path, 'src/new.ts'));
		await scm.commitWorktree(created.path, 'роль');
		const outcome = await scm.finishWorktreeBranch(root, BRANCH);
		assert.deepStrictEqual({
			outcome,
			head: await git('rev-parse', 'HEAD'),
			b: await read(join(root, 'src/b.ts')),
			userEditKept: await read(join(root, 'src/a.ts')),
			deletedByRole: await read(join(root, 'src/new.ts')),
			modified: (await git('diff', '--name-only')).split('\n'),
			// Индекс пользователя не тронут: работа роли лежит рядом с его правками, а не застейджена за него
			staged: await git('diff', '--cached', '--name-only'),
		}, {
			outcome: { kind: 'applied', files: 2 },
			head,
			b: 'b role\n',
			userEditKept: 'a2 user\n',
			deletedByRole: undefined,
			modified: ['src/a.ts', 'src/b.ts'],
			staged: '',
		});
		await scm.removeWorktree(root, created.path);
		await scm.deleteBranch(root, BRANCH, true);
		await scm.releaseWorktreeBase(root, BRANCH);
		assert.strictEqual(await git('for-each-ref', '--format=%(refname)', WORKTREE_BASE_REF_PREFIX), '');
	});

	test('возврат: папка ушла вперёд — правки сводятся, на тех же строках — конфликт и папка не тронута', async function () {
		this.timeout(60_000);
		const scm = store.add(new VibeideSCMService());
		const { created } = await startFromDirtyFolder(scm, 'none');
		await put(join(created.path, 'src/b.ts'), 'b role\n');
		await scm.commitWorktree(created.path, 'роль');
		await put(join(root, 'src/new.ts'), 'user new, edited after start\n');
		const merged = await scm.finishWorktreeBranch(root, BRANCH);
		const afterMerge = { b: await read(join(root, 'src/b.ts')), userLater: await read(join(root, 'src/new.ts')) };
		await put(join(root, 'src/b.ts'), 'b user, same line\n');
		const conflict = await scm.finishWorktreeBranch(root, BRANCH);
		assert.deepStrictEqual({ merged, afterMerge, conflict, untouched: await read(join(root, 'src/b.ts')) }, {
			merged: { kind: 'applied', files: 1 },
			afterMerge: { b: 'b role\n', userLater: 'user new, edited after start\n' },
			conflict: { kind: 'conflict', files: ['src/b.ts'] },
			untouched: 'b user, same line\n',
		});
		await scm.removeWorktree(root, created.path, true);
	});

	test('чистая папка — база HEAD и прежнее слияние; осиротевшая база снимается уборкой', async function () {
		this.timeout(60_000);
		const scm = store.add(new VibeideSCMService());
		const base = await scm.pinWorktreeBase(root, BRANCH);
		const created = await scm.addWorktree(root, BRANCH, worktreeRelativePath(BRANCH));
		await put(join(created.path, 'src/b.ts'), 'b role\n');
		await scm.commitWorktree(created.path, 'роль');
		const outcome = await scm.finishWorktreeBranch(root, BRANCH);
		await put(join(root, 'src/a.ts'), 'dirty\n');
		await scm.pinWorktreeBase(root, 'vibe-agent-сирота');
		const occupied = await scm.pinWorktreeBase(root, BRANCH).then(() => 'pinned', () => 'refused');
		assert.deepStrictEqual({
			base,
			outcome,
			parents: (await git('log', '-1', '--format=%P')).split(' ').length,
			occupied,
			pruned: await scm.pruneWorktreeBases(root),
			left: await git('for-each-ref', '--format=%(refname)', WORKTREE_BASE_REF_PREFIX),
		}, {
			base: undefined,
			outcome: { kind: 'merged' },
			parents: 2,
			occupied: 'refused',
			pruned: 1,
			left: '',
		});
		await scm.removeWorktree(root, created.path, true);
	});

	/**
	 * Журнал переноса: сбой посреди серии `rm` и `checkout-index` не оставляет папку наполовину
	 * записанной без следа о второй половине. Точка сбоя — наблюдатель шага, узкий и явный.
	 */
	test('журнал: сбой до первой записи, повторный перенос не начинается, recover докатывает', async function () {
		this.timeout(60_000);
		const scm = store.add(new VibeideSCMService());
		const { created } = await startFromDirtyFolder(scm, 'none');
		await put(join(created.path, 'src/b.ts'), 'b role\n');
		await scm.commitWorktree(created.path, 'роль');

		// Обрыв ровно там, где до первой правки папки: журнал на диске, содержимое прежнее
		const crashing = store.add(new VibeideSCMService({
			onWorktreeApplyStep: step => {
				if (step.phase === 'journal') {
					throw new Error('сбой до записи');
				}
			},
		}));
		const interrupted = await crashing.finishWorktreeBranch(root, BRANCH).then(() => 'resolved', () => 'rejected');
		const stopped = await scm.readWorktreeApplyJournal(root);
		const folderAfterCrash = { b: await read(join(root, 'src/b.ts')), userEdit: await read(join(root, 'src/a.ts')) };
		const refsWhileStopped = (await git('for-each-ref', '--format=%(refname)', 'refs/vibe/worktree-apply')).split('\n').filter(Boolean).length;
		// Обычный новый перенос незавершённый журнал не перезаписывает
		const second = await scm.finishWorktreeBranch(root, BRANCH).then(() => 'resolved', () => 'rejected');

		const recovered = await scm.recoverWorktreeApply(root);
		const again = await scm.recoverWorktreeApply(root);
		assert.deepStrictEqual({
			interrupted,
			stopped: stopped.kind === 'pending' ? { branch: stopped.pending.branch, state: stopped.pending.state, applied: stopped.pending.applied, total: stopped.pending.total } : stopped.kind,
			folderAfterCrash,
			refsWhileStopped,
			second,
			recovered,
			again,
			after: { b: await read(join(root, 'src/b.ts')), userEdit: await read(join(root, 'src/a.ts')), userNewFile: await read(join(root, 'src/new.ts')) },
			journalAfter: (await scm.readWorktreeApplyJournal(root)).kind,
			refsAfter: await git('for-each-ref', '--format=%(refname)', 'refs/vibe/worktree-apply'),
		}, {
			interrupted: 'rejected',
			stopped: { branch: BRANCH, state: 'applying', applied: 0, total: 1 },
			folderAfterCrash: { b: 'b1\n', userEdit: 'a2 user\n' },
			// Резерв и цель закреплены ссылками: иначе `git gc` унёс бы то, чем восстанавливать
			refsWhileStopped: 2,
			second: 'rejected',
			recovered: { kind: 'completed', branch: BRANCH, applied: 1 },
			again: { kind: 'none' },
			after: { b: 'b role\n', userEdit: 'a2 user\n', userNewFile: 'user new\n' },
			journalAfter: 'none',
			refsAfter: '',
		});
		await scm.removeWorktree(root, created.path, true);
		await scm.deleteBranch(root, BRANCH, true);
	});

	test('журнал: сбой после удаления — recover докатывает ровно цель, прогресс durable', async function () {
		this.timeout(60_000);
		const scm = store.add(new VibeideSCMService());
		const { created } = await startFromDirtyFolder(scm, 'none');
		await put(join(created.path, 'src/b.ts'), 'b role\n');
		await put(join(created.path, 'src/c.ts'), 'c role\n');
		await rm(join(created.path, 'src/new.ts'));
		await scm.commitWorktree(created.path, 'роль');

		const crashing = store.add(new VibeideSCMService({
			onWorktreeApplyStep: step => {
				if (step.phase === 'deletions') {
					throw new Error('сбой после удаления');
				}
			},
		}));
		const interrupted = await crashing.finishWorktreeBranch(root, BRANCH).then(() => 'resolved', () => 'rejected');
		const stopped = await scm.readWorktreeApplyJournal(root);
		const afterDeletion = { deleted: await read(join(root, 'src/new.ts')), b: await read(join(root, 'src/b.ts')), c: await read(join(root, 'src/c.ts')) };
		const recovered = await scm.recoverWorktreeApply(root);
		assert.deepStrictEqual({
			interrupted,
			stopped: stopped.kind === 'pending' ? { applied: stopped.pending.applied, total: stopped.pending.total } : stopped.kind,
			afterDeletion,
			recovered,
			after: { deleted: await read(join(root, 'src/new.ts')), b: await read(join(root, 'src/b.ts')), c: await read(join(root, 'src/c.ts')), userEdit: await read(join(root, 'src/a.ts')) },
			journalAfter: (await scm.readWorktreeApplyJournal(root)).kind,
		}, {
			interrupted: 'rejected',
			stopped: { applied: 1, total: 3 },
			// Удаление уже сделано и записано в журнал, остальное ещё нет
			afterDeletion: { deleted: undefined, b: 'b1\n', c: undefined },
			recovered: { kind: 'completed', branch: BRANCH, applied: 3 },
			after: { deleted: undefined, b: 'b role\n', c: 'c role\n', userEdit: 'a2 user\n' },
			journalAfter: 'none',
		});
		await scm.removeWorktree(root, created.path, true);
		await scm.deleteBranch(root, BRANCH, true);
	});

	test('журнал: сбой посреди набора файлов — recover дописывает остаток, повтор ничего не портит', async function () {
		this.timeout(120_000);
		const scm = store.add(new VibeideSCMService());
		const { created } = await startFromDirtyFolder(scm, 'none');
		const files = Array.from({ length: 90 }, (_, index) => `src/bulk/${index}.ts`);
		for (const file of files) {
			await put(join(created.path, file), 'role\n');
		}
		await scm.commitWorktree(created.path, 'роль');

		let writtenSteps = 0;
		const crashing = store.add(new VibeideSCMService({
			onWorktreeApplyStep: step => {
				if (step.phase === 'write' && ++writtenSteps === 1) {
					throw new Error('сбой посреди набора файлов');
				}
			},
		}));
		const interrupted = await crashing.finishWorktreeBranch(root, BRANCH).then(() => 'resolved', () => 'rejected');
		const stopped = await scm.readWorktreeApplyJournal(root);
		const countWritten = async () => (await Promise.all(files.map(file => read(join(root, file))))).filter(text => text === 'role\n').length;
		const writtenAfterCrash = await countWritten();
		const recovered = await scm.recoverWorktreeApply(root);
		const writtenAfterRecover = await countWritten();
		assert.deepStrictEqual({
			interrupted,
			stopped: stopped.kind === 'pending' ? { applied: stopped.pending.applied, total: stopped.pending.total } : stopped.kind,
			writtenAfterCrash,
			recovered,
			writtenAfterRecover,
			journalAfter: (await scm.readWorktreeApplyJournal(root)).kind,
		}, {
			interrupted: 'rejected',
			stopped: { applied: 64, total: 90 },
			// Шаг переноса — 64 пути: до сбоя успел ровно один шаг
			writtenAfterCrash: 64,
			recovered: { kind: 'completed', branch: BRANCH, applied: 90 },
			writtenAfterRecover: 90,
			journalAfter: 'none',
		});
		await scm.removeWorktree(root, created.path, true);
		await scm.deleteBranch(root, BRANCH, true);
	});

	test('журнал: abandon возвращает папку к состоянию до переноса и повторяется без следствий', async function () {
		this.timeout(60_000);
		const scm = store.add(new VibeideSCMService());
		const { created } = await startFromDirtyFolder(scm, 'none');
		await put(join(created.path, 'src/b.ts'), 'b role\n');
		await put(join(created.path, 'src/c.ts'), 'c role\n');
		await rm(join(created.path, 'src/new.ts'));
		await scm.commitWorktree(created.path, 'роль');

		const crashing = store.add(new VibeideSCMService({
			onWorktreeApplyStep: step => {
				if (step.phase === 'deletions') {
					throw new Error('сбой после удаления');
				}
			},
		}));
		await crashing.finishWorktreeBranch(root, BRANCH).then(() => 'resolved', () => 'rejected');
		const abandoned = await scm.abandonWorktreeApply(root);
		const again = await scm.abandonWorktreeApply(root);
		assert.deepStrictEqual({
			abandoned,
			again,
			restored: {
				b: await read(join(root, 'src/b.ts')),
				userEdit: await read(join(root, 'src/a.ts')),
				userNewFile: await read(join(root, 'src/new.ts')),
				roleFile: await read(join(root, 'src/c.ts')),
			},
			journalAfter: (await scm.readWorktreeApplyJournal(root)).kind,
			refsAfter: await git('for-each-ref', '--format=%(refname)', 'refs/vibe/worktree-apply'),
			// Работа роли осталась в ветке: откат возвращает папку, а не выбрасывает работу
			branchTip: (await git('show', '--name-only', '--format=', BRANCH)).split('\n').filter(Boolean),
		}, {
			abandoned: { kind: 'abandoned', branch: BRANCH, restored: 3 },
			again: { kind: 'none' },
			restored: { b: 'b1\n', userEdit: 'a2 user\n', userNewFile: 'user new\n', roleFile: undefined },
			journalAfter: 'none',
			refsAfter: '',
			branchTip: ['src/b.ts', 'src/c.ts', 'src/new.ts'],
		});
	});

	test('журнал: ошибка удаления не считается прогрессом и оставляет перенос восстановимым', async function () {
		this.timeout(60_000);
		const scm = store.add(new VibeideSCMService());
		const { created } = await startFromDirtyFolder(scm, 'none');
		await rm(join(created.path, 'src/new.ts'));
		await scm.commitWorktree(created.path, 'роль');
		const crashing = store.add(new VibeideSCMService({
			onWorktreeApplyStep: step => {
				if (step.phase === 'journal') {
					throw new Error('сбой до удаления');
				}
			},
		}));
		await crashing.finishWorktreeBranch(root, BRANCH).then(() => 'resolved', () => 'rejected');

		// На месте удаляемого файла оказался непустой каталог: rm без recursive обязан остановиться,
		// а не отметить путь применённым и закрыть журнал.
		await rm(join(root, 'src/new.ts'));
		await put(join(root, 'src/new.ts/keep.txt'), 'не терять\n');
		const failed = await scm.recoverWorktreeApply(root).then(() => 'resolved', () => 'rejected');
		const stopped = await scm.readWorktreeApplyJournal(root);
		assert.deepStrictEqual({
			failed,
			stopped: stopped.kind === 'pending' ? { applied: stopped.pending.applied, total: stopped.pending.total } : stopped.kind,
			kept: await read(join(root, 'src/new.ts/keep.txt')),
		}, {
			failed: 'rejected',
			stopped: { applied: 0, total: 1 },
			kept: 'не терять\n',
		});

		await rm(join(root, 'src/new.ts'), { recursive: true, force: true });
		assert.deepStrictEqual(await scm.recoverWorktreeApply(root), { kind: 'completed', branch: BRANCH, applied: 1 });
		assert.strictEqual((await scm.readWorktreeApplyJournal(root)).kind, 'none');
		await scm.removeWorktree(root, created.path, true);
		await scm.deleteBranch(root, BRANCH, true);
	});

	test('журнал: recover не пишет сквозь ссылку — путь, ставший ссылкой, отклоняется', async function () {
		this.timeout(60_000);
		const scm = store.add(new VibeideSCMService());
		const { created } = await startFromDirtyFolder(scm, 'none');
		await put(join(created.path, 'src/b.ts'), 'b role\n');
		await scm.commitWorktree(created.path, 'роль');
		const crashing = store.add(new VibeideSCMService({
			onWorktreeApplyStep: step => {
				if (step.phase === 'journal') {
					throw new Error('сбой до записи');
				}
			},
		}));
		await crashing.finishWorktreeBranch(root, BRANCH).then(() => 'resolved', () => 'rejected');

		// Папка src заменена ссылкой наружу: докатка обязана отказаться, а не писать мимо проекта
		const outside = await realpath(await mkdtemp(join(tmpdir(), 'vibe-outside-')));
		await rm(join(root, 'src'), { recursive: true, force: true });
		await symlink(outside, join(root, 'src'), isWindows ? 'junction' : 'dir');
		const refusal = await scm.recoverWorktreeApply(root).then(() => 'resolved', (error: unknown) => error instanceof Error && error.message.includes('ссылка') ? 'refused' : `other: ${String(error)}`);
		const journalWhileRefused = (await scm.readWorktreeApplyJournal(root)).kind;
		const outsideUntouched = await read(join(outside, 'b.ts'));

		// Ссылка снята, папка возвращена — откат идёт по путям журнала и закрывает его
		await unlink(join(root, 'src')).catch(async () => { await rmdir(join(root, 'src')); });
		await mkdir(join(root, 'src'), { recursive: true });
		const abandoned = await scm.abandonWorktreeApply(root);
		assert.deepStrictEqual({
			refusal,
			journalWhileRefused,
			outsideUntouched,
			abandoned,
			journalAfter: (await scm.readWorktreeApplyJournal(root)).kind,
			outsideStillEmpty: await read(join(outside, 'src/b.ts')),
		}, {
			refusal: 'refused',
			journalWhileRefused: 'pending',
			outsideUntouched: undefined,
			abandoned: { kind: 'abandoned', branch: BRANCH, restored: 1 },
			journalAfter: 'none',
			outsideStillEmpty: undefined,
		});
		await rm(outside, { recursive: true, force: true });
	});
});
