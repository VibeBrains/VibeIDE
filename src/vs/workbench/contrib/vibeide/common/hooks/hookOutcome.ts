/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VibeHook, VibeHookEvent } from './hookConfig.js';
import type { VibeDecisionOutcome } from './geminiDecision.js';

/**
 * What a finished hook process means.
 *
 * The exit code is the contract, deliberately narrow:
 *
 * - **0** — allowed. Anything the hook printed becomes a note for the agent (a linter that fixed
 *   formatting should be able to say so).
 * - **2** — refused, with a reason. Chosen rather than 1 because 1 is what every broken script
 *   returns: a missing binary, a syntax error, a wrong path. If 1 blocked the agent, a typo in a
 *   hook would quietly lock the project.
 * - **anything else, a timeout, a spawn failure** — the hook is broken, and a broken check must
 *   not stop work. It is reported loudly and treated as "no opinion".
 *
 * That asymmetry is the safety property: a project can stop the agent only on purpose.
 *
 * The fail-open default stays, but the hook's author may opt out: `"onFailure": "block"` turns a
 * broken hook into a refusal, so a project that relies on its check runs nothing when the check is
 * unavailable. The default must not change: a missing binary or a typo would otherwise lock the project.
 *
 * One exception to "0 = allowed": a hook ported from Claude Code refuses with JSON on stdout and
 * keeps the code at 0 (see {@link foreignDecisionOf}). Read by the exit code alone, its refusal
 * reached the agent as advice while the action went through — so a deliberate "no" is honoured
 * whichever of the two contracts it is written in.
 */

/** Exit code a hook uses to refuse. */
export const VIBE_HOOK_REFUSE_EXIT_CODE = 2;

/** Longest hook output carried back to the agent; the rest is cut with a marker. */
export const VIBE_HOOK_OUTPUT_LIMIT = 4000;

export interface VibeHookRun {
	readonly hook: VibeHook;
	/** `undefined` when the process could not be started or was killed by the timeout. */
	readonly exitCode: number | undefined;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
	readonly durationMs: number;
}

export type VibeHookVerdict =
	/** Nothing to say — the hook passed silently. */
	| { readonly kind: 'ok' }
	/** Passed and printed something worth handing to the agent. */
	| { readonly kind: 'note'; readonly text: string }
	/** Refused on purpose (exit 2, or a refusal written the way Claude Code writes it). For `preToolUse` the call must not happen. */
	| { readonly kind: 'refuse'; readonly text: string }
	/** The hook itself is broken; work continues and the user is told. */
	| { readonly kind: 'broken'; readonly text: string };

/** A decision printed by a hook written for Claude Code, where the exit code stays 0. */
export interface VibeForeignVerdict {
	readonly decision: 'refuse' | 'allow' | 'ask';
	readonly reason: string | undefined;
}

function trim(text: string): string {
	const flat = text.trim();
	return flat.length > VIBE_HOOK_OUTPUT_LIMIT ? `${flat.slice(0, VIBE_HOOK_OUTPUT_LIMIT)}\n… вывод обрезан` : flat;
}

function name(hook: VibeHook): string {
	return hook.label ?? (hook.kind === 'gemini-decision' ? (hook.question ?? 'вопрос модели') : hook.command);
}

function text(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const flat = value.trim();
	return flat.length ? flat : undefined;
}

function verdictFor(decision: string, reason: string | undefined): VibeForeignVerdict | undefined {
	switch (decision.toLowerCase()) {
		case 'deny':
		case 'block':
			return { decision: 'refuse', reason };
		case 'allow':
		case 'approve':
			return { decision: 'allow', reason };
		case 'ask':
			return { decision: 'ask', reason };
		default:
			return undefined;
	}
}

/**
 * The decision of a hook written for Claude Code, or `undefined` when stdout is an ordinary note.
 *
 * The JSON test is theirs verbatim — stdout is a decision only when it starts with `{` and ends
 * with `}` — so one hook behaves the same in both hosts and a note that merely mentions JSON stays
 * a note. Only documented shapes count: `hookSpecificOutput.permissionDecision`, the older
 * top-level `decision`, and `continue: false`, which is their way to say "stop here".
 */
