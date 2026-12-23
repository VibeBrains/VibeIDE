/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


/**
 * Types and validators for the model-quirks catalog.
 *
 * Source of truth: `resources/model-quirks.json` in this repo + CDN
 * (https://raw.githubusercontent.com/VibeBrains/VibeIDE/main/resources/model-quirks.json).
 *
 * Schema version is bumped only when fields are renamed/removed (breaking). Adding
 * new optional fields stays on the same version — older IDE installs ignore unknown
 * fields, newer installs use them. See `validateCatalog()` for the parser policy.
 */

/** Format the model uses for tool calls. Defaults to provider capabilities catalog. */
export type ToolCallFormat = 'native' | 'xml' | 'auto';

/**
 * One quirks rule.
 *
 * Matcher rules:
 * - `match`: case-insensitive substring of the model id (lowercased on both sides). Required.
 * - `provider` (optional): case-insensitive substring of the provider name. When
 *   present, rule applies ONLY to that provider. When absent, rule applies across
 *   all providers (broad behaviour). Lets us force XML for `kimi` via `OpenCode Go`
 *   while preserving native FC on direct Moonshot API where it works correctly.
 *
 * Resolution (since v0.13.17): ALL matching rules are FIELD-MERGED with most-specific
 * precedence — `provider`-scoped beats unscoped, and a longer `match` beats a shorter one.
 * Each field comes from the most specific rule that sets it, so catalog ORDER no longer
 * causes shadowing (a provider-scoped rule placed below a broad family rule still applies).
 *
 * All fields except `match` are optional — undefined = fall through to provider defaults.
 */
export interface ModelQuirksRule {
	/** Lowercase substring matched against modelId (also lowercased). */
	readonly match: string;

	/** Optional case-insensitive provider-name substring. When set, rule applies only to that provider. */
	readonly provider?: string;

	// ---------- Provenance ----------
	/**
	 * Where the behaviour was seen: an issue, a vendor changelog, a commit, or our own log.
	 * Not decoration — a quirk is a claim about someone else's server, and six months on there is
	 * no way to tell a verified observation from a guess that once looked plausible. A rule without
	 * a source is a draft: it still applies, but `npm run quirks-provenance-check` names it.
	 *
	 * Vendor benchmark posts are a poor source for quirks specifically: agentic scores measure the
	 * model together with its harness, so a number quoted there says little about how the model
	 * behaves under ours. Prefer a reproduction over a percentage.
	 */
	readonly source?: string;
	/** ISO date (YYYY-MM-DD) when the behaviour was last observed. Vendors change servers silently. */
	readonly observedAt?: string;

	// ---------- Generation parameters ----------
	/** `temperature` for streamText / completion. Range typically 0..2. */
	readonly temperature?: number;
	/**
	 * `topP` (nucleus sampling). Range 0..1.
	 * `null` — явное «поле не отправлять вовсе»: правило снимает значение, унаследованное от менее точного
	 * (MiniMax M3.1 просит не задавать свой top_p, а семейное правило `minimax` его задаёт)
	 */
	readonly topP?: number | null;
	/** `topK` (only some providers respect this). Positive integer. */
	readonly topK?: number;

