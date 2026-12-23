/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Desktop implementation of `ILLMMessageService` (contract lives in
 * `../common/sendLLMMessageService.ts`).
 *
 * The send path to every LLM provider runs in the main process; this class is the renderer-side
 * client of `vibeide-channel-llmMessage`. It uses the raw `IChannel` rather than `ProxyChannel`
 * because it needs `channel.listen` for the streaming callbacks (onText / onFinalMessage / onError)
 * that main pushes while a completion is in flight.
 *
 * Sits in `electron-browser/` because `IMainProcessService` is banned in `common/**` and
 * `browser/**`. Loaded from `vs/workbench/workbench.desktop.main.ts` — a browser-layer module
 * cannot import electron-browser.
 *
 * Open this file side by side with `electron-main/sendLLMMessageChannel.ts` — the other end.
 */

import { vibeLog } from '../common/vibeLog.js';
import { sanitizeLlmErrorForLog } from '../common/llmErrorSanitize.js';
import { EventLLMMessageOnTextParams, EventLLMMessageOnErrorParams, EventLLMMessageOnFinalMessageParams, ServiceSendLLMMessageParams, MainSendLLMMessageParams, MainLLMMessageAbortParams, ServiceModelListParams, EventModelListOnSuccessParams, EventModelListOnErrorParams, MainModelListParams, OllamaModelResponse, OpenaiCompatibleModelResponse, LLMChatMessage, AnthropicLLMChatMessage, OpenAILLMChatMessage, } from '../common/sendLLMMessageTypes.js';
import { IVibeTokenBudgetService } from '../common/vibeTokenBudgetService.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { estimatePromptTokens, PromptShape, shapeOfPrompt } from '../common/imageTokenCost.js';
import { IVibeImageCostService } from '../browser/vibeImageCostService.js';
import { IVibeideSettingsService } from '../common/vibeideSettingsService.js';
import { IMCPService } from '../common/mcpService.js';
import { ISecretDetectionService } from '../common/secretDetectionService.js';
import type { SecretMatch } from '../common/secretDetection.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { localize } from '../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { CODE_MODE_SETTING_ENABLED } from '../common/codeMode/codeMode.js';
import { TOOL_SEARCH_SETTING, TOOL_SEARCH_THRESHOLD_CHARS_SETTING, toolSearchModeOf, toolSearchThresholdCharsOf } from '../common/toolSearchConfiguration.js';
import { NormalizeCounterKey } from '../common/xmlToolNormalize.js';
import type { LlmSendTraceEvent } from '../common/llmSendTrace.js';
import type { ProxyTlsMainSnapshot, ProxyTlsProbeRequest, ProxyTlsProbeResult } from '../common/proxyTlsDiagnostics.js';
import { ILLMMessageService, TransportDiagnostics } from '../common/sendLLMMessageService.js';
import { withBuiltinWireHints } from '../common/builtinWireHints.js';
import { CLAUDE_THINKING_DISPLAY_SETTING, claudeThinkingDisplayOf } from '../common/wireReasoning.js';
import { MAX_DISABLE_RULE_BUTTONS, SECRET_DISABLED_RULES_SETTING, SecretNoticeLedger, withRuleDisabled, withRuleEnabled } from '../common/secretNotice.js';

/** Chat messages carry `content` (Anthropic and OpenAI shapes; Gemini's history uses the Anthropic one). */
function isContentMessage(msg: LLMChatMessage): msg is AnthropicLLMChatMessage | OpenAILLMChatMessage {
	return Object.hasOwn(msg, 'content');
}

// open this file side by side with llmMessageChannel
export class LLMMessageService extends Disposable implements ILLMMessageService {

	readonly _serviceBrand: undefined;
	private readonly channel: IChannel; // LLMMessageChannel

	// sendLLMMessage
	private readonly llmMessageHooks: {
		onText: { [eventId: string]: ((params: EventLLMMessageOnTextParams) => void) };
		onFinalMessage: { [eventId: string]: ((params: EventLLMMessageOnFinalMessageParams) => void) };
		onError: { [eventId: string]: ((params: EventLLMMessageOnErrorParams) => void) };
		onAbort: { [eventId: string]: (() => void) };
	} = {
			onText: {},
			onFinalMessage: {},
			onError: {},
			onAbort: {}, // NOT sent over the channel, result is instant when we call .abort()
		};

