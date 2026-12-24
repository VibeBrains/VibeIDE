/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


/**
 * Model Capabilities and Configuration
 *
 * This file centralizes all model definitions and capabilities for VibeIDE.
 *
 * Structure:
 * 1. defaultModelsOfProvider: Optional bootstrap (often empty) — UI lists are filled from IRemoteCatalogService and manual refresh in settings.
 * 2. Model-specific options (e.g., openAIModelOptions): Detailed capabilities per model id
 * 3. Provider settings: Fallback logic and provider-specific configurations
 *
 * When adding a **known** flagship model for heuristics/routing only (optional):
 * 1. Add detailed capabilities to provider-specific modelOptions / fallback.
 */

import { FeatureName, ModelSelectionOptions, OverridesOfModel, ProviderId, ProviderName } from './vibeideSettingsTypes.js';
import { effectiveCost, PriceTimeOfDay } from './modelPriceSchedule.js';
import { effortWithinValues } from './reasoningEffortLevel.js';
import type { VibeReasoningDialect } from './vibeProvidersFile.js';
import { ProviderVendor, vendorOfProviderId } from './providerVendor.js';





// Порядок ключей задаёт список провайдеров в настройках, вкладки знакомства и порядок «Авто»: сначала MiniMax, за ним DeepSeek,
// потом OpenCode Zen и агрегаторы, локальные — последними
// Здесь только то, что остаётся встроенным. Anthropic, OpenAI, Gemini, xAI, Mistral, Groq, Pollinations, Vertex, Azure, Bedrock
// и «Совместимо с OpenAI API» подключаются файлами общего набора (`.vibe/providers/*.jsonc`), а их таблицы моделей
// живут ниже как профили вендоров (`vendorProfiles`)
export const defaultProviderSettings = {
	// Featured block (shown first in Settings UI). Order is significant:
	// `providerNames` is `Object.keys(defaultProviderSettings)`, which is what the UI iterates.
	minimax: { // direct cloud, OpenAI-compatible — https://platform.minimax.io/docs/api-reference/text-chat-openai
		apiKey: '',
	},
	deepseek: {
		apiKey: '',
	},
	openCodeZen: {
		apiKey: '',
	},
	openRouter: {
		apiKey: '',
		/** `'1'` = load model list from OpenRouter public API without an API key (inference still needs a key). */
		publicCatalog: '0',
	},
	lmRoute: { // open-source aggregator, https://github.com/LMRouter/lmrouter — hosted at lmrouter.com or self-hosted
		endpoint: '',
		apiKey: '',
	},
	liteLLM: { // https://docs.litellm.ai/docs/providers/openai_compatible
		endpoint: '',
		apiKey: '',
	},
	// Local providers
	ollama: {
		endpoint: 'http://127.0.0.1:11434',
	},
	vLLM: {
		endpoint: 'http://localhost:8000',
	},
	lmStudio: {
		endpoint: 'http://localhost:1234',
	},

} as const;




export const defaultModelsOfProvider = {
	// Remote catalogs: lists come from IRemoteCatalogService (OpenAI-compatible /v1/models or provider APIs).
	deepseek: [],
	// Local providers - models are autodetected dynamically
	// Users can add custom model IDs that will be recognized via fallback logic
	ollama: [ // Models autodetected from Ollama API
		// NOTE: Models are dynamically detected. Users can add custom model IDs.
		// Common models: qwen2.5-coder, llama3.1, deepseek-r1, devstral, etc.
	],
	vLLM: [ // Models autodetected from vLLM server
		// NOTE: Models are dynamically detected. Users can add custom model IDs.
	],
	lmStudio: [ // Models autodetected from LM Studio
		// NOTE: Models are dynamically detected. Users can add custom model IDs.
	],

	openRouter: [],
	liteLLM: [],
	lmRoute: [],
	openCodeZen: [],
	// Empty like every other catalog-capable cloud provider: models come from
	// RemoteCatalogService (/v1/models) after the key is entered. Seeding here
	// would collide with catalog 'autodetected' rows (same modelName, different
	// `type`) — _modelsWithSwappedInNewModels only swaps within a type, so both
	// would survive and produce duplicate React keys in the model dropdown.
	minimax: [],


} as const satisfies Record<ProviderName, string[]>;



/**
 * Price of a model, USD per million tokens — the ONE shape every consumer of money reads.
 *
 * The spend ledger once kept its own camelCase copy (`cacheRead`), was handed this object, found no
 * `cacheRead` in it and billed every cached token at the full input rate. No type error said so:
 * an optional field is not checked for excess keys when the object is not a fresh literal.
 */
export type ModelCost = {
	input: number;
	output: number;
	cache_read?: number;
	/** A cache write with the vendor's default lifetime — five minutes at Anthropic */
	cache_write?: number;
	/**
	 * A cache write that lives an hour (`cacheTtl: "1h"`) — dearer than the five-minute one: Opus 5.5 $8 against $5
	 * `getModelCapabilities` puts it in `cache_write` for a model declared with the hour; absent — twice the input rate
	 */
	cache_write_1h?: number;
	/** Surcharge on a long prompt: past `over_input_tokens` the whole request is priced with the multipliers. */
	long_context?: ModelLongContext;
	/** Price by the hour: the rates above are peak rates, multiplied by `offPeakFactor` outside the peak. */
	time_of_day?: PriceTimeOfDay;
};

/** Multipliers on the base rates, applied to the whole request once the prompt is longer than the threshold. */
export type ModelLongContext = {
	over_input_tokens: number;
	input?: number;
	cache?: number;
	output?: number;
};

export type VibeideStaticModelInfo = { // not stateful
	// Void uses the information below to know how to handle each model.
	// for some examples, see openAIModelOptions and anthropicModelOptions (below).

	contextWindow: number; // input tokens
	reservedOutputTokenSpace: number | null; // reserve this much space in the context window for output, defaults to 4096 if null

	supportsSystemMessage: false | 'system-role' | 'developer-role' | 'separated'; // typically you should use 'system-role'. 'separated' means the system message is passed as a separate field (e.g. anthropic)
	// typically you should use 'openai-style'. Absent/undefined means "can't call tools
	// natively" → XML grammar in agent mode. NOTE: overrides persist "forced off" as
	// `null` (see ModelOverrides) because undefined keys are dropped by JSON/IPC;
	// getModelCapabilities normalizes null→undefined on read, so consumers never see null.
	specialToolFormat?: 'openai-style' | 'anthropic-style' | 'gemini-style';
	supportsFIM: boolean; // whether the model was specifically designed for autocomplete or "FIM" ("fill-in-middle" format)
	supportsVision?: boolean; // image input. Optional — undefined falls back to provider heuristics. Catalog-driven providers (OpenRouter, etc.) populate this from `architecture.input_modalities`.
	modality?: string; // display-only literal from catalog (e.g. "text+image->text"). Not used for routing — purely informational, surfaced in the model list UI.
	floating?: boolean; // declared in providers.json: the id is an alias re-pointed without notice — see isFloatingModel
	floatsTo?: string; // display-only: what a FLOATING catalog id points at today (alias target or dated snapshot). See catalogAliases.ts — a quirk pinned to such an id is pinned to moving ground.
	floatKind?: 'alias' | 'snapshot'; // display-only: which promise is broken tomorrow — another model (`alias`) or the next dated build (`snapshot`).

	additionalOpenAIPayload?: { [key: string]: string }; // additional payload in the message body for requests that are openai-compatible (ollama, vllm, openai, openrouter, etc)

	// Default sampling declared per model in `.vibe/providers.json` (`temperature`/`topP`/`topK`).
	// Applied only when the quirks catalog says nothing about this model: the catalog is the
	// curated fix-list for known-broken combinations and must stay authoritative, while these
	// are the vendor's recommended defaults for a model the catalog has never heard of.
	// Before this existed the three fields were declared in the type, documented in the spec and
	// offered by the JSON schema — and silently dropped on the way to the request.
	defaultTemperature?: number;
	defaultTopP?: number;
	defaultTopK?: number;

	/** Anthropic prompt cache lifetime declared in the provider file (`cacheTtl`); absent — the vendor's five minutes. */
	promptCacheTtl?: '5m' | '1h';

	// Per-model budgets. Undefined = no limit / global default, which is how every model behaved
	// before these existed — a frontier model must not change behaviour because the field appeared.
	// The quirks catalog governs the PROTOCOL; these two govern the VOLUME, and nothing else did.
	/** Max tools handed to the model at once. Core tools survive any budget — see prompt/toolBudget.ts. */
	maxTools?: number;
	/** Max characters of the workspace file-tree overview pasted into the system prompt. */
	maxPromptDirectoryChars?: number;
	/**
	 * Vendor-announced retirement, straight from `providers.json`. Judged against the clock at
	 * display time by `modelDeprecation.ts` — storing a verdict here would go stale the next day.
	 */
	deprecation?: { date?: string; replacedBy?: string; note?: string };

	// reasoning options
	reasoningCapabilities: false | {
		readonly supportsReasoning: true; // for clarity, this must be true if anything below is specified
		readonly canTurnOffReasoning: boolean; // whether or not the user can disable reasoning mode (false if the model only supports reasoning)
		readonly canIOReasoning: boolean; // whether or not the model actually outputs reasoning (eg o1 lets us control reasoning but not output it)
		readonly reasoningReservedOutputTokenSpace?: number; // overrides normal reservedOutputTokenSpace
		readonly reasoningSlider?:
		| undefined
		| { type: 'budget_slider'; min: number; max: number; default: number } // anthropic supports this (reasoning budget)
		| { type: 'effort_slider'; values: string[]; default: string }; // openai-compatible supports this (reasoning effort)
		/**
		 * The effort value sent in the «off» position, when the model has one (GPT-6 Sol and Luna: `none`).
		 * Without it «off» sends no effort at all, and the server applies its own default — which on those
		 * models is `medium`, so the switch would read off and run on.
		 * On Anthropic's own wire it rides next to `reasoningOffPayload`: Sonnet 5.5's `between_tools` with effort `low`
		 */
		readonly reasoningOffEffort?: string;
		/**
		 * Body fields that switch reasoning OFF on an OpenAI-compatible wire, from the provider file's
		 * `reasoning.off` (MiMo: `{"thinking": {"type": "disabled"}}`). Sent only in the «off» position.
		 */
		readonly reasoningOffPayload?: Readonly<Record<string, unknown>>;

		// if it's open source and specifically outputs think tags, put the think tags here and we'll parse them out (e.g. ollama)
		readonly openSourceThinkTags?: [string, string];

		// For models that emit a NATIVE reasoning channel (`reasoning-delta`) AND duplicate the
		// same chain-of-thought as inline tags in the content (observed: MiniMax-M3). Unlike
		// `openSourceThinkTags`, this DOES NOT route the tag content to reasoning (the native
		// channel is authoritative) — it only STRIPS the duplicate tags from the answer text so
		// they don't leak into the body. Pair = [open, close].
		readonly stripThinkTagsFromContent?: [string, string];

		// the only other field related to reasoning is "providerReasoningIOSettings", which varies by provider.
	};


	// --- below is just informative, not used in sending / receiving, cannot be customized in settings ---
	cost: ModelCost;
	/**
	 * Promotional pricing with a published end date.
	 *
	 * Vendors announce both halves at once — «$0.75 / $3.75 through December 31, then $1.50 / $7.50».
	 * Storing only the first half means the report is wrong from the new year on, and storing only
	 * the second means it is wrong until then; we did the latter for `gemini-3.6-flash`. Resolved
	 * against the clock in `getModelCapabilities`, so no consumer has to know about it.
	 */
	costSchedule?: {
		/** ISO date or a full instant — vendor deadlines are announced in local time. */
		readonly validUntil: string;
		readonly after: ModelCost;
		/** Where it was announced, so the claim can be checked rather than believed. */
		readonly note?: string;
	};
	downloadable: false | {
		sizeGb: number | 'not-known';
	};
};
// if you change the above type, remember to update the Settings link



export const modelOverrideKeys = [
	'contextWindow',
	'reservedOutputTokenSpace',
	'supportsSystemMessage',
	'specialToolFormat',
	'supportsFIM',
	'supportsVision',
	'modality',
	'floatsTo',
	'floatKind',
	'floating',
	'reasoningCapabilities',
	'additionalOpenAIPayload'
] as const;

// Reasons recognised by the runtime auto-downgrade pipeline (chatThreadService).
// See roadmap O.7 (Tool-call resilience). Stored in `ModelOverrides._reason`
// when an override is written automatically.
export type AutoDowngradeReason =
	| 'numeric-tool-name'
	| 'missing-required-field'
	| 'wrong-tool-name'
	| 'other';

// Auto-downgrade override TTL. After this many ms, an `_autoDetected` override
// is ignored by getModelCapabilities (the model gets a fresh chance on native
// FC, in case the aggregator/upstream fixed the quirk). Manual user overrides
// have no TTL. See roadmap O.4 (reset mechanism).
export const AUTO_DOWNGRADE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Manual override for the AI SDK adapter VibeIDE will use for this specific
 * model. Bypasses the models.dev catalog lookup in `aiSdkAdapter.ts`. Use when:
 *   - models.dev mis-classifies a model (e.g. lists Anthropic protocol but
 *     the aggregator actually serves it via OpenAI chat-completions),
 *   - you're testing a new model not yet in models.dev,
 *   - corporate-network strips the models.dev fetch and the default fallback
 *     to openai-compatible is wrong for a model that needs Anthropic format.
 *
 * Each value corresponds to a registered AI SDK adapter in `aiSdkAdapter.ts`.
 * Single source of truth — `API_PROTOCOL_VALUES` below feeds the type union,
 * the Settings UI validator, and (indirectly via `API_PROTOCOL_TO_SDK_NPM`)
 * the SDK routing in aiSdkAdapter. Add a new protocol in ONE place to enable
 * the override everywhere.
 *
 *   - 'openai-compat' → @ai-sdk/openai-compatible (generic chat-completions, default fallback)
 *   - 'openai'        → @ai-sdk/openai (native OpenAI, preserves provider-specific fields)
 *   - 'anthropic'     → @ai-sdk/anthropic (Messages wire format)
 *   - 'google'        → @ai-sdk/google (Gemini native — used when aggregator serves Gemini)
 *   - 'openai-responses' → @ai-sdk/openai via `.responses()` (OpenAI Responses API — a different
 *                        endpoint, not a dialect of chat-completions; OpenCode Go serves Grok,
 *                        GPT and Muse Spark only there)
 *
 * Every chat flows through `sendViaAISdk`, the built-ins included, so the override applies to any
 * provider: it beats the built-in's own wire and the provider file's declaration alike.
 */
export const API_PROTOCOL_VALUES = ['openai-compat', 'openai', 'openai-responses', 'anthropic', 'google'] as const;
export type ApiProtocolOverride = typeof API_PROTOCOL_VALUES[number];

/**
 * Maps each {@link ApiProtocolOverride} value to the AI SDK npm package name
 * that aiSdkAdapter's selection ternary checks against. Keep in sync with
 * `API_PROTOCOL_VALUES` — TypeScript will fail-loud if a new protocol is
 * added without an entry here, because the `Record<ApiProtocolOverride, ...>`
 * mapped type forbids missing keys.
 */
export const API_PROTOCOL_TO_SDK_NPM: Record<ApiProtocolOverride, string> = {
	'openai-compat': '@ai-sdk/openai-compatible',
	'openai': '@ai-sdk/openai',
	// Same package as 'openai', different endpoint — the suffix keeps the two apart in the routing
	// ternary, which selects on this string. Stripped before the package is used.
	'openai-responses': '@ai-sdk/openai#responses',
	'anthropic': '@ai-sdk/anthropic',
	'google': '@ai-sdk/google',
};

/**
 * SDK npm for a CONFIG provider's declared `protocol` (providers.json). File values map onto the
 * shared protocol table: `openai` means "OpenAI-compatible chat completions" (the format's default
 * wire shape), NOT the native OpenAI SDK. Returns undefined for an absent/unknown value so the
 * caller falls through to the models.dev catalog.
 */
export const sdkNpmOfFileProtocol = (fileProtocol: string | undefined): string | undefined => {
	if (fileProtocol === 'openai') { return API_PROTOCOL_TO_SDK_NPM['openai-compat']; }
	if (fileProtocol === 'openai-responses') { return API_PROTOCOL_TO_SDK_NPM['openai-responses']; }
	if (fileProtocol === 'anthropic') { return API_PROTOCOL_TO_SDK_NPM['anthropic']; }
	if (fileProtocol === 'gemini') { return API_PROTOCOL_TO_SDK_NPM['google']; }
	return undefined;
};

/**
 * Какой SDK говорит с провайдером, у которого есть свой провод.
 *
 * Провайдера не оставляют на догадку каталога models.dev: API Anthropic говорит Messages, API Google — Gemini,
 * локальные серверы — chat completions. API OpenAI — единственный с двумя эндпоинтами: chat completions по умолчанию,
 * Responses там, где модели нужен он — по объявлению файла (`protocol: "openai-responses"` у модели) или по каталогу (GPT-6).
 * Простое `openai` в файле тут не понижение: для чужого провайдера оно значит «OpenAI-совместимый», а для самого OpenAI —
 * потерю родного сериализатора.
 *
 * Вендор определяется по id и по адресу (`providerVendor`): провайдер Anthropic из файла набора и прежний встроенный
 * ходят одним проводом. Для остальных `undefined` — у них прежняя цепочка: файл → models.dev → запасной вариант.
 * Собственное переопределение пользователя `apiProtocol` применяется раньше и сильнее.
 */
