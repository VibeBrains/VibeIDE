/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { safeParseConfigJson } from '../vibeConfigJsonParser.js';
import { builtinToolDefs } from '../prompt/tools/index.js';

/**
 * Project hooks — deterministic commands the project runs around the agent's own loop.
 *
 * A hook is not another prompt. Rules ask the model to behave; a hook runs whatever the project
 * already trusts — a linter, a policy script, a test — and its exit code decides. That difference
 * is the whole point: "never touch migrations" is a wish, a `preToolUse` hook that exits 2 on a
 * path under `migrations/` is a fact.
 *
 * This module is the format and its parsing: no IO, no process spawning, so a malformed file and
 * every matching rule can be tested without a workspace.
 */

/** Points in the loop a project can attach to. */
export type VibeHookEvent =
	/** Before a tool runs. Exit 2 refuses the call and hands the reason to the agent. */
	| 'preToolUse'
	/** After a tool ran. Exit 2 does not undo it — it tells the agent to fix what it just did. */
	| 'postToolUse'
	/** After a turn finished (the agent stopped calling tools). */
	| 'turnEnd'
	/**
	 * After every successful pipeline step
	 * And after the cheap draft of an `escalateTo` step, before the step decides to escalate
	 *
	 * The acceptance gate of both cascades: exit 0 accepts the result and the expensive model is not called
	 * Exit 2 rejects it — the step escalates to `escalateTo`, or the next `escalation` step runs
	 * The alternative gate is asking a model whether its own answer was good enough, and that question has one answer
	 * `tools` does not apply — the event is not about a tool call
	 */
	| 'pipelineStepEnd';

export const VIBE_HOOK_EVENTS: readonly VibeHookEvent[] = ['preToolUse', 'postToolUse', 'turnEnd', 'pipelineStepEnd'];

/** Default ceiling for one hook, in milliseconds. A hook is a check, not a build. */
export const VIBE_HOOK_DEFAULT_TIMEOUT_MS = 30000;

/** Hard ceiling: a project cannot ask for an unbounded hook, or a typo would hang every turn. */
export const VIBE_HOOK_MAX_TIMEOUT_MS = 300000;

/** Что хук делает со своим сбоем: работа идёт дальше или действие отменяется */
export type VibeHookOnFailure = 'continue' | 'block';

/** Допустимые значения `onFailure`; неизвестное читается как `continue` с предупреждением */
export const VIBE_HOOK_ON_FAILURE_VALUES: readonly VibeHookOnFailure[] = ['continue', 'block'];

/**
 * How a hook reaches its verdict: a project command (the default), or a binary question to a
 * Gemini Decisions API classifier. Both end in the same allow/refuse/broken contract.
 */
export type VibeHookKind = 'command' | 'gemini-decision';

/** Допустимые значения `kind`; отсутствие поля — `command` */
export const VIBE_HOOK_KINDS: readonly VibeHookKind[] = ['command', 'gemini-decision'];

export interface VibeHook {
	readonly event: VibeHookEvent;
	/** Вид хука: команда проекта (по умолчанию) или вопрос модели «да/нет» */
	readonly kind: VibeHookKind;
	/** Shell command. Runs with the workspace folder as its working directory. Empty for `gemini-decision`. */
	readonly command: string;
	/** Вопрос модели для вида `gemini-decision`; для команды не используется */
	readonly question?: string;
	/**
	 * Tool names this hook applies to; empty means every tool. Ignored for `turnEnd`.
	 * Matching is exact — a glob would quietly widen a rule the author wrote to be narrow.
	 */
	readonly tools: readonly string[];
	readonly timeoutMs: number;
	/** Human note shown in the IDE and to the agent when the hook refuses something. */
	readonly label: string | undefined;
	/**
	 * Что делать, если хук упал: не запустился, не уложился в таймаут или вернул не тот код
	 * `continue` (по умолчанию) — работа идёт дальше, как всегда; `block` — действие отменяется
	 */
	readonly onFailure: VibeHookOnFailure;
}

export interface VibeHookConfig {
	readonly hooks: readonly VibeHook[];
	/** Problems found while reading: reported, never silently dropped. */
	readonly problems: readonly string[];
}

const EMPTY: VibeHookConfig = { hooks: [], problems: [] };

/**
 * Имена инструментов, которые агент на самом деле вызывает.
 *
 * Реестр один — тот же, из которого строятся описания инструментов для модели: второй список
 * разошёлся бы с первым, и предупреждение ругалось бы на живой инструмент
 */
const KNOWN_AGENT_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(builtinToolDefs));

function asString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Parses `.vibe/hooks.json`.
 *
 * Unknown fields are ignored (the file must survive a newer VibeIDE), but a malformed **hook** is
 * dropped with a stated reason rather than half-applied: a hook that runs differently from what
 * its author wrote is worse than one that does not run.
 */
