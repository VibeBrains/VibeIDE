/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


/**
 * Reads & resolves providers.json — GLOBAL (`~/.vibe/providers.json`) merged with WORKSPACE
 * (`<folder>/.vibe/providers.json`, workspace wins per entry field) — into a runtime view: which
 * providers are DEFINED (new openai-compatible ids), which PATCH a built-in (same id), and which
 * EXTEND a built-in (new id based on a built-in). `extends` against another FILE entry is fully
 * merged here; the built-in base for `extends`/override is applied downstream at transport/catalog
 * wiring (2b).
 *
 * The merged entry set is CACHED in application storage and restored synchronously at startup, so
 * config providers are usable before the async file reads land and in windows with no folder open;
 * every reload overwrites the cache (reconciliation — a provider deleted from the files disappears,
 * while its UI-typed key/toggles persist separately and survive the id returning).
 *
 * Heavily logged on purpose (see vibeLog 'DynProviders'): every load reports the file path,
 * parse outcome (+reason), counts, each resolution, and all non-fatal warnings — so a broken file
 * is diagnosable from the log AND from the «VibeIDE: Показать распознанные провайдеры» command.
 */

import { parseQuotaSpec, QuotaTarget } from '../common/subscriptionQuota.js';
import { vibeLog } from '../common/vibeLog.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { joinPath } from '../../../../base/common/resources.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IFileService, IFileStat } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { localize } from '../../../../nls.js';
import { scanProviderConfig, scanEnvFileSecrets, ConfigGuardFinding } from '../common/vibeConfigGuard.js';
import { ProviderKeyCandidates, ProviderKeySource, resolveProviderKey } from '../common/providerKeySources.js';
import { apiKeySlotOfRef, builtinProviderIdOf, isBuiltinProviderId, VibeideStatefulModelInfo, apiKeyEnvVarOfProvider, ProviderName } from '../common/vibeideSettingsTypes.js';
import { IVibeideSettingsService, VibeProviderActiveOverrides, ModelOption, DynProviderTransportConfig, DynamicProviderSeed } from '../common/vibeideSettingsService.js';
import type { BuiltinWireHints } from '../common/builtinWireHints.js';
import { setExternalProviders, setBuiltinModelPatches, BuiltinModelPatch, ExternalProviderDescriptor, VibeideStaticModelInfo, ModelLongContext } from '../common/modelCapabilities.js';
import { IRemoteCatalogService, DynamicKeyValidation } from '../common/remoteCatalogService.js';
import { catalogRequestOf, VibeCatalogRequest, VibeProviderEntry, VibeProviderModelCost, VibeProviderModelEntry, isKeyless, isProviderCatalogueFile, mergeProviderEntry, mergeProviderLayers, parseAuth, parseProvidersFile, promptCacheTtlOf, reasoningDialectOf, usesGoogleAdc, VibeProviderLongContext, VibeProviderTimeOfDay } from '../common/vibeProvidersFile.js';
import { applyProviderParams, ProviderParamField } from '../common/vibeProviderParams.js';
import { vendorOfProvider } from '../common/providerVendor.js';
import { bundledProviderLayer } from '../common/bundledProviders.js';
import { isLocalAddress, runsLocallyOf } from '../common/isLocalProvider.js';
import { mergeModelRoutes, MODEL_ROUTES_SETTING, ModelRoutes, normalizeModelRoutes, ROUTES_LAYER_ORDER, RoutesSource } from '../common/modelRouteKeys.js';
import { parseEnvFile } from '../common/vibeEnvFile.js';
import { DEFAULT_PRICE_CHANGE_SOON_DAYS, effectiveCost, nextPriceChangeMoment, parseTimeOfDay, PriceTimeOfDay, priceChangeStatus } from '../common/modelPriceSchedule.js';
import { PRICE_CHANGE_WARNING_KEY, VIBE_CONFIG_PROVIDERS_CACHE_KEY } from '../common/storageKeys.js';
import { reprobeDelayMs } from '../common/providerReprobeDelay.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IVibeSpendLedgerService } from './vibeSpendLedgerService.js';

const TOOL_FORMAT_MAP: Record<string, 'openai-style' | 'anthropic-style' | 'gemini-style' | undefined> = {
	openai: 'openai-style', anthropic: 'anthropic-style', gemini: 'gemini-style', none: undefined,
};
/** setTimeout overflows above ~24.8 days and fires at once; wait no longer and re-arm. */
const MAX_PRICE_TIMER_MS = 7 * 24 * 60 * 60 * 1000;

const SYS_MSG_MAP: Record<string, 'system-role' | 'developer-role' | 'separated'> = {
	system: 'system-role', developer: 'developer-role', separated: 'separated',
};

/** Победивший источник ключа для предупреждения — сам ключ здесь не называется */
function keySourceLabel(source: ProviderKeySource): string {
	switch (source) {
		case 'gui': return localize('vibeide.providers.keySourceGui', "ключ из настроек IDE");
		case 'ref': return localize('vibeide.providers.keySourceRef', "ключ из настроек IDE по apiKeyRef");
		case 'env-file':
		case 'os-env': return localize('vibeide.providers.keySourceEnv', "переменная окружения");
		default: return localize('vibeide.providers.keySourceNone', "ни один источник");
	}
}

/**
 * Per-model wire format from the file's `static` list → map for the transport config.
 *
 * Exported for tests for the same reason `modelEntryToCaps` is: a field declared in the type,
 * documented in the spec and offered by the schema, but not wired here, is dropped in silence —
 * the user writes it, the editor autocompletes it, and the request still goes out in the provider's
 * format. `undefined` for a uniform catalogue so nothing extra travels to the send path.
 */
export function modelProtocolsOf(models: readonly VibeProviderModelEntry[] | undefined): Record<string, string> | undefined {
	const declared = (models ?? []).filter(m => m.protocol);
	// Keys are lower-cased because the file and the vendor disagree on case for the same model:
	// our seed writes `minimax-m3`, the aggregator's catalogue answers `MiniMax-M3`. A case-exact
	// lookup would quietly miss and send the model in the provider's format — the very failure this
	// field exists to prevent.
	return declared.length ? Object.fromEntries(declared.map(m => [m.id.toLowerCase(), m.protocol!])) : undefined;
}

/**
 * What electron-main needs to send to a provider from the files — exported for tests
 *
 * Everything the send path reads rides here: at send time this config replaces the provider's settings seed under
 * the same id, so a field left on the seed never crossed the process boundary. The file's model caps went missing
 * that way — `extraBody`, `reasoning.off`, `toolFormat` of a `static` model reached the picker and not the request
 */
export function dynamicTransportConfigOf(
	entry: VibeProviderEntry & { readonly baseURL: string },
	resolvedKey: string | undefined,
	modelCapOverrides: { readonly [modelId: string]: Partial<VibeideStaticModelInfo> },
): DynProviderTransportConfig {
	const fetchSpec = entry.models?.fetch;
	const modelProtocols = modelProtocolsOf(entry.models?.static);
	const reasoningDialect = reasoningDialectOf(entry.reasoningDialect);
	const vendor = vendorOfProvider(entry.id, entry.baseURL);
	return {
		baseURL: entry.baseURL,
		// A keyless server gets no key to send, not a key the send path is trusted to drop.
		...(isKeyless(entry) ? { keyless: true } : {
			...(resolvedKey ? { apiKey: resolvedKey } : {}),
			...(entry.apiKeyEnv ? { apiKeyEnv: entry.apiKeyEnv } : {}),
		}),
		...(entry.auth !== undefined ? { auth: entry.auth } : {}),
		...(entry.headers ? { headers: { ...entry.headers } } : {}),
		...(entry.query ? { query: { ...entry.query } } : {}),
		...(typeof entry.timeoutMs === 'number' && entry.timeoutMs > 0 ? { timeoutMs: entry.timeoutMs } : {}),
		// Decided here, where the entry is: at send time this config replaces the seed, and electron-main sees no endpoint
		runsLocally: runsLocallyOf(entry),
		...(typeof fetchSpec === 'string' ? { modelsUrl: fetchSpec } : {}),
		...(entry.protocol ? { protocol: entry.protocol } : {}),
		...(modelProtocols ? { modelProtocols } : {}),
		...(entry.promptCacheKey === true ? { promptCacheKey: true } : {}),
		...(reasoningDialect && reasoningDialect !== 'invalid' ? { reasoningDialect } : {}),
		// Чей это провайдер: главный процесс регистрирует его с таблицей моделей вендора (профили Claude, GPT, Gemini)
		...(vendor ? { vendor } : {}),
		...(Object.keys(modelCapOverrides).length ? { modelCapOverrides } : {}),
	};
}

/**
 * One `static` model entry from `.vibe/providers.json` → capability overrides.
 *
 * Reads the clock, and therefore is NOT pure: a price with an expiry has to be resolved against
 * «now», and the caller re-runs the mapping when the next declared moment passes. Everything else
 * here is a straight projection of the file.
 *
 * Exported for tests. A field declared in the type, documented in the spec and offered by the
 * JSON schema but missing from this function is dropped in silence — that is how `fim` went
 * missing once and `temperature`/`topP`/`topK` went missing after it. The test asserts the whole
 * mapping at once so the next addition to the file format cannot be half-wired.
 */
/**
 * The long-prompt surcharge as the catalogue carries it — or nothing when the block says nothing: no
 * threshold, or every multiplier at 1. That is how the shared set's contract defines «not declared»,
 * and VibeIDEA reads it the same way.
 */
function longContextOf(lc: VibeProviderLongContext | undefined): { long_context?: ModelLongContext } {
	if (!lc || typeof lc.overInputTokens !== 'number' || lc.overInputTokens <= 0) {
		return {};
	}
	const input = lc.input ?? 1;
	const cache = lc.cache ?? 1;
	const output = lc.output ?? 1;
	if (input === 1 && cache === 1 && output === 1) {
		return {};
	}
	return { long_context: { over_input_tokens: lc.overInputTokens, input, cache, output } };
}

/** The hour schedule as the catalogue carries it; a broken or empty block adds nothing — `_resolve` names the broken one. */
function timeOfDayOf(raw: VibeProviderTimeOfDay | undefined): { time_of_day?: PriceTimeOfDay } {
	const parsed = parseTimeOfDay(raw);
	return parsed && parsed !== 'invalid' ? { time_of_day: parsed } : {};
}

/**
 * The price, cache lifetime and retirement a file declares for a BUILT-IN provider's `static` models — exported for tests
 * `undefined` when no model declares any of them: nothing to patch
 */
