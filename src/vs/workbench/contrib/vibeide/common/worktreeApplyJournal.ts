/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Журнал переноса работы роли в папку проекта — write-ahead, до первого изменения файлов.
 *
 * Перенос берёт содержимое из объектов git и раскладывает его по живой папке серией `rm` и
 * `checkout-index`: атомарности у файловой системы нет, поэтому падение процесса посреди серии
 * оставляло половину работы в папке и никакого следа о том, что именно не доехало. Журнал эту
 * дыру и закрывает: до первого изменения на диск ложится запись о том, откуда и куда едет работа,
 * какие пути она трогает и что из них уже сделано.
 *
 * Два дерева, названные в журнале, и есть резервная копия: `fromTree` — папка до переноса целиком
 * (новые, изменённые и удалённые файлы с их правами), `targetTree` — то, к чему перенос идёт.
 * Поэтому восстанавливать нечего копированием файлов: оба состояния берутся из объектов git.
 * Голое дерево `git gc` вправе удалить, поэтому каждое закреплено ссылкой `refs/vibe/worktree-apply/…`.
 *
 * Чистая часть: типы, разбор и решения. Диск, git и порядок шагов — в main-сервисе.
 */

import { isSafeBranchName } from './workspaceChangesPolicy.js';
import { isSnapshotTreeId } from './workspaceSnapshotPolicy.js';
import type { IChangedFile } from './vibeideSCMTypes.js';

/** Что делает журнал: переносит работу роли в папку. */
export const WORKTREE_APPLY_OPERATION = 'worktree:apply';

/** Версия формата: журнал от другой версии не разбирается и блокирует новый перенос. */
export const WORKTREE_APPLY_JOURNAL_VERSION = 1;

/**
 * Где журнал живёт: в метаданных git проекта (`<git-dir>/vibe/`), а не в папке кода.
 * Там его не унесёт ни один коммит, не увидит `git status`, и он исчезает вместе с самим проектом.
 */
export const WORKTREE_APPLY_JOURNAL_DIR = 'vibe';
export const WORKTREE_APPLY_JOURNAL_FILE = 'worktree-apply.json';

/** Ссылки, которыми деревья журнала держатся живыми: без них `git gc` унёс бы и резерв, и цель. */
export const WORKTREE_APPLY_REF_PREFIX = 'refs/vibe/worktree-apply';

/**
 * Сколько путей приводится за шаг.
 *
 * Меньше — дороже (прогресс пишется на диск после каждого шага), больше — больше работы, о которой
 * после сбоя журнал ещё не знает. Потеря при сбое не больше этого числа, а сама запись идемпотентна.
 */
export const WORKTREE_APPLY_PATHS_PER_STEP = 64;

/** Сообщение коммита-резерва: его видно в `git log refs/vibe/worktree-apply`. */
export const WORKTREE_APPLY_FROM_MESSAGE = 'vibe: папка проекта до переноса работы роли';
export const WORKTREE_APPLY_TARGET_MESSAGE = 'vibe: цель переноса работы роли в папку';

/** К какой стороне журнала приводится папка. */
export type WorktreeApplyDirection = 'forward' | 'back';

/**
 * Чем сейчас занят журнал.
 *
 * `applying` — идёт перенос; `recovering` — его докатывают после сбоя; `abandoning` — откатывают
 * к состоянию до переноса. Состояние пишется в журнал до работы, поэтому после нового сбоя видно,
 * что именно прервалось.
 */
export type WorktreeApplyState = 'applying' | 'recovering' | 'abandoning';

/** Шаг переноса, уже записанный в журнал. Наблюдателю отдаётся после того, как прогресс durable. */
export interface WorktreeApplyStep {
	/** Что успело стать durable к этому шагу. */
	readonly phase: 'journal' | 'deletions' | 'write';
	readonly direction: WorktreeApplyDirection;
	/** Сколько путей журнал уже считает приведёнными. */
	readonly applied: number;
	readonly total: number;
	/** Пути этого шага. */
	readonly paths: readonly string[];
}

export type WorktreeApplyStepObserver = (step: WorktreeApplyStep) => void | Promise<void>;