export function parseHookConfig(raw: string): VibeHookConfig {
	if (!raw.trim()) {
		return EMPTY;
	}
	// JSONC, not JSON: the seeded file explains each hook in a comment beside the line it explains,
	// and a strict parser would fail on the very first one.
	const result = safeParseConfigJson(raw);
	if (!result.ok) {
		return { hooks: [], problems: [`Файл не читается как JSON: ${result.reason}`] };
	}
	const list = (result.value as { hooks?: unknown })?.hooks;
	if (!Array.isArray(list)) {
		return { hooks: [], problems: ['Ожидался объект с массивом «hooks».'] };
	}

	const hooks: VibeHook[] = [];
	const problems: string[] = [];
	list.forEach((item, index) => {
		const record = item as Record<string, unknown> | null;
		// `active: false` describes a hook without running it — how the shipped seed stays inert.
		//
		// Checked FIRST, before the entry is validated at all: a disabled hook is not going to fire,
		// so complaining about its event helps nobody. It also lets the shared `.vibe` set carry a
		// disabled hook for an event only the sibling product implements without VibeIDE reporting
		// the seed as broken. Default is `true`: a file written by a human is written to work.
		if (record?.['active'] === false) {
			return;
		}
		const event = asString(record?.['event']) as VibeHookEvent | undefined;
		if (!event || !VIBE_HOOK_EVENTS.includes(event)) {
			problems.push(`Хук №${index + 1}: неизвестное событие «${String(record?.['event'])}». Допустимо: ${VIBE_HOOK_EVENTS.join(', ')}.`);
			return;
		}
		const rawKind = record?.['kind'];
		let kind: VibeHookKind = 'command';
		if (rawKind !== undefined) {
			if (rawKind === 'command' || rawKind === 'gemini-decision') {
				kind = rawKind;
			} else {
				problems.push(`Хук №${index + 1}: неизвестный вид «${String(rawKind)}». Допустимо: ${VIBE_HOOK_KINDS.join(', ')}.`);
				return;
			}
		}
		const command = asString(record?.['command']);
		const question = asString(record?.['question']);
		if (kind === 'gemini-decision') {
			if (!question) {
				problems.push(`Хук №${index + 1}: для вида gemini-decision нужен вопрос «question».`);
				return;
			}
			if (command) {
				problems.push(`Хук №${index + 1}: «command» не применяется к виду gemini-decision — поле проигнорировано.`);
			}
		} else if (!command) {
			problems.push(`Хук №${index + 1}: пустая команда.`);
			return;
		}
		const rawTools = record?.['tools'];
		const tools = Array.isArray(rawTools) ? rawTools.map(asString).filter((t): t is string => !!t) : [];
		if ((event === 'turnEnd' || event === 'pipelineStepEnd') && tools.length) {
			problems.push(`Хук №${index + 1}: «tools» не применяется к событию ${event} — список проигнорирован.`);
		}
		const rawTimeout = record?.['timeoutMs'];
		let timeoutMs = typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) ? Math.floor(rawTimeout) : VIBE_HOOK_DEFAULT_TIMEOUT_MS;
		if (timeoutMs <= 0) {
			timeoutMs = VIBE_HOOK_DEFAULT_TIMEOUT_MS;
		}
		if (timeoutMs > VIBE_HOOK_MAX_TIMEOUT_MS) {
			problems.push(`Хук №${index + 1}: таймаут ${timeoutMs} мс урезан до ${VIBE_HOOK_MAX_TIMEOUT_MS} мс.`);
			timeoutMs = VIBE_HOOK_MAX_TIMEOUT_MS;
		}
		const toolsApply = event !== 'turnEnd' && event !== 'pipelineStepEnd';
		const label = asString(record?.['label']);
		const rawOnFailure = record?.['onFailure'];
		let onFailure: VibeHookOnFailure = 'continue';
		if (rawOnFailure !== undefined) {
			if (rawOnFailure === 'continue' || rawOnFailure === 'block') {
				onFailure = rawOnFailure;
			} else {
				problems.push(`Хук №${index + 1}: неизвестное значение onFailure «${String(rawOnFailure)}» — считается «continue».`);
			}
		}
		// Хук с чужим именем инструмента не сработает никогда: предупреждаем, но не выбрасываем —
		// имя может принадлежать инструменту будущей версии, а файл обязан пережить обновление
		for (const tool of toolsApply ? tools : []) {
			if (!KNOWN_AGENT_TOOL_NAMES.has(tool)) {
				problems.push(`Хук №${index + 1} «${label ?? question ?? command}» никогда не сработает: matcher «${tool}» не совпадает ни с одним инструментом агента.`);
			}
		}
		hooks.push({
			event,
			kind,
			command: kind === 'gemini-decision' ? '' : (command ?? ''),
			question: kind === 'gemini-decision' ? question : undefined,
			tools: toolsApply ? tools : [],
			timeoutMs,
			label,
			onFailure,
		});
	});

	return { hooks, problems };
}

/** Hooks that apply to this event and tool, in file order — the project decides the sequence. */
export function hooksFor(config: VibeHookConfig, event: VibeHookEvent, toolName?: string): readonly VibeHook[] {
	return config.hooks.filter(hook => {
		if (hook.event !== event) {
			return false;
		}
		if (event === 'turnEnd' || event === 'pipelineStepEnd' || !hook.tools.length) {
			return true;
		}
		return toolName !== undefined && hook.tools.includes(toolName);
	});
}
