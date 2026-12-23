/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { localize } from '../../../../nls.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ILLMMessageService } from '../common/sendLLMMessageService.js';
import { RawToolCallObj, LLMChatMessage, LLMTokenUsage } from '../common/sendLLMMessageTypes.js';
import { vibeLog } from '../common/vibeLog.js';
import { ModelSelection, ModelSelectionOptions } from '../common/vibeideSettingsTypes.js';
import { subagentReasoningOptions } from '../common/subagentReasoning.js';
import { getModelCapabilities } from '../common/modelCapabilities.js';
import { retiredForAutoPick } from '../common/modelDeprecation.js';
import { tokenQuotaForUsd } from '../common/agentRoleBudget.js';
import { observedOutputShare } from '../common/cascadeEconomics.js';
import { IVibeAgentRunLedgerService } from '../common/vibeAgentRunLedgerService.js';
import { isModelVisionCapable } from '../common/modelVisionHeuristics.js';
import { interactiveOnlyVerdictForSelection, isInteractiveOnlyProvider } from '../common/interactiveOnlyProvider.js';
import { IVibeideSettingsService } from '../common/vibeideSettingsService.js';
import { ChatMessage } from '../common/chatThreadServiceTypes.js';
import { BuiltinToolName, ToolName } from '../common/toolsServiceTypes.js';
import { approvalTypeOfBuiltinToolName } from '../common/prompt/tools/index.js';
import { truncateHeadTail } from '../common/toolHardening.js';
import { IVibePromptGuardService } from '../common/vibePromptGuardService.js';
import { prepareToolOutput } from '../common/untrustedToolOutputGuard.js';
import { IVibeSubagentRunner, SubagentRunRequest, SubagentRunOutcome } from '../common/vibeSubagentRunner.js';
import { IVibeSubagentRegistryService } from '../common/vibeSubagentRegistryService.js';
import { IVibeSpendLedgerService } from './vibeSpendLedgerService.js';
import { IVibeProblemReportsService } from './vibeProblemReportsService.js';
import { commandEscapesScope, describeCommandEscape } from '../common/commandEscapesScope.js';
import { commandPathsOutsideScope, describeOutsidePaths } from '../common/commandPathsOutsideScope.js';
import { decideToolApproval, isAutonomousPermissionMode, toolCallFactsOf } from '../common/chatPermissionMode.js';
import { decideStop, hopTokenCost, truncateSummary, summaryTail, RESULT_SUMMARY_MAX_CHARS, chatModeForAllowedTools, collectPathsFromRawParams, buildExploreReport, buildSubagentTaskMessage, reportedProblem, stopReasonToRussian, shouldAppendBudgetNote, subagentBudgetNote, SUBAGENT_MAX_DENIED_ACTIONS, SubagentStopReason } from '../common/subagentLoopPolicy.js';
import { IConvertToLLMMessageService } from './convertToLLMMessageService.js';
import { IToolsService } from './toolsService.js';
import { IVibeAgentActivityLogService } from './vibeAgentActivityLogService.js';
import { URI } from '../../../../base/common/uri.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { stepMayDelete, stepMayWrite } from '../common/pipeline/vibePipelineFile.js';
import { isInsideRoot, rebaseParamsIntoWorktree, relativeToRoot } from '../common/worktreeRebase.js';
import { describeSharedFolderInstall, describeWriteThroughLink, packageInstallSegment } from '../common/worktreeLinkGuard.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { dirname, isEqual } from '../../../../base/common/resources.js';
import { promptCacheKeyOf } from '../common/promptCacheKey.js';
import { isLinux, isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { lastRealUserIndex } from '../common/turnContext.js';
import { loadedToolNamesOfMessages } from '../common/toolSearchConfiguration.js';

/** In autonomous modes resource limits auto-extend rather than stop the role. This cooldown backstops a
 *  pathological tight loop (instant hops) from resetting the budget hundreds of times per second —
 *  mirrors vibeTokenBudgetService's AUTONOMOUS_RESET_COOLDOWN_MS. */
const SUBAGENT_AUTONOMOUS_RESET_COOLDOWN_MS = 1_000;

/** Consecutive per-hop LLM errors (provider/network/timeout blips) tolerated before the role hard-fails.
 *  A transient error must not kill an otherwise-healthy run — the main agent retries too. In autonomous
 *  modes the budget is larger (unattended completion). Counter resets on any successful hop. */
const SUBAGENT_MAX_LLM_RETRIES = 4;
const SUBAGENT_MAX_LLM_RETRIES_AUTONOMOUS = 12;

/**
 * Room kept for the stop note around a stopped role's last words («Роль … остановлена: …»).
 *
 * The summary is cut from the end, so a long last output would push the note — the one line saying
 * why the role stopped — out of it. The last words are cut first, leaving the note this much room.
 */
const STOP_NOTE_RESERVE_CHARS = 400;
/**
 * Tool results are head+tail-truncated BEFORE entering the loop's history (audit I): the
 * history is re-sent on every hop, so one big read_file would inflate every later hop and
 * eat the (now honest) token quota. The model still sees both ends of the output.
 */
const SUBAGENT_TOOL_RESULT_MAX_CHARS = 16_000;
/** Tools whose successful calls count as produced artifacts. */
const WRITE_TOOL_NAMES = new Set(['edit_file', 'rewrite_file', 'create_file_or_folder']);

type HopOutcome =
	| { kind: 'final'; fullText: string; toolCall: RawToolCallObj | undefined; usage: LLMTokenUsage | undefined }
	| { kind: 'error'; message: string };

/**
 * Headless subagent tool-loop (Phase 3b) — the real executor behind `vibeSubagentService`.
 *
 * Isolation per roadmap § I.0: the loop runs over its OWN in-memory `ChatMessage[]`
 * transcript (never the thread store) with its own step/time/token budgets. Tools are
 * enforced twice: prompt-side via ChatMode ('gather' hides every approval tool from
 * read-only roles) and runtime-side via the role whitelist (a non-whitelisted call is
 * answered with a corrective tool error, not executed). Approval-requiring tools of
 * full roles go through an explicit user confirm — the runner never silently writes.
 */
/**
 * Путь, который инструмент СОБИРАЕТСЯ менять на диске (запись или удаление), или `undefined` для читающего вызова.
 *
 * An explicit list rather than «anything with a uri»: `read_file` and `ls_dir` carry a `uri` too,
 * and scoping those would quietly cut a step off from the context it needs to do its job.
 */
function writeTargetOf(toolName: string, params: unknown): URI | undefined {
	if (toolName !== 'edit_file' && toolName !== 'rewrite_file' && toolName !== 'create_file_or_folder' && toolName !== 'delete_file_or_folder') {
		return undefined;
	}
	const uri = (params as { uri?: URI } | undefined)?.uri;
	return uri instanceof URI ? uri : undefined;
}

/** How many files a deleted folder may hold for the step's write scope to be checked file by file */
const DELETE_SCOPE_FILE_LIMIT = 10_000;

class VibeSubagentRunnerService extends Disposable implements IVibeSubagentRunner {
	declare readonly _serviceBrand: undefined;

	constructor(
		@ILLMMessageService private readonly _llm: ILLMMessageService,
		@IConvertToLLMMessageService private readonly _convert: IConvertToLLMMessageService,
		@IToolsService private readonly _tools: IToolsService,
		@IVibeideSettingsService private readonly _settings: IVibeideSettingsService,
		@IDialogService private readonly _dialogService: IDialogService,
		@INotificationService private readonly _notification: INotificationService,
		@IVibeAgentActivityLogService private readonly _activityLog: IVibeAgentActivityLogService,
		@IVibeSubagentRegistryService private readonly _registry: IVibeSubagentRegistryService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IVibeSpendLedgerService private readonly _spendLedger: IVibeSpendLedgerService,
		@IVibeProblemReportsService private readonly _problemReports: IVibeProblemReportsService,
		@IVibeAgentRunLedgerService private readonly _runLedger: IVibeAgentRunLedgerService,
		@IFileService private readonly _fileService: IFileService,
		@IVibePromptGuardService private readonly _promptGuard: IVibePromptGuardService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) {
		super();
	}

	async run(req: SubagentRunRequest): Promise<SubagentRunOutcome> {
		const preset = this._registry.getPreset(req.type);
		// Model priority (VA.2 «модель на роль»): explicit request → per-role mapping from
		// settings → the session's Chat model. Read-only roles are the cost-routing case:
		// a light model plans/reviews fine while the Chat model does the heavy lifting.
		let modelSelection = req.modelSelection
			?? this._settings.state.modelSelectionOfRole?.[req.type]
			?? this._settings.state.modelSelectionOfFeature?.['Chat'];
		if (!modelSelection || modelSelection.providerName === 'auto') {
			return this._outcome(req, 'failed', localize('vibeide.subagentRunner.noModel', "Не выбрана модель для субагента (настройте модель чата)."), [], 0, false, 'нет модели', [], req.transcript ?? []);
		}

		// Тариф «только вручную»: роль и шаг пайплайна — автоматический трафик, человек их не запускает
		const launch = interactiveOnlyVerdictForSelection(
			this._settings.state.settingsOfProvider,
			modelSelection,
			req.launchSource === 'pipeline' ? 'pipeline' : 'orchestration',
		);
		if (!launch.allowed) {
			return this._outcome(req, 'failed', launch.reason, [], 0, false, 'тариф «только вручную»', [], req.transcript ?? []);
		}

		// Vision routing model resolution. `sees` = can this selection accept image input; `firstVision`
		// = the first enabled vision-capable model. Shared by звено 4 (default) and звено 3 (guarantee)
		// so the two never drift; the decision itself lives in common/modelVisionHeuristics.ts.
		const overridesOfModel = this._settings.state.overridesOfModel;
		const sees = (sel: ModelSelection) => sel.providerName !== 'auto'
			&& isModelVisionCapable(sel, getModelCapabilities(sel.providerName, sel.modelName, overridesOfModel));
		// Picked on the user's behalf, so a model the vendor already turned off is never the one handed over
		const now = Date.now();
		const firstVision = (): ModelSelection | undefined => this._settings.state._modelOptions.find(o => sees(o.selection)
			&& !retiredForAutoPick(getModelCapabilities(o.selection.providerName, o.selection.modelName, overridesOfModel), now)
			// Автоматический подбор vision-модели тоже не вправе взять тариф «только вручную»
			&& !isInteractiveOnlyProvider(o.selection.providerName, this._settings.state.settingsOfProvider))?.selection;

		// Звено 4: the vision-sink role (designer) defaults to a vision-capable model when the user
		// left its per-role model unset and the chat fallback can't see — so it is vision-ready by
		// default, before any image arrives. An explicit per-role pick is always respected.
		const explicitRoleModel = req.modelSelection ?? this._settings.state.modelSelectionOfRole?.[req.type];
		if (!explicitRoleModel && preset.receivesImages && !sees(modelSelection)) {
			const v = firstVision();
			if (v) { modelSelection = v; }
		}

		// Звено 3: an actually-attached image MUST reach a vision model — overrides even an explicit
		// pick, since silently feeding an image to a blind model yields hallucinated descriptions.
		if (req.images && req.images.length && !sees(modelSelection)) {
			const v = firstVision();
			if (v) {
				this._notification.info(localize('subagent.visionFallback', "Роль «{0}»: приложено изображение, но модель {1} его не видит — для этого прогона взята vision-модель {2}.", preset.displayName, modelSelection.modelName, v.modelName));
				modelSelection = v;
			} else {
				this._notification.warn(localize('subagent.visionNone', "Роль «{0}» получила изображение, но ни одна включённая модель не поддерживает vision — картинка будет проигнорирована. Настройте vision-модель.", preset.displayName));
			}
		}

		const chatSelection = this._settings.state.modelSelectionOfFeature['Chat'];
		const chatOptions = chatSelection
			? this._settings.state.optionsOfModelSelection['Chat'][chatSelection.providerName]?.[chatSelection.modelName]
			: undefined;
		const roleReasoningCapabilities = getModelCapabilities(modelSelection.providerName, modelSelection.modelName, overridesOfModel).reasoningCapabilities;
		const reasoning = subagentReasoningOptions(chatOptions, this._settings.state.reasoningEffortOfRole?.[req.type], roleReasoningCapabilities ? roleReasoningCapabilities.reasoningSlider : undefined);
		vibeLog.debug('subagent', `Роль ${req.type}: модель ${modelSelection.providerName}/${modelSelection.modelName}, reasoning=${reasoning.options?.reasoningEffort ?? (reasoning.options?.reasoningEnabled === false ? 'off' : 'default')}, источник=${reasoning.source}`);

		const chatMode = chatModeForAllowedTools(req.allowedTools);
		const deadlineAtMs = req.maxWallClockMs > 0 ? Date.now() + req.maxWallClockMs : 0;
		// The role's money ceiling for ONE run becomes this run's token quota, now that the model — and
		// therefore the exchange rate between tokens and dollars — is finally known. Converting here
		// means there is exactly one mechanism that stops a run on resources, not two that can disagree.
		// A model without a known price keeps the token quota it already had: an unknown rate cannot
		// be turned into a ceiling, and refusing the run instead would punish the user for our gap.
		const usdPerRun = this._settings.state.usdBudgetOfRole?.[req.type]?.perRun;
		// Доля выхода берётся из истории прогонов ЭТОЙ же модели: у модели с неотключаемым рассуждением
		// трейс биллится как выход, и усреднённая ставка «почти всё — промпт» давала слишком большую квоту.
		// Истории нет — остаётся прежнее умолчание: выдуманный множитель был бы хуже честного умолчания.
		const outputShare = usdPerRun !== undefined
			? observedOutputShare(await this._runLedger.getRuns().catch(() => []), modelSelection.providerName, modelSelection.modelName)
			: undefined;
		const usdQuota = tokenQuotaForUsd(usdPerRun, getModelCapabilities(modelSelection.providerName, modelSelection.modelName, this._settings.state.overridesOfModel).cost, outputShare);
		const maxTokensEst = usdQuota !== undefined ? Math.min(req.maxTokensEst, usdQuota) : req.maxTokensEst;
		// Mutable: in autonomous modes the resource limits are SOFT — they auto-extend instead of stopping
		// the role (see the reset block in the loop). cancelled/denied-actions stay hard.
		let limits = { maxSteps: req.maxSteps, maxTokensEst, deadlineAtMs, maxDeniedActions: SUBAGENT_MAX_DENIED_ACTIONS, startedAtMs: Date.now() };

		// A continuation adds one user message to the conversation it continues: the framing, the
		// context items and the images are already in that conversation, and repeating them would
		// re-bill them on every hop.
		const taskMessage = req.transcript
			? req.goal
			: buildSubagentTaskMessage({ displayName: preset.displayName, systemAppendix: preset.systemAppendix, goal: req.goal, acceptanceCriteria: req.acceptanceCriteria, contextItems: req.contextItems, diff: req.diff });
		const history: ChatMessage[] = [...(req.transcript ?? []), {
			role: 'user',
			content: taskMessage,
			displayContent: taskMessage,
			selections: null,
			// Vision routing (звено 2): images ride the first user message. prepareLLMChatMessages
			// base64-encodes them into image parts exactly as for the main thread — no new plumbing.
			...(!req.transcript && req.images && req.images.length ? { images: [...req.images] } : {}),
			state: { stagingSelections: [], isBeingEdited: false },
		}];

		let stepsDone = 0;
		let deniedActions = 0;
		let consecutiveLlmErrors = 0;
		// Counted per hop below: the dominant cost of an agent loop is INPUT — the whole
		// history is re-sent on every hop (audit E: output-only counting made the quota fictional).
		let tokensUsedEst = 0;
		// Raw provider-reported sums (incl. cached reads) — for cost display, not for the quota.
		let promptTokensUsed = 0;
		let completionTokensUsed = 0;
		let cachedTokensUsed = 0;
		let lastText = '';
		const artifacts: string[] = [];
		const touchedPaths: string[] = [];

		this._activityLog.logStarted(`Subagent ${req.type} (${req.subagentId}): ${chatMode}-режим, шагов ≤${req.maxSteps}, модель ${modelSelection.providerName}/${modelSelection.modelName}`);

		// Autonomous-mode inheritance: the user opted into unattended completion, so a subagent must NOT
		// introduce a NEW stop point. Resource limits (steps/time/tokens) auto-extend instead of
		// parking the role — mirroring the main agent's session-budget auto-reset (vibeTokenBudgetService).
		// A short cooldown backstops a pathological tight loop (instant hops). cancelled/denied-actions
		// remain hard stops (user intent / safety). Read fresh each iteration: leaving the autonomous
		// modes mid-run re-arms the limits so the user can rein in a runaway role.
		let lastAutoResetAt = 0;

		while (true) {
			const autonomous = isAutonomousPermissionMode(this._settings.state.globalSettings.chatPermissionMode);
			const stop = decideStop({ stepsDone, tokensUsedEst, deniedActions, nowMs: Date.now(), cancelled: req.cancellationToken?.isCancellationRequested === true }, limits);
			if (stop && autonomous && (stop === 'max-steps' || stop === 'deadline' || stop === 'token-budget')) {
				const now = Date.now();
				if (now - lastAutoResetAt >= SUBAGENT_AUTONOMOUS_RESET_COOLDOWN_MS) {
					lastAutoResetAt = now;
					if (stop === 'max-steps') { limits = { ...limits, maxSteps: limits.maxSteps + req.maxSteps }; }
					else if (stop === 'deadline') { limits = { ...limits, deadlineAtMs: limits.deadlineAtMs + req.maxWallClockMs }; }
					else { limits = { ...limits, maxTokensEst: limits.maxTokensEst + req.maxTokensEst }; }
					this._activityLog.logStarted(`Subagent ${req.subagentId}: автономный режим — авто-сброс лимита «${stopReasonToRussian(stop)}», продолжаю`);
					continue;
				}
				// Inside cooldown: fall through and stop (prevents a tight infinite reset loop).
			}
			if (stop) {
				const reason = stopReasonToRussian(stop);
				const modelLabel = `${modelSelection.providerName}/${modelSelection.modelName}`;
				this._activityLog.logError(`Subagent ${req.subagentId}: остановлен — ${reason} (${modelLabel})`);
				// Cancellation is the USER's explicit decision — a hard stop, never a resume bait
				// (auto-resuming a cancelled subagent would restart it against the user's will).
				if (stop === 'cancelled') {
					return this._outcome(req, 'failed', localize('vibeide.subagentRunner.roleFailed', "Роль «{0}»: {1}.", preset.displayName, reason), artifacts, tokensUsedEst, true, reason, touchedPaths, history, { stopCode: stop, model: modelSelection, promptTokens: promptTokensUsed, completionTokens: completionTokensUsed, cachedTokens: cachedTokensUsed });
				}
				// token-budget is VibeIDE's OWN per-subagent cap, not the provider's quota — say so
				// and show the numbers, so «исчерпана квота» isn't misread as a provider limit.
				const budgetNote = stop === 'token-budget'
					? ` (лимит VibeIDE на субагента, не квота провайдера: ~${tokensUsedEst}/${limits.maxTokensEst} токенов)`
					: '';
				// Soft degradation: NOT a hard failure. Keep the partial result (lastText + artifacts +
				// touched paths) and return status 'stopped' so the route/report shows partial work that
				// can be resumed, instead of discarding it as «failed».
				const summary = localize('vibeide.subagentRunner.stoppedWithModel', "Роль «{0}» остановлена: {1}{2}. Модель {3}. Частичный результат сохранён. Последний вывод: {4}", preset.displayName, reason, budgetNote, modelLabel, summaryTail(lastText, RESULT_SUMMARY_MAX_CHARS - STOP_NOTE_RESERVE_CHARS));
				return this._outcome(req, 'stopped', summary, artifacts, tokensUsedEst, true, reason, touchedPaths, history, { stopCode: stop, model: modelSelection, promptTokens: promptTokensUsed, completionTokens: completionTokensUsed, cachedTokens: cachedTokensUsed });
			}
			stepsDone++;

			const { messages, separateSystemMessage, turnContext } = await this._convert.prepareLLMChatMessages({
				chatMessages: history,
				chatMode,
				modelSelection,
				// Субагент — это пайплайн, фон и расписание: человека рядом нет, спросить некого
				interactive: false,
				// Do not clobber the parent thread's context meter with this role's prompt size.
				skipContextGuardUpdate: true,
			});
			// The role's next hop repeats the context this one saw, so the prefix it sends stays the one the provider cached
			const turnIdx = turnContext === undefined ? -1 : lastRealUserIndex(history);
			const turnMessage = turnIdx >= 0 ? history[turnIdx] : undefined;
			if (turnMessage?.role === 'user' && turnContext !== undefined) {
				history[turnIdx] = { ...turnMessage, turnContext };
			}
			const hop = await this._sendOnce({ req, messages, separateSystemMessage, chatMode, modelSelection, modelSelectionOptions: reasoning.options, deadlineAtMs: limits.deadlineAtMs, toolSearchLoadedToolNames: loadedToolNamesOfMessages(history) });
			if (hop.kind === 'error') {
				// A deadline firing MID-REQUEST aborts the stream and surfaces here as an error. Use the
				// CURRENT (possibly auto-extended) deadline, not the stale original — otherwise an extended
				// run would still trip at the first deadline.
				const deadlineHit = limits.deadlineAtMs > 0 && Date.now() >= limits.deadlineAtMs && req.cancellationToken?.isCancellationRequested !== true;
				if (deadlineHit) {
					// In autonomous modes the wall-clock is soft — same as the between-hops reset: extend and
					// retry the hop instead of stopping the role (the failed hop does not consume a step).
					if (autonomous && Date.now() - lastAutoResetAt >= SUBAGENT_AUTONOMOUS_RESET_COOLDOWN_MS) {
						lastAutoResetAt = Date.now();
						limits = { ...limits, deadlineAtMs: limits.deadlineAtMs + req.maxWallClockMs };
						this._activityLog.logStarted(`Subagent ${req.subagentId}: автономный режим — авто-сброс лимита «${stopReasonToRussian('deadline')}» (в момент запроса), продолжаю`);
						stepsDone = Math.max(0, stepsDone - 1);
						continue;
					}
					const reason = stopReasonToRussian('deadline');
					this._activityLog.logError(`Subagent ${req.subagentId}: остановлен — ${reason} (в момент запроса к модели)`);
					const summary = localize('vibeide.subagentRunner.stopped', "Роль «{0}» остановлена: {1}. Частичный результат сохранён. Последний вывод: {2}", preset.displayName, reason, summaryTail(lastText, RESULT_SUMMARY_MAX_CHARS - STOP_NOTE_RESERVE_CHARS));
					return this._outcome(req, 'stopped', summary, artifacts, tokensUsedEst, true, reason, touchedPaths, history, { stopCode: 'deadline', model: modelSelection, promptTokens: promptTokensUsed, completionTokens: completionTokensUsed, cachedTokens: cachedTokensUsed });
				}
				// Transient LLM error (provider 5xx, rate-limit, network, timeout): retry the hop with a
				// short backoff instead of hard-failing — a blip must not kill a healthy run. Autonomous
				// modes get a larger budget (unattended). The failed hop does NOT consume a step. Give up only
				// after too many CONSECUTIVE errors (reset on any success below).
				consecutiveLlmErrors++;
				const llmRetryBudget = autonomous ? SUBAGENT_MAX_LLM_RETRIES_AUTONOMOUS : SUBAGENT_MAX_LLM_RETRIES;
				if (consecutiveLlmErrors <= llmRetryBudget && req.cancellationToken?.isCancellationRequested !== true) {
					this._activityLog.logStarted(`Subagent ${req.subagentId}: ошибка запроса «${hop.message}» — повтор ${consecutiveLlmErrors}/${llmRetryBudget}`);
					stepsDone = Math.max(0, stepsDone - 1);
					await new Promise(resolve => setTimeout(resolve, Math.min(8_000, 1_500 * consecutiveLlmErrors)));
					continue;
				}
				this._activityLog.logError(`Subagent ${req.subagentId}: ошибка LLM — ${hop.message}`);
				const shortMsg = hop.message.length > 140 ? `${hop.message.slice(0, 140)}…` : hop.message;
				// An error says what it is at its start, so it is cut from the start before the summary is cut from the end.
				return this._outcome(req, 'failed', localize('vibeide.subagentRunner.modelRequestFailed', "Роль «{0}»: ошибка запроса к модели — {1}", preset.displayName, truncateSummary(hop.message, RESULT_SUMMARY_MAX_CHARS - STOP_NOTE_RESERVE_CHARS)), artifacts, tokensUsedEst, false, `ошибка модели: ${shortMsg}`, touchedPaths, history, { model: modelSelection, promptTokens: promptTokensUsed, completionTokens: completionTokensUsed, cachedTokens: cachedTokensUsed });
			}

			consecutiveLlmErrors = 0; // healthy hop — clear the transient-error streak

			// Charge this hop by the provider's real usage (uncached input + output); the char
			// count of the re-sent messages is only a fallback when usage is absent. Prompt-cached
			// history is excluded, so a role is not billed again for context it already paid for —
			// this is what keeps later hops from exhausting the quota. Tool results are not charged
			// here: they enter the next hop's prompt tokens and are counted there.
			tokensUsedEst += hopTokenCost(hop.usage, JSON.stringify(messages).length + (separateSystemMessage?.length ?? 0) + hop.fullText.length);
			promptTokensUsed += hop.usage?.promptTokens ?? 0;
			completionTokensUsed += hop.usage?.completionTokens ?? 0;
			cachedTokensUsed += hop.usage?.cachedInputTokens ?? 0;
			// Money spent by a role is money spent: without this the «Ключи и расход» panel showed
			// only the main agent's exchanges and quietly under-reported every route of roles.
			this._recordSpend(modelSelection, hop.usage);
			req.onProgress?.(tokensUsedEst, stepsDone, limits.deadlineAtMs);
			lastText = hop.fullText || lastText;
			const toolCall = hop.toolCall;

			// Natural completion: prose without a tool call, or an explicit vibe_complete.
			if (!toolCall || toolCall.name.toLowerCase() === 'vibe_complete') {
				const completeSummary = toolCall
					? String(toolCall.rawParams['summary'] ?? toolCall.rawParams['result'] ?? lastText)
					: lastText;
				// A problem with the task or the environment stops the run as «stopped», not «success»: the parent
				// must not read an unresolved obstacle as a finished job
				const problem = toolCall && reportedProblem(toolCall.rawParams);
				if (toolCall && problem) {
					const done = String(toolCall.rawParams['summary'] ?? '').trim();
					const problemSummary = `Задача не выполнена: ${problem}${done ? `\nСделано до остановки: ${done}` : ''}`;
					// Отчёт — улика на дефект харнеса: он должен пережить окно и попасть в сводки, а не остаться в журнале активности
					this._problemReports.note(preset.displayName, problem, stepsDone);
					this._activityLog.logError(`Subagent ${req.subagentId}: проблема с задачей или окружением за ${stepsDone} шаг(ов), ~${tokensUsedEst} ток. (оценка): ${problem}`);
					history.push({ role: 'assistant', displayContent: hop.fullText || problemSummary, reasoning: '', anthropicReasoning: null });
					return this._outcome(req, 'stopped', problemSummary, artifacts, tokensUsedEst, true, stopReasonToRussian('problem-reported'), touchedPaths, history, { stopCode: 'problem-reported', model: modelSelection, promptTokens: promptTokensUsed, completionTokens: completionTokensUsed, cachedTokens: cachedTokensUsed });
				}
				this._activityLog.logFinished(`Subagent ${req.subagentId}: завершено за ${stepsDone} шаг(ов), ~${tokensUsedEst} ток. (оценка)`);
				// The final answer belongs to the conversation: a continuation that did not see it
				// would be asked to rework an answer it never gave.
				history.push({ role: 'assistant', displayContent: hop.fullText || completeSummary, reasoning: '', anthropicReasoning: null });
				return this._outcome(req, 'success', completeSummary || localize('vibeide.subagentRunner.roleCompleted', "Роль «{0}» завершила задачу.", preset.displayName), artifacts, tokensUsedEst, false, 'completed', touchedPaths, history, { model: modelSelection, promptTokens: promptTokensUsed, completionTokens: completionTokensUsed, cachedTokens: cachedTokensUsed });
			}

			// From here on the model asked for a real tool — append its assistant turn first.
			history.push({ role: 'assistant', displayContent: hop.fullText, reasoning: '', anthropicReasoning: null });

			const isBuiltin = Object.hasOwn(this._tools.validateParams, toolCall.name);
			const isAllowed = isBuiltin && req.allowedTools.includes(toolCall.name);
			if (!isAllowed) {
				deniedActions++;
				history.push(this._invalidToolMessage(toolCall, `Инструмент «${toolCall.name}» не разрешён роли «${preset.displayName}». Доступные инструменты: ${req.allowedTools.join(', ')}. Используй только их.`));
				continue;
			}
			// Safe cast: builtin-ness just verified via the validateParams map itself.
			const toolName = toolCall.name as BuiltinToolName;

			let params: unknown;
			try {
				params = this._tools.validateParams[toolName](toolCall.rawParams as never);
			} catch (e) {
				deniedActions++;
				history.push(this._invalidToolMessage(toolCall, `Некорректные параметры «${toolName}»: ${e instanceof Error ? e.message : String(e)}`));
				continue;
			}

			// Корень прогона — прежде любой проверки пути: и границы записи, и подтверждение, и сам
			// вызов обязаны называть один файл, а не разные.
			params = this._rebaseIntoRunRoot(params, req.runRoot);

			// Path scope of a pipeline step: same tool, different target. The role whitelist above
			// answers «may this role write at all», this answers «may it write HERE» — the two are
			// independent, and a step scoped to `docs/**` must not rewrite a neighbour's `src/`.
			// Only writes are scoped: narrowing what a step may READ would break the shared context
			// the pipeline exists to pass along.
			// Та же граница для команд оболочки: у инструмента правки путь виден, у `run_command` —
			// только строка, и `cd ../other && …` в ней обходил границу целиком.
			// Побег из папки запрещён и тогда, когда границ записи нет, но у прогона своё дерево:
			// `cd ..` вывел бы роль из её дерева обратно в общую папку — то есть ровно туда, от
			// чего изоляция и заводится.
			if ((req.writeScope || req.runRoot) && toolName === 'run_command') {
				const command = (params as { command?: unknown })?.command;
				const escape = typeof command === 'string' ? commandEscapesScope(command) : undefined;
				if (escape) {
					deniedActions++;
					history.push(this._invalidToolMessage(toolCall, describeCommandEscape(String(command), escape, req.writeScope?.paths)));
					continue;
				}
				// Абсолютный путь в аргументе (`--save /Volumes`) не виден ни границам записи, ни
				// разбору разрушительности: скрипт сам решает, что с ним делать. Путь вне проекта
				// отказывается до запуска, потому что за границей может оказаться корень тома
				if (typeof command === 'string') {
					const roots = [...new Set([
						...(req.runRoot ? [req.runRoot] : []),
						...this._workspaceContextService.getWorkspace().folders.map(folder => folder.uri.fsPath),
					])];
					const outside = commandPathsOutsideScope(command, { roots, caseInsensitive: isMacintosh || isWindows });
					if (outside.length > 0) {
						deniedActions++;
						const allowed = roots.length > 0 ? roots.join(', ') : '(границы объявлены шагом)';
						history.push(this._invalidToolMessage(toolCall, `${describeOutsidePaths(outside)} Шагу разрешено писать только в ${allowed}. Запусти команду из папки проекта и адресуй пути внутри границ, либо сообщи, что задача требует выхода за них: «${command.trim().slice(0, 120)}»`));
						continue;
					}
				}
			}

			// Папки зависимостей дерева — ссылки на папку пользователя: установка пакетов здесь меняла бы его
			// `node_modules`, то есть ровно то, от чего дерево и заводится
			if (req.sharedFolders && req.sharedFolders.length > 0 && toolName === 'run_command') {
				const command = (params as { command?: unknown })?.command;
				const install = typeof command === 'string' ? packageInstallSegment(command) : undefined;
				if (install) {
					deniedActions++;
					history.push(this._invalidToolMessage(toolCall, describeSharedFolderInstall(install, req.sharedFolders)));
					continue;
				}
			}

			// Лексически путь в дереве, а по ссылке — в общей папке: запись прошла бы мимо изоляции
			const mutated = req.runRoot ? writeTargetOf(toolName, params) : undefined;
			if (req.runRoot && mutated) {
				const realTarget = await this._realTargetOutside(mutated, req.runRoot);
				if (realTarget) {
					deniedActions++;
					history.push(this._invalidToolMessage(toolCall, describeWriteThroughLink(this._runRelative(mutated, req.runRoot), realTarget)));
					continue;
				}
			}

			const scopedPath = req.writeScope ? writeTargetOf(toolName, params) : undefined;
			if (req.writeScope && scopedPath !== undefined) {
				const relative = this._runRelative(scopedPath, req.runRoot);
				const contents = toolName === 'delete_file_or_folder' ? await this._folderContents(scopedPath, req.runRoot) : undefined;
				if (contents === 'tooLarge') {
					deniedActions++;
					history.push(this._invalidToolMessage(toolCall, `Папка «${relative}» слишком большая, чтобы проверить границы записи для каждого файла (больше ${DELETE_SCOPE_FILE_LIMIT}). Удаляй её содержимое по частям.`));
					continue;
				}
				const allowed = toolName === 'delete_file_or_folder' ? stepMayDelete(req.writeScope, relative, contents) : stepMayWrite(req.writeScope, relative);
				if (!allowed) {
					deniedActions++;
					history.push(this._invalidToolMessage(toolCall, `Шагу разрешено писать только в ${(req.writeScope.paths ?? ['(без ограничений)']).join(', ')}${req.writeScope.denyPaths ? `, кроме ${req.writeScope.denyPaths.join(', ')}` : ''}. Путь «${relative}» вне этих границ — выбери другой или сообщи, что задача требует выхода за них.`));
					continue;
				}
			}

			// Одобрение роли — то же решение, что в треде: ограничения наследуются от родителя и не слабеют.
			// Опасные команды и пути вне проекта спрашиваются тем же правилом, а не отдельным флагом
			const approvalType = approvalTypeOfBuiltinToolName[toolName];
			const gs = this._settings.state.globalSettings;
			const approvalFacts = toolCallFactsOf(toolName, approvalType, params as { uri?: unknown; searchInFolder?: unknown; command?: unknown });
			// Роль — работа агента, а не чата: режим чата («План», «Обзор») её вызовы не сужает
			// Своё дерево роли — тоже проект: иначе каждая правка в нём шла бы как правка вне проекта
			const approval = decideToolApproval(approvalFacts, {
				mode: gs.chatPermissionMode,
				roots: [...new Set([
					...(req.runRoot ? [req.runRoot] : []),
					...this._workspaceContextService.getWorkspace().folders.map(folder => folder.uri.fsPath),
				])],
				caseInsensitivePaths: isMacintosh || isWindows,
				grants: {
					terminal: gs.autoApprove.terminal === true,
					mcp: gs.autoApprove['MCP tools'] === true,
				},
				confirmDestructiveCommands: this._configurationService.getValue<boolean>('vibeide.agent.confirmDestructiveCommands') !== false,
			});
			// Флаг взводится только диалогом: инструмент узнаёт, что человек видел параметры этого вызова
			let humanApproved = false;
			if (approval.action === 'ask') {
				const { confirmed } = await this._dialogService.confirm({
					message: localize('vibeide.subagentRunner.approve', "Субагент-роль «{0}» запрашивает инструмент «{1}»", preset.displayName, toolName),
					detail: localize('vibeide.subagentRunner.approveDetail', "Параметры: {0}", truncateSummary(JSON.stringify(toolCall.rawParams), 300)),
					primaryButton: localize('vibeide.subagentRunner.approveBtn', "Разрешить"),
				});
				if (!confirmed) {
					deniedActions++;
					// eslint-disable-next-line local/code-no-dangerous-type-assertions -- internal ToolMessage builder widened to the ChatMessage union; tool params are loosely typed
					history.push({
						role: 'tool', type: 'rejected', result: null,
						name: toolName as ToolName, params: params as never,
						content: 'Пользователь отклонил вызов инструмента. Предложи другой путь или заверши задачу.',
						id: toolCall.id || generateUuid(), rawParams: toolCall.rawParams, mcpServerName: undefined,
					} as ChatMessage);
					continue;
				}
				humanApproved = true;
			}

			try {
				const { result } = await this._tools.callTool[toolName](params as never, { humanApproved });
				deniedActions = 0; // a tool ran cleanly — the «stuck» guard counts CONSECUTIVE misfires, not lifetime
				// A role reads the web with the same tools as the chat, and its model is as exposed to a hostile page
				const content = truncateHeadTail(prepareToolOutput({
					toolName,
					isMcpTool: false,
					output: this._tools.stringOfResult[toolName](params as never, result as never),
					sanitize: (text, label) => this._promptGuard.sanitizeFileContent(text, label),
				}).text, SUBAGENT_TOOL_RESULT_MAX_CHARS);
				const paths = collectPathsFromRawParams(toolCall.rawParams);
				touchedPaths.push(...paths);
				if (WRITE_TOOL_NAMES.has(toolName)) { artifacts.push(...paths); }
				// Not charged here — this result is re-sent as input on the next hop and counted
				// via that hop's prompt tokens (avoids double-counting with hopTokenCost).
				// What the role may still spend, read from the limits this loop enforces. Not shown in an
				// autonomous mode unless the run has a deadline: there the limits extend by themselves, and
				// a countdown the role trusts would make it wrap up work nobody asked it to cut; a deadline
				// is a real limit, so the role should see it. It rides the new tail message, so the cached
				// prefix is not touched.
				const budgetNote = shouldAppendBudgetNote(autonomous, limits)
					? subagentBudgetNote({ stepsDone, tokensUsedEst, nowMs: Date.now() }, limits)
					: undefined;
				// eslint-disable-next-line local/code-no-dangerous-type-assertions -- internal ToolMessage builder widened to the ChatMessage union; tool params are loosely typed
				history.push({
					role: 'tool', type: 'success', result: result as never,
					name: toolName as ToolName, params: params as never,
					content: budgetNote ? `${content}\n\n${budgetNote}` : content,
					id: toolCall.id || generateUuid(), rawParams: toolCall.rawParams, mcpServerName: undefined,
				} as ChatMessage);
			} catch (e) {
				const errText = e instanceof Error ? e.message : String(e);
				// eslint-disable-next-line local/code-no-dangerous-type-assertions -- internal ToolMessage builder widened to the ChatMessage union; tool params are loosely typed
				history.push({
					role: 'tool', type: 'tool_error', result: errText,
					name: toolName as ToolName, params: params as never,
					content: errText,
					id: toolCall.id || generateUuid(), rawParams: toolCall.rawParams, mcpServerName: undefined,
				} as ChatMessage);
			}
		}
	}

	private _sendOnce(opts: {
		req: SubagentRunRequest;
		messages: LLMChatMessage[];
		separateSystemMessage: string | undefined;
		chatMode: 'agent' | 'gather';
		modelSelection: ModelSelection;
		modelSelectionOptions: ModelSelectionOptions | undefined;
		deadlineAtMs: number;
		/** Имена, уже загруженные в этом прогоне: промпт их отложил бы, а запрос обязан отложить так же */
		toolSearchLoadedToolNames: readonly string[];
	}): Promise<HopOutcome> {
		return new Promise<HopOutcome>(resolve => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			// eslint-disable-next-line prefer-const -- captured by `finish` (below) before the deferred assignment; `const` would hit the TDZ
			let cancelSub: { dispose(): void } | undefined;
			const finish = (v: HopOutcome) => {
				if (settled) { return; }
				settled = true;
				if (timer !== undefined) { clearTimeout(timer); }
				cancelSub?.dispose();
				resolve(v);
			};
			const requestId = this._llm.sendLLMMessage({
				messagesType: 'chatMessages',
				messages: opts.messages,
				separateSystemMessage: opts.separateSystemMessage,
				chatMode: opts.chatMode,
				modelSelection: opts.modelSelection,
				modelSelectionOptions: opts.modelSelectionOptions,
				// Без этого промпт роли перечислил бы отложенные инструменты, а запрос прислал бы их схемы
				toolSearchLoadedToolNames: opts.toolSearchLoadedToolNames,
				overridesOfModel: this._settings.state.overridesOfModel,
				// One subagent run is one conversation: every hop of it shares the cache key.
				promptCacheKey: promptCacheKeyOf(opts.req.subagentId, opts.req.type),
				// A subagent run is one turn: a rule found in its history is announced once
				secretNoticeScope: opts.req.subagentId,
				// The run repeats a failed hop itself, with its own budget: the SDK repeating under it would multiply the sends
				sdkMaxRetries: 0,
				onText: () => { },
				onFinalMessage: p => finish({ kind: 'final', fullText: p.fullText, toolCall: p.toolCall, usage: p.usage }),
				onError: e => finish({ kind: 'error', message: e.message || String(e) }),
				onAbort: () => finish({ kind: 'error', message: 'запрос прерван (отмена или лимит времени субагента)' }),
				// Subagents have their own quota + per-role accounting — keep their spend out of the
				// main-agent session budget (both the pre-send gate and the usage counter).
				excludeFromSessionBudget: true,
				logging: { loggingName: `Subagent/${opts.req.type}` },
			});
			if (requestId === null) { return; } // onError has already fired synchronously
			if (opts.deadlineAtMs > 0) {
				const remainingMs = Math.max(1_000, opts.deadlineAtMs - Date.now());
				timer = setTimeout(() => this._llm.abort(requestId), remainingMs);
			}
			// Audit A: parent cancellation kills the IN-FLIGHT request too, not just the next
			// hop — otherwise a disposed subagent still finishes (and pays for) this hop.
			cancelSub = opts.req.cancellationToken?.onCancellationRequested(() => this._llm.abort(requestId));
		});
	}

	/** Корень открытой папки; без открытой папки переносить и мерить не от чего. */
	private _workspaceRoot(): string | undefined {
		return this._workspaceContextService.getWorkspace().folders[0]?.uri.fsPath;
	}

	/**
	 * Files under a folder about to be deleted, relative to the run root; `undefined` for a file or a missing path
	 * A folder too large to enumerate is refused rather than deleted unchecked
	 */
	private async _folderContents(target: URI, runRoot: string | undefined): Promise<string[] | 'tooLarge' | undefined> {
		const root = await this._fileService.resolve(target).catch(() => undefined);
		if (!root?.isDirectory) {
			return undefined;
		}
		const files: string[] = [];
		const pending = [root];
		for (let folder = pending.pop(); folder; folder = pending.pop()) {
			const stat = folder.children ? folder : await this._fileService.resolve(folder.resource);
			for (const child of stat.children ?? []) {
				if (child.isDirectory && !child.isSymbolicLink) {
					pending.push(child);
				} else {
					files.push(this._runRelative(child.resource, runRoot));
					if (files.length > DELETE_SCOPE_FILE_LIMIT) {
						return 'tooLarge';
					}
				}
			}
		}
		return files;
	}

	/**
	 * Path relative to the run's own root — its worktree when isolated, the open folder otherwise.
	 *
	 * A path outside that root comes back as the absolute one, which no `paths` pattern matches —
	 * so a scoped step cannot reach out of the project at all. That is the intended answer, not an
	 * accident of normalisation.
	 *
	 * Границы записи шага пишутся путями проекта (`src/**`), поэтому мерить их от чужого корня
	 * нельзя: любой путь оказался бы «вне границ», и шаг не записал бы ничего.
	 */
	private _runRelative(uri: URI, runRoot: string | undefined): string {
		const root = runRoot || this._workspaceRoot();
		if (!root) { return uri.fsPath; }
		return relativeToRoot(root, uri.fsPath, !isLinux);
	}

	/**
	 * Настоящий путь цели, если он уводит из дерева прогона по ссылке, иначе `undefined`
	 *
	 * Цель записи часто ещё не существует, поэтому разрешается ближайшая существующая папка над ней:
	 * новые сегменты пути ссылками быть не могут
	 * Цель лексически вне дерева здесь не судится — туда ведут разрешённые пользователем папки
	 */
	private async _realTargetOutside(target: URI, runRoot: string): Promise<string | undefined> {
		const root = URI.file(runRoot);
		if (!isInsideRoot(root.fsPath, target.fsPath, !isLinux)) {
			return undefined;
		}
		const realRoot = (await this._fileService.realpath(root).catch(() => undefined))?.fsPath ?? root.fsPath;
		for (let probe = target; isInsideRoot(root.fsPath, probe.fsPath, !isLinux); probe = dirname(probe)) {
			const real = await this._fileService.realpath(probe).catch(() => undefined);
			if (real) {
				return isInsideRoot(realRoot, real.fsPath, !isLinux) ? undefined : real.fsPath;
			}
			if (isEqual(probe, root)) {
				break;
			}
		}
		return undefined;
	}

	/**
	 * Перенести пути вызова в дерево прогона. Правило чистое — см. `worktreeRebase.ts`.
	 */
	private _rebaseIntoRunRoot(params: unknown, runRoot: string | undefined): unknown {
		const workspaceRoot = this._workspaceRoot();
		if (!runRoot || !workspaceRoot) {
			return params;
		}
		return rebaseParamsIntoWorktree(params, workspaceRoot, runRoot, !isLinux);
	}

	private _invalidToolMessage(toolCall: RawToolCallObj, content: string): ChatMessage {
		// eslint-disable-next-line local/code-no-dangerous-type-assertions -- internal ToolMessage builder widened to the ChatMessage union
		return {
			role: 'tool', type: 'invalid_params', result: null,
			name: toolCall.name,
			content,
			id: toolCall.id || generateUuid(), rawParams: toolCall.rawParams, mcpServerName: undefined,
		} as ChatMessage;
	}

	/**
	 * Fold one role hop into the spend ledger, priced by the model the role actually ran on.
	 * Fire-and-forget and never fatal: a missing price must not interrupt the role, and an
	 * unknown price is recorded as unknown rather than as free (see `spendLedger`).
	 */
	private _recordSpend(model: ModelSelection | undefined, usage: LLMTokenUsage | undefined): void {
		if (!model || !usage || (!usage.promptTokens && !usage.completionTokens)) {
			return;
		}
		void (async () => {
			try {
				const { getModelCapabilities } = await import('../common/modelCapabilities.js');
				const capabilities = getModelCapabilities(model.providerName, model.modelName, this._settings.state.overridesOfModel);
				this._spendLedger.record({
					providerId: model.providerName,
					modelId: model.modelName,
					inputTokens: usage.promptTokens ?? 0,
					outputTokens: usage.completionTokens ?? 0,
					cachedInputTokens: usage.cachedInputTokens ?? 0,
					cacheWriteTokens: usage.cacheWriteTokens ?? 0,
					schemaTokens: usage.schemaTokensEst ?? 0,
					price: capabilities.cost,
				});
			} catch (err) {
				vibeLog.warn('subagentRunner', `расход роли не записан: ${err}`);
			}
		})();
	}

	private _outcome(req: SubagentRunRequest, status: 'success' | 'failed' | 'stopped', summary: string, artifacts: string[], tokensUsedEst: number, truncated: boolean, stopReason: string, touchedPaths: string[], transcript: readonly ChatMessage[], extra?: { stopCode?: SubagentStopReason; model?: ModelSelection; promptTokens?: number; completionTokens?: number; cachedTokens?: number }): SubagentRunOutcome {
		return {
			status,
			summary: summaryTail(summary, RESULT_SUMMARY_MAX_CHARS),
			artifacts: [...new Set(artifacts)],
			tokensUsedEst,
			truncated,
			stopReason,
			...(extra?.stopCode ? { stopCode: extra.stopCode } : {}),
			...(extra?.model && extra.model.providerName !== 'auto' ? { providerName: extra.model.providerName, modelName: extra.model.modelName } : {}),
			...(extra?.promptTokens ? { promptTokensUsed: extra.promptTokens } : {}),
			...(extra?.completionTokens ? { completionTokensUsed: extra.completionTokens } : {}),
			...(extra?.cachedTokens ? { cachedTokensUsed: extra.cachedTokens } : {}),
			...(req.type === 'explore' ? { exploreReport: buildExploreReport(touchedPaths, truncated) } : {}),
			transcript,
		};
	}
}

registerSingleton(IVibeSubagentRunner, VibeSubagentRunnerService, InstantiationType.Delayed);
