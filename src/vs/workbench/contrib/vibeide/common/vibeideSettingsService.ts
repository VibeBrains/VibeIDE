/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { deepClone } from '../../../../base/common/objects.js';
import { IEncryptionService } from '../../../../platform/encryption/common/encryptionService.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IMetricsService } from './metricsService.js';
import { vibeLog } from './vibeLog.js';
import { defaultProviderSettings, getModelCapabilities, isFloatingModel, ModelOverrides, VibeideStaticModelInfo } from './modelCapabilities.js';
import { retiredForAutoPick } from './modelDeprecation.js';
import type { VibeProviderEntry, VibeReasoningDialect } from './vibeProvidersFile.js';
import { PROVIDER_FILES_MIGRATION_KEY, PROVIDER_MIGRATION_NOTICE_KEY, VOID_SETTINGS_STORAGE_KEY } from './storageKeys.js';
import { migrateLegacyProviders, ProviderMigratableState, ProviderMigrationReport, providerMigrationWorthMentioning } from './providerMigration.js';
import { providerSupportsFIM } from './providerFim.js';
import type { ProviderVendor } from './providerVendor.js';
import type { ProviderParamField } from './vibeProviderParams.js';
import type { BuiltinWireHints } from './builtinWireHints.js';
import { withBuiltinFileModels, withoutFileModels } from './builtinFileModels.js';
import { isChatPermissionMode, migratedPermissionMode } from './chatPermissionMode.js';
import { SUBAGENT_REASONING_EFFORTS, SubagentReasoningEffort } from './subagentReasoning.js';
import { autoFallbackProviderIds, defaultSettingsOfProvider, FeatureName, isBuiltinProviderId, ProviderId, ProviderName, ModelSelectionOfFeature, SettingsOfProvider, SettingName, providerNames, ModelSelection, modelSelectionsEqual, featureNames, VibeideStatefulModelInfo, GlobalSettings, GlobalSettingName, defaultGlobalSettings, ModelSelectionOptions, OptionsOfModelSelection, ChatMode, OverridesOfModel, defaultOverridesOfModel, MCPUserStateOfName as MCPUserStateOfName, MCPUserState, MinimalismMode } from './vibeideSettingsTypes.js';


// name is the name in the dropdown
export type ModelOption = {
	name: string;
	selection: ModelSelection;
	/** Provenance marker for CONFIG-provider models (providers.json), surfaced in the picker so
	 *  the user knows when caps were customized in their file. `'override'` = present in the live catalog
	 *  AND patched by a same-id `static` entry (caps may differ from the provider's defaults); `'manual'`
	 *  = defined only in the file (not returned by the catalog). Absent = plain catalog / built-in. */
	fileNote?: 'override' | 'manual';
	/** A file `static` id the live catalogue (/models) answered without — the picker warns it is dead or renamed. */
	catalogMissing?: true;
};



type SetSettingOfProviderFn = <S extends SettingName>(
	providerName: ProviderId,
	settingName: S,
	newVal: SettingsOfProvider[ProviderName][S extends keyof SettingsOfProvider[ProviderName] ? S : never],
) => Promise<void>;

type SetModelSelectionOfFeatureFn = <K extends FeatureName>(
	featureName: K,
	newVal: ModelSelectionOfFeature[K],
) => Promise<void>;

type SetGlobalSettingFn = <T extends GlobalSettingName>(settingName: T, newVal: GlobalSettings[T]) => void;

type SetOptionsOfModelSelection = (featureName: FeatureName, providerName: ProviderId, modelName: string, newVal: Partial<ModelSelectionOptions>) => void;

/** Recursively strips `readonly` so the one-time settings-blob migration can mutate in place. */
type DeepWritable<T> = T extends ReadonlyArray<infer E>
	? Array<DeepWritable<E>>
	: T extends object
	? { -readonly [K in keyof T]: DeepWritable<T[K]> }
	: T;

/** Stateful model row as stored by older builds — carries pre-1.2.5 boolean flags that the migration
 *  loop folds into the current `type` discriminator. */
type LegacyStatefulModelInfo = DeepWritable<VibeideStatefulModelInfo> & {
	isAutodetected?: boolean;
	isDefault?: boolean;
};

/** Per-provider settings as stored by older builds (legacy `headersJSON`, legacy model flags, and the
 *  pre-1.2.4 `openCode` provider id). */
type LegacyProviderSettings = {
	_didFillInProviderSettings?: boolean;
	headersJSON?: string;
	models: LegacyStatefulModelInfo[];
};

/** Global settings as stored by older builds — `autoApprove` could be a boolean before 1.2.5, а вместо режима
 *  разрешений лежали флаг автопилота и поля YOLO */
type LegacyGlobalSettings = DeepWritable<Omit<GlobalSettings, 'autoApprove' | 'chatPermissionMode'>> & {
	autoApprove: GlobalSettings['autoApprove'] | boolean;
	chatPermissionMode?: unknown;
	chatAgentAutopilot?: unknown;
	enableYOLOMode?: unknown;
	yoloRiskThreshold?: unknown;
	yoloConfidenceThreshold?: unknown;
};

/** Mutable, legacy-augmented view of a persisted settings blob, used only during the one-time
 *  migration in `readAndInitializeState`. Fields absent from the live types (e.g. a boolean
 *  `autoApprove`, the `openCode` provider key) are reachable here without resorting to `any`. */
type LegacyMigrationState = {
	settingsOfProvider: Record<string, LegacyProviderSettings>;
	modelSelectionOfFeature: DeepWritable<ModelSelectionOfFeature>;
	optionsOfModelSelection: DeepWritable<OptionsOfModelSelection>;
	globalSettings: LegacyGlobalSettings;
};

/** Переносит старые настройки одобрения в режим разрешений и стирает ключи, которых больше нет в типе */
function migratePermissionMode(globalSettings: LegacyGlobalSettings): void {
	// Невалидное или отсутствующее значение — выводим из автопилота и галочки «правки»
	if (!isChatPermissionMode(globalSettings.chatPermissionMode)) {
		globalSettings.chatPermissionMode = migratedPermissionMode(globalSettings);
	}
	delete globalSettings.chatAgentAutopilot;
	delete globalSettings.enableYOLOMode;
	delete globalSettings.yoloRiskThreshold;
	delete globalSettings.yoloConfidenceThreshold;
	// Галочка «правки» стала режимом; терминал и MCP-инструменты остаются постоянными разрешениями
	if (typeof globalSettings.autoApprove === 'object' && globalSettings.autoApprove !== null) {
		delete globalSettings.autoApprove.edits;
	}
}


export type VibeideSettingsState = {
	readonly settingsOfProvider: SettingsOfProvider; // optionsOfProvider
	readonly modelSelectionOfFeature: ModelSelectionOfFeature; // stateOfFeature
	readonly optionsOfModelSelection: OptionsOfModelSelection;
	readonly overridesOfModel: OverridesOfModel;
	readonly globalSettings: GlobalSettings;
	readonly mcpUserStateOfName: MCPUserStateOfName; // user-controlled state of MCP servers

	/** API keys typed into the Settings UI for DYNAMIC providers (.vibe/providers.json), keyed by file
	 *  id. Persisted here (the file is the connection source-of-truth, so the key can't live in the
	 *  file); the dynamic-providers service folds these back into key resolution + the seeded entry. */
	readonly dynamicProviderApiKeys?: Record<string, string>;

	/**
	 * Значения параметров файловых провайдеров (`params` в файле): регион и проект Vertex, ресурс Azure, адрес шлюза.
	 * Ключ — id провайдера, затем имя параметра. Лежат отдельно от файла по той же причине, что и ключи: засеянный файл
	 * общий для всех проектов и своих значений нести не может. Сервис файловых провайдеров подставляет их в адрес и заголовки.
	 */
	readonly dynamicProviderParams?: Record<string, Record<string, string>>;

	/**
	 * Модели, которые человек добавил файловому провайдеру сам, — кнопкой «Добавить модель». Каталог вендора или `static`
	 * файла их не знает (тонкая настройка `ft:…`, развёртывание Azure, модель шлюза Bedrock). Ключ — id провайдера.
	 */
	readonly dynamicCustomModels?: Record<string, string[]>;

	/** Per-model hide toggles for models a provider FILE declares: DYNAMIC providers, and the `static` models a file adds to a
	 *  built-in; keyed by provider id then model id. Explicit user overrides of the default (file `static` models default shown;
	 *  catalog-only models of a dynamic provider default hidden). Persisted; applied by the dynamic-providers service to gate
	 *  the chat picker, and by `withBuiltinFileModels` for a built-in. */
	readonly dynamicModelHidden?: Record<string, Record<string, boolean>>;

	/** Per-role model mapping for Vibe Agents subagents (VA.2 «модель на роль»), keyed by SubagentType.
	 *  Absent key / null = inherit the Chat model. Deliberately NOT part of `FeatureName` — roles are
	 *  an open set, features a closed union. Consumed by `vibeSubagentRunnerService`. */
	readonly modelSelectionOfRole?: Readonly<Record<string, ModelSelection | null>>;
	/** Reasoning effort of a role; absent/null inherits the options of the current Chat model. */
	readonly reasoningEffortOfRole?: Readonly<Record<string, SubagentReasoningEffort | null>>;

	/** Cumulative token ceiling per role over the budget window (`vibeide.subagent.budgetWindowDays`),
	 *  keyed by SubagentType. Absent key / null = unlimited. `vibeide.subagent.maxTokens` caps ONE run;
	 *  this caps how much a role may spend across many. Consumed by `vibeSubagentService.spawn`. */
	readonly tokenBudgetOfRole?: Readonly<Record<string, number | null>>;

	/** Money ceilings per role: `perRun` becomes that run's token quota at launch, `perDay` refuses a
	 *  launch once the window's spend reaches it. Kept beside the token ceiling, not instead of it —
	 *  tokens bound the context a run chews through, dollars bound the bill, and the rate between them
	 *  differs tenfold between models. Absent key / null = no money ceiling. */
	readonly usdBudgetOfRole?: Readonly<Record<string, { readonly perRun?: number; readonly perDay?: number } | null>>;

	readonly _modelOptions: ModelOption[]; // computed based on the two above items
};