export function builtinWireSdkNpm(providerName: ProviderId, fileProtocol: string | undefined, catalogProtocol: ApiProtocolOverride | undefined): string | undefined {
	switch (providerName) {
		case 'ollama':
		case 'vLLM':
		case 'lmStudio':
			return API_PROTOCOL_TO_SDK_NPM['openai-compat'];
	}
	switch (providerVendor(providerName)) {
		case 'anthropic': return API_PROTOCOL_TO_SDK_NPM['anthropic'];
		case 'gemini': return API_PROTOCOL_TO_SDK_NPM['google'];
		case 'openAI':
			return fileProtocol === 'openai-responses' || catalogProtocol === 'openai-responses'
				? API_PROTOCOL_TO_SDK_NPM['openai-responses']
				: API_PROTOCOL_TO_SDK_NPM['openai'];
		default: return undefined;
	}
}

export type ModelOverrides = Omit<Pick<
	VibeideStaticModelInfo,
	(typeof modelOverrideKeys)[number]
>, 'specialToolFormat'> & {
	/** `null` = persistable "forced off" (auto-downgrade to XML tools). `undefined` keys
	 *  are DROPPED by JSON/IPC serialization (renderer→main), so an
	 *  `{ specialToolFormat: undefined }` override silently evaporated and the main
	 *  process kept sending native tools (looping downgrade toast, 2026-06-07).
	 *  Read side normalizes null→undefined in getModelCapabilities. */
	specialToolFormat?: 'openai-style' | 'anthropic-style' | 'gemini-style' | null;
	/** Manual SDK-adapter selection. See {@link ApiProtocolOverride}. */
	apiProtocol?: ApiProtocolOverride;

	// Auto-downgrade metadata (see roadmap O.5). Underscore prefix marks these
	// as system fields, distinct from user-facing override keys.
	_autoDetected?: boolean;
	_detectedAt?: number;
	_reason?: AutoDowngradeReason;
};


// Heuristic free-tier detection — programmatic signals only, no network.
// 1) Pollinations is free by design.
// 2) `:free` suffix is the OpenRouter convention; LM Router preserves it when it proxies OpenRouter ids.
export const isFreeModel = (providerName: ProviderId, modelName: string): boolean => {
	if (providerVendor(providerName) === 'pollinations') { return true; }
	return modelName.toLowerCase().endsWith(':free');
};


type ProviderReasoningIOSettings = {
	// include this in payload to get reasoning
	input?: {
		includeInPayload?: (reasoningState: SendableReasoningInfo) => null | { [key: string]: unknown };
		/**
		 * The body that switches reasoning off on every model of this provider, when the model names none of its own
		 * A router spells «off» once for everything it routes; without it «off» sends nothing and the model's default decides
		 */
		offPayload?: { readonly [key: string]: unknown };
	};
	// nameOfFieldInDelta: reasoning output is in response.choices[0].delta[deltaReasoningField]
	// needsManualParse: whether we must manually parse out the <think> tags
	output?:
	| { nameOfFieldInDelta?: string; needsManualParse?: undefined }
	| { nameOfFieldInDelta?: undefined; needsManualParse?: true };
};

type VoidStaticProviderInfo = { // doesn't change (not stateful)
	providerReasoningIOSettings?: ProviderReasoningIOSettings; // input/output settings around thinking (allowed to be empty) - only applied if the model supports reasoning output
	modelOptions: { [key: string]: VibeideStaticModelInfo };
	modelOptionsFallback: (modelName: string, fallbackKnownValues?: Partial<VibeideStaticModelInfo>) => (VibeideStaticModelInfo & { modelName: string; recognizedModelName: string }) | null;
	/**
	 * The endpoint a model needs on THIS provider when it is not the provider's usual one.
	 *
	 * A property of the provider, not of the model entry: aggregator fallbacks borrow OpenAI's entries for
	 * prices and capabilities, and GPT-6 needs Responses only on OpenAI's own API — an aggregator serves it
	 * over chat completions, where a borrowed "responses" would be a 404.
	 */
	wireProtocolOfModel?: (recognizedModelName: string) => ApiProtocolOverride | undefined;
};



const defaultModelOptions = {
	// Unknown model id (no registry match): must not reserve the entire window for output — that collapsed chat to ~256 tokens.
	// Refined by extensiveModelOptionsFallback for known ids, or overridesOfModel from remote catalogs / user Model Overrides.
	contextWindow: 262_144,
	reservedOutputTokenSpace: 8_192,
	cost: { input: 0, output: 0 },
	downloadable: false,
	supportsSystemMessage: 'system-role' as const,
	supportsFIM: false,
	reasoningCapabilities: false,
} as const satisfies VibeideStaticModelInfo;

// TODO!!! double check all context sizes below
// TODO!!! add openrouter common models
// TODO!!! allow user to modify capabilities and tell them if autodetected model or falling back
const openSourceModelOptions_assumingOAICompat = {
	'deepseekR1': {
		supportsFIM: false,
		supportsSystemMessage: false,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		// https://api-docs.deepseek.com/quick_start/pricing — 64K context.
		contextWindow: 64_000, reservedOutputTokenSpace: 8_000,
	},
	// Latest DeepSeek family (V4, V4-pro, …). New default when no explicit version is given.
	// Catalog wins for known aggregators (OpenCode Go/openRouter) — this is only the fallback
	// for self-hosted / unknown endpoints that don't return context_length in /v1/models.
	'deepseekV4': {
		supportsFIM: false,
		supportsSystemMessage: false, // aggregator behaviour varies; safer default
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'deepseekCoderV3': {
		supportsFIM: false,
		supportsSystemMessage: false, // unstable
		reasoningCapabilities: false,
		// V3 spec is 128K through every modern aggregator path (OpenCode Go/openRouter).
		// Self-hosted Ollama variants may be smaller, but those usually override via catalog.
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'deepseekCoderV2': {
		supportsFIM: false,
		supportsSystemMessage: false, // unstable
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'codestral': {
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 32_000, reservedOutputTokenSpace: 4_096,
	},
	'devstral': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 131_000, reservedOutputTokenSpace: 8_192,
	},
	'openhands-lm-32b': { // https://www.all-hands.dev/blog/introducing-openhands-lm-32b----a-strong-open-coding-agent-model
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false, // built on qwen 2.5 32B instruct
		contextWindow: 128_000, reservedOutputTokenSpace: 4_096
	},

	// really only phi4-reasoning supports reasoning... simpler to combine them though
	'phi4': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		contextWindow: 16_000, reservedOutputTokenSpace: 4_096,
	},

	'gemma': { // Gemma 3+ has 128K context (Gemma 1/2 had 8K, but 3 superseded those).
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	// llama 4 https://ai.meta.com/blog/llama-4-multimodal-intelligence/
	'llama4-scout': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 10_000_000, reservedOutputTokenSpace: 4_096,
	},
	'llama4-maverick': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 10_000_000, reservedOutputTokenSpace: 4_096,
	},

	// llama 3
	'llama3': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 32_000, reservedOutputTokenSpace: 4_096,
	},
	'llama3.1': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		// Llama 3.1+ all support 128K context per Meta's spec.
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'llama3.2': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'llama3.3': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	// qwen
	'qwen2.5coder': {
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		// Qwen2.5-Coder native context: 128K.
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'qwq': {
		supportsFIM: false, // no FIM, yes reasoning
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'qwen3': {
		supportsFIM: false, // replaces QwQ
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		// Qwen3 series (including Qwen3-Coder) supports 128K out of the box.
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	// Qwen4-Max: выход 16.11.2026, цена вендора Alibaba — $1.50/$4.50 за 1M токенов вход/выход
	// Источник: сводка 19.11, Alibaba Cloud International
	// Окна у соседнего qwen3.8-max в таблице нет: он идёт через профиль qwen3, поэтому окно и запас вывода те же — 128K
	'qwen4Max': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
		cost: { input: 1.50, output: 4.50 },
	},
	// GLM (z.ai) and Kimi (Moonshot) are reached through aggregators and BYOK configs alike. Prices
	// are the vendors' own list rates (docs.z.ai / platform.moonshot.ai) — an aggregator may charge
	// less, and its catalog overrides this anyway. What matters is that they are NOT zero: the
	// router treats a zero-cost model as free and prefers it.
	// Amazon Ergo 1.0 (по сводке 04.12.2026, 05.12.2026, 06.12.2026, 12.12.2026, 15.12.2026): 1.1T total / 55B active,
	// 869K context, open weights. Bedrock list price $1.00 / $3.00, cache read $0.03; OpenRouter $0.85 / $2.65 and
	// its catalog overrides that rate. Vision, streaming, reasoning and output reserve are not stated in the summary:
	// no supportsVision flag, reasoning off, reserve null. OpenRouter and Bedrock already have fetch enabled.
	'amazonErgo': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
		contextWindow: 869_000, reservedOutputTokenSpace: null,
		cost: { input: 1.00, output: 3.00, cache_read: 0.03 },
	},
	'glm5': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		contextWindow: 204_800, reservedOutputTokenSpace: 8_192,
		cost: { input: 1.00, output: 3.20 },
	},
	'glm4.7': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		contextWindow: 204_800, reservedOutputTokenSpace: 8_192,
		cost: { input: 0.60, output: 2.20 },
	},
	// GLM-5.3: reasoning always on, `thinking: disabled` and `reasoning_effort: none` answer 400 code 1210 (live, 16.09.2026)
	// Levels low/high/max (docs.z.ai/guides/llm/glm-5.3). Price: OpenRouter `z-ai/glm-5.3`, 30.09.2026 — the vendor
	// publishes no pay-as-you-go rate, and its Coding Plan is billed in credits
	'glm5.3': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'], reasoningSlider: { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'high' } },
		contextWindow: 1_000_000, reservedOutputTokenSpace: 32_768,
		cost: { input: 1.40, output: 4.40 },
	},
	// GLM-5.4 (API since 02.12.2026, GA on Bedrock 04.12.2026; по сводке 06.12.2026, 08.12.2026): $1.40 input,
	// $4.40 output, cache read $0.26 — a secondary source (explainx.ai); docs.z.ai did not name a price on 07.12.2026.
	// The 1M window and low/high/max levels follow the GLM-5.3 sibling; vision input is recorded per the summary's
	// vendor/sibling data. Always-on reasoning and think tags are the GLM-5.3 contract. Not checked live. Bedrock has
	// no model id or price in the summary, so no profile key is guessed for it.
	'glm5.4': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'], reasoningSlider: { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'high' } },
		contextWindow: 1_000_000, reservedOutputTokenSpace: 32_768,
		cost: { input: 1.40, cache_read: 0.26, output: 4.40 },
	},
	// Kimi K3.1 Pro (23.10.2026): the same parameter contract as K3 (always reasons, low/high/max, default max on the Open
	// Platform and high on Kimi Code), 1M window, but its own price — a fifth cheaper on input and a third on output.
	// HighSpeed is the same model 2-3x faster at twice the price (platform.kimi.ai/docs/pricing/chat, 26.10.2026).
	// Falling through to the K3 profile gave it K3's price, which the router reads as a cost, not a saving
	// Every Kimi profile down to K2.6 takes images (platform.kimi.ai/docs/guide/use-kimi-vision-model): the live `/models`
	// catalog carries no vision flag, so without `supportsVision` here the image gate refused the model before sending
	'kimiK3.1Pro': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'high' } },
		contextWindow: 1_048_576, reservedOutputTokenSpace: 32_768,
		cost: { input: 2.00, cache_read: 0.20, output: 10.00 },
	},
	'kimiK3.1ProHighspeed': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'high' } },
		contextWindow: 1_048_576, reservedOutputTokenSpace: 32_768,
		cost: { input: 4.00, cache_read: 0.20, output: 20.00 },
	},
	// Kimi K3.2 Flash (по сводке 23.12.2026, выпуск 22.12.2026): первая Flash-модель линейки K3, окно 1M,
	// нативный вход image+video, $0.30/$1.20, чтение кэша $0.006, запись $0.30/5 мин и $0.60/1 ч.
	// Вендорские страницы не открывались, живьём не проверено. Уровни усилия ограничены low/high: max из
	// ползунка убран — в сводке отмечено переусердствование на максимальном усилии.
	// maxPromptDirectoryChars — эвристика под «строгие границы каталога» из сводки, не факт вендора.
	'kimiK3.2Flash': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'high'], default: 'high' } },
		contextWindow: 1_048_576, reservedOutputTokenSpace: 32_768,
		maxPromptDirectoryChars: 4_000,
		cost: { input: 0.30, cache_read: 0.006, cache_write: 0.30, cache_write_1h: 0.60, output: 1.20 },
	},
	// Kimi K3: thinking always on, levels low/high/max; the vendor default is max on the Open Platform and high on Kimi Code,
	// so the slider names one explicitly — high, the cheaper of the two (platform.kimi.ai/docs/guide/kimi-k3-quickstart,
	// kimi.com/code/docs/en/kimi-code/models). Price: platform.kimi.ai/docs/pricing/chat, 30.09.2026
	'kimiK3': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'high' } },
		contextWindow: 1_048_576, reservedOutputTokenSpace: 32_768,
		cost: { input: 3.00, cache_read: 0.30, output: 15.00 },
	},
	// `k3-256k` on Kimi Code is K3 with a 256K window and image-only input, no video (kimi.com/code/docs/en/kimi-code/models,
	// 30.10.2026). Falling through to K3 gave it the 1M window, so compaction started past the real limit
	'kimiK3_256k': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'high' } },
		contextWindow: 262_144, reservedOutputTokenSpace: 32_768,
		cost: { input: 3.00, cache_read: 0.30, output: 15.00 },
	},
	// `kimi-for-coding` on Kimi Code is K2.8 Preview: 1M window, levels low/high/max, default max, and `none` turns thinking off
	// (kimi.com/code/docs/en/kimi-code/models, 26.10.2026). A subscription model: the price is K2.5's, an approximation, not a zero
	'kimiForCoding': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, reasoningOffPayload: { reasoning_effort: 'none' }, reasoningSlider: { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'max' } },
		contextWindow: 1_048_576, reservedOutputTokenSpace: 32_768,
		cost: { input: 0.60, output: 2.50 },
	},
	// Kimi K2.7 Code: thinking is always on and takes only {"type":"enabled","keep":"all"}, `reasoning_effort` is not supported,
	// so there is no «off» and no slider (platform.kimi.ai/docs/api/models-overview, 26.10.2026). Price: platform.kimi.ai/docs/pricing/chat.
	// HighSpeed is the same model at twice the price; on Kimi Code `kimi-for-coding-highspeed` is this model
	'kimiK2.7': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true },
		contextWindow: 262_144, reservedOutputTokenSpace: 32_768,
		cost: { input: 0.95, cache_read: 0.19, output: 4.00 },
	},
	'kimiK2.7Highspeed': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true },
		contextWindow: 262_144, reservedOutputTokenSpace: 32_768,
		cost: { input: 1.90, cache_read: 0.38, output: 8.00 },
	},
	// Kimi K2.6: thinking is on by default and `{"type":"disabled"}` turns it off; `reasoning_effort` is not supported
	'kimiK2.6': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, reasoningOffPayload: { thinking: { type: 'disabled' } } },
		contextWindow: 262_144, reservedOutputTokenSpace: 32_768,
		cost: { input: 0.95, cache_read: 0.16, output: 4.00 },
	},
	'kimiK2.5': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'high'], default: 'low' } },
		contextWindow: 262_144, reservedOutputTokenSpace: 32_768,
		cost: { input: 0.60, output: 2.50 },
	},
	// Meta Muse Ember 1.1 (08.12.2026): the lightest Muse for bulk agent steps; 1M window, up to 512K out, takes images.
	// С 15.12.2026 23:59 PT — $0.07/$0.35 за 1M, кэш $0.002 (по сводке 12.12.2026, 15.12.2026, 23.12.2026);
	// бесплатный период 08–15.12.2026 закончился, старая цена $0.10/$0.50 больше не действует, надбавки за длинный
	// промпт нет. API Meta Model API (`muse-ember-1.1`), также OpenRouter/OpenCode (`openai`). Настройки рассуждения
	// не документированы, поэтому не объявлены. Без профиля модель падала в нулевую цену, и роутер считал её бесплатной.
	'museEmber': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		supportsVision: true,
		reasoningCapabilities: false,
		contextWindow: 1_000_000, reservedOutputTokenSpace: 32_768,
		cost: { input: 0.07, output: 0.35, cache_read: 0.002 },
	},
	// FIM only
	'starcoder2': {
		supportsFIM: true,
		supportsSystemMessage: false,
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,

	},
	'codegemma:2b': {
		supportsFIM: true,
		supportsSystemMessage: false,
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,

	},
	'quasar': { // openrouter/quasar-alpha
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 1_000_000, reservedOutputTokenSpace: 32_000,
	}
} as const satisfies { [s: string]: Partial<VibeideStaticModelInfo> };