	/** Which rules the «hidden from the message» notice has already named, per agent turn */
	private readonly secretNoticeLedger = new SecretNoticeLedger();

	// list hooks
	private readonly listHooks: {
		ollama: {
			success: { [eventId: string]: ((params: EventModelListOnSuccessParams<OllamaModelResponse>) => void) };
			error: { [eventId: string]: ((params: EventModelListOnErrorParams<OllamaModelResponse>) => void) };
		};
		openAICompat: {
			success: { [eventId: string]: ((params: EventModelListOnSuccessParams<OpenaiCompatibleModelResponse>) => void) };
			error: { [eventId: string]: ((params: EventModelListOnErrorParams<OpenaiCompatibleModelResponse>) => void) };
		};
	} = {
			ollama: {
				success: {},
				error: {},
			},
			openAICompat: {
				success: {},
				error: {},
			}
		};

	constructor(
		@IMainProcessService private readonly mainProcessService: IMainProcessService, // used as a renderer (only usable on client side)
		@IVibeideSettingsService private readonly vibeideSettingsService: IVibeideSettingsService,
		@INotificationService private readonly notificationService: INotificationService,
		@IMCPService private readonly mcpService: IMCPService,
		@ISecretDetectionService private readonly secretDetectionService: ISecretDetectionService,
		@IVibeTokenBudgetService private readonly tokenBudgetService: IVibeTokenBudgetService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IVibeImageCostService private readonly imageCostService: IVibeImageCostService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();

		// const service = ProxyChannel.toService<LLMMessageChannel>(mainProcessService.getChannel('vibe-channel-sendLLMMessage')); // lets you call it like a service
		// see llmMessageChannel.ts
		this.channel = this.mainProcessService.getChannel('vibeide-channel-llmMessage');

		// .listen sets up an IPC channel and takes a few ms, so we set up listeners immediately and add hooks to them instead
		// llm
		this._register((this.channel.listen('onText_sendLLMMessage') satisfies Event<EventLLMMessageOnTextParams>)(e => {
			this.llmMessageHooks.onText[e.requestId]?.(e);
		}));
		this._register((this.channel.listen('onFinalMessage_sendLLMMessage') satisfies Event<EventLLMMessageOnFinalMessageParams>)(e => {
			this.llmMessageHooks.onFinalMessage[e.requestId]?.(e);
			this._clearChannelHooks(e.requestId);
		}));
		this._register((this.channel.listen('onError_sendLLMMessage') satisfies Event<EventLLMMessageOnErrorParams>)(e => {
			this.llmMessageHooks.onError[e.requestId]?.(e);
			this._clearChannelHooks(e.requestId);
			// Mask secrets, then strip the echoed request body. AI SDK errors embed the FULL
			// prompt under requestBodyValues/messages; logging it verbatim leaks file contents
			// and non-pattern secrets and bloats the log (crash-report 2026-05-30). Pattern-secret
			// redaction stays; the bulk prompt payload is omitted.
			const config = this.secretDetectionService.getConfig();
			const errObj = config.enabled ? this.secretDetectionService.redactSecretsInObject(e).redacted : e;
			vibeLog.error('sendLLMMessage', 'Error in LLMMessageService:', sanitizeLlmErrorForLog(errObj));
		}));
		// .list()
		this._register((this.channel.listen('onSuccess_list_ollama') satisfies Event<EventModelListOnSuccessParams<OllamaModelResponse>>)(e => {
			this.listHooks.ollama.success[e.requestId]?.(e);
		}));
		this._register((this.channel.listen('onError_list_ollama') satisfies Event<EventModelListOnErrorParams<OllamaModelResponse>>)(e => {
			this.listHooks.ollama.error[e.requestId]?.(e);
		}));
		this._register((this.channel.listen('onSuccess_list_openAICompatible') satisfies Event<EventModelListOnSuccessParams<OpenaiCompatibleModelResponse>>)(e => {
			this.listHooks.openAICompat.success[e.requestId]?.(e);
		}));
		this._register((this.channel.listen('onError_list_openAICompatible') satisfies Event<EventModelListOnErrorParams<OpenaiCompatibleModelResponse>>)(e => {
			this.listHooks.openAICompat.error[e.requestId]?.(e);
		}));

	}