export function builtinModelPatchesOf(models: readonly VibeProviderModelEntry[] | undefined): Record<string, BuiltinModelPatch> | undefined {
	const patches: Record<string, BuiltinModelPatch> = {};
	for (const m of models ?? []) {
		const { cost, promptCacheTtl, deprecation } = modelEntryToCaps(m);
		if (cost || promptCacheTtl || deprecation) {
			patches[m.id] = { ...(cost ? { cost } : {}), ...(promptCacheTtl ? { promptCacheTtl } : {}), ...(deprecation ? { deprecation } : {}) };
		}
	}
	return Object.keys(patches).length > 0 ? patches : undefined;
}

export function modelEntryToCaps(m: VibeProviderModelEntry): Partial<VibeideStaticModelInfo> {
	const c: Record<string, unknown> = {};
	if (typeof m.contextWindow === 'number') { c.contextWindow = m.contextWindow; }
	if (typeof m.maxOutputTokens === 'number') { c.reservedOutputTokenSpace = m.maxOutputTokens; }
	if (m.toolFormat) { c.specialToolFormat = TOOL_FORMAT_MAP[m.toolFormat]; }
	if (typeof m.vision === 'boolean') { c.supportsVision = m.vision; }
	// `fim: true` opts the model into Autocomplete (the FIM feature filter reads supportsFIM) —
	// without this mapping the file field was silently dropped and the spec lied.
	if (typeof m.fim === 'boolean') { c.supportsFIM = m.fim; }
	const cacheTtl = promptCacheTtlOf(m.cacheTtl);
	if (cacheTtl) { c.promptCacheTtl = cacheTtl; }
	if (m.systemMessage === false) { c.supportsSystemMessage = false; }
	else if (m.systemMessage) { c.supportsSystemMessage = SYS_MSG_MAP[m.systemMessage]; }
	// The rate in effect right now, not the one that was true when the file was written: a promo
	// that expired yesterday must not keep under-reporting today's bill. The judgement needs the
	// clock, and the caller re-runs this mapping when the next declared moment passes.
	const cost = effectiveCost(m.cost, m.costValidUntil, m.costAfter, Date.now());
	if (cost) {
		c.cost = {
			input: cost.input ?? 0, output: cost.output ?? 0,
			...(cost.cacheRead !== undefined ? { cache_read: cost.cacheRead } : {}),
			...(cost.cacheWrite !== undefined ? { cache_write: cost.cacheWrite } : {}),
			...(cost.cacheWrite1h !== undefined ? { cache_write_1h: cost.cacheWrite1h } : {}),
			...longContextOf(cost.longContext),
			...timeOfDayOf(cost.timeOfDay),
		};
	}
	// extraBody → additionalOpenAIPayload: the AI-SDK path spreads this verbatim into the request
	// body (sendViaAISdk → openAICompatExtraBody → transformRequestBody). Carries provider quirks
	// like Moonshot `thinking: { type: "enabled" }`.
	if (m.extraBody && typeof m.extraBody === 'object') { c.additionalOpenAIPayload = { ...m.extraBody }; }
	// Sampling declared in the file. Carried as `default*` so the quirks catalog keeps the last
	// word: these are vendor recommendations for the model, not a fix for a broken combination.
	if (typeof m.temperature === 'number') { c.defaultTemperature = m.temperature; }
	if (typeof m.topP === 'number') { c.defaultTopP = m.topP; }
	if (typeof m.topK === 'number') { c.defaultTopK = m.topK; }
	// Volume budgets. Unlike sampling these are NOT vendor recommendations the quirks catalog may
	// override — they are the user saying how much this particular model can carry, so they go
	// straight through. Zero and negatives are dropped rather than clamped: "0 tools" is a typo,
	// and honouring it would leave an agent that cannot do anything at all.
	// Retirement announced by the vendor. Carried through as-is; the judgement (retired / soon /
	// announced) is made at display time, because it depends on the clock and this mapping does not.
	if (m.deprecation && typeof m.deprecation === 'object') { c.deprecation = { ...m.deprecation }; }
	if (m.floating === true) { c.floating = true; }
	if (typeof m.maxTools === 'number' && m.maxTools > 0) { c.maxTools = Math.floor(m.maxTools); }
	if (typeof m.maxPromptDirectoryChars === 'number' && m.maxPromptDirectoryChars > 0) { c.maxPromptDirectoryChars = Math.floor(m.maxPromptDirectoryChars); }
	// reasoning → reasoningCapabilities. An `effort` list maps to an effort_slider, which the
	// openai-compatible reasoning hook turns into `reasoning_effort` on the wire; reasoning_content
	// is parsed back via the openai-compat output settings. Default to the highest effort (thinking
	// models like K2.7 are meant to think). `thinkTags` (rare) routes inline <think> parsing.
	if (m.reasoning && typeof m.reasoning === 'object') {
		const r = m.reasoning;
		const rc: Record<string, unknown> = { supportsReasoning: true, canTurnOffReasoning: r.canTurnOff ?? true, canIOReasoning: true };
		if (r.effort && r.effort.length > 0) {
			const def = r.effort.includes('high') ? 'high' : r.effort[r.effort.length - 1];
			rc.reasoningSlider = { type: 'effort_slider', values: [...r.effort], default: def };
		}
		if (r.thinkTags) { rc.openSourceThinkTags = [r.thinkTags[0], r.thinkTags[1]]; }
		// The «off» request of its own (MiMo: `thinking: {type: disabled}`), sent only in the off position.
		if (r.off && typeof r.off === 'object' && !Array.isArray(r.off)) { rc.reasoningOffPayload = { ...r.off }; }
		c.reasoningCapabilities = rc;
	}
	return c as Partial<VibeideStaticModelInfo>;
}

/**
 * Order the file's `static` models for the picker: `default` first, then `pinned`, then the order
 * they appear in the file. Stable — equal ranks keep their written order.
 *
 * This is what makes both flags do something. The picker takes `modelOptions[0]` whenever a
 * feature has no valid selection yet (vibeideSettingsService), so "first in the list" and
 * "auto-selected default" are the same lever. Before this, both fields were declared in the
 * format, used by our own presets, and read by nobody.
 */
export function sortStaticModels(models: readonly VibeProviderModelEntry[]): VibeProviderModelEntry[] {
	const rank = (m: VibeProviderModelEntry): number => (m.default === true ? 0 : m.pinned === true ? 1 : 2);
	return [...models].map((m, i) => ({ m, i })).sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i).map(x => x.m);
}

/** What decides whether a dynamic provider's models are offered — see `dynamicKeyGate` */
export interface DynamicKeyGateInput {
	/** `"auth": "none"`: the server takes no key, so the probe goes without one */
	readonly keyless: boolean;
	/** The server is on this machine (`isLocalAddress`): a key is optional, and without one the probe goes without it */
	readonly localAddress: boolean;
	/** A key the renderer can see: typed in the card, `apiKeyRef`, `.vibe/.env` */
	readonly hasBrowserKey: boolean;
	/** The OS variable named by `apiKeyEnv` is set; its value stays in electron-main */
	readonly hasOsEnvKey: boolean;
	/** `models.fetch: false` — the file's list is the list, nothing is probed */
	readonly staticOnly: boolean;
	/** The probe's answer; `undefined` until it lands */
	readonly validation: DynamicKeyValidation | undefined;
}

/** The card's status and which list the picker gets: nothing, the file's `static`, or the probed catalogue */
export interface DynamicKeyGate {
	readonly keyStatus: NonNullable<DynamicProviderSeed['keyStatus']>;
	readonly offer: 'none' | 'static' | 'catalog';
}

/**
 * Models are gated on a WORKING credential, not on mere presence (PRODUCT invariants 4, 8, 10)
 *
 * A keyless server stands where a key would: it is probed, and its answer decides, as a key's would
 * A server on this machine without a key is probed the same way, as VibeIDEA lets it in: a forgotten `"none"` on a seeded
 * Ollama must not leave it without models in silence, and a local proxy that wants a key says so with its 401
 * The OS-env route cannot be probed from here, so it offers the file's list unverified
 * A 404 means there is no catalogue at that address — the file's list is offered, the key stays unverified
 */
export function dynamicKeyGate(input: DynamicKeyGateInput): DynamicKeyGate {
	if (!input.keyless && !input.hasBrowserKey) {
		if (input.hasOsEnvKey) {
			return { keyStatus: 'unverified', offer: 'static' };
		}
		if (!input.localAddress) {
			return { keyStatus: 'none', offer: 'none' };
		}
	}
	if (input.staticOnly) {
		return { keyStatus: 'unverified', offer: 'static' };
	}
	const validation = input.validation;
	if (!validation) {
		return { keyStatus: 'pending', offer: 'none' };
	}
	switch (validation.status) {
		case 'ok': return { keyStatus: 'valid', offer: 'catalog' };
		case 'absent': return { keyStatus: 'unverified', offer: 'static' };
		case 'unauthorized': return { keyStatus: 'invalid', offer: 'none' };
		default: return { keyStatus: 'error', offer: 'none' };
	}
}

/** Rows a provider from `.vibe/providers` shows in Settings and the model picker. */
export interface DynamicModelRowsInput {
	readonly providerId: string;
	/** Display name of the provider in the picker option. */
	readonly label: string;
	readonly offer: DynamicKeyGate['offer'];
	/** The provider's own `static` list (inactive entries are skipped). */
	readonly staticModels: readonly VibeProviderModelEntry[];
	/** The live `/models` answer, when the probe returned one. */
	readonly catalog: readonly { readonly id: string; readonly name?: string }[] | undefined;
	/** Models added by hand in the card («Добавить модель»). */
	readonly ownModels: readonly string[];
	/** Explicit user hide/show toggles by model id. */
	readonly hiddenByModel: Readonly<Record<string, boolean>> | undefined;
}

export interface DynamicModelRows {
	readonly models: VibeideStatefulModelInfo[];
	readonly options: ModelOption[];
}

/**
 * One provider's model rows for Settings and the picker
 *
 * A file `static` id the live catalogue answered without is called out (`catalogMissing`):
 * the provider still offers it — an aggregator may lag — but the warning shows the id is dead
 * or renamed at the vendor. Without a catalogue answer (static-only, 404, an empty list) there
 * is nothing to compare against, so no warning is raised.
 * Pure: the live check is tested against a mock catalogue without keys or network.
 */