	// ---------- Message-level normalization ----------
	/**
	 * Force `{ type: 'reasoning', text: '' }` placeholder on every assistant message
	 * that lacks one. DeepSeek's API rejects continuations otherwise (HTTP 400 or
	 * silent empty stream).
	 */
	readonly forceEmptyReasoning?: boolean;
	/**
	 * Mirror combined reasoning text into `providerOptions.openaiCompatible.reasoning_content`
	 * on the assistant message. Interleaved-reasoning families (DeepSeek, minimax-m2,
	 * kimi-k2-thinking) read this top-level field, not the AI-SDK content[] reasoning part.
	 */
	readonly mirrorReasoningContent?: boolean;
	/**
	 * With `mirrorReasoningContent`: on the OpenAI wire the reasoning goes back inside the text as `<think>…</think>`,
	 * not as the `reasoning_content` field. MiniMax sends it that way and asks for the content back unchanged;
	 * VibeIDEA calls the same quirk REASONING_AS_THINK_TAGS
	 */
	readonly reasoningAsThinkTags?: boolean;
	/**
	 * Рассуждение у модели не выключается, а его трейс биллится как выход.
	 *
	 * Пометка, а не множитель: сама доля выхода измеряется по журналу прогонов той же модели
	 * (`observedOutputShare`), а этот флаг объясняет человеку, почему выход у модели дорогой и
	 * почему его нельзя срезать настройкой. Число в квирке было бы выдумкой: вендоры его не публикуют.
	 */
	readonly reasoningAlwaysBilled?: boolean;
	/**
	 * Шлёт к этому апстриму только те типы блоков, которые anthropic-совместимые прокси принимают повсеместно.
	 *
	 * Незнакомый дискриминатор типа такой апстрим не игнорирует, а отвергает запрос целиком. По умолчанию
	 * выключено: сужать запрос к тому, кто всё принимает, значит терять возможности молча.
	 */
	readonly anthropicStrictBlocks?: boolean;

	/**
	 * Template appended to the system prompt to carry the reasoning-effort level for models
	 * that read it as prose instead of an API field (observed: Muse Glimmer expects
	 * `Reasoning strength: low|medium|high|xhigh` in the system prompt; `reasoning_effort`
	 * is ignored, so the effort slider is dead without this).
	 *
	 * `{effort}` is substituted with the slider value. Applied ONLY when the effort slider
	 * actually produced a value — no value means no line, never a fabricated default.
	 * Independent of `includeInPayload`: a model may legitimately want both, and the
	 * payload field is simply ignored by models that do not know it.
	 */
	readonly reasoningEffortInSystemPrompt?: string;

	// ---------- Tool routing ----------
	/**
	 * Override default tool-call routing for this model.
	 * - `native` — force native function-calling regardless of catalog auto-downgrade.
	 * - `xml` — force XML-in-prompt grammar (use with `xmlToolGrammar`).
	 * - `auto` — respect `getModelCapabilities()` / runtime auto-downgrade (default).
	 */
	readonly forceToolCallFormat?: ToolCallFormat;

	/**
	 * When true, this model's API ignores or rejects `tool_choice: 'required'` (observed: MiniMax
	 * via its OpenAI-compatible endpoint silently returns prose instead of forcing a tool call).
	 * The agent loop then SKIPS the forced tool choice on corrective autopilot nudges and relies on
	 * the provider-independent implicit-completion safety net instead. Default (undefined) =
	 * supported (send `required` when the loop asks to force a tool).
	 */
	readonly forcedToolChoiceUnsupported?: boolean;

	/**
	 * On the Responses wire the effort changes mid-conversation by a `configuration_update` item (GPT-6):
	 * The request keeps the effort of the thread's first answer, so moving the slider does not rewrite the cached prefix
	 * See common/effortUpdates.ts
	 */
	readonly effortByUpdate?: boolean;

	/**
	 * On Anthropic's own API the effort changes mid-conversation by an effort-only system message (Claude 5.5 and Opus 5):
	 * The request keeps the effort of the thread's first answer, so moving the slider does not rewrite the cached prefix
	 * See common/effortUpdates.ts
	 */
	readonly effortBySystemMessage?: boolean;

	/**
	 * The model answers on the Responses wire only: chat/completions refuses every request (o1-pro, o3-pro, gpt-5-pro)
	 * A route that would send it there does not send it, and the error names the protocol to declare
	 * The wire is not guessed: a provider's endpoint may serve one wire and not the other
	 */
	readonly responsesOnly?: boolean;

	/**
	 * Whether a call the model writes into the text of its answer, in its family's own markup, is read as the call
	 *
	 * On for every model with native tools, whatever its name (`common/textToolCalls.ts`, vectors shared with VibeIDEA)
	 * A server without the family's parser or a model that slips leaves the markup in the text
	 * `false` turns it off for a model whose answers carry such markup as their subject, not as calls
	 */
	readonly toolCallsInText?: boolean;