export function foreignDecisionOf(stdout: string): VibeForeignVerdict | undefined {
	const flat = stdout.trim();
	if (!flat.startsWith('{') || !flat.endsWith('}')) {
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(flat);
	} catch {
		return undefined;
	}
	if (typeof parsed !== 'object' || parsed === null) {
		return undefined;
	}
	const root = parsed as Record<string, unknown>;
	const specific = root['hookSpecificOutput'];
	if (typeof specific === 'object' && specific !== null) {
		const permission = (specific as Record<string, unknown>)['permissionDecision'];
		if (typeof permission === 'string') {
			return verdictFor(permission, text((specific as Record<string, unknown>)['permissionDecisionReason']));
		}
	}
	const decision = root['decision'];
	if (typeof decision === 'string') {
		return verdictFor(decision, text(root['reason']));
	}
	if (root['continue'] === false) {
		return { decision: 'refuse', reason: text(root['stopReason']) };
	}
	return undefined;
}

/**
 * A hook that failed: work goes on, unless its author asked otherwise with `"onFailure": "block"`
 * Then the failure is a refusal — the action it guarded must not happen without the check
 */
function failureVerdict(hook: VibeHook, brokenText: string, why: string): VibeHookVerdict {
	if (hook.onFailure === 'block') {
		return { kind: 'refuse', text: `Хук «${name(hook)}» упал: ${why}, а его владелец велел блокировать при сбое.` };
	}
	return { kind: 'broken', text: brokenText };
}

/** Turns a finished process into a verdict. */
export function verdictOf(run: VibeHookRun): VibeHookVerdict {
	if (run.timedOut) {
		const why = `не уложился в ${run.hook.timeoutMs} мс и был остановлен`;
		return failureVerdict(run.hook, `Хук «${name(run.hook)}» ${why}. Работа продолжается: сломанный хук не должен блокировать агента.`, why);
	}
	if (run.exitCode === undefined) {
		const why = `не запустился: ${trim(run.stderr) || 'причина неизвестна'}`;
		return failureVerdict(run.hook, `Хук «${name(run.hook)}» ${why}.`, why);
	}
	if (run.exitCode === VIBE_HOOK_REFUSE_EXIT_CODE) {
		const said = trim(run.stderr) || trim(run.stdout);
		return { kind: 'refuse', text: said || `Хук «${name(run.hook)}» отклонил действие без объяснения.` };
	}
	if (run.exitCode !== 0) {
		const said = trim(run.stderr) || trim(run.stdout);
		const why = `завершился с кодом ${run.exitCode}${said ? `: ${said}` : ''}`;
		return failureVerdict(run.hook, `Хук «${name(run.hook)}» завершился с кодом ${run.exitCode} (отказ — это код ${VIBE_HOOK_REFUSE_EXIT_CODE}). ${said}`.trim(), why);
	}
	const foreign = foreignDecisionOf(run.stdout);
	if (foreign) {
		switch (foreign.decision) {
			case 'refuse':
				return { kind: 'refuse', text: foreign.reason ? trim(foreign.reason) : `Хук «${name(run.hook)}» отклонил действие без объяснения.` };
			// Ответ машине, а не сообщение агенту: показать {"decision":"allow"} заметкой — значит
			// класть JSON перед моделью на каждом разрешённом вызове.
			case 'allow':
				return { kind: 'ok' };
			// Третьего ответа у нас нет, а молчаливое «разрешено» потеряло бы намерение хука.
			case 'ask':
				return { kind: 'broken', text: `Хук «${name(run.hook)}» просит спросить человека: это решение «ask» из формата Claude Code, а наш хук отвечает только «можно» (код 0) или «нельзя» (код 2). Действие не остановлено — дальше решает режим разрешений.` };
		}
	}
	const said = trim(run.stdout);
	return said ? { kind: 'note', text: said } : { kind: 'ok' };
}