/** Учёт переноса на диске. Одна запись на репозиторий: второй перенос поверх незавершённого не идёт. */
export interface WorktreeApplyJournal {
	readonly version: number;
	readonly operation: typeof WORKTREE_APPLY_OPERATION;
	/** Ветка роли, чья работа едет в папку. */
	readonly branch: string;
	/** Корень репозитория на момент переноса — для человека, читающего журнал. Пути ниже относительны. */
	readonly root: string;
	/** Папка проекта до переноса: и резерв, и сторона отката. */
	readonly fromTree: string;
	/** Куда перенос идёт: `resultTree` ветки или чистый результат трёхстороннего слияния. */
	readonly targetTree: string;
	/** Коммиты, которыми деревья закреплены ссылками, — чтобы `git gc` их не тронул. */
	readonly fromCommit: string;
	readonly targetCommit: string;
	/** Что перенос трогает: ровно разница между `fromTree` и `targetTree`. */
	readonly changes: readonly IChangedFile[];
	/** Пути, уже приведённые к стороне, названной `state`. Пишется на диск после каждого шага. */
	readonly appliedPaths: readonly string[];
	readonly state: WorktreeApplyState;
	readonly startedAt: number;
	readonly updatedAt: number;
}

/** Незавершённый перенос, каким его видит окно. */
export interface PendingWorktreeApply {
	readonly branch: string;
	readonly state: WorktreeApplyState;
	readonly applied: number;
	readonly total: number;
	readonly startedAt: number;
	readonly updatedAt: number;
}

/**
 * Что осталось от прерванного переноса.
 *
 * `broken` — файл журнала есть, но не разбирается: молча начать поверх него новый перенос нельзя,
 * иначе резерв остался бы непонятно чей. `none` — переносов не прерывалось.
 */
export type WorktreeApplyJournalState =
	| { readonly kind: 'none' }
	| { readonly kind: 'pending'; readonly pending: PendingWorktreeApply }
	| { readonly kind: 'broken'; readonly path: string };

/**
 * Чем кончились явные recover/abandon.
 *
 * `none` — прерванного переноса нет: повторный вызов идемпотентен и ничего не трогает.
 */
export type WorktreeApplyRecoveryOutcome =
	| { readonly kind: 'none' }
	/** Папка докачена ровно до `targetTree`: работа роли в проекте. */
	| { readonly kind: 'completed'; readonly branch: string; readonly applied: number }
	/** Папка возвращена к состоянию до переноса: работа роли в проект не попала. */
	| { readonly kind: 'abandoned'; readonly branch: string; readonly restored: number };

/** Argv (без ведущего `git`), которых требует журнал. */
export const WORKTREE_APPLY_ARGV = {
	/** Служебный каталог git: журнал лежит в метаданных проекта, а не в папке кода. */
	gitDir: ['rev-parse', '--absolute-git-dir'],
	/** Закрепить дерево ссылкой: без неё `git gc` вправе унести и резерв, и цель. */
	pin: (ref: string, commit: string) => ['update-ref', ref, commit],
	unpin: (ref: string) => ['update-ref', '-d', ref],
	/** Тип объекта: `tree` подтверждает, что дерево из журнала ещё живо. */
	objectType: (object: string) => ['cat-file', '-t', object],
} as const;

/** Ссылка, держащая дерево журнала живым. Имя ветки чистится: не всякое имя годится для ссылки. */
export function worktreeApplyRef(branch: string, side: 'from' | 'target'): string {
	const safe = branch
		.replace(/[^\p{L}\p{N}._-]+/gu, '-')
		// `..` в имени ссылки git отвергает — как и пустую строку после чистки
		.replace(/\.{2,}/g, '.')
		.replace(/^[-.]+|[-.]+$/g, '');
	return `${WORKTREE_APPLY_REF_PREFIX}/${side}/${safe || 'branch'}`;
}

/**
 * Путь из журнала — относительный путь внутри проекта.
 *
 * Абсолютный путь, сегмент `..`, пустой сегмент и NUL отклоняются: журнал читается с диска и
 * уезжает в argv git, поэтому доверять ему как источнику путей нельзя.
 */
export function isSafeWorktreeApplyPath(value: unknown): value is string {
	if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
		return false;
	}
	if (value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value) || value.includes('\0')) {
		return false;
	}
	return value.split(/[\\/]/).every(part => part.length > 0 && part !== '.' && part !== '..');
}

/** Статус, которым git называет путь, отсутствующий на той стороне, куда переносим. */
function absentStatusOn(direction: WorktreeApplyDirection): IChangedFile['status'] {
	// Вперёд: путь был в папке и исчез в цели. Назад: путь появился только в цели
	return direction === 'forward' ? 'deleted' : 'added';
}

/** Что перенос убирает из папки на этом направлении — ещё не сделанное. */
export function selectApplyRemovals(changes: readonly IChangedFile[], direction: WorktreeApplyDirection, applied: ReadonlySet<string>): IChangedFile[] {
	const absent = absentStatusOn(direction);
	return changes.filter(change => change.status === absent && !applied.has(change.path));
}