	/**
	 * This model's reasoning blocks are bound to it — no other model can read them.
	 *
	 * Anthropic states it for the Fable/Mythos family: Fable 5.1 reads earlier models' thinking, but
	 * no earlier model reads its own. Nothing breaks when the blocks travel to a different model —
	 * they are dropped and not billed. That silence is the problem: after a failover the agent
	 * carries on without the reasoning it built up, and the person is never told why the answers got
	 * shallower. The flag exists so we can say it out loud at the moment of the switch.
	 *
	 * Default (undefined) = reasoning survives a model change, which is how every other family we
	 * talk to behaves.
	 *
	 * On Anthropic's own API the same models also bind a block to the CONVERSATION: replayed after an
	 * edit to `system`, `tools` or an earlier message, it answers 400 for accounts created since
	 * 2026-08-31. The per-turn facts ride with the user's message (common/turnContext.ts), yet the prefix still changes
	 * when old history is folded or the project's rules change, so for these models the request asks the vendor to drop
	 * such a block instead (`drop_block`, see common/wireReasoning.ts).
	 */
	readonly reasoningBoundToModel?: boolean;

	/**
	 * The model thinks in Anthropic's adaptive mode: `thinking: {type: "adaptive"}` plus an effort word
	 *
	 * The spelling is the model's, not the route's: a thinking budget answers 400 on Opus 4.7/4.8 and the 5 line, the
	 * adaptive mode answers 400 on older models. Anthropic's own API knows it from the slider; a compatible route
	 * (OpenCode Zen, a gateway) serving Claude on `/v1/messages` knows it from this flag. Without it such a route gets
	 * `enabled` with a token budget — the spelling every other Anthropic-compatible vendor takes. VibeIDEA: ADAPTIVE_THINKING
	 */
	readonly adaptiveThinking?: boolean;

	/**
	 * The vendor signs its reasoning and requires the signature back on the next turn's function call
	 * (Gemini 3: «MUST always resend all thought blocks»). Only these models receive `thoughtSignature` in
	 * the history; for every other model it is stripped — an unknown field in a tool block can be a 400.
	 */
	readonly roundtripThoughtSignature?: boolean;

	// ---------- Metadata ----------
	/** Free-text note for catalog contributors. Not consumed at runtime. */
	readonly note?: string;
}

/** Catalog wire format. JSON shipped in `resources/model-quirks.json` and on CDN. */
export interface ModelQuirksCatalog {
	/** Schema version. Currently 1. Bump only on breaking changes. */
	readonly version: number;
	/** Catalog publish date, ISO `YYYY-MM-DD`. Drives freshness comparison across the
	 *  exe-adjacent / CDN / bundled sources (lexicographic ISO compare). Optional;
	 *  absent → treated as oldest. */
	readonly date?: string;
	/** Human-readable description; ignored at runtime. */
	readonly description?: string;
	/** Pointer to schema/contribution docs; ignored at runtime. */
	readonly docs?: string;
	/** Rules; resolved via field-merge with most-specific precedence (see `matchQuirks`). */
	readonly rules: readonly ModelQuirksRule[];
}

/**
 * Resolved quirks for a model. Same shape as `ModelQuirksRule` minus the matcher
 * key. Returned by `IModelQuirksService.getQuirks()` — empty object means
 * "no quirks, use provider defaults for everything".
 */
export type ResolvedModelQuirks = Omit<ModelQuirksRule, 'match' | 'provider' | 'note'>;

/** Empty quirks — convenient sentinel. */
export const EMPTY_QUIRKS: ResolvedModelQuirks = Object.freeze({});

