/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { isABuiltinToolName } from './prompt/prompts.js';
import { resolveToolClass, toolMatchesPlanHints } from './planToolDrift.js';
import type { PreFlightPlan } from './vibePreFlightService.js';

/**
 * Goal drift: is the agent's action still within the task plan?
 *
 * Per-step tool hints are checked before execution (`planToolDrift.ts`), but a plan is wider
 * than one step: an edit to a file no step names, an MCP call outside the step allowlist or a
 * side-effecting tool none of the steps mentions is a step away from the goal. The detector
 * below compares one executed action against ALL active steps of the plan and returns a
 * finding that the agent loop appends as a nudge (`goalDriftNudge`).
 *
 * The plan is the persistent plan (`PlanMessage` in the thread, `.vibe/plans/*.plan.md`);
 * the pre-flight shape is adapted by `planGoalFromPreFlight` so both plan sources are covered.
 */

export interface PlanGoalStepLike {
	stepNumber?: number;
	description?: string;
	tools?: readonly string[];
	files?: readonly string[];
	mcpServersAllow?: readonly string[];
	mcpToolsAllow?: readonly string[];
	disabled?: boolean;
}

export interface PlanGoalLike {
	summary?: string;
	steps: readonly PlanGoalStepLike[];
}

export interface PlanGoalAction {
	toolName: string;
	/** File path for file tools, command for terminal tools (see `actionTargetOf`). */
	target?: string;
	/** MCP server of the call, when the tool is an MCP tool. */
	mcpServerName?: string;
	/** Bare MCP tool name (`originalName`) when the model-facing name is `<server>_<tool>`. */
	originalToolName?: string;
}

export type PlanGoalDriftKind = 'tool-outside-plan' | 'file-outside-plan' | 'mcp-outside-allowlist';

export interface PlanGoalDriftFinding {
	readonly kind: PlanGoalDriftKind;
	readonly toolName: string;
	readonly target?: string;
	readonly mcpServerName?: string;
	/** Tools named by the plan's active steps — what the plan expected instead. */
	readonly plannedTools: readonly string[];
	/** Files named by the plan's active steps — where the work was planned to happen. */
	readonly plannedFiles: readonly string[];
	/** Steps that accept this tool (their `stepNumber` or 1-based position). */
	readonly stepNumbers: readonly number[];
}

const firstString = (params: Record<string, unknown>, keys: readonly string[]): string | undefined => {
	for (const key of keys) {
		const value = params[key];
		if (typeof value === 'string' && value.length > 0) {
			return value;
		}
	}
	return undefined;
};

const pathFromValue = (value: unknown): string | undefined => {
	if (typeof value === 'string' && value.length > 0) {
		return value;
	}
	if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		for (const key of ['fsPath', 'path']) {
			const path = record[key];
			if (typeof path === 'string' && path.length > 0) {
				return path;
			}
		}
	}
	return undefined;
};

/**
 * Extract what an action is aimed at: a command for terminal tools, a file path for file
 * tools, a query for search tools, and `undefined` when the params carry nothing recognisable.
 * Both validated params (a URI object) and raw model params (a string path) are accepted.
 */
export function actionTargetOf(toolName: string, params: unknown): string | undefined {
	if (!params || typeof params !== 'object') {
		return undefined;
	}
	const record = params as Record<string, unknown>;
	if (resolveToolClass(toolName) === 'terminal') {
		return firstString(record, ['command', 'cmd', 'nlInput', 'query', 'script']);
	}
	for (const key of ['uri', 'path', 'filePath', 'file_path', 'file', 'target_file', 'directory', 'dir', 'folder']) {
		const path = pathFromValue(record[key]);
		if (path) {
			return path;
		}
	}
	return firstString(record, ['query', 'pattern', 'search', 'url', 'source']);
}

