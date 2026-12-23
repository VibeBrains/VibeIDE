/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


/**
 * VibeSubagentService — first-class UX for delegated subtasks.
 *
 * Lifecycle: spawn → run → summarize → dispose.
 * Each subagent gets its own context window + token sub-quota.
 * Constraints / permissions / Dead Man's Switch are ALWAYS inherited from the parent — never weakened.
 *
 * Handoff protocol:
 *   Parent passes a SubagentHandoff to spawn().
 *   Subagent runs in isolation and returns a SubagentResult (compact, bounded size).
 *   Parent only sees the result — NOT the raw tool-loop transcript.
 *
 * Reference: docs/v1/subagents.md (Phase 3b: full implementation with worktree isolation)
 */

import { Disposable } from '../../../../base/common/lifecycle.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { DEFAULT_SUBAGENT_TOKEN_QUOTA } from './subagentIsolationPolicy.js';
import { RESULT_SUMMARY_MAX_CHARS, SubagentStopReason, summaryTail } from './subagentLoopPolicy.js';
import type { ModelSelection, ProviderId } from './vibeideSettingsTypes.js';
import type { ChatImageAttachment, ChatMessage } from './chatThreadServiceTypes.js';
import { IAuditLogService } from './auditLogService.js';
import { IVibeConstraintsService } from './vibeConstraintsService.js';
import { IVibeSubagentRunner, SubagentRunOutcome } from './vibeSubagentRunner.js';
import { IVibeOrchestrationSandboxService } from './orchestration/vibeOrchestrationSandboxService.js';
import { IVibeGitWorktreeService, WorktreeInfo } from './vibeGitWorktreeService.js';
import { IVibeAgentRunLedgerService } from './vibeAgentRunLedgerService.js';
import { AgentRunStatus } from './agentRunLedger.js';
import { describeRoleBudgetRefusal, describeRoleUsdRefusal, evaluateRoleBudget, evaluateRoleUsdBudget } from './agentRoleBudget.js';
import { getModelCapabilities } from './modelCapabilities.js';
import { IVibeideSettingsService } from './vibeideSettingsService.js';
import { isAutonomousPermissionMode } from './chatPermissionMode.js';
import { IVibeSubagentRegistryService } from './vibeSubagentRegistryService.js';
import { breakerName, IVibeCircuitBreakerService, PROTECTIVE_BREAKERS } from './agentCircuitBreakers.js';
import { effectiveWriteScope, WriteScope } from './pipeline/vibePipelineFile.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { readRolesFile } from './pipeline/vibeRolesFile.js';

// ── Types ────────────────────────────────────────────────────────────────────

export type SubagentType =
	// Roadmap-agent delegation roles
	| 'explore' | 'implement-step' | 'recover-or-skip'
	// Vibe Agents — curated role pack (VA). Read-only roles get a read-only tool whitelist.
	| 'orchestrator' | 'planner' | 'designer' | 'frontend-dev' | 'backend-dev' | 'code-reviewer' | 'qa' | 'security' | 'critic';
/**
 * Every role id, as data. The union above is the contract; this is the same list a runtime caller
 * can check a string against — a pipeline file names roles as plain text, and casting an unknown
 * string into the union would hand the tool whitelist an id nobody defined.
 */
export const SUBAGENT_TYPES: readonly SubagentType[] = [
	'explore', 'implement-step', 'recover-or-skip',
	'orchestrator', 'planner', 'designer', 'frontend-dev', 'backend-dev', 'code-reviewer', 'qa', 'security', 'critic',
];

export function isSubagentType(value: string): value is SubagentType {
	return (SUBAGENT_TYPES as readonly string[]).includes(value);
}

export type SubagentStatus = 'pending' | 'running' | 'completed' | 'failed' | 'stopped' | 'skipped' | 'disposed';