/**
 * Match a model id (and optional provider name) against catalog rules. Returns
 * resolved quirks (without `match` / `provider` / `note` fields) or null if no
 * rule matched.
 *
 * Match policy:
 * - `rule.match` must be a case-insensitive substring of `modelId`.
 * - When `rule.provider` is present, it must ALSO be a case-insensitive
 *   substring of `providerName`. When `rule.provider` is absent, the rule
 *   applies to all providers (legacy behaviour, backward-compatible with
 *   pre-per-provider catalogs).
 * - ALL matching rules are field-merged with most-specific precedence (provider-scoped
 *   beats unscoped; longer `match` beats shorter). Each field is taken from the most
 *   specific rule that defines it — array order no longer matters for shadowing.
 *
 * Passing `providerName = ''` (or omitting it) skips provider matching — useful
 * for tests or when caller doesn't track provider context. Provider-scoped
 * rules are not considered in that case.
 */
export function matchQuirks(
	rules: readonly ModelQuirksRule[],
	modelId: string,
	providerName?: string,
): ResolvedModelQuirks | null {
	const modelNeedle = (modelId ?? '').toLowerCase();
	if (!modelNeedle) { return null; }
	const providerNeedle = (providerName ?? '').toLowerCase();
	// Collect ALL matching rules, then FIELD-MERGE with most-specific-wins precedence.
	// Why (model-stalls #009): the old first-match-wins returned ONE whole rule, so a broad
	// family rule (e.g. `minimax-m2.7`) shadowed a provider-scoped rule (`minimax` via OpenCode Go →
	// forceToolCallFormat:'xml') that set a DIFFERENT field — the provider rule never applied.
	// OpenCode sidesteps this by resolving each behaviour dimension independently (separate
	// temperature()/topK()/reasoning resolvers in provider/transform.ts). We emulate that on a
	// single table: merge PER FIELD so each setting comes from the most specific rule that defines
	// it (provider-scoped beats unscoped; longer `match` beats shorter). Object spread only
	// overrides fields a rule actually sets, so omitted fields fall through to less-specific rules.
	const matched: ModelQuirksRule[] = [];
	for (const rule of rules) {
		const modelPat = (rule.match ?? '').toLowerCase();
		if (!modelPat || !modelNeedle.includes(modelPat)) { continue; }
		// Provider-scoped rule: only apply when provider also matches.
		if (rule.provider && !providerNeedle.includes(rule.provider.toLowerCase())) { continue; }
		matched.push(rule);
	}
	if (matched.length === 0) { return null; }
	// Ascending specificity → least specific first, so the most specific rule's fields win on merge.
	// `provider` set dominates any match length; among equals, longer match string is more specific.
	const specificity = (r: ModelQuirksRule): number => (r.provider ? 1_000_000 : 0) + (r.match?.length ?? 0);
	const sorted = [...matched].sort((a, b) => specificity(a) - specificity(b));
	let merged: Record<string, unknown> = {};
	for (const rule of sorted) {
		const { match: _m, provider: _p, note: _n, ...rest } = rule;
		merged = { ...merged, ...rest };
		// Явный null — не значение, а «снять»: он вычищает поле, пришедшее от менее точного правила
		// Через spread он бы лёг в результат сам и ушёл бы на провод как `top_p: null`
		if (rest.topP === null) { delete merged['topP']; }
	}
	return merged as unknown as ResolvedModelQuirks;
}

/**
 * Validate a parsed catalog object. Returns the catalog (typed) on success,
 * throws on hard schema violations (missing `version`, `rules` not array,
 * `match` not a string).
 *
 * Forward-compat policy: UNKNOWN top-level keys and UNKNOWN per-rule keys
 * are ignored, NOT rejected. Newer catalogs may add fields older IDEs don't
 * understand — those IDEs should still apply what they know. Throws only on
 * structural breakage that would crash downstream consumers.
 *
 * Numeric fields out of "sane" range are clamped (e.g. negative `topK` → drop).
 * Boolean fields with non-boolean values → drop. This prevents catalog typos
 * from breaking IDE startup.
 */
