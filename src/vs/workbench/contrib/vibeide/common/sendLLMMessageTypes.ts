/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import type { CacheMissDiagnosis } from './anthropicCacheDiagnostics.js';
import { InternalToolInfo, IToolSearchOptions } from './prompt/prompts.js';
import { ToolName, ToolParamName } from './toolsServiceTypes.js';
import { ChatMode, ModelSelection, ModelSelectionOptions, OverridesOfModel, ProviderName, RefreshableProviderName, SettingsOfProvider } from './vibeideSettingsTypes.js';
import type { ClaudeThinkingDisplay } from './wireReasoning.js';


export const errorDetails = (fullError: Error | null): string | null => {
	if (fullError === null) {
		return null;
	}
	else if (typeof fullError === 'object') {
		if (Object.keys(fullError).length === 0) { return null; }
		return JSON.stringify(fullError, null, 2);
	}
	else if (typeof fullError === 'string') {
		return null;
	}
	return null;
};

export const getErrorMessage: (error: unknown) => string = (error) => {
	if (error instanceof Error) { return `${error.name}: ${error.message}`; }
	return error + '';
};

/**
 * Canonical "Empty response from provider/model" error message. Used by every
 * site that surfaces an empty-stream condition (`sendViaAISdk`, streamed and
 * not) so the consumer in `chatThreadService`
 * (empty-response circuit breaker, Stage K) can parse provider/model out of
 * the string without inline regexes drifting per call-site.
 *
 * Keep the format STABLE — `parseEmptyResponseError` below depends on it.
 * Adding fields = append, never reorder.
 */
export const buildEmptyResponseError = (providerName: string, modelName: string, reason: string): string =>
	`VibeIDE: Empty response from ${providerName}/${modelName} (reason: ${reason}).`;

/**
 * Inverse of `buildEmptyResponseError`. Returns parsed (providerName, modelName)
 * if the message matches the template, else null. Used by the circuit breaker
 * to identify the failing combo without hardcoded provider/model names.
 *
 * Provider/model character class allows anything except `/` and whitespace —
 * matches what `buildEmptyResponseError` produces for any allowed provider id.
 */