// keep modelName, but use the fallback's defaults
const extensiveModelOptionsFallback: VoidStaticProviderInfo['modelOptionsFallback'] = (modelName, fallbackKnownValues) => {

	const lower = modelName.toLowerCase();

	const toFallback = <T extends { [s: string]: Omit<VibeideStaticModelInfo, 'cost' | 'downloadable'> & { cost?: VibeideStaticModelInfo['cost'] } },>(obj: T, recognizedModelName: string & keyof T)
		: VibeideStaticModelInfo & { modelName: string; recognizedModelName: string } => {

		const opts = obj[recognizedModelName];
		const supportsSystemMessage = opts.supportsSystemMessage === 'separated'
			? 'system-role'
			: opts.supportsSystemMessage;

		return {
			recognizedModelName,
			modelName,
			...opts,
			supportsSystemMessage: supportsSystemMessage,
			// Price of the RECOGNIZED sibling rather than a hardcoded zero: a guessed profile yields an
			// approximate price, whereas zero does not read as "unknown" anywhere downstream — the cost
			// estimator prints $0.00 and `modelRouter.costPerM` treats the model as free, so cost-based
			// routing happily picks it. Local providers (ollama / vLLM / LM Studio) pass an explicit zero
			// through `fallbackKnownValues`, which still wins via the spread below — there it is the truth.
			cost: opts.cost ?? { input: 0, output: 0 },
			downloadable: false,
			...fallbackKnownValues
		};
	};

	// Gemini 4: свои профили у Hydrogen, Helium, Argon и Carbon; ветка стоит до поколения 3 и общей `gemini` внизу
	// С 15.12.2026 Argon снят с выбора и его запросы уходят на Carbon, поэтому неизвестный gemini-4 — это Carbon
	if (lower.includes('gemini-4')) {
		if (lower.includes('hydrogen')) { return toFallback(geminiModelOptions, 'gemini-4-hydrogen'); }
		if (lower.includes('helium')) { return toFallback(geminiModelOptions, 'gemini-helium'); }
		if (lower.includes('argon')) { return toFallback(geminiModelOptions, 'gemini-4-argon'); }
		if (lower.includes('carbon')) { return toFallback(geminiModelOptions, 'gemini-4-carbon'); }
		return toFallback(geminiModelOptions, 'gemini-4-carbon');
	}
	// Helium зовётся без поколения в id (`google/gemini-helium` у агрегатора), поэтому ветка своя, не `gemini-4`
	if (lower.includes('gemini') && lower.includes('helium')) { return toFallback(geminiModelOptions, 'gemini-helium'); }

	// Gemini 3 models (latest). NARROW branches MUST stay above the catch-all `gemini-3` — otherwise every
	// new 3.x id (Flash, Flash-Lite, whatever ships next) silently inherits the PRO profile: Pro pricing,
	// Pro reserved output space, Pro thinking levels. That is exactly how `gemini-3.6-flash` and
	// `gemini-3.5-flash-lite` were mispriced before 2026-07-25 — see docs/knowledge/architecture/modelPricing.md.
	if (lower.includes('gemini-3') && lower.includes('image')) { return toFallback(geminiModelOptions, 'gemini-3-pro-image'); }
	if (lower.includes('gemini-3') && lower.includes('flash') && lower.includes('lite')) { return toFallback(geminiModelOptions, 'gemini-3.5-flash-lite'); }
	if (lower.includes('gemini-3') && lower.includes('flash')) { return toFallback(geminiModelOptions, 'gemini-3.6-flash'); }
	if (lower.includes('gemini-3')) { return toFallback(geminiModelOptions, 'gemini-3.1-pro-preview'); }
	// Gemini 2.5 models:
	if (lower.includes('gemini') && (lower.includes('2.5') || lower.includes('2-5'))) {
		if (lower.includes('pro')) { return toFallback(geminiModelOptions, 'gemini-2.5-pro'); }
		if (lower.includes('lite')) { return toFallback(geminiModelOptions, 'gemini-2.5-flash-lite'); }
		return toFallback(geminiModelOptions, 'gemini-2.5-flash');
	}
	// Gemini 2.0 and 1.5 are retired; the vendor names the current Flash as their replacement
	if (lower.includes('gemini')) { return toFallback(geminiModelOptions, 'gemini-3.6-flash'); }

	// Claude through a gateway resolves by the same table as the direct provider: a second copy of the rules fell behind
	// and gave every Claude 5 the Sonnet 3.7 profile. A Claude the table does not name gets the current Sonnet
	if (lower.includes('claude')) { return toFallback(anthropicModelOptions, firstMatchingProfile(lower, anthropicFallbackProfiles) ?? 'claude-sonnet-5-5'); }

	// xAI models (check latest first):
	if (lower.includes('grok-4')) { return toFallback(xAIModelOptions, 'grok-4'); }
	if (lower.includes('grok-2') || lower.includes('grok2')) { return toFallback(xAIModelOptions, 'grok-2'); }
	if (lower.includes('grok-3') || lower.includes('grok3')) { return toFallback(xAIModelOptions, 'grok-3'); }
	if (lower.includes('grok')) { return toFallback(xAIModelOptions, 'grok-3'); }

	if (lower.includes('deepseek-r1') || lower.includes('deepseek-reasoner')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'deepseekR1'); }
	if (lower.includes('deepseek') && lower.includes('v2')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'deepseekCoderV2'); }
	if (lower.includes('deepseek') && lower.includes('v3')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'deepseekCoderV3'); }
	// DeepSeek V4.1-Flash-1214 (по сводке 15.12.2026): the narrow branch stays above `deepseek-v4`, otherwise the
	// new id gets the generic 128K V4 profile with no vision and zero cost. The exact profile comes from the
	// DeepSeek provider table; the aggregator catalog still overrides its price and window
	if (lower.includes('deepseek-v4.1') || lower.includes('deepseek4.1') || (lower.includes('deepseek') && lower.includes('1214'))) {
		return { ...deepseekModelOptions['deepseek-v4.1-flash-1214'], modelName, recognizedModelName: 'deepseek-v4.1-flash-1214' };
	}
	// `deepseek-v4*` and any unrecognised `deepseek-*` default to V4 (current generation,
	// 128K context). Before the catalog-based capabilities layer, this fallback was V3
	// with a stale 32K window — caused `deepseek-v4-pro` users to see 81% context fill
	// when the real prompt was 17K tokens. See model-stalls #001-#004.
	if (lower.includes('deepseek-v4') || lower.includes('deepseek4')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'deepseekV4'); }
	if (lower.includes('deepseek')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'deepseekV4'); }

	// Amazon Ergo (по сводке 12.12.2026, 15.12.2026): open weights, 869K context; vision/reasoning are not stated
	if (lower.includes('ergo')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'amazonErgo'); }

	// MiniMax (M3 = 1M ctx, multimodal, toggleable thinking; M2 = thinking, 204k). Recognized across ANY
	// openai-compatible provider (built-in aggregators + dynamic .vibe/providers.json) so vision/reasoning/
	// tool-format come from the knowledge base, not per-model file config.
	if (lower.includes('minimax')) { return toFallback(minimaxModelOptions, minimaxProfileOf(modelName)); }

	if (lower.includes('llama3')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'llama3'); }
	if (lower.includes('llama3.1')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'llama3.1'); }
	if (lower.includes('llama3.2')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'llama3.2'); }
	if (lower.includes('llama3.3')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'llama3.3'); }
	if (lower.includes('llama') || lower.includes('scout')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'llama4-scout'); }
	if (lower.includes('llama') || lower.includes('maverick')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'llama4-scout'); }
	if (lower.includes('llama')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'llama4-scout'); }

	if (lower.includes('qwen') && lower.includes('2.5') && lower.includes('coder')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'qwen2.5coder'); }
	// Ветка Qwen4 стоит выше общего qwen3: без неё `qwen4-max` получал профиль qwen3 — чужую цену и окно
	// Ловим именно `qwen4`/`qwen-4`: «4» в `qwen3-coder-480b` — это размер, а не поколение
	if (lower.includes('qwen4') || lower.includes('qwen-4')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'qwen4Max'); }
	if (lower.includes('qwen') && lower.includes('3')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'qwen3'); }
	if (lower.includes('qwen')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'qwen3'); }
	if (lower.includes('qwq')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'qwq'); }

	// Sakana Fugu: the narrow branch goes first — `fugu-ultra` carries Ultra pricing and starts at
	// `xhigh`, while every other fugu id (fugu-max, fugu, fugu-cyber) takes the Max profile. What must
	// not fall through is the effort ladder: this family rejects `low`/`medium` with an error.
	if (lower.includes('fugu') && lower.includes('ultra')) { return toFallback(sakanaModelOptions, 'fugu-ultra'); }
	if (lower.includes('fugu')) { return toFallback(sakanaModelOptions, 'fugu-max'); }

	// GLM and Kimi had no branch at all — every id fell through to `defaultModelOptions`, whose
	// price is zero, so the router read them as free. Newer generations map to the newest profile
	// we know: an approximate price beats a zero that lies.
	if (lower.includes('glm-4.7') || lower.includes('glm4.7')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'glm4.7'); }
	// GLM-5.4 (по сводке 06.12.2026, 08.12.2026) goes before 5.3: its own price and vision flag, or 5.4 would borrow
	// the text-only GLM-5.3 profile
	if (lower.includes('glm-5.4') || lower.includes('glm5.4')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'glm5.4'); }
	// A newer generation gets its own branch: falling through to the previous one's profile gave GLM-5.3 an «off»
	// that answers 400 and K3 a fifth of its price. Flash is left to the family profile: nothing says it cannot turn off
	if (lower.includes('glm-5.3') && !lower.includes('flash')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'glm5.3'); }
	if (lower.includes('glm')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'glm5'); }
	// A newer generation gets its own branch: falling through to `kimi-k3` gave K3.1 Pro the old price. Kimi Code names it `k3.1-pro`,
	// the Open Platform and aggregators `kimi-k3.1-pro`; HighSpeed is the same model at twice the price
	if (lower.includes('kimi-k3.1') || /(^|\/)k3\.1-pro/.test(lower)) {
		return toFallback(openSourceModelOptions_assumingOAICompat, lower.includes('highspeed') ? 'kimiK3.1ProHighspeed' : 'kimiK3.1Pro');
	}
	// Kimi K3.2 Flash (по сводке 23.12.2026): своя ветка до kimi-k3, иначе `kimi-k3.2-flash` получал цену K3
	if (lower.includes('k3.2-flash') || lower.includes('kimi-k3.2') || /(^|\/)k3\.2($|-)/.test(lower)) { return toFallback(openSourceModelOptions_assumingOAICompat, 'kimiK3.2Flash'); }
	// `k3-256k` goes first: the general K3 branch below would give it the 1M window
	if (/(^|\/)k3-256k/.test(lower)) { return toFallback(openSourceModelOptions_assumingOAICompat, 'kimiK3_256k'); }
	// Kimi Code names K3 `k3` and `k3-256k`; the Open Platform and aggregators `kimi-k3`
	if (lower.includes('kimi-k3') || /(^|\/)k3($|-)/.test(lower)) { return toFallback(openSourceModelOptions_assumingOAICompat, 'kimiK3'); }
	// `kimi-for-coding-highspeed` on Kimi Code is K2.7 Code HighSpeed, not K2.8 Preview: always reasons, 256K window
	if (lower.includes('kimi-for-coding-highspeed')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'kimiK2.7Highspeed'); }
	if (lower.includes('kimi-for-coding')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'kimiForCoding'); }
	if (lower.includes('kimi-k2.7')) { return toFallback(openSourceModelOptions_assumingOAICompat, lower.includes('highspeed') ? 'kimiK2.7Highspeed' : 'kimiK2.7'); }
	if (lower.includes('kimi-k2.6')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'kimiK2.6'); }
	if (lower.includes('kimi')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'kimiK2.5'); }
	if (lower.includes('muse-ember')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'museEmber'); }
	if (lower.includes('phi4')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'phi4'); }
	if (lower.includes('codestral')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'codestral'); }
	if (lower.includes('devstral')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'devstral'); }

	if (lower.includes('gemma')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'gemma'); }

	if (lower.includes('starcoder2')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'starcoder2'); }

	if (lower.includes('openhands')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'openhands-lm-32b'); } // max output uncler

	if (lower.includes('quasar') || lower.includes('quaser')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'quasar'); }

	// OpenAI models (check latest first, then reasoning models, then main models):
	// GPT-5.1 series (latest):
	if (lower.includes('gpt-5.1') || (lower.includes('gpt') && lower.includes('5.1'))) { return toFallback(openAIModelOptions, 'gpt-5.1'); }
	// GPT-5 series:
	if (lower.includes('gpt-5') && lower.includes('pro')) { return toFallback(openAIModelOptions, 'gpt-5-pro'); }
	if (lower.includes('gpt-5') && lower.includes('nano')) { return toFallback(openAIModelOptions, 'gpt-5-nano'); }
	if (lower.includes('gpt-5') && lower.includes('mini')) { return toFallback(openAIModelOptions, 'gpt-5-mini'); }
	if (lower.includes('gpt-5') || (lower.includes('gpt') && lower.includes('5'))) { return toFallback(openAIModelOptions, 'gpt-5'); }
	// GPT-4.1 series:
	if (lower.includes('gpt-4.1') && lower.includes('nano')) { return toFallback(openAIModelOptions, 'gpt-4.1-nano'); }
	if (lower.includes('gpt-4.1') && lower.includes('mini')) { return toFallback(openAIModelOptions, 'gpt-4.1-mini'); }
	if (lower.includes('gpt-4.1') || (lower.includes('gpt') && lower.includes('4.1'))) { return toFallback(openAIModelOptions, 'gpt-4.1'); }
	// Reasoning models (o-series):
	if (lower.includes('o3') && lower.includes('pro')) { return toFallback(openAIModelOptions, 'o3-pro'); }
	if (lower.includes('o3') && lower.includes('mini')) { return toFallback(openAIModelOptions, 'o3-mini'); }
	if (lower.includes('o3')) { return toFallback(openAIModelOptions, 'o3'); }
	if (lower.includes('o4') && lower.includes('mini')) { return toFallback(openAIModelOptions, 'o4-mini'); }
	if (lower.includes('o1') && lower.includes('pro')) { return toFallback(openAIModelOptions, 'o1-pro'); }
	// o1-mini is retired (27.10.2025); the vendor names o4-mini as its replacement
	if (lower.includes('o1') && lower.includes('mini')) { return toFallback(openAIModelOptions, 'o4-mini'); }
	if (lower.includes('o1')) { return toFallback(openAIModelOptions, 'o1'); }
	// GPT-4o series:
	if (lower.includes('gpt-4o') && lower.includes('mini')) { return toFallback(openAIModelOptions, 'gpt-4o-mini'); }
	if (lower.includes('gpt-4o') || lower.includes('4o')) { return toFallback(openAIModelOptions, 'gpt-4o'); }
	// Legacy GPT-3.5 fallback:
	if (lower.includes('gpt') && (lower.includes('3.5') || lower.includes('turbo'))) { return toFallback(openAIModelOptions, 'gpt-4o-mini'); }


	if (Object.keys(openSourceModelOptions_assumingOAICompat).map(k => k.toLowerCase()).includes(lower)) { return toFallback(openSourceModelOptions_assumingOAICompat, lower as keyof typeof openSourceModelOptions_assumingOAICompat); }

	return null;
};