/** What the parent sends to spawn a subagent */
export interface SubagentHandoff {
	/** Unique id for correlation with parent plan/thread */
	parentThreadId: string;
	/** Type determines tool whitelist and system-appendix */
	type: SubagentType;
	/** Goal for this subagent (≤500 chars) */
	goal: string;
	/** Optional criteria to consider the goal achieved */
	acceptanceCriteria?: string;
	/** Explicit context items (file paths, refs) injected into the subagent's first message */
	contextItems?: string[];
	/**
	 * Image attachments handed to the subagent's first message (VA — vision routing, звено 2).
	 * Reuses the chat's `ChatImageAttachment` so the existing LLM-message converter base64-encodes
	 * them exactly as for the main thread. Only meaningful for roles whose resolved model supports
	 * vision — routing/gating of which role receives the image is a separate step.
	 */
	images?: readonly ChatImageAttachment[];
	/** Hard ceiling on tokens this subagent may spend; undefined = inherit parent remaining */
	maxTokens?: number;
	/** Hard ceiling on tool-call steps (anti-loop) */
	maxSteps?: number;
	/** Hard ceiling on wall-clock time (ms); 0 = no limit */
	maxWallClockMs?: number;
	/**
	 * Optional: run this subagent in an isolated git worktree (§ B.3 / § I.4).
	 * Only effective for 'implement-step' type.
	 * Phase 3b: actual worktree creation via IVibeGitWorktreeService.
	 */
	useWorktree?: boolean;
	/** Branch name hint for worktree (auto-generated if not provided) */
	worktreeBranch?: string;
	/**
	 * Caller-supplied key that makes a spawn repeatable-safe: while a run started with this key is
	 * still alive, spawning it again returns the SAME id instead of starting a second role. Without
	 * it a retried route step, a double click or a re-entrant orchestrator silently doubles the
	 * spend. Omit it when a fresh run is genuinely wanted every time.
	 */
	idempotencyKey?: string;
	/**
	 * Model to run this role on, overriding the per-role mapping. Set by «повторить на другой
	 * модели»; absent = the usual resolution (per-role → chat).
	 */
	modelSelection?: ModelSelection | null;
	/** Автоматический путь запуска: роль оркестрации или шаг пайплайна — для отказа тарифа «только вручную» */
	launchSource?: 'orchestration' | 'pipeline';
	/** Run this is a replay of — recorded so the two can be compared afterwards. */
	replayOfRunId?: string;
	/**
	 * This run is the cheap half of a cascade: a stronger model stands behind it.
	 *
	 * Marked at spawn because it is the denominator of «how often do we escalate», and that set —
	 * attempts that COULD have escalated — cannot be reconstructed afterwards.
	 */
	/** Границы записи шага пайплайна: куда этому прогону можно писать. Нет поля — без ограничений. */
	writeScope?: { readonly paths?: readonly string[]; readonly denyPaths?: readonly string[] };
	/**
	 * The `qa` write list the pipeline read from `.vibe/roles.json` ONCE, at the start of its run — so
	 * editing the file mid-run does not move the boundary between steps. Absent (delegation from the
	 * orchestrator, which no pipeline run wraps) — the file is read when this run starts.
	 */
	qaWritePaths?: readonly string[];
	cascadeDraft?: boolean;
	/** Set on the escalation run: which draft it replaced, and on what model that draft ran. */
	escalatedFrom?: { readonly runId: string; readonly model?: string };
	/**
	 * Keep this run's conversation after it ends, so `continuesRunId` can pick it up. Opt-in: a
	 * conversation is the largest thing a run holds, and most callers never come back to it. It is
	 * released with the run by `disposeSubagent`.
	 */
	keepTranscript?: boolean;
	/**
	 * Continue a finished run in its own conversation instead of starting a fresh one: `goal` becomes
	 * the next message to the same author. The run must still be registered, be of the same role and
	 * have been started with `keepTranscript`.
	 */
	continuesRunId?: string;
	/**
	 * A ready block with the changes this run is to judge — the diff a pipeline hands its judging
	 * steps. Kept out of `goal` on purpose: the goal goes to the ledger with every run, and forty
	 * thousand characters of diff per record would bury the journal.
	 */
	diff?: string;
	/** «Шаг 3/5 · волна «review»» when the run is a pipeline step — how the activity row names it. */
	pipelineStepLabel?: string;
}

/** Statuses that still hold the key — a finished run must not block a new attempt. */
const LIVE_SUBAGENT_STATUSES: ReadonlySet<string> = new Set(['pending', 'running']);

/**
 * Id of the live run started with `key`, or `undefined` when none is. Pure — the registry is
 * passed in, so the rule is unit-testable without a workbench.
 */
export function findLiveRunByIdempotencyKey(entries: readonly SubagentEntry[], key: string): string | undefined {
	if (!key) {
		return undefined;
	}
	return entries.find(entry => entry.handoff.idempotencyKey === key && LIVE_SUBAGENT_STATUSES.has(entry.status))?.id;
}

/**
 * Why `handoff` cannot continue the run it names, or `undefined` when it can. Pure — the prior run
 * and whether its conversation was kept are passed in, so the rule is testable without a workbench.
 */
export function continuationRefusal(handoff: Pick<SubagentHandoff, 'type' | 'continuesRunId'>, prior: SubagentEntry | undefined, transcriptKept: boolean): string | undefined {
	if (!handoff.continuesRunId) {
		return undefined;
	}
	if (!prior) {
		return `Продолжить прогон ${handoff.continuesRunId} нельзя: он уже освобождён.`;
	}
	if (prior.type !== handoff.type) {
		return `Продолжить прогон ${handoff.continuesRunId} нельзя: это роль «${prior.type}», а не «${handoff.type}».`;
	}
	if (!prior.result) {
		return `Продолжить прогон ${handoff.continuesRunId} нельзя: он ещё не закончился.`;
	}
	if (!transcriptKept) {
		return `Продолжить прогон ${handoff.continuesRunId} нельзя: его переписка не сохранялась.`;
	}
	return undefined;
}

/** Compact result returned to the parent — the summary is bounded by `RESULT_SUMMARY_MAX_CHARS`. */
export interface SubagentResult {
	subagentId: string;
	status: 'success' | 'failed' | 'stopped' | 'skipped';
	/** The end of the role's answer (see `summaryTail`), with the worktree note when there is one. */
	summary: string;
	/** Changed file paths (if any) */
	artifacts?: string[];
	/** Why it failed or was skipped */
	reason?: string;
	/** Hint for parent's next action */
	suggestedNext?: string;
	/** Token usage by this subagent */
	tokensUsed: number;
	/** Machine-readable stop cause when a limit ended the run — drives the resume policy. */
	stopCode?: SubagentStopReason;
	/** Provider-reported prompt/completion token sums (raw) — for cost display. */
	promptTokensUsed?: number;
	completionTokensUsed?: number;
	/** Prompt-cache reads inside `promptTokensUsed` — the saving, shown rather than silently applied. */
	cachedTokensUsed?: number;
	/** Model that actually ran the role. */
	providerName?: ProviderId;
	modelName?: string;
	/** Whether the result was truncated due to step/wall-clock limit */
	truncated?: boolean;
	/** Structured explore report (only for type='explore') */
	exploreReport?: ExploreSubagentReport;
	/**
	 * Where an isolated run left its committed work: its branch and worktree, and whether the branch
	 * was merged into the project. A pipeline reads it to show a judge work that is not in the open
	 * folder — an unmerged branch is invisible to a diff of the working tree.
	 */
	worktree?: { readonly branch: string; readonly path: string; readonly merged: boolean };
}

/**
 * Structured output from an explore-type subagent.
 * Parent receives this instead of the full tool-loop transcript.
 * All intermediate calls stay inside the subagent's isolated context.
 */