/** Что перенос пишет из объекта git на этом направлении — ещё не сделанное. */
export function selectApplyWrites(changes: readonly IChangedFile[], direction: WorktreeApplyDirection, applied: ReadonlySet<string>): IChangedFile[] {
	const absent = absentStatusOn(direction);
	return changes.filter(change => change.status !== absent && !applied.has(change.path));
}

/** Дерево-источник для направления: вперёд — цель, назад — состояние до переноса. */
export function applySourceTree(journal: Pick<WorktreeApplyJournal, 'fromTree' | 'targetTree'>, direction: WorktreeApplyDirection): string {
	return direction === 'forward' ? journal.targetTree : journal.fromTree;
}

/** Сводка для окна: что за перенос и сколько в нём сделано. */
export function pendingOfWorktreeApply(journal: WorktreeApplyJournal): PendingWorktreeApply {
	return {
		branch: journal.branch,
		state: journal.state,
		applied: journal.appliedPaths.length,
		total: journal.changes.length,
		startedAt: journal.startedAt,
		updatedAt: journal.updatedAt,
	};
}

/** Одна строка — одна запись: файл переписывается целиком через временный и `rename`. */
export function serializeWorktreeApplyJournal(journal: WorktreeApplyJournal): string {
	return `${JSON.stringify(journal)}\n`;
}

function treeIdOf(value: unknown): string | undefined {
	return typeof value === 'string' && isSnapshotTreeId(value) ? value.trim() : undefined;
}

function timeOf(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Статусы, которые перенос умеет применять. `--no-renames` в разнице деревьев других и не даёт. */
const APPLY_STATUSES: ReadonlySet<string> = new Set(['added', 'modified', 'deleted']);

function changeOf(value: unknown): IChangedFile | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const entry = value as Record<string, unknown>;
	if (typeof entry.status !== 'string' || !APPLY_STATUSES.has(entry.status) || !isSafeWorktreeApplyPath(entry.path)) {
		return undefined;
	}
	return { status: entry.status as IChangedFile['status'], path: entry.path };
}

function stateOf(value: unknown): WorktreeApplyState | undefined {
	return value === 'applying' || value === 'recovering' || value === 'abandoning' ? value : undefined;
}

/**
 * Разобрать журнал. `undefined` — файл не наш, не той версии или испорчен.
 *
 * Строгость намеренная: журнал решает, какие пути трогать в папке пользователя, поэтому всё, что
 * не прошло проверку целиком, считается нечитаемым. Непонятую запись нельзя выдать за «журнала нет» —
 * файл остаётся на месте и блокирует новый перенос, пока человек не разберётся.
 */
export function parseWorktreeApplyJournal(text: string): WorktreeApplyJournal | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return undefined;
	}
	const raw = parsed as Record<string, unknown>;
	if (raw.version !== WORKTREE_APPLY_JOURNAL_VERSION || raw.operation !== WORKTREE_APPLY_OPERATION) {
		return undefined;
	}
	const branch = typeof raw.branch === 'string' && isSafeBranchName(raw.branch) ? raw.branch : undefined;
	const root = typeof raw.root === 'string' && raw.root.length > 0 ? raw.root : undefined;
	const fromTree = treeIdOf(raw.fromTree);
	const targetTree = treeIdOf(raw.targetTree);
	const fromCommit = treeIdOf(raw.fromCommit);
	const targetCommit = treeIdOf(raw.targetCommit);
	const state = stateOf(raw.state);
	const startedAt = timeOf(raw.startedAt);
	const updatedAt = timeOf(raw.updatedAt);
	if (!branch || !root || !fromTree || !targetTree || !fromCommit || !targetCommit || !state || startedAt === undefined || updatedAt === undefined) {
		return undefined;
	}
	if (!Array.isArray(raw.changes) || !Array.isArray(raw.appliedPaths)) {
		return undefined;
	}
	const changes: IChangedFile[] = [];
	for (const entry of raw.changes) {
		const change = changeOf(entry);
		if (!change) {
			return undefined;
		}
		changes.push(change);
	}
	const known = new Set(changes.map(change => change.path));
	const appliedPaths: string[] = [];
	for (const entry of raw.appliedPaths) {
		if (typeof entry !== 'string' || !known.has(entry)) {
			return undefined;
		}
		appliedPaths.push(entry);
	}
	return {
		version: WORKTREE_APPLY_JOURNAL_VERSION,
		operation: WORKTREE_APPLY_OPERATION,
		branch,
		root,
		fromTree,
		targetTree,
		fromCommit,
		targetCommit,
		changes,
		appliedPaths,
		state,
		startedAt,
		updatedAt,
	};
}