	resetProviderClients(): Promise<void> {
		return this.channel.call('resetProviderClients');
	}

	getTransportDiagnostics(): Promise<TransportDiagnostics> {
		return this.channel.call('getTransportDiagnostics');
	}

	getNormalizeCounters(): Promise<Readonly<Record<NormalizeCounterKey, number>>> {
		return this.channel.call('getNormalizeCounters');
	}

	resetNormalizeCounters(): Promise<void> {
		return this.channel.call('resetNormalizeCounters');
	}

	getNormalizeCountersByModel(): Promise<Readonly<Record<string, Readonly<Record<NormalizeCounterKey, number>>>>> {
		return this.channel.call('getNormalizeCountersByModel');
	}

	getSendTrace(): Promise<readonly LlmSendTraceEvent[]> {
		return this.channel.call('getSendTrace');
	}

	clearSendTrace(): Promise<void> {
		return this.channel.call('clearSendTrace');
	}

	getProxyTlsDiagnostics(): Promise<ProxyTlsMainSnapshot> {
		return this.channel.call('getProxyTlsDiagnostics');
	}

	probeProxyTls(params: ProxyTlsProbeRequest): Promise<ProxyTlsProbeResult> {
		return this.channel.call('probeProxyTls', params);
	}

	/**
	 * Tells the user what was hidden from the model's message
	 * A rule is named once per scope (an agent turn), and its notice carries a button that switches the rule off in place
	 */
	private _notifySecretsRedacted(scope: string | undefined, matches: readonly SecretMatch[]): void {
		const found = new Map<string, { name: string; count: number }>();
		for (const { pattern } of matches) {
			const entry = found.get(pattern.id) ?? { name: pattern.name, count: 0 };
			entry.count++;
			found.set(pattern.id, entry);
		}
		const fresh = new Set(this.secretNoticeLedger.claim(scope, [...found.keys()]));
		const rules = [...found].filter(([id]) => fresh.has(id)).map(([id, info]) => ({ id, ...info }));
		if (rules.length === 0) {
			return;
		}

		const disableRuleActions = rules.slice(0, MAX_DISABLE_RULE_BUTTONS).map(({ id }) => ({
			id: `vibeide.secrets.disableRule.${id}`,
			enabled: true,
			label: localize('vibeide.secrets.redactedFromMessage.disable', 'Выключить правило «{0}»', id),
			tooltip: '',
			class: undefined,
			run: () => { void this._setSecretRuleDisabled(id, true); },
		}));
		this.notificationService.notify({
			severity: Severity.Warning,
			message: localize(
				'vibeide.secrets.redactedFromMessage',
				'Из сообщения модели скрыто похожее на секрет: {0}. Модель увидит вместо этого подстановку — если это не секрет, ответ может оказаться неверным. Правило: {1}.',
				rules.map(r => `${r.name} (${r.count})`).join(', '), rules.map(r => r.id).join(', ')),
			actions: {
				primary: [...disableRuleActions, {
					id: 'vibeide.secrets.openSettings',
					enabled: true,
					label: localize('vibeide.secrets.redactedFromMessage.settings', 'Настройки'),
					tooltip: '',
					class: undefined,
					run: () => { void this.commandService.executeCommand('workbench.action.openSettings', SECRET_DISABLED_RULES_SETTING); },
				}],
			},
		});
	}