export interface ExploreSubagentReport {
	/** Discovered file paths relevant to the goal */
	paths: string[];
	/** Short code citations / function signatures (≤200 chars each) */
	citations: Array<{ path: string; snippet: string; lineHint?: number }>;
	/** 0.0–1.0 confidence the goal was fully achieved */
	confidence: number;
	/** True if step or wall-clock limit was hit before completion */
	truncated: boolean;
	/** What the parent should do if truncated (retry/widen/accept) */
	truncationSuggestion?: 'retry' | 'widen' | 'accept';
}

export interface SubagentEntry {
	id: string;
	type: SubagentType;
	status: SubagentStatus;
	parentThreadId: string;
	startedAt: number;
	handoff: SubagentHandoff;
	result?: SubagentResult;
	/** Live estimated tokens spent so far (updated per hop while `running`) — drives the chat spinner readout. */
	liveTokensUsed?: number;
	/** Resolved token quota for this run (`vibeide.subagent.maxTokens` or per-handoff) — the denominator in the readout. */
	tokenQuota?: number;
	/** Live completed steps (updated per hop while `running`) — the usual binding limit for weak models. */
	liveStepsDone?: number;
	/** Resolved step limit for this run — the denominator in the readout. */
	maxSteps?: number;
	/** Current absolute wall-clock deadline (unix ms; 0 = none) — drives the countdown in the readout. */
	deadlineAtMs?: number;
}

export const IVibeSubagentService = createDecorator<IVibeSubagentService>('vibeSubagentService');

export interface IVibeSubagentService {
	readonly _serviceBrand: undefined;

	/** Spawn a subagent and return its id. The subagent runs asynchronously. */
	spawn(handoff: SubagentHandoff): Promise<string>;

	/** Returns current status for a subagent by id */
	getStatus(subagentId: string): SubagentEntry | undefined;

	/** Returns all live (non-disposed) subagents for a parent thread */
	getByParentThread(parentThreadId: string): SubagentEntry[];

	/** Returns every subagent currently in the registry across all parent threads */
	getAll(): SubagentEntry[];

	/** Wait for a subagent to complete and receive its compact result */
	awaitResult(subagentId: string): Promise<SubagentResult>;

	/**
	 * Dispose a subagent — releases token quota, removes from registry. A run that has not finished is
	 * stopped, and whoever awaits its result receives `stopped` rather than waiting forever.
	 */
	disposeSubagent(subagentId: string): void;

	/**
	 * Why a run of `type` would be refused right now — a latched protective breaker or a spent role
	 * budget — or `undefined` when it may start. The same checks `spawn` makes, asked ahead: a pipeline
	 * wave starts whole or not at all, so it has to know before the first of its steps is spawned.
	 */
	launchRefusal(type: SubagentType): Promise<string | undefined>;

	/** Fired whenever a subagent's status changes */
	readonly onSubagentStatusChanged: Event<SubagentEntry>;

	/**
	 * Convenience: spawn a pre-configured 'explore' subagent.
	 * Uses read-only tool whitelist; does NOT merge intermediate calls into parent context.
	 * On limit hit: returns truncated ExploreSubagentReport with truncationSuggestion.
	 */
	spawnExplore(params: {
		parentThreadId: string;
		goal: string;
		contextItems?: string[];
		maxSteps?: number;
		maxWallClockMs?: number;
	}): Promise<{ subagentId: string; awaitResult: () => Promise<SubagentResult> }>;
}

// ── Constants ─────────────────────────────────────────────────────────────────

/**
 * Сколько собственного ответа роли остаётся, какой бы длинной ни вышла приписка про дерево.
 *
 * Путь дерева бывает длинным, и вычитание без пола дало бы отрицательный предел, а `slice` с ним режет
 * с конца — ответ роли превратился бы в огрызок.
 */
const MIN_RESULT_SUMMARY_CHARS = 120;

/** Длина темы коммита дерева: заголовок виден в каждом `git log --oneline`, задача роли длиннее. */
const WORKTREE_COMMIT_SUBJECT_CHARS = 72;
const DEFAULT_MAX_STEPS = 20;

// ── Tool whitelists per type ──────────────────────────────────────────────────

// Tool names MUST be real builtin tool ids (`builtinToolDefs` keys) — the Phase 3b runner
// enforces this whitelist at every call, so a phantom name here silently bricks the role.
// (Pre-3b these tables carried nonexistent names — list_dir/write_file/semantic_search/
// run_terminal_command — which the MVP stub never exercised.)
// `vibe_text_slop_check` only reads: a judging role runs it on the text under review — the reviewer
// brief of the shared `anti-slop` skill asks for it.
const READONLY_TOOLS: string[] = ['read_file', 'ls_dir', 'grep', 'glob', 'search_for_files', 'search_pathnames_only', 'docs_search', 'vibe_text_slop_check', 'watch_media'];
const FULL_TOOLS: string[] = [...READONLY_TOOLS, 'edit_file', 'rewrite_file', 'create_file_or_folder', 'run_command'];

const TOOL_WHITELIST: Record<SubagentType, string[]> = {
	'explore': READONLY_TOOLS,
	'implement-step': FULL_TOOLS,
	'recover-or-skip': ['read_file', 'run_command', 'grep'],
	// Vibe Agents (VA) — must mirror allowedTools in vibeSubagentRegistryService presets.
	// Read-only roles (orchestrator/planner/code-reviewer/security/critic) cannot write or run.
	'orchestrator': READONLY_TOOLS,
	'planner': READONLY_TOOLS,
	'code-reviewer': READONLY_TOOLS,
	'security': READONLY_TOOLS,
	// Judges another model's draft — the shared `cascade-review` pipeline names it, and VibeIDEA runs
	// it read-only. A critic that can edit turns «what is wrong here» into a second implementation.
	'critic': READONLY_TOOLS,
	'designer': FULL_TOOLS,
	'frontend-dev': FULL_TOOLS,
	'backend-dev': FULL_TOOLS,
	// Full tools, but the write scope is narrowed to tests by default — see `effectiveWriteScope`.
	'qa': FULL_TOOLS,
};