// ---------------- ANTHROPIC ----------------
// Reference: https://platform.claude.com/docs/en/about-claude/models/overview (checked 2025-11-30)
const anthropicModelOptions = {
	// Адаптивное мышление (Opus 4.7 и новее, линейка 5): у этих моделей `thinking.type: "enabled"`
	// с бюджетом отвечает 400, сила задаётся уровнем в `output_config.effort`
	// (platform.claude.com/docs/en/build-with-claude/extended-thinking, сверено 18.09.2026).
	// Цены и окно — со страницы цен вендора того же дня; окно 1M действует с поколения 4.6.
	// Claude Opus 5.6 (выпуск 21.12.2026; по сводке 22.12.2026, 23.12.2026): цена $4/$20 без изменений.
	// Данные о кэше и fast-режиме сводка не называет — поля кэша не задаём, чтобы не выдумывать.
	// Окно 1M и запас 64K — как у Opus 5.5 (сводка окно не пересматривает). Уровни medium/high/max;
	// умолчание high выбрано по соглашению, в сводке не названо. Семантика мышления — как у 5.5.
	// Бенчмарки: tbench TB 4.1 70.3 ± 2.3, Vals TB 4.1 67.17 ± 5.26 (по сводке 23.12.2026).
	// temperature/topP и прогон 5.6 против 5.5 живьём не проверялись — ключей нет.
	'claude-opus-5-6': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 64_000,
		cost: { input: 4.00, output: 20.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: false,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 64_000,
			reasoningSlider: { type: 'effort_slider', values: ['medium', 'high', 'max'], default: 'high' },
		},
	},
	// 64K of output: thinking cannot be switched off on these models and spends the same `max_tokens` as the
	// answer, so the former 8K cut long agentic turns short. 64K is what the vendor suggests for such turns.
	'claude-opus-5-5': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 64_000,
		// The one-hour write ($8) is left to the fallback: twice the input, which is Anthropic's own multiplier.
		cost: { input: 4.00, cache_read: 0.20, cache_write: 5.00, output: 20.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			// Not at any level: both `disabled` and a budget answer 400.
			canTurnOffReasoning: false,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 64_000,
			// The vendor default is medium, one level below Opus 5.
			reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' },
		},
	},
	// Fable 5.2 (09.11.2026): $8/$40 вместо $10/$50, 1M окна и 128K вывода
	// Уровни усилия прежние, умолчание у вендора `high`
	// Кэш у Anthropic считается от входной цены: чтение 0.1×, запись 1.25× — как у Fable 5 при $10
	'claude-fable-5-2': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 8.00, cache_read: 0.80, cache_write: 10.00, output: 40.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: false,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 128_000,
			reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' },
		},
	},
	// Fable and Mythos share one price and one shape; Mythos is served by invitation and resolves to these entries.
	// Thinking is always on: both `disabled` and a budget answer 400 (thinking-troubleshooting, checked 25.09.2026).
	'claude-fable-5-1': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 64_000,
		// A cache read costs 0.025x input on 5.1, a quarter of the usual 0.1x.
		cost: { input: 10.00, cache_read: 0.25, cache_write: 12.50, output: 50.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: false,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 64_000,
			reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' },
		},
	},
	'claude-fable-5': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 64_000,
		cost: { input: 10.00, cache_read: 1.00, cache_write: 12.50, output: 50.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: false,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 64_000,
			reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' },
		},
	},
	'claude-opus-5': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 64_000,
		cost: { input: 5.00, cache_read: 0.50, cache_write: 6.25, output: 25.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			// Выключить мышление нельзя: режим адаптивный, модель сама решает, думать ли на этом запросе.
			canTurnOffReasoning: false,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 64_000,
			reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' },
		},
	},
	// Claude Sonnet 5.6 (выпуск 21.12.2026; по сводке 22.12.2026, 23.12.2026): цена $2/$10 без изменений, данные
	// о кэше и fast-режиме сводка не называет — поля кэша не задаём. Окно 1M и запас 128K — как у Sonnet 5.5.
	// Уровни medium/high/max, умолчание high выбрано по соглашению (в сводке не названо). «Выключено» —
	// between_tools с усилием low, как у 5.5: сводка это не пересматривает, живьём не проверено.
	// Бенчмарки: tbench TB 4.1 69.4 ± 2.7, Vals TB 4.1 62.63 (по сводке 23.12.2026).
	'claude-sonnet-5-6': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 2.00, output: 10.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			reasoningOffPayload: { thinking: { type: 'between_tools' } },
			reasoningOffEffort: 'low',
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 128_000,
			reasoningSlider: { type: 'effort_slider', values: ['medium', 'high', 'max'], default: 'high' },
		},
	},
	// Sonnet 5.5 (2026-09-28, platform.claude.com/docs/en/models/sonnet-5-5/migration-guide): `disabled` answers 400
	// Its lowest setting is `thinking: {type: "between_tools"}`, which the SDK does not know, so «off» goes in the body
	// That mode takes no budget, `display` or `block_binding` and only the low…high efforts: the body replaces the whole
	// `thinking` object, and «off» sends effort `low` — the vendor default would be `high`, and VibeIDEA sends `low` too
	// Output reserve 128K: the vendor maximum, and the vendor tells agentic coding to set `max_tokens` to it
	'claude-sonnet-5-5': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 128_000,
		// A cache read is 0.05x input since 07.10.2026 — $0.10, was $0.20 (platform.claude.com/docs/en/about-claude/pricing)
		cost: { input: 2.00, cache_read: 0.10, cache_write: 2.50, output: 10.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			reasoningOffPayload: { thinking: { type: 'between_tools' } },
			reasoningOffEffort: 'low',
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 128_000,
			// The vendor default is high, with the levels recalibrated against Sonnet 5
			reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' },
		},
	},
	// Haiku 5.5 (2026-10-07; platform.claude.com pricing, effort and thinking pages, checked 08.10.2026)
	// Priced by prompt length: past 100,000 tokens every rate of the request is five times the base
	// Thinking is adaptive and on by default; `disabled` turns it off at high effort or below and is a 400 above
	// «Off» names no effort, so the vendor default (medium) applies and the request stays within what `disabled` takes
	'claude-haiku-5-5': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 0.10, cache_read: 0.01, cache_write: 0.125, cache_write_1h: 0.20, output: 0.50, long_context: { over_input_tokens: 100_000, input: 5, cache: 5, output: 5 } },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			reasoningOffPayload: { thinking: { type: 'disabled' } },
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 128_000,
			// The vendor default is medium, as on Opus 5.5
			reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' },
		},
	},
	'claude-sonnet-5': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 64_000,
		cost: { input: 2.00, cache_read: 0.20, cache_write: 2.50, output: 10.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: false,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 64_000,
			reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' },
		},
	},
	// Claude 4.6: legacy for the vendor, not retired. Adaptive thinking with a level; `max` but no `xhigh`,
	// which starts at Opus 4.7 (platform.claude.com/docs/en/build-with-claude/effort, checked 30.09.2026)
	// Budget thinking still answers here, the vendor calls it deprecated — the slider offers the level only
	'claude-opus-4-6': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 64_000,
		cost: { input: 5.00, cache_read: 0.50, cache_write: 6.25, output: 25.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 64_000,
			reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'max'], default: 'high' },
		},
	},
	'claude-sonnet-4-6': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 64_000,
		cost: { input: 3.00, cache_read: 0.30, cache_write: 3.75, output: 15.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 64_000,
			reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'max'], default: 'high' },
		},
	},
	// Claude 4.5 series:
	'claude-opus-4-5-20251101': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 5.00, cache_read: 0.50, cache_write: 6.25, output: 25.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 8192,
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 },
		},
	},
	'claude-sonnet-4-5-20250929': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 3.00, cache_read: 0.30, cache_write: 3.75, output: 15.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 8192,
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 },
		},
		// Announced 30.09.2026 (platform.claude.com/docs/en/about-claude/model-deprecations)
		deprecation: { date: '2026-11-30', replacedBy: 'claude-sonnet-5-5' },
	},
	'claude-haiku-4-5-20251001': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 1.00, cache_read: 0.10, cache_write: 1.25, output: 5.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: false,
	},
} as const satisfies { [s: string]: VibeideStaticModelInfo };

/**
 * A catalogue profile for an id the table does not list, chosen by the FIRST matching pattern.
 *
 * The chains this replaced assigned in sequence, so the last match won and a broad pattern placed below a
 * narrow one took over silently: `claude-sonnet-4-5` got the Sonnet 4.0 profile, `grok-4` the Grok 3 one.
 * Read top to bottom, the list is its own documentation — narrow patterns first.
 */
function firstMatchingProfile<K extends string>(modelName: string, profiles: ReadonlyArray<readonly [RegExp, K]>): K | undefined {
	const lower = modelName.toLowerCase();
	return profiles.find(([pattern]) => pattern.test(lower))?.[1];
}

/**
 * Anthropic ids outside the table, narrow patterns first (see `firstMatchingProfile`). The id itself goes
 * on the wire unchanged: the profile lends capabilities and price, never the model the vendor serves.
 */
const anthropicFallbackProfiles: ReadonlyArray<readonly [RegExp, keyof typeof anthropicModelOptions]> = [
	// Claude 5 and Opus 4.7+ think adaptively: a level instead of a budget.
	[/(fable|mythos)-?5[-.]2/, 'claude-fable-5-2'],
	[/(fable|mythos)-?5[-.]1/, 'claude-fable-5-1'],
	[/(fable|mythos)-?5/, 'claude-fable-5'],
	[/opus-?5[-.]6/, 'claude-opus-5-6'],
	[/opus-?5[-.]5/, 'claude-opus-5-5'],
	[/opus-?5|opus.*4[-.][78]/, 'claude-opus-5'],
	[/sonnet-?5[-.]6/, 'claude-sonnet-5-6'],
	[/sonnet-?5[-.]5/, 'claude-sonnet-5-5'],
	[/sonnet-?5/, 'claude-sonnet-5'],
	[/claude-opus-4-5|claude-4-5-opus|claude-opus.*4\.5/, 'claude-opus-4-5-20251101'],
	[/claude-sonnet-4-5|claude-4-5-sonnet|claude-sonnet.*4\.5/, 'claude-sonnet-4-5-20250929'],
	[/haiku-?5[-.]5/, 'claude-haiku-5-5'],
	[/claude-haiku-4-5|claude-4-5-haiku|claude-haiku.*4\.5/, 'claude-haiku-4-5-20251001'],
	// Every other 4.x — 4.6 itself and the retired 4.0 and 4.1 a gateway may still serve — takes the 4.6 profile:
	// the vendor's own replacement, with the family's current price
	[/claude-4(-\d)?-opus|claude-opus-4/, 'claude-opus-4-6'],
	[/claude-4(-\d)?-sonnet|claude-sonnet-4/, 'claude-sonnet-4-6'],
	// Claude 3.x is retired at the vendor; a gateway still serving it gets the nearest living profile of its line
	[/claude-3.*opus/, 'claude-opus-4-6'],
	[/claude-3.*haiku/, 'claude-haiku-4-5-20251001'],
	[/claude-3/, 'claude-sonnet-4-6'],
];

const anthropicSettings: VoidStaticProviderInfo = {
	providerReasoningIOSettings: {
		input: {
			includeInPayload: (reasoningInfo) => {
				if (!reasoningInfo?.isReasoningEnabled) { return null; }

				if (reasoningInfo.type === 'budget_slider_value') {
					return { thinking: { type: 'enabled', budget_tokens: reasoningInfo.reasoningBudget } };
				}
				// Адаптивное мышление: с Opus 4.7 и во всей линейке 5 старый `enabled` + бюджет отвечает
				// 400, а глубина задаётся уровнем. Вендор описывает переход ровно этой парой полей
				// (platform.claude.com/docs/en/build-with-claude/extended-thinking, сверено 18.09.2026).
				if (reasoningInfo.type === 'effort_slider_value') {
					return { thinking: { type: 'adaptive' }, output_config: { effort: reasoningInfo.reasoningEffort } };
				}
				return null;
			}
		},
	},
	modelOptions: anthropicModelOptions,
	modelOptionsFallback: modelName => {
		const recognized = firstMatchingProfile(modelName, anthropicFallbackProfiles);
		return recognized ? { modelName, recognizedModelName: recognized, ...anthropicModelOptions[recognized] } : null;
	},
};


// ---------------- OPENAI ----------------
// NOTE: Keep this list in sync with OpenAI's current "production" models.
// When adding a new model, make sure routing/risk policies are updated.
// Reference: https://platform.openai.com/docs/models (checked 2025-11-30)
// Above 272K input tokens OpenAI prices the WHOLE request at 2x input and cache and 1.5x output
// (developers.openai.com/api/docs/models/gpt-6-sol, checked 2026-09-23) — a surcharge on everything, not on the excess.
const gpt6LongContext = { over_input_tokens: 272_000, input: 2, cache: 2, output: 1.5 } as const;

const openAIModelOptions = { // https://platform.openai.com/docs/pricing
	// GPT-6 (Astra 2026-09-03, Sol and Luna 2026-09-22; developers.openai.com/api/docs/models, checked 2026-09-23).
	// 1,050,000 tokens in total with up to 128,000 of output, so the input budget is 922,000. Function
	// calling with reasoning works only on Responses — see `wireProtocolOfModel` in openAISettings.
	// GPT-6.3 Astra (released 11.12.2026; по сводке 12.12.2026, 13.12.2026): PAYG $8 input / $40 output, cache read
	// $0.40, the same rates as GPT-6.2 Astra. Native audio/video input and a persistent mode up to 24 hours per task
	// have no field in VibeideStaticModelInfo and are not recorded here. The summary gives no window or reasoning
	// ladder for 6.3: the 1,050,000 / 128,000 window and the always-on five-level slider follow gpt-6-astra.
	'gpt-6.3-astra': {
		contextWindow: 1_050_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 8.00, cache_read: 0.40, output: 40.00 },
		downloadable: false,
		supportsFIM: false,
		supportsVision: true,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } },
	},
	'gpt-6-astra': {
		contextWindow: 1_050_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 10.00, cache_read: 1.00, cache_write: 12.50, output: 50.00, long_context: gpt6LongContext },
		downloadable: false,
		supportsFIM: false,
		supportsVision: true,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		// Astra rejects `none` with a 400: reasoning stays on.
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } },
	},
	'gpt-6-sol': {
		contextWindow: 1_050_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 2.00, cache_read: 0.20, cache_write: 2.50, output: 10.00, long_context: gpt6LongContext },
		downloadable: false,
		supportsFIM: false,
		supportsVision: true,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: false, reasoningOffEffort: 'none', reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } },
	},
	'gpt-6-luna': {
		contextWindow: 1_050_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 0.10, cache_read: 0.01, cache_write: 0.125, output: 0.50, long_context: gpt6LongContext },
		downloadable: false,
		supportsFIM: false,
		supportsVision: true,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: false, reasoningOffEffort: 'none', reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } },
	},
	// GPT-6.1 Sol (2026-09-29, developers.openai.com/api/docs/models/gpt-6.1-sol): no `none` or `minimal` effort,
	// so reasoning cannot be switched off, and tools work on Responses only — which `wireProtocolOfModel` already picks
	// A cache read is 5% of the input, half of GPT-6 Sol's
	'gpt-6.1-sol': {
		contextWindow: 1_050_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 2.00, cache_read: 0.10, cache_write: 2.50, output: 10.00, long_context: gpt6LongContext },
		downloadable: false,
		supportsFIM: false,
		supportsVision: true,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } },
	},
	// GPT-6.1 Terra (developers.openai.com/api/docs/models/gpt-6.1-terra): вдвое дешевле Sol
	// В отличие от Sol принимает `none`, поэтому рассуждение выключается. Инструменты — только через Responses
	'gpt-6.1-terra': {
		contextWindow: 1_050_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 1.00, cache_read: 0.05, cache_write: 1.25, output: 5.00, long_context: gpt6LongContext },
		downloadable: false,
		supportsFIM: false,
		supportsVision: true,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: false, reasoningOffEffort: 'none', reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } },
	},
	// Latest GPT-5 series (best for coding and agentic tasks):
	'gpt-5.1': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 2.50, output: 10.00, cache_read: 0.625 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'gpt-5': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 2.50, output: 10.00, cache_read: 0.625 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'gpt-5-mini': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 0.50, output: 2.00, cache_read: 0.125 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	'gpt-5-nano': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 0.10, output: 0.40, cache_read: 0.03 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	'gpt-5-pro': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 5.00, output: 20.00, cache_read: 1.25 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	// GPT-4.1 series (smartest non-reasoning models):
	'gpt-4.1': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 2.00, output: 8.00, cache_read: 0.50 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	'gpt-4.1-mini': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 0.40, output: 1.60, cache_read: 0.10 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	'gpt-4.1-nano': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 0.10, output: 0.40, cache_read: 0.03 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	// GPT-4o series (fast, intelligent, flexible):
	'gpt-4o': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 16_384,
		cost: { input: 2.50, cache_read: 1.25, output: 10.00, },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'gpt-4o-mini': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 16_384,
		cost: { input: 0.15, cache_read: 0.075, output: 0.60, },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	// Reasoning models (o-series):
	'o3-pro': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 15.00, output: 60.00, cache_read: 3.75 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'o3': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 10.00, output: 40.00, cache_read: 2.50 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'o3-mini': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 100_000,
		cost: { input: 1.10, cache_read: 0.55, output: 4.40, },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'o4-mini': {
		contextWindow: 1_047_576, // TODO: Verify actual context window
		reservedOutputTokenSpace: 32_768,
		cost: { input: 1.10, output: 4.40, cache_read: 0.275 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'o1-pro': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 100_000,
		cost: { input: 20.00, cache_read: 10.00, output: 80.00, }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'o1': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 100_000,
		cost: { input: 15.00, cache_read: 7.50, output: 60.00, },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	// Legacy models (still available for backward compatibility):
	// 'gpt-3.5-turbo': // Legacy chat model, not recommended for new usage
} as const satisfies { [s: string]: VibeideStaticModelInfo };


// https://platform.openai.com/docs/guides/reasoning?api-mode=chat
const openAICompatIncludeInPayloadReasoning = (reasoningInfo: SendableReasoningInfo) => {
	if (!reasoningInfo?.isReasoningEnabled) { return null; }
	if (reasoningInfo.type === 'effort_slider_value') {
		return { reasoning_effort: reasoningInfo.reasoningEffort };
	}
	return null;

};

/** OpenAI ids outside the table, narrow patterns first (see `firstMatchingProfile`). */
const openAIFallbackProfiles: ReadonlyArray<readonly [RegExp, keyof typeof openAIModelOptions]> = [
	// GPT-6 has no bare alias; an unnamed tier borrows the middle one rather than guessing high or low.
	// GPT-6.3 Astra is narrower and must stay above the old Astra pattern ($8/$40 instead of $10/$50).
	[/gpt-6\.3.*astra/, 'gpt-6.3-astra'],
	[/gpt-6.*astra/, 'gpt-6-astra'],
	[/gpt-6.*luna/, 'gpt-6-luna'],
	[/gpt-6.*terra/, 'gpt-6.1-terra'],
	[/gpt-6\.1/, 'gpt-6.1-sol'],
	[/gpt-6/, 'gpt-6-sol'],
	[/gpt-5\.1/, 'gpt-5.1'],
	[/gpt-5.*pro/, 'gpt-5-pro'],
	[/gpt-5.*nano/, 'gpt-5-nano'],
	[/gpt-5.*mini/, 'gpt-5-mini'],
	[/gpt-5/, 'gpt-5'],
	[/gpt-4\.1.*nano/, 'gpt-4.1-nano'],
	[/gpt-4\.1.*mini/, 'gpt-4.1-mini'],
	[/gpt-4\.1/, 'gpt-4.1'],
	[/\bo3.*pro/, 'o3-pro'],
	[/\bo3.*mini/, 'o3-mini'],
	[/\bo3/, 'o3'],
	[/\bo4.*mini/, 'o4-mini'],
	[/\bo1.*pro/, 'o1-pro'],
	[/\bo1.*mini/, 'o4-mini'],
	[/\bo1/, 'o1'],
	[/4o.*mini/, 'gpt-4o-mini'],
	[/4o/, 'gpt-4o'],
	// Legacy 3.5-turbo borrows the cheapest current profile.
	[/gpt-3\.5|3\.5-turbo/, 'gpt-4o-mini'],
];

/**
 * OpenAI models the vendor serves on /v1/responses and batch only: on chat completions the request is refused
 * Model cards at developers.openai.com, checked 30.09.2026
 * GPT-6 goes there by prefix: it calls functions with reasoning only on /v1/responses, on chat completions tools work
 * only at effort `none`, and Astra refuses even that
 */
const openAIResponsesOnlyModels: ReadonlySet<string> = new Set(['o1-pro', 'o3-pro', 'gpt-5-pro']);

const openAISettings: VoidStaticProviderInfo = {
	modelOptions: openAIModelOptions,
	modelOptionsFallback: modelName => {
		const recognized = firstMatchingProfile(modelName, openAIFallbackProfiles);
		return recognized ? { modelName, recognizedModelName: recognized, ...openAIModelOptions[recognized] } : null;
	},
	wireProtocolOfModel: recognizedModelName => recognizedModelName.startsWith('gpt-6') || openAIResponsesOnlyModels.has(recognizedModelName)
		? 'openai-responses'
		: undefined,
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
};

// ---------------- XAI ----------------
const xAIModelOptions = {
	// https://docs.x.ai/docs/guides/reasoning#reasoning
	// https://docs.x.ai/docs/models#models-and-pricing
	// Reference: https://docs.x.ai/docs/models (checked 2025-11-30)
	'grok-4': {
		contextWindow: 131_072, // TODO: Verify actual context window
		reservedOutputTokenSpace: null,
		cost: { input: 3.00, output: 15.00 }, // TODO: Verify pricing
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false, // TODO: Verify if grok-4 supports reasoning
	},
	'grok-3': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: null,
		cost: { input: 3.00, output: 15.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'grok-3-fast': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: null,
		cost: { input: 5.00, output: 25.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	// only mini supports thinking
	'grok-3-mini': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: null,
		cost: { input: 0.30, output: 0.50 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'high'], default: 'low' } },
	},
	'grok-3-mini-fast': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: null,
		cost: { input: 0.60, output: 4.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'high'], default: 'low' } },
	},
	'grok-2': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: null,
		cost: { input: 2.00, output: 10.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
} as const satisfies { [s: string]: VibeideStaticModelInfo };

