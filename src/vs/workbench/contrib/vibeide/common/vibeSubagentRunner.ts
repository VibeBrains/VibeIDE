/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { ModelSelection, ProviderId } from './vibeideSettingsTypes.js';
import type { SubagentType, ExploreSubagentReport } from './vibeSubagentService.js';
import type { SubagentStopReason } from './subagentLoopPolicy.js';
import type { ChatImageAttachment, ChatMessage } from './chatThreadServiceTypes.js';
import type { IVibeOrchestrationSandbox } from './orchestration/vibeOrchestrationSandboxService.js';

/**
 * Headless subagent runner contract (Phase 3b). Declared in `common` so
 * `vibeSubagentService` (common) can depend on it; the implementation — a real
 * LLM↔tools loop over renderer services — lives in `browser/vibeSubagentRunnerService.ts`.
 *
 * Context isolation follows roadmap § I.0: the subagent gets its OWN transcript
 * (an in-memory message buffer, never the thread store) and its own budgets.
 */

export interface SubagentRunRequest {
	readonly subagentId: string;
	/** Role/type — the runner resolves its preset (framing, display name) from the registry. */
	readonly type: SubagentType;
	readonly goal: string;
	readonly acceptanceCriteria?: string;
	readonly contextItems?: readonly string[];
	/** Image attachments for the subagent's first user message (VA vision routing, звено 2). */
	readonly images?: readonly ChatImageAttachment[];
	/** Runtime-enforced tool whitelist (constraints inheritance — never weakened). */
	readonly allowedTools: readonly string[];
	/**
	 * Песочница этого прогона: корень и права роли, открытые оркестратором
	 * Нет — раннер строит такую же по полям запроса (прямой вызов в тестах и старых путях)
	 */
	readonly sandbox?: IVibeOrchestrationSandbox;
	/**
	 * Границы записи для этого прогона, если он — шаг пайплайна.
	 *
	 * Independent of `allowedTools`: that says whether the role writes at all, this says where.
	 * Absent means no path restriction — every run that is not a scoped pipeline step.
	 */
	readonly writeScope?: { readonly paths?: readonly string[]; readonly denyPaths?: readonly string[] };
	/**
	 * Корень, в котором прогон живёт: путь его рабочего дерева git, если изоляция включена.
	 *
	 * Задан — всякий путь под корнем открытой папки переносится сюда, и читает роль тоже отсюда:
	 * правка в своё дерево при чтении из общей папки давала бы роли вид файла, которого она уже не
	 * правит. Пути наружу (заранее разрешённые пользователем папки) не переносятся.
	 *
	 * Не задан — прогон работает прямо в открытой папке, как и раньше.
	 */
	readonly runRoot?: string;
	/**
	 * Папки корня прогона, принесённые ссылкой на папку проекта (`node_modules`), — относительно `runRoot`
	 *
	 * За ними общие файлы пользователя: установка пакетов в таком прогоне отклоняется
	 * Не задано — ссылок нет (копия при записи или режим без папок), и пакеты роль ставит в своё
	 */
	readonly sharedFolders?: readonly string[];
	readonly maxSteps: number;
	/** Estimated-token quota (0 = unlimited). */
	readonly maxTokensEst: number;
	/** Wall-clock limit in ms (0 = no limit). */
	readonly maxWallClockMs: number;
	/** Per-role model (roadmap VA.2 «модель на роль»); null/undefined → the session's Chat model. */
	readonly modelSelection?: ModelSelection | null;
	/**
	 * Откуда пришёл автоматический прогон: роль оркестрации или шаг пайплайна
	 * Нужен отказу тарифа «только вручную»: у шага пайплайна своя формулировка причины
	 */
	readonly launchSource?: 'orchestration' | 'pipeline';
	/**
	 * Cooperative cancellation (audit A): checked at every hop boundary AND aborts the
	 * in-flight LLM request. Without it a disposed subagent kept burning tokens to its limits.
	 */
	readonly cancellationToken?: CancellationToken;
	/** Live per-hop callback: running estimated-token total, completed steps, and the current absolute
	 *  wall-clock deadline (unix ms; 0 = none). Drives the chat spinner readout + countdown. */
	readonly onProgress?: (tokensUsedEst: number, stepsDone: number, deadlineAtMs: number) => void;
	/**
	 * The conversation of an earlier run to continue. Present — `goal` becomes the next user message
	 * in it, sent as is; the role framing, the context items and the images are already there.
	 */
	readonly transcript?: readonly ChatMessage[];
	/** A ready block with the changes to judge — see `SubagentHandoff.diff`. */
	readonly diff?: string;
}

export interface SubagentRunOutcome {
	readonly status: 'success' | 'failed' | 'stopped';
	/** The end of the role's answer, at most `RESULT_SUMMARY_MAX_CHARS`. */
	readonly summary: string;
	/** File paths touched by write-tools during the run. */
	readonly artifacts: string[];
	/** ESTIMATED tokens spent (chars/4 heuristic) — not provider-reported usage. */
	readonly tokensUsedEst: number;
	/** True when a step/deadline/token/denied-actions limit ended the run early. */
	readonly truncated: boolean;
	/** Human-readable stop cause for logs/summary. */
	readonly stopReason: string;
	/** Machine-readable stop cause when a limit ended the run — drives the resume policy (auto vs manual). */
	readonly stopCode?: SubagentStopReason;
	/** Provider-reported prompt/completion token sums (raw, incl. cached reads) — for cost display. */
	readonly promptTokensUsed?: number;
	readonly completionTokensUsed?: number;
	/**
	 * Prompt-cache reads, already inside `promptTokensUsed`. Kept apart to SHOW the saving: the
	 * role is not charged twice for context it already paid for (see `hopTokenCost`), and without
	 * this number that discount is invisible.
	 */
	readonly cachedTokensUsed?: number;
	/** Model that actually ran the role (per-role mapping may differ from the Chat model). */
	readonly providerName?: ProviderId;
	readonly modelName?: string;
	readonly exploreReport?: ExploreSubagentReport;
	/** The whole conversation, final answer included — what a continuation of this run starts from. */
	readonly transcript: readonly ChatMessage[];
}

export const IVibeSubagentRunner = createDecorator<IVibeSubagentRunner>('vibeSubagentRunner');

export interface IVibeSubagentRunner {
	readonly _serviceBrand: undefined;
	/** Execute the isolated tool-loop for one subagent and return its compact outcome. */
	run(request: SubagentRunRequest): Promise<SubagentRunOutcome>;
}