// type RealVoidSettings = Exclude<keyof VibeideSettingsState, '_modelOptions'>
// type EventProp<T extends RealVoidSettings = RealVoidSettings> = T extends 'globalSettings' ? [T, keyof VibeideSettingsState[T]] : T | 'all'


/** Passed to setAutodetectedModels; for `source === 'remoteCatalog'` new ids default to hidden unless `defaultHiddenForNew: false`. */
export type AutodetectModelsLogging = {
	defaultHiddenForNew?: boolean;
	/** Merge path from RefreshModelService / remote catalogs (OpenRouter, OpenCode, …). */
	source?: 'remoteCatalog';
} & Record<string, unknown>;

export interface IVibeideSettingsService {
	readonly _serviceBrand: undefined;
	readonly state: VibeideSettingsState; // in order to play nicely with react, you should immutably change state
	readonly waitForInitState: Promise<void>;

	onDidChangeState: Event<void>;

	setSettingOfProvider: SetSettingOfProviderFn;
	/**
	 * Значение параметра файлового провайдера из его карточки (`params` файла). Пустая строка убирает значение,
	 * и параметр возвращается к умолчанию файла. Сервис файловых провайдеров перечитывает провайдера сам.
	 */
	setDynamicProviderParam(providerId: ProviderId, paramName: string, value: string): Promise<void>;
	setModelSelectionOfFeature: SetModelSelectionOfFeatureFn;
	/** VA.2 «модель на роль»: set/replace a role's model; `null` clears the mapping (inherit Chat). */
	setModelSelectionOfRole(roleType: string, selection: ModelSelection | null): Promise<void>;
	setReasoningEffortOfRole(roleType: string, effort: SubagentReasoningEffort | null): Promise<void>;
	setTokenBudgetOfRole(roleType: string, budget: number | null): Promise<void>;
	setUsdBudgetOfRole(roleType: string, budget: { perRun?: number; perDay?: number } | null): Promise<void>;
	setOptionsOfModelSelection: SetOptionsOfModelSelection;
	setGlobalSetting: SetGlobalSettingFn;
	// setMCPServerStates: (newStates: MCPServerStates) => Promise<void>;

	// setting to undefined CLEARS it, unlike others:
	setOverridesOfModel(providerName: ProviderId, modelName: string, overrides: Partial<ModelOverrides> | undefined): Promise<void>;

	/** Merge per-model overrides in one write (e.g. contextWindow from provider catalog). */
	mergeOverridesForProviderModels(providerName: ProviderId, updates: Record<string, Partial<ModelOverrides>>): Promise<void>;

	dangerousSetState(newState: VibeideSettingsState): Promise<void>;
	resetState(): Promise<void>;

	setAutodetectedModels(providerName: ProviderId, modelNames: string[], logging: AutodetectModelsLogging): Promise<void>;

	/** Drop per-model overrides that no longer exist in settingsOfProvider (e.g. after catalog sync). */
	pruneOverridesToProviderModels(providerName: ProviderId): Promise<void>;
	toggleModelHidden(providerName: ProviderId, modelName: string): void;
	addModel(providerName: ProviderId, modelName: string): void;
	deleteModel(providerName: ProviderId, modelName: string): boolean;

	/** Apply `.vibe/providers.json` disable-toggles for built-in providers/models. Derived (not
	 *  persisted) — recomputes the model picker + reselects if the active model became hidden. */
	applyProviderActiveOverrides(overrides: VibeProviderActiveOverrides | undefined): void;

	/** Mark which providers (built-in AND config — the merged set) have an API key available in the
	 *  OS environment, so they count as configured without a key typed into the UI. Presence only —
	 *  the value stays in electron-main. Derived (not persisted); re-applied on every launch by the
	 *  desktop contribution. */
	applyEnvApiKeyProviders(providers: ReadonlySet<ProviderId>): void;

	/** Provider ids whose API key is present in the OS environment (built-in and config alike).
	 *  Consumed by the config-providers service to gate models on env-resolved keys the renderer
	 *  cannot see. */
	getEnvApiKeyProviderIds(): ReadonlySet<ProviderId>;

	/** Transport configs of active dynamic providers (`.vibe/providers.json`), keyed by file id.
	 *  Merged transiently into `settingsOfProvider` on the send-site — never persisted. */
	getDynamicTransportConfigs(): Record<string, DynProviderTransportConfig>;
	/** Wire declarations of provider files patching built-ins, merged into those built-ins at send time. */
	getBuiltinWireHints(): Record<string, BuiltinWireHints>;

	addMCPUserStateOfNames(userStateOfName: MCPUserStateOfName): Promise<void>;
	removeMCPUserStateOfNames(serverNames: string[]): Promise<void>;
	setMCPServerState(serverName: string, state: MCPUserState): Promise<void>;

	/**
	 * Resolve "auto" model selection to a real model, or return null if no models are available
	 * This is a shared utility used across all features for consistent auto selection handling
	 */
	resolveAutoModelSelection(modelSelection: ModelSelection | null | undefined): ModelSelection | null;
}




const computeDidFillInProviderSettings = (providerName: ProviderName, settingsAtProvider: SettingsOfProvider[ProviderName]): boolean => {
	if (providerName === 'openRouter') {
		const s = settingsAtProvider as { apiKey?: string; publicCatalog?: string };
		if (s.publicCatalog === '1') {
			return true;
		}
		return !!s.apiKey?.trim() || _envApiKeyProviders.has(providerName);
	}
	// A key present in the OS environment counts as a filled-in key: without this the provider would
	// stay hidden in the UI (no model list, not pickable) even though electron-main could authenticate
	// with it. Only the PRESENCE flag reaches the renderer — the value never leaves electron-main.
	if (_envApiKeyProviders.has(providerName)) {
		return Object.keys(defaultProviderSettings[providerName])
			.every(key => key === 'apiKey' || !!settingsAtProvider[key as keyof typeof settingsAtProvider]);
	}
	return Object.keys(defaultProviderSettings[providerName]).every(key => !!settingsAtProvider[key as keyof typeof settingsAtProvider]);
};

const _modelsWithSwappedInNewModels = (options: { existingModels: VibeideStatefulModelInfo[]; models: string[]; type: 'autodetected' | 'default'; defaultHiddenForNew: boolean }) => {
	const { existingModels, models, type, defaultHiddenForNew } = options;

	const existingModelsMap: Record<string, VibeideStatefulModelInfo> = {};
	for (const existingModel of existingModels) {
		existingModelsMap[existingModel.modelName] = existingModel;
	}

	const newDefaultModels = models.map((modelName) => {
		const existing = existingModelsMap[modelName];
		return {
			modelName,
			type,
			isHidden: existing !== undefined ? !!existing.isHidden : defaultHiddenForNew,
		};
	});

	return [
		...newDefaultModels, // swap out all the models of this type for the new models of this type
		...existingModels.filter(m => {
			const keep = m.type !== type;
			return keep;
		})
	];
};