export function buildDynamicModelRows(input: DynamicModelRowsInput): DynamicModelRows {
	const models: VibeideStatefulModelInfo[] = [];
	const options: ModelOption[] = [];
	const { providerId, label, offer, catalog, ownModels, hiddenByModel } = input;
	const staticById = new Map<string, VibeProviderModelEntry>();
	for (const m of input.staticModels) {
		if (m.active !== false) { staticById.set(m.id, m); }
	}

	const pushModel = (id: string, name: string, fileNote?: 'override' | 'manual', catalogMissing?: true) => {
		// Default: file `static` models (fileNote set) are shown; catalog-only models (no fileNote)
		// are hidden until the user enables them in «Модели». An explicit user toggle wins.
		const hidden = hiddenByModel?.[id] ?? !fileNote;
		if (!hidden) {
			options.push({
				name: `${name} (${label})`,
				selection: { providerName: providerId, modelName: id },
				...(fileNote ? { fileNote } : {}),
				...(catalogMissing ? { catalogMissing } : {}),
			});
		}
		models.push({
			modelName: id, type: 'autodetected', isHidden: hidden,
			...(fileNote ? { fileNote } : {}),
			...(catalogMissing ? { catalogMissing } : {}),
		});
	};
	const pushStatic = () => {
		for (const m of sortStaticModels([...staticById.values()])) {
			pushModel(m.id, m.name || m.id, 'manual');
		}
	};
	const pushOwn = () => {
		for (const name of ownModels) {
			if (models.some(m => m.modelName === name)) { continue; }
			const hidden = hiddenByModel?.[name] ?? false;
			if (!hidden) {
				options.push({ name: `${name} (${label})`, selection: { providerName: providerId, modelName: name }, fileNote: 'manual' });
			}
			models.push({ modelName: name, type: 'custom', isHidden: hidden });
		}
	};

	if (offer === 'static') {
		pushStatic();
	} else if (offer === 'catalog' && catalog && catalog.length > 0) {
		// Catalog is the source of truth; a same-id static entry marks it as a file override.
		const catalogIds = new Set(catalog.map(cm => cm.id));
		for (const cm of catalog) {
			const st = staticById.get(cm.id);
			pushModel(cm.id, st?.name || cm.name || cm.id, st ? 'override' : undefined);
		}
		for (const m of staticById.values()) {
			if (!catalogIds.has(m.id)) {
				// The live catalogue answered without this id — the file entry is dead or renamed
				pushModel(m.id, m.name || m.id, 'manual', true);
			}
		}
	} else if (offer === 'catalog') {
		pushStatic(); // the server answered with an empty catalog → fall back to the file's curated list
	}
	// Свои модели видны, когда провайдер настроен: до ключа и параметров предлагать нечего, как и каталожные модели
	if (offer !== 'none') { pushOwn(); }
	return { models, options };
}

/** How a file entry relates to the built-in provider set. */
export type ResolvedProviderKind =
	| 'definition'        // brand-new provider (id not a built-in, no extends-of-built-in)
	| 'override'          // patches a built-in (id matches a built-in)
	| 'extends-builtin';  // new provider cloned from a built-in (extends: <built-in id>)

export interface ResolvedProviderEntry {
	readonly id: string;
	readonly kind: ResolvedProviderKind;
	/** For `extends-builtin`: the built-in id the base is cloned from (merged downstream). */
	readonly extendsBuiltin?: string;
	/** The entry with any FILE-entry `extends` already merged in, and the values of its `params` put in. */
	readonly entry: VibeProviderEntry;
	/** Поля карточки, объявленные `params` файла. */
	readonly paramFields: readonly ProviderParamField[];
	/** Обязательные параметры без значения: пока они пусты, провайдер не настроен. */
	readonly paramsMissing: readonly string[];
}

/**
 * One active dynamic provider, flattened for the «Проверка провайдеров» diagnostics modal.
 * "Active" = resolvable key (gui / .vibe/.env / apiKeyRef) OR an OS-env key name (`apiKeyEnv`,
 * resolved in electron-main at send time and therefore invisible to the renderer) OR a server declared keyless.
 */
export interface ProviderDiagnosticsTarget {
	readonly id: string;
	readonly displayName: string;
	readonly baseURL?: string;
	readonly protocol?: string;
	readonly keySource: 'gui' | 'env' | 'ref' | 'none';
	/** OS env var name (main-only). Present => key is resolved server-side; renderer can't probe with it. */
	readonly apiKeyEnv?: string;
	/** Renderer-visible key for probing (undefined for OS-env-only providers). */
	readonly apiKey?: string;
	/** The catalogue request, built as the key probe builds it (`catalogRequestOf`); absent without a base URL */
	readonly catalogRequest?: VibeCatalogRequest;
	/** `false` => static-only (no catalog probe). */
	readonly modelsFetch: boolean;
	/** `"auth": "none"` — probed without a key, and a 401/403 means the server wants one after all */
	readonly keyless: boolean;
	/** A server on this machine with no key given: probed without one, and a 401/403 means it wants one */
	readonly localWithoutKey: boolean;
}

/**
 * Order of DYNAMIC providers in the model picker (built-ins keep their hard-coded order — these are
 * appended after them). `order` ascending; entries WITHOUT `order` sink to the end; any tie (equal
 * `order`, or both missing it) breaks by display name (`name || id`). Pure → unit-testable.
 */
function compareDynamicProviders(a: ResolvedProviderEntry, b: ResolvedProviderEntry): number {
	const ao = a.entry.order, bo = b.entry.order;
	const aHas = typeof ao === 'number', bHas = typeof bo === 'number';
	if (aHas && bHas && ao !== bo) { return ao! - bo!; }
	if (aHas !== bHas) { return aHas ? -1 : 1; } // an explicit order always precedes "no order"
	return (a.entry.name || a.id).localeCompare(b.entry.name || b.id);
}

export interface VibeDynamicProvidersState {
	readonly fileExists: boolean;
	/** Top-level parse failure reason (e.g. bad JSON). `undefined` when the file parsed (or is absent). */
	readonly parseError?: string;
	readonly providers: readonly ResolvedProviderEntry[];
	readonly warnings: readonly string[];
}

export const IVibeDynamicProvidersService = createDecorator<IVibeDynamicProvidersService>('vibeDynamicProvidersService');

export interface IVibeDynamicProvidersService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** Current resolved snapshot (synchronous; refreshed on file changes + workspace switch). */
	getState(): VibeDynamicProvidersState;
	/** Force a re-read from disk. */
	reload(): Promise<void>;
	/** Config Guard findings from the last load of `.vibe/providers.json` (empty if disabled/clean). */
	getLastGuardFindings(): readonly ConfigGuardFinding[];
	/** Active dynamic providers (resolvable key or OS-env key), flattened for the diagnostics modal. */
	getDiagnosticsTargets(): ProviderDiagnosticsTarget[];
	/**
	 * Ключ провайдера из файла, каким его видит окно: введённый в карточке, по `apiKeyRef` или из `.vibe/.env`.
	 * Ключ из переменной окружения ОС сюда не попадает — его значение остаётся в главном процессе.
	 */
	getResolvedApiKey(providerId: string): string | undefined;
	/**
	 * Logical model names (`@fast`): the `routes` blocks of every providers file, layered as VibeIDEA layers them,
	 * and the `vibeide.model.routes` setting on top; `null` bans a name
	 */
	getModelRoutes(): ModelRoutes;
	/**
	 * Active providers with a valid `quota` and a key the main process can resolve. A provider that patches a built-in
	 * (`minimax`, `zai`) uses the built-in's key and its environment variable.
	 */
	getQuotaTargets(): QuotaTarget[];
}

const EMPTY_STATE: VibeDynamicProvidersState = { fileExists: false, providers: [], warnings: [] };