/** xAI ids outside the table, narrow patterns first (see `firstMatchingProfile`). */
const xAIFallbackProfiles: ReadonlyArray<readonly [RegExp, keyof typeof xAIModelOptions]> = [
	[/grok-4/, 'grok-4'],
	[/grok-3.*mini.*fast/, 'grok-3-mini-fast'],
	[/grok-3.*mini/, 'grok-3-mini'],
	[/grok-3.*fast/, 'grok-3-fast'],
	[/grok-3/, 'grok-3'],
	[/grok-2/, 'grok-2'],
	[/grok/, 'grok-3'],
];

const xAISettings: VoidStaticProviderInfo = {
	modelOptions: xAIModelOptions,
	modelOptionsFallback: modelName => {
		const recognized = firstMatchingProfile(modelName, xAIFallbackProfiles);
		return recognized ? { modelName, recognizedModelName: recognized, ...xAIModelOptions[recognized] } : null;
	},
	// same implementation as openai
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
};


// ---------------- GEMINI ----------------
// Gemini 3 thinks always; depth is set by `thinking_level` (a string enum), NOT by `thinkingBudget`
// — see https://ai.google.dev/gemini-api/docs/thinking, hence `canTurnOffReasoning: false` on every 3.x profile
// `reasoningReservedOutputTokenSpace` repeats `reservedOutputTokenSpace`: with thinking on, `getReservedOutputTokenSpace`
// reads THIS field, and leaving it out would silently reserve nothing
function gemini3Thinking(values: string[], defaultLevel: string): Exclude<VibeideStaticModelInfo['reasoningCapabilities'], false> {
	return {
		supportsReasoning: true,
		canTurnOffReasoning: false,
		canIOReasoning: false,
		reasoningSlider: { type: 'effort_slider', values, default: defaultLevel },
		reasoningReservedOutputTokenSpace: 65_536,
	};
}

// Gemini 3.x Flash: 1M in, 64K out, the four thinking levels
const gemini3FlashBase = {
	contextWindow: 1_048_576, // 1M tokens input
	reservedOutputTokenSpace: 65_536, // 64K tokens output
	downloadable: false,
	supportsFIM: false,
	supportsSystemMessage: 'separated',
	specialToolFormat: 'gemini-style',
	reasoningCapabilities: gemini3Thinking(['minimal', 'low', 'medium', 'high'], 'medium'),
} as const satisfies Omit<VibeideStaticModelInfo, 'cost'>;

// Gemini 3.6, 3.7 and 3.8 Flash share one price list (ai.google.dev/gemini-api/docs/pricing, checked 30.09.2026)
const gemini3Flash = {
	...gemini3FlashBase,
	// Introductory rate, in force until the new year; output includes thinking tokens. We used to
	// carry the 2027 number alone, which doubled every estimate a user saw all through 2026.
	cost: { input: 0.75, output: 3.75, cache_read: 0.075 },
	costSchedule: {
		validUntil: '2027-01-01',
		after: { input: 1.50, output: 7.50 },
		note: 'вводная цена до 31.12.2026, дальше стандартная (ai.google.dev/gemini-api/docs/pricing); с 12.01.2027 запись кэша 1.25× входа (по сводке 12.12.2026, 23.12.2026)',
	},
} as const satisfies VibeideStaticModelInfo;

// Gemini 2.5 thinks by a token budget, the older control; the switch is the one the 2.5 Pro profile always had
// Served only to projects that already used them: «For any new projects, use our latest models» (the deprecations page)
const gemini25Thinking = {
	supportsReasoning: true,
	canTurnOffReasoning: true,
	canIOReasoning: false,
	reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 }, // max is really 24576
	reasoningReservedOutputTokenSpace: 8192,
} as const;

// Above 200K tokens of prompt the vendor bills the whole request at the higher Pro rates
const geminiProLongContext = { over_input_tokens: 200_000, input: 2, cache: 2, output: 1.5 } as const;

// Exported so the price gate in `geminiModelResolve.test.ts` can walk EVERY profile instead of a
// hand-kept id list — a profile added later with a zero price has to fail the build, not wait for
// someone to notice the estimator printing $0.00.
// Retired ids are gone from the table (the deprecations page, checked 30.09.2026): 3 Pro Preview, 3 Pro Image Preview,
// 2.0 and 1.5, the 2.5 previews. The fallback maps their names onto the replacements the vendor names
export const geminiModelOptions = { // https://ai.google.dev/gemini-api/docs/pricing
	// Gemini 4 Argon: окно 1 048 576 на вход и выход вместе, вывод по умолчанию 65 536 (до 1 048 576 в режиме long decode)
	// Мышление low, medium, high, по умолчанию medium; minimal и «выключено» вендор для неё не называет
	// Цена плоская: с 01.12.2026 $4/$20, чтение кэша $0.20; с 12.01.2027 запись кэша 1.25× входа = $5.00 (по сводке 12.12.2026, 23.12.2026)
	// Снят с выбора 15.12.2026: запросы обслуживает Carbon, поэтому deprecation с датой и заменой (по сводке 15.12.2026)
	'gemini-4-argon': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 4.00, output: 20.00, cache_read: 0.20 },
		costSchedule: {
			validUntil: '2027-01-12',
			after: { input: 4.00, output: 20.00, cache_read: 0.20, cache_write: 5.00 },
			note: 'с 12.01.2027 запись кэша 1.25× входа (по сводке 12.12.2026, 23.12.2026)',
		},
		deprecation: { date: '2026-12-15', replacedBy: 'gemini-4-carbon', note: 'с 15.12.2026 запросы обслуживает Gemini 4 Carbon (по сводке 15.12.2026)' },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: gemini3Thinking(['low', 'medium', 'high'], 'medium'),
	},
	// Gemini 4 Hydrogen: выход 12.11.2026, цена вендора $1.50/$7.50 за 1M токенов вход/выход
	// Профиль свой, а не Argon: без него `gemini-4-hydrogen` получал цену Argon, вдвое дороже на выходе
	// Окно, запас вывода и уровни мышления — как у Argon: вендор их для Hydrogen не менял
	// С 12.01.2027 запись кэша 1.25× входа = $1.875 (по сводке 12.12.2026, 23.12.2026)
	'gemini-4-hydrogen': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 1.50, output: 7.50 },
		costSchedule: {
			validUntil: '2027-01-12',
			after: { input: 1.50, output: 7.50, cache_write: 1.875 },
			note: 'с 12.01.2027 запись кэша 1.25× входа (по сводке 12.12.2026, 23.12.2026)',
		},
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: gemini3Thinking(['low', 'medium', 'high'], 'medium'),
	},
	// Gemini 4 Carbon (по сводке 20.11.2026, 18.12.2026, 22.12.2026, 23.12.2026): действующая замена Argon с 15.12.2026.
	// Окно 1M, мышление low/medium/high (умолчание medium, как у Argon), цена $4/$20; чтение кэша в сводке не названо.
	// С 12.01.2027 запись кэша 1.25× входа = $5.00 (по сводке 12.12.2026, 23.12.2026). Живьём не проверено.
	'gemini-4-carbon': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 4.00, output: 20.00 },
		costSchedule: {
			validUntil: '2027-01-12',
			after: { input: 4.00, output: 20.00, cache_write: 5.00 },
			note: 'с 12.01.2027 запись кэша 1.25× входа (по сводке 12.12.2026, 23.12.2026)',
		},
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: gemini3Thinking(['low', 'medium', 'high'], 'medium'),
	},
	// Gemini Helium (GA 18.12.2026; по сводке 19.12.2026, 22.12.2026, 23.12.2026): наследник Hydrogen.
	// Окно 1M; по умолчанию 64K вывода на запрос (65 536), синхронно до 128K, фоном long decode до 1M —
	// плоский запас оставлен 64K, как у соседей. Пять уровней мышления minimal/low/medium/high/xhigh, умолчание high.
	// Вход text/image/audio/video. Цена $1.50/$7.50 — вторичные источники (ToolColumn/aiweekly; OpenRouter batch
	// 0.75/3.75 согласуется), вендорская страница цен не открыта. С 12.01.2027 запись кэша 1.25× входа = $1.875
	// (по сводке 12.12.2026, 23.12.2026). Живьём не проверено.
	'gemini-helium': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 1.50, output: 7.50 },
		costSchedule: {
			validUntil: '2027-01-12',
			after: { input: 1.50, output: 7.50, cache_write: 1.875 },
			note: 'цена по сводке 19.12.2026; с 12.01.2027 запись кэша 1.25× входа (по сводке 12.12.2026, 23.12.2026)',
		},
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: gemini3Thinking(['minimal', 'low', 'medium', 'high', 'xhigh'], 'high'),
	},
	'gemini-3.8-flash': gemini3Flash,
	// Снята с выбора 08.10.2026, но адрес вендор не выключает: запросы сами уходят на замену
	// Даты выключения нет, поэтому в `deprecation` её тоже нет (ai.google.dev/gemini-api/docs/deprecations, сверено 22.10.2026)
	'gemini-3.7-flash': { ...gemini3Flash, deprecation: { replacedBy: 'gemini-3.8-flash' } },
	'gemini-3.6-flash': gemini3Flash,
	'gemini-3.5-flash': {
		...gemini3FlashBase,
		cost: { input: 1.50, output: 9.00, cache_read: 0.15 },
		deprecation: { replacedBy: 'gemini-3.6-flash' },
	},
	'gemini-3.5-flash-lite': {
		contextWindow: 1_048_576, // 1M tokens input
		reservedOutputTokenSpace: 65_536, // 64K tokens output
		cost: { input: 0.30, output: 2.50, cache_read: 0.03 }, // output includes thinking tokens
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: gemini3Thinking(['minimal', 'low', 'medium', 'high'], 'minimal'),
	},
	'gemini-3.1-flash-lite': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 0.25, output: 1.50, cache_read: 0.025 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: gemini3Thinking(['minimal', 'low', 'medium', 'high'], 'minimal'),
		deprecation: { date: '2027-05-07', replacedBy: 'gemini-3.5-flash-lite' },
	},
	// The Pro line is a preview; no 'minimal' level on Pro
	'gemini-3.1-pro-preview': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 2.00, output: 12.00, cache_read: 0.20, long_context: geminiProLongContext },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: gemini3Thinking(['low', 'medium', 'high'], 'high'),
	},
	'gemini-3-pro-image': {
		contextWindow: 65_536,
		reservedOutputTokenSpace: 32_768,
		cost: { input: 2.00, output: 12.00 }, // text+thinking output; IMAGE output is billed at 120.00/1M, which this flat model cannot express
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: false, // image generation model — no thinking_level control
	},
	'gemini-2.5-pro': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 1.25, output: 10.00, cache_read: 0.125, long_context: geminiProLongContext },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: gemini25Thinking,
		// Вендор направляет 2.5 Pro на 3.8 Flash; дату выключения не назвал, поэтому только замена
		deprecation: { replacedBy: 'gemini-3.8-flash', note: 'вендор направляет запросы 2.5 Pro на 3.8 Flash' },
	},
	'gemini-2.5-flash': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.30, output: 2.50, cache_read: 0.03 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: gemini25Thinking,
	},
	'gemini-2.5-flash-lite': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.10, output: 0.40, cache_read: 0.01 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: gemini25Thinking,
	},
} as const satisfies { [s: string]: VibeideStaticModelInfo };

const geminiSettings: VoidStaticProviderInfo = {
	modelOptions: geminiModelOptions,
	// An id the table does not have yet (a new Flash, a retired preview) resolves by its family, as on a gateway:
	// without a profile it came out priced at zero, and cost routing took it for a free model
	modelOptionsFallback: modelName => modelName.toLowerCase().includes('gemini') ? extensiveModelOptionsFallback(modelName) : null,
};



// ---------------- DEEPSEEK API ----------------
// https://api-docs.deepseek.com/quick_start/pricing
// Every id serves a thinking and a non-thinking mode behind the same name, and both modes take tools natively
// Without `specialToolFormat` the request goes out without `tools`, and the model writes its DSML call into the text:
// The vendor parses that markup into `tool_calls` only for a request that declared tools

// Peak hours of the price list: 01:00–04:00 and 06:00–10:00 UTC on weekdays, off-peak is half the peak rate
// Chinese public holidays are off-peak all day as well
// Their calendar changes every year, so it comes only from a provider file declaring the model with `timeOfDay`
const deepseekTimeOfDay: PriceTimeOfDay = {
	windows: [{ from: 60, to: 240 }, { from: 360, to: 600 }],
	days: [1, 2, 3, 4, 5],
	offPeakDates: new Set<string>(),
	offPeakFactor: 0.5,
};

// Not the R1 profile: V4 streams its reasoning in its own `reasoning_content` field (api-docs.deepseek.com/guides/thinking_mode)
// R1's `<think>` parsing on top of it would take the tag out of an answer that quotes one, and the answer after it with it
const deepseekApiBase = {
	supportsFIM: false,
	// As in the R1 profile it was split from: the docs show a system role for V4, but moving the prompt wants a live check
	supportsSystemMessage: false,
	reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true },
	specialToolFormat: 'openai-style',
	contextWindow: 1_000_000,
	reservedOutputTokenSpace: 32_000,
	downloadable: false,
} as const satisfies Partial<VibeideStaticModelInfo>;

const deepseekFlash = {
	...deepseekApiBase,
	// `supportsVision` is load-bearing on each DeepSeek id: it decides whether the vision gate may route an image here
	supportsVision: true,
	cost: { cache_read: .006, input: .30, output: 1.20, time_of_day: deepseekTimeOfDay },
} as const satisfies VibeideStaticModelInfo;

const deepseekModelOptions = {
	'deepseek-flash': deepseekFlash,
	// DeepSeek V4.1-Flash-1214 (по сводке 15.12.2026): exact API id `deepseek-v4.1-flash-1214`, 1,048,576 context,
	// vision input, 552B backbone. Reasoning defaults to high and takes none/low/high/max, so the slider covers
	// low/high/max and the off position sends `none`; prices are unchanged from `deepseek-flash`. The summary names
	// context/levels only from the V4 profile — alignment with the provider was not checked live, and the existing
	// broad `deepseek` quirks (reasoning_content roundtrip, forced tool_choice) are inherited unverified.
	'deepseek-v4.1-flash-1214': {
		...deepseekApiBase,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, reasoningOffEffort: 'none', reasoningSlider: { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'high' } },
		contextWindow: 1_048_576,
		supportsVision: true,
		cost: deepseekFlash.cost,
	},
	'deepseek-v4-pro': {
		...deepseekApiBase,
		supportsVision: false,
		cost: { cache_read: .044, input: 1.32, output: 3.96, time_of_day: deepseekTimeOfDay },
	},
	// Retired by the vendor; the id keeps answering, served by `deepseek-flash`
	'deepseek-v4-flash': {
		...deepseekFlash,
		deprecation: { replacedBy: 'deepseek-flash' },
	},
	// `deepseek-chat` / `deepseek-reasoner` removed — DeepSeek retired both ids on 2026-07-24
} as const satisfies { [s: string]: VibeideStaticModelInfo };