export const modelFilterOfFeatureName: {
	[featureName in FeatureName]: {
		filter: (
			o: ModelSelection,
			opts: { chatMode: ChatMode; overridesOfModel: OverridesOfModel }
		) => boolean;
		emptyMessage: null | { message: string; priority: 'always' | 'fallback' };
	} } = {
	'Autocomplete': {
		filter: (o, opts) => {
			// Skip "auto" option - it's not a real model
			if (o.providerName === 'auto' && o.modelName === 'auto') { return false; }
			const capabilities = getModelCapabilities(o.providerName, o.modelName, opts.overridesOfModel);

			// Check if model has FIM support
			if (capabilities.supportsFIM) { return true; }

			// Check if user manually enabled FIM via overrides
			if (opts.overridesOfModel?.[o.providerName]?.[o.modelName]?.supportsFIM === true) { return true; }

			// Allow providers that actually support FIM
			// Providers with confirmed FIM support:
			// - mistral: Native FIM endpoint (codestral models)
			// - ollama: Supports FIM (qwen2.5-coder models)
			// - openRouter: May support FIM depending on backend model
			// - openAICompatible: May support FIM if backend supports it (e.g., local servers)
			// - liteLLM: May support FIM depending on backend
			// Note: OpenAI's official API does NOT support suffix parameter (except gpt-3.5-turbo-instruct)
			// Note: vLLM and lmStudio do NOT support suffix parameter
			// Mistral и «Совместимо с OpenAI API» теперь провайдеры из файлов набора — узнаются по вендору, а не по id
			if (providerSupportsFIM(o.providerName)) {
				return true;
			}

			return false;
		}, emptyMessage: { message: 'Нет моделей с FIM. Облако: Mistral codestral-latest (нужен ключ Mistral). Локально: Ollama qwen2.5-coder. Официальный API OpenAI FIM не поддерживает; через OpenRouter — если бэкенд поддерживает FIM.', priority: 'always' }
	},
	'Chat': {
		filter: o => {
			// Always allow "Auto" option
			if (o.providerName === 'auto' && o.modelName === 'auto') { return true; }
			// For other models, check capabilities
			return true;
		}, emptyMessage: null,
	},
	'Ctrl+K': { filter: o => true, emptyMessage: null, },
	'Apply': { filter: o => true, emptyMessage: null, },
	'SCM': { filter: o => true, emptyMessage: null, },
};


const _stateWithMergedDefaultModels = (state: VibeideSettingsState): VibeideSettingsState => {
	let newSettingsOfProvider = state.settingsOfProvider;

	// recompute default models
	for (const providerName of providerNames) {
		const defaultModels = defaultSettingsOfProvider[providerName]?.models ?? [];
		const currentModels = newSettingsOfProvider[providerName]?.models ?? [];
		const defaultModelNames = defaultModels.map(m => m.modelName);
		const newModels = _modelsWithSwappedInNewModels({
			existingModels: currentModels,
			models: defaultModelNames,
			type: 'default',
			// Match modelInfoOfDefaultModelNames: bundle many defaults as hidden until user opts in
			defaultHiddenForNew: defaultModelNames.length >= 10,
		});
		newSettingsOfProvider = {
			...newSettingsOfProvider,
			[providerName]: {
				...newSettingsOfProvider[providerName],
				models: newModels,
			},
		};
	}
	return {
		...state,
		settingsOfProvider: newSettingsOfProvider,
	};
};

/**
 * Built-in providers/models the user disabled via `.vibe/providers.json` (`active: false`).
 * Set by the dynamic-providers service (browser) through `applyProviderActiveOverrides`; consumed in
 * `_validatedModelState` to drop them from the model picker (and trigger reselection if a hidden one
 * was selected). Module-level so the pure `_validatedModelState` reads it without threading.
 */
/** Transport config for a DYNAMIC provider, keyed by its file id. Merged transiently into
 *  `settingsOfProvider` at request time (NOT persisted) so the electron-main SDK factory can route
 *  an id that isn't a compile-time built-in. `apiKey` is resolved from `apiKeyRef` in the renderer;
 *  `apiKeyEnv` carries the env-var NAME (resolved in electron-main where `process.env` is reliable). */
export interface DynProviderTransportConfig {
	readonly baseURL: string;
	readonly headers?: Record<string, string>;
	readonly apiKey?: string;
	readonly apiKeyEnv?: string;
	/**
	 * The file declares `"auth": "none"`: the server takes no key, and no key goes on the wire in any form
	 * `apiKey` and `apiKeyEnv` are then absent — the renderer does not hand the send path a key it must not use
	 */
	readonly keyless?: true;
	/**
	 * The file's `auth` as the merged layers wrote it — absent when no layer did
	 * Where the key goes is decided per request, by its wire (`keyPlacement`): absent means the wire's own header
	 */
	readonly auth?: VibeProviderEntry['auth'];
	/** Static query parameters of the file, sent with every request and the catalogue request */
	readonly query?: Record<string, string>;
	/** How long the server may stay silent before it starts answering, ms — the file's `timeoutMs` */
	readonly timeoutMs?: number;
	/** The provider's models run on this machine (`runsLocallyOf`): electron-main has no seed endpoint to judge by */
	readonly runsLocally: boolean;
	/** Custom models-catalog URL from `models.fetch: "<url>"`. When set, the catalog fetch hits this
	 *  URL verbatim instead of the `<baseURL>/models` default (`catalogRequestOf`). */
	readonly modelsUrl?: string;
	/** Wire protocol declared in the file (`openai` | `anthropic` | `gemini`). Feeds the SDK pick in
	 *  aiSdkAdapter with priority override → FILE → models.dev catalog → openai-compat fallback. */
	readonly protocol?: string;
	/**
	 * Wire protocol per model id, from the file's `models.static[].protocol`. Beats `protocol`
	 * above for the models it names — an aggregator can serve one key over several formats and
	 * choose by model, so a single per-provider value cannot describe the whole catalogue.
	 */
	readonly modelProtocols?: Readonly<Record<string, string>>;
	/** The file declared that this endpoint accepts `prompt_cache_key` — see `VibeProviderEntry.promptCacheKey`. */
	readonly promptCacheKey?: boolean;
	/** `openrouter` — see `VibeProviderEntry.reasoningDialect`; electron-main registers the provider with it */
	readonly reasoningDialect?: VibeReasoningDialect;
	/**
	 * Чей это провайдер — по id или родному адресу (`vendorOfProvider`). Главный процесс регистрирует провайдера с этим вендором,
	 * и модели узнаются по таблице вендора (профили Claude, GPT, Gemini), а не по общей OpenAI-совместимой
	 */
	readonly vendor?: ProviderVendor;
	/**
	 * Per-model caps from the file `static` list, for the send path's own caps registry (`syncExternalProvidersFromSettings`)
	 * They ride here, not on the settings seed: at send time this config replaces the seed under the same id, and a field
	 * left on the seed never reached electron-main
	 */
	readonly modelCapOverrides?: { readonly [modelId: string]: Partial<VibeideStaticModelInfo> };
}

export interface VibeProviderActiveOverrides {
	readonly disabledProviders: ReadonlySet<string>;
	readonly disabledModels: ReadonlyMap<string, ReadonlySet<string>>;
	/** Selectable models contributed by DYNAMIC providers (definition / extends-builtin) from
	 *  `.vibe/providers.json`. Their `selection.providerName` is the file id (not a built-in union
	 *  member), so it's cast through `any` at construction — same trick as the "auto" option. These
	 *  are derived overlay options (NOT persisted); the request-time transport reads the matching
	 *  dynamic config from a transient merged `settingsOfProvider`. */
	readonly dynamicModelOptions?: readonly ModelOption[];
	/** Transport config per dynamic provider id — merged into `settingsOfProvider` at send time. */
	readonly transportConfigs?: Record<string, DynProviderTransportConfig>;
	/** Wire declarations of files that patch a BUILT-IN provider — see `BuiltinWireHints`. */
	readonly builtinWireHints?: Record<string, BuiltinWireHints>;
	/**
	 * `static` models a file declares for a BUILT-IN provider, by provider id
	 * A model the vendor's catalogue does not list (a subscription-only preview) is selectable only this way
	 */
	readonly builtinStaticModels?: Record<string, readonly { readonly id: string; readonly name?: string }[]>;
	/**
	 * `runsLocally` declared by files that patch a BUILT-IN provider — a liteLLM on localhost in front of a cloud model
	 * Merged into the built-in's settings as a derived field, which `_storeState` never persists
	 */
	readonly builtinLocality?: Record<string, boolean>;
	/**
	 * `interactiveOnly` declared by files that patch a BUILT-IN provider — the tariff forbids automatic traffic
	 * Merged into the built-in's settings as a derived field, which `_storeState` never persists
	 */
	readonly builtinInteractiveOnly?: Record<string, true>;
	/** First-class settings entries seeded for active dynamic providers so the Settings UI renders them
	 *  like built-ins (provider card + «Модели» tab). Merged into `settingsOfProvider` in
	 *  `_validatedModelState`. Derived (reapplied each load), never persisted in the settings blob. */
	readonly dynamicProviderSettings?: Record<string, DynamicProviderSeed>;
}

