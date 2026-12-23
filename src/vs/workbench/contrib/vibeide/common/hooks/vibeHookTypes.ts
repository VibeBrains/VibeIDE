/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import type { GuestFailureClass } from '../llmErrorRetry.js';
import { VibeHookEvent, VibeHookConfig } from './hookConfig.js';
import { VibeHookDecision } from './hookOutcome.js';
import type { VibeDecisionOutcome, VibeGeminiDecisionRequest } from './geminiDecision.js';
import { ToolTrailView } from './toolCallTrail.js';

export const VIBE_HOOKS_CHANNEL = 'vibeide-channel-hooks';

/** Configuration keys of project hooks. */
export const VibeHooksConfigKeys = {
	section: 'vibeide.hooks',
	enabled: 'vibeide.hooks.enabled',
	geminiDecisionEnabled: 'vibeide.hooks.geminiDecision.enabled',
	trailLength: 'vibeide.hooks.trailLength',
	trailMinutes: 'vibeide.hooks.trailMinutes',
	sequenceWindowSeconds: 'vibeide.hooks.sequenceWindowSeconds',
} as const;

/** What a hook reads from stdin. Stable shape: hooks are user scripts, not our code. */
export interface VibeHookPayload {
	readonly event: VibeHookEvent;
	/** Tool being called, absent for `turnEnd`. */
	readonly tool?: string;
	/** Raw tool parameters as the model produced them. */
	readonly params?: { readonly [name: string]: unknown };
	/** Absolute path of the workspace folder the hook runs in. */
	readonly cwd: string;
	/** Files changed during the turn (`turnEnd`) or by the pipeline step being judged (`pipelineStepEnd`). */
	readonly changedFiles?: readonly string[];
	/**
	 * Calls that came before this one, oldest first.
	 *
	 * The reason a hook can judge a SEQUENCE and not just a call: «read a secret, then run a
	 * command» is dangerous in a way neither half is. Tool names and target paths only — arguments
	 * and command lines never travel, the same line the audit log draws.
	 */
	readonly recent?: readonly ToolTrailView[];
	/** Cascade context — only for `pipelineStepEnd`. */
	readonly pipeline?: string;
	readonly step?: number;
	readonly role?: string;
	/** The model of the judged result, as `провайдер/модель`; absent when the step ran on its role's default. */
	readonly model?: string;
	/** The wave the step runs in — the hook is asked about each step of a wave on its own. */
	readonly wave?: string;
	/**
	 * The result the gate is judging, truncated. Full text is not sent: a hook decides on a sample,
	 * and a megabyte through stdin is a way to hang the turn, not to inform the script.
	 */
	readonly answer?: string;
	/** Guest agent id in `.vibe/agents.json` — only for a guest's `turnEnd`. */
	readonly agentId?: string;
	/** Why the provider failed a guest turn, named by a class rather than a raw error line — only for a failed guest `turnEnd`. */
	readonly failureClass?: GuestFailureClass;
	/** How long the failed guest turn waited before giving up, when its error named the wait. */
	readonly failureTimeoutMs?: number;
	/** The failure class a guest turn has just recovered from — only for the first successful `turnEnd` after a failure. */
	readonly recoveredAfter?: GuestFailureClass;
}

export interface VibeHookRunRequest {
	readonly command: string;
	readonly cwd: string;
	readonly timeoutMs: number;
	readonly event: VibeHookEvent;
	readonly toolName: string | undefined;
	readonly payload: VibeHookPayload;
}

export interface VibeHookProcessResult {
	/** `undefined` when the process never started or was killed on timeout. */
	readonly exitCode: number | undefined;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
	readonly durationMs: number;
}

/** Main-process side: spawning is not available in a window. */
export interface IVibeHooksMain {
	runHook(request: VibeHookRunRequest): Promise<VibeHookProcessResult>;
	/** Asks a `protocol: "gemini"` provider's Decisions API one yes/no question with a timeout. */
	runDecision(request: VibeGeminiDecisionRequest): Promise<VibeDecisionOutcome>;
}

export const IVibeHooksService = createDecorator<IVibeHooksService>('vibeHooksService');

/**
 * Window-side facade over project hooks. Declared here rather than next to its implementation so
 * the chat loop (`browser/`) can depend on it without reaching into the electron layer.
 */
export interface IVibeHooksService {
	readonly _serviceBrand: undefined;
	/**
	 * Runs the hooks attached to this moment and folds them into one decision.
	 * Never throws: a failure inside the hook machinery must not take the turn down with it.
	 */
	run(event: VibeHookEvent, context: { toolName?: string; params?: { [name: string]: unknown }; mcpServerName?: string; changedFiles?: readonly string[]; pipeline?: string; step?: number; role?: string; model?: string; wave?: string; answer?: string; agentId?: string; failureClass?: GuestFailureClass; failureTimeoutMs?: number; recoveredAfter?: GuestFailureClass }): Promise<VibeHookDecision>;
	/** Hooks declared by the project right now, for the settings panel and the doctor. */
	readConfig(): Promise<VibeHookConfig>;
}