	/**
	 * Writes the rule into the user's list of switched-off rules, or takes it out
	 * Switching off answers with a confirmation that carries the way back
	 */
	private async _setSecretRuleDisabled(ruleId: string, disabled: boolean): Promise<void> {
		try {
			const stored = this.configurationService.getValue<unknown>(SECRET_DISABLED_RULES_SETTING);
			const current = Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
			const next = disabled ? withRuleDisabled(current, ruleId) : withRuleEnabled(current, ruleId);
			await this.configurationService.updateValue(SECRET_DISABLED_RULES_SETTING, next, ConfigurationTarget.USER);
		} catch (error) {
			vibeLog.warn('sendLLMMessage', `[SecretDetection] Could not update ${SECRET_DISABLED_RULES_SETTING}:`, error);
			this.notificationService.warn(localize('vibeide.secrets.disableRule.failed', 'Не удалось записать настройку «{0}». Правило «{1}» можно внести в неё вручную.', SECRET_DISABLED_RULES_SETTING, ruleId));
			return;
		}
		if (!disabled) {
			this.notificationService.info(localize('vibeide.secrets.enableRule.done', 'Правило «{0}» снова включено.', ruleId));
			return;
		}
		this.notificationService.notify({
			severity: Severity.Info,
			message: localize('vibeide.secrets.disableRule.done', 'Правило «{0}» выключено: такие места больше не скрываются из сообщений модели. Список выключенных правил — настройка «{1}».', ruleId, SECRET_DISABLED_RULES_SETTING),
			actions: {
				primary: [{
					id: 'vibeide.secrets.enableRule',
					enabled: true,
					label: localize('vibeide.secrets.disableRule.undo', 'Вернуть'),
					tooltip: '',
					class: undefined,
					run: () => { void this._setSecretRuleDisabled(ruleId, false); },
				}],
			},
		});
	}

	sendLLMMessage(params: ServiceSendLLMMessageParams) {
		// `extraBody` is taken out by name: left in `proxyParams` it would travel to the main process as a
		// top-level field nobody reads, instead of inside `runtimeOptions` where the adapter merges it.
		const { onText, onFinalMessage, onError, onAbort, modelSelection, forceToolUse, sdkMaxRetries, excludeFromSessionBudget, secretNoticeScope, extraBody, promptCacheKey, previousResponseId, servedModel, toolSearchLoadedToolNames, ...proxyParams } = params;

		// VibeIDE: Enforce session token budget before sending. Subagent sends opt out — they have
		// their own quota, and the session gate must not block a role on the main-agent limit.
		if (!excludeFromSessionBudget) {
			try {
				this.tokenBudgetService.checkBudget();
			} catch (budgetError) {
				onError({ message: (budgetError as Error).message, fullError: budgetError });
				return null;
			}
		}

		// throw an error if no model/provider selected (this should usually never be reached, the UI should check this first, but might happen in cases like Apply where we haven't built much UI/checks yet, good practice to have check logic on backend)
		if (modelSelection === null) {
			const message = `Please add a provider in VibeIDE Settings.`;
			onError({ message, fullError: null });
			return null;
		}

		if (params.messagesType === 'chatMessages' && (params.messages?.length ?? 0) === 0) {
			const message = `No messages detected.`;
			onError({ message, fullError: null });
			return null;
		}

		// Detect and redact secrets before sending
		const config = this.secretDetectionService.getConfig();
		if (config.enabled && params.messagesType === 'chatMessages' && params.messages) {
			const totalMatches: SecretMatch[] = [];
			let hasAnySecrets = false;

			// Scan all messages for secrets
			for (const msg of params.messages) {
				// Handle different message types
				if (isContentMessage(msg)) {
					// AnthropicLLMChatMessage or OpenAILLMChatMessage
					if (typeof msg.content === 'string') {
						const detection = this.secretDetectionService.detectSecrets(msg.content);
						if (detection.hasSecrets) {
							hasAnySecrets = true;
							totalMatches.push(...detection.matches);
							// Redact the message content
							msg.content = detection.redactedText;
						}
					} else if (Array.isArray(msg.content)) {
						// Handle array content (e.g., OpenAI format with images)
						for (const part of msg.content) {
							if (Object.hasOwn(part, 'type') && (part as { type?: string }).type === 'text' && Object.hasOwn(part, 'text')) {
								const textPart = part as { type: 'text'; text: string };
								if (typeof textPart.text === 'string') {
									const detection = this.secretDetectionService.detectSecrets(textPart.text);
									if (detection.hasSecrets) {
										hasAnySecrets = true;
										totalMatches.push(...detection.matches);
										textPart.text = detection.redactedText;
									}
								}
							}
						}
					}
				}
			}

			// Log secret detection result (trace) for verification that paths are not falsely redacted as AWS Secret Key
			const countByType = new Map<string, number>();
			for (const match of totalMatches) {
				const name = match.pattern.name;
				countByType.set(name, (countByType.get(name) || 0) + 1);
			}
			const typesList = Array.from(countByType.entries())
				.map(([name, count]) => `${name}=${count}`)
				.join(', ');
			vibeLog.trace('sendLLMMessage', '[SecretDetection] Chat messages scanned.', hasAnySecrets ? `Redacted: ${typesList}` : 'No secrets detected (paths in system message are not redacted).');

			// Show warning if secrets detected
			if (hasAnySecrets) {
				const typesListForUser = Array.from(countByType.entries())
					.map(([name, count]) => `${name} (${count})`)
					.join(', ');
				// Идентификаторы правил, а не только имена: имя объясняет, что сработало, а в настройку
				// вписывают идентификатор. Без него человеку нечего выключать (жалоба 20.09.2026).
				const ruleIdsForUser = Array.from(new Set(totalMatches.map(m => m.pattern.id))).join(', ');

				if (config.mode === 'block') {
					// Строгий режим: отправки не будет. Правило названо идентификатором по той же причине,
					// что и ниже, — иначе выключить его человеку нечем. Текст по-русски: это сообщение
					// пользователю, а не запись в журнал.
					this.notificationService.warn(
						localize('vibeide.secrets.blocked', 'Похоже на секрет: {0}. Сообщение не отправлено. Держите ключи в переменных окружения или хранилище, а не в тексте чата. Если это не секрет — правило {1} выключается настройкой «vibeide.secretDetection.disabledPatternIds».', typesListForUser, ruleIdsForUser)
					);
					onError({
						message: localize('vibeide.secrets.blockedError', 'Сообщение не отправлено: похоже на секрет ({0}). Уберите его из текста или выключите правило {1}.', typesListForUser, ruleIdsForUser),
						fullError: null,
					});
					return null;
				} else {
					// Режим замены больше не молчит.
					//
					// Молчание здесь и есть та самая третья дорога, которой быть не должно: подменённый
					// кусок уходит модели, модель принимает его за текст задачи и записывает подстановку
					// в файл. Живой прогон 20.09.2026: человек попросил строку
					// `distributionUrl=https://…/2fd4e1c6…/gradle.zip`, а на диск легло
					// `…/[[REDACTED:Generic Token]]/gradle.zip`, и ни одного слова об этом сказано не было.
					// Предохранитель тут не спасает: в файле уже не секрет, а подстановка, и проверка хода
					// не находит ничего.
					//
					// Поэтому: сказать, что скрыто и каким правилом, и дать дорогу «выключить правило».
					// Правило называется один раз за ход агента: цикл шлёт историю целиком на каждом шаге,
					// и секрет из неё находился бы снова и снова.
					this._notifySecretsRedacted(secretNoticeScope, totalMatches);
				}
			}
		}

		const { settingsOfProvider, } = this.vibeideSettingsService.state;

		const mcpTools = this.mcpService.getMCPTools();

		let approxInputTokens = 1000;
		// Shape of what we are about to send, kept for two purposes: a truthful estimate now, and the
		// anchor the next response is measured against.
		let promptShape: PromptShape | undefined;
		if (proxyParams.messagesType === 'chatMessages' && proxyParams.messages) {
			try {
				// Measured by structure, not by `JSON.stringify().length`: that counted a base64
				// screenshot as prose and read one image as tens of thousands of tokens.
				//
				// Counted on what WE assembled, while the provider prices what the adapter finally
				// sent — the two differ by whatever the transport adds or drops. That drift is why the
				// learned price is banded: a measurement outside plausible bounds is thrown away rather
				// than blamed on the image.
				promptShape = shapeOfPrompt(proxyParams.messages as readonly unknown[]);
				const sysExtra = (proxyParams.separateSystemMessage?.length ?? 0);
				const imageTokens = this.imageCostService.costFor(modelSelection.providerName, modelSelection.modelName);
				approxInputTokens = Math.max(200, estimatePromptTokens(promptShape, imageTokens) + Math.ceil(sysExtra / 4));
			} catch {
				approxInputTokens = 2000;
			}
		} else if (proxyParams.messagesType === 'FIMMessage') {
			const m = proxyParams.messages;
			approxInputTokens = Math.max(200, Math.ceil((m.prefix.length + m.suffix.length) / 4));
		}

		// add state for request id
		const requestId = generateUuid();
		this.llmMessageHooks.onText[requestId] = onText;
		this.llmMessageHooks.onFinalMessage[requestId] = (p) => {
			// Prefer real provider usage when available (AI SDK exposes promptTokens /
			// completionTokens via `finish` parts). Fall back to length/4 heuristic
			// when usage is missing (early-timeout, non-AI-SDK paths).
			const realIn = p.usage?.promptTokens;
			const realOut = p.usage?.completionTokens;
			const inForBudget = typeof realIn === 'number' && realIn > 0 ? realIn : approxInputTokens;
			let outForBudget: number;
			if (typeof realOut === 'number' && realOut > 0) {
				outForBudget = realOut;
			} else {
				const outChars = (p.fullText?.length ?? 0) + (p.fullReasoning?.length ?? 0);
				outForBudget = Math.max(1, Math.ceil(outChars / 4));
			}
			if (!excludeFromSessionBudget) {
				this.tokenBudgetService.recordUsage(inForBudget, outForBudget, p.usage?.cachedInputTokens);
			}
			// Learn the price of an image from what the provider actually charged. Only real usage
			// teaches anything: our own estimate compared against itself would just confirm itself.
			if (typeof realIn === 'number' && realIn > 0 && promptShape) {
				this.imageCostService.observe(modelSelection.providerName, modelSelection.modelName, {
					promptTokens: realIn,
					textTokens: Math.ceil(promptShape.textChars / 4),
					images: promptShape.images,
				});
			}
			onFinalMessage(p);
		};
		this.llmMessageHooks.onError[requestId] = onError;
		this.llmMessageHooks.onAbort[requestId] = onAbort; // used internally only

		// Pull tunable timeouts from VS Code config (registered in vibeideGlobalSettingsConfiguration).
		// Reading per-call is cheap and lets users change the values without restart.
		// Backward-compat: if user has legacy `assumeNativeTools=false` and hasn't
		// touched the new `toolFallbackMode`, synthesize `'xml'` so existing
		// settings keep working. New setting wins if both are set.
		const newMode = this.configurationService.getValue<'auto' | 'native' | 'xml' | undefined>('vibeide.llm.toolFallbackMode');
		const oldAssumeNative = this.configurationService.getValue<boolean | undefined>('vibeide.llm.assumeNativeTools');
		const toolFallbackMode: 'auto' | 'native' | 'xml' = (() => {
			if (newMode === 'native' || newMode === 'xml') { return newMode; }
			// newMode is 'auto' or undefined → check legacy boolean for backward compat
			if (oldAssumeNative === false) { return 'xml'; }
			return 'auto';
		})();
		const runtimeOptions = {
			timeoutMs: {
				local: this.configurationService.getValue<number>('vibeide.llm.timeoutMs.local'),
				cloud: this.configurationService.getValue<number>('vibeide.llm.timeoutMs.cloud'),
				aggregator: this.configurationService.getValue<number>('vibeide.llm.timeoutMs.aggregator'),
				streamIdle: this.configurationService.getValue<number>('vibeide.llm.timeoutMs.streamIdle'),
				connection: this.configurationService.getValue<number>('vibeide.llm.timeoutMs.connection'),
			},
			assumeNativeTools: oldAssumeNative, // kept for legacy code paths
			toolFallbackMode,
			forceToolUse, // per-turn: agent loop forces tool_choice on the corrective nudge
			...(sdkMaxRetries !== undefined ? { sdkMaxRetries } : {}), // a caller with its own retry loop turns the SDK's off
			maxRequestBytes: this.configurationService.getValue<number>('vibeide.agent.maxRequestBytes'), // вес тела проверяется до отправки; 0 — без предела
			proxyUrl: this.configurationService.getValue<string>('vibeide.llm.proxy.url'), // route provider traffic through a proxy (geo-block bypass)
			claudeThinkingDisplay: claudeThinkingDisplayOf(this.configurationService.getValue<unknown>(CLAUDE_THINKING_DISPLAY_SETTING)), // how Claude's thinking comes back
			...(extraBody ? { extraBody } : {}), // per-call body fields, e.g. a JSON Schema for an extraction
			...(promptCacheKey ? { promptCacheKey } : {}), // conversation cache key; the adapter sends it only where declared
			...(previousResponseId ? { previousResponseId } : {}), // Anthropic's cache diagnostics compare against it
			...(servedModel ? { servedModel } : {}), // quirks follow the dated build behind a floating alias
			codeMode: this.configurationService.getValue<boolean>(CODE_MODE_SETTING_ENABLED) === true, // скрипт-инструмент виден модели только при включённой настройке
			// Откладывание включает только тот, кто передал загруженные имена своего разговора: без них tool_search грузил бы впустую
			...(toolSearchLoadedToolNames ? {
				toolSearch: {
					mode: toolSearchModeOf(this.configurationService.getValue<unknown>(TOOL_SEARCH_SETTING)),
					thresholdChars: toolSearchThresholdCharsOf(this.configurationService.getValue<unknown>(TOOL_SEARCH_THRESHOLD_CHARS_SETTING)),
					loadedToolNames: toolSearchLoadedToolNames,
				},
			} : {}),
		};

		// Transiently overlay dynamic-provider transport configs (.vibe/providers.json) so a dynamic
		// providerName resolves to a baseURL/apiKey/headers in electron-main. Not persisted — a local
		// copy made only for this send; persisted `settingsOfProvider` stays free of dynamic ids.
		const dynamicTransport = this.vibeideSettingsService.getDynamicTransportConfigs();
		const withTransport = (Object.keys(dynamicTransport).length > 0
			? { ...settingsOfProvider, ...dynamicTransport }
			: settingsOfProvider) as typeof settingsOfProvider;
		// A file patching a built-in adds its wire declarations to the built-in's own settings — merged into
		// them, not replacing them: the key and the endpoint stay the built-in's.
		const settingsOfProviderForSend = withBuiltinWireHints(withTransport, this.vibeideSettingsService.getBuiltinWireHints());

		// params will be stripped of all its functions over the IPC channel
		this.channel.call('sendLLMMessage', {
			...proxyParams,
			requestId,
			settingsOfProvider: settingsOfProviderForSend,
			modelSelection,
			mcpTools,
			runtimeOptions,
		} satisfies MainSendLLMMessageParams);

		return requestId;
	}

	abort(requestId: string) {
		this.llmMessageHooks.onAbort[requestId]?.(); // calling the abort hook here is instant (doesn't go over a channel)
		this.channel.call('abort', { requestId } satisfies MainLLMMessageAbortParams);
		this._clearChannelHooks(requestId);
	}


	ollamaList = (params: ServiceModelListParams<OllamaModelResponse>) => {
		const { onSuccess, onError, ...proxyParams } = params;

		const { settingsOfProvider } = this.vibeideSettingsService.state;

		// add state for request id
		const requestId_ = generateUuid();
		this.listHooks.ollama.success[requestId_] = onSuccess;
		this.listHooks.ollama.error[requestId_] = onError;

		this.channel.call('ollamaList', {
			...proxyParams,
			settingsOfProvider,
			providerName: 'ollama',
			requestId: requestId_,
		} satisfies MainModelListParams<OllamaModelResponse>);
	};


	openAICompatibleList = (params: ServiceModelListParams<OpenaiCompatibleModelResponse>) => {
		const { onSuccess, onError, ...proxyParams } = params;

		const { settingsOfProvider } = this.vibeideSettingsService.state;

		// add state for request id
		const requestId_ = generateUuid();
		this.listHooks.openAICompat.success[requestId_] = onSuccess;
		this.listHooks.openAICompat.error[requestId_] = onError;

		this.channel.call('openAICompatibleList', {
			...proxyParams,
			settingsOfProvider,
			requestId: requestId_,
		} satisfies MainModelListParams<OpenaiCompatibleModelResponse>);
	};

	private _clearChannelHooks(requestId: string) {
		delete this.llmMessageHooks.onText[requestId];
		delete this.llmMessageHooks.onFinalMessage[requestId];
		delete this.llmMessageHooks.onError[requestId];

		delete this.listHooks.ollama.success[requestId];
		delete this.listHooks.ollama.error[requestId];

		delete this.listHooks.openAICompat.success[requestId];
		delete this.listHooks.openAICompat.error[requestId];
	}
}

registerSingleton(ILLMMessageService, LLMMessageService, InstantiationType.Eager);