/** Shape of a seeded dynamic-provider entry (assignable to SettingsAtProvider via cast on merge). */
export type DynamicProviderSeed = {
	apiKey: string;
	endpoint: string;
	headersJSON?: string;
	models: VibeideStatefulModelInfo[];
	_didFillInProviderSettings: boolean;
	/** Key validation status shown in the provider card. `valid` = the models endpoint authenticated;
	 *  `invalid` = 401/403; `error` = network/server; `pending` = probe in flight; `unverified` =
	 *  the file's list without a check (`fetch:false`, an OS-env key, or no catalogue at the address); `none` = no key resolved.
	 *  For a `keyless` or `localWithoutKey` provider the same values read as the SERVER's answer to a probe sent
	 *  without a key: `invalid` then means the server wants a key after all. */
	keyStatus?: 'valid' | 'invalid' | 'error' | 'pending' | 'unverified' | 'none';
	/** Where the resolved key came from — surfaced in the card so the user knows what's in effect. */
	keySource?: 'gui' | 'env' | 'ref' | 'none';
	/** `"auth": "none"` — the card hides the key field, which could only be ignored, and says no key is needed. */
	keyless?: true;
	/** A server on this machine, no key given: asked without one; the key field stays, for a server that wants one */
	localWithoutKey?: true;
	/** The provider's models run on this machine (`runsLocallyOf`) — what `isLocalProvider` reads first */
	runsLocally: boolean;
	/** Имя из файла (`name`): карточка и подписи показывают его, а не сырой id. */
	title?: string;
	/** Поля карточки, объявленные `params` файла: регион, проект, ресурс, адрес шлюза. */
	paramFields?: readonly ProviderParamField[];
	/** Обязательные параметры без значения: пока они пусты, провайдер не настроен, модели не предлагаются. */
	paramsMissing?: readonly string[];
	/** `"auth": "google-adc"` — карточка не просит ключ, а говорит про вход через Google. */
	googleAdc?: true;
	/** `"interactiveOnly": true` — тариф разрешает только ручную работу в IDE, автоматический трафик запрещён. */
	interactiveOnly?: true;
};

/**
 * The picker entries of one BUILT-IN provider: the models of its list that are switched on
 * The list already carries the file's `static` models (`withBuiltinFileModels`), so Settings and the picker read one set
 * A file `active: false` hides a catalogue model; a file model the user hid in Settings stays out of the picker too
 */
export function builtinProviderModelOptions(
	providerName: ProviderName,
	providerTitle: string,
	models: readonly { readonly modelName: string; readonly isHidden: boolean; readonly fileNote?: 'override' | 'manual'; readonly catalogMissing?: true }[],
	disabledModels: ReadonlySet<string> | undefined,
	fileStaticModels: readonly { readonly id: string; readonly name?: string }[] | undefined,
): ModelOption[] {
	const fileNames = new Map((fileStaticModels ?? []).map(m => [m.id, m.name]));
	const options: ModelOption[] = [];
	for (const { modelName, isHidden, fileNote, catalogMissing } of models) {
		if (isHidden || disabledModels?.has(modelName)) { continue; }
		const label = fileNote ? fileNames.get(modelName) || modelName : modelName;
		options.push({ name: `${label} (${providerTitle})`, selection: { providerName, modelName }, ...(fileNote ? { fileNote } : {}), ...(catalogMissing ? { catalogMissing } : {}) });
	}
	return options;
}

let _providerActiveOverrides: VibeProviderActiveOverrides | undefined = undefined;

/** Providers whose API key was found in the OS environment — built-ins via the canonical
 *  `apiKeyEnvVarOfProvider` names, config providers via their declared `apiKeyEnv`. Presence only —
 *  the key value stays in electron-main. Injected by the desktop contribution; empty on web/server,
 *  where there is no OS environment to inherit from. */
let _envApiKeyProviders: ReadonlySet<ProviderId> = new Set<ProviderId>();

/** A built-in's settings without the derived `runsLocally` — it comes from a provider file and is never persisted */
function withoutDerivedLocality<V>(value: V): V {
	if (value && typeof value === 'object' && Object.hasOwn(value, 'runsLocally')) {
		const { runsLocally: _derived, ...rest } = value as V & { runsLocally?: boolean };
		return rest as V;
	}
	return value;
}

/** The built-ins' settings with a provider file's `runsLocally` set where declared and dropped where it no longer is — exported for tests */
export function withBuiltinLocality<T extends object>(settingsOfProvider: T, locality: Readonly<Record<string, boolean>>): T {
	let next: Record<string, unknown> | undefined;
	for (const [id, value] of Object.entries(settingsOfProvider)) {
		if (!isBuiltinProviderId(id) || !value || typeof value !== 'object') { continue; }
		const declared = Object.hasOwn(locality, id) ? locality[id] : undefined;
		if ((value as { runsLocally?: boolean }).runsLocally === declared) { continue; }
		const updated: Record<string, unknown> = next ?? { ...(settingsOfProvider as Record<string, unknown>) };
		updated[id] = declared === undefined ? withoutDerivedLocality(value) : { ...value, runsLocally: declared };
		next = updated;
	}
	return (next ?? settingsOfProvider) as T;
}

/**
 * `interactiveOnly` файла на встроенном провайдере — Derived-поле, как `runsLocally`
 * Правленый файл снял флаг — поле снимается вместе с ним, иначе запрет пережил бы свой источник
 */
export function withBuiltinInteractiveOnly<T extends object>(settingsOfProvider: T, flags: Readonly<Record<string, true>>): T {
	let next: Record<string, unknown> | undefined;
	for (const [id, value] of Object.entries(settingsOfProvider)) {
		if (!isBuiltinProviderId(id) || !value || typeof value !== 'object') { continue; }
		const declared = Object.hasOwn(flags, id);
		if ((value as { interactiveOnly?: true }).interactiveOnly === (declared ? true : undefined)) { continue; }
		const updated: Record<string, unknown> = next ?? { ...(settingsOfProvider as Record<string, unknown>) };
		if (declared) {
			updated[id] = { ...value, interactiveOnly: true };
		} else {
			const { interactiveOnly: _dropped, ...rest } = value as Record<string, unknown>;
			updated[id] = rest;
		}
		next = updated;
	}
	return (next ?? settingsOfProvider) as T;
}

/**
 * Встроенные провайдеры и сиды файловых провайдеров — в порядке оверлея.
 * Прежние сиды не остаются: их порядок задавал первый оверлей (при первом запуске — десять комплектных, а засеянные файлы
 * дописывались в хвост, мимо `order`), а провайдер, удалённый из файлов, висел в списке до перезапуска.
 * Новый оверлей собирается заново, и ключи идут так, как он их отсортировал.
 */
export function withFileProviderSeeds<T extends object>(settingsOfProvider: T, seeds: Readonly<Record<string, unknown>> | undefined): T {
	const builtins = Object.fromEntries(Object.entries(settingsOfProvider).filter(([id]) => isBuiltinProviderId(id)));
	const merged = { ...builtins, ...(seeds ?? {}) };
	return merged as T;
}