export class VibeDynamicProvidersService extends Disposable implements IVibeDynamicProvidersService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _state: VibeDynamicProvidersState = EMPTY_STATE;
	/** Parsed `.vibe/.env` (global `~/.vibe` + workspace, workspace wins per var). Refreshed on every reload. */
	private _envFileVars: Record<string, string> = {};
	/**
	 * What the workspace `.vibe/.env` exposes, for the Config Guard. Kept apart from the merged map
	 * above because only the WORKSPACE file can reach a git remote — `~/.vibe/.env` never does.
	 */
	private _workspaceEnvExposure: { readonly variableNames: string[]; readonly gitIgnored: boolean } | undefined = undefined;
	/** Resolved `~/.vibe` directory URI (set once at construct; undefined until resolved / on failure). */
	private _globalVibeDir: URI | undefined = undefined;
	/** Bumped on every state change so a slow async catalog fetch can detect it raced a newer reload. */
	private _reloadGen = 0;
	/** JSON of the last-seen UI-typed dynamic keys — lets us reload ONLY when they actually change,
	 *  so our own applyProviderActiveOverrides (which also fires onDidChangeState) can't loop. */
	private _lastSeenUiKeys = '';
	/** JSON of the last-seen per-model hide toggles — a change re-applies the overlay (re-gates the
	 *  picker) WITHOUT a full reload/re-probe (the key didn't change, only which models are enabled). */
	private _lastSeenHidden = '';
	/** JSON последних значений параметров провайдеров: изменились — адреса пересобираются из уже прочитанных записей, без чтения файлов. */
	private _lastSeenParams = '';
	/** JSON последних своих моделей провайдеров: изменились — список моделей пересобирается без опроса каталога. */
	private _lastSeenCustomModels = '';
	/** Записи последней загрузки: пересборка при смене параметров идёт по ним, а не по диску. */
	private _lastEntries: readonly VibeProviderEntry[] = [];
	private _lastEntryWarnings: readonly string[] = [];
	/** Last key-validation results, cached so a hide-toggle re-apply doesn't re-probe the network. */
	private _lastValidation: Map<string, DynamicKeyValidation> | undefined = undefined;
	/** The `routes` blocks of the providers files, merged; the setting is laid on top when asked (`getModelRoutes`) */
	private _fileRoutes: ModelRoutes = {};
	/** Config Guard finding signature of the last reload — dedupes the user notification across re-reads. */
	private _lastGuardSig = '';
	/** Config Guard findings from the last reload — surfaced by the diagnostic command. */
	private _lastGuardFindings: readonly ConfigGuardFinding[] = [];

	private readonly _priceChangeTimer = this._register(new MutableDisposable());

	/** Armed while a probed provider found no server — see `UNREACHABLE_REPROBE_MS` */
	private readonly _reprobeTimer = this._register(new MutableDisposable());

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IVibeideSettingsService private readonly _settingsService: IVibeideSettingsService,
		@ILifecycleService private readonly _lifecycleService: ILifecycleService,
		@IRemoteCatalogService private readonly _remoteCatalogService: IRemoteCatalogService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IStorageService private readonly _storageService: IStorageService,
		@IPathService private readonly _pathService: IPathService,
		@IVibeSpendLedgerService private readonly _spendLedgerService: IVibeSpendLedgerService,
	) {
		super();
		// Cache-first startup: apply the last merged entry set SYNCHRONOUSLY so config providers are
		// present in the picker/settings immediately (and in windows with no folder open at all).
		// The async reload below re-reads the real files and overwrites both state and cache.
		this._restoreFromCache();
		// Resolve ~/.vibe once, then do the first real read + start watching the global dir (it lies
		// outside the workspace, so nobody else watches it for us).
		this._pathService.userHome().then(home => {
			this._globalVibeDir = joinPath(home, '.vibe');
			const watcher = this._fileService.createWatcher(this._globalVibeDir, { recursive: false, excludes: [] });
			this._register(watcher);
			this._register(watcher.onDidChange(e => {
				const globalFile = this._globalFileUri();
				const globalEnv = this._globalEnvUri();
				if ((globalFile && e.affects(globalFile)) || (globalEnv && e.affects(globalEnv))) {
					vibeLog.debug('DynProviders', '~/.vibe/providers.json / .env changed on disk — reloading');
					void this.reload();
				}
			}));
			// The catalogue is a subdirectory, and a non-recursive watcher does not see into it —
			// so it gets its own. Without this, editing `~/.vibe/providers/openai.jsonc` would only
			// take effect after a restart.
			const catalogueDir = this._globalCatalogueDirUri();
			if (catalogueDir) {
				const catalogueWatcher = this._fileService.createWatcher(catalogueDir, { recursive: false, excludes: [] });
				this._register(catalogueWatcher);
				this._register(catalogueWatcher.onDidChange(() => {
					vibeLog.debug('DynProviders', '~/.vibe/providers/ changed on disk — reloading');
					void this.reload();
				}));
			}
			void this.reload();
		}, () => { void this.reload(); }); // no user home (web?) — workspace file still works
		// A window opened DIRECTLY on a folder fires no onDidChangeWorkspaceFolders, and the service
		// can construct before workspace folders are populated — both leave the initial reload() empty
		// (file silently "not found"). Reload once the workbench is restored, when folders[0] is
		// guaranteed present, so the model picker actually receives the config providers at startup.
		this._lifecycleService.when(LifecyclePhase.Restored).then(() => { void this.reload(); });
		this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(() => { void this.reload(); }));
		this._register(this._fileService.onDidFilesChange(e => {
			const uri = this._fileUri();
			const envUri = this._envFileUri();
			const catalogueDir = this._catalogueDirUri();
			if ((uri && e.affects(uri)) || (envUri && e.affects(envUri)) || (catalogueDir && e.affects(catalogueDir))) {
				vibeLog.debug('DynProviders', 'providers.json / providers/ / .vibe/.env changed on disk — reloading');
				void this.reload();
			}
		}));
		// A key typed into a dynamic provider's Settings card lands in settingsService state; reload to
		// re-resolve + reseed. Guarded by a snapshot so our OWN overlay writes (which also fire this
		// event but don't touch dynamicProviderApiKeys) don't cause an infinite reload loop.
		this._lastSeenUiKeys = JSON.stringify(this._settingsService.state.dynamicProviderApiKeys ?? {});
		this._lastSeenHidden = JSON.stringify(this._settingsService.state.dynamicModelHidden ?? {});
		this._lastSeenParams = JSON.stringify(this._settingsService.state.dynamicProviderParams ?? {});
		this._lastSeenCustomModels = JSON.stringify(this._settingsService.state.dynamicCustomModels ?? {});
		this._register(this._settingsService.onDidChangeState(() => {
			const curKeys = JSON.stringify(this._settingsService.state.dynamicProviderApiKeys ?? {});
			if (curKeys !== this._lastSeenUiKeys) {
				// Key changed → full reload (re-resolve + re-probe validity).
				this._lastSeenUiKeys = curKeys;
				this._lastSeenHidden = JSON.stringify(this._settingsService.state.dynamicModelHidden ?? {});
				this._lastSeenParams = JSON.stringify(this._settingsService.state.dynamicProviderParams ?? {});
				this._lastSeenCustomModels = JSON.stringify(this._settingsService.state.dynamicCustomModels ?? {});
				void this.reload();
				return;
			}
			const curParams = JSON.stringify(this._settingsService.state.dynamicProviderParams ?? {});
			if (curParams !== this._lastSeenParams) {
				// Значение параметра сменило адрес провайдера → разбор заново по прочитанным записям и новый опрос каталога
				this._lastSeenParams = curParams;
				this._lastSeenHidden = JSON.stringify(this._settingsService.state.dynamicModelHidden ?? {});
				this._lastSeenCustomModels = JSON.stringify(this._settingsService.state.dynamicCustomModels ?? {});
				this._applyEntries(this._lastEntries, [...this._lastEntryWarnings], /*fromCache*/ false);
				return;
			}
			const curHidden = JSON.stringify(this._settingsService.state.dynamicModelHidden ?? {});
			const curCustom = JSON.stringify(this._settingsService.state.dynamicCustomModels ?? {});
			if (curHidden !== this._lastSeenHidden || curCustom !== this._lastSeenCustomModels) {
				// Only a model hide-toggle or an own model changed → re-apply the overlay (re-gate picker), no re-probe.
				this._lastSeenHidden = curHidden;
				this._lastSeenCustomModels = curCustom;
				this._reapplyOverlay();
			}
		}));
	}

	/** Rebuild + re-apply the overlay from the current resolved providers using the cached validation
	 *  results — used when only hide-toggles changed (no need to re-read the file or re-probe keys). */
	private _reapplyOverlay(): void {
		if (this._state.providers.length === 0) { return; }
		this._buildAndApply(this._state.providers, this._lastValidation);
	}

	getState(): VibeDynamicProvidersState {
		return this._state;
	}

	getLastGuardFindings(): readonly ConfigGuardFinding[] {
		return this._lastGuardFindings;
	}

	private _fileUri(): URI | undefined {
		const folder = this._workspaceContextService.getWorkspace().folders[0]?.uri;
		return folder ? joinPath(folder, '.vibe', 'providers.json') : undefined;
	}

	private _envFileUri(): URI | undefined {
		const folder = this._workspaceContextService.getWorkspace().folders[0]?.uri;
		return folder ? joinPath(folder, '.vibe', '.env') : undefined;
	}

	private _globalFileUri(): URI | undefined {
		return this._globalVibeDir ? joinPath(this._globalVibeDir, 'providers.json') : undefined;
	}

	private _globalEnvUri(): URI | undefined {
		return this._globalVibeDir ? joinPath(this._globalVibeDir, '.env') : undefined;
	}

	/** `<ws>/.vibe/providers/` — the seeded catalogue, read as a live registry. */
	private _catalogueDirUri(): URI | undefined {
		const folder = this._workspaceContextService.getWorkspace().folders[0]?.uri;
		return folder ? joinPath(folder, '.vibe', 'providers') : undefined;
	}

	/** `~/.vibe/providers/` — same catalogue, user-wide. */
	private _globalCatalogueDirUri(): URI | undefined {
		return this._globalVibeDir ? joinPath(this._globalVibeDir, 'providers') : undefined;
	}

	/**
	 * Read one catalogue directory: every `*.json`/`*.jsonc` in it, sorted by name so the outcome
	 * does not depend on the order the file system happens to return. Bookkeeping files the
	 * catalogue carries (`versions.json` and friends) are skipped — they hold no providers.
	 *
	 * A missing directory is the normal case (no catalogue seeded yet) → empty list, no warning.
	 */
	private async _readCatalogueDirAt(dirUri: URI | undefined): Promise<readonly { readonly name: string; readonly raw: string }[]> {
		if (!dirUri) { return []; }
		let listing: IFileStat;
		try {
			listing = await this._fileService.resolve(dirUri);
		} catch {
			return [];
		}
		const files = (listing.children ?? [])
			.filter(child => !child.isDirectory && isProviderCatalogueFile(child.name))
			.sort((a, b) => a.name.localeCompare(b.name, 'en'));
		const out: { name: string; raw: string }[] = [];
		for (const file of files) {
			try {
				const buf = await this._fileService.readFile(file.resource);
				out.push({ name: file.name, raw: buf.value.toString() });
			} catch {
				// Unreadable single file: skip it, the rest of the catalogue still loads.
			}
		}
		return out;
	}

	/** Read + parse a `.env`. Absent file is the normal case → empty map. */
	private async _readEnvFileAt(envUri: URI | undefined): Promise<Record<string, string>> {
		if (!envUri) { return {}; }
		try {
			const buf = await this._fileService.readFile(envUri);
			return parseEnvFile(buf.value.toString());
		} catch {
			return {};
		}
	}

	/**
	 * Whether `.vibe/.env` is excluded from git.
	 *
	 * Deliberately reads the seeded `.vibe/.gitignore` and nothing else: a full git-ignore evaluation
	 * means walking parent directories and asking git itself, which is a lot of machinery for one
	 * warning. The narrow check is honest about the common case — the seed lists `.env`, so a project
	 * that kept the seed reads as ignored and a project that lost or edited it does not.
	 */
	private async _envIsGitIgnored(): Promise<boolean> {
		const folder = this._workspaceContextService.getWorkspace().folders[0]?.uri;
		if (!folder) { return false; }
		try {
			const buf = await this._fileService.readFile(joinPath(folder, '.vibe', '.gitignore'));
			return buf.value.toString().split(/\r?\n/).some(line => line.trim() === '.env');
		} catch {
			return false;
		}
	}

	/** Read a providers.json. `undefined` = file absent (normal); string = raw contents. */
	private async _readProvidersFileAt(uri: URI | undefined): Promise<string | undefined> {
		if (!uri) { return undefined; }
		try {
			const buf = await this._fileService.readFile(uri);
			return buf.value.toString();
		} catch {
			return undefined;
		}
	}

	/** Restore the last merged entry set from application storage (sync). Never throws — a corrupt
	 *  cache is dropped and the async file read repopulates it. */
	private _restoreFromCache(): void {
		try {
			const raw = this._storageService.get(VIBE_CONFIG_PROVIDERS_CACHE_KEY, StorageScope.APPLICATION);
			const cached = raw ? JSON.parse(raw) as VibeProviderEntry[] : [];
			if (!Array.isArray(cached)) { throw new Error('cache is not a list'); }
			// Комплектные файлы стоят под кэшем: кэш, записанный до их появления (и первый запуск без кэша), всё равно даёт
			// Anthropic, OpenAI, Gemini… сразу. Иначе выбор модели у такого провайдера до первого чтения файлов считался бы
			// выбором пропавшего провайдера и сбрасывался
			const entries = mergeProviderLayers([bundledProviderLayer(), cached]);
			vibeLog.debug('DynProviders', `cache: restored ${entries.length} provider entr(y/ies) (из кэша ${cached.length}, комплектных ${bundledProviderLayer().length}) before file read`);
			this._applyEntries(entries, [], /*fromCache*/ true);
		} catch {
			this._storageService.remove(VIBE_CONFIG_PROVIDERS_CACHE_KEY, StorageScope.APPLICATION);
		}
	}

	/** Persist the merged entry set. MACHINE target — baseURLs may point at machine-local hosts. */
	private _writeCache(entries: readonly VibeProviderEntry[]): void {
		try {
			if (entries.length === 0) {
				this._storageService.remove(VIBE_CONFIG_PROVIDERS_CACHE_KEY, StorageScope.APPLICATION);
			} else {
				this._storageService.store(VIBE_CONFIG_PROVIDERS_CACHE_KEY, JSON.stringify(entries), StorageScope.APPLICATION, StorageTarget.MACHINE);
			}
		} catch { /* cache is best-effort; files remain the source of truth */ }
	}

	async reload(): Promise<void> {
		// GLOBAL (~/.vibe) + WORKSPACE (<folder>/.vibe) — both optional, workspace wins on merge.
		const globalUri = this._globalFileUri();
		const wsUri = this._fileUri();

		// Secrets sources for apiKeyEnv (siblings of the two providers.json). Loaded before
		// resolution so transport can prefer them over the OS environment. Workspace wins per var.
		const [globalEnv, wsEnv] = await Promise.all([
			this._readEnvFileAt(this._globalEnvUri()),
			this._readEnvFileAt(this._envFileUri()),
		]);
		this._envFileVars = { ...globalEnv, ...wsEnv };
		this._workspaceEnvExposure = Object.keys(wsEnv).length > 0
			? { variableNames: Object.keys(wsEnv), gitIgnored: await this._envIsGitIgnored() }
			: undefined;

		// Four layers, weakest first. The seeded `providers/` catalogue sits BELOW both hand-written
		// files: it ships with every project and stands in for built-in providers, so ranking it
		// higher would let a seeded `"active": false` switch off a provider the user turned on.
		const [globalCatalogue, wsCatalogue, globalRaw, wsRaw] = await Promise.all([
			this._readCatalogueDirAt(this._globalCatalogueDirUri()),
			this._readCatalogueDirAt(this._catalogueDirUri()),
			this._readProvidersFileAt(globalUri),
			this._readProvidersFileAt(wsUri),
		]);


		// Parse each file independently: a broken workspace file must not disable global providers
		// (and vice versa) — the broken side contributes nothing plus a warning.
		const warnings: string[] = [];
		let parseError: string | undefined;
		const routesByLabel = new Map<string, ModelRoutes>();
		const parseSide = (raw: string | undefined, label: string): readonly VibeProviderEntry[] => {
			if (raw === undefined) { return []; }
			const parsed = parseProvidersFile(raw);
			routesByLabel.set(label, parsed.routes);
			if (!parsed.ok) {
				vibeLog.warn('DynProviders', `${label} parse failed: ${parsed.error}`);
				warnings.push(`${label}: файл не распознан: ${parsed.error}`);
				parseError = parsed.error;
				return [];
			}
			warnings.push(...parsed.warnings.map(w => `${label}: ${w}`));
			return parsed.providers;
		};
		// Every catalogue file is parsed on its own and NAMED in its warnings: with a dozen files in
		// the directory, «файл не распознан» without a name leaves nowhere to look for the typo.
		// A broken file costs its own entries only — the rest of the catalogue still loads.
		const parseCatalogue = (files: readonly { readonly name: string; readonly raw: string }[], where: string): (readonly VibeProviderEntry[])[] =>
			files.map(file => parseSide(file.raw, `${where}/providers/${file.name}`));

		const layers: readonly (readonly VibeProviderEntry[])[] = [
			// Комплектные файлы набора — слабейший слой: без папки и до засева у человека есть Anthropic, OpenAI, Gemini…
			bundledProviderLayer(),
			...parseCatalogue(globalCatalogue, '~/.vibe'),
			...parseCatalogue(wsCatalogue, 'workspace'),
			parseSide(globalRaw, '~/.vibe/providers.json'),
			parseSide(wsRaw, 'workspace/providers.json'),
		];
		const mergedEntries = mergeProviderLayers(layers);
		// Routes layer in the order shared with VibeIDEA — see ROUTES_LAYER_ORDER for why it is the providers' order
		const routeLabels: Record<RoutesSource, readonly string[]> = {
			globalCatalogue: globalCatalogue.map(file => `~/.vibe/providers/${file.name}`),
			workspaceCatalogue: wsCatalogue.map(file => `workspace/providers/${file.name}`),
			globalFile: ['~/.vibe/providers.json'],
			workspaceFile: ['workspace/providers.json'],
		};
		this._fileRoutes = mergeModelRoutes(ROUTES_LAYER_ORDER.flatMap(source => routeLabels[source]).map(label => routesByLabel.get(label) ?? {}));

		if (mergedEntries.length === 0 && parseError) {
			// Everything present failed to parse — surface the error, keep the cache (last good set):
			// a typo mid-edit should not vaporize working providers until the file parses again.
			this._setState({ fileExists: true, parseError, providers: [], warnings });
			return;
		}

		this._writeCache(mergedEntries);
		this._applyEntries(mergedEntries, warnings, /*fromCache*/ false);
	}

	/** Resolve + guard + apply an entry set (shared by the file path and the cache-restore path). */
	private _applyEntries(entries: readonly VibeProviderEntry[], initialWarnings: string[], fromCache: boolean): void {
		this._lastEntries = entries;
		this._lastEntryWarnings = initialWarnings;
		const { providers, warnings } = this._resolve(entries, [...initialWarnings]);
		// Config Guard: static-scan the user-authored entries for unsafe endpoints / hardcoded secrets.
		// Сканируются записи с подставленными параметрами: адрес, который человек ввёл в карточке, — такой же адрес, как вписанный в файл
		const guard = this._runConfigGuard(providers.map(p => p.entry));
		const effectiveProviders = guard.blockedIds.size > 0 ? providers.filter(p => !guard.blockedIds.has(p.id)) : providers;
		const allWarnings = [...warnings, ...guard.lines];
		vibeLog.warn('DynProviders', `providers ${fromCache ? 'cache-restored' : 'loaded'}: ${effectiveProviders.length} provider(s), ${allWarnings.length} warning(s)`);
		for (const p of effectiveProviders) {
			vibeLog.debug('DynProviders', `  • ${p.id} [${p.kind}${p.extendsBuiltin ? `:${p.extendsBuiltin}` : ''}] active=${p.entry.active !== false}`);
		}
		for (const w of allWarnings) { vibeLog.warn('DynProviders', `  ⚠ ${w}`); }
		this._setState({ fileExists: true, providers: effectiveProviders, warnings: allWarnings });
		this._watchPriceSchedules(entries, initialWarnings);
	}

	/**
	 * Announce upcoming price changes, and re-resolve when one takes effect.
	 *
	 * Two jobs, one pass over the same declarations. The warning is the point of the field: a
	 * ten-fold rise met mid-task is the one moment when switching models is expensive. The timer is
	 * what keeps the promise honest — a rate that flips at midnight would otherwise stay stale until
	 * the window happened to be restarted, and the spend report would quietly under-count for as
	 * long as the session lasted.
	 *
	 * The warning speaks only about providers the person can pay for: one with a resolvable key, or
	 * whose model actually sent requests in the last 30 days. The shown set is remembered in profile
	 * storage, so the same announcement does not repeat on the next window launch.
	 */
	private _watchPriceSchedules(entries: readonly VibeProviderEntry[], warnings: readonly string[]): void {
		const now = Date.now();
		const configuredDays = this._configurationService.getValue<number>('vibeide.providers.priceChangeWarningDays');
		const soonDays = typeof configuredDays === 'number' && configuredDays >= 0 ? Math.floor(configuredDays) : DEFAULT_PRICE_CHANGE_SOON_DAYS;
		const warningEnabled = soonDays > 0;
		const hasKey = new Map<string, boolean>();
		const usedInWindow = new Set<string>();
		if (warningEnabled) {
			for (const entry of entries) {
				hasKey.set(entry.id, this._hasProviderKey(entry));
			}
			for (const spend of this._spendLedgerService.window(30)) {
				usedInWindow.add(`${spend.providerId}/${spend.modelId}`);
			}
		}
		const schedules: { validUntil?: string; costAfter?: VibeProviderModelCost }[] = [];
		const dueSoon: string[] = [];
		const signatureParts: string[] = [];
		for (const entry of entries) {
			for (const model of entry.models?.static ?? []) {
				if (!model.costAfter) {
					continue;
				}
				schedules.push({ validUntil: model.costValidUntil, costAfter: model.costAfter });
				const status = priceChangeStatus(model.cost, model.costValidUntil, model.costAfter, now, model.costNote, soonDays);
				if (status?.severity === 'soon') {
					if (!warningEnabled) {
						continue;
					}
					const providerId = builtinProviderIdOf(entry.id) ?? entry.id;
					const used = usedInWindow.has(`${entry.id}/${model.id}`) || usedInWindow.has(`${providerId}/${model.id}`);
					if (!hasKey.get(entry.id) && !used) {
						continue;
					}
					const factor = status.inputMultiplier;
					// The multiplier is the part that decides whether this is worth acting on, so it
					// leads when we know it. «×10 через 2 дн.» reads at a glance; a bare date does not.
					const scale = factor && factor > 1 ? ` (дороже в ${Math.round(factor * 10) / 10} раза)` : '';
					dueSoon.push(`${entry.id}/${model.id} — через ${status.daysLeft} дн.${scale}`);
					signatureParts.push(`${entry.id}/${model.id}:${status.inputMultiplier ?? ''}:${status.outputMultiplier ?? ''}`);
				}
			}
		}

		const signature = signatureParts.sort().join('|');
		const shownSignature = this._storageService.get(PRICE_CHANGE_WARNING_KEY, StorageScope.PROFILE) ?? '';
		if (dueSoon.length > 0 && signature !== shownSignature) {
			this._storageService.store(PRICE_CHANGE_WARNING_KEY, signature, StorageScope.PROFILE, StorageTarget.MACHINE);
			this._notificationService.info(`Скоро меняется цена: ${dueSoon.join('; ')}.`);
		} else if (dueSoon.length === 0) {
			this._storageService.remove(PRICE_CHANGE_WARNING_KEY, StorageScope.PROFILE);
		}

		this._priceChangeTimer.clear();
		const next = nextPriceChangeMoment(schedules, now);
		if (next === undefined) {
			return;
		}
		// setTimeout saturates above ~24.8 days, firing immediately instead of never — which would
		// spin a reload loop. Cap the wait and re-arm on the next pass instead.
		const delay = Math.min(next - now, MAX_PRICE_TIMER_MS);
		// The load's warnings travel with the re-apply: dropping them would quietly empty the warning
		// list at midnight, and a user whose file has a typo would stop being told about it.
		const handle = setTimeout(() => this._applyEntries(entries, [...warnings], /*fromCache*/ false), delay);
		this._priceChangeTimer.value = toDisposable(() => clearTimeout(handle));
	}

	/** Whether the entry has a key the window or main process can resolve: card, apiKeyRef, .vibe/.env, OS env, or a patched built-in's slot. */
	private _hasProviderKey(entry: VibeProviderEntry): boolean {
		if (resolveProviderKey(this._keyCandidatesOf({ id: entry.id, entry })).source !== 'none') {
			return true;
		}
		const ownBuiltin = builtinProviderIdOf(entry.id);
		const builtinId = ownBuiltin ?? builtinProviderIdOf(entry.extends ?? entry.id);
		if (builtinId && builtinId !== entry.id && resolveProviderKey(this._keyCandidatesOf({ id: builtinId, entry })).source !== 'none') {
			return true;
		}
		if (!builtinId) {
			return false;
		}
		if (this._settingsService.state.settingsOfProvider[builtinId]?.apiKey?.trim()) {
			return true;
		}
		const envVar = apiKeyEnvVarOfProvider[builtinId as keyof typeof apiKeyEnvVarOfProvider];
		return !!envVar && this._settingsService.getEnvApiKeyProviderIds().has(builtinId);
	}

	/**
	 * Run the Config Guard over the parsed provider entries. Returns warning lines (surfaced in state
	 * + log) and, in `block` mode, the ids of providers with a CRITICAL finding to drop from transport.
	 * A clean scan resets the notification dedupe so a later regression notifies again.
	 */
	private _runConfigGuard(entries: readonly VibeProviderEntry[]): { blockedIds: Set<string>; lines: string[] } {
		const blockedIds = new Set<string>();
		if (this._configurationService.getValue<boolean>('vibeide.configGuard.enabled') === false) { this._lastGuardFindings = []; return { blockedIds, lines: [] }; }
		const findings = [
			...scanProviderConfig(entries),
			...scanEnvFileSecrets(this._workspaceEnvExposure ? { path: '.vibe/.env', ...this._workspaceEnvExposure } : undefined),
		];
		this._lastGuardFindings = findings;
		if (findings.length === 0) { this._lastGuardSig = ''; return { blockedIds, lines: [] }; }
		const block = this._configurationService.getValue<string>('vibeide.configGuard.mode') === 'block';
		const lines: string[] = [];
		for (const f of findings) {
			lines.push(`Config Guard [${f.severity}] ${f.message}`);
			// An env-file finding names a PATH, not a provider — blocking on it would add a phantom id
			// to the blocked set and, worse, suggest the fix is to switch a provider off. It is not:
			// the key is exposed wherever it is used.
			if (block && f.severity === 'critical' && !f.ruleId.startsWith('env-file-')) { blockedIds.add(f.subject); }
		}
		this._notifyGuard(findings, block);
		return { blockedIds, lines };
	}

	/** One consolidated, deduped warning notification per distinct set of findings. */
	private _notifyGuard(findings: readonly ConfigGuardFinding[], block: boolean): void {
		const sig = findings.map(f => `${f.ruleId}:${f.subject}`).sort().join('|');
		if (sig === this._lastGuardSig) { return; }
		this._lastGuardSig = sig;
		const crit = findings.filter(f => f.severity === 'critical').length;
		const verb = block && crit > 0 ? 'заблокировал' : 'обнаружил';
		this._notificationService.warn(`Config Guard ${verb} проблемы безопасности в файлах .vibe/providers/ и providers.json: ${findings.length} (критичных: ${crit}). Подробности — в логе VibeIDE.`);
	}

	private _resolve(entries: readonly VibeProviderEntry[], warnings: string[]): { providers: ResolvedProviderEntry[]; warnings: string[] } {
		const byId = new Map<string, VibeProviderEntry>(entries.map(e => [e.id, e]));

		// Resolve a FILE-entry `extends` chain (built-in extends is deferred to downstream wiring).
		const resolveFileExtends = (entry: VibeProviderEntry, stack: Set<string>): VibeProviderEntry => {
			const ext = entry.extends;
			if (!ext || isBuiltinProviderId(ext)) { return entry; }
			if (stack.has(entry.id)) { warnings.push(`Циклический extends на «${entry.id}» — оставлен как есть`); return entry; }
			const base = byId.get(ext);
			if (!base) { warnings.push(`extends: «${ext}» у «${entry.id}» не найден (ни built-in, ни в файле)`); const { extends: _drop, ...rest } = entry; return rest as VibeProviderEntry; }
			stack.add(entry.id);
			const resolvedBase = resolveFileExtends(base, stack);
			stack.delete(entry.id);
			return mergeProviderEntry(resolvedBase, entry);
		};

		const paramValues = this._settingsService.state.dynamicProviderParams ?? {};
		const providers: ResolvedProviderEntry[] = entries.map(entry => {
			// Значения параметров подставляются после слияния `extends`: клон наследует `params` основы и получает свои значения под своим id
			const applied = applyProviderParams(resolveFileExtends(entry, new Set<string>()), paramValues[entry.id]);
			const resolved = applied.entry;
			warnings.push(...applied.warnings);
			let kind: ResolvedProviderKind;
			let extendsBuiltin: string | undefined;
			// Ids from the shared seed set are lowercase-with-dashes (`openai`, `opencode-zen`) while
			// built-ins are camelCase — resolve to the canonical spelling so such an entry patches
			// the built-in instead of defining a twin next to it.
			const builtinBase = entry.extends ? builtinProviderIdOf(entry.extends) : undefined;
			const builtinSelf = builtinProviderIdOf(entry.id);
			if (builtinBase) {
				kind = 'extends-builtin';
				extendsBuiltin = builtinBase;
			} else if (builtinSelf) {
				kind = 'override';
			} else {
				kind = 'definition';
				if (!resolved.baseURL && !resolved.extends) {
					warnings.push(`«${entry.id}»: новый провайдер без baseURL — он не сможет отправлять запросы`);
				}
			}
			// An unreadable `auth` used to become bearer in silence — `"auth": "None"` looked written and did nothing.
			const auth = parseAuth(resolved.auth);
			if (auth === 'invalid') {
				warnings.push(`«${entry.id}»: auth ${JSON.stringify(resolved.auth)} не разобран — ключ уйдёт заголовком Authorization: Bearer; допустимо "bearer", "none" или { "type": "header" | "query", "name": … }`);
			}
			// The one combination the rule makes certain to fail: Google answers an API key sent as a Bearer with an OAuth error.
			const speaksGemini = resolved.protocol === 'gemini' || (resolved.models?.static ?? []).some(m => m.protocol === 'gemini');
			if (kind !== 'override' && resolved.auth !== undefined && auth !== 'invalid' && auth.type === 'bearer' && speaksGemini) {
				warnings.push(`«${entry.id}»: "auth": "bearer" на протоколе gemini — ключ уйдёт заголовком Authorization: Bearer, а Google на API-ключ так отвечает ошибкой OAuth; уберите auth, и ключ уйдёт родным x-goog-api-key`);
			}
			// A built-in patch keeps the built-in's own transport, so `auth` changes nothing there.
			if (kind !== 'override' && isKeyless(resolved) && (resolved.apiKeyEnv || resolved.apiKeyRef)) {
				warnings.push(`«${entry.id}»: "auth": "none" — ключ из ${resolved.apiKeyEnv ? 'apiKeyEnv' : 'apiKeyRef'} не отправляется; уберите его или auth`);
			}
			// Два источника ключа сразу оставляют один молча неиспользованным — назовём переменную и фактический источник
			const keyChoice = resolveProviderKey(this._keyCandidatesOf({ id: builtinSelf ?? entry.id, entry: resolved }));
			if (keyChoice.conflict && !isKeyless(resolved) && !usesGoogleAdc(resolved) && resolved.apiKeyEnv) {
				warnings.push(`«${entry.id}»: ${localize('vibeide.providers.keyConflict', "Ключ задан и переменной {0}, и в настройках IDE — используется {1}", resolved.apiKeyEnv, keySourceLabel(keyChoice.source))}`);
			}
			// Dropped aloud, as VibeIDEA does: sent as OpenAI's spelling, an unknown dialect would look like a dial that works.
			if (reasoningDialectOf(resolved.reasoningDialect) === 'invalid') {
				warnings.push(`«${entry.id}»: reasoningDialect ${JSON.stringify(resolved.reasoningDialect)} не разобран — рассуждение уйдёт как у OpenAI (reasoning_effort); допустимо "openrouter"`);
			}
			if (parseQuotaSpec(resolved.quota) === 'invalid') {
				warnings.push(`«${entry.id}»: quota не разобран (url только https, format — minimax-token-plan или zai-monitor) — остаток подписки не запрашивается`);
			}
			// A broken hour schedule is dropped whole and named: a price from half a schedule is wrong silently.
			for (const model of resolved.models?.static ?? []) {
				if (parseTimeOfDay(model.cost?.timeOfDay) === 'invalid' || parseTimeOfDay(model.costAfter?.timeOfDay) === 'invalid') {
					warnings.push(`«${entry.id}/${model.id}»: cost.timeOfDay не разобран (окна «ЧЧ:ММ-ЧЧ:ММ», дни mon…sun, offPeakFactor больше нуля) — цена считается по пиковой ставке`);
				}
			}
			return { id: builtinSelf ?? entry.id, kind, extendsBuiltin, entry: resolved, paramFields: applied.fields, paramsMissing: applied.missing };
		});

		return { providers, warnings };
	}

	private _setState(state: VibeDynamicProvidersState): void {
		this._state = state;
		const gen = ++this._reloadGen;
		this._reprobeTimer.clear();
		// Apply IMMEDIATELY with the file's static model list (no network) so the picker is populated at
		// once and built-in disables take effect without waiting — preserves Phase 1 behavior / no regress.
		this._buildAndApply(state.providers, undefined);
		this._onDidChange.fire();
		// Then enrich asynchronously: fetch <baseURL>/models for connected providers and re-apply with
		// the live catalog (models no longer have to be hardcoded in the file). Stale fetches are dropped.
		void this._enrichWithCatalog(state.providers, gen);
	}

	/** Откуда может взяться ключ провайдера — в том же порядке, что у пути отправки */
	private _keyCandidatesOf(p: Pick<ResolvedProviderEntry, 'id' | 'entry'>): ProviderKeyCandidates {
		return {
			guiKey: (this._settingsService.state.dynamicProviderApiKeys ?? {})[p.id],
			refKey: p.entry.apiKeyRef
				? this._settingsService.state.settingsOfProvider[apiKeySlotOfRef(p.entry.apiKeyRef)]?.apiKey
				: undefined,
			envFileKey: p.entry.apiKeyEnv ? this._envFileVars[p.entry.apiKeyEnv] : undefined,
			osEnvPresent: this._hasOsEnvKey(p),
		};
	}

	/** Browser-visible key for a dynamic provider: apiKeyRef (secure settings) → .vibe/.env. A key only
	 *  in an OS env var isn't visible to the renderer (PRODUCT invariant 12) — electron-main still
	 *  resolves apiKeyEnv from process.env at send time; here it just doesn't count for UI gating. */
	private _resolveBrowserKey(p: ResolvedProviderEntry): string | undefined {
		return resolveProviderKey(this._keyCandidatesOf(p)).key;
	}

	/** Which source the resolved key came from (same precedence as `_resolveBrowserKey`), for the card.
	 *  `'env'` covers both `.vibe/.env` (value visible to the renderer) and an OS env var whose
	 *  PRESENCE was reported by the desktop contribution (value stays in electron-main). */
	private _resolveKeySource(p: ResolvedProviderEntry): 'gui' | 'env' | 'ref' | 'none' {
		const source = resolveProviderKey(this._keyCandidatesOf(p)).source;
		return source === 'gui' ? 'gui' : source === 'ref' ? 'ref' : source === 'none' ? 'none' : 'env';
	}

	/** OS-environment key presence for a config provider: it declares `apiKeyEnv`, and the desktop
	 *  contribution confirmed that variable is set (same presence-only mechanism built-ins use — the
	 *  value never reaches the renderer; electron-main resolves it at send time). */
	private _hasOsEnvKey(p: Pick<ResolvedProviderEntry, 'id' | 'entry'>): boolean {
		return !!p.entry.apiKeyEnv && this._settingsService.getEnvApiKeyProviderIds().has(p.id);
	}

	getResolvedApiKey(providerId: string): string | undefined {
		const p = this._state.providers.find(candidate => candidate.id === providerId);
		return p ? this._resolveBrowserKey(p) : undefined;
	}

	getQuotaTargets(): QuotaTarget[] {
		const out: QuotaTarget[] = [];
		for (const p of this._state.providers) {
			if (p.entry.active === false) { continue; }
			const spec = parseQuotaSpec(p.entry.quota);
			if (!spec || spec === 'invalid') { continue; }
			const builtinId = p.kind === 'override' ? p.id : p.kind === 'extends-builtin' ? p.extendsBuiltin : undefined;
			const builtinKey = builtinId ? this._settingsService.state.settingsOfProvider[builtinId as ProviderName]?.apiKey?.trim() : undefined;
			const apiKey = this._resolveBrowserKey(p) || builtinKey || undefined;
			const apiKeyEnv = p.entry.apiKeyEnv || (builtinId ? (apiKeyEnvVarOfProvider as Record<string, string | undefined>)[builtinId] : undefined);
			if (!apiKey && !apiKeyEnv) { continue; }
			out.push({ providerId: p.id, displayName: p.entry.name || p.id, url: spec.url, format: spec.format, ...(apiKey ? { apiKey } : {}), ...(apiKeyEnv ? { apiKeyEnv } : {}) });
		}
		return out;
	}

	getModelRoutes(): ModelRoutes {
		return mergeModelRoutes([this._fileRoutes, normalizeModelRoutes(this._configurationService.getValue<unknown>(MODEL_ROUTES_SETTING))]);
	}

	getDiagnosticsTargets(): ProviderDiagnosticsTarget[] {
		const out: ProviderDiagnosticsTarget[] = [];
		for (const p of this._state.providers) {
			// Overrides only patch a built-in (the built-in is diagnosed under its own entry); skip them.
			if (p.kind === 'override') { continue; }
			if (p.entry.active === false) { continue; }
			// Провайдер на токене Google (Vertex) без введённого ключа и без параметров не проверить; проверка идёт при опросе каталога
			if (usesGoogleAdc(p.entry) || p.paramsMissing.length > 0) { continue; }
			const keySource = this._resolveKeySource(p);
			const hasOsEnv = !!p.entry.apiKeyEnv;
			const keyless = isKeyless(p.entry);
			const localAddress = isLocalAddress(p.entry.baseURL);
			// "Active" = key resolvable in the renderer OR an OS-env key resolved in main OR no key needed or required.
			if (keySource === 'none' && !hasOsEnv && !keyless && !localAddress) { continue; }
			const fetchSpec = p.entry.models?.fetch;
			// A keyless server is probed as it is asked at send time — with no key at all.
			const apiKey = keyless ? undefined : this._resolveBrowserKey(p);
			out.push({
				id: p.id,
				displayName: p.entry.name || p.id,
				baseURL: p.entry.baseURL,
				protocol: p.entry.protocol,
				keySource,
				...(keyless ? {} : { apiKeyEnv: p.entry.apiKeyEnv, apiKey }),
				...(p.entry.baseURL ? { catalogRequest: this._catalogRequestOf(p, apiKey) } : {}),
				modelsFetch: fetchSpec !== false,
				keyless,
				localWithoutKey: !keyless && !apiKey && localAddress,
			});
		}
		return out;
	}

	/**
	 * Fetch the live model catalog (<baseURL>/models) for every connected dynamic provider and
	 * re-apply the overlay so the picker shows catalog models instead of only the file's static list.
	 * Connected = a resolvable browser key, or a server declared keyless or on this machine, which is probed without one.
	 * Bails if a newer reload superseded this run.
	 */
	private async _enrichWithCatalog(providers: readonly ResolvedProviderEntry[], gen: number): Promise<void> {
		// `models.fetch: false` = static only, no probe. `true` / custom URL / omitted (default) → probe the
		// models endpoint to BOTH validate the key (401/403 = invalid) and fetch the live model list.
		const connected = providers.filter(p =>
			p.kind !== 'override' && p.entry.active !== false && !!p.entry.baseURL && p.paramsMissing.length === 0
			&& p.entry.models?.fetch !== false && (isKeyless(p.entry) || usesGoogleAdc(p.entry) || isLocalAddress(p.entry.baseURL) || !!this._resolveBrowserKey(p)));
		if (connected.length === 0) { return; }

		const validationByProvider = new Map<string, DynamicKeyValidation>();
		await Promise.all(connected.map(async p => { validationByProvider.set(p.id, await this._probe(p)); }));

		// A reload (file/.env change, workspace switch) since we started owns the overlay now — drop ours.
		if (gen !== this._reloadGen) { return; }
		// Cache so a later hide-toggle can re-apply without re-probing. Always re-apply (even on
		// all-invalid) so keyStatus flips pending → valid/invalid and a bad key's models leave the picker.
		this._lastValidation = validationByProvider;
		this._buildAndApply(providers, validationByProvider);
		this._scheduleReprobe(providers, gen, 0);
	}

	/** One probe of a provider's models endpoint — with its key, or with none for a keyless server */
	private async _probe(p: ResolvedProviderEntry): Promise<DynamicKeyValidation> {
		if (usesGoogleAdc(p.entry)) {
			// Токен Google берётся у главного процесса. Не вышло — учётные данные Google не настроены: это не сбой сети,
			// и повторять опрос каждые десять секунд незачем (поиск учётных данных дорог); карточка говорит, что сделать
			const token = await this._remoteCatalogService.getGoogleAccessToken();
			return token
				? this._remoteCatalogService.fetchDynamicWithStatus(this._catalogRequestOf(p, token))
				: { status: 'unauthorized', models: [] };
		}
		const apiKey = isKeyless(p.entry) ? undefined : this._resolveBrowserKey(p);
		return this._remoteCatalogService.fetchDynamicWithStatus(this._catalogRequestOf(p, apiKey));
	}

	/** The catalogue request of a provider with a base URL — asked the way its chat is asked */
	private _catalogRequestOf(p: ResolvedProviderEntry, apiKey: string | undefined): VibeCatalogRequest {
		const fetchSpec = p.entry.models?.fetch;
		const { baseURL, protocol, auth, headers, query } = p.entry;
		return catalogRequestOf({ baseURL: baseURL!, protocol, auth, headers, query, modelsUrl: typeof fetchSpec === 'string' ? fetchSpec : undefined }, apiKey);
	}

	/**
	 * Ask again, later, the providers whose probe found no server
	 * Only `error` is repeated: a 401/403 cannot change until the key or the file does, and both trigger a reload
	 * Пауза растёт с каждым пустым кругом (`reprobeDelayMs`) и сбрасывается новой загрузкой файлов, ключа или адреса
	 */
	private _scheduleReprobe(providers: readonly ResolvedProviderEntry[], gen: number, attempt: number): void {
		const unreachable = providers.filter(p => this._lastValidation?.get(p.id)?.status === 'error');
		// A disposed MutableDisposable ignores a new value, so a timer armed after disposal would never be cleared.
		if (unreachable.length === 0 || this._store.isDisposed) {
			this._reprobeTimer.clear();
			return;
		}
		const handle = setTimeout(async () => {
			const answers = await Promise.all(unreachable.map(async p => [p.id, await this._probe(p)] as const));
			if (gen !== this._reloadGen || !this._lastValidation) { return; }
			const merged = new Map(this._lastValidation);
			for (const [id, answer] of answers) { merged.set(id, answer); }
			this._lastValidation = merged;
			// The overlay is rebuilt only when a server answered: an unchanged `error` would re-render the picker for nothing.
			if (answers.some(([, answer]) => answer.status !== 'error')) {
				this._buildAndApply(providers, merged);
			}
			// Ответил хоть один — дальше снова часто, на случай следующего; молчат все — пауза растёт
			const answered = answers.some(([, answer]) => answer.status !== 'error');
			this._scheduleReprobe(providers, gen, answered ? 0 : attempt + 1);
		}, reprobeDelayMs(attempt));
		this._reprobeTimer.value = toDisposable(() => clearTimeout(handle));
	}

	/**
	 * Build the settings overlay (built-in disable-toggles + dynamic transport + selectable models) and
	 * push it to the settings service. Only `override` entries (id matches a built-in) affect built-in
	 * lists; `active:false` on the provider disables it whole, otherwise each model with `active:false`
	 * is hidden. When `catalogByProvider` carries a provider's models, those are the selectable set (file
	 * `static` of the same id overlays caps); otherwise the file's static list is used.
	 */
	private _buildAndApply(providers: readonly ResolvedProviderEntry[], validationByProvider: ReadonlyMap<string, DynamicKeyValidation> | undefined): void {
		const disabledProviders = new Set<string>();
		const disabledModels = new Map<string, ReadonlySet<string>>();
		const dynamicModelOptions: ModelOption[] = [];
		// Registry descriptors: each active dynamic provider is registered as openai-compatible so its
		// models resolve caps through the SAME name-recognition as built-ins (no per-model caps here).
		const descriptors: ExternalProviderDescriptor[] = [];
		const transportConfigs: Record<string, DynProviderTransportConfig> = {};
		const builtinWireHints: Record<string, BuiltinWireHints> = {};
		const builtinLocality: Record<string, boolean> = {};
		const builtinInteractiveOnly: Record<string, true> = {};
		const builtinModelPatches: Record<string, Record<string, BuiltinModelPatch>> = {};
		const builtinStaticModels: Record<string, { id: string; name?: string }[]> = {};
		const dynamicProviderSettings: Record<string, DynamicProviderSeed> = {};

		// First pass: built-in patches (disable toggles) are order-independent; collect the active
		// dynamic providers to sort before they contribute selectable models.
		const activeDynamic: ResolvedProviderEntry[] = [];
		for (const p of providers) {
			if (p.kind === 'override') {
				// Patch of a built-in: active:false disables it; otherwise hide its active:false models.
				if (p.entry.active === false) { disabledProviders.add(p.id); continue; }
				const off = (p.entry.models?.static ?? []).filter(m => m.active === false).map(m => m.id);
				if (off.length > 0) { disabledModels.set(p.id, new Set(off)); }
				// Models the vendor's catalogue does not list (a subscription-only preview) become selectable from the file
				const on = (p.entry.models?.static ?? []).filter(m => m.active !== false).map(m => ({ id: m.id, ...(m.name ? { name: m.name } : {}) }));
				if (on.length > 0) { builtinStaticModels[p.id] = on; }
				// A built-in whose endpoint is a local proxy to a cloud model is told so by the file, not guessed by the address
				if (typeof p.entry.runsLocally === 'boolean') { builtinLocality[p.id] = p.entry.runsLocally; }
				// Тариф встроенного провайдера объявлен файлом: автоматический трафик запрещён так же, как у файлового
				if (p.entry.interactiveOnly === true) { builtinInteractiveOnly[p.id] = true; }
				// The file's wire declarations reach the built-in too — a declaration is a contract, not a hint
				// (the set's openai.jsonc puts GPT-6 on Responses; before, only a provider DEFINED in a file read it).
				const modelProtocols = modelProtocolsOf(p.entry.models?.static);
				// The vendor's price and the cache lifetime of its models reach the built-in too; behaviour stays the built-in's
				const modelPatches = builtinModelPatchesOf(p.entry.models?.static);
				if (modelPatches) { builtinModelPatches[p.id] = modelPatches; }
				if (modelProtocols || p.entry.promptCacheKey === true || modelPatches) {
					builtinWireHints[p.id] = {
						...(modelProtocols ? { modelProtocols } : {}),
						...(p.entry.promptCacheKey === true ? { promptCacheKey: true } : {}),
						...(modelPatches ? { modelPatches } : {}),
					};
				}
				continue;
			}
			// definition / extends-builtin: a NEW selectable provider.
			if (p.entry.active === false) { continue; }
			activeDynamic.push(p);
		}

		// Sort by `order` (then name) so the picker reflects the user's intended provider order.
		activeDynamic.sort(compareDynamicProviders);

		for (const p of activeDynamic) {
			const resolvedKey = this._resolveBrowserKey(p);
			const keyless = isKeyless(p.entry);
			// Токен Google (Vertex): вводить нечего, а решает ответ каталога на запрос с токеном — как у сервера без ключа
			const googleAdc = usesGoogleAdc(p.entry);
			const unconfigured = p.paramsMissing.length > 0;
			const localAddress = isLocalAddress(p.entry.baseURL);

			// Register this provider as openai-compatible; file `static` caps become per-model overrides on
			// the recognized baseline (vision/reasoning/tool-format come from the knowledge base by name).
			const modelCapOverrides: { [id: string]: Partial<VibeideStaticModelInfo> } = {};
			for (const m of (p.entry.models?.static ?? [])) { modelCapOverrides[m.id] = modelEntryToCaps(m); }
			const reasoningDialect = reasoningDialectOf(p.entry.reasoningDialect);
			const vendor = vendorOfProvider(p.id, p.entry.baseURL);
			descriptors.push({
				id: p.id, source: 'file',
				...(Object.keys(modelCapOverrides).length ? { modelCapOverrides } : {}),
				...(reasoningDialect && reasoningDialect !== 'invalid' ? { reasoningDialect } : {}),
				...(vendor ? { vendor } : {}),
			});

			// Transport overlay — built regardless of UI key (apiKeyEnv may resolve in main at send time),
			// only needs a baseURL. extends-builtin without baseURL inherits downstream (follow-up).
			// Провайдеру без обязательных параметров транспорт не строится: адрес с невыполненной скобкой `{region}` — не адрес
			if (p.entry.baseURL && !unconfigured) {
				transportConfigs[p.id] = dynamicTransportConfigOf({ ...p.entry, baseURL: p.entry.baseURL }, resolvedKey, modelCapOverrides);
			}

			const keySource = this._resolveKeySource(p);
			const label = p.entry.name || p.id;
			const hiddenOverrides = (this._settingsService.state.dynamicModelHidden ?? {})[p.id];
			// Свои модели человека (кнопка «Добавить модель»): каталог вендора и `static` файла их не знают
			const ownModels = (this._settingsService.state.dynamicCustomModels ?? {})[p.id] ?? [];

			const validation = validationByProvider?.get(p.id);
			const hasOsEnvKey = this._hasOsEnvKey(p);
			const gate = dynamicKeyGate({
				keyless: keyless || googleAdc,
				localAddress,
				hasBrowserKey: !!resolvedKey,
				hasOsEnvKey,
				staticOnly: p.entry.models?.fetch === false,
				validation,
			});
			// Без обязательных параметров провайдер не настроен, как без ключа: моделей нет, пока поля не заполнены
			const { keyStatus, offer } = unconfigured ? { keyStatus: 'none' as const, offer: 'none' as const } : gate;
			const rows = buildDynamicModelRows({
				providerId: p.id,
				label,
				offer,
				staticModels: p.entry.models?.static ?? [],
				catalog: validation?.models,
				ownModels,
				hiddenByModel: hiddenOverrides,
			});
			const seedModels = rows.models;
			dynamicModelOptions.push(...rows.options);

			// First-class seed for the Settings UI. `apiKey` = the UI-typed key only (editable field value).
			// `_didFillInProviderSettings` is true only when models are actually offered (valid / static).
			const uiKey = (this._settingsService.state.dynamicProviderApiKeys ?? {})[p.id] ?? '';
			dynamicProviderSettings[p.id] = {
				apiKey: uiKey,
				endpoint: p.entry.baseURL ?? '',
				...(p.entry.headers ? { headersJSON: JSON.stringify(p.entry.headers) } : {}),
				models: seedModels,
				_didFillInProviderSettings: keyStatus === 'valid' || keyStatus === 'unverified',
				keyStatus,
				keySource,
				runsLocally: runsLocallyOf(p.entry),
				...(p.entry.interactiveOnly === true ? { interactiveOnly: true as const } : {}),
				title: label,
				...(p.paramFields.length > 0 ? { paramFields: p.paramFields } : {}),
				...(unconfigured ? { paramsMissing: p.paramsMissing } : {}),
				// The card says what the status is about: a server that takes no key, or one on this machine asked without a key
				...(googleAdc ? { googleAdc: true as const } : keyless ? { keyless: true } : !resolvedKey && !hasOsEnvKey && localAddress ? { localWithoutKey: true } : {}),
			};
		}
		// Register all active dynamic providers in the unified caps registry (replace-all each apply).
		setExternalProviders(descriptors);
		setBuiltinModelPatches(builtinModelPatches);
		const hasTransport = Object.keys(transportConfigs).length > 0;
		const hasWireHints = Object.keys(builtinWireHints).length > 0;
		const hasLocality = Object.keys(builtinLocality).length > 0;
		const hasInteractiveOnly = Object.keys(builtinInteractiveOnly).length > 0;
		const hasSeed = Object.keys(dynamicProviderSettings).length > 0;
		const hasBuiltinStatic = Object.keys(builtinStaticModels).length > 0;
		const overrides: VibeProviderActiveOverrides | undefined =
			(disabledProviders.size > 0 || disabledModels.size > 0 || dynamicModelOptions.length > 0 || hasTransport || hasWireHints || hasLocality || hasInteractiveOnly || hasSeed || hasBuiltinStatic)
				? { disabledProviders, disabledModels, dynamicModelOptions, ...(hasTransport ? { transportConfigs } : {}), ...(hasWireHints ? { builtinWireHints } : {}), ...(hasLocality ? { builtinLocality } : {}), ...(hasInteractiveOnly ? { builtinInteractiveOnly } : {}), ...(hasSeed ? { dynamicProviderSettings } : {}), ...(hasBuiltinStatic ? { builtinStaticModels } : {}) }
				: undefined;
		this._settingsService.applyProviderActiveOverrides(overrides);
	}
}

// Eager: must run at startup so disabled built-ins are hidden from the model picker immediately.
registerSingleton(IVibeDynamicProvidersService, VibeDynamicProvidersService, InstantiationType.Eager);

/**
 * Force the service to instantiate after restore. A bare Eager singleton with no consumers wasn't
 * being created at startup (observed: the model picker never received the dynamic providers until
 * the diagnostic command did an explicit accessor.get + reload). Injecting it here at AfterRestored —
 * workspace folders ready — guarantees the initial reload() + overlay injection happen on launch.
 */
class VibeDynamicProvidersStartupContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.vibeDynamicProvidersStartup';
	constructor(@IVibeDynamicProvidersService dynProviders: IVibeDynamicProvidersService) {
		super();
		void dynProviders; // injection alone forces instantiation (and the service's initial reload)
	}
}
registerWorkbenchContribution2(VibeDynamicProvidersStartupContribution.ID, VibeDynamicProvidersStartupContribution, WorkbenchPhase.AfterRestored);