export const parseEmptyResponseError = (message: string): { providerName: string; modelName: string } | null => {
	const m = message.match(/^VibeIDE: Empty response from ([^/\s]+)\/([^/\s]+) \(/);
	if (!m) { return null; }
	return { providerName: m[1], modelName: m[2] };
};

/**
 * Context-overflow signature patterns ported from opencode upstream
 * (`packages/opencode/src/provider/error.ts:11-31`). When an error message OR
 * a stream's reason field matches one of these, the actual cause is "input
 * exceeded the model's context window", not a generic "unknown" failure.
 *
 * Each pattern is annotated with the provider/model family that emits it —
 * the regex itself is intentionally permissive (case-insensitive substring),
 * so the same pattern matches across SDK adapters / aggregators.
 *
 * If a new pattern surfaces in the wild, add it here AND update the comment.
 */
export const OVERFLOW_PATTERNS: readonly RegExp[] = [
	/prompt is too long/i,                                  // Anthropic
	/input is too long for requested model/i,               // Amazon Bedrock
	/exceeds the context window/i,                          // OpenAI (Completions + Responses API message text)
	/input token count.*exceeds the maximum/i,              // Google (Gemini)
	/maximum prompt length is \d+/i,                        // xAI (Grok)
	/reduce the length of the messages/i,                   // Groq
	/maximum context length is \d+ tokens/i,                // OpenRouter, DeepSeek, vLLM
	/exceeds the limit of \d+/i,                            // GitHub Copilot
	/exceeds the available context size/i,                  // llama.cpp server
	/greater than the context length/i,                     // LM Studio
	/context window exceeds limit/i,                        // MiniMax
	/exceeded model token limit/i,                          // Kimi For Coding, Moonshot
	/context[_ ]length[_ ]exceeded/i,                       // Generic fallback
	/request entity too large/i,                            // HTTP 413
	/context length is only \d+ tokens/i,                   // vLLM
	/input length.*exceeds.*context length/i,               // vLLM
	/prompt too long; exceeded (?:max )?context length/i,   // Ollama explicit overflow error
	/too large for model with \d+ maximum context length/i, // Mistral
	/model_context_window_exceeded/i,                       // z.ai non-standard finish_reason surfaced as error text
];

/**
 * True if the provided text matches any known context-overflow signature.
 * Use on either an error.message string OR a finishReason / response-body
 * snippet. Returns false for empty / undefined input.
 */
export const isContextOverflow = (text: string | null | undefined): boolean => {
	if (!text) { return false; }
	return OVERFLOW_PATTERNS.some((p) => p.test(text));
};

/**
 * Region lock: the provider serves this model only from its Global region, and the fix is a setting
 * in the provider's account. A repeat gets the same refusal, so the retry policy treats it as permanent
 * and the translator names the fix. Matched by the stable part of the wording, case-insensitive.
 */
export const REGION_RESTRICTION_PATTERN: RegExp = /requires Global regions|Global in your workspace.{0,10}Privacy settings/i;

/**
 * Specialized error message for context-window overflow. Distinct from
 * `buildEmptyResponseError` so the UI can show a "compact history" CTA
 * instead of a generic "try again" hint.
 *
 * Format is STABLE — `parseContextOverflowError` below depends on it.
 */
export const buildContextOverflowError = (providerName: string, modelName: string, detail?: string): string => {
	const tail = detail ? ` — ${detail}` : '';
	return `VibeIDE: Context overflow on ${providerName}/${modelName}${tail}. The chat exceeded the model's context window — compact the history or switch to a higher-context model.`;
};

/**
 * Inverse of `buildContextOverflowError`. Returns parsed (providerName, modelName)
 * if the message matches the template, else null. Lets `chatThreadService` and
 * UI surface model-specific guidance without inline regex drift.
 */
export const parseContextOverflowError = (message: string): { providerName: string; modelName: string } | null => {
	const m = message.match(/^VibeIDE: Context overflow on ([^/\s]+)\/([^/\s]+)/);
	if (!m) { return null; }
	return { providerName: m[1], modelName: m[2] };
};



export type AnthropicLLMChatMessage = {
	role: 'assistant';
	content: string | (AnthropicReasoning | { type: 'text'; text: string }
		| { type: 'tool_use'; name: string; input: Record<string, unknown>; id: string; thoughtSignature?: string }
	)[];
} | {
	role: 'user';
	content: string | (
		{ type: 'text'; text: string } | { type: 'tool_result'; tool_use_id: string; content: string }
		| { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
	)[];
};
export type OpenAILLMChatMessage = {
	role: 'system' | 'developer';
	content: string;
} | {
	role: 'user';
	content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
} | {
	role: 'assistant';
	content: string | (AnthropicReasoning | { type: 'text'; text: string })[];
	tool_calls?: { type: 'function'; id: string; function: { name: string; arguments: string } }[];
	/** The effort this answer's request was sent at, `provider/model#effort` — ours, see common/effortUpdates.ts */
	effortMark?: string;
} | {
	role: 'tool';
	content: string;
	tool_call_id: string;
};

export type LLMChatMessage = AnthropicLLMChatMessage | OpenAILLMChatMessage;



export type LLMFIMMessage = {
	prefix: string;
	suffix: string;
	stopTokens: string[];
};


export type RawToolParamsObj = {
	[paramName in ToolParamName<ToolName>]?: string;
};
export type RawToolCallObj = {
	name: ToolName;
	rawParams: RawToolParamsObj;
	doneParams: ToolParamName<ToolName>[];
	id: string;
	isDone: boolean;
	/** Vendor signature of the reasoning behind this call (Gemini 3), to be sent back with it next turn. */
	thoughtSignature?: string;
};

import type { ProviderQuotaSnapshot } from './providerQuota.js';

/** The provider and model a thinking block came from: only its own vendor can read the block's signature */
export type ThinkingProducer = { readonly provider: string; readonly model: string };

/**
 * A thinking block of a past turn, kept to go back on the next request
 * Claude signs its blocks; Kimi, MiMo and DeepSeek on the Anthropic wire do not — who gets which is `thinkingBlockReplay`
 * `producedBy` stays on our side: the request is built from the block's own fields, and a thread older than it has none
 */
export type AnthropicReasoning = ({ type: 'thinking'; thinking: string; signature?: string } | { type: 'redacted_thinking'; data: string }) & { producedBy?: ThinkingProducer };

// Provider-normalized token usage from the LLM response. AI SDK exposes these as
// promptTokens / completionTokens / totalTokens; legacy OpenAI / Anthropic shapes
// map to the same fields when surfaced through `@ai-sdk/*` adapters. Optional —
// not every termination path (e.g. early timeout, abort) yields usage.
// `cachedInputTokens` — provider-reported prompt-cache hits (subset of promptTokens);
// surfaced so the TokenBudget log shows whether cache-friendly prompt assembly works
// (knowledge/roadmap/tokenEconomy.md, A).
// `cacheWriteTokens` — prompt tokens written INTO the cache, also a subset of promptTokens: vendors
// that charge for them bill above the input rate, so the spend ledger prices them apart.
export type LLMTokenUsage = { promptTokens?: number; completionTokens?: number; totalTokens?: number; cachedInputTokens?: number; cacheWriteTokens?: number; schemaTokensEst?: number };

export type OnText = (p: { fullText: string; fullReasoning: string; toolCall?: RawToolCallObj }) => void;
// `providerQuota` — the key's remaining rate-limit allowance as the provider reported it on the
// response (passive quota tracking). Optional: not every provider sends the headers, and paths
// that never reached the network have nothing to report.
// `answeredModel` — the model the provider says it served (modelEcho.ts reads it off the wire).
// A proxy, an aggregator or a failover target can answer with a different model while the price is
// still counted by the one we asked for, and the substitution is otherwise silent.
// `systemFingerprint` — the backend configuration where the wire names one (OpenAI-compatible); it
// tells two backends apart when they answer under the same model name.
// `finishNotice` — the answer stopped for a reason the reader must know about (see LLMFinishNotice).
// `effortMark` — the effort this request was sent at, `provider/model#effort`, where the model changes it by an update item
// (quirk `effortByUpdate`); the answer keeps it so later requests replay the update at its place (common/effortUpdates.ts).
// `responseId` — the vendor's id of this answer, sent back next turn to ask why the cache missed; `cacheMiss` — its
// answer (Anthropic's own API only, common/anthropicCacheDiagnostics.ts).
export type OnFinalMessage = (p: { fullText: string; fullReasoning: string; toolCall?: RawToolCallObj; anthropicReasoning: AnthropicReasoning[] | null; answeredModel?: string; systemFingerprint?: string; usage?: LLMTokenUsage; providerQuota?: ProviderQuotaSnapshot; finishNotice?: LLMFinishNotice; responseId?: string; cacheMiss?: CacheMissDiagnosis; effortMark?: string }) => void; // id is tool_use_id

/**
 * An answer that ended for a reason other than «done», delivered next to the text it cut.
 *
 * The SDK folds both cases into values that read as success: a safety classifier's refusal arrives as
 * `content-filter` over an HTTP 200, and a reply cut by the output limit as `length`. Unread, the first
 * looks like an empty answer and the second like a finished one. A structured field, not a phrase in
 * the text: the chat decides what to show by the kind, never by parsing words.
 */
export type LLMFinishNotice =
	| {
		readonly kind: 'truncated';
		/** What ran out: the reply's own token limit, or the model's context window. */
		readonly by: 'output-limit' | 'context-window';
		/** A tool call the cut left unfinished — dropped, never run. */
		readonly cutToolName?: string;
	}
	/** The stream went silent and was ended by our timer; what arrived is delivered, a half-written call is not. */
	| { readonly kind: 'stalled'; readonly cutToolName?: string }
	| { readonly kind: 'refusal'; readonly category?: string; readonly explanation?: string }
	/**
	 * The model wrote a tool call into its text in markup the IDE did not parse, and nothing was run
	 * Read as prose, the turn ends «with text» and the autopilot nudges a model that believes it has already called
	 */
	| { readonly kind: 'unparsedToolCall' };
/**
 * What the provider actually said at the moment it refused, captured verbatim.
 *
 * `fullError` cannot carry this: it is typed `Error`, and IPC (`JSON.stringify`) drops an
 * Error's non-enumerable `message`/`stack` — plus the empty-stream paths never had an Error
 * object to begin with and passed a literal `null`. That is why a MiniMax refusal hidden in
 * an HTTP 200 body looked identical to "the model stopped on its own" (modelStalls.md #001).
 *
 * Every field is optional: a path that never reached the network reports nothing rather than
 * inventing zeros.
 */
export type ProviderRefusalDiagnostics = {
	httpStatus?: number;
	/** All response headers, lower-cased. Kept whole — the vendor may use names we do not know yet. */
	headers?: Record<string, string>;
	/** MiniMax-style business code carried inside the body (`base_resp.status_code`). */
	bodyCode?: number;
	bodyMessage?: string;
	/** Verdict from `classifyMiniMaxBaseResp`; `ambiguous` when the vendor's own docs conflict. */
	refusalKind?: string;
	refusalAmbiguous?: boolean;
	/** Requests this provider made in the trailing window — lets a log line show observed RPM. */
	requestsInWindow?: number;
	windowSeconds?: number;
	/** The key's remaining allowance as reported on the refusing response, when headers carried it. */
	quota?: ProviderQuotaSnapshot;
	observedAt: number;
};

/**
 * `safetyRefusal` — the vendor's safety filter declined the request (Anthropic `stop_reason: "refusal"`). A field and
 * not a phrase in the message: the chat offers another model by it, and nothing may decide by the text
 */
export type OnError = (p: { message: string; fullError: Error | null; diagnostics?: ProviderRefusalDiagnostics; safetyRefusal?: { readonly category?: string } }) => void;
export type OnAbort = () => void;
export type AbortRef = { current: (() => void) | null };


// service types
type SendLLMType = {
	messagesType: 'chatMessages';
	messages: LLMChatMessage[]; // the type of raw chat messages that we send to Anthropic, OAI, etc
	separateSystemMessage: string | undefined;
	chatMode: ChatMode | null;
} | {
	messagesType: 'FIMMessage';
	messages: LLMFIMMessage;
	separateSystemMessage?: undefined;
	chatMode?: undefined;
};
export type ServiceSendLLMMessageParams = {
	onText: OnText;
	onFinalMessage: OnFinalMessage;
	onError: OnError;
	logging: { loggingName: string; loggingExtras?: { [k: string]: unknown } };
	modelSelection: ModelSelection | null;
	modelSelectionOptions: ModelSelectionOptions | undefined;
	overridesOfModel: OverridesOfModel | undefined;
	onAbort: OnAbort;
	/** Extra request-body fields for this one call — see `LLMRuntimeOptions.extraBody`. */
	extraBody?: Record<string, unknown>;
	/** Cache routing key of the conversation — see `LLMRuntimeOptions.promptCacheKey`. */
	promptCacheKey?: string;
	/** The previous answer of this conversation — see `LLMRuntimeOptions.previousResponseId`. */
	previousResponseId?: string;
	/** The build that answered this conversation last — see `LLMRuntimeOptions.servedModel`. */
	servedModel?: string;
	/** Per-turn: request `tool_choice: 'required'` for this send (agent-loop corrective nudge). */
	forceToolUse?: boolean;
	/**
	 * Renderer-side only (never forwarded over IPC as-is): имена инструментов, уже загруженных в
	 * разговоре. Читает их `sendLLMMessageService` и собирает из них `runtimeOptions.toolSearch`
	 * вместе с настройками. Не передано — отложенная загрузка у этого вызова выключена.
	 */
	toolSearchLoadedToolNames?: readonly string[];
	/** Repeats of a failed request the SDK may make by itself — see `LLMRuntimeOptions.sdkMaxRetries`. */
	sdkMaxRetries?: number;
	/** Renderer-side only: предел веса тела запроса в байтах, 0 или не задан — не проверять. Читает `sendLLMMessageService` */
	maxRequestBytes?: number;
	/**
	 * Renderer-side only (never forwarded over IPC): when true, this send is NOT folded into the
	 * session token budget — neither the pre-send `checkBudget()` gate nor `recordUsage()`. Used by
	 * subagents, which have their OWN quota (`vibeide.subagent.maxTokens`) and per-role accounting;
	 * the session budget tracks the main agent only.
	 */
	excludeFromSessionBudget?: boolean;
	/**
	 * Renderer-side only (never forwarded over IPC): the turn this send belongs to, for the «hidden from the message»
	 * notice. A rule is announced once per scope — the loop re-sends the whole history on every step, and a secret in it
	 * would raise the same notice each time. Absent: every send announces (see `SecretNoticeLedger`).
	 */
	secretNoticeScope?: string;
} & SendLLMType;

/**
 * Tunable runtime knobs gathered from VS Code configuration on the renderer side
 * and passed through IPC. All fields optional — impl falls back to its own defaults
 * if a value is missing (defensive: lets us add more knobs without breaking older
 * IPC payloads).
 */
export type LLMRuntimeOptions = {
	/**
	 * Extra fields merged into THIS request's body, last — they override what the SDK built. For a call
	 * that needs a per-request contract the provider file cannot carry, such as `response_format` with a
	 * JSON Schema. OpenAI-compatible transport only, like the provider file's `extraBody`.
	 */
	extraBody?: Record<string, unknown>;
	/**
	 * `prompt_cache_key` of the conversation (`common/promptCacheKey.ts`). Sent only to a provider whose file
	 * declares `promptCacheKey: true`: a strict OpenAI-compatible vendor answers 400 to a field it does not know.
	 */
	promptCacheKey?: string;
	/**
	 * The vendor's id of the previous answer in this conversation. Anthropic's own API compares the request with it and
	 * names why the prompt cache missed (`diagnostics.previous_message_id`); other routes ignore it.
	 */
	previousResponseId?: string;
	/**
	 * The build the vendor named in its last answer for this conversation and this asked model
	 * Quirk rules follow it when it is the same model (`quirkModelOf`): a rule written for a dated snapshot then fires behind
	 * a floating alias too. Unknown on the first turn — the build is learnt from the first answer
	 */
	servedModel?: string;
	/** Включён ли Code Mode: от этого зависит, показывать ли модели инструмент `run_code_mode` */
	codeMode?: boolean;
	/**
	 * Отложенная загрузка схем: режим и порог из настроек плюс имена, загруженные в разговоре
	 * Не передан — схемы уходят целиком, как до отложенной загрузки
	 */
	toolSearch?: IToolSearchOptions;
	timeoutMs?: {
		local?: number;
		cloud?: number;
		aggregator?: number;
		/** Inter-token idle timeout (ms): abort if the stream goes silent AFTER it has started
		 * emitting content. Default 45000. Does NOT cover the silent pre-content reasoning warmup
		 * (only the overall cap bounds that). See `vibeide.llm.timeoutMs.streamIdle`. */
		streamIdle?: number;
		/** Connection timeout (ms): abort if NO stream part of any kind arrives. Default 90000.
		 * Cleared by the first part, so a connected-but-thinking model is not cut off. See
		 * `vibeide.llm.timeoutMs.connection`. */
		connection?: number;
	};
	/** DEPRECATED in favor of `toolFallbackMode`. When false, force XML-in-prompt
	 * mode for aggregator-provider unknown models (overrides the synthesized
	 * `specialToolFormat='openai-style'` default). See `vibeide.llm.assumeNativeTools`. */
	assumeNativeTools?: boolean;
	/** Strategy for tool-call format on aggregator-routed unknown models.
	 * `auto` — start native, runtime auto-downgrade to XML on quirks.
	 * `native` — always force native FC, ignore any auto-detected overrides.
	 * `xml` — always force XML-in-prompt.
	 * Maps from `vibeide.llm.toolFallbackMode` setting (with backward-compat
	 * migration from `assumeNativeTools`). See roadmap O.8. */
	toolFallbackMode?: 'auto' | 'native' | 'xml';
	/** Per-turn force: when true, send `tool_choice: 'required'` so the model MUST emit a tool
	 * call instead of ending the turn with prose. Set by the agent loop on the corrective
	 * autopilot nudge (weak tool-callers like MiniMax narrate «Завершаю» in text instead of
	 * calling `vibe_complete`). No effect in XML-fallback mode (no native `tools` are sent).
	 * Default off. See `vibeide.agent.forceToolUseOnNudge`. */
	forceToolUse?: boolean;
	/**
	 * Repeats of a failed request the SDK makes by itself, before the error reaches the caller
	 * A caller that repeats on its own (the chat loop, a subagent) passes 0, so that two layers do not multiply the sends
	 * Unset: the adapter's default, for callers that have no loop of their own
	 */
	sdkMaxRetries?: number;
	/** Предел веса тела запроса в байтах; выше него запрос не отправляется и сразу получает отказ 413. Не задан или 0 — без предела */
	maxRequestBytes?: number;
	/** How Claude's adaptive thinking comes back on Anthropic's own API. See `vibeide.llm.claudeThinkingDisplay`. */
	claudeThinkingDisplay?: ClaudeThinkingDisplay;
	/** Outbound proxy URL for ALL LLM traffic (reach geo-blocked provider APIs through a foreign exit).
	 * Schemes: `http`/`https`/`socks5`/`socks5h`/`socks4`; auth may be embedded (`socks5://user:pass@host:port`).
	 * Empty/undefined = direct connection. Applied process-wide in electron-main to the shared undici
	 * dispatcher (covers every provider + both send code paths). See `vibeide.llm.proxy.url`. */
	proxyUrl?: string;
};

// params to the true sendLLMMessage function
export type SendLLMMessageParams = {
	onText: OnText;
	onFinalMessage: OnFinalMessage;
	onError: OnError;
	logging: { loggingName: string; loggingExtras?: { [k: string]: unknown } };
	abortRef: AbortRef;

	modelSelection: ModelSelection;
	modelSelectionOptions: ModelSelectionOptions | undefined;
	overridesOfModel: OverridesOfModel | undefined;

	settingsOfProvider: SettingsOfProvider;
	mcpTools: InternalToolInfo[] | undefined;
	runtimeOptions?: LLMRuntimeOptions;
} & SendLLMType;



// can't send functions across a proxy, use listeners instead
export type BlockedMainLLMMessageParams = 'onText' | 'onFinalMessage' | 'onError' | 'abortRef';
export type MainSendLLMMessageParams = Omit<SendLLMMessageParams, BlockedMainLLMMessageParams> & { requestId: string } & SendLLMType;

export type MainLLMMessageAbortParams = { requestId: string };

export type EventLLMMessageOnTextParams = Parameters<OnText>[0] & { requestId: string };
export type EventLLMMessageOnFinalMessageParams = Parameters<OnFinalMessage>[0] & { requestId: string };
export type EventLLMMessageOnErrorParams = Parameters<OnError>[0] & { requestId: string };

// service -> main -> internal -> event (back to main)
// (browser)









// These are from 'ollama' SDK
interface OllamaModelDetails {
	parent_model: string;
	format: string;
	family: string;
	families: string[];
	parameter_size: string;
	quantization_level: string;
}

export type OllamaModelResponse = {
	name: string;
	modified_at: Date;
	size: number;
	digest: string;
	details: OllamaModelDetails;
	expires_at: Date;
	size_vram: number;
};

export type OpenaiCompatibleModelResponse = {
	id: string;
	created: number;
	object: 'model';
	owned_by: string;
};



// params to the true list fn
export type ModelListParams<ModelResponse> = {
	providerName: ProviderName;
	settingsOfProvider: SettingsOfProvider;
	onSuccess: (param: { models: ModelResponse[] }) => void;
	onError: (param: { error: string }) => void;
};

// params to the service
export type ServiceModelListParams<modelResponse> = {
	providerName: RefreshableProviderName;
	onSuccess: (param: { models: modelResponse[] }) => void;
	onError: (param: { error: unknown }) => void;
};

type BlockedMainModelListParams = 'onSuccess' | 'onError';
export type MainModelListParams<modelResponse> = Omit<ModelListParams<modelResponse>, BlockedMainModelListParams> & { providerName: RefreshableProviderName; requestId: string };

export type EventModelListOnSuccessParams<modelResponse> = Parameters<ModelListParams<modelResponse>['onSuccess']>[0] & { requestId: string };
export type EventModelListOnErrorParams<modelResponse> = Parameters<ModelListParams<modelResponse>['onError']>[0] & { requestId: string };