const _validatedModelState = (state: Omit<VibeideSettingsState, '_modelOptions'>): VibeideSettingsState => {

	let newSettingsOfProvider = state.settingsOfProvider;

	// recompute _didFillInProviderSettings
	for (const providerName of providerNames) {
		const settingsAtProvider = newSettingsOfProvider[providerName];

		const didFillInProviderSettings = computeDidFillInProviderSettings(providerName, settingsAtProvider);

		if (didFillInProviderSettings === settingsAtProvider._didFillInProviderSettings) { continue; }

		newSettingsOfProvider = {
			...newSettingsOfProvider,
			[providerName]: {
				...settingsAtProvider,
				_didFillInProviderSettings: didFillInProviderSettings,
			},
		};
	}

	// Seed config providers (providers.json — workspace or ~/.vibe) as first-class entries so the
	// Settings UI (provider cards + «Модели» tab) iterates them exactly like built-ins. The chat
	// picker still sources them from `dynamicModelOptions` below, so the model-options loop
	// deliberately stays built-in-only — no double counting. These entries are derived (reapplied
	// each load), never written to the blob.
	if (_providerActiveOverrides) {
		newSettingsOfProvider = withFileProviderSeeds(newSettingsOfProvider, _providerActiveOverrides.dynamicProviderSettings);
	}

	// A file's `runsLocally` on a built-in: set where declared, removed where the file no longer says it
	newSettingsOfProvider = withBuiltinLocality(newSettingsOfProvider, _providerActiveOverrides?.builtinLocality ?? {});
	newSettingsOfProvider = withBuiltinInteractiveOnly(newSettingsOfProvider, _providerActiveOverrides?.builtinInteractiveOnly ?? {});

	// The `static` models a file declares for a built-in join its model list: Settings shows them next to the
	// catalogue, switchable like any other, and the picker reads the same list. Derived each time, never stored.
	for (const providerName of providerNames) {
		const settingsAtProvider = newSettingsOfProvider[providerName];
		const models = withBuiltinFileModels(
			settingsAtProvider.models,
			_providerActiveOverrides?.builtinStaticModels?.[providerName],
			state.dynamicModelHidden?.[providerName],
		);
		if (models === settingsAtProvider.models) { continue; }
		newSettingsOfProvider = { ...newSettingsOfProvider, [providerName]: { ...settingsAtProvider, models } };
	}

	// update model options
	const newModelOptions: ModelOption[] = [];
	// Add "Auto" option first (only for Chat feature)
	// Note: 'auto' is not a real ProviderName, but we use it as a special marker
	const autoOption: ModelOption = { name: 'Auto', selection: { providerName: 'auto', modelName: 'auto' } };
	newModelOptions.push(autoOption);

	// Dynamic providers (.vibe/providers.json) surface at the TOP — right after "Auto", ABOVE the
	// built-ins — because they're the user's explicitly-configured providers and should be prominent.
	// They're already sorted among themselves by `order` (then name) upstream in vibeDynamicProvidersService.
	if (_providerActiveOverrides?.dynamicModelOptions?.length) {
		newModelOptions.push(..._providerActiveOverrides.dynamicModelOptions);
	}

	for (const providerName of providerNames) {
		if (_providerActiveOverrides?.disabledProviders.has(providerName)) { continue; } // .vibe/providers.json: active:false
		const providerTitle = providerName; // displayInfoOfProviderName(providerName).title.toLowerCase() // looks better lowercase, best practice to not use raw providerName
		if (!newSettingsOfProvider[providerName]._didFillInProviderSettings) { continue; } // if disabled, don't display model options
		newModelOptions.push(...builtinProviderModelOptions(
			providerName,
			providerTitle,
			newSettingsOfProvider[providerName].models,
			_providerActiveOverrides?.disabledModels.get(providerName),
			_providerActiveOverrides?.builtinStaticModels?.[providerName],
		));
	}

	// now that model options are updated, make sure the selection is valid
	// if the user-selected model is no longer in the list, update the selection for each feature that needs it to something relevant (the 0th model available, or null)
	let newModelSelectionOfFeature = state.modelSelectionOfFeature;
	const now = Date.now();
	for (const featureName of featureNames) {

		const { filter } = modelFilterOfFeatureName[featureName];
		const filterOpts = { chatMode: state.globalSettings.chatMode, overridesOfModel: state.overridesOfModel };
		// For Chat feature, include "Auto" option; for others, filter it out
		const allOptionsForFeature = featureName === 'Chat'
			? newModelOptions
			: newModelOptions.filter((o) => !(o.selection.providerName === 'auto' && o.selection.modelName === 'auto'));
		const modelOptionsForThisFeature = allOptionsForFeature.filter((o) => filter(o.selection, filterOpts));

		const modelSelectionAtFeature = newModelSelectionOfFeature[featureName];
		const selnIdx = modelSelectionAtFeature === null ? -1 : modelOptionsForThisFeature.findIndex(m => modelSelectionsEqual(m.selection, modelSelectionAtFeature));

		if (selnIdx !== -1) { continue; } // still in the list — keep the selection

		// Don't clobber a DYNAMIC-provider selection (.vibe/providers.json) just because it isn't in the
		// options right now: the overlay + catalog load ASYNC at startup (and a catalog model stays
		// `pending` until its key is validated), so this validation runs before the model appears. Reset
		// only when the overlay HAS loaded AND the provider is gone (removed from the file) — otherwise
		// the persisted selection was reset on every launch. Built-in selections reset as before.
		const sel = modelSelectionAtFeature;
		if (sel && sel.providerName !== 'auto' && !isBuiltinProviderId(sel.providerName)) {
			const providerStillActive = !_providerActiveOverrides || !!_providerActiveOverrides.dynamicProviderSettings?.[sel.providerName];
			if (providerStillActive) { continue; }
		}

		// The replacement is picked on the user's behalf, so a model the vendor already turned off is skipped
		// The user can still choose it by hand: an enterprise contract may keep a model the vendor retired for everyone else
		const replacement = modelOptionsForThisFeature.find(o => o.selection.providerName === 'auto'
			|| !retiredForAutoPick(getModelCapabilities(o.selection.providerName, o.selection.modelName, state.overridesOfModel), now));
		newModelSelectionOfFeature = {
			...newModelSelectionOfFeature,
			[featureName]: replacement?.selection ?? null
		};
	}


	const newState = {
		...state,
		settingsOfProvider: newSettingsOfProvider,
		modelSelectionOfFeature: newModelSelectionOfFeature,
		overridesOfModel: state.overridesOfModel,
		_modelOptions: newModelOptions,
	} satisfies VibeideSettingsState;

	return newState;
};





const defaultState = () => {
	const d: VibeideSettingsState = {
		settingsOfProvider: deepClone(defaultSettingsOfProvider),
		modelSelectionOfFeature: { 'Chat': null, 'Ctrl+K': null, 'Autocomplete': null, 'Apply': null, 'SCM': null },
		globalSettings: deepClone(defaultGlobalSettings),
		optionsOfModelSelection: { 'Chat': {}, 'Ctrl+K': {}, 'Autocomplete': {}, 'Apply': {}, 'SCM': {} },
		overridesOfModel: deepClone(defaultOverridesOfModel),
		_modelOptions: [], // computed later
		mcpUserStateOfName: {},
		dynamicProviderApiKeys: {},
		dynamicProviderParams: {},
		dynamicCustomModels: {},
		dynamicModelHidden: {},
		modelSelectionOfRole: {},
		reasoningEffortOfRole: {},
		tokenBudgetOfRole: {},
		usdBudgetOfRole: {},
	};
	return d;
};


export const IVibeideSettingsService = createDecorator<IVibeideSettingsService>('VibeideSettingsService');
export class VoidSettingsService extends Disposable implements IVibeideSettingsService {
	_serviceBrand: undefined;

	private readonly _onDidChangeState = new Emitter<void>();
	readonly onDidChangeState: Event<void> = this._onDidChangeState.event; // this is primarily for use in react, so react can listen + update on state changes

	state: VibeideSettingsState;