const deepseekSettings: VoidStaticProviderInfo = {
	modelOptions: deepseekModelOptions,
	// An id the list does not know yet still gets native tools: without a profile it would silently fall into XML mode
	// V4.1-Flash-1214 gets its own profile first; any other unknown id falls to the text-only Pro profile, which keeps
	// the vision gate shut, and its dearer price makes the estimate err high, not free
	modelOptionsFallback: modelName => {
		const lower = modelName.toLowerCase();
		if (lower.includes('deepseek-v4.1') || lower.includes('deepseek4.1') || lower.includes('1214')) {
			return { ...deepseekModelOptions['deepseek-v4.1-flash-1214'], modelName, recognizedModelName: 'deepseek-v4.1-flash-1214' };
		}
		return { ...deepseekModelOptions['deepseek-v4-pro'], modelName, recognizedModelName: 'deepseek-v4-pro' };
	},
	providerReasoningIOSettings: {
		// reasoning: OAICompat +  response.choices[0].delta.reasoning_content // https://api-docs.deepseek.com/guides/reasoning_model
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
};



// ---------------- MISTRAL ----------------

/**
 * Mistral Large 4 (docs.mistral.ai/models/mistral-large-4-0, checked 15.10.2026): open-weight multimodal MoE, 1M context.
 * The page lists two names for it, the alias `mistral-large-4` (the API examples use it) and the versioned `mistral-large-4-0`.
 * Prices are the list ones, $1.36 / $0.14 cached / $4.18 per 1M; the page also shows a sale at half of each with no end date,
 * so it is not recorded: `costSchedule` is for a promotion with a published deadline.
 * The page names no output limit: the reserve is the one of the other 1M-context models here.
 */
const mistralLarge4: VibeideStaticModelInfo = {
	contextWindow: 1_000_000,
	reservedOutputTokenSpace: 32_768,
	cost: { input: 1.36, cache_read: 0.14, output: 4.18 },
	supportsFIM: false,
	supportsVision: true,
	specialToolFormat: 'openai-style',
	downloadable: { sizeGb: 'not-known' },
	supportsSystemMessage: 'system-role',
	reasoningCapabilities: false,
};

// Mistral 5 Flash (preview 17.12.2026; по сводке 18.12.2026, 19.12.2026, 23.12.2026): 422.1B total / 24.1B active,
// 1M context, 256K output, multimodal text+image, $0.21/$0.60, cache read $0.025. TB 4.1: 47 (aireleasetracker)
// против 44.4 (marktechpost) — конфликт вторичных прогонов AA; в tbench/Vals записи нет. Streaming и tool-calling
// живьём не проверялись — ключа Mistral нет. В Ollama не добавляем: self-host 8×H100 / 4×H200 / 2×B200-B300.
const mistral5Flash: VibeideStaticModelInfo = {
	contextWindow: 1_000_000,
	reservedOutputTokenSpace: 256_000,
	cost: { input: 0.21, cache_read: 0.025, output: 0.60 },
	supportsFIM: false,
	supportsVision: true,
	specialToolFormat: 'openai-style',
	downloadable: { sizeGb: 'not-known' },
	supportsSystemMessage: 'system-role',
	reasoningCapabilities: false,
};

// Mistral 5 Nano (спеки раскрыты 18.12.2026; по сводке 19.12.2026, 23.12.2026): 95.2B total / 6.7B active,
// 1M context, вход text+image, $0.105/$0.30, cache read $0.0125; три уровня усилия low/high (умолчание)/max.
// Вывод в сводке не назван — запас 32K, как у других 1M-моделей. В Ollama не добавляем: одна H100/H200,
// ноутбучным классом не является (сводка 19.12.2026). Streaming/tool-calling живьём не проверялись.
const mistral5Nano: VibeideStaticModelInfo = {
	contextWindow: 1_000_000,
	reservedOutputTokenSpace: 32_768,
	cost: { input: 0.105, cache_read: 0.0125, output: 0.30 },
	supportsFIM: false,
	supportsVision: true,
	specialToolFormat: 'openai-style',
	downloadable: { sizeGb: 'not-known' },
	supportsSystemMessage: 'system-role',
	reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'high' } },
};

const mistralModelOptions = { // https://mistral.ai/products/la-plateforme#pricing https://docs.mistral.ai/getting-started/models/models_overview/#premier-models
	'mistral-5-flash': mistral5Flash,
	'mistral-5-nano': mistral5Nano,
	'mistral-large-4': mistralLarge4,
	'mistral-large-4-0': mistralLarge4,
	'mistral-large-latest': {
		contextWindow: 131_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 2.00, output: 6.00 },
		supportsFIM: true,
		specialToolFormat: 'openai-style',
		downloadable: { sizeGb: 73 },
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'mistral-medium-latest': { // https://openrouter.ai/mistralai/mistral-medium-3
		contextWindow: 131_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.40, output: 2.00 },
		supportsFIM: true,
		specialToolFormat: 'openai-style',
		downloadable: { sizeGb: 'not-known' },
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'codestral-latest': {
		contextWindow: 256_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.30, output: 0.90 },
		supportsFIM: true,
		specialToolFormat: 'openai-style',
		downloadable: { sizeGb: 13 },
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'ministral-8b-latest': { // ollama 'mistral'
		contextWindow: 131_000,
		reservedOutputTokenSpace: 4_096,
		cost: { input: 0.10, output: 0.10 },
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		downloadable: { sizeGb: 4.1 },
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'ministral-3b-latest': {
		contextWindow: 131_000,
		reservedOutputTokenSpace: 4_096,
		cost: { input: 0.04, output: 0.04 },
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		downloadable: { sizeGb: 'not-known' },
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
} as const satisfies { [s: string]: VibeideStaticModelInfo };

const mistralSettings: VoidStaticProviderInfo = {
	modelOptions: mistralModelOptions,
	modelOptionsFallback: (modelName) => {
		const lower = modelName.toLowerCase();
		if (lower.includes('mistral-5-flash') || lower.includes('mistral5-flash')) {
			return { modelName, recognizedModelName: 'mistral-5-flash', ...mistral5Flash };
		}
		if (lower.includes('mistral-5-nano') || lower.includes('mistral5-nano')) {
			return { modelName, recognizedModelName: 'mistral-5-nano', ...mistral5Nano };
		}
		return null;
	},
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
};


// ---------------- GROQ ----------------
const groqModelOptions = { // https://console.groq.com/docs/models, https://groq.com/pricing/
	// Both llama ids are off since 16.08.2026 on the free and developer tiers (console.groq.com/docs/deprecations)
	// A committed-spend enterprise contract keeps them, which is why the models page still lists them
	'llama-3.3-70b-versatile': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 32_768, // 32_768,
		cost: { input: 0.59, output: 0.79 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		deprecation: { date: '2026-08-16', replacedBy: 'openai/gpt-oss-120b' },
	},
	'llama-3.1-8b-instant': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.05, output: 0.08 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		deprecation: { date: '2026-08-16', replacedBy: 'openai/gpt-oss-20b' },
	},
	// The replacements Groq names for the llama pair; reasoning cannot be switched off, only its effort chosen
	// console.groq.com/docs/model/openai/gpt-oss-120b, …/gpt-oss-20b and /docs/reasoning, checked 30.09.2026
	'openai/gpt-oss-120b': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 0.15, cache_read: 0.075, output: 0.60 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'medium' } },
	},
	'openai/gpt-oss-20b': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 0.075, cache_read: 0.037, output: 0.30 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'medium' } },
	},
} as const satisfies { [s: string]: VibeideStaticModelInfo };
const groqSettings: VoidStaticProviderInfo = {
	modelOptions: groqModelOptions,
	modelOptionsFallback: (modelName) => { return null; },
	providerReasoningIOSettings: {
		// Must be set to either parsed or hidden when using tool calling https://console.groq.com/docs/reasoning
		input: {
			includeInPayload: (reasoningInfo) => {
				if (!reasoningInfo?.isReasoningEnabled) { return null; }
				if (reasoningInfo.type === 'budget_slider_value') {
					return { reasoning_format: 'parsed' };
				}
				// GPT-OSS: the level goes as `reasoning_effort`, and the reasoning already comes in its own field
				return openAICompatIncludeInPayloadReasoning(reasoningInfo);
			}
		},
		output: { nameOfFieldInDelta: 'reasoning' },
	},
};


// ---------------- GOOGLE VERTEX ----------------
const googleVertexModelOptions = {
} as const satisfies Record<string, VibeideStaticModelInfo>;
const googleVertexSettings: VoidStaticProviderInfo = {
	modelOptions: googleVertexModelOptions,
	modelOptionsFallback: (modelName) => { return null; },
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
};

// ---------------- MICROSOFT AZURE ----------------
const microsoftAzureModelOptions = {
} as const satisfies Record<string, VibeideStaticModelInfo>;
const microsoftAzureSettings: VoidStaticProviderInfo = {
	modelOptions: microsoftAzureModelOptions,
	modelOptionsFallback: (modelName) => { return null; },
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
};

// ---------------- AWS BEDROCK ----------------
const awsBedrockModelOptions = {
} as const satisfies Record<string, VibeideStaticModelInfo>;

const awsBedrockSettings: VoidStaticProviderInfo = {
	modelOptions: awsBedrockModelOptions,
	modelOptionsFallback: (modelName) => { return null; },
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
};


// ---------------- VLLM, OLLAMA, OPENAICOMPAT (self-hosted / local) ----------------
const ollamaModelOptions = {
	'qwen2.5-coder:7b': {
		contextWindow: 32_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 1.9 },
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style', // Ollama is OpenAI-compatible and supports tool calling
		reasoningCapabilities: false,
	},
	'qwen2.5-coder:3b': {
		contextWindow: 32_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 1.9 },
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style', // Ollama is OpenAI-compatible and supports tool calling
		reasoningCapabilities: false,
	},
	'qwen2.5-coder:1.5b': {
		contextWindow: 32_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: .986 },
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style', // Ollama is OpenAI-compatible and supports tool calling
		reasoningCapabilities: false,
	},
	'llama3.1': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 4.9 },
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style', // Ollama is OpenAI-compatible and supports tool calling
		reasoningCapabilities: false,
	},
	'qwen2.5-coder': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 4.7 },
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style', // Ollama is OpenAI-compatible and supports tool calling
		reasoningCapabilities: false,
	},
	'qwq': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 32_000,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 20 },
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style', // Ollama is OpenAI-compatible and supports tool calling
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: false, canTurnOffReasoning: false, openSourceThinkTags: ['<think>', '</think>'] },
	},
	'deepseek-r1': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 4.7 },
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style', // Ollama is OpenAI-compatible and supports tool calling
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: false, canTurnOffReasoning: false, openSourceThinkTags: ['<think>', '</think>'] },
	},
	'devstral:latest': {
		contextWindow: 131_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 14 },
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style', // Ollama is OpenAI-compatible and supports tool calling
		reasoningCapabilities: false,
	},

} as const satisfies Record<string, VibeideStaticModelInfo>;

export const ollamaRecommendedModels = ['qwen2.5-coder:1.5b', 'llama3.1', 'qwq', 'deepseek-r1', 'devstral:latest'] as const satisfies (keyof typeof ollamaModelOptions)[];


// Локальные открытые модели (Ollama / vLLM / LM Studio): свои профили до общей ветки qwen4 -> qwen4Max,
// иначе Qwen4-35B-A3B получил бы облачную цену, окно 128K и не имел бы зрения. По сводке 07.12–10.12.2026,
// 12.12.2026, 19.12.2026, 23.12.2026. Живьём локально не запускались.
const localQwen4_35bA3b: VibeideStaticModelInfo = {
	contextWindow: 1_048_576,
	reservedOutputTokenSpace: null,
	cost: { input: 0, output: 0 },
	downloadable: { sizeGb: 'not-known' },
	supportsFIM: false,
	supportsVision: true,
	supportsSystemMessage: 'system-role',
	specialToolFormat: 'openai-style',
	reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
};

const localMiniCPM5_15bA2_5b: VibeideStaticModelInfo = {
	contextWindow: 524_288,
	reservedOutputTokenSpace: null,
	cost: { input: 0, output: 0 },
	downloadable: { sizeGb: 'not-known' },
	supportsFIM: false,
	supportsSystemMessage: 'system-role',
	specialToolFormat: 'openai-style',
	reasoningCapabilities: false,
};

const localOpenWeightsProfiles: ReadonlyArray<readonly [RegExp, string, VibeideStaticModelInfo]> = [
	[/qwen4[-_.]?35b|qwen4:35b/, 'qwen4-35b-a3b', localQwen4_35bA3b],
	[/minicpm[-_.]?5/, 'minicpm5-15b-a2.5b', localMiniCPM5_15bA2_5b],
];

const localOpenWeightsFallback = (modelName: string): (VibeideStaticModelInfo & { modelName: string; recognizedModelName: string }) | undefined => {
	const lower = modelName.toLowerCase();
	for (const [pattern, recognizedModelName, profile] of localOpenWeightsProfiles) {
		if (pattern.test(lower)) {
			return { modelName, recognizedModelName, ...profile };
		}
	}
	return undefined;
};

const vLLMSettings: VoidStaticProviderInfo = {
	modelOptionsFallback: (modelName) => {
		const local = localOpenWeightsFallback(modelName);
		if (local) { return local; }
		// Explicit zero cost: local inference is free, so the recognized sibling's cloud price must not leak in.
		const fallback = extensiveModelOptionsFallback(modelName, { downloadable: { sizeGb: 'not-known' }, cost: { input: 0, output: 0 } });
		// vLLM is OpenAI-compatible, so all models should support tool calling via OpenAI-style format
		if (fallback && !fallback.specialToolFormat) {
			fallback.specialToolFormat = 'openai-style';
		}
		return fallback;
	},
	modelOptions: {},
	providerReasoningIOSettings: {
		// reasoning: OAICompat + response.choices[0].delta.reasoning_content // https://docs.vllm.ai/en/stable/features/reasoning_outputs.html#streaming-chat-completions
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
};

const lmStudioSettings: VoidStaticProviderInfo = {
	modelOptionsFallback: (modelName) => {
		const local = localOpenWeightsFallback(modelName);
		if (local) { return local; }
		// Explicit zero cost: local inference is free, so the recognized sibling's cloud price must not leak in.
		const fallback = extensiveModelOptionsFallback(modelName, { downloadable: { sizeGb: 'not-known' }, contextWindow: 4_096, cost: { input: 0, output: 0 } });
		// LM Studio is OpenAI-compatible, so all models should support tool calling via OpenAI-style format
		if (fallback && !fallback.specialToolFormat) {
			fallback.specialToolFormat = 'openai-style';
		}
		return fallback;
	},
	modelOptions: {},
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { needsManualParse: true },
	},
};

const ollamaSettings: VoidStaticProviderInfo = {
	modelOptionsFallback: (modelName) => {
		const local = localOpenWeightsFallback(modelName);
		if (local) { return local; }
		// Explicit zero cost: local inference is free, so the recognized sibling's cloud price must not leak in.
		const fallback = extensiveModelOptionsFallback(modelName, { downloadable: { sizeGb: 'not-known' }, cost: { input: 0, output: 0 } });
		// Ollama is OpenAI-compatible, so all models should support tool calling via OpenAI-style format
		if (fallback && !fallback.specialToolFormat) {
			fallback.specialToolFormat = 'openai-style';
		}
		return fallback;
	},
	modelOptions: ollamaModelOptions,
	providerReasoningIOSettings: {
		// reasoning: we need to filter out reasoning <think> tags manually
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { needsManualParse: true },
	},
};

/**
 * Universal modelOptionsFallback for OpenAI-compatible aggregator providers
 * (openCodeZen, openRouter, liteLLM, lmRoute, openAICompatible,
 * pollinations). Aggregators proxy any model behind an OpenAI-compatible
 * `/chat/completions` endpoint and almost universally support OpenAI tools
 * format — so unrecognized models (yesterday's minimax, tomorrow's maximax)
 * should default to native function-calling, not XML-in-prompt.
 *
 * Returns a synthesized fallback for completely unknown models so that
 * `specialToolFormat='openai-style'` is set even when the model id matches
 * none of `extensiveModelOptionsFallback`'s known families. Without this
 * helper, unknown models fell through to `defaultModelOptions` which has
 * no `specialToolFormat`, forcing the model into XML-in-prompt mode where
 * it routinely hallucinates tag formats (<bash>, <invoke>, <workspace_read>,
 * <minimax:tool_call>, etc.) that we then have to chase in the parser.
 *
 * Set `vibeide.llm.assumeNativeTools=false` to opt out (forces XML-in-prompt
 * for misbehaving aggregators where native tools fail with HTTP 4xx).
 */
const aggregatorOpenAIFallback: VoidStaticProviderInfo['modelOptionsFallback'] = (modelName, fallbackKnownValues) => {
	// No hardcoded substring-detection here. Model-quirks (numeric tool names,
	// missing required fields) are handled at runtime by per-(provider×model)
	// auto-downgrade in chatThreadService.runMessageLoop — see roadmap O.0–O.7
	// (Tool-call resilience). Default for unknown aggregator model: opt into
	// native function-calling, then downgrade based on observed behaviour.
	const fromExtensive = extensiveModelOptionsFallback(modelName, fallbackKnownValues);
	if (fromExtensive) {
		if (!fromExtensive.specialToolFormat) { fromExtensive.specialToolFormat = 'openai-style'; }
		return fromExtensive;
	}
	// Unknown model on an OpenAI-compatible aggregator — synthesize a generic
	// fallback that opts into native tools by default. Vendor-locked fields
	// (cost, downloadable) come from defaultModelOptions; the synthesized
	// recognizedModelName makes it visible in logs that this is a guess.
	return {
		recognizedModelName: '__aggregator_unknown__',
		modelName,
		...defaultModelOptions,
		specialToolFormat: 'openai-style',
		...(fallbackKnownValues ?? {}),
	};
};