export function validateCatalog(raw: unknown): ModelQuirksCatalog {
	if (!raw || typeof raw !== 'object') {
		throw new Error('model-quirks: root is not an object');
	}
	const obj = raw as Record<string, unknown>;
	const version = obj['version'];
	if (typeof version !== 'number' || !Number.isFinite(version) || version < 1) {
		throw new Error(`model-quirks: invalid version ${JSON.stringify(version)}`);
	}
	const rawRules = obj['rules'];
	if (!Array.isArray(rawRules)) {
		throw new Error('model-quirks: rules is not an array');
	}
	const rules: ModelQuirksRule[] = [];
	for (let i = 0; i < rawRules.length; i++) {
		const r = rawRules[i];
		if (!r || typeof r !== 'object') { continue; } // skip malformed rule
		const rr = r as Record<string, unknown>;
		const match = rr['match'];
		if (typeof match !== 'string' || match.length === 0) { continue; }
		const rule: ModelQuirksRule = {
			match,
			...readString(rr, 'provider'),
			...readNumber(rr, 'temperature', 0, 2),
			...readNumberOrNull(rr, 'topP', 0, 1),
			...readIntPositive(rr, 'topK'),
			...readBool(rr, 'forceEmptyReasoning'),
			...readBool(rr, 'mirrorReasoningContent'),
			...readBool(rr, 'reasoningAsThinkTags'),
			...readBool(rr, 'reasoningAlwaysBilled'),
			...readBool(rr, 'anthropicStrictBlocks'),
			...readString(rr, 'reasoningEffortInSystemPrompt'),
			...readEnum(rr, 'forceToolCallFormat', ['native', 'xml', 'auto']),
			...readBool(rr, 'forcedToolChoiceUnsupported'),
			...readBool(rr, 'effortByUpdate'),
			...readBool(rr, 'effortBySystemMessage'),
			...readBool(rr, 'responsesOnly'),
			...readBool(rr, 'toolCallsInText'),
			...readBool(rr, 'reasoningBoundToModel'),
			...readBool(rr, 'adaptiveThinking'),
			...readBool(rr, 'roundtripThoughtSignature'),
			...readString(rr, 'note'),
			...readString(rr, 'source'),
			...readString(rr, 'observedAt'),
		};
		rules.push(rule);
	}
	return {
		version,
		...readIsoDate(obj),
		...readString(obj, 'description'),
		...readString(obj, 'docs'),
		rules,
	};
}

function readNumber(obj: Record<string, unknown>, key: string, min: number, max: number): Partial<ModelQuirksRule> {
	const v = obj[key];
	if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) { return {}; }
	const result: Partial<Record<keyof ModelQuirksRule, unknown>> = { [key]: v };
	return result as Partial<ModelQuirksRule>;
}

/**
 * Число в диапазоне или явный `null` — «поле не отправлять».
 * null осмысленен только у `topP`, но проверка общая: значение всё равно сверяется с типом поля.
 */
function readNumberOrNull(obj: Record<string, unknown>, key: string, min: number, max: number): Partial<ModelQuirksRule> {
	if (obj[key] === null) { return { [key]: null } as unknown as Partial<ModelQuirksRule>; }
	return readNumber(obj, key, min, max);
}

function readIntPositive(obj: Record<string, unknown>, key: string): Partial<ModelQuirksRule> {
	const v = obj[key];
	if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || !Number.isInteger(v)) { return {}; }
	const result: Partial<Record<keyof ModelQuirksRule, unknown>> = { [key]: v };
	return result as Partial<ModelQuirksRule>;
}

// Catalog `date` must be ISO `YYYY-MM-DD` (optionally with a time suffix) so the
// freshness comparison stays a valid lexicographic compare. Malformed/non-padded
// values are dropped → treated as "oldest" rather than mis-ranking sources.
function readIsoDate(obj: Record<string, unknown>): { date?: string } {
	const v = obj['date'];
	return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? { date: v } : {};
}