	private readonly _resolver: () => void;
	waitForInitState: Promise<void>; // await this if you need a valid state initially

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@IEncryptionService private readonly _encryptionService: IEncryptionService,
		@IMetricsService private readonly _metricsService: IMetricsService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		// could have used this, but it's clearer the way it is (+ slightly different eg StorageTarget.USER)
		// @ISecretStorageService private readonly _secretStorageService: ISecretStorageService,
	) {
		super();

		// at the start, we haven't read the partial config yet, but we need to set state to something
		this.state = defaultState();
		let resolver: () => void = () => { };
		this.waitForInitState = new Promise((res, rej) => resolver = res);
		this._resolver = resolver;

		// Subscribe to VS Code configuration changes for config-mirrored globalSettings keys
		// (localFirstAI, minimalismMode). This ensures state stays in sync when user changes
		// the setting in VS Code Settings UI.
		this._register(
			this._configurationService.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration('vibeide.global.localFirstAI')) {
					const configValue = this._configurationService.getValue<boolean>('vibeide.global.localFirstAI') ?? false;
					// Update state if it differs from current value
					if (this.state.globalSettings.localFirstAI !== configValue) {
						const newState: VibeideSettingsState = {
							...this.state,
							globalSettings: {
								...this.state.globalSettings,
								localFirstAI: configValue
							}
						};
						this.state = _validatedModelState(newState);
						// Don't write to storage - VS Code config is the source of truth
						this._onDidChangeState.fire();
					}
				}
				if (e.affectsConfiguration('vibeide.global.minimalismMode')) {
					const configValue = this._configurationService.getValue<MinimalismMode>('vibeide.global.minimalismMode') ?? defaultGlobalSettings.minimalismMode;
					if (this.state.globalSettings.minimalismMode !== configValue) {
						const newState: VibeideSettingsState = {
							...this.state,
							globalSettings: {
								...this.state.globalSettings,
								minimalismMode: configValue
							}
						};
						this.state = _validatedModelState(newState);
						// Don't write to storage - VS Code config is the source of truth
						this._onDidChangeState.fire();
					}
				}
			})
		);

		this.readAndInitializeState();
	}




	dangerousSetState = async (newState: VibeideSettingsState) => {
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
		this._onUpdate_syncApplyToChat();
		this._onUpdate_syncSCMToChat();
	};

	applyProviderActiveOverrides = (overrides: VibeProviderActiveOverrides | undefined): void => {
		_providerActiveOverrides = overrides;
		// Recompute model options + selection against the new overrides. No _storeState — these are
		// derived from .vibe/providers.json (reapplied on every load), not persisted user settings.
		this.state = _validatedModelState(this.state);
		this._onDidChangeState.fire();
	};

	applyEnvApiKeyProviders = (providers: ReadonlySet<ProviderId>): void => {
		_envApiKeyProviders = providers;
		// Recompute _didFillInProviderSettings + model options against the new env facts. No
		// _storeState — this is derived from the OS environment, not persisted user settings.
		this.state = _validatedModelState(this.state);
		this._onDidChangeState.fire();
	};

	getEnvApiKeyProviderIds = (): ReadonlySet<ProviderId> => _envApiKeyProviders;

	getDynamicTransportConfigs = (): Record<string, DynProviderTransportConfig> => {
		return _providerActiveOverrides?.transportConfigs ?? {};
	};

	getBuiltinWireHints = (): Record<string, BuiltinWireHints> => {
		return _providerActiveOverrides?.builtinWireHints ?? {};
	};
	async resetState() {
		await this.dangerousSetState(defaultState());
	}




	async readAndInitializeState() {
		let readS: VibeideSettingsState;
		let providerReport: ProviderMigrationReport | undefined;
		try {
			readS = await this._readState();
			const rw = readS as unknown as LegacyMigrationState;
			// 1.0.3 addition, remove when enough users have had this code run
			if (rw.globalSettings.includeToolLintErrors === undefined) { rw.globalSettings.includeToolLintErrors = true; }

			// autoapprove is now an obj not a boolean (1.2.5)
			if (typeof rw.globalSettings.autoApprove === 'boolean') { rw.globalSettings.autoApprove = {}; }

			// Флаг автопилота и поля YOLO заменены одним режимом разрешений; старые ключи убираем из сохранённого,
			// чтобы следующий запуск не считал их действующими настройками. Галочка autoApprove.edits тоже больше не читается
			migratePermissionMode(rw.globalSettings);

			// 1.3.5 add source control feature
			if (rw.modelSelectionOfFeature && !rw.modelSelectionOfFeature['SCM']) {
				rw.modelSelectionOfFeature['SCM'] = deepClone(rw.modelSelectionOfFeature['Chat']);
				rw.optionsOfModelSelection['SCM'] = deepClone(rw.optionsOfModelSelection['Chat']);
			}
			// add disableSystemMessage feature
			if (rw.globalSettings.disableSystemMessage === undefined) { rw.globalSettings.disableSystemMessage = false; }

			// add autoAcceptLLMChanges feature
			if (rw.globalSettings.autoAcceptLLMChanges === undefined) { rw.globalSettings.autoAcceptLLMChanges = false; }

			// 1.2.4: provider id `openCode` (OpenCode Go) renamed to `openCodeGo`. Move any config
			// stored under the legacy key to the new one BEFORE the normalization loop below (which
			// iterates the renamed `providerNames`), so existing users keep their key/models instead
			// of silently getting a fresh empty provider.
			if (rw.settingsOfProvider && rw.settingsOfProvider.openCode && !rw.settingsOfProvider.openCodeGo) {
				rw.settingsOfProvider.openCodeGo = rw.settingsOfProvider.openCode;
				delete rw.settingsOfProvider.openCode;
			}

			// Вырезанные встроенные провайдеры (OpenCode Go, Anthropic, OpenAI, Gemini, xAI, Mistral, Groq, Pollinations, Vertex,
			// Azure, Bedrock, «Совместимо с OpenAI API») переезжают к провайдерам из файлов набора: ключ, значения полей карточки,
			// выбранные и включённые модели, параметры и правки моделей. Идёт после переименования выше, которое отдаёт ему
			// данные прежнего `openCode`, и до цикла нормализации ниже, который прежних id уже не знает
			providerReport = migrateLegacyProviders(rw as unknown as ProviderMigratableState);
			readS = rw as unknown as VibeideSettingsState;
		}
		catch (e) {
			readS = defaultState();
		}

		// the stored data structure might be outdated, so we need to update it here
		try {
			const migrBase = {
				...defaultState(),
				...readS,
				// no idea why this was here, seems like a bug
				// ...defaultSettingsOfProvider,
				// ...readS.settingsOfProvider,
			};
			const migr = migrBase as unknown as LegacyMigrationState;
			const mergedGlobalSettings = {
				...defaultState().globalSettings,
				...migr.globalSettings,
			};
			migr.globalSettings = mergedGlobalSettings as unknown as LegacyGlobalSettings;

			for (const providerName of providerNames) {
				const mergedProvider = {
					...defaultSettingsOfProvider[providerName],
					...migr.settingsOfProvider[providerName],
				};
				migr.settingsOfProvider[providerName] = mergedProvider as unknown as LegacyProviderSettings;

				// conversion from 1.0.3 to 1.2.5 (can remove this when enough people update)
				for (const m of migr.settingsOfProvider[providerName].models) {
					if (!m.type) {
						const old = (m as { isAutodetected?: boolean; isDefault?: boolean });
						if (old.isAutodetected) { m.type = 'autodetected'; }
						else if (old.isDefault) { m.type = 'default'; }
						else { m.type = 'custom'; }
					}
					// Legacy rows without isHidden: treated as visible (falsy), which turned whole remote catalogs "on"
					if (typeof m.isHidden !== 'boolean') {
						m.isHidden = m.type === 'autodetected';
					}
				}

				// Heal huge remote-catalog pulls where every autodetected row was stored visible (legacy isHidden / merge bug)
				const modelsAtP: VibeideStatefulModelInfo[] = migr.settingsOfProvider[providerName].models as VibeideStatefulModelInfo[];
				const autodetected = modelsAtP.filter((m): m is VibeideStatefulModelInfo & { type: 'autodetected' } => m.type === 'autodetected');
				if (
					(providerName === 'openRouter' || providerName === 'liteLLM')
					&& autodetected.length >= 100
					&& autodetected.every((m) => m.isHidden === false)
				) {
					const healedProvider = {
						...migr.settingsOfProvider[providerName],
						models: modelsAtP.map((m) =>
							m.type === 'autodetected' ? { ...m, isHidden: true } : m
						),
					};
					migr.settingsOfProvider[providerName] = healedProvider as unknown as LegacyProviderSettings;
				}
			}
			readS = migr as unknown as VibeideSettingsState;
		}

		catch (e) {
			readS = defaultState();
		}

		this.state = readS;
		this.state = _stateWithMergedDefaultModels(this.state);
		this.state = _validatedModelState(this.state);

		// Override localFirstAI from VS Code configuration (source of truth)
		// This ensures VS Code Settings UI controls the behavior
		const configLocalFirstAI = this._configurationService.getValue<boolean>('vibeide.global.localFirstAI');
		if (configLocalFirstAI !== undefined) {
			this.state.globalSettings.localFirstAI = configLocalFirstAI;
		}

		// Override minimalismMode from VS Code configuration (source of truth, same pattern)
		const configMinimalismMode = this._configurationService.getValue<MinimalismMode>('vibeide.global.minimalismMode');
		if (configMinimalismMode !== undefined) {
			this.state.globalSettings.minimalismMode = configMinimalismMode;
		}

		this._resolver();
		this._onDidChangeState.fire();

		// Перенос должен пережить этот запуск: в сохранённом состоянии прежние записи лежат до следующей записи, а уведомление
		// и создание файлов делаются позже, когда окно есть (browser/providerMigrationNotice.ts)
		if (providerReport) {
			await this._storeState();
			if (providerMigrationWorthMentioning(providerReport)) {
				this._storageService.store(PROVIDER_MIGRATION_NOTICE_KEY, JSON.stringify(providerReport), StorageScope.APPLICATION, StorageTarget.USER);
			}
			if (providerReport.filesToCreate.length > 0) {
				this._storageService.store(PROVIDER_FILES_MIGRATION_KEY, JSON.stringify(providerReport.filesToCreate), StorageScope.APPLICATION, StorageTarget.USER);
			}
		}
	}


	private async _readState(): Promise<VibeideSettingsState> {
		const encryptedState = this._storageService.get(VOID_SETTINGS_STORAGE_KEY, StorageScope.APPLICATION);

		if (!encryptedState) { return defaultState(); }

		const stateStr = await this._encryptionService.decrypt(encryptedState);
		const state = JSON.parse(stateStr);
		return state;
	}


	private async _storeState() {
		const state = this.state;
		// Config-provider entries in settingsOfProvider are DERIVED seeds (rebuilt from the cached +
		// re-read providers.json on every launch — that cache, not this blob, is their persistence).
		// Persisting the seeds here too would split-brain the source of truth and resurrect ghost
		// cards for providers deleted from the file. Everything user-authored about a config provider
		// DOES persist: its definition (config-providers cache), its key (dynamicProviderApiKeys),
		// its hide toggles (dynamicModelHidden).
		const cleanedSettingsOfProvider: Record<string, unknown> = {};
		for (const k of Object.keys(state.settingsOfProvider)) {
			if (!isBuiltinProviderId(k)) { continue; }
			const withoutLocality = withoutDerivedLocality(state.settingsOfProvider[k]);
			// Models a provider file added are derived too (`withBuiltinFileModels`): stored, they would outlive the file
			cleanedSettingsOfProvider[k] = withoutLocality && Array.isArray(withoutLocality.models)
				? { ...withoutLocality, models: withoutFileModels(withoutLocality.models) }
				: withoutLocality;
		}
		const toStore = { ...state, settingsOfProvider: cleanedSettingsOfProvider };
		const encryptedState = await this._encryptionService.encrypt(JSON.stringify(toStore));
		this._storageService.store(VOID_SETTINGS_STORAGE_KEY, encryptedState, StorageScope.APPLICATION, StorageTarget.USER);
	}

	setSettingOfProvider: SetSettingOfProviderFn = async (providerName, settingName, newVal) => {

		// Config providers (providers.json): the file owns the transport fields (baseURL/headers), so
		// the only UI-editable field is the API key — persisted in its own map (the seeded entry in
		// settingsOfProvider is derived and rebuilt on every load, it can't hold persistent state).
		// The config-providers service observes this change and folds the key back into resolution.
		if (!isBuiltinProviderId(providerName)) {
			if (settingName !== 'apiKey') { return; }
			const newState: VibeideSettingsState = {
				...this.state,
				dynamicProviderApiKeys: {
					...(this.state.dynamicProviderApiKeys ?? {}),
					[providerName]: (newVal as string) ?? '',
				},
			};
			this.state = _validatedModelState(newState);
			await this._storeState();
			this._onDidChangeState.fire();
			return;
		}

		const newSettingsOfProvider: SettingsOfProvider = {
			...this.state.settingsOfProvider,
			[providerName]: {
				...this.state.settingsOfProvider[providerName],
				[settingName]: newVal,
			}
		};

		const newState: VibeideSettingsState = {
			...this.state,
			settingsOfProvider: newSettingsOfProvider,
		};

		this.state = _validatedModelState(newState);

		await this._storeState();
		this._onDidChangeState.fire();

	};


	setDynamicProviderParam = async (providerId: ProviderId, paramName: string, value: string): Promise<void> => {
		const ofProvider = { ...(this.state.dynamicProviderParams?.[providerId] ?? {}) };
		const trimmed = value.trim();
		// Пустое значение — не «пустая строка в файле», а возврат к умолчанию файла: запись убирается
		if (trimmed) { ofProvider[paramName] = value; } else { delete ofProvider[paramName]; }
		const params = { ...(this.state.dynamicProviderParams ?? {}) };
		if (Object.keys(ofProvider).length > 0) { params[providerId] = ofProvider; } else { delete params[providerId]; }
		const newState: VibeideSettingsState = { ...this.state, dynamicProviderParams: params };
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
	};

	setModelSelectionOfRole = async (roleType: string, selection: ModelSelection | null): Promise<void> => {
		const next: Record<string, ModelSelection | null> = { ...(this.state.modelSelectionOfRole ?? {}) };
		if (selection === null) {
			delete next[roleType]; // absent = inherit the Chat model
		} else {
			next[roleType] = selection;
		}
		const newState: VibeideSettingsState = { ...this.state, modelSelectionOfRole: next };
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
	};

	setReasoningEffortOfRole = async (roleType: string, effort: SubagentReasoningEffort | null): Promise<void> => {
		const next: Record<string, SubagentReasoningEffort | null> = { ...(this.state.reasoningEffortOfRole ?? {}) };
		if (effort === null || !SUBAGENT_REASONING_EFFORTS.includes(effort)) {
			delete next[roleType];
		} else {
			next[roleType] = effort;
		}
		const newState: VibeideSettingsState = { ...this.state, reasoningEffortOfRole: next };
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
	};

	setTokenBudgetOfRole = async (roleType: string, budget: number | null): Promise<void> => {
		const next: Record<string, number | null> = { ...(this.state.tokenBudgetOfRole ?? {}) };
		// Absent = unlimited. A non-positive number is the same intent expressed clumsily, so it is
		// stored as absence rather than as a ceiling of zero that would block every run.
		if (budget === null || !Number.isFinite(budget) || budget <= 0) {
			delete next[roleType];
		} else {
			next[roleType] = Math.floor(budget);
		}
		const newState: VibeideSettingsState = { ...this.state, tokenBudgetOfRole: next };
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
	};

	setUsdBudgetOfRole = async (roleType: string, budget: { perRun?: number; perDay?: number } | null): Promise<void> => {
		const next: Record<string, { perRun?: number; perDay?: number } | null> = { ...(this.state.usdBudgetOfRole ?? {}) };
		// Same rule as the token ceiling: a non-positive number is «no ceiling» clumsily expressed,
		// and storing it as zero would refuse every run instead of allowing every run.
		const positive = (v: number | undefined) => typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
		const perRun = positive(budget?.perRun);
		const perDay = positive(budget?.perDay);
		if (budget === null || (perRun === undefined && perDay === undefined)) {
			delete next[roleType];
		} else {
			next[roleType] = { ...(perRun !== undefined ? { perRun } : {}), ...(perDay !== undefined ? { perDay } : {}) };
		}
		const newState: VibeideSettingsState = { ...this.state, usdBudgetOfRole: next };
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
	};

	private _onUpdate_syncApplyToChat() {
		// if sync is turned on, sync (call this whenever Chat model or !!sync changes)
		this.setModelSelectionOfFeature('Apply', deepClone(this.state.modelSelectionOfFeature['Chat']));
	}

	private _onUpdate_syncSCMToChat() {
		this.setModelSelectionOfFeature('SCM', deepClone(this.state.modelSelectionOfFeature['Chat']));
	}

	setGlobalSetting: SetGlobalSettingFn = async (settingName, newVal) => {
		// Special handling for localFirstAI: write to VS Code config (source of truth)
		// This ensures consistency if internal UI ever exposes this setting
		if (settingName === 'localFirstAI') {
			await this._configurationService.updateValue('vibeide.global.localFirstAI', newVal);
			// State will be updated via config change listener, so return early
			return;
		}

		const newState: VibeideSettingsState = {
			...this.state,
			globalSettings: {
				...this.state.globalSettings,
				[settingName]: newVal
			}
		};
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();

		// hooks
		if (this.state.globalSettings.syncApplyToChat) { this._onUpdate_syncApplyToChat(); }
		if (this.state.globalSettings.syncSCMToChat) { this._onUpdate_syncSCMToChat(); }

	};


	setModelSelectionOfFeature: SetModelSelectionOfFeatureFn = async (featureName, newVal) => {
		const newState: VibeideSettingsState = {
			...this.state,
			modelSelectionOfFeature: {
				...this.state.modelSelectionOfFeature,
				[featureName]: newVal
			}
		};

		this.state = _validatedModelState(newState);

		await this._storeState();
		this._onDidChangeState.fire();

		// hooks
		if (featureName === 'Chat') {
			// When Chat model changes, update synced features
			this._onUpdate_syncApplyToChat();
			this._onUpdate_syncSCMToChat();
			// Propagate to Ctrl+K and Autocomplete if they have no model yet (first-time setup)
			if (!this.state.modelSelectionOfFeature['Ctrl+K']) {
				await this.setModelSelectionOfFeature('Ctrl+K', deepClone(this.state.modelSelectionOfFeature['Chat']));
			}
			if (!this.state.modelSelectionOfFeature['Autocomplete']) {
				await this.setModelSelectionOfFeature('Autocomplete', deepClone(this.state.modelSelectionOfFeature['Chat']));
			}
		}
	};


	setOptionsOfModelSelection = async (featureName: FeatureName, providerName: ProviderId, modelName: string, newVal: Partial<ModelSelectionOptions>) => {
		const newState: VibeideSettingsState = {
			...this.state,
			optionsOfModelSelection: {
				...this.state.optionsOfModelSelection,
				[featureName]: {
					...this.state.optionsOfModelSelection[featureName],
					[providerName]: {
						...this.state.optionsOfModelSelection[featureName][providerName],
						[modelName]: {
							...this.state.optionsOfModelSelection[featureName][providerName]?.[modelName],
							...newVal
						}
					}
				}
			}
		};
		this.state = _validatedModelState(newState);

		await this._storeState();
		this._onDidChangeState.fire();
	};

	setOverridesOfModel = async (providerName: ProviderId, modelName: string, overrides: Partial<ModelOverrides> | undefined) => {
		const newState: VibeideSettingsState = {
			...this.state,
			overridesOfModel: {
				...this.state.overridesOfModel,
				[providerName]: {
					...this.state.overridesOfModel[providerName],
					[modelName]: overrides === undefined ? undefined : {
						...this.state.overridesOfModel[providerName][modelName],
						...overrides
					},
				}
			}
		};

		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();

		this._metricsService.capture('Update Model Overrides', { providerName, modelName, overrides });
	};

	mergeOverridesForProviderModels = async (providerName: ProviderId, updates: Record<string, Partial<ModelOverrides>>) => {
		const prev = this.state.overridesOfModel[providerName] ?? {};
		const merged = { ...prev };
		for (const [modelName, partial] of Object.entries(updates)) {
			if (!partial || Object.keys(partial).length === 0) {
				continue;
			}
			merged[modelName] = { ...merged[modelName], ...partial };
		}
		const newState: VibeideSettingsState = {
			...this.state,
			overridesOfModel: {
				...this.state.overridesOfModel,
				[providerName]: merged,
			},
		};
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
		this._metricsService.capture('Merge Model Overrides (catalog)', { providerName, modelNames: Object.keys(updates) });
	};




	setAutodetectedModels = async (providerName: ProviderId, autodetectedModelNames: string[], logging: AutodetectModelsLogging) => {

		const { models } = this.state.settingsOfProvider[providerName];
		const oldModelNames = models.map(m => m.modelName);

		// Remote catalogs: default new ids to hidden (user opts in). Local autodetect keeps old opt-in semantics.
		const defaultHiddenForNew = logging.source === 'remoteCatalog'
			? logging.defaultHiddenForNew !== false
			: logging.defaultHiddenForNew === true;

		const newModels = _modelsWithSwappedInNewModels({
			existingModels: models,
			models: autodetectedModelNames,
			type: 'autodetected',
			defaultHiddenForNew,
		});
		await this.setSettingOfProvider(providerName, 'models', newModels);

		// if the models changed, log it
		const new_names = newModels.map(m => m.modelName);
		if (!(oldModelNames.length === new_names.length
			&& oldModelNames.every((_, i) => oldModelNames[i] === new_names[i]))
		) {
			this._metricsService.capture('Autodetect Models', { providerName, newModels: newModels, ...logging });
		}
	};

	pruneOverridesToProviderModels = async (providerName: ProviderId) => {
		const names = new Set(this.state.settingsOfProvider[providerName].models.map(m => m.modelName));
		const prev = this.state.overridesOfModel[providerName] ?? {};
		const removed = Object.keys(prev).filter(k => !names.has(k));
		if (removed.length === 0) {
			return;
		}
		const next: Record<string, Partial<ModelOverrides>> = {};
		for (const [k, v] of Object.entries(prev)) {
			if (names.has(k) && v !== undefined) {
				next[k] = v;
			}
		}
		const newState: VibeideSettingsState = {
			...this.state,
			overridesOfModel: {
				...this.state.overridesOfModel,
				[providerName]: next,
			},
		};
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
		this._metricsService.capture('Prune Model Overrides (catalog)', { providerName, removed });
	};
	toggleModelHidden(providerName: ProviderId, modelName: string) {

		// Config providers (providers.json) and the models a file adds to a built-in: the list is derived from
		// the file/catalog overlay, so a hide toggle persists as an explicit override; the overlay is re-applied
		// (and the chat picker re-gated) on the resulting state change.
		const cur = this.state.settingsOfProvider[providerName]?.models?.find(m => m.modelName === modelName);
		if (!isBuiltinProviderId(providerName) || cur?.fileNote) {
			if (!cur) { return; }
			const newHidden = !cur.isHidden;
			const newState: VibeideSettingsState = {
				...this.state,
				dynamicModelHidden: {
					...(this.state.dynamicModelHidden ?? {}),
					[providerName]: { ...(this.state.dynamicModelHidden?.[providerName] ?? {}), [modelName]: newHidden },
				},
			};
			this.state = _validatedModelState(newState);
			void this._storeState();
			this._onDidChangeState.fire();
			this._metricsService.capture('Toggle Dynamic Model Hidden', { providerName, modelName, newHidden });
			return;
		}

		const { models } = this.state.settingsOfProvider[providerName];
		const modelIdx = models.findIndex(m => m.modelName === modelName);
		if (modelIdx === -1) { return; }
		const newIsHidden = !models[modelIdx].isHidden;
		const newModels: VibeideStatefulModelInfo[] = [
			...models.slice(0, modelIdx),
			{ ...models[modelIdx], isHidden: newIsHidden },
			...models.slice(modelIdx + 1, Infinity)
		];
		this.setSettingOfProvider(providerName, 'models', newModels);

		this._metricsService.capture('Toggle Model Hidden', { providerName, modelName, newIsHidden });

	}
	addModel(providerName: ProviderId, modelName: string) {
		// Файловому провайдеру модель, которой нет ни в каталоге, ни в `static` файла, добавляется своим списком:
		// производный список моделей пересобирается из файла при каждом чтении и своей записи не держит
		if (!isBuiltinProviderId(providerName)) {
			const own = this.state.dynamicCustomModels?.[providerName] ?? [];
			if (own.includes(modelName)) { return; }
			const newState: VibeideSettingsState = {
				...this.state,
				dynamicCustomModels: { ...(this.state.dynamicCustomModels ?? {}), [providerName]: [...own, modelName] },
				// Только что добавленная модель сразу включена: человек добавил её, чтобы пользоваться
				dynamicModelHidden: { ...(this.state.dynamicModelHidden ?? {}), [providerName]: { ...(this.state.dynamicModelHidden?.[providerName] ?? {}), [modelName]: false } },
			};
			this.state = _validatedModelState(newState);
			void this._storeState();
			this._onDidChangeState.fire();
			this._metricsService.capture('Add Model', { providerName, modelName });
			return;
		}
		const { models } = this.state.settingsOfProvider[providerName];
		const existingIdx = models.findIndex(m => m.modelName === modelName);
		if (existingIdx !== -1) { return; } // if exists, do nothing
		const newModels = [
			...models,
			{ modelName, type: 'custom', isHidden: false } as const
		];
		this.setSettingOfProvider(providerName, 'models', newModels);

		this._metricsService.capture('Add Model', { providerName, modelName });

	}
	deleteModel(providerName: ProviderId, modelName: string): boolean {
		if (!isBuiltinProviderId(providerName)) {
			const own = this.state.dynamicCustomModels?.[providerName] ?? [];
			if (!own.includes(modelName)) { return false; }
			const rest = own.filter(name => name !== modelName);
			const custom = { ...(this.state.dynamicCustomModels ?? {}) };
			if (rest.length > 0) { custom[providerName] = rest; } else { delete custom[providerName]; }
			const newState: VibeideSettingsState = { ...this.state, dynamicCustomModels: custom };
			this.state = _validatedModelState(newState);
			void this._storeState();
			this._onDidChangeState.fire();
			this._metricsService.capture('Delete Model', { providerName, modelName });
			return true;
		}
		const { models } = this.state.settingsOfProvider[providerName];
		const delIdx = models.findIndex(m => m.modelName === modelName);
		if (delIdx === -1) { return false; }
		const newModels = [
			...models.slice(0, delIdx), // delete the idx
			...models.slice(delIdx + 1, Infinity)
		];
		this.setSettingOfProvider(providerName, 'models', newModels);

		this._metricsService.capture('Delete Model', { providerName, modelName });

		return true;
	}

	// MCP Server State
	private _setMCPUserStateOfName = async (newStates: MCPUserStateOfName) => {
		const newState: VibeideSettingsState = {
			...this.state,
			mcpUserStateOfName: {
				...this.state.mcpUserStateOfName,
				...newStates
			}
		};
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
		this._metricsService.capture('Set MCP Server States', { newStates });
	};

	addMCPUserStateOfNames = async (newMCPStates: MCPUserStateOfName) => {
		const { mcpUserStateOfName: mcpServerStates } = this.state;
		const newMCPServerStates = {
			...mcpServerStates,
			...newMCPStates,
		};
		await this._setMCPUserStateOfName(newMCPServerStates);
		this._metricsService.capture('Add MCP Servers', { servers: Object.keys(newMCPStates).join(', ') });
	};

	removeMCPUserStateOfNames = async (serverNames: string[]) => {
		const { mcpUserStateOfName: mcpServerStates } = this.state;
		const newMCPServerStates = {
			...mcpServerStates,
		};
		serverNames.forEach(serverName => {
			if (Object.hasOwn(newMCPServerStates, serverName)) {
				delete newMCPServerStates[serverName];
			}
		});
		await this._setMCPUserStateOfName(newMCPServerStates);
		this._metricsService.capture('Remove MCP Servers', { servers: serverNames.join(', ') });
	};

	setMCPServerState = async (serverName: string, state: MCPUserState) => {
		const { mcpUserStateOfName } = this.state;
		const newMCPServerStates = {
			...mcpUserStateOfName,
			[serverName]: state,
		};
		await this._setMCPUserStateOfName(newMCPServerStates);
		this._metricsService.capture('Update MCP Server State', { serverName, state });
	};

	/**
	 * Resolve "auto" model selection to a real model, or return null if no models are available
	 * This is a shared utility used across all features for consistent auto selection handling
	 */
	resolveAutoModelSelection(modelSelection: ModelSelection | null | undefined): ModelSelection | null {
		// If selection is null/undefined or not "auto", return as-is
		if (!modelSelection || !(modelSelection.providerName === 'auto' && modelSelection.modelName === 'auto')) {
			return modelSelection || null;
		}

		// Walk the MERGED provider set: config providers first (the user's explicit configuration),
		// then the curated built-in order — same precedence the model picker shows. A floating alias is
		// taken only when no fixed model is available at all: «Auto» must not route onto moving ground.
		// A model the vendor already turned off is not taken at all: it would answer 404 mid-task
		let firstFloating: ModelSelection | null = null;
		const now = Date.now();
		for (const providerName of autoFallbackProviderIds(this.state.settingsOfProvider)) {
			const providerSettings = this.state.settingsOfProvider[providerName];
			if (providerSettings && providerSettings._didFillInProviderSettings) {
				for (const model of (providerSettings.models || []).filter(m => !m.isHidden)) {
					const capabilities = getModelCapabilities(providerName, model.modelName, this.state.overridesOfModel);
					if (retiredForAutoPick(capabilities, now)) {
						continue;
					}
					if (!isFloatingModel(capabilities)) {
						return { providerName, modelName: model.modelName };
					}
					firstFloating ??= { providerName, modelName: model.modelName };
				}
			}
		}

		if (firstFloating) {
			vibeLog.info('settings', `Auto: только плавающие модели доступны — выбрана ${firstFloating.providerName}/${firstFloating.modelName}`);
		}
		return firstFloating;
	}

}


registerSingleton(IVibeideSettingsService, VoidSettingsService, InstantiationType.Eager);
