/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Песочница одного прогона роли — чистая часть.
 *
 * Прогон получает свой корень (рабочую папку проекта или дерево прогона) и права по списку
 * инструментов роли. Здесь только правила: какой вызов инструмента песочница выпускает, а какой
 * отклоняет и почему. Ни файловой системы, ни процессов, ни сервисов: тем же правилом судит и
 * живой прогон, и тест на границы.
 *
 * Права по умолчанию не уже прежних ограничений роли: внутри корня роль пишет куда угодно (если
 * шаг пайплайна не сузил границы), читает и запускает команды как раньше, а разбор команд
 * включается только там, где он был и прежде, — у шага с объявленными границами или у прогона
 * в своём дереве. Корень закрывает запись наружу — это и есть граница песочницы.
 */

import { commandEscapesScope, describeCommandEscape } from '../commandEscapesScope.js';
import { commandPathsOutsideScope, describeOutsidePaths } from '../commandPathsOutsideScope.js';
import { stepMayDelete, stepMayWrite, WriteScope } from '../pipeline/vibePipelineFile.js';
import { describeSharedFolderInstall, packageInstallSegment } from '../worktreeLinkGuard.js';
import { isInsideRoot, relativeToRoot } from '../worktreeRebase.js';

/** Что песочница знает о прогоне: корень, права роли и границы записи */
export interface IOrchestrationSandboxSpec {
	readonly runId: string;
	readonly role: string;
	/** Имя роли для человека: им песочница объясняет отказ */
	readonly roleTitle?: string;
	/** Корень песочницы: рабочая папка проекта или дерево прогона. Пустой — проекта нет, корень не сужает */
	readonly root: string;
	/** Права роли: инструменты, которые ей разрешено выпускать */
	readonly allowedTools: readonly string[];
	/** Границы записи шага пайплайна (пути относительно корня) */
	readonly writeScope?: WriteScope;
	/** Прогон идёт в своём дереве: команды не имеют права уводить из него */
	readonly isolated?: boolean;
	/** Папки корня, принесённые ссылкой: установка пакетов задевает общие файлы */
	readonly sharedFolders?: readonly string[];
	/** Корни, внутри которых команде можно адресовать пути; по умолчанию — корень песочницы */
	readonly commandRoots?: readonly string[];
	/** Регистр имён не значит (macOS, Windows) */
	readonly caseInsensitivePaths?: boolean;
}

/** Один вызов инструмента, каким его видит песочница */
export interface IOrchestrationToolCall {
	readonly tool: string;
	/** Абсолютные пути, которые вызов запишет или удалит */
	readonly writePaths?: readonly string[];
	/** Файлы удаляемой папки (абсолютные пути); нет — путь не папка или удаление не проверяется пофайлово */
	readonly folderContents?: readonly string[];
	/** Строка shell-команды для `run_command` */
	readonly command?: string;
}

export type OrchestrationSandboxRefusal =
	| 'tool-not-allowed'
	| 'outside-root'
	| 'write-scope'
	| 'command-escape'
	| 'command-outside-root'
	| 'shared-folder-install';

/** Решение песочницы по вызову: выпустить или отказать с причиной для модели */
export interface IOrchestrationSandboxDecision {
	readonly allowed: boolean;
	readonly code?: OrchestrationSandboxRefusal;
	readonly reason?: string;
}

const ALLOW: IOrchestrationSandboxDecision = { allowed: true };

function refuse(code: OrchestrationSandboxRefusal, reason: string): IOrchestrationSandboxDecision {
	return { allowed: false, code, reason };
}

/**
 * Путь без `.` и `..` — чтобы `проект/../чужое` не считался лежащим внутри корня
 *
 * Сравнение корня и цели лексическое: без этого шага выход вверх по `..` выглядел бы записью
 * внутри песочницы, хотя файл оказывается за её пределами
 */