const openaiCompatible: VoidStaticProviderInfo = {
	modelOptionsFallback: aggregatorOpenAIFallback,
	modelOptions: {},
	providerReasoningIOSettings: {
		// reasoning: we have no idea what endpoint they used, so we can't consistently parse out reasoning
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
};

const liteLLMSettings: VoidStaticProviderInfo = { // https://docs.litellm.ai/docs/reasoning_content
	modelOptionsFallback: (modelName) => aggregatorOpenAIFallback(modelName, { downloadable: { sizeGb: 'not-known' } }),
	modelOptions: {},
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
};

const lmRouteSettings: VoidStaticProviderInfo = { // OpenAI-compatible aggregator (lmrouter.com / self-hosted)
	modelOptionsFallback: (modelName) => aggregatorOpenAIFallback(modelName, { downloadable: { sizeGb: 'not-known' } }),
	modelOptions: {},
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
};

// ---------------- OPENCODE ZEN ----------------
// Model ids: https://opencode.ai/zen/v1/models — sync via RemoteCatalogService (refresh catalog in settings).
// Context limits: catalog entries may expose context_length in the future; until then, ids like gpt-5.1 / glm-5.1 match extensiveModelOptionsFallback; others use aggregator fallback (assumes openai-style tools).
const openCodeZenSettings: VoidStaticProviderInfo = {
	modelOptionsFallback: aggregatorOpenAIFallback,
	modelOptions: {},
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
};

// ---------------- POLLINATIONS ----------------
const pollinationsSettings: VoidStaticProviderInfo = {
	modelOptionsFallback: aggregatorOpenAIFallback,
	modelOptions: {},
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
};


// ---------------- OPENROUTER ----------------
const openRouterModelOptions_assumingOpenAICompat = {
	'qwen/qwen3-235b-a22b': {
		contextWindow: 40_960,
		reservedOutputTokenSpace: null,
		cost: { input: .10, output: .10 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false },
	},
	// Meituan LongCat-2.0 — 1M context, native tool-calling, cheap ($0.30/$1.20 per 1M).
	// Active parameters float between 33B and 56B per request, so latency varies noticeably
	// on identical prompts; that is the model's design, not a stall on our side.
	'meituan/longcat-2.0': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: null,
		cost: { input: .30, output: 1.20 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false },
	},
	// Thinking Machines Inkling — 1M context, strong coder, expensive ($1.00/$4.05 per 1M).
	// The vendor exposes reasoning effort as a NUMBER in 0.2..0.99, and the upper end inflates
	// output cost several-fold. The budget default is deliberately NOT wired here: the exact
	// payload field name is not confirmed by vendor docs, and inventing one would repeat the
	// Kimi K3 precedent (a rule written from a secondary source, never verified live).
	'thinkingmachines/inkling': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: null,
		cost: { input: 1.00, output: 4.05 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false },
	},
	// InclusionAI Ling-3.0-flash (MIT, 124B total / 5.1B active). Sampling for this model lives
	// in resources/model-quirks.json — see the `ling-3.0` rule and the note there for why.
	'inclusionai/ling-3.0-flash': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: .07, output: .28 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false },
	},
	'deepseek/deepseek-r1': {
		...openSourceModelOptions_assumingOAICompat.deepseekR1,
		specialToolFormat: 'openai-style',
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0.8, output: 2.4 },
		downloadable: false,
	},
	'anthropic/claude-sonnet-4': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: null,
		cost: { input: 3.00, output: 6.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 8192,
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 },
		},
	},
	'qwen/qwen-2.5-coder-32b-instruct': {
		...openSourceModelOptions_assumingOAICompat['qwen2.5coder'],
		contextWindow: 33_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0.07, output: 0.16 },
		downloadable: false,
	},
} as const satisfies { [s: string]: VibeideStaticModelInfo };

const openRouterSettings: VoidStaticProviderInfo = {
	modelOptions: openRouterModelOptions_assumingOpenAICompat,
	modelOptionsFallback: (modelName) => {
		const res = aggregatorOpenAIFallback(modelName);
		// openRouter does not support gemini-style, use openai-style instead
		if (res?.specialToolFormat === 'gemini-style') {
			res.specialToolFormat = 'openai-style';
		}
		return res;
	},
	providerReasoningIOSettings: {
		// reasoning: OAICompat + response.choices[0].delta.reasoning : payload should have {include_reasoning: true} https://openrouter.ai/announcements/reasoning-tokens-for-thinking-models
		input: {
			// https://openrouter.ai/docs/use-cases/reasoning-tokens
			includeInPayload: (reasoningInfo) => {
				if (!reasoningInfo?.isReasoningEnabled) { return null; }

				if (reasoningInfo.type === 'budget_slider_value') {
					return {
						reasoning: {
							max_tokens: reasoningInfo.reasoningBudget
						}
					};
				}
				if (reasoningInfo.type === 'effort_slider_value') {
					return {
						reasoning: {
							effort: reasoningInfo.reasoningEffort
						}
					};
				}
				return null;
			},
			// The router turns reasoning off the same way for every model behind it — shared with VibeIDEA's `openrouter` dialect.
			offPayload: { reasoning: { effort: 'none' } },
		},
		output: { nameOfFieldInDelta: 'reasoning' },
	},
};



// ---------------- MINIMAX ----------------
// Direct cloud, OpenAI-compatible. Base URL https://api.minimax.io/v1.
// Standard direct-provider profile (same shape as deepseek/openAI): accurate
// context window + reasoning metadata, no problematic-model workarounds.
// MiniMax-M2 is a thinking model (interleaved, always on) that streams its
// chain-of-thought in `reasoning_content`. Context spec: 204,800 tokens.
// Reference: https://platform.minimax.io/docs/api-reference/text-chat-openai
/**
 * Sakana Fugu — an orchestrator: it picks an executor from its own pool, and that executor's work is
 * billed as ordinary input/output tokens, so the visible tokens undercount the bill (`usage.token_details`
 * carries the split). Reasoning is MANDATORY here and the ladder is its own: `high` | `xhigh`, with `max`
 * accepted for compatibility and meaning `xhigh` (a distinct `max` exists only on fugu-ultra-v1.1). The
 * API rejects `low` and `medium` outright — which is exactly what our old default would have sent.
 * Verified 2026-09-12 against console.sakana.ai/get-started and the live OpenRouter catalog.
 */
const sakanaModelOptions = {
	'fugu-max': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 32_768,
		cost: { input: 2.00, output: 6.00, cache_read: 0.25 },
		downloadable: false,
		supportsFIM: false,
		supportsVision: true,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['high', 'xhigh', 'max'], default: 'high' } },
	},
	// Ultra v2 — `fugu-ultra` on the vendor API, `fugu-ultra-v2` on OpenRouter. Its price is TIERED:
	// past 272K prompt tokens the whole request is billed at $10/$45 with cache at $1.00 instead of
	// $5/$30 and $0.50 — the multipliers below. Read off the vendor's own tier in the live catalogue
	// (`pricing.overrides[0]`: prompt ×2, completion ×1.5, input_cache_read ×2), checked 12.09.2026.
	'fugu-ultra': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 32_768,
		cost: { input: 5.00, output: 30.00, cache_read: 0.50, long_context: { over_input_tokens: 272_000, input: 2, output: 1.5, cache: 2 } },
		downloadable: false,
		supportsFIM: false,
		supportsVision: true,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['high', 'xhigh', 'max'], default: 'xhigh' } },
	},
} as const satisfies { [s: string]: VibeideStaticModelInfo };

// Один профиль на релизный id и на прежний Preview: у них одинаковые возможности
const minimaxM31Flash = {
	contextWindow: 1_000_000,
	reservedOutputTokenSpace: 8_192,
	cost: { input: 0.15, output: 0.60, cache_read: 0.015 },
	downloadable: false,
	supportsFIM: false,
	supportsVision: true,
	specialToolFormat: 'openai-style',
	supportsSystemMessage: 'system-role',
	reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' } },
} as const satisfies VibeideStaticModelInfo;

// MiniMax-M4 (released 03.12.2026; по сводке 04.12.2026, 05.12.2026): 1M context, vision input, $0.80 / $3.10,
// cache read $0.05 across the whole 1M window, five effort levels. Included in every paid M Plan tier (Go / Explore /
// Build), not in Free; quota drains faster. The summary names neither the default level nor an off switch — the slider
// defaults to high and reasoning cannot be turned off, matching M3.1. Protocol fields were not checked live.
// MiniMax-M4-Highspeed (по сводке 18.12.2026): the same model at 200+ tok/s (2-3x the standard 82), exactly twice the
// price — $1.60 / $6.20, cache read $0.10. Its inclusion in M Plan is not stated in the summary.
// Use Highspeed for interactive large-context sessions, M4 / M3.1 for background work.
const minimaxM4 = {
	contextWindow: 1_000_000,
	reservedOutputTokenSpace: 8_192,
	cost: { input: 0.80, output: 3.10, cache_read: 0.05 },
	downloadable: false,
	supportsFIM: false,
	supportsVision: true,
	specialToolFormat: 'openai-style',
	supportsSystemMessage: 'system-role',
	reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' } },
} as const satisfies VibeideStaticModelInfo;

const minimaxM4Highspeed = {
	...minimaxM4,
	cost: { input: 1.60, output: 6.20, cache_read: 0.10 },
} as const satisfies VibeideStaticModelInfo;

const minimaxModelOptions = {
	// M3: 1M-token context (MSA architecture), native multimodality, three thinking modes via
	// `thinking:{type}`: 'adaptive' (model decides per request; the API default), 'enabled'
	// (always think), 'disabled'. The MiniMax API has no reasoning_effort — the slider values
	// ARE the thinking modes; includeInPayload below maps them to the `thinking` object.
	// Ref: https://www.minimax.io/models/text/m3 + platform.minimax.io text-chat-openai docs.
	'MiniMax-M3': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 8_192,
		// Standard tier, prompts up to 512K; past that the vendor charges 0.60/2.40 with cache reads at
		// 0.12 instead of 0.06 — every rate doubled, hence the tier below
		// (platform.minimax.io/docs/guides/pricing-paygo, checked 13.09.2026).
		// The old note here claimed cost was "not used for routing" — it is: `modelRouter` scores
		// `costPerM === 0` as a FREE model and adds points for it.
		cost: { input: 0.30, output: 1.20, cache_read: 0.06, long_context: { over_input_tokens: 512_000, input: 2, output: 2, cache: 2 } },
		downloadable: false,
		supportsFIM: false,
		supportsVision: true,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, stripThinkTagsFromContent: ['<think>', '</think>'], reasoningSlider: { type: 'effort_slider', values: ['adaptive', 'enabled'], default: 'adaptive' } },
	},
	// M3.1 Flash: 1M-контекст, картинки на входе. Релиз 19.10.2026, поштучная оплата $0.15 / $0.60, чтение кэша $0.015,
	// без разбивки по длине (platform.minimax.io/docs/guides/pricing-paygo, сверено 21.10.2026)
	// Мышление НЕ выключается: `thinking: disabled` и `reasoning_effort: none` отвечают 400 (text-anthropic-api: «always thinks»)
	// Уровни low…max, без уровня вендор ставит max и жжёт лимит подписки, поэтому ползунок всегда шлёт уровень
	// Рассуждение приходит полем `reasoning_content`, а не тегами в content
	'MiniMax-M3.1-Flash': minimaxM31Flash,
	'MiniMax-M4': minimaxM4,
	'MiniMax-M4-Highspeed': minimaxM4Highspeed,
	// Прежний id: до релиза модель обслуживалась только по подписке M Plan, и поштучной цены у неё не было
	// Из списков вендора он исчез, но у пользователей остался в настройках — профиль тот же, цена по релизной Flash как оценка:
	// ноль читался бы как бесплатная модель, а ставка M3 завышала бы вдвое
	'MiniMax-M3.1-Flash-Preview': minimaxM31Flash,
	'MiniMax-M2': {
		contextWindow: 204_800,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.30, output: 1.20, cache_read: 0.06 }, // same standard-tier rate as M3/M2.5
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, stripThinkTagsFromContent: ['<think>', '</think>'], reasoningSlider: { type: 'effort_slider', values: ['low', 'high'], default: 'low' } },
	},
	// Not found in the vendor documentation on 14.10.2026 (models-intro, pricing-paygo, text-anthropic-api) — verify before relying on it
	'MiniMax-M2-Stable': {
		contextWindow: 204_800,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.30, output: 1.20, cache_read: 0.06 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, stripThinkTagsFromContent: ['<think>', '</think>'], reasoningSlider: { type: 'effort_slider', values: ['low', 'high'], default: 'low' } },
	},
	// Not a thinking model: the M2 profile would send `reasoning_effort` and mirror an empty reasoning slot, neither of which it takes
	// The price is an aggregator estimate (the vendor publishes none); a zero would read as a free model to cost routing
	// On the subscription it does not count against the limit, judging by a user report (14.10.2026): ~140k rewrite texts in ~23 h
	// on the $11 plan, where M3 ran out after 2–3k. Not confirmed by the vendor — it may be closed without notice
	// Worth it for bulk rewriting and long texts: 1M context, no reasoning tokens
	'MiniMax-Text-01': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.20, output: 1.10 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
} as const satisfies { [s: string]: VibeideStaticModelInfo };

/**
 * The MiniMax profile of an id outside the table, by generation:
 * `text-01` → the non-thinking 1M-context Text-01, `m4` → M4 (Highspeed when named), `m3.1` → M3.1, `m3` → the 1M-context M3, anything else → M2
 * Text-01 comes first: it does not think at all, and the M2 profile would send it a reasoning level it has no use for
 * M4 comes before M3: the broad M3 branch would give Highspeed M3 pricing and the M3 thinking contract
 * M3.1 comes before M3: its thinking cannot be switched off, and the M3 profile would send `thinking: disabled`, a 400
 * Любой id поколения M3.1 уходит на релизный профиль; прежний Preview в таблице есть как запись, поэтому находится точным id
 */
function minimaxProfileOf(modelName: string): keyof typeof minimaxModelOptions {
	if (/text-?01/i.test(modelName)) { return 'MiniMax-Text-01'; }
	if (/m-?4/i.test(modelName)) { return /highspeed/i.test(modelName) ? 'MiniMax-M4-Highspeed' : 'MiniMax-M4'; }
	return /m-?3[.-]1/i.test(modelName) ? 'MiniMax-M3.1-Flash' : /m-?3/i.test(modelName) ? 'MiniMax-M3' : 'MiniMax-M2';
}