function unavailableWhy(outcome: Extract<VibeDecisionOutcome, { readonly kind: 'unavailable' }>): string {
	switch (outcome.reason) {
		case 'config':
			return 'адрес Decisions API не настроен';
		case 'timeout':
			return `модель не ответила${outcome.detail ? ` за ${outcome.detail}` : ''}`;
		case 'http':
			return `сервис решений Gemini ответил ошибкой${outcome.detail ? ` (${outcome.detail})` : ''}`;
		case 'network':
			return 'запрос к сервису решений Gemini не удался';
		case 'unreadable-answer':
			return 'ответ модели не разобран как «да» или «нет»';
	}
}

/**
 * Turns a decision-hook answer into the same verdict language as a command hook: «да» refuses
 * (for `preToolUse` and `pipelineStepEnd` the action does not happen), «нет» passes silently.
 *
 * Unavailability is deliberately NOT routed through `failureVerdict`: an unavailable model must
 * behave as before the hook existed, so even `"onFailure": "block"` cannot
 * turn a missing answer into a refusal — a timeout or an unconfigured endpoint must not lock work.
 */
export function decisionVerdictOf(hook: VibeHook, outcome: VibeDecisionOutcome): VibeHookVerdict {
	if (outcome.kind === 'answered') {
		if (outcome.answer === 'да') {
			const question = hook.question ? ` на вопрос: ${hook.question}` : '';
			return { kind: 'refuse', text: `Модель-классификатор ответила «да»${question}` };
		}
		return { kind: 'ok' };
	}
	const why = unavailableWhy(outcome);
	return { kind: 'broken', text: `Хук «${name(hook)}» не получил ответа модели (${why}). Работа продолжается: без ответа модели хук не блокирует.` };
}

export interface VibeHookDecision {
	/**
	 * True when a refusal stops something that has not happened yet: the tool call (`preToolUse`) or
	 * the acceptance of a step's result (`pipelineStepEnd`, which then escalates the step
	 * or runs the next `escalation` step).
	 */
	readonly blocked: boolean;
	/**
	 * At least one hook ran to an answer: allowed (exit 0) or refused (exit 2)
	 *
	 * A broken hook does not count — it has no opinion, the same as no hook at all
	 * Without this field «no hook» and «exit 0 with nothing to say» look the same
	 * To a gate they mean opposite things: nothing judged the result, or it was judged and accepted
	 */
	readonly ran: boolean;
	/** Text handed to the agent, or `undefined` when the hooks had nothing to say. */
	readonly agentMessage: string | undefined;
	/** Problems with the hooks themselves, for the user rather than the model. */
	readonly brokenHooks: readonly string[];
}

/**
 * Folds the verdicts of one event into a single decision.
 *
 * A refusal wins over notes: if any hook said no, the agent must hear the no first — a list where
 * "запрещено" sits among three informational lines gets acted on as if it were advice.
 */
export function decideHooks(event: VibeHookEvent, verdicts: readonly VibeHookVerdict[]): VibeHookDecision {
	const refusals = verdicts.filter(v => v.kind === 'refuse').map(v => v.text);
	const notes = verdicts.filter(v => v.kind === 'note').map(v => v.text);
	const broken = verdicts.filter(v => v.kind === 'broken').map(v => v.text);
	const ran = verdicts.some(v => v.kind !== 'broken');

	if (refusals.length) {
		const head = event === 'preToolUse'
			? 'Действие остановлено проверкой проекта:'
			: 'Проверка проекта нашла проблему в том, что только что сделано:';
		// The cascade gate blocks too: its refusal is the whole point of the event, and read as a mere
		// note it let every draft through — the hook's exit code 2 escalated nothing.
		return { blocked: event === 'preToolUse' || event === 'pipelineStepEnd', ran, agentMessage: [head, ...refusals].join('\n'), brokenHooks: broken };
	}
	return { blocked: false, ran, agentMessage: notes.length ? notes.join('\n') : undefined, brokenHooks: broken };
}