function readBool(obj: Record<string, unknown>, key: string): Partial<ModelQuirksRule> {
	const v = obj[key];
	if (typeof v !== 'boolean') { return {}; }
	const result: Partial<Record<keyof ModelQuirksRule, unknown>> = { [key]: v };
	return result as Partial<ModelQuirksRule>;
}

function readEnum<T extends string>(obj: Record<string, unknown>, key: string, allowed: readonly T[]): Partial<ModelQuirksRule> {
	const v = obj[key];
	if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) { return {}; }
	const result: Partial<Record<keyof ModelQuirksRule, unknown>> = { [key]: v as T };
	return result as Partial<ModelQuirksRule>;
}

function readString(obj: Record<string, unknown>, key: string): Partial<ModelQuirksRule & ModelQuirksCatalog> {
	const v = obj[key];
	if (typeof v !== 'string' || v.length === 0) { return {}; }
	const result: Partial<Record<keyof (ModelQuirksRule & ModelQuirksCatalog), unknown>> = { [key]: v };
	return result as Partial<ModelQuirksRule & ModelQuirksCatalog>;
}

/**
 * Apply user override on top of a resolved catalog match. User fields win
 * per-field — undefined in user override = catalog value preserved.
 *
 * `userOverride` is parsed from `vibeide.modelQuirks` setting, which is a free
 * JSON object — we accept it loosely (drop bad types, ignore unknown keys)
 * rather than throwing on user config typos.
 */
export function applyUserOverride(catalogQuirks: ResolvedModelQuirks, userOverride: unknown): ResolvedModelQuirks {
	if (!userOverride || typeof userOverride !== 'object') { return catalogQuirks; }
	const oo = userOverride as Record<string, unknown>;
	// Run user override through the same field-level validators as catalog rules.
	// Reuse readNumber etc. by wrapping into a fake "rule" matcher.
	const sanitized: Record<string, unknown> = {
		...catalogQuirks,
		...readNumber(oo, 'temperature', 0, 2),
		...readNumberOrNull(oo, 'topP', 0, 1),
		...readIntPositive(oo, 'topK'),
		...readBool(oo, 'forceEmptyReasoning'),
		...readBool(oo, 'mirrorReasoningContent'),
		...readBool(oo, 'reasoningAsThinkTags'),
		...readString(oo, 'reasoningEffortInSystemPrompt'),
		...readEnum(oo, 'forceToolCallFormat', ['native', 'xml', 'auto']),
		...readBool(oo, 'forcedToolChoiceUnsupported'),
		...readBool(oo, 'effortByUpdate'),
		...readBool(oo, 'effortBySystemMessage'),
		...readBool(oo, 'responsesOnly'),
		...readBool(oo, 'toolCallsInText'),
		...readBool(oo, 'reasoningBoundToModel'),
		...readBool(oo, 'adaptiveThinking'),
		...readBool(oo, 'roundtripThoughtSignature'),
	};
	// Пользователь тоже вправе снять поле, а не только заменить его числом
	if (oo['topP'] === null) { delete sanitized['topP']; }
	return sanitized as unknown as ResolvedModelQuirks;
}

/**
 * Append the reasoning-effort line to a system prompt for models that read the level as prose.
 *
 * Returns the prompt unchanged when the quirk is absent or the effort slider produced no value —
 * a missing level must never be guessed, because the fabricated word would look to the model
 * exactly like a deliberate user choice.
 *
 * @param systemPrompt Prompt built by the normal pipeline; may be undefined for promptless calls.
 * @param template Quirk template containing the `{effort}` placeholder.
 * @param effort Effort level from the slider (e.g. `high`), or undefined when the slider is off.
 */
export function withReasoningEffortInSystemPrompt(
	systemPrompt: string | undefined,
	template: string | undefined,
	effort: string | undefined,
): string | undefined {
	if (!template || !effort) { return systemPrompt; }
	const line = template.replaceAll('{effort}', effort);
	if (!line) { return systemPrompt; }
	return systemPrompt ? `${systemPrompt}\n\n${line}` : line;
}
