/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { McpFileProblemCode, parseMcpRoot, planMcpMigration, readMcpServersSection } from './mcpServersFile.js';

/**
 * Перенос навыков и MCP-серверов между слоями `.vibe/`.
 *
 * Слоёв два: личный `~/.vibe` и проектный `<проект>/.vibe`. Смена слоя в настройках не должна молча оставить
 * навыки и серверы в старом слое, но и уносить их оттуда нельзя: человек мог вернуться к прежнему слою,
 * а проект — лежать в репозитории, где старая копия уже кому-то нужна. Поэтому перенос — это КОПИРОВАНИЕ:
 * исходные файлы остаются на месте, в целевом слое появляется копия.
 *
 * Навык с тем же именем в целевом слое не перезаписывается: по одному имени нельзя понять, та же это версия
 * или чужая правка, а затереть правку дороже, чем пропустить перенос. У MCP-серверов содержимое сравнить можно,
 * поэтому одинаковый сервер — «уже есть», а разный под тем же именем — конфликт, который решает человек.
 *
 * Чистая часть: на вход имена навыков и тексты `mcp.json`, на выход — список переносимого и новый текст
 * целевого `mcp.json`. Файловая система остаётся мастеру (`vibeLayerMigrationContribution.ts`).
 */

/** Слой `.vibe/`: личный `~/.vibe` или проектный `<проект>/.vibe` */
export type VibeLayer = 'user' | 'project';

/** Настройка, которая называет текущий слой `.vibe/` */
export const VIBE_LAYER_SETTING_ID = 'vibeide.layer.current';

/** Папка навыков внутри слоя */
export const VIBE_SKILLS_DIR_NAME = 'skills';

/** Что переносится: навык из `skills/` или сервер из `mcp.json` */
export type VibeLayerTransferKind = 'skill' | 'mcpServer';

export interface VibeLayerTransferItem {
	readonly kind: VibeLayerTransferKind;
	readonly name: string;
}

export interface VibeLayerTransferInput {
	/** Имена навыков (`skills/<имя>`) исходного слоя */
	readonly sourceSkills: readonly string[];
	/** Имена навыков целевого слоя */
	readonly targetSkills: readonly string[];
	/** Текст `mcp.json` исходного слоя; undefined — файла нет */
	readonly sourceMcpText?: string;
	/** Текст `mcp.json` целевого слоя; undefined — файла нет */
	readonly targetMcpText?: string;
}

export interface VibeLayerTransferPlan {
	/** Что перенесётся копированием: в исходном слое есть, в целевом нет */
	readonly transferable: readonly VibeLayerTransferItem[];
	/** Уже есть в целевом слое и не перезаписывается */
	readonly alreadyInTarget: readonly VibeLayerTransferItem[];
	/** Имя занято в целевом слое другим содержимым: не переносится, показывается человеку */
	readonly conflicts: readonly VibeLayerTransferItem[];
	/** Новый текст `mcp.json` целевого слоя, когда переносить серверы есть что; undefined — не пишем */
	readonly targetMcpText?: string;
	/** Чем плох `mcp.json` исходного слоя: серверы из него не переносятся */
	readonly sourceMcpProblem?: McpFileProblemCode;
	/** Чем плох `mcp.json` целевого слоя: серверы в него не пишутся, чтобы не потерять чужие записи */
	readonly targetMcpProblem?: McpFileProblemCode;
}

export interface VibeMcpCopyPlan {
	/** Новый текст целевого `mcp.json`, когда есть что добавить; undefined — файл не трогаем */
	readonly text?: string;
	readonly copied: readonly string[];
	readonly alreadyInTarget: readonly string[];
	readonly conflicts: readonly string[];
	readonly sourceProblem?: McpFileProblemCode;
	readonly targetProblem?: McpFileProblemCode;
}

function sortNames(names: Iterable<string>): string[] {
	return [...new Set(names)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

/**
 * Копирование серверов из `mcp.json` одного слоя в другой.
 *
 * Сравнение записей — как в [planMcpMigration]: по имени, содержимое целиком. Запись целевого файла
 * не меняется, даже если она конфликтует с исходной; остальные ключи целевого файла сохраняются.
 * `onlyNames` сужает перенос до отмеченных человеком серверов.
 */
export function planVibeMcpCopy(sourceText: string | undefined, targetText: string | undefined, onlyNames?: readonly string[]): VibeMcpCopyPlan {
	if (sourceText === undefined) {
		return { copied: [], alreadyInTarget: [], conflicts: [] };
	}
	const source = readMcpServersSection(sourceText);
	if (source.kind === 'problem') {
		return { copied: [], alreadyInTarget: [], conflicts: [], sourceProblem: source.problem };
	}
	let targetRoot: Record<string, unknown> | undefined;
	if (targetText !== undefined) {
		targetRoot = parseMcpRoot(targetText);
		if (!targetRoot) {
			return { copied: [], alreadyInTarget: [], conflicts: [], targetProblem: 'NOT_JSON' };
		}
	}
	const wanted = onlyNames ? new Set(onlyNames) : undefined;
	const sourceServers: Record<string, unknown> = {};
	for (const [name, entry] of Object.entries(source.section)) {
		if (!wanted || wanted.has(name)) {
			sourceServers[name] = entry;
		}
	}
	const plan = planMcpMigration(sourceServers, targetRoot);
	const copied = sortNames(plan.moved);
	const alreadyInTarget = sortNames(plan.same);
	const conflicts = sortNames(plan.conflicts);
	const text = copied.length > 0 ? JSON.stringify(plan.root, null, 2) : undefined;
	return { text, copied, alreadyInTarget, conflicts };
}

/**
 * Что мастер предложит перенести из одного слоя `.vibe/` в другой.
 *
 * Навыки сравниваются по имени: совпавшее имя — уже есть в целевом слое. Серверы MCP — по имени и содержимому:
 * одинаковый сервер — уже есть, разный под тем же именем — конфликт. Порядок списков — по имени, чтобы
 * окно мастера не переставляло строки от запуска к запуску.
 */
export function planVibeLayerTransfer(input: VibeLayerTransferInput): VibeLayerTransferPlan {
	const targetSkills = new Set(input.targetSkills);
	const transferable: VibeLayerTransferItem[] = [];
	const alreadyInTarget: VibeLayerTransferItem[] = [];
	const conflicts: VibeLayerTransferItem[] = [];

	for (const name of sortNames(input.sourceSkills)) {
		const item: VibeLayerTransferItem = { kind: 'skill', name };
		(targetSkills.has(name) ? alreadyInTarget : transferable).push(item);
	}

	const mcp = planVibeMcpCopy(input.sourceMcpText, input.targetMcpText);
	for (const name of mcp.copied) {
		transferable.push({ kind: 'mcpServer', name });
	}
	for (const name of mcp.alreadyInTarget) {
		alreadyInTarget.push({ kind: 'mcpServer', name });
	}
	for (const name of mcp.conflicts) {
		conflicts.push({ kind: 'mcpServer', name });
	}

	return {
		transferable,
		alreadyInTarget,
		conflicts,
		targetMcpText: mcp.text,
		sourceMcpProblem: mcp.sourceProblem,
		targetMcpProblem: mcp.targetProblem,
	};
}

/** Противоположный слой: из личного в проектный и обратно */
export function otherVibeLayer(layer: VibeLayer): VibeLayer {
	return layer === 'user' ? 'project' : 'user';
}

/** Узнаёт ли значение настройки слой `.vibe/`; мусор в настройке слоем не считается */
export function asVibeLayer(value: unknown): VibeLayer | undefined {
	return value === 'user' || value === 'project' ? value : undefined;
}