const normalizePath = (path: string): string => path
	.replace(/\\/g, '/')
	.replace(/\/{2,}/g, '/')
	.replace(/^\.\//, '')
	.replace(/\/$/, '')
	.toLowerCase();

const globToRegExp = (pattern: string): RegExp => {
	const escaped = pattern
		.replace(/[.+^${}()|[\]\\]/g, '\\$&')
		.replace(/\*\*/g, '\u0000')
		.replace(/\*/g, '[^/]*')
		.replace(/\?/g, '[^/]')
		.replace(/\u0000/g, '.*');
	return new RegExp(`^${escaped}$`);
};

/** Does the target path belong to a plan file hint (exact, suffix, folder or glob)? */
export function pathMatchesPlanHint(hint: string, target: string): boolean {
	const a = normalizePath(hint);
	const b = normalizePath(target);
	if (!a || !b) {
		return false;
	}
	if (a === b) {
		return true;
	}
	if (a.includes('*') || a.includes('?')) {
		const re = globToRegExp(a);
		const relative = b.startsWith('/') ? b.slice(1) : b;
		if (re.test(b) || re.test(relative)) {
			return true;
		}
		// A relative glob also matches the tail of an absolute path (hint `src/**/*.ts` vs `/repo/src/a/b.ts`)
		for (let i = 0; i < b.length; i++) {
			if (b[i] === '/' && i + 1 < b.length && re.test(b.slice(i + 1))) {
				return true;
			}
		}
		return false;
	}
	if (b.endsWith(`/${a}`) || a.endsWith(`/${b}`)) {
		return true;
	}
	return b.startsWith(`${a}/`);
}

const collectHints = (steps: readonly PlanGoalStepLike[], key: 'tools' | 'files' | 'mcpServersAllow' | 'mcpToolsAllow'): string[] => {
	const out = new Set<string>();
	for (const step of steps) {
		for (const hint of step[key] ?? []) {
			const value = (hint ?? '').trim();
			if (value.length > 0) {
				out.add(value);
			}
		}
	}
	return [...out];
};

const stepLabel = (step: PlanGoalStepLike, index: number): number => step.stepNumber ?? index + 1;

const hasAllowlist = (step: PlanGoalStepLike): boolean =>
	(step.mcpServersAllow?.length ?? 0) > 0 || (step.mcpToolsAllow?.length ?? 0) > 0;

/** Mirrors `_mcpCallMatchesPlanAllowlist` in chatThreadService: empty list = no restriction. */
const mcpMatchesAllowlist = (action: PlanGoalAction, step: PlanGoalStepLike): boolean => {
	const srvAllow = step.mcpServersAllow ?? [];
	if (srvAllow.length > 0) {
		const server = (action.mcpServerName ?? '').toLowerCase();
		if (!server || !srvAllow.some(x => (x ?? '').toLowerCase().trim() === server)) {
			return false;
		}
	}
	const toolAllow = step.mcpToolsAllow ?? [];
	if (toolAllow.length > 0) {
		const tool = action.toolName.toLowerCase();
		const original = action.originalToolName?.toLowerCase();
		const ok = toolAllow.some(t => {
			const candidate = (t ?? '').toLowerCase().trim();
			return candidate.length > 0 && (candidate === tool || (original !== undefined && candidate === original));
		});
		if (!ok) {
			return false;
		}
	}
	return true;
};

/**
 * Compare one executed action with the plan. Returns a finding when the action falls outside
 * the plan's active steps, or `undefined` when it stays within them.
 *
 * - Builtin read-only tools and parameterless control tools (`vibe_complete`, …) never drift:
 *   orientation and completion are not steps away from the goal.
 * - A plan with no active steps (or no steps at all) is not a plan to drift from.
 * - Tool hints are matched across all active steps (a plan is a whole, not only the current step).
 * - A file action drifts only when the plan names files somewhere and the target matches none.
 */
export function detectPlanGoalDrift(action: PlanGoalAction, plan: PlanGoalLike | undefined): PlanGoalDriftFinding | undefined {
	if (!plan) {
		return undefined;
	}
	const indexed = plan.steps
		.map((step, index) => ({ step, index }))
		.filter(({ step }) => step && !step.disabled);
	if (indexed.length === 0 || !action.toolName) {
		return undefined;
	}

	const steps = indexed.map(({ step }) => step);
	const isBuiltin = isABuiltinToolName(action.toolName);
	const toolClass = resolveToolClass(action.toolName);
	if (isBuiltin && toolClass === 'read') {
		return undefined;
	}

	const plannedTools = collectHints(steps, 'tools');
	const plannedFiles = collectHints(steps, 'files');
	const matching = indexed.filter(({ step }) => toolMatchesPlanHints(action.toolName, step.tools));
	const matchingNumbers = matching.map(({ step, index }) => stepLabel(step, index));

	if (matching.length === 0) {
		return {
			kind: 'tool-outside-plan',
			toolName: action.toolName,
			target: action.target,
			mcpServerName: action.mcpServerName,
			plannedTools,
			plannedFiles,
			stepNumbers: indexed.map(({ step, index }) => stepLabel(step, index)),
		};
	}

	const isMcp = !isBuiltin || !!(action.mcpServerName && action.mcpServerName.length > 0);
	if (isMcp && matching.some(({ step }) => hasAllowlist(step))) {
		const allowed = matching.some(({ step }) => !hasAllowlist(step) || mcpMatchesAllowlist(action, step));
		if (!allowed) {
			return {
				kind: 'mcp-outside-allowlist',
				toolName: action.toolName,
				target: action.target,
				mcpServerName: action.mcpServerName,
				plannedTools,
				plannedFiles,
				stepNumbers: matchingNumbers,
			};
		}
	}

	if (isBuiltin && toolClass === 'edits' && action.target && plannedFiles.length > 0) {
		if (!plannedFiles.some(hint => pathMatchesPlanHint(hint, action.target!))) {
			return {
				kind: 'file-outside-plan',
				toolName: action.toolName,
				target: action.target,
				mcpServerName: action.mcpServerName,
				plannedTools,
				plannedFiles,
				stepNumbers: matchingNumbers,
			};
		}
	}

	return undefined;
}

/**
 * Adapt the pre-flight plan (`common/vibePreFlightService.ts`) to the shape the detector reads.
 * `file_write` is compared by the edits class (`edit_file` hints), `shell_command` by the
 * terminal class, `file_read` stays a read; `mcp_call` has no tool name in the pre-flight
 * shape, so its step accepts any tool and only its declared files list constrains it.
 */
export function planGoalFromPreFlight(plan: Pick<PreFlightPlan, 'steps'>): PlanGoalLike {
	return {
		steps: plan.steps.map((step, index) => ({
			stepNumber: index + 1,
			description: step.description,
			tools: step.type === 'file_write' ? ['edit_file']
				: step.type === 'shell_command' ? ['run_command']
					: step.type === 'file_read' ? ['read_file']
						: undefined,
			files: step.filePaths,
		})),
	};
}