/** The runner request field, or nothing when there is no scope at all. */
function writeScopeField(scope: WriteScope | undefined): { writeScope?: WriteScope } {
	return scope ? { writeScope: scope } : {};
}

// ── Implementation ────────────────────────────────────────────────────────────

/**
 * Инструменты, которыми роль меняет проект.
 *
 * Список явный, а не «всё, кроме чтения»: новый пишущий инструмент должен попадать сюда
 * осознанно, иначе роль однажды получит право записи и останется без изоляции молча.
 */
const WRITING_TOOLS = new Set(['edit_file', 'rewrite_file', 'create_file_or_folder', 'run_command', 'write_file']);

/**
 * Whether a role can change the project: its whitelist holds a writing tool.
 *
 * Read off the whitelist rather than listed apart, so the two cannot drift. An unknown role counts as
 * writing: a pipeline decides by this which steps of a wave must write to separate places, and a
 * role nobody defined cannot be proven harmless.
 */
export function roleMayWrite(role: string): boolean {
	return !isSubagentType(role) || TOOL_WHITELIST[role].some(tool => WRITING_TOOLS.has(tool));
}

export class VibeSubagentService extends Disposable implements IVibeSubagentService {
	declare readonly _serviceBrand: undefined;

	private readonly _registry = new Map<string, SubagentEntry>();
	private readonly _waiters = new Map<string, { resolve: (r: SubagentResult) => void; reject: (e: Error) => void }>();
	/** Cancellation per live subagent (audit A) — disposeSubagent cancels the runner's loop. */
	private readonly _ctsById = new Map<string, CancellationTokenSource>();
	/** Conversations of finished runs that asked to keep them (`keepTranscript`), until disposed. */
	private readonly _transcripts = new Map<string, readonly ChatMessage[]>();

	private readonly _onStatusChanged = this._register(new Emitter<SubagentEntry>());
	readonly onSubagentStatusChanged: Event<SubagentEntry> = this._onStatusChanged.event;

	constructor(
		@ILogService private readonly _log: ILogService,
		@IConfigurationService private readonly _configuration: IConfigurationService,
		@IAuditLogService private readonly _audit: IAuditLogService,
		@IVibeConstraintsService private readonly _constraints: IVibeConstraintsService,
		@IVibeSubagentRunner private readonly _runner: IVibeSubagentRunner,
		@IVibeAgentRunLedgerService private readonly _ledger: IVibeAgentRunLedgerService,
		@IVibeideSettingsService private readonly _settings: IVibeideSettingsService,
		@IVibeSubagentRegistryService private readonly _roleRegistry: IVibeSubagentRegistryService,
		@IVibeCircuitBreakerService private readonly _breakers: IVibeCircuitBreakerService,
		@IFileService private readonly _fileService: IFileService,
		@IWorkspaceContextService private readonly _workspace: IWorkspaceContextService,
		@IVibeGitWorktreeService private readonly _worktrees: IVibeGitWorktreeService,
		@IVibeOrchestrationSandboxService private readonly _sandboxes: IVibeOrchestrationSandboxService,
	) {
		super();
	}

	async spawn(handoff: SubagentHandoff): Promise<string> {
		// Idempotency first: the same key must not buy a second run of the same work.
		if (handoff.idempotencyKey) {
			const existing = findLiveRunByIdempotencyKey(this.getAll(), handoff.idempotencyKey);
			if (existing) {
				this._log.info(`[VibeSubagent] Reusing live run ${existing} for idempotency key ${handoff.idempotencyKey}`);
				return existing;
			}
		}

		const id = `subagent-${handoff.type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

		const entry: SubagentEntry = {
			id,
			type: handoff.type,
			status: 'pending',
			parentThreadId: handoff.parentThreadId,
			startedAt: Date.now(),
			handoff,
		};
		this._registry.set(id, entry);
		this._ctsById.set(id, new CancellationTokenSource());

		// The registry dies with the window and `disposeSubagent` empties it; the ledger is what
		// answers "who did what" afterwards, so the run is recorded before it starts working.
		this._ledger.recordStarted({
			runId: id,
			epoch: this._ledger.epoch,
			fence: this._ledger.allocateFence(),
			role: entry.type,
			goal: handoff.goal,
			parentThreadId: handoff.parentThreadId,
			status: 'pending',
			startedAt: entry.startedAt,
			...(handoff.replayOfRunId ? { replayOfRunId: handoff.replayOfRunId } : {}),
			...(handoff.cascadeDraft ? { cascadeDraft: true } : {}),
			...(handoff.escalatedFrom ? {
				escalatedFromRunId: handoff.escalatedFrom.runId,
				...(handoff.escalatedFrom.model ? { escalatedFromModel: handoff.escalatedFrom.model } : {}),
			} : {}),
			...(handoff.continuesRunId ? { continuesRunId: handoff.continuesRunId } : {}),
		});

		this._log.info(`[VibeSubagent] Spawning ${handoff.type} subagent ${id} for thread ${handoff.parentThreadId}`);
		// `traceId` is the parent thread — the same value the chat thread writes on its own records —
		// and `spanId` is this run, shared by its start and its end. Without them a delegated run was
		// a separate island in the log, and «what did the turn cause» stopped at the handoff.
		this._audit.append({ actor: 'subagent', actorId: id, ts: Date.now(), action: 'subagent_spawned', ok: true, traceId: handoff.parentThreadId, spanId: id, meta: { subagentId: id, type: handoff.type, parentThreadId: handoff.parentThreadId } });

		// Cumulative role budget. `maxTokens` caps one run; this caps the role across many, so a
		// role that already spent its allowance does not start at all. The refusal is recorded as
		// a skipped run rather than thrown away — a run that did not happen for a reason is a fact
		// worth seeing in the dispatch panel.
		// A latched protective breaker stops roles too. The chat loop checks this before its own
		// run, but a role is spawned through here — and it is the role that What's New promises to
		// stop. Recorded as `skipped`, exactly like a spent budget: a run that did not happen for a
		// reason belongs in the dispatch panel, not in silence.
		const breakerRefusal = this._breakerRefusal();
		if (breakerRefusal) {
			this._completeWithResult(entry, {
				subagentId: id,
				status: 'skipped',
				summary: this._truncate(breakerRefusal, RESULT_SUMMARY_MAX_CHARS),
				reason: breakerRefusal,
				tokensUsed: 0,
			});
			return id;
		}

		// A continuation that cannot continue fails loudly: quietly starting a fresh conversation
		// would hand the rework to someone who never saw why the code is the way it is.
		const continuation = continuationRefusal(handoff, handoff.continuesRunId ? this._registry.get(handoff.continuesRunId) : undefined, handoff.continuesRunId ? this._transcripts.has(handoff.continuesRunId) : false);
		if (continuation) {
			this._completeWithFailure(entry, continuation);
			return id;
		}

		const refusal = await this._roleBudgetRefusal(handoff.type);
		if (refusal) {
			this._completeWithResult(entry, {
				subagentId: id,
				status: 'skipped',
				summary: this._truncate(refusal, RESULT_SUMMARY_MAX_CHARS),
				reason: refusal,
				tokensUsed: 0,
			});
			return id;
		}

		// Async execution — parent does not block; parent calls awaitResult() to get compact result.
		this._runSubagent(entry).catch(err => {
			this._log.error(`[VibeSubagent] ${id} unhandled error: ${err}`);
			this._completeWithFailure(entry, String(err));
		});

		return id;
	}

	getStatus(subagentId: string): SubagentEntry | undefined {
		return this._registry.get(subagentId);
	}

	getByParentThread(parentThreadId: string): SubagentEntry[] {
		return Array.from(this._registry.values()).filter(e => e.parentThreadId === parentThreadId && e.status !== 'disposed');
	}

	getAll(): SubagentEntry[] {
		return Array.from(this._registry.values());
	}

	awaitResult(subagentId: string): Promise<SubagentResult> {
		const entry = this._registry.get(subagentId);
		if (!entry) {
			return Promise.reject(new Error(`[VibeSubagent] Unknown subagent id: ${subagentId}`));
		}
		if (entry.result) {
			return Promise.resolve(entry.result);
		}
		return new Promise<SubagentResult>((resolve, reject) => {
			this._waiters.set(subagentId, { resolve, reject });
		});
	}

	disposeSubagent(subagentId: string): void {
		const entry = this._registry.get(subagentId);
		if (!entry) { return; }
		// Disposing a run that never reached an outcome IS the outcome — record it before the
		// registry entry goes, otherwise the run vanishes without a trace (the old behaviour).
		if (!entry.result) {
			this._ledger.recordUpdate({
				runId: subagentId,
				status: 'stopped',
				endedAt: Date.now(),
				stopCode: 'cancelled',
				tokensUsed: entry.liveTokensUsed,
				stepsDone: entry.liveStepsDone,
			});
		}
		entry.status = 'disposed';
		this._registry.delete(subagentId);
		this._transcripts.delete(subagentId);
		// Whoever awaits this run gets its end now. Dropping the waiter unresolved left the caller
		// waiting forever: stopping a pipeline step from the dispatch panel hung the whole pipeline.
		const waiter = this._waiters.get(subagentId);
		this._waiters.delete(subagentId);
		waiter?.resolve({
			subagentId,
			status: 'stopped',
			summary: 'Прогон остановлен, не закончившись.',
			reason: 'остановлен',
			tokensUsed: entry.liveTokensUsed ?? 0,
			stopCode: 'cancelled',
		});
		// Audit A: a live runner loop must die with its registry entry — cancel stops it at
		// the hop boundary and aborts the in-flight LLM request (no more token burn).
		const cts = this._ctsById.get(subagentId);
		if (cts) {
			cts.cancel();
			cts.dispose();
			this._ctsById.delete(subagentId);
		}
		this._log.info(`[VibeSubagent] Disposed ${subagentId}`);
	}

	async launchRefusal(type: SubagentType): Promise<string | undefined> {
		return this._breakerRefusal() ?? await this._roleBudgetRefusal(type);
	}

	async spawnExplore(params: {
		parentThreadId: string;
		goal: string;
		contextItems?: string[];
		maxSteps?: number;
		maxWallClockMs?: number;
	}): Promise<{ subagentId: string; awaitResult: () => Promise<SubagentResult> }> {
		const subagentId = await this.spawn({
			parentThreadId: params.parentThreadId,
			type: 'explore',
			goal: params.goal,
			contextItems: params.contextItems,
			maxSteps: params.maxSteps ?? DEFAULT_MAX_STEPS,
			maxWallClockMs: params.maxWallClockMs ?? 60_000, // default 60s wall-clock
		});
		return { subagentId, awaitResult: () => this.awaitResult(subagentId) };
	}

	// ── Private ─────────────────────────────────────────────────────────────

	/** The `qa` write list for this run: the pipeline's snapshot, or `.vibe/roles.json` read now. */
	private async _qaWritePathsFor(type: SubagentType, handoff: SubagentHandoff): Promise<readonly string[] | undefined> {
		if (type !== 'qa') {
			return undefined;
		}
		if (handoff.qaWritePaths) {
			return handoff.qaWritePaths;
		}
		const roles = await readRolesFile(this._fileService, this._workspace);
		for (const warning of roles.warnings) {
			this._log.warn(`[VibeSubagent] ${warning}`);
		}
		return roles.qaWritePaths;
	}

	/** Refusal text while a protective breaker is latched, or `undefined`. */
	private _breakerRefusal(): string | undefined {
		const blocking = PROTECTIVE_BREAKERS.filter(breaker => this._breakers.isBlocking(breaker));
		if (blocking.length === 0) {
			return undefined;
		}
		const reasons = blocking.map(breaker => this._breakers.snapshot(breaker).reason || breakerName(breaker)).join('; ');
		return `Роль не запущена: сработал защитный предохранитель — ${reasons}. Снимается командой «VibeIDE: Предохранители агента».`;
	}

	/**
	 * Refusal text when the role has no allowance left, or `undefined` when it may run.
	 * Reads the ledger, so the ceiling is enforced against what actually happened — including
	 * runs from earlier windows of the IDE.
	 */
	private async _roleBudgetRefusal(role: SubagentType): Promise<string | undefined> {
		const budgets = this._settings.state.tokenBudgetOfRole ?? {};
		const usdBudgets = this._settings.state.usdBudgetOfRole ?? {};
		// `perRun` is not checked here: it becomes this run's token quota once the model is known
		// (see the runner). Only the cumulative daily ceiling can refuse a launch outright.
		const hasUsdDay = typeof usdBudgets[role]?.perDay === 'number';
		if (!budgets[role] && !hasUsdDay) {
			return undefined;
		}
		const windowDays = this._configuration.getValue<number>('vibeide.subagent.budgetWindowDays');
		const days = typeof windowDays === 'number' && Number.isFinite(windowDays) && windowDays > 0 ? windowDays : 1;
		const runs = await this._ledger.getRuns();
		if (budgets[role]) {
			const state = evaluateRoleBudget(runs, role, budgets, Date.now(), days);
			if (state.exhausted) {
				return describeRoleBudgetRefusal(state, this._roleRegistry.getPreset(role).displayName, days);
			}
		}
		if (hasUsdDay) {
			const overrides = this._settings.state.overridesOfModel;
			const usdState = evaluateRoleUsdBudget(runs, role, usdBudgets, Date.now(), days,
				(provider, model) => provider && model ? getModelCapabilities(provider as ProviderId, model, overrides).cost : undefined);
			if (usdState.exhausted) {
				return describeRoleUsdRefusal(usdState, this._roleRegistry.getPreset(role).displayName, days);
			}
		}
		return undefined;
	}

	private async _runSubagent(entry: SubagentEntry): Promise<void> {
		entry.status = 'running';
		this._onStatusChanged.fire(entry);

		const handoff = entry.handoff;
		// The subagent's token quota is its OWN budget (config `vibeide.subagent.maxTokens`), NOT the
		// session remainder. Coupling to the remainder starved a role (and, in autonomous modes, every role)
		// the moment the parent had spent most of the session — the ~20k first-hop abort. The global
		// session guard (sendLLMMessageService) stays the backstop against overspend.
		const configuredQuota = this._configuration.getValue<number>('vibeide.subagent.maxTokens');
		const maxTokens = handoff.maxTokens ?? (typeof configuredQuota === 'number' && configuredQuota > 0 ? configuredQuota : DEFAULT_SUBAGENT_TOKEN_QUOTA);
		const maxSteps = handoff.maxSteps ?? DEFAULT_MAX_STEPS;
		const allowedTools = TOOL_WHITELIST[entry.type];

		// Live readout (chat spinner): expose the quotas now and stream per-hop spend below.
		entry.tokenQuota = Math.max(0, maxTokens);
		entry.liveTokensUsed = 0;
		entry.maxSteps = maxSteps;
		entry.liveStepsDone = 0;

		// Ceilings are part of the record: without them a stopped run reads as a failure instead of
		// "hit its budget". Live progress stays in memory — the ledger keeps milestones, not telemetry.
		this._ledger.recordUpdate({ runId: entry.id, status: 'running', tokenQuota: entry.tokenQuota, maxSteps });

		// Constraints / permissions are ALWAYS inherited from parent — never weakened.
		// The runner executes tools through the same IToolsService as the parent agent, so
		// every constraints check (checkWriteAllowed etc.) applies identically; on top of
		// that the runner enforces the role's tool whitelist at each call.
		const constraintsOk = !!this._constraints;

		// Изоляция: роль-исполнитель может работать в своём дереве git, а не в общей папке.
		// Включается либо просьбой вызывающего, либо настройкой — сама по себе не включается нигде:
		// дерево меняет то, где окажется работа, и решать это за пользователя нельзя.
		// Изолируется ЛЮБАЯ роль, которая умеет писать, а не только внутренний `implement-step`.
		//
		// Раньше условие проверяло один этот тип, и настройка, обещающая «запускать роль-исполнителя
		// в отдельном дереве», ничего не делала для ролей, которые пользователь видит: прогон
		// маршрута ролей 20.09.2026 с включённой настройкой дал `no-worktree` у backend-dev,
		// frontend-dev, code-reviewer, qa и designer. Сам `implement-step` скрыт от чата как
		// внутренний — то есть обещание не выполнялось ни в одном заметном человеку случае.
		//
		// Роль без права записи не изолируется намеренно: дерево нужно, чтобы правки не попали в
		// общую папку, а читающей роли класть туда нечего — лишнее дерево только мусорило бы.
		const canWrite = allowedTools.some(tool => WRITING_TOOLS.has(tool));
		const wantsWorktree = canWrite
			&& (handoff.useWorktree ?? this._configuration.getValue<boolean>('vibeide.subagent.worktree') === true);
		let worktree: WorktreeInfo | null = null;
		if (wantsWorktree) {
			worktree = await this._worktrees.createAgentWorktree(handoff.worktreeBranch || entry.id);
			if (!worktree) {
				// Изоляцию просили, а дерева нет. Пустить прогон в общую папку значило бы записать
				// туда, куда вызывающий записывать запретил, — и он об этом не узнает.
				this._completeWithResult(entry, {
					subagentId: entry.id,
					status: 'failed',
					summary: 'Изоляция запрошена, но рабочее дерево git не создано — прогон не начат.',
					artifacts: [],
					tokensUsed: 0,
					reason: 'Дерево не создано: занятое имя ветки, не-репозиторий или недоступный git. Подробности — в журнале «Worktree».',
				});
				return;
			}
		}
		const worktreeInfo = worktree ? `worktree=${worktree.branch} → ${worktree.path}` : 'no-worktree';

		this._log.info(`[VibeSubagent] ${entry.id} — type=${entry.type} maxTokens=${maxTokens} maxSteps=${maxSteps} tools=${allowedTools.join(',')} constraintsInherited=${constraintsOk} ${worktreeInfo}`);

		// Границы записи шага доезжают до песочницы: умолчание роли (у `qa` — только тесты)
		// подставляется ЗДЕСЬ, а не в пайплайне — делегирование от оркестратора пайплайн не проходит
		const writeScope = effectiveWriteScope(entry.type, handoff.writeScope, await this._qaWritePathsFor(entry.type, handoff));

		// Своя песочница на прогон: корень в рабочей папке проекта (или в дереве роли) и права по
		// списку инструментов роли. Правила доступа живут в сервисе песочниц, а не здесь
		const sandbox = this._sandboxes.open({
			runId: entry.id,
			role: entry.type,
			roleTitle: this._roleRegistry.getPreset(entry.type).displayName,
			allowedTools,
			...(worktree ? { root: worktree.path, isolated: true } : {}),
			...(writeScope ? { writeScope } : {}),
			...(worktree?.linked?.length ? { sharedFolders: worktree.linked } : {}),
		});

		// Phase 3b: the real headless tool-loop. Step / wall-clock / token limits are
		// enforced inside the runner at every iteration; the outcome is already compact.
		let outcome: SubagentRunOutcome;
		try {
			outcome = await this._runner.run({
				subagentId: entry.id,
				type: entry.type,
				goal: handoff.goal,
				acceptanceCriteria: handoff.acceptanceCriteria,
				contextItems: handoff.contextItems,
				images: handoff.images,
				allowedTools,
				sandbox,
				// Границы записи шага доезжают до раннера — именно там стоит проверка пути. Умолчание роли
				// (у `qa` — только тесты) подставляется ЗДЕСЬ, а не в пайплайне: делегирование от
				// оркестратора пайплайн не проходит, и границы там иначе не было бы вовсе.
				...writeScopeField(writeScope),
				...(worktree ? { runRoot: worktree.path } : {}),
				...(worktree?.linked?.length ? { sharedFolders: worktree.linked } : {}),
				maxSteps,
				maxTokensEst: Math.max(0, maxTokens),
				maxWallClockMs: handoff.maxWallClockMs ?? 0,
				modelSelection: handoff.modelSelection,
				launchSource: handoff.launchSource,
				cancellationToken: this._ctsById.get(entry.id)?.token,
				...(handoff.continuesRunId ? { transcript: this._transcripts.get(handoff.continuesRunId) } : {}),
				...(handoff.diff ? { diff: handoff.diff } : {}),
				onProgress: (tokensUsedEst, stepsDone, deadlineAtMs) => {
					// Per-hop live spend → chat spinner. Only while still running; terminal state
					// carries the final tokens in `result`.
					if (entry.status === 'running') {
						entry.liveTokensUsed = tokensUsedEst;
						entry.liveStepsDone = stepsDone;
						entry.deadlineAtMs = deadlineAtMs;
						this._onStatusChanged.fire(entry);
					}
				},
			});
		} finally {
			sandbox.release();
		}

		// Kept only while the run is registered: a continuation may start after a disposed run's id
		// is gone, and must then be refused rather than find a conversation nobody owns.
		if (handoff.keepTranscript && this._registry.has(entry.id)) {
			this._transcripts.set(entry.id, outcome.transcript);
		}

		// Работа роли фиксируется ВСЕГДА, чем бы прогон ни кончился: правки лежат в дереве
		// некоммитнутыми, а `merge` берёт коммиты — без коммита сливать было бы нечего, и упавший
		// прогон унёс бы свою работу в папку, о которой никто не вспомнит.
		const settled = worktree ? await this._settleWorktree(worktree, entry, outcome.status) : undefined;
		const worktreeNote = settled?.note ?? '';

		const result: SubagentResult = {
			subagentId: entry.id,
			status: outcome.status,
			// Приписка про дерево занимает место ВНУТРИ предела, а не сверх него: предел существует,
			// чтобы ответ роли оставался компактным, и обойти его собственной строкой было бы нечестно.
			summary: `${summaryTail(outcome.summary, Math.max(MIN_RESULT_SUMMARY_CHARS, RESULT_SUMMARY_MAX_CHARS - worktreeNote.length))}${worktreeNote}`,
			...(worktree && settled?.committed ? { worktree: { branch: worktree.branch, path: worktree.path, merged: settled.merged } } : {}),
			artifacts: outcome.artifacts,
			tokensUsed: outcome.tokensUsedEst,
			truncated: outcome.truncated || undefined,
			...(outcome.status !== 'success' ? { reason: outcome.stopReason } : {}),
			...(outcome.stopCode ? { stopCode: outcome.stopCode } : {}),
			...(outcome.promptTokensUsed ? { promptTokensUsed: outcome.promptTokensUsed } : {}),
			...(outcome.completionTokensUsed ? { completionTokensUsed: outcome.completionTokensUsed } : {}),
			...(outcome.cachedTokensUsed ? { cachedTokensUsed: outcome.cachedTokensUsed } : {}),
			...(outcome.providerName ? { providerName: outcome.providerName, modelName: outcome.modelName } : {}),
			...(outcome.exploreReport ? { exploreReport: outcome.exploreReport } : {}),
		};

		this._completeWithResult(entry, result);
	}

	/**
	 * Закрыть дерево прогона: коммит всегда, слияние — только под автопилотом и только на успехе.
	 *
	 * Под автопилотом человека у клавиатуры нет, и оставленная ветка означала бы, что работа не
	 * приземлилась вовсе. В обычном режиме решение «влить» принимает пользователь, поэтому дерево
	 * остаётся на месте, а строка ответа называет ветку — иначе найти работу будет негде.
	 *
	 * Кроме строки ответа возвращается, где работа осталась: закоммичена ли она и влита ли — пайплайн
	 * по этому показывает судящему шагу работу, которой нет в открытой папке.
	 */
	private async _settleWorktree(worktree: WorktreeInfo, entry: SubagentEntry, status: SubagentResult['status']): Promise<{ readonly note: string; readonly committed: boolean; readonly merged: boolean }> {
		const committed = await this._worktrees.commitAgentWorktree(worktree.id, `агент(${entry.type}): ${this._truncate(entry.handoff.goal, WORKTREE_COMMIT_SUBJECT_CHARS)}`);
		if (committed === 'nothing') {
			return { note: `\n\nРоль ничего не записала — дерево ${worktree.branch} осталось пустым.`, committed: false, merged: false };
		}
		if (committed === 'failed') {
			// Работа есть, но она не зафиксирована — сливать нечего, и молчать об этом нельзя.
			return { note: `\n\nЗафиксировать работу в ветке ${worktree.branch} не удалось — она лежит НЕЗАФИКСИРОВАННОЙ в дереве ${worktree.path}. Причина — в журнале «Worktree».`, committed: false, merged: false };
		}
		const autonomous = isAutonomousPermissionMode(this._settings.state.globalSettings.chatPermissionMode);
		if (status !== 'success' || !autonomous) {
			return { note: `\n\nРабота зафиксирована в ветке ${worktree.branch} (дерево ${worktree.path}) и НЕ влита в проект.`, committed: true, merged: false };
		}
		try {
			const outcome = await this._worktrees.mergeWorktree(worktree.id);
			switch (outcome.kind) {
				case 'merged':
					return { note: `\n\nВетка ${worktree.branch} влита в проект.`, committed: true, merged: true };
				case 'applied':
					// Дерево шло от снимка папки — работа ложится незакоммиченной, рядом с правками пользователя
					return { note: `\n\nРабота роли перенесена в папку проекта незакоммиченными правками (${outcome.files} файл.), дерево ${worktree.branch} убрано.`, committed: true, merged: true };
				case 'unchanged':
					return { note: `\n\nРабота роли не меняет папку проекта — переносить было нечего, дерево ${worktree.branch} убрано.`, committed: true, merged: true };
				case 'conflict':
					return { note: `\n\nРабота роли расходится с правками, сделанными в папке после её старта (${outcome.files.join(', ')}) — папка не тронута, работа в ветке ${worktree.branch}, дерево ${worktree.path} на месте.`, committed: true, merged: false };
			}
		} catch (e) {
			// Конфликт слияния — не потеря: дерево и ветка остаются, чинить есть чем.
			// Причина называется дословно: незавершённый перенос в папку — не конфликт, и совет «чините конфликт»
			// отправил бы человека не туда, где лежит настоящая причина
			const reason = e instanceof Error ? e.message : String(e);
			this._log.error(`[VibeSubagent] ${entry.id} — слияние ${worktree.branch} не прошло: ${reason}`);
			return { note: `\n\nСлить ветку ${worktree.branch} не удалось: ${reason}. Работа зафиксирована в ней, дерево ${worktree.path} на месте.`, committed: true, merged: false };
		}
	}

	private _completeWithResult(entry: SubagentEntry, result: SubagentResult): void {
		// The loop is over — release the cancellation source (dispose-after-complete is a no-op path).
		const cts = this._ctsById.get(entry.id);
		if (cts) {
			cts.dispose();
			this._ctsById.delete(entry.id);
		}
		entry.result = result;
		entry.status = result.status === 'success' ? 'completed' : (result.status === 'skipped' ? 'skipped' : (result.status === 'stopped' ? 'stopped' : 'failed'));
		this._onStatusChanged.fire(entry);
		this._ledger.recordUpdate({
			runId: entry.id,
			status: entry.status as AgentRunStatus,
			endedAt: Date.now(),
			tokensUsed: result.tokensUsed,
			cachedTokens: result.cachedTokensUsed,
			promptTokens: result.promptTokensUsed,
			completionTokens: result.completionTokensUsed,
			stepsDone: entry.liveStepsDone,
			artifacts: result.artifacts,
			stopCode: result.stopCode,
			provider: result.providerName,
			model: result.modelName,
			summary: result.summary,
			failureReason: result.status === 'success' ? undefined : result.reason,
		});
		this._audit.append({ actor: 'subagent', actorId: entry.id, ts: Date.now(), action: 'subagent_completed', ok: result.status === 'success', traceId: entry.handoff.parentThreadId, spanId: entry.id, meta: { subagentId: entry.id, status: result.status, tokensUsed: result.tokensUsed } });

		const waiter = this._waiters.get(entry.id);
		if (waiter) {
			this._waiters.delete(entry.id);
			waiter.resolve(result);
		}
	}

	private _completeWithFailure(entry: SubagentEntry, reason: string): void {
		this._completeWithResult(entry, {
			subagentId: entry.id,
			status: 'failed',
			summary: this._truncate(`Subagent failed: ${reason}`, RESULT_SUMMARY_MAX_CHARS),
			reason,
			tokensUsed: 0,
		});
	}

	private _truncate(s: string, max: number): string {
		return s.length > max ? s.slice(0, max - 1) + '…' : s;
	}
}

registerSingleton(IVibeSubagentService, VibeSubagentService, InstantiationType.Delayed);