const minimaxSettings: VoidStaticProviderInfo = {
	modelOptions: minimaxModelOptions,
	// The catalog (/v1/models) still wins for an exact id
	modelOptionsFallback: (modelName) => {
		const recognized = minimaxProfileOf(modelName);
		return { modelName, recognizedModelName: recognized, ...minimaxModelOptions[recognized] };
	},
	providerReasoningIOSettings: {
		// Input: when reasoning is OFF, thinking is disabled via `thinking:{type:'disabled'}`.
		// When ON, M3's slider values ('adaptive'|'enabled') go out as the native `thinking`
		// object — the MiniMax API has no reasoning_effort. Anything else (M2's legacy
		// 'low'/'high') falls through to reasoning_effort for OpenAI-compatible gateways.
		input: {
			includeInPayload: (reasoningInfo) => {
				if (!reasoningInfo) { return null; }
				if (!reasoningInfo.isReasoningEnabled) { return { thinking: { type: 'disabled' } }; }
				if (reasoningInfo.type === 'effort_slider_value') {
					if (reasoningInfo.reasoningEffort === 'adaptive' || reasoningInfo.reasoningEffort === 'enabled') {
						return { thinking: { type: reasoningInfo.reasoningEffort } };
					}
					return { reasoning_effort: reasoningInfo.reasoningEffort };
				}
				return null;
			},
		},
		// Output: MiniMax-M3 emits a NATIVE reasoning channel — `reasoning_content` delta (mapped
		// to AI-SDK `reasoning-delta`). That is the authoritative reasoning source → fold + export.
		// It ALSO duplicates the same text as inline `<think>…</think>` in `content`; that duplicate
		// is stripped (not re-routed) via the model's `stripThinkTagsFromContent` so it never leaks
		// into the answer body and the native reasoning is never clobbered.
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
};


// ---------------- model settings of everything above ----------------

const modelSettingsOfProvider: { [providerName in ProviderName]: VoidStaticProviderInfo } = {
	// open source models
	deepseek: deepseekSettings,

	// open source models + providers (mixture of everything)
	openRouter: openRouterSettings,
	vLLM: vLLMSettings,
	ollama: ollamaSettings,

	liteLLM: liteLLMSettings,
	lmRoute: lmRouteSettings,
	lmStudio: lmStudioSettings,

	openCodeZen: openCodeZenSettings,
	minimax: minimaxSettings,
} as const;

/**
 * Таблицы возможностей моделей по вендорам: что умеет Claude, GPT, Gemini, Grok и так далее — контекст, цена, рассуждение,
 * формат инструментов. Эти вендоры больше не встроенные провайдеры, их подключает файл набора, но знание о моделях
 * не зависит от способа подключения: файловый провайдер Anthropic берёт профили Claude отсюда.
 * Провайдер выбирает таблицу по вендору (`providerVendor`): по своему id в любом написании или по родному адресу.
 */
const vendorProfiles: { readonly [vendor in ProviderVendor]: VoidStaticProviderInfo } = {
	anthropic: anthropicSettings,
	openAI: openAISettings,
	gemini: geminiSettings,
	xAI: xAISettings,
	mistral: mistralSettings,
	groq: groqSettings,
	googleVertex: googleVertexSettings,
	microsoftAzure: microsoftAzureSettings,
	awsBedrock: awsBedrockSettings,
	pollinations: pollinationsSettings,
	openAICompatible: openaiCompatible,
};


// ---------------- runtime provider registry (built-in + external file/network providers) ----------------

/**
 * Where a provider comes from. `builtin` = compiled into VibeIDE; `file` = `.vibe/providers.json`;
 * `network` = reserved for a future remote source. The tag is metadata — every consumer resolves
 * providers through ONE path (`resolveProvider`); the tag only drives visual grouping in the UI.
 */
export type ProviderSource = 'builtin' | 'file' | 'network';

/**
 * Minimal descriptor an external source hands to the registry. The registry builds a full
 * `VoidStaticProviderInfo` for it as an OpenAI-compatible provider — so its models resolve through the
 * SAME name-recognition (`aggregatorOpenAIFallback` → `extensiveModelOptionsFallback`) as built-in
 * aggregators. `modelCapOverrides` are per-model partial caps (from a file `static` list) overlaid on
 * the recognized baseline.
 */
export type ExternalProviderDescriptor = {
	id: string;
	source: 'file' | 'network';
	modelCapOverrides?: { [modelId: string]: Partial<VibeideStaticModelInfo> };
	/** `openrouter`: reasoning goes as OpenRouter spells it, the built-in `openRouter`'s settings, not OpenAI's field */
	reasoningDialect?: VibeReasoningDialect;
	/**
	 * Чей это провайдер: по id или по родному адресу (`vendorOfProvider`)
	 * С вендором провайдер берёт таблицу моделей вендора (профили Claude, GPT, Gemini), без него — общую OpenAI-совместимую
	 */
	vendor?: ProviderVendor;
};

const _externalProviders = new Map<string, { info: VoidStaticProviderInfo; source: 'file' | 'network'; vendor: ProviderVendor | undefined }>();

/**
 * Вендор провайдера в этом процессе: из реестра файловых провайдеров (id и адрес), иначе по одному id
 * Работает и до загрузки реестра — по id, как в тестах и в первые мгновения окна
 */
export const providerVendor = (providerName: ProviderId): ProviderVendor | undefined =>
	_externalProviders.get(providerName)?.vendor ?? vendorOfProviderId(providerName);

/**
 * What a provider file patching a BUILT-IN provider declares for its models: the vendor's price, the cache lifetime
 * and the retirement the vendor announced
 * Price-list data, not behaviour: tool format, context and reasoning stay the built-in's, as its key and endpoint do
 */
export type BuiltinModelPatch = Pick<Partial<VibeideStaticModelInfo>, 'cost' | 'promptCacheTtl' | 'deprecation'>;

/** provider id → lowercase model id → patch; replaced whole on each load of the files */
const _builtinModelPatches = new Map<string, ReadonlyMap<string, BuiltinModelPatch>>();

/** Replace the patches the provider files declare for built-in providers' models (both processes call it) */
export const setBuiltinModelPatches = (patches: Readonly<Record<string, Readonly<Record<string, BuiltinModelPatch>>>>): void => {
	_builtinModelPatches.clear();
	for (const [providerId, models] of Object.entries(patches)) {
		_builtinModelPatches.set(providerId, new Map(Object.entries(models).map(([modelId, patch]) => [modelId.toLowerCase(), patch])));
	}
};

/** The rate of a cache write for a model whose cache lives an hour: its declared hour rate, or twice the input */
function withHourCacheWrite(cost: ModelCost | undefined, ttl: '5m' | '1h' | undefined): ModelCost | undefined {
	if (!cost || ttl !== '1h') { return cost; }
	return { ...cost, cache_write: cost.cache_write_1h ?? cost.input * 2 };
}

/**
 * Таблица возможностей файлового провайдера
 * Без вендора — общая OpenAI-совместимая: модели узнаются по имени (`aggregatorOpenAIFallback`)
 * С вендором — его таблица и её запасной разбор по имени; что вендорская таблица не узнала, дораспознаёт общий разбор,
 * как у любого файлового провайдера, а не остаётся неизвестной моделью без инструментов
 */
const buildExternalProviderInfo = (d: ExternalProviderDescriptor): VoidStaticProviderInfo => {
	const base = d.vendor ? vendorProfiles[d.vendor] : undefined;
	const fallback: VoidStaticProviderInfo['modelOptionsFallback'] = base
		? (modelName, known) => base.modelOptionsFallback(modelName, known) ?? aggregatorOpenAIFallback(modelName, known)
		: aggregatorOpenAIFallback;
	const modelOptions: { [key: string]: VibeideStaticModelInfo } = { ...(base?.modelOptions ?? {}) };
	for (const [modelId, partial] of Object.entries(d.modelCapOverrides ?? {})) {
		// Recognized baseline for the exact id (vision/reasoning/tool-format/context), then the file's
		// curated partial caps win on top.
		const baseline: VibeideStaticModelInfo = fallback(modelId) ?? defaultModelOptions;
		modelOptions[modelId] = { ...baseline, ...partial };
	}
	const reasoningIO = d.reasoningDialect === 'openrouter'
		? openRouterSettings.providerReasoningIOSettings
		: (base?.providerReasoningIOSettings ?? openaiCompatible.providerReasoningIOSettings);
	return {
		providerReasoningIOSettings: reasoningIO,
		modelOptions,
		modelOptionsFallback: fallback,
		...(base?.wireProtocolOfModel ? { wireProtocolOfModel: base.wireProtocolOfModel } : {}),
	};
};

/** Replace the full set of external providers (called by the dynamic-providers service on each reload). */
export const setExternalProviders = (descriptors: readonly ExternalProviderDescriptor[]): void => {
	_externalProviders.clear();
	for (const d of descriptors) {
		const vendor = d.vendor ?? vendorOfProviderId(d.id);
		_externalProviders.set(d.id, { info: buildExternalProviderInfo({ ...d, vendor }), source: d.source, vendor });
	}
};

/** Resolve a provider's static info + source — built-in OR registered external — through ONE path. */
export const resolveProvider = (providerName: string): { info: VoidStaticProviderInfo; source: ProviderSource } | undefined => {
	if (Object.prototype.hasOwnProperty.call(modelSettingsOfProvider, providerName)) {
		return { info: modelSettingsOfProvider[providerName as ProviderName], source: 'builtin' };
	}
	const ext = _externalProviders.get(providerName);
	if (ext) { return { info: ext.info, source: ext.source }; }
	// Реестр ещё не загружен (тест, первые мгновения окна, отправка до синхронизации): id вендора знает его таблицу и так
	const vendor = vendorOfProviderId(providerName);
	return vendor ? { info: vendorProfiles[vendor], source: 'file' } : undefined;
};

/** All provider ids with their source, for UI iteration/grouping (built-ins first, then externals). */
export const allProviderEntries = (): { id: string; source: ProviderSource }[] => [
	...Object.keys(modelSettingsOfProvider).map(id => ({ id, source: 'builtin' as ProviderSource })),
	...Array.from(_externalProviders.entries(), ([id, v]) => ({ id, source: v.source as ProviderSource })),
];


// ---------------- exports ----------------

// returns the capabilities and the adjusted modelName if it was a fallback
/**
 * Subset of RemoteModelInfo (from IRemoteCatalogService) that getModelCapabilities
 * can actually use to override hardcoded defaults. Kept as a structural type here
 * to avoid pulling the full catalog module into common (no circular dep risk).
 *
 * The catalog is the *authoritative* source for `contextWindow` and `supportsVision`
 * — it's what the provider itself returned via /v1/models. Hardcoded fallbacks
 * are kept ONLY for fields the catalog never exposes (specialToolFormat,
 * supportsSystemMessage, reasoningCapabilities, supportsFIM).
 */
export type CatalogModelHint = {
	contextWindow?: number;
	supportsVision?: boolean;
	modality?: string;
	floatsTo?: string;
	cost?: ModelCost;
};

/**
 * Capabilities for DYNAMIC providers (`.vibe/providers.json`) keyed `providerId → modelId → caps`.
 * Set by `vibeDynamicProvidersService` (browser) so the pure `getModelCapabilities` below can
 * resolve a provider that isn't in the compile-time `modelSettingsOfProvider`. Module-level, like
 * the settings service's override holder — keeps this function pure of any service dependency.
 */
type ResolvedModelCapabilities = VibeideStaticModelInfo & (
	| { modelName: string; recognizedModelName: string; isUnrecognizedModel: false }
	| { modelName: string; recognizedModelName?: undefined; isUnrecognizedModel: true }
);

/**
 * Возможности модели с учётом расписания цены.
 *
 * A promotional rate is a price with an expiry date, and both halves are published together. The
 * schedule is resolved HERE, at the single point every consumer already goes through, so the spend
 * report, the router's cheap-model preference and the pre-flight cost estimate cannot disagree
 * about what a model costs today. Resolving it at each call site is what let our own built-in
 * `gemini-3.6-flash` carry the 2027 price while the vendor was still charging half of it.
 */
export const getModelCapabilities = (
	providerName: ProviderId,
	modelName: string,
	overridesOfModel: OverridesOfModel | undefined,
	catalogInfo?: CatalogModelHint | undefined,
): ResolvedModelCapabilities => {
	const resolved = resolveModelCapabilities(providerName, modelName, overridesOfModel, catalogInfo);
	const scheduled = effectiveCost(resolved.cost, resolved.costSchedule?.validUntil, resolved.costSchedule?.after, Date.now());
	// Every request of a model declared with an hour of cache life writes at the hour rate — the one the ledger must bill
	const cost = withHourCacheWrite(scheduled, resolved.promptCacheTtl);
	return cost && cost !== resolved.cost ? { ...resolved, cost } : resolved;
};

const resolveModelCapabilities = (
	providerName: ProviderId,
	modelName: string,
	overridesOfModel: OverridesOfModel | undefined,
	catalogInfo?: CatalogModelHint | undefined,
): VibeideStaticModelInfo & (
	| { modelName: string; recognizedModelName: string; isUnrecognizedModel: false }
	| { modelName: string; recognizedModelName?: undefined; isUnrecognizedModel: true }
) => {
	// Resolve through the unified registry — built-in OR external (.vibe/providers.json) provider, the
	// SAME path. A dynamic provider is registered as openai-compatible, so its models flow through the
	// same name-recognition (vision/reasoning/tool-format/context) as built-in aggregators. Unknown id
	// ("auto", or a provider removed from the file) → generic default caps, still let catalog fill in.
	const resolved = resolveProvider(providerName);
	if (!resolved) {
		return { modelName, ...defaultModelOptions, ...catalogFields(catalogInfo), isUnrecognizedModel: true };
	}

	const lowercaseModelName = modelName.toLowerCase();

	const { modelOptions, modelOptionsFallback } = resolved.info;
	// A provider file patching this built-in: its price and cache lifetime win over the built-in's and the catalogue's
	const filePatch = resolved.source === 'builtin' ? _builtinModelPatches.get(providerName)?.get(lowercaseModelName) : undefined;

	// Get any override settings for this model. Auto-detected overrides expire
	// after AUTO_DOWNGRADE_TTL_MS — past that point the model gets a fresh
	// chance on whatever default specialToolFormat was, in case the upstream
	// quirk got fixed. Manual user overrides (no `_autoDetected` flag) never
	// expire. See roadmap O.4 (reset mechanism).
	const rawOverrides = overridesOfModel?.[providerName]?.[modelName];
	const overrides = (rawOverrides?._autoDetected && typeof rawOverrides._detectedAt === 'number')
		? (Date.now() - rawOverrides._detectedAt < AUTO_DOWNGRADE_TTL_MS ? rawOverrides : undefined)
		: rawOverrides;

	// Source priority (later wins via spread):
	//   1) hardcoded modelOptions / fallback (baseline + provider-specific fields
	//      that catalogs don't carry: specialToolFormat, supportsSystemMessage,
	//      reasoningCapabilities, supportsFIM)
	//   2) catalog hint (authoritative for contextWindow / supportsVision —
	//      these come straight from the provider's /v1/models response)
	//   3) user / auto-detected overrides (manual user adjustments and TTL'd
	//      auto-downgrade overrides win over everything else)

	// `null` is the persistable "forced off" sentinel in overrides (survives JSON/IPC,
	// unlike undefined) — normalize it back to undefined BEFORE the spread so downstream
	// consumers keep their simple `'openai-style' | … | undefined` view. The key itself
	// stays present so the spread still shadows the baseline value.
	const overridesNorm = (overrides === undefined ? undefined
		: overrides.specialToolFormat === null ? { ...overrides, specialToolFormat: undefined }
			: overrides
	) as (Partial<Omit<ModelOverrides, 'specialToolFormat'>> & { specialToolFormat?: 'openai-style' | 'anthropic-style' | 'gemini-style' }) | undefined;

	// search model options object directly first
	for (const modelName_ in modelOptions) {
		const lowercaseModelName_ = modelName_.toLowerCase();
		if (lowercaseModelName === lowercaseModelName_) {
			// The table is matched without case, so its entry is taken by its own key: read by the model's spelling, the entry came out undefined
			return { ...modelOptions[modelName_], ...catalogFields(catalogInfo), ...filePatch, ...overridesNorm, modelName, recognizedModelName: modelName_, isUnrecognizedModel: false };
		}
	}

	const result = modelOptionsFallback(modelName);
	if (result) {
		return { ...result, ...catalogFields(catalogInfo), ...filePatch, ...overridesNorm, modelName: result.modelName, isUnrecognizedModel: false };
	}

	return { modelName, ...defaultModelOptions, ...catalogFields(catalogInfo), ...filePatch, ...overridesNorm, isUnrecognizedModel: true };
};

/**
 * Extracts ONLY the catalog-authoritative fields (contextWindow, supportsVision,
 * modality, cost). We don't take everything from the catalog — provider-specific
 * routing fields (specialToolFormat etc.) stay in the hardcoded fallback because
 * /v1/models doesn't expose them reliably. Undefined catalog → empty object.
 */
const catalogFields = (info: CatalogModelHint | undefined): Partial<VibeideStaticModelInfo> => {
	if (!info) { return {}; }
	const out: Partial<VibeideStaticModelInfo> = {};
	if (typeof info.contextWindow === 'number' && info.contextWindow > 0) { out.contextWindow = info.contextWindow; }
	if (typeof info.supportsVision === 'boolean') { out.supportsVision = info.supportsVision; }
	if (typeof info.modality === 'string' && info.modality.length > 0) { out.modality = info.modality; }
	if (typeof info.floatsTo === 'string' && info.floatsTo.length > 0) { out.floatsTo = info.floatsTo; }
	// Copied whole, not field by field: a hand-listed copy is how the cache rates and the
	// long-prompt tier were dropped on their way from the catalogue to the ledger.
	if (info.cost && typeof info.cost.input === 'number' && typeof info.cost.output === 'number') {
		out.cost = { ...info.cost };
	}
	return out;
};

// non-model settings
export const getProviderCapabilities = (providerName: ProviderId) => {
	// Unified path: built-in OR external (.vibe/providers.json) provider. An external provider is
	// registered as openai-compatible, so it carries the same reasoning IO settings; an unknown id
	// still falls back to openAICompatible rather than destructuring undefined.
	const info = resolveProvider(providerName)?.info ?? openaiCompatible;
	const { providerReasoningIOSettings, wireProtocolOfModel } = info;
	return { providerReasoningIOSettings, wireProtocolOfModel };
};


export type SendableReasoningInfo = {
	type: 'budget_slider_value';
	isReasoningEnabled: true;
	reasoningBudget: number;
} | {
	type: 'effort_slider_value';
	isReasoningEnabled: true;
	reasoningEffort: string;
} | null;



/**
 * Whether reasoning is on for a selection.
 *
 * A model that cannot turn reasoning off ignores a stored «off»: that value is left over from another
 * model or an older entry, and honouring it sends no level at all — the vendor then thinks at its own
 * default, which for GLM-5.3 is `max`, the most expensive one. The slider of such a model has no «off»
 * position, so the level on the wire is the one the user sees.
 */
export function resolveReasoningEnabled(stored: boolean | undefined, canTurnOff: boolean, featureName: FeatureName): boolean {
	if (!canTurnOff) {
		return true;
	}
	return stored ?? featureName === 'Chat';
}

export const getIsReasoningEnabledState = (
	featureName: FeatureName,
	providerName: ProviderId,
	modelName: string,
	modelSelectionOptions: ModelSelectionOptions | undefined,
	overridesOfModel: OverridesOfModel | undefined,
) => {
	const { supportsReasoning, canTurnOffReasoning } = getModelCapabilities(providerName, modelName, overridesOfModel).reasoningCapabilities || {};
	if (!supportsReasoning) { return false; }

	return resolveReasoningEnabled(modelSelectionOptions?.reasoningEnabled, !!canTurnOffReasoning, featureName);
};


export const getReservedOutputTokenSpace = (providerName: ProviderId, modelName: string, opts: { isReasoningEnabled: boolean; overridesOfModel: OverridesOfModel | undefined }) => {
	const {
		reasoningCapabilities,
		reservedOutputTokenSpace,
	} = getModelCapabilities(providerName, modelName, opts.overridesOfModel);
	return opts.isReasoningEnabled && reasoningCapabilities ? reasoningCapabilities.reasoningReservedOutputTokenSpace : reservedOutputTokenSpace;
};

// used to force reasoning state (complex) into something simple we can just read from when sending a message
export const getSendableReasoningInfo = (
	featureName: FeatureName,
	providerName: ProviderId,
	modelName: string,
	modelSelectionOptions: ModelSelectionOptions | undefined,
	overridesOfModel: OverridesOfModel | undefined,
): SendableReasoningInfo => {

	const { reasoningSlider: reasoningBudgetSlider } = getModelCapabilities(providerName, modelName, overridesOfModel).reasoningCapabilities || {};
	const isReasoningEnabled = getIsReasoningEnabledState(featureName, providerName, modelName, modelSelectionOptions, overridesOfModel);
	if (!isReasoningEnabled) { return null; }

	// check for reasoning budget
	const reasoningBudget = reasoningBudgetSlider?.type === 'budget_slider' ? modelSelectionOptions?.reasoningBudget ?? reasoningBudgetSlider?.default : undefined;
	if (reasoningBudget) {
		return { type: 'budget_slider_value', isReasoningEnabled: isReasoningEnabled, reasoningBudget: reasoningBudget };
	}

	// check for reasoning effort
	// Brought inside the model's levels: a stored level the model lacks is refused by the vendor (DeepSeek: HTTP 400).
	const reasoningEffort = reasoningBudgetSlider?.type === 'effort_slider' ? effortWithinValues(modelSelectionOptions?.reasoningEffort, reasoningBudgetSlider.values, reasoningBudgetSlider.default) : undefined;
	if (reasoningEffort) {
		return { type: 'effort_slider_value', isReasoningEnabled: isReasoningEnabled, reasoningEffort: reasoningEffort };
	}

	return null;
};

/**
 * Whether a model id may lead to a different model tomorrow: declared `floating` in providers.json, or
 * resolved by the catalogue to another slug (`floatsTo`). «Auto», the council and plans use it; routing
 * a durable decision onto moving ground is what silent substitutions are made of.
 */
export function isFloatingModel(capabilities: Pick<VibeideStaticModelInfo, 'floating' | 'floatsTo'>): boolean {
	return capabilities.floating === true || (typeof capabilities.floatsTo === 'string' && capabilities.floatsTo.length > 0);
}