function normalizeSandboxPath(path: string): string {
	const slashed = path.replace(/\\/g, '/');
	const prefixMatch = /^([A-Za-z]:\/|\/\/[^/]+\/[^/]+|\/)/.exec(slashed);
	const prefix = prefixMatch ? prefixMatch[1] : '';
	const parts: string[] = [];
	for (const part of slashed.slice(prefix.length).split('/')) {
		if (part === '' || part === '.') {
			continue;
		}
		if (part === '..') {
			if (parts.length > 0 && parts[parts.length - 1] !== '..') {
				parts.pop();
			} else if (!prefix) {
				parts.push('..');
			}
			continue;
		}
		parts.push(part);
	}
	return `${prefix}${parts.join('/')}`;
}

/**
 * Выпускает ли песочница этот вызов инструмента.
 *
 * Порядок проверок тот же, что был у прогона роли: инструмент из списка прав, затем команда
 * (только по объявленным границам), затем запись — границы шага и корень песочницы.
 */
export function evaluateOrchestrationSandboxCall(spec: IOrchestrationSandboxSpec, call: IOrchestrationToolCall): IOrchestrationSandboxDecision {
	if (!spec.allowedTools.includes(call.tool)) {
		const role = spec.roleTitle ?? spec.role;
		return refuse('tool-not-allowed', `Инструмент «${call.tool}» не разрешён роли «${role}». Доступные инструменты: ${spec.allowedTools.join(', ')}. Используй только их.`);
	}

	const caseInsensitive = spec.caseInsensitivePaths === true;
	const root = normalizeSandboxPath(spec.root);
	const command = call.command;
	if (typeof command === 'string') {
		const commandRoots = spec.commandRoots ?? (root ? [root] : []);
		if (spec.writeScope || spec.isolated) {
			const escape = commandEscapesScope(command);
			if (escape) {
				return refuse('command-escape', describeCommandEscape(command, escape, spec.writeScope?.paths));
			}
			const outside = commandPathsOutsideScope(command, { roots: commandRoots, caseInsensitive });
			if (outside.length > 0) {
				const allowed = commandRoots.length > 0 ? commandRoots.join(', ') : '(границы объявлены шагом)';
				return refuse('command-outside-root', `${describeOutsidePaths(outside)} Шагу разрешено писать только в ${allowed}. Запусти команду из папки проекта и адресуй пути внутри границ, либо сообщи, что задача требует выхода за них: «${command.trim().slice(0, 120)}»`);
			}
		} else if (root) {
			// Без объявленных границ команда читает что хочет, как и прежде, но запись за пределы корня
			// — уже не её дело: граница песочницы распространяется и на оболочку
			const outside = commandPathsOutsideScope(command, { roots: commandRoots, caseInsensitive });
			const writing = outside.filter(item => !item.readOnly || item.critical);
			if (writing.length > 0) {
				return refuse('outside-root', `${describeOutsidePaths(writing)} Запись за пределы корня песочницы (${root}) запрещена: работай внутри рабочей папки проекта.`);
			}
		}
		if (spec.sharedFolders && spec.sharedFolders.length > 0) {
			const install = packageInstallSegment(command);
			if (install) {
				return refuse('shared-folder-install', describeSharedFolderInstall(install, spec.sharedFolders));
			}
		}
	}

	for (const rawPath of call.writePaths ?? []) {
		const path = normalizeSandboxPath(rawPath);
		if (spec.writeScope) {
			const relative = relativeToRoot(root, path, caseInsensitive);
			const contents = call.folderContents === undefined
				? undefined
				: call.folderContents.map(file => relativeToRoot(root, normalizeSandboxPath(file), caseInsensitive));
			const allowed = contents === undefined
				? stepMayWrite(spec.writeScope, relative)
				: stepMayDelete(spec.writeScope, relative, contents);
			if (!allowed) {
				const scope = spec.writeScope;
				return refuse('write-scope', `Шагу разрешено писать только в ${(scope.paths ?? ['(без ограничений)']).join(', ')}${scope.denyPaths ? `, кроме ${scope.denyPaths.join(', ')}` : ''}. Путь «${relative}» вне этих границ — выбери другой или сообщи, что задача требует выхода за них.`);
			}
		}
		if (root && !isInsideRoot(root, path, caseInsensitive)) {
			return refuse('outside-root', `Путь «${path}» вне корня песочницы (${root}) — запись за пределами рабочей папки проекта запрещена.`);
		}
	}

	return ALLOW;
}