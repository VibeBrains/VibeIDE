/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Проактивный агент между сессиями.
 *
 * Пока окно открыто, фон раз в полминуты смотрит на текущий тред. Если тред неактивен дольше
 * настроенного времени и по нему есть открытая задача (файл задачи или план треда), агент просит
 * модель подсказать, что делать дальше, кладёт подсказку в чат и сообщает о ней событием — его
 * слушает Telegram-мост.
 *
 * Решение «запускать ли» и сборка задачи живут в `common/proactiveAgent.ts`: здесь только
 * наблюдение за тредом, вызов модели и запись расхода. Настройка по умолчанию выключена, расход
 * идёт в общий журнал (`IVibeSpendLedgerService`) тем же способом, что у фоновых агентов.
 */

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IntervalTimer } from '../../../../base/common/async.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IConfigurationRegistry, Extensions as ConfigurationExtensions } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { localize } from '../../../../nls.js';
import { IChatThreadService } from './chatThreadService.js';
import { ILLMMessageService } from '../common/sendLLMMessageService.js';
import { LLMTokenUsage } from '../common/sendLLMMessageTypes.js';
import { IVibeideSettingsService } from '../common/vibeideSettingsService.js';
import { autoFallbackProviderIds, ModelSelection, ModelSelectionOptions } from '../common/vibeideSettingsTypes.js';
import { canonicalProviderId } from '../common/providerVendor.js';
import { getModelCapabilities } from '../common/modelCapabilities.js';
import { IVibeSpendLedgerService } from './vibeSpendLedgerService.js';
import { IVibeAgentActivityLogService } from './vibeAgentActivityLogService.js';
import { IVibePersistedPlanService } from '../common/vibePersistedPlanService.js';
import { vibeLog } from '../common/vibeLog.js';
import {
	buildProactiveHintPrompt,
	cleanProactiveHint,
	evaluateProactiveLaunch,
	formatProactiveHint,
	PROACTIVE_AGENT_DEFAULT_IDLE_MINUTES,
	PROACTIVE_AGENT_MAX_IDLE_MINUTES,
	PROACTIVE_AGENT_MIN_IDLE_MINUTES,
	proactiveIdleThresholdMs,
	ProactiveTaskSource,
	taskFromTaskFile,
	taskFromThreadPlan,
} from '../common/proactiveAgent.js';

export const VibeProactiveAgentConfigKeys = {
	enabled: 'vibeide.proactiveAgent.enabled',
	idleMinutes: 'vibeide.proactiveAgent.idleMinutes',
	taskFile: 'vibeide.proactiveAgent.taskFile',
} as const;

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'vibeide',
	properties: {
		[VibeProactiveAgentConfigKeys.enabled]: {
			type: 'boolean',
			default: false,
			description: localize('vibeide.proactiveAgent.enabled', 'Проактивный агент между сессиями: когда тред неактивен дольше заданного времени, фоновый прогон готовит подсказку «что можно сделать дальше» и показывает её в чате и в Telegram. По умолчанию выключено — это фоновый расход.'),
		},
		[VibeProactiveAgentConfigKeys.idleMinutes]: {
			type: 'number',
			default: PROACTIVE_AGENT_DEFAULT_IDLE_MINUTES,
			minimum: PROACTIVE_AGENT_MIN_IDLE_MINUTES,
			maximum: PROACTIVE_AGENT_MAX_IDLE_MINUTES,
			description: localize('vibeide.proactiveAgent.idleMinutes', 'Сколько минут тред должен оставаться неактивным, прежде чем проактивный агент подготовит подсказку. Значения вне диапазона зажимаются в {0}–{1} минут.', PROACTIVE_AGENT_MIN_IDLE_MINUTES, PROACTIVE_AGENT_MAX_IDLE_MINUTES),
		},
		[VibeProactiveAgentConfigKeys.taskFile]: {
			type: 'string',
			default: '',
			description: localize('vibeide.proactiveAgent.taskFile', 'Путь к файлу задачи относительно открытой папки (например, `.vibe/task.md`). Если задан и читается, задача берётся из него; иначе — из плана или брифа текущего треда.'),
		},
	},
});

/** Сколько миллисекунд между проверками треда. */
const PROACTIVE_AGENT_TICK_MS = 30_000;
/** Предел ожидания ответа модели: подсказка не стоит того, чтобы висеть вечно. */
const PROACTIVE_AGENT_TIMEOUT_MS = 120_000;
/** Сколько последних записей активности хранит сервис. */
const PROACTIVE_AGENT_ACTIVITY_LIMIT = 20;

/** Готовая подсказка: показана в чате и предложена Telegram-мосту. */
export interface ProactiveAgentHint {
	readonly threadId: string;
	readonly taskKind: ProactiveTaskSource['kind'];
	readonly hint: string;
	readonly text: string;
	readonly atMs: number;
}

export type ProactiveActivityOutcome = 'suggested' | 'failed';

export interface ProactiveActivityEntry {
	readonly atMs: number;
	readonly threadId: string;
	readonly outcome: ProactiveActivityOutcome;
	readonly detail: string;
}

export const IVibeProactiveAgentService = createDecorator<IVibeProactiveAgentService>('vibeProactiveAgentService');

export interface IVibeProactiveAgentService {
	readonly _serviceBrand: undefined;
	/** Подсказка готова и уже добавлена в чат; Telegram-мост рассылает её привязанным чатам. */
	readonly onDidProduceHint: Event<ProactiveAgentHint>;
	readonly onDidChangeActivity: Event<void>;
	/** Последние исходы работы проактивного агента, новые первыми. */
	activity(): readonly ProactiveActivityEntry[];
	/** Один шаг наблюдения — вызывается таймером и доступен для проверки вручную. */
	checkNow(): Promise<void>;
}

interface ThreadSnapshot {
	readonly lastModified: string;
	readonly messageCount: number;
}

interface ResolvedModel {
	readonly selection: ModelSelection;
	readonly options: ModelSelectionOptions | undefined;
}

class VibeProactiveAgentService extends Disposable implements IVibeProactiveAgentService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidProduceHint = this._register(new Emitter<ProactiveAgentHint>());
	readonly onDidProduceHint: Event<ProactiveAgentHint> = this._onDidProduceHint.event;
	private readonly _onDidChangeActivity = this._register(new Emitter<void>());
	readonly onDidChangeActivity: Event<void> = this._onDidChangeActivity.event;

	private readonly _timer = this._register(new IntervalTimer());
	/** Когда тред последний раз подавал признаки жизни (по часам окна). */
	private readonly _lastActivity = new Map<string, number>();
	/** Когда по этому треду уже готовили подсказку. */
	private readonly _lastRun = new Map<string, number>();
	/** Последний виденный `lastModified` и число сообщений: по ним заметно изменение треда. */
	private readonly _snapshot = new Map<string, ThreadSnapshot>();
	private readonly _activity: ProactiveActivityEntry[] = [];
	private _inflightRequestId: string | undefined;
	private _busy = false;
	private _disposed = false;
	private _seenCurrentThreadId: string | undefined;

	constructor(
		@IChatThreadService private readonly _chat: IChatThreadService,
		@IConfigurationService private readonly _configuration: IConfigurationService,
		@IWorkspaceContextService private readonly _workspace: IWorkspaceContextService,
		@IFileService private readonly _fileService: IFileService,
		@IVibePersistedPlanService private readonly _persistedPlans: IVibePersistedPlanService,
		@IVibeideSettingsService private readonly _settings: IVibeideSettingsService,
		@ILLMMessageService private readonly _llm: ILLMMessageService,
		@IVibeSpendLedgerService private readonly _spendLedger: IVibeSpendLedgerService,
		@IVibeAgentActivityLogService private readonly _activityLog: IVibeAgentActivityLogService,
	) {
		super();
		this._register(this._chat.onDidChangeStreamState(e => this._touchThread(e.threadId)));
		// `onDidChangeCurrentThread` срабатывает на каждое состояние — переключение треда считаем
		// активностью только тогда, когда сменился сам текущий тред, иначе любое служебное
		// обновление сбрасывало бы таймер неактивности.
		this._register(this._chat.onDidChangeCurrentThread(() => {
			const threadId = this._chat.state.currentThreadId;
			if (threadId !== this._seenCurrentThreadId) {
				this._seenCurrentThreadId = threadId;
				this._touchThread(threadId);
			}
		}));
		this._register(this._chat.onDidDeleteThread(threadId => {
			this._lastActivity.delete(threadId);
			this._lastRun.delete(threadId);
			this._snapshot.delete(threadId);
		}));
		this._timer.cancelAndSet(() => void this.checkNow(), PROACTIVE_AGENT_TICK_MS);
	}

	override dispose(): void {
		this._disposed = true;
		this._timer.cancel();
		if (this._inflightRequestId) {
			this._llm.abort(this._inflightRequestId);
			this._inflightRequestId = undefined;
		}
		super.dispose();
	}

	activity(): readonly ProactiveActivityEntry[] {
		return [...this._activity];
	}

	async checkNow(): Promise<void> {
		if (this._disposed) {
			return;
		}
		this._observeThreads();
		if (this._busy) {
			return;
		}
		const enabled = this._configuration.getValue<boolean>(VibeProactiveAgentConfigKeys.enabled) === true;
		if (!enabled) {
			return;
		}
		const threadId = this._chat.state.currentThreadId;
		const thread = threadId ? this._chat.state.allThreads[threadId] : undefined;
		if (!threadId || !thread) {
			return;
		}
		const idleMinutes = this._configuration.getValue<number>(VibeProactiveAgentConfigKeys.idleMinutes) ?? PROACTIVE_AGENT_DEFAULT_IDLE_MINUTES;
		const nowMs = Date.now();
		if (this._isBusy(threadId) || !this._isIdleEnough(threadId, idleMinutes, nowMs)) {
			return;
		}

		this._busy = true;
		try {
			const task = await this._resolveTask(threadId);
			const decision = evaluateProactiveLaunch({
				enabled,
				idleMinutes,
				nowMs: Date.now(),
				lastActivityAtMs: this._lastActivity.get(threadId),
				running: this._isBusy(threadId),
				task,
				lastRunAtMs: this._lastRun.get(threadId),
			});
			if (!decision.allowed) {
				return;
			}

			// Одна попытка на период неактивности: неудачный ответ модели не должен повторяться
			// каждые полминуты за счёт пользователя.
			const attemptAtMs = Date.now();
			this._lastRun.set(threadId, attemptAtMs);
			const model = this._modelSelection();
			if (!model) {
				this._fail(threadId, localize('vibeide.proactiveAgent.noModel', 'модель для подсказки не выбрана'));
				return;
			}

			this._activityLog.logStarted(`проактивный агент: подсказка по задаче (${decision.task.kind}) в треде ${threadId}`);
			const activityMark = this._lastActivity.get(threadId);
			const answer = await this._askModel(model, buildProactiveHintPrompt(decision.task));
			if (this._disposed) {
				return;
			}
			// Пока модель думала, человек мог вернуться в тред или запустить ход: подсказка по
			// старому состоянию уже неактуальна и в чужой момент была бы шумом.
			this._observeThreads();
			if (this._chat.state.currentThreadId !== threadId || this._lastActivity.get(threadId) !== activityMark || this._isBusy(threadId)) {
				vibeLog.info('proactiveAgent', 'тред ожил, пока готовилась подсказка — не показываю');
				this._recordOutcome('failed', threadId, localize('vibeide.proactiveAgent.stale', 'тред изменился во время подготовки подсказки'));
				return;
			}
			const hint = answer === undefined ? undefined : cleanProactiveHint(answer);
			if (!hint) {
				this._fail(threadId, answer === undefined
					? localize('vibeide.proactiveAgent.noAnswer', 'модель не ответила')
					: localize('vibeide.proactiveAgent.emptyAnswer', 'пустой ответ модели'));
				return;
			}

			const text = formatProactiveHint(hint);
			const atMs = Date.now();
			this._activityLog.logFinished(`проактивный агент: подсказка готова (${decision.task.kind}) в треде ${threadId}`);
			this._recordOutcome('suggested', threadId, hint);
			this._chat.addAssistantNotice(threadId, text);
			// Свою же подсказку не считаем оживлением треда: иначе через порог она повторилась бы
			// снова и снова, пока человек не вернётся. Снимок поглощает изменение, время
			// последней активности остаётся прежним — период неактивности не начинается заново.
			const after = this._chat.state.allThreads[threadId];
			if (after) {
				this._snapshot.set(threadId, { lastModified: after.lastModified, messageCount: after.messages.length });
			}
			this._onDidProduceHint.fire({ threadId, taskKind: decision.task.kind, hint, text, atMs });
		} catch (err) {
			this._fail(threadId, localize('vibeide.proactiveAgent.failed', 'сбой: {0}', err instanceof Error ? err.message : String(err)));
		} finally {
			this._busy = false;
		}
	}

	private _fail(threadId: string, detail: string): void {
		vibeLog.warn('proactiveAgent', `подсказка не готова: ${detail}`);
		this._activityLog.logError(`проактивный агент: ${detail}`);
		this._recordOutcome('failed', threadId, detail);
	}

	private _recordOutcome(outcome: ProactiveActivityOutcome, threadId: string, detail: string): void {
		this._activity.unshift({ atMs: Date.now(), threadId, outcome, detail });
		if (this._activity.length > PROACTIVE_AGENT_ACTIVITY_LIMIT) {
			this._activity.length = PROACTIVE_AGENT_ACTIVITY_LIMIT;
		}
		this._onDidChangeActivity.fire();
	}

	/** Идёт ли ход в треде: и по счётчику прогона, и по состоянию ленты. */
	private _isBusy(threadId: string): boolean {
		return this._chat.isRunInFlight(threadId) || this._chat.streamState[threadId]?.isRunning !== undefined;
	}

	private _isIdleEnough(threadId: string, idleMinutes: number, nowMs: number): boolean {
		const lastActivityAtMs = this._lastActivity.get(threadId);
		return lastActivityAtMs !== undefined && nowMs - lastActivityAtMs >= proactiveIdleThresholdMs(idleMinutes);
	}

	/** Тред подал признак жизни: запомнить время и снимок, чтобы не принять это за неактивность. */
	private _touchThread(threadId: string | undefined): void {
		if (!threadId) {
			return;
		}
		const thread = this._chat.state.allThreads[threadId];
		if (!thread) {
			return;
		}
		this._lastActivity.set(threadId, Date.now());
		this._snapshot.set(threadId, { lastModified: thread.lastModified, messageCount: thread.messages.length });
	}

	/**
	 * Сверить треды со снимками.
	 *
	 * Новый тред (в том числе только что открытое окно со старым `lastModified`) получает точку
	 * отсчёта «сейчас»: иначе вчерашний тред выглядел бы неактивным с первой секунды и подсказка
	 * срабатывала бы до того, как человек что-то сделал.
	 */
	private _observeThreads(): void {
		const now = Date.now();
		const seen = new Set<string>();
		for (const [threadId, thread] of Object.entries(this._chat.state.allThreads)) {
			if (!thread) {
				continue;
			}
			seen.add(threadId);
			const snapshot: ThreadSnapshot = { lastModified: thread.lastModified, messageCount: thread.messages.length };
			const previous = this._snapshot.get(threadId);
			if (!previous) {
				this._snapshot.set(threadId, snapshot);
				if (!this._lastActivity.has(threadId)) {
					this._lastActivity.set(threadId, now);
				}
				continue;
			}
			if (previous.lastModified !== snapshot.lastModified || previous.messageCount !== snapshot.messageCount) {
				this._snapshot.set(threadId, snapshot);
				this._lastActivity.set(threadId, now);
			}
		}
		for (const threadId of [...this._snapshot.keys()]) {
			if (!seen.has(threadId)) {
				this._snapshot.delete(threadId);
				this._lastActivity.delete(threadId);
				this._lastRun.delete(threadId);
			}
		}
	}

	/**
	 * Открытая задача треда: настроенный файл задачи, бриф последнего плана или сам план.
	 * Свободная переписка задачей не считается — по ней непонятно, к чему относилась бы подсказка.
	 */
	private async _resolveTask(threadId: string): Promise<ProactiveTaskSource | undefined> {
		const thread = this._chat.state.allThreads[threadId];
		if (!thread) {
			return undefined;
		}
		const folder = this._workspace.getWorkspace().folders[0];
		const configured = (this._configuration.getValue<string>(VibeProactiveAgentConfigKeys.taskFile) ?? '').trim();
		if (folder && configured) {
			const uri = this._taskFileUri(folder.uri, configured);
			if (uri) {
				try {
					const content = (await this._fileService.readFile(uri)).value.toString();
					const task = taskFromTaskFile(content);
					if (task) {
						return task;
					}
				} catch (err) {
					vibeLog.debug('proactiveAgent', `файл задачи не прочитан: ${err}`);
				}
			}
		}
		for (let i = thread.messages.length - 1; i >= 0; i--) {
			const message = thread.messages[i];
			if (message.role !== 'plan') {
				continue;
			}
			if (folder && message.briefId) {
				const brief = await this._persistedPlans.loadBrief(folder.uri, message.briefId);
				if (brief) {
					const task = taskFromTaskFile(brief.text);
					if (task) {
						return task;
					}
				}
			}
			break;
		}
		return taskFromThreadPlan(thread.messages);
	}

	/** Путь файла задачи — только внутри открытой папки: настройка не должна читать что угодно на диске. */
	private _taskFileUri(folder: URI, configured: string): URI | undefined {
		const normalized = configured.replace(/\\/g, '/');
		if (normalized.startsWith('/') || /^[a-zA-Z]:\//.test(normalized)) {
			return undefined;
		}
		const segments = normalized.split('/').filter(segment => segment.length > 0 && segment !== '.');
		if (segments.length === 0 || segments.some(segment => segment === '..')) {
			return undefined;
		}
		return joinPath(folder, ...segments);
	}

	/** Модель подсказки: вспомогательная модель чата, иначе модель чата (не «Авто»). */
	private _modelSelection(): ResolvedModel | undefined {
		let selection: ModelSelection | undefined;
		const raw = this._configuration.getValue<unknown>('vibeide.chat.auxiliaryModel');
		if (typeof raw === 'string' && raw.trim().length > 0) {
			selection = this._resolveModelId(raw.trim());
			if (!selection) {
				vibeLog.warn('proactiveAgent', `auxiliaryModel "${raw.trim()}" не найден — беру модель чата`);
			}
		}
		if (!selection) {
			const chat = this._settings.state.modelSelectionOfFeature['Chat'];
			if (chat && chat.providerName !== 'auto' && chat.modelName !== 'auto') {
				selection = chat;
			}
		}
		if (!selection) {
			return undefined;
		}
		const options = this._settings.state.optionsOfModelSelection['Chat']?.[selection.providerName]?.[selection.modelName];
		return { selection, options };
	}

	private _resolveModelId(modelId: string): ModelSelection | undefined {
		const providers = this._settings.state.settingsOfProvider;
		const slashIdx = modelId.indexOf('/');
		if (slashIdx > 0) {
			const providerName = canonicalProviderId(modelId.slice(0, slashIdx));
			const modelName = modelId.slice(slashIdx + 1);
			if (!modelName) {
				return undefined;
			}
			const models = providers[providerName]?.models ?? [];
			return models.some(m => m.modelName === modelName && !m.isHidden) ? { providerName, modelName } : undefined;
		}
		for (const providerName of autoFallbackProviderIds(providers)) {
			const settings = providers[providerName];
			if (settings?._didFillInProviderSettings && settings.models?.some(m => m.modelName === modelId && !m.isHidden)) {
				return { providerName, modelName: modelId };
			}
		}
		return undefined;
	}

	/** Один запрос к модели. Не отклоняется: любая неудача — `undefined`, причина уходит в журнал. */
	private _askModel(model: ResolvedModel, prompt: string): Promise<string | undefined> {
		return new Promise<string | undefined>(resolve => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const finish = (text: string | undefined) => {
				if (settled) {
					return;
				}
				settled = true;
				if (timer !== undefined) {
					clearTimeout(timer);
				}
				this._inflightRequestId = undefined;
				resolve(text);
			};

			const requestId = this._llm.sendLLMMessage({
				messagesType: 'chatMessages',
				messages: [{ role: 'user', content: prompt }],
				separateSystemMessage: undefined,
				chatMode: 'normal',
				modelSelection: model.selection,
				modelSelectionOptions: model.options,
				overridesOfModel: this._settings.state.overridesOfModel,
				onText: () => { },
				onFinalMessage: p => {
					this._recordSpend(model.selection, p.usage);
					finish(p.fullText);
				},
				onError: e => {
					vibeLog.warn('proactiveAgent', `ошибка модели: ${e.message || String(e)}`);
					finish(undefined);
				},
				onAbort: () => finish(undefined),
				// Подсказка — отдельный фоновый расход, она не должна съедать бюджет хода чата.
				excludeFromSessionBudget: true,
				logging: { loggingName: 'ProactiveAgent' },
			});
			if (requestId === null) {
				finish(undefined);
				return;
			}
			if (settled) {
				return;
			}
			this._inflightRequestId = requestId;
			timer = setTimeout(() => {
				this._llm.abort(requestId);
				finish(undefined);
			}, PROACTIVE_AGENT_TIMEOUT_MS);
		});
	}

	/** Тот же журнал расхода, что у фоновых агентов; цена — по модели, которая реально отвечала. */
	private _recordSpend(selection: ModelSelection, usage: LLMTokenUsage | undefined): void {
		if (!usage || (!usage.promptTokens && !usage.completionTokens)) {
			return;
		}
		try {
			const capabilities = getModelCapabilities(selection.providerName, selection.modelName, this._settings.state.overridesOfModel);
			this._spendLedger.record({
				providerId: selection.providerName,
				modelId: selection.modelName,
				inputTokens: usage.promptTokens ?? 0,
				outputTokens: usage.completionTokens ?? 0,
				cachedInputTokens: usage.cachedInputTokens ?? 0,
				cacheWriteTokens: usage.cacheWriteTokens ?? 0,
				schemaTokens: usage.schemaTokensEst ?? 0,
				price: capabilities.cost,
			});
		} catch (err) {
			vibeLog.warn('proactiveAgent', `расход подсказки не записан: ${err}`);
		}
	}
}

registerSingleton(IVibeProactiveAgentService, VibeProactiveAgentService, InstantiationType.Delayed);
