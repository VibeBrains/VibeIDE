/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { IVibeHarnessMetricsService } from './vibeHarnessMetricsService.js';import { vibeLog } from '../common/vibeLog.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { Schemas } from '../../../../base/common/network.js';
import * as resources from '../../../../base/common/resources.js';
import { resolveAgentPath } from '../common/agentPathResolution.js';
import { toolParamUri } from '../common/toolParamUri.js';
import { placePhysicalPath, PhysicalPathProbe, resolvePhysicalEntry, resolvePhysicalPath } from '../common/agentPhysicalPath.js';
import { isProtectedAgentConfigPath } from '../common/agentConfigWriteGuard.js';
import { IFileService, TooLargeFileOperationError } from '../../../../platform/files/common/files.js';
import { IVibeConstraintsService, ConstraintViolationError } from '../common/vibeConstraintsService.js';
import { IVibeExternalAccessService, ExternalAccessRequiredError, SourceFolderReadOnlyError } from '../common/vibeExternalAccessService.js';
import { IVibeGitReadService } from '../common/vibeideSCMTypes.js';
import { buildUiKitDraft, UiKitSourceFile } from '../common/designContext/uiKitDraft.js';
import { extractReplaceSides, findReinventedComponents, findReinventedInRewrite, renderReinventedWarning } from '../common/designContext/reinventedComponents.js';
import { touchesUi } from '../common/designReview/designHookPolicy.js';
import { IVibePromptGuardService } from '../common/vibePromptGuardService.js';
import { IVibePerFilePermissionsService } from '../common/vibePerFilePermissionsService.js';
import { IVibeIgnoreService } from './vibeIgnoreService.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { buildToolCallAudit } from '../common/toolCallAudit.js';
import { approvalTypeOfBuiltinToolName } from '../common/prompt/tools/index.js';
import { CODE_MODE_MAX_SCRIPT_CHARS, CODE_MODE_MAX_OUTPUT_CHARS, CODE_MODE_SETTING_ENABLED, CODE_MODE_SETTING_TIMEOUT_SEC, buildCodeModeReport, codeModeLimits, codeModeNeedsApproval, codeModeToolRefusal } from '../common/codeMode/codeMode.js';
import { IVibeCodeModeSandboxService } from '../common/codeMode/codeModeSandboxService.js';
import { codeModeErrorMessage } from '../common/codeMode/codeModeIpc.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IVibeTaskLedgerService } from './vibeTaskLedgerService.js';
import { Task, TaskStatus } from '../common/taskLedger/taskModel.js';
import { QueryBuilder } from '../../../services/search/common/queryBuilder.js';
import { ISearchService } from '../../../services/search/common/search.js';
import { IEditCodeService } from './editCodeServiceInterface.js';
import { ITerminalToolService } from './terminalToolService.js';
import { LintErrorItem, BuiltinToolCallParams, BuiltinToolResultType, BuiltinToolName, TerminalResolveReason, IBuiltinToolCallOptions } from '../common/toolsServiceTypes.js';
import { IVibeideModelService } from '../common/vibeideModelService.js';
import { IErrorDetectionService } from '../common/errorDetectionService.js';
import { blocksApply, captureFileBase, FileBaseSignature, FileBaseSource, FileBaseVerdict, verifyFileBase } from '../common/fileBaseSignature.js';
import { IRepoIndexerService } from './repoIndexerService.js';
import { EndOfLinePreference } from '../../../../editor/common/model.js';
import { DocumentSymbol } from '../../../../editor/common/languages.js';
import { IVibeideCommandBarService } from './vibeideCommandBarService.js';
import { computeDirectoryTree1Deep, IDirectoryStrService, stringifyDirectoryTree1Deep } from '../common/directoryStrService.js';
import { IMarkerService, MarkerSeverity } from '../../../../platform/markers/common/markers.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { timeout } from '../../../../base/common/async.js';
import { RawToolParamsObj } from '../common/sendLLMMessageTypes.js';
import { availableTools, InternalToolInfo, MAX_CHILDREN_URIs_PAGE, MAX_FILE_CHARS_PAGE, MAX_TERMINAL_BG_COMMAND_TIME, MAX_TERMINAL_INACTIVE_TIME, READ_FILE_DEFAULT_LINE_LIMIT, READ_FILE_LARGE_FILE_CHARS, READ_FILE_LARGE_FILE_WINDOW_CHARS, READ_FILE_MAX_LINE_LIMIT, ORIGINAL, DIVIDER, FINAL } from '../common/prompt/prompts.js';
import { searchTools, TOOL_SEARCH_MAX_RESULTS_DEFAULT, TOOL_SEARCH_MAX_RESULTS_LIMIT, TOOL_SEARCH_TOOL_NAME } from '../common/prompt/toolDeferral.js';
import { IMCPService } from '../common/mcpService.js';
import { agentWorktreeRootOf, parseSlotEnvFile, WORKTREE_SLOT_ENV_FILE } from '../common/worktreeSlots.js';
import { WORKTREE_DIR } from '../common/worktreeNaming.js';
import { IVibeideSettingsService } from '../common/vibeideSettingsService.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IRequestService, asJson, asTextOrError } from '../../../../platform/request/common/request.js';
import { IAgentNetworkFilterService } from '../../../../platform/networkFilter/common/networkFilterService.js';
import { IWebContentExtractorService } from '../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { LRUCache } from '../../../../base/common/map.js';
import { OfflinePrivacyGate } from '../common/offlinePrivacyGate.js';
import { INLShellParserService } from '../common/nlShellParserService.js';
import { ISecretDetectionService } from '../common/secretDetectionService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { analyzeShellLine } from '../common/nlShellSafetyAnalyzer.js';
import { commandPathsOutsideScope, describeOutsidePaths } from '../common/commandPathsOutsideScope.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { ChatPermissionMode, toolCallFactsOf } from '../common/chatPermissionMode.js';
import { ReviewChecklist } from '../common/chatThreadServiceTypes.js';
import { HANDOFF_DIR, renderHandoff, validateHandoff } from '../common/agentHandoff.js';
import { LEARNING_DIR, LESSONS_SUBDIR, MISSION_FILE, NOTES_FILE, RECORDS_SUBDIR, RESOURCES_FILE, renderRecord, summarizeLearning, type IDifficultyThresholds, type ILearningRecord } from '../common/learningWorkspace.js';
import { IVibeOutputArchiveService } from '../common/vibeOutputArchiveService.js';
import { DEFAULT_COUPLING_THRESHOLDS, bugHistory, changedFilesFromStat, coupledWith, parseCommitLog, renderCoupling, type ICouplingThresholds } from '../common/changeCoupling.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { localize } from '../../../../nls.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { IVibeCodeGraphService } from './codeGraph/vibeCodeGraphService.js';
import { IVibeCallIndexService } from './codeGraph/vibeCallIndexService.js';
import { IVibeDesignScanService, unreachableReasonOf } from './designReview/vibeDesignScanService.js';
import { IVibeDesignContextService } from './designContext/vibeDesignContextService.js';
import { IVibeTextSlopService } from '../common/textSlop/vibeTextSlopService.js';
import { IVibeWatchMediaService } from '../common/video/vibeWatchMediaService.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { isRemoteVideoInput } from '../common/video/vibeVideoTools.js';
import { renderSlopReport } from '../common/textSlop/slopRender.js';
import { AgentReadRules, agentMayReadByRules } from '../common/agentReadPolicy.js';
import { Finding, ViewportLabel, mergeViewportFindings, reviewDesign, summarize } from '../common/designReview/designSlopRules.js';
import { formatCouncilResult } from '../common/modelCouncil.js';
import { IVibeModelCouncilService } from './vibeModelCouncilService.js';
import { ALL_RULE_IDS, RULE_META, canonicalRuleId } from '../common/designReview/ruleIds.js';
import { DESIGN_PLATFORMS, renderDesignSystem, renderProductContext, unknownAcceptedDrift } from '../common/designContext/designContextFile.js';
import { digestSnapshot } from '../common/designContext/summariseSnapshot.js';
import { CodeGraph, fileNodeId, symbolNodeId } from '../common/codeGraph/vibeCodeGraph.js';
import { analyzeCodeGraph, renderReport } from '../common/codeGraph/codeGraphAnalysis.js';
import { Position } from '../../../../editor/common/core/position.js';
import { Range } from '../../../../editor/common/core/range.js';

import { IVibeAgentTerritorialLockService } from './vibeAgentTerritorialLockService.js';
import { IAuditLogService } from '../common/auditLogService.js';

import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { formatProvenanceMarker, isKnownProvenanceLanguage, shouldMarkProvenance } from '../common/vibeAiProvenanceConfiguration.js';
import { IGitAutoStashService } from '../common/gitAutoStashService.js';
import { decideAutoStash } from '../common/autoStashPolicy.js';
import {
	MetricDirection,
	OptimizationVerdict,
	consecutiveFailures,
	decideOptimization,
	describeVerdict,
	readMeasurement,
	type IOptimizationAttempt,
	type MetricContract,
} from '../common/metricOptimization.js';
import { getDocsFiles, searchVibeDocs } from '../common/vibeDocsIndex.js';
import { ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { detectShellMisuse, ToolValidationError, truncateHeadTail, looksLikeShellAwaitingInput, formatTerminalTimeoutNotice, clampLineWindowToCharBudget } from '../common/toolHardening.js';
import { IShellHardeningService } from './shellHardeningService.js';
import { ILLMMessageService } from '../common/sendLLMMessageService.js';
import { parseModelRef } from '../common/pipeline/vibePipelineFile.js';
import { cleanHtmlForExtraction, extractionRequestBody, isUsableSchema, parseExtractionAnswer } from '../common/structuredExtraction.js';
import { ModelSelection, ProviderName } from '../common/vibeideSettingsTypes.js';

// tool use for AI
type ValidateBuiltinParams = { [T in BuiltinToolName]: (p: RawToolParamsObj) => BuiltinToolCallParams[T] };
type CallBuiltinTool = { [T in BuiltinToolName]: (p: BuiltinToolCallParams[T], opts?: IBuiltinToolCallOptions) => Promise<{ result: BuiltinToolResultType[T] | Promise<BuiltinToolResultType[T]>; interruptTool?: () => void }> };
type BuiltinToolResultToString = { [T in BuiltinToolName]: (p: BuiltinToolCallParams[T], result: Awaited<BuiltinToolResultType[T]>) => string };

/**
 * Permissive view over a single text-search result. Search backends have returned
 * slightly different shapes across versions (modern `rangeLocations` vs legacy
 * `range`/`rangeStart*`), so each field is optional and probed defensively at runtime.
 */
interface TextSearchResultProbe {
	preview?: { text?: string };
	rangeLocations?: { source?: { startLineNumber?: number; startColumn?: number } }[];
	rangeStartLineNumber?: number;
	rangeStartColumn?: number;
	range?: { startLineNumber?: number; startColumn?: number };
}

/** Subset of the DuckDuckGo Instant Answer API JSON response that the web-search tool reads. */
interface DuckDuckGoInstantAnswer {
	AbstractText?: string;
	Heading?: string;
	AbstractURL?: string;
	RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
}


/** Режимы, в которых правку не спрашивают по одной: блокировка территории тогда только пишется в аудит */
const EDIT_APPROVAL_FREE_PERMISSION_MODES: readonly ChatPermissionMode[] = ['edits', 'auto', 'bypass'];

const isFalsy = (u: unknown) => {
	return !u || u === 'null' || u === 'undefined';
};

const validateStr = (argName: string, value: unknown) => {
	if (value === null) { throw new Error(`Invalid LLM output: ${argName} was null.`); }
	if (typeof value !== 'string') { throw new Error(`Invalid LLM output format: ${argName} must be a string, but its type is "${typeof value}". Full value: ${JSON.stringify(value)}.`); }
	return value;
};


/**
 * Validates a URI string and converts it to a URI object.
 * Now includes workspace validation for safety in Agent Mode.
 */
const validateURI = (uriStr: unknown, workspaceContextService?: IWorkspaceContextService, requireWorkspace: boolean = true, accessKind: 'read' | 'write' = 'read', isAllowedOutside?: (uri: URI) => boolean) => {
	if (uriStr === null) { throw new Error(`Invalid LLM output: uri was null.`); }
	if (typeof uriStr !== 'string') { throw new Error(`Invalid LLM output format: Provided uri must be a string, but it's a(n) ${typeof uriStr}. Full value: ${JSON.stringify(uriStr)}.`); }

	// Resolved BEFORE any check, and the resolved URI is returned: the boundary below and the tool
	// that acts afterwards must name the same file. See `resolveAgentPath` for why `..` used to slip by.
	const roots = workspaceContextService?.getWorkspace().folders.map(folder => ({ uri: folder.uri, name: folder.name })) ?? [];
	const uri = resolveAgentPath(uriStr, roots);

	// Workspace-boundary enforcement. Whether reads/writes outside the open
	// workspace are allowed is config-driven (the caller passes the resolved
	// `requireWorkspace`); `accessKind` only selects which setting key the
	// denial message names, so the user can copy-paste it into Settings search.
	if (requireWorkspace && workspaceContextService) {
		const isInWorkspace = workspaceContextService.isInsideWorkspace(uri);
		// O.13 — a user-pre-authorized external folder (Variant A) bypasses the block. Otherwise
		// throw the TYPED error: the tool-dispatch layer (Variant B) catches it, prompts the user
		// async, and re-validates on approval. Uncaught → access is denied (fail-closed).
		if (!isInWorkspace && !isAllowedOutside?.(uri)) {
			throw new ExternalAccessRequiredError(uri, accessKind);
		}
	}

	return uri;
};

const validateOptionalStr = (argName: string, str: unknown) => {
	if (isFalsy(str)) { return null; }
	return validateStr(argName, str);
};


const validatePageNum = (pageNumberUnknown: unknown) => {
	if (!pageNumberUnknown) { return 1; }
	const parsedInt = Number.parseInt(pageNumberUnknown + '');
	if (!Number.isInteger(parsedInt)) { throw new Error(`Page number was not an integer: "${pageNumberUnknown}".`); }
	if (parsedInt < 1) { throw new Error(`Invalid LLM output format: Specified page number must be 1 or greater: "${pageNumberUnknown}".`); }
	return parsedInt;
};

const validateNumber = (numStr: unknown, opts: { default: number | null }) => {
	if (typeof numStr === 'number') { return numStr; }
	if (isFalsy(numStr)) { return opts.default; }

	if (typeof numStr === 'string') {
		const parsedInt = Number.parseInt(numStr + '');
		if (!Number.isInteger(parsedInt)) { return opts.default; }
		return parsedInt;
	}

	return opts.default;
};

const validateProposedTerminalId = (terminalIdUnknown: unknown) => {
	if (!terminalIdUnknown) { throw new Error(`A value for terminalID must be specified, but the value was "${terminalIdUnknown}"`); }
	const terminalId = terminalIdUnknown + '';
	return terminalId;
};

const validateBoolean = (b: unknown, opts: { default: boolean }) => {
	if (typeof b === 'string') {
		if (b === 'true') { return true; }
		if (b === 'false') { return false; }
	}
	if (typeof b === 'boolean') {
		return b;
	}
	return opts.default;
};


const checkIfIsFolder = (uriStr: string) => {
	uriStr = uriStr.trim();
	if (uriStr.endsWith('/') || uriStr.endsWith('\\')) { return true; }
	return false;
};

/** A background command that has stopped running, reported the moment it stops. */
export interface IBackgroundCommandExit {
	readonly backgroundId: string;
	readonly command: string;
	/** How it ended — `done` with an exit code, or `timeout` when the cap ran out. */
	readonly resolveReason: TerminalResolveReason;
	readonly durationMs: number;
}

export interface IToolsService {
	readonly _serviceBrand: undefined;
	validateParams: ValidateBuiltinParams;
	callTool: CallBuiltinTool;
	stringOfResult: BuiltinToolResultToString;
	/**
	 * Fires when a command started with `run_in_background` stops on its own.
	 *
	 * Deliberately NOT fired for a command the agent killed itself: it already knows, and a
	 * notice about its own action would be noise. The event carries no output — whoever reacts
	 * decides whether the output is worth reading, and reading it costs a terminal round-trip.
	 */
	readonly onDidBackgroundCommandExit: Event<IBackgroundCommandExit>;
}

export const IToolsService = createDecorator<IToolsService>('ToolsService');

/** Setting naming the model the `extract_structured` tool calls, as `провайдер/модель`. */
const EXTRACT_MODEL_KEY = 'vibeide.extract.model';

/** How long one extraction may take. A page of HTML is a long prompt, but not a minute-and-a-half one. */
const EXTRACT_TIMEOUT_MS = 90_000;

/**
 * The most `vibe_text_slop_check` reads: bytes of a file, characters of a text. The detector runs in the window at
 * about a millisecond per kilobyte, so a log named `.md` would hold the window for seconds; prose is far below this.
 */
const TEXT_SLOP_MAX_SIZE = 1024 * 1024;

export class ToolsService extends Disposable implements IToolsService {

	readonly _serviceBrand: undefined;

	private readonly _onDidBackgroundCommandExit = this._register(new Emitter<IBackgroundCommandExit>());
	readonly onDidBackgroundCommandExit: Event<IBackgroundCommandExit> = this._onDidBackgroundCommandExit.event;

	public validateParams: ValidateBuiltinParams;
	public callTool: CallBuiltinTool;
	public stringOfResult: BuiltinToolResultToString;

	private readonly _webSearchCache = new LRUCache<string, { results: Array<{ title: string; snippet: string; url: string }>; timestamp: number }>(100);
	private readonly _browseCache = new LRUCache<string, { content: string; title?: string; url: string; metadata?: { publishedDate?: string }; timestamp: number }>(100);
	private readonly _cacheTTL = 60 * 60 * 1000; // 1 hour
	private readonly _offlineGate: OfflinePrivacyGate;
	// Tracks which files were read in this session so edit_file can require a prior read
	// (Claude-Code-style "must read before edit" guard). Persists for the lifetime of the singleton.
	// The value is the content signature at read time, which additionally lets the write path prove
	// the file has not changed underneath the agent since — see `fileBaseSignature.ts`.
	private readonly _filesReadInSession = new Map<string, FileBaseSignature>();

	/**
	 * Состояние цикла оптимизации по метрике: с чем сравнивать и что уже пробовали.
	 *
	 * Живёт в сервисе, а не в контексте модели, намеренно — это ровно то, что агент не должен
	 * иметь возможности переписать. База сбрасывается новым замером `baseline` и сдвигается
	 * только за удержанной правкой.
	 */
	private _optimizationBaseline: number | undefined;
	private _optimizationAttempts: IOptimizationAttempt[] = [];
	// Tracks pending background commands so kill_background_command can address them.
	private readonly _backgroundCommands = new Map<string, { persistentTerminalId: string; command: string; startedAt: number; exitedAt?: number }>();

	constructor(
		@IVibeTaskLedgerService private readonly _vibeTaskLedgerService: IVibeTaskLedgerService,
		@IVibeHarnessMetricsService private readonly _harnessMetrics: IVibeHarnessMetricsService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@ISearchService searchService: ISearchService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IVibeideModelService vibeideModelService: IVibeideModelService,
		@IEditCodeService editCodeService: IEditCodeService,
		@ITerminalToolService private readonly terminalToolService: ITerminalToolService,
		@IVibeideCommandBarService private readonly commandBarService: IVibeideCommandBarService,
		@IDirectoryStrService private readonly directoryStrService: IDirectoryStrService,
		@IMarkerService private readonly markerService: IMarkerService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IVibeideSettingsService private readonly vibeideSettingsService: IVibeideSettingsService,
		@INotificationService private readonly notificationService: INotificationService,
		@IRequestService private readonly requestService: IRequestService,
		@IWebContentExtractorService private readonly webContentExtractorService: IWebContentExtractorService,
		@IRepoIndexerService private readonly repoIndexerService: IRepoIndexerService,
		@INLShellParserService private readonly nlShellParserService: INLShellParserService,
		@ISecretDetectionService private readonly secretDetectionService: ISecretDetectionService,
		@IDialogService private readonly dialogService: IDialogService,
		@IEditorService private readonly editorService: IEditorService,
		@ILanguageFeaturesService private readonly languageFeaturesService: ILanguageFeaturesService,
		@IVibeCodeGraphService private readonly codeGraphService: IVibeCodeGraphService,
		@IVibeCallIndexService private readonly callIndexService: IVibeCallIndexService,
		@IVibeDesignScanService private readonly designScanService: IVibeDesignScanService,
		@IVibeDesignContextService private readonly designContextService: IVibeDesignContextService,
		@IVibeTextSlopService private readonly textSlopService: IVibeTextSlopService,
		@IVibeModelCouncilService private readonly modelCouncilService: IVibeModelCouncilService,
		@IVibeConstraintsService private readonly vibeConstraintsService: IVibeConstraintsService,
		@IVibePromptGuardService private readonly vibePromptGuardService: IVibePromptGuardService,
		@IVibePerFilePermissionsService private readonly vibePermissionsService: IVibePerFilePermissionsService,
		@IVibeAgentTerritorialLockService private readonly _agentTerritorialLockService: IVibeAgentTerritorialLockService,
		@IAuditLogService private readonly _auditLogService: IAuditLogService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IGitAutoStashService private readonly _gitAutoStashService: IGitAutoStashService,
		@ITextFileService private readonly _textFileService: ITextFileService,
		@IErrorDetectionService private readonly _errorDetectionService: IErrorDetectionService,
		@IShellHardeningService private readonly _shellHardeningService: IShellHardeningService,
		@IVibeExternalAccessService private readonly _externalAccess: IVibeExternalAccessService,
		@IVibeGitReadService private readonly _gitRead: IVibeGitReadService,
		@IVibeOutputArchiveService private readonly _outputArchive: IVibeOutputArchiveService,
		@IVibeIgnoreService vibeIgnoreService: IVibeIgnoreService,
		@IAgentNetworkFilterService private readonly _networkFilter: IAgentNetworkFilterService,
		@ILLMMessageService private readonly _llmMessageService: ILLMMessageService,
		@IVibeWatchMediaService private readonly watchMediaService: IVibeWatchMediaService,
		@IPathService private readonly pathService: IPathService,
		// Песочницы нет в веб-сборке: там Code Mode просто не может выполнить скрипт
		@IVibeCodeModeSandboxService private readonly _codeModeSandbox: IVibeCodeModeSandboxService,
		// Кандидаты `tool_search` — тот же список MCP, что рендерер передаёт в запрос
		@IMCPService private readonly _mcpService: IMCPService,
	) {
		super();
		this._offlineGate = new OfflinePrivacyGate();
		const queryBuilder = instantiationService.createInstance(QueryBuilder);

		// Time-cap a fileSearch so a best-effort "locate this file by basename" lookup on a
		// hallucinated/missing path can't hang the Extension Host scanning a huge repo with an
		// uncancellable search. model-stalls #013: read_file on a non-existent path froze the EH
		// ~9.4 min via `fileSearch(..., CancellationToken.None)`. On OUR timeout it returns the
		// partial result if the backend yields one, or an empty result if the backend throws on
		// cancellation — either way the caller treats it as "not found" and fails fast.
		// Scan time-budget (ms), user-configurable via `vibeide.agent.scanTimeoutMs`. Shared by the
		// broad file-search tools (glob / search_pathnames_only) and get_dir_tree. Clamped defensively.
		const scanTimeoutMs = () => Math.max(1_000, Math.min(120_000, this._configurationService.getValue<number>('vibeide.agent.scanTimeoutMs') ?? 10_000));

		// Search-backend (ripgrep) hardening: rg can fail INTERMITTENTLY even when present — a
		// realtime AV/EDR scan holds a lock on rg.exe and the spawn throws `ENOENT` (observed on a
		// corporate machine in a clean session). Two defenses, both config-driven (no hardcode):
		//   (1) auto-retry the spawn `vibeide.tools.searchBackendRetries` times with a short delay;
		//   (2) on exhaustion, surface a CLEAR error instead of an empty result, so the model treats
		//       it as "backend down, retry / navigate" rather than "no matches" and stops thrashing.
		const SEARCH_BACKEND_RETRIES_DEFAULT = 1;
		const SEARCH_BACKEND_RETRY_DELAY_MS_DEFAULT = 150;
		const searchBackendRetries = () => Math.max(0, Math.min(5, this._configurationService.getValue<number>('vibeide.tools.searchBackendRetries') ?? SEARCH_BACKEND_RETRIES_DEFAULT));
		const searchBackendRetryDelayMs = () => Math.max(0, Math.min(5_000, this._configurationService.getValue<number>('vibeide.tools.searchBackendRetryDelayMs') ?? SEARCH_BACKEND_RETRY_DELAY_MS_DEFAULT));

		// read_file output-size limits — `vibeide.tools.*` with the prompts.ts constant as default
		// and a defensive clamp. These govern how much file content one read injects into the model's
		// context = direct token cost; exposed so users on tight or very large context windows can tune.
		const readFileDefaultLineLimit = () => Math.max(1, Math.min(100_000, this._configurationService.getValue<number>('vibeide.tools.readFileDefaultLineLimit') ?? READ_FILE_DEFAULT_LINE_LIMIT));
		const readFileMaxLineLimit = () => Math.max(1, Math.min(1_000_000, this._configurationService.getValue<number>('vibeide.tools.readFileMaxLineLimit') ?? READ_FILE_MAX_LINE_LIMIT));
		const readFileMaxCharsPerPage = () => Math.max(10_000, Math.min(5_000_000, this._configurationService.getValue<number>('vibeide.tools.readFileMaxCharsPerPage') ?? MAX_FILE_CHARS_PAGE));
		const largeFileThresholdChars = () => Math.max(10_000, Math.min(5_000_000, this._configurationService.getValue<number>('vibeide.tools.largeFileThresholdChars') ?? READ_FILE_LARGE_FILE_CHARS));
		const largeFileWindowChars = () => Math.max(5_000, Math.min(2_000_000, this._configurationService.getValue<number>('vibeide.tools.largeFileWindowChars') ?? READ_FILE_LARGE_FILE_WINDOW_CHARS));
		const preApplyVerificationEnabled = () => this._configurationService.getValue<boolean>('vibeide.tools.preApplyVerification') ?? true;
		const isSearchBackendUnavailable = (e: unknown): boolean => {
			const msg = e instanceof Error ? e.message : String(e ?? '');
			return /ENOENT|spawn|ripgrep|\brg(\.exe)?\b/i.test(msg);
		};
		const SEARCH_BACKEND_UNAVAILABLE_MSG = 'Поисковый backend (ripgrep) временно недоступен — вероятно, антивирус/EDR держит блокировку на rg.exe. Повтори ЭТОТ ЖЕ запрос; если повторяется — поиск по содержимому сейчас недоступен, используй read_file/ls_dir для навигации.';
		const withSearchRetry = async <T,>(run: () => Promise<T>): Promise<T> => {
			const max = searchBackendRetries();
			for (let attempt = 0; ; attempt++) {
				try { return await run(); }
				catch (e) {
					if (isSearchBackendUnavailable(e) && attempt < max) {
						await new Promise<void>(resolve => setTimeout(resolve, searchBackendRetryDelayMs()));
						continue;
					}
					throw e;
				}
			}
		};

		const fileSearchCapped = async (query: Parameters<typeof searchService.fileSearch>[0], timeoutMs = scanTimeoutMs()) => {
			const cts = new CancellationTokenSource();
			let timedOut = false;
			const timer = setTimeout(() => { timedOut = true; cts.cancel(); }, timeoutMs);
			try { return await withSearchRetry(() => searchService.fileSearch(query, cts.token)); }
			catch (e) {
				// Some search backends THROW on cancellation rather than returning partial
				// results. On OUR timeout that is expected — return an empty result so the
				// caller fails fast ("not found") instead of surfacing a raw cancel error.
				// limitHit:true on timeout so callers can tell "search too broad / timed out" apart from
				// "genuinely no matches" and hint the model to narrow (D.21).
				if (timedOut) { return { results: [], messages: [], limitHit: true }; }
				// Backend down (rg spawn failed after retries) — surface a clear, actionable error
				// instead of a raw `ENOENT`, so the model retries/navigates rather than thrashing.
				if (isSearchBackendUnavailable(e)) { throw new Error(SEARCH_BACKEND_UNAVAILABLE_MSG); }
				throw e;
			}
			finally { clearTimeout(timer); cts.dispose(); }
		};

		// Upper bound on glob matches. A broad pattern (**/*) on a large repo otherwise enumerates the
		// whole tree; capping makes the backend stop early and return fast. 10 pages of MAX_CHILDREN_URIs_PAGE.
		const GLOB_MAX_RESULTS = MAX_CHILDREN_URIs_PAGE * 10;
		// Карта UI: сколько файлов вообще смотреть и насколько большой файл ещё имеет смысл читать.
		// Ограничения нужны обе: без первого сбор карты на большом репозитории превращается в обход
		// всего дерева, без второго один сгенерированный бандл съедает весь бюджет чтения.
		const UI_KIT_MAX_FILES = 400;
		const UI_KIT_MAX_FILE_BYTES = 300_000;

		// Workspace-boundary policy — config-driven (see vibeAgentBehaviorConfiguration.ts).
		// Reads default-allowed (`allowReadOutsideWorkspace`=true), writes default-blocked
		// (`allowWriteOutsideWorkspace`=false). The helpers resolve the "must stay inside
		// workspace" flag at call time and tag the access kind for the denial message.
		const requireWorkspaceForRead = (): boolean =>
			this._configurationService.getValue<boolean>('vibeide.agent.allowReadOutsideWorkspace') === false;
		const requireWorkspaceForWrite = (): boolean =>
			this._configurationService.getValue<boolean>('vibeide.agent.allowWriteOutsideWorkspace') !== true;
		// Read and write ask separately: a reference folder answers yes to one and no to the other.
		const isAllowedToRead = (u: URI) => this._externalAccess.isAllowed(u, 'read');
		const isAllowedToWrite = (u: URI) => this._externalAccess.isAllowed(u, 'write');
		const validateReadURI = (u: unknown) => validateURI(u, workspaceContextService, requireWorkspaceForRead(), 'read', isAllowedToRead);
		// Source folders are refused AFTER the workspace check, and unlike it they apply inside the
		// workspace too: the raw material the agent generates knowledge from lives in the repo, and
		// the one file that must survive is the one being read. Not an `ExternalAccessRequiredError`
		// on purpose — that error means "ask the user"; this one is a standing decision the user
		// already made, so there is nothing to ask.
		const validateWriteURI = (u: unknown) => {
			const uri = validateURI(u, workspaceContextService, requireWorkspaceForWrite(), 'write', isAllowedToWrite);
			if (this._externalAccess.isSourceReadOnly(uri)) { throw new SourceFolderReadOnlyError(uri); }
			return uri;
		};
		// Agent path policy, applied where the file is actually touched.
		//
		// validateReadURI/validateWriteURI check the path AS WRITTEN (resolved lexically) and stay where
		// they are: only there can a refusal still turn into a question to the user. But a path is not a
		// file — a symlink gives one file several names, and every deny rule must hold for each of them.
		// So each file tool passes its path through `gateRead` or `gateWrite` before it touches the disk,
		// and since every dispatcher (chat, subagents, the HTTP API) reaches the disk through the tools,
		// none of them can go around it. The rule sets live here once: before this, deletes and creates
		// skipped constraints.json, edits skipped permissions.json, and no read tool asked either file.
		const physicalProbe: PhysicalPathProbe = { exists: u => fileService.exists(u), realpath: u => fileService.realpath(u) };
		/**
		 * Every name the file behind an agent path answers to. Deny rules ask all of them; allow rules
		 * ask `seen` — where the file really lands, spelled against the workspace roots the user sees.
		 * `outside` is set when a symlink took the file out of every workspace root.
		 */
		const namesOfAgentPath = async (uri: URI, entryOnly: boolean): Promise<{ all: readonly URI[]; seen: URI; outside?: URI }> => {
			if (uri.scheme !== Schemas.file) { return { all: [uri], seen: uri }; }
			// A delete removes the entry, not what it points at: a link inside the project may go even
			// when its target lies elsewhere, so only the folder the entry sits in is resolved.
			const physical = entryOnly ? await resolvePhysicalEntry(uri, physicalProbe) : await resolvePhysicalPath(uri, physicalProbe);
			if (physical.kind === 'unsupported') { return { all: [uri], seen: uri }; }
			if (physical.kind === 'unresolvable') {
				throw new Error(localize('vibeide.agentPath.unresolvable', "Операция отклонена: путь {0} не удалось развернуть на диске ({1}) — это висячая символическая ссылка или нет прав её прочитать. Неизвестно, какой файл она затронула бы.", uri.fsPath, physical.at.fsPath));
			}
			if (resources.isEqual(physical.uri, uri)) { return { all: [uri], seen: uri }; }
			// Roots are resolved too: on the owner's machine the root itself is reached through a
			// symlink, and a resolved file compared with an unresolved root would be outside every time.
			const roots = await Promise.all(workspaceContextService.getWorkspace().folders.map(async folder => ({
				seen: folder.uri,
				real: (await fileService.realpath(folder.uri).catch(() => undefined)) ?? folder.uri,
			})));
			const placed = placePhysicalPath(physical.uri, roots);
			const all = [uri, placed.seen, physical.uri].filter((name, i, list) => list.findIndex(other => resources.isEqual(other, name)) === i);
			return { all, seen: placed.seen, outside: placed.inside ? undefined : physical.uri };
		};
		const gateRead = async (uri: URI): Promise<readonly URI[]> => {
			const names = await namesOfAgentPath(uri, false);
			if (names.outside && requireWorkspaceForRead() && !isAllowedToRead(names.outside)) {
				throw new Error(localize('vibeide.agentPath.readOutside', "Чтение отклонено: путь {0} через символическую ссылку ведёт в {1} — это вне рабочей области. Разрешите папку явно или включите `vibeide.agent.allowReadOutsideWorkspace`.", uri.fsPath, names.outside.fsPath));
			}
			for (const name of names.all) {
				try {
					this.vibeConstraintsService.checkReadAllowed(name.fsPath);
				} catch (e) {
					if (e instanceof ConstraintViolationError) {
						throw new Error(localize('vibeide.agentPath.constraintRead', "Чтение {0} запрещено правилом .vibe/constraints.json: {1}", name.fsPath, e.constraint.message || e.constraint.pattern || e.constraint.type));
					}
					throw e;
				}
				if (this.vibePermissionsService.isDenied(name.fsPath, 'read')) {
					throw new Error(localize('vibeide.agentPath.permissionsDenyRead', "Чтение {0} запрещено списком deny_read в .vibe/permissions.json.", name.fsPath));
				}
			}
			if (!this.vibePermissionsService.canRead(names.seen.fsPath)) {
				throw new Error(localize('vibeide.agentPath.permissionsAllowRead', "Чтение {0} не разрешено: путь не входит в список allow_read в .vibe/permissions.json.", names.seen.fsPath));
			}
			return names.all;
		};
		const gateWrite = async (uri: URI, entryOnly = false): Promise<void> => {
			const names = await namesOfAgentPath(uri, entryOnly);
			// Конфигурация агента — не его файл: даже если рабочая область разрешает запись, а
			// symlink привёл к другому имени, все имена проверяются здесь и отказ не спрашивает
			const home = await this.pathService.userHome().catch(() => undefined);
			const workspaceRoots = workspaceContextService.getWorkspace().folders.map(folder => folder.uri.fsPath);
			for (const name of names.all) {
				const protectedReason = isProtectedAgentConfigPath(name.fsPath, { workspaceRoots, home: home?.fsPath });
				if (protectedReason) {
					throw new Error(protectedReason);
				}
			}
			if (names.outside && requireWorkspaceForWrite() && !isAllowedToWrite(names.outside)) {
				throw new Error(localize('vibeide.agentPath.writeOutside', "Запись отклонена: путь {0} через символическую ссылку ведёт в {1} — это вне рабочей области. Разрешите папку явно или включите `vibeide.agent.allowWriteOutsideWorkspace`, если так и задумано.", uri.fsPath, names.outside.fsPath));
			}
			for (const name of names.all) {
				if (this._externalAccess.isSourceReadOnly(name)) { throw new SourceFolderReadOnlyError(name); }
				try {
					this.vibeConstraintsService.checkWriteAllowed(name.fsPath);
				} catch (e) {
					if (e instanceof ConstraintViolationError) {
						throw new Error(localize('vibeide.agentPath.constraintWrite', "Запись в {0} запрещена правилом .vibe/constraints.json: {1}", name.fsPath, e.constraint.message || e.constraint.pattern || e.constraint.type));
					}
					throw e;
				}
				if (this.vibePermissionsService.isDenied(name.fsPath, 'write')) {
					throw new Error(localize('vibeide.agentPath.permissionsDenyWrite', "Запись в {0} запрещена списком deny_write в .vibe/permissions.json.", name.fsPath));
				}
			}
			if (!this.vibePermissionsService.canWrite(names.seen.fsPath)) {
				throw new Error(localize('vibeide.agentPath.permissionsAllowWrite', "Запись в {0} не разрешена: путь не входит в список allow_write в .vibe/permissions.json.", names.seen.fsPath));
			}
		};
		// Search results arrive by the hundred and are real files: agent search does not follow
		// symlinks (`agentSearchScope`), so below the root a result's name is the file itself and the
		// read rules can be asked about it directly — the rules of `gateRead`, without a disk round trip
		// per result. `.vibe/ignore` included: search is the other half of what it governs.
		const readRules: AgentReadRules = { ignore: vibeIgnoreService, constraints: this.vibeConstraintsService, permissions: this.vibePermissionsService };
		const isReadableResult = (u: URI): boolean => agentMayReadByRules(u, readRules);
		// Agent search never follows symlinks — ripgrep's own default, overriding `search.followSymlinks`
		// for the agent only. A followed link turns a search into a walk through whatever it points at,
		// outside the workspace or into a folder a deny rule closes, under names no rule was written for.
		// Files behind a link stay reachable by path, through `gateRead`.
		const agentSearchScope = { ignoreSymlinks: true } as const;
		const validateOptionalReadURI = (u: unknown) => isFalsy(u) ? null : validateReadURI(u);

		this.validateParams = {
			read_file: (params: RawToolParamsObj) => {
				const { uri: uriStr, start_line: startLineUnknown, end_line: endLineUnknown, page_number: pageNumberUnknown, line_limit: lineLimitUnknown, with_line_numbers: withLineNumbersUnknown } = params;
				const uri = validateReadURI(uriStr);
				const pageNumber = validatePageNum(pageNumberUnknown);

				let startLine = validateNumber(startLineUnknown, { default: null });
				let endLine = validateNumber(endLineUnknown, { default: null });

				if (startLine !== null && startLine < 1) { startLine = null; }
				if (endLine !== null && endLine < 1) { endLine = null; }

				let lineLimit = validateNumber(lineLimitUnknown, { default: null });
				if (lineLimit !== null) {
					if (lineLimit < 1) { lineLimit = null; }
					else { const maxLineLimit = readFileMaxLineLimit(); if (lineLimit > maxLineLimit) { lineLimit = maxLineLimit; } }
				}

				// Default true — numbered output is strictly more useful for subsequent edit_file calls.
				const withLineNumbers = validateBoolean(withLineNumbersUnknown, { default: true });

				return { uri, startLine, endLine, pageNumber, lineLimit, withLineNumbers };
			},
			ls_dir: (params: RawToolParamsObj) => {
				const { uri: uriStr, page_number: pageNumberUnknown } = params;

				// Tool description marks `uri` as Optional ("Leave this as empty or
				// '' to search all folders"). If the model omits it, default to the
				// first workspace folder rather than fail validation — otherwise
				// minimax-style models that take the "leave empty" wording literally
				// get stuck in a retry loop. Empty string treated the same.
				let uri: URI;
				if (uriStr === undefined || uriStr === '') {
					const folders = workspaceContextService?.getWorkspace().folders;
					if (!folders?.length) {
						throw new Error('Cannot default `ls_dir` to workspace root: no workspace folder open.');
					}
					uri = folders[0].uri;
				} else {
					uri = validateReadURI(uriStr);
				}
				const pageNumber = validatePageNum(pageNumberUnknown);
				return { uri, pageNumber };
			},
			get_dir_tree: (params: RawToolParamsObj) => {
				const { uri: uriStr, } = params;
				// Same default-to-workspace-root policy as ls_dir — `uri` is
				// documented as optional for top-level overviews.
				let uri: URI;
				if (uriStr === undefined || uriStr === '') {
					const folders = workspaceContextService?.getWorkspace().folders;
					if (!folders?.length) {
						throw new Error('Cannot default `get_dir_tree` to workspace root: no workspace folder open.');
					}
					uri = folders[0].uri;
				} else {
					uri = validateReadURI(uriStr);
				}
				return { uri };
			},
			search_pathnames_only: (params: RawToolParamsObj) => {
				const {
					query: queryUnknown,
					search_in_folder: includeUnknown,
					page_number: pageNumberUnknown
				} = params;

				const queryStr = validateStr('query', queryUnknown);
				const pageNumber = validatePageNum(pageNumberUnknown);
				const includePattern = validateOptionalStr('include_pattern', includeUnknown);

				return { query: queryStr, includePattern, pageNumber };

			},
			search_for_files: (params: RawToolParamsObj) => {
				const {
					query: queryUnknown,
					search_in_folder: searchInFolderUnknown,
					is_regex: isRegexUnknown,
					page_number: pageNumberUnknown
				} = params;
				const queryStr = validateStr('query', queryUnknown);
				const pageNumber = validatePageNum(pageNumberUnknown);
				const searchInFolder = validateOptionalReadURI(searchInFolderUnknown);
				const isRegex = validateBoolean(isRegexUnknown, { default: false });
				return {
					query: queryStr,
					isRegex,
					searchInFolder,
					pageNumber
				};
			},
			search_in_file: (params: RawToolParamsObj) => {
				const { uri: uriStr, query: queryUnknown, is_regex: isRegexUnknown } = params;
				const uri = validateReadURI(uriStr);
				const query = validateStr('query', queryUnknown);
				const isRegex = validateBoolean(isRegexUnknown, { default: false });
				return { uri, query, isRegex };
			},

			glob: (params: RawToolParamsObj) => {
				const { pattern: patternUnknown, search_in_folder: folderUnknown, page_number: pageNumberUnknown } = params;
				const pattern = validateStr('pattern', patternUnknown);
				const searchInFolder = validateOptionalReadURI(folderUnknown);
				const pageNumber = validatePageNum(pageNumberUnknown);
				return { pattern, searchInFolder, pageNumber };
			},

			grep: (params: RawToolParamsObj) => {
				const {
					pattern: patternUnknown,
					glob: globUnknown,
					file_type: fileTypeUnknown,
					search_in_folder: folderUnknown,
					output_mode: outputModeUnknown,
					context_before: contextBeforeUnknown,
					context_after: contextAfterUnknown,
					case_insensitive: caseInsensitiveUnknown,
					multiline: multilineUnknown,
					head_limit: headLimitUnknown,
					page_number: pageNumberUnknown,
				} = params;
				const pattern = validateStr('pattern', patternUnknown);
				// Reject match-everything patterns: over a large workspace they scan every line and can
				// freeze the extension host for minutes (grep '.*' was observed at ~234s). Force a concrete query.
				const grepNorm = pattern.trim();
				if (grepNorm === '' || ['.', '.*', '.+', '.*?', '.+?', '^', '$', '^$', '^.*$', '^.*', '.*$', '(.*)', '(.+)', '[\\s\\S]*', '[\\s\\S]+'].includes(grepNorm)) {
					throw new ToolValidationError({
						code: 'grep_pattern_too_broad',
						message: `The grep pattern ${JSON.stringify(pattern)} matches (almost) every line and would scan the entire workspace. Use a concrete substring or an anchored regex instead.`,
						hint: 'e.g. "function foo", "TODO:", or "\\bclassName\\b". To list files by name use the glob tool.',
					});
				}
				const globPat = validateOptionalStr('glob', globUnknown);
				const fileType = validateOptionalStr('file_type', fileTypeUnknown);
				const searchInFolder = validateOptionalReadURI(folderUnknown);
				const outputModeRaw = (typeof outputModeUnknown === 'string' ? outputModeUnknown : 'content').toLowerCase();
				const outputMode = (outputModeRaw === 'files_with_matches' || outputModeRaw === 'count' ? outputModeRaw : 'content') as 'content' | 'files_with_matches' | 'count';
				const contextBefore = Math.max(0, validateNumber(contextBeforeUnknown, { default: 0 }) ?? 0);
				const contextAfter = Math.max(0, validateNumber(contextAfterUnknown, { default: 0 }) ?? 0);
				const caseInsensitive = validateBoolean(caseInsensitiveUnknown, { default: false });
				const multiline = validateBoolean(multilineUnknown, { default: false });
				let headLimit = validateNumber(headLimitUnknown, { default: 250 }) ?? 250;
				if (headLimit < 1) { headLimit = 1; }
				if (headLimit > 10_000) { headLimit = 10_000; }
				const pageNumber = validatePageNum(pageNumberUnknown);
				return { pattern, glob: globPat, fileType, searchInFolder, outputMode, contextBefore, contextAfter, caseInsensitive, multiline, headLimit, pageNumber };
			},

			git_state: (params: RawToolParamsObj) => {
				// An unknown or absent selector becomes "status" rather than an error: the common case
				// is the model asking "what changed", and refusing the call over a synonym would spend
				// a turn teaching it our vocabulary.
				const raw = typeof params.what === 'string' ? params.what.trim().toLowerCase() : '';
				const what = raw === 'diff' || raw === 'branch' || raw === 'log' || raw === 'coupling' ? raw : 'status';
				return { what };
			},

			read_lint_errors: (params: RawToolParamsObj) => {
				const {
					uri: uriUnknown,
				} = params;
				const uri = validateReadURI(uriUnknown);
				return { uri };
			},

			open_file: (params: RawToolParamsObj) => {
				const {
					uri: uriUnknown,
				} = params;
				const uri = validateReadURI(uriUnknown);
				return { uri };
			},

			design_review: (params: RawToolParamsObj) => {
				const { severity: sevUnknown, viewport: viewportUnknown, annotate: annotateUnknown } = params;
				const raw = typeof sevUnknown === 'string' ? sevUnknown.trim().toLowerCase() : '';
				if (raw && raw !== 'error' && raw !== 'warning' && raw !== 'info') {
					throw new Error(`Invalid LLM output: severity must be 'error', 'warning' or 'info' when given, got ${sevUnknown}`);
				}
				const viewportRaw = typeof viewportUnknown === 'string' ? viewportUnknown.trim().toLowerCase() : '';
				if (viewportRaw && viewportRaw !== 'desktop' && viewportRaw !== 'mobile' && viewportRaw !== 'both') {
					throw new Error(`Invalid LLM output: viewport must be 'desktop', 'mobile' or 'both' when given, got ${viewportUnknown}`);
				}
				return {
					severity: raw ? raw as 'error' | 'warning' | 'info' : null,
					// Both widths by default: a defect that only exists on a phone is invisible otherwise.
					viewport: (viewportRaw || 'both') as 'desktop' | 'mobile' | 'both',
					// Marked on the page by default: a finding you can point at beats a line in a list.
					annotate: typeof annotateUnknown === 'boolean' ? annotateUnknown : true,
				};
			},

			design_context: () => ({}),

			design_doctor: () => ({}),

			vibe_text_slop_check: (params: RawToolParamsObj) => {
				const { path: pathUnknown, text: textUnknown } = params;
				// The text in hand wins, as in VibeIDEA: a model passing both has just written it, and the file may
				// not hold it yet.
				if (typeof textUnknown === 'string' && textUnknown.trim()) {
					return { path: null, text: textUnknown };
				}
				if (isFalsy(pathUnknown)) {
					throw new Error(`Invalid LLM output: give 'path' (a file to check) or 'text' (the text itself), got neither`);
				}
				return { path: validateReadURI(pathUnknown), text: null };
			},

			model_council: (params: RawToolParamsObj) => {
				const { question, context } = params;
				return { question: validateStr('question', question), context: validateOptionalStr('context', context) };
			},

			design_document: (params: RawToolParamsObj) => {
				const { target: targetUnknown, name, audience, positioning, platform: platformUnknown, notes, apply: applyUnknown } = params;
				const target = typeof targetUnknown === 'string' ? targetUnknown.trim().toLowerCase() : '';
				if (target !== 'product' && target !== 'system' && target !== 'uikit') {
					throw new Error(`Invalid LLM output: target must be 'product', 'uikit' or 'system', got ${targetUnknown}`);
				}
				const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;
				const platformRaw = typeof platformUnknown === 'string' ? platformUnknown.trim().toLowerCase() : '';
				const platform = DESIGN_PLATFORMS.find(candidate => candidate === platformRaw) ?? null;
				if (platformRaw && !platform) {
					throw new Error(`Invalid LLM output: platform must be one of ${DESIGN_PLATFORMS.join(', ')}, got ${platformUnknown}`);
				}
				const product = { audience: text(audience), positioning: text(positioning) };
				if (target === 'product' && !product.audience && !product.positioning) {
					throw new Error(`Invalid LLM output: target 'product' needs at least 'audience' or 'positioning' — ask the user before writing an empty file.`);
				}
				// 'product' comes from an answer the user just gave, so writing it is the point;
				// 'system' overwrites a measured file, so it shows the draft unless told otherwise.
				const apply = typeof applyUnknown === 'boolean' ? applyUnknown : target === 'product';
				return { target, name: text(name), ...product, platform, notes: text(notes), apply };
			},

			tasks: (params: RawToolParamsObj) => {
				const { action: actionUnknown, title, task_id, to, blocked_reason, dependency_ids, intent } = params;
				const action = typeof actionUnknown === 'string' ? actionUnknown.trim() : '';
				if (action !== 'list' && action !== 'create' && action !== 'transition') {
					throw new Error(`Invalid LLM output: action must be 'list', 'create' or 'transition', got ${actionUnknown}`);
				}
				const asString = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;
				// Ids arrive as an array or as one string — both spellings are common from models, and
				// rejecting the second would fail a call that meant something perfectly clear.
				const ids = Array.isArray(dependency_ids)
					? dependency_ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
					: (asString(dependency_ids) ? [asString(dependency_ids)!] : null);
				return {
					action, title: asString(title), task_id: asString(task_id), to: asString(to),
					blocked_reason: asString(blocked_reason), dependency_ids: ids, intent: asString(intent),
				};
			},

			watch_media: (params: RawToolParamsObj) => {
				const { source: sourceUnknown, question: questionUnknown } = params;
				const typed = typeof sourceUnknown === 'string' ? sourceUnknown.trim() : '';
				if (!typed) { throw new Error(`Invalid LLM output: source must be a path to a file or an http(s) link, got ${sourceUnknown}`); }
				const question = typeof questionUnknown === 'string' && questionUnknown.trim() ? questionUnknown.trim() : null;
				if (isRemoteVideoInput(typed)) { return { source: typed, question }; }
				// `~/` is the user's home, as the shared rule `watch-media` tells the model it may write
				const home = this.pathService.resolvedUserHome;
				const written = home && /^~[\\/]/.test(typed) ? resources.joinPath(home, typed.slice(2)).fsPath : typed;
				// A file goes through the same boundary as read_file: the workspace, or the folder the user has opened for the agent.
				// The checked path replaces the typed one, so what is checked and what is played are the same file.
				const uri = validateReadURI(written);
				if (uri.scheme !== Schemas.file) { throw new Error(`Invalid LLM output: source must be a path to a file or an http(s) link, got ${typed}`); }
				return { source: uri.fsPath, question };
			},

			docs_search: (params: RawToolParamsObj) => {
				const { query: queryUnknown, limit: limitUnknown } = params;
				const query = typeof queryUnknown === 'string' ? queryUnknown.trim() : '';
				if (!query) { throw new Error(`Invalid LLM output: query must be a non-empty search string, got ${queryUnknown}`); }
				// Clamped rather than rejected: an out-of-range limit is a harmless mistake, and
				// failing the call over it would push the model back to guessing.
				const rawLimit = typeof limitUnknown === 'number' ? limitUnknown : Number(limitUnknown);
				const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 20) : null;
				return { query, limit };
			},

			code_graph: (params: RawToolParamsObj) => {
				const { query: queryUnknown, target: targetUnknown, to: toUnknown } = params;
				const query = typeof queryUnknown === 'string' ? queryUnknown.trim().toLowerCase() : '';
				if (query !== 'neighbors' && query !== 'path' && query !== 'why' && query !== 'report') {
					throw new Error(`Invalid LLM output: query must be one of 'neighbors', 'path', 'why', 'report', got ${queryUnknown}`);
				}
				const target = typeof targetUnknown === 'string' ? targetUnknown.trim() : '';
				if (!target && query !== 'report') { throw new Error(`Invalid LLM output: target must be a file path or 'path#Symbol', got ${targetUnknown}`); }
				const to = typeof toUnknown === 'string' && toUnknown.trim() ? toUnknown.trim() : null;
				if (query === 'path' && !to) { throw new Error(`Invalid LLM output: query 'path' also needs 'to' — the destination node.`); }
				return { query, target, to };
			},

			measure_metric: (params: RawToolParamsObj) => {
				const { purpose: purposeUnknown, summary: summaryUnknown } = params;
				const purpose = typeof purposeUnknown === 'string' ? purposeUnknown.trim().toLowerCase() : '';
				if (purpose !== 'baseline' && purpose !== 'candidate') {
					throw new Error(`Invalid LLM output: purpose must be 'baseline' or 'candidate', got ${purposeUnknown}`);
				}
				const summary = typeof summaryUnknown === 'string' && summaryUnknown.trim() ? summaryUnknown.trim() : null;
				return { purpose, summary };
			},

			handoff: (params: RawToolParamsObj) => {
				const { action: actionUnknown, title: titleUnknown, done, blockers, next, environment } = params;
				const action = typeof actionUnknown === 'string' ? actionUnknown.trim().toLowerCase() : '';
				if (action !== 'write' && action !== 'read') {
					throw new Error(`Invalid LLM output: action must be 'write' or 'read', got ${actionUnknown}`);
				}
				// Те же формы, что и у чек-листа, по той же причине (см. там): массив, строка со
				// списком, одиночное значение. Пустой список — законный ответ «нечего сказать», а не
				// повод отказать: раздел «не указано» честнее выдуманного пункта.
				const strList = (raw: unknown): string[] => {
					if (Array.isArray(raw)) { return raw.map(v => String(v).trim()).filter(Boolean); }
					if (typeof raw === 'string' && raw.trim()) {
						return raw.split('\n').map(line => line.replace(/^\s*[-*\d.)\s]+/, '').trim()).filter(Boolean);
					}
					if (raw && typeof raw === 'object') { return [String(raw).trim()].filter(t => t && t !== '[object Object]'); }
					return [];
				};
				const title = typeof titleUnknown === 'string' && titleUnknown.trim() ? titleUnknown.trim() : null;
				if (action === 'write' && !title) {
					throw new Error('Invalid LLM output: a handoff needs a title.');
				}
				return {
					action, title,
					done: strList(done), blockers: strList(blockers), next: strList(next),
					environment: typeof environment === 'string' && environment.trim() ? environment.trim() : null,
				};
			},

			expand_output: (params: RawToolParamsObj) => {
				const { ref: refUnknown, query: queryUnknown } = params;
				const ref = typeof refUnknown === 'string' ? refUnknown.trim() : '';
				if (!ref) {
					throw new Error('Invalid LLM output: expand_output needs the ref from the output marker, e.g. "o3".');
				}
				const query = typeof queryUnknown === 'string' && queryUnknown.trim() ? queryUnknown.trim() : null;
				return { ref, query };
			},

			learning_state: () => ({}),

			learning_record: (params: RawToolParamsObj) => {
				const { lesson: lessonUnknown, learned, stuck } = params;
				const lesson = typeof lessonUnknown === 'string' && lessonUnknown.trim() ? lessonUnknown.trim() : '';
				if (!lesson) {
					throw new Error('Invalid LLM output: a learning record needs the lesson it belongs to.');
				}
				// Те же три формы, что у чек-листа и хендоффа (см. там): массив, строка со списком,
				// одиночное значение. Пустой `stuck` — законный и содержательный ответ, а не пропуск.
				const strList = (raw: unknown): string[] => {
					if (Array.isArray(raw)) { return raw.map(v => String(v).trim()).filter(Boolean); }
					if (typeof raw === 'string' && raw.trim()) {
						return raw.split('\n').map(line => line.replace(/^\s*[-*\d.)\s]+/, '').trim()).filter(Boolean);
					}
					return [];
				};
				return { lesson, learned: strList(learned), stuck: strList(stuck) };
			},

			review_checklist: (params: RawToolParamsObj) => {
				const { summary: summaryUnknown, items: itemsUnknown } = params;
				const summary = validateStr('summary', summaryUnknown);
				// Модели присылают список то массивом, то JSON-строкой, то одной строкой с переносами.
				// Разбираем все три формы: отказ на форме, которую человек прочитал бы без труда, —
				// это отказ ради формальности.
				let raw: unknown = itemsUnknown;
				if (typeof raw === 'string') {
					const text = raw.trim();
					try {
						raw = JSON.parse(text);
					} catch {
						raw = text.split('\n').map(line => line.replace(/^\s*[-*\d.)\s]+/, '').trim()).filter(Boolean);
					}
				}
				// Модели присылают список ещё двумя формами, и обе читаются человеком без труда:
				// ОДИН объект вместо массива из одного (частый случай) и вложенность `{items: [...]}`
				// — повтор имени параметра внутри значения. Живой прогон 12.08: MiniMax четыре раза
				// подряд прислал единственный объект, упёрся в отказ и выбил детектор петли. Отказ на
				// форме, которую видно глазами, — это отказ ради формальности.
				if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
					const nested = (raw as { items?: unknown }).items;
					raw = Array.isArray(nested) ? nested : [raw];
				}
				if (!Array.isArray(raw)) {
					throw new Error(`Invalid LLM output: items must be an array of {text, how}, got ${typeof itemsUnknown}`);
				}
				const items = raw.map(entry => {
					if (typeof entry === 'string') { return { text: entry.trim() }; }
					const obj = (entry ?? {}) as { text?: unknown; how?: unknown };
					const text = typeof obj.text === 'string' ? obj.text.trim() : '';
					const how = typeof obj.how === 'string' && obj.how.trim() ? obj.how.trim() : undefined;
					return { text, how };
				}).filter(item => item.text.length > 0);
				if (items.length === 0) {
					throw new Error('Invalid LLM output: the checklist has no items with text.');
				}
				return { summary, items };
			},

			go_to_definition: (params: RawToolParamsObj) => {
				const { uri: uriUnknown, line: lineUnknown, column: columnUnknown } = params;
				const uri = validateReadURI(uriUnknown);
				const line = validateNumber(lineUnknown, { default: null });
				const column = validateNumber(columnUnknown, { default: null });
				if (line === null || line < 1) { throw new Error(`Invalid LLM output: line must be a positive integer, got ${lineUnknown}`); }
				if (column === null || column < 1) { throw new Error(`Invalid LLM output: column must be a positive integer, got ${columnUnknown}`); }
				return { uri, line, column };
			},

			find_references: (params: RawToolParamsObj) => {
				const { uri: uriUnknown, line: lineUnknown, column: columnUnknown } = params;
				const uri = validateReadURI(uriUnknown);
				const line = validateNumber(lineUnknown, { default: null });
				const column = validateNumber(columnUnknown, { default: null });
				if (line === null || line < 1) { throw new Error(`Invalid LLM output: line must be a positive integer, got ${lineUnknown}`); }
				if (column === null || column < 1) { throw new Error(`Invalid LLM output: column must be a positive integer, got ${columnUnknown}`); }
				return { uri, line, column };
			},

			search_symbols: (params: RawToolParamsObj) => {
				const { query: queryUnknown, uri: uriUnknown } = params;
				const query = validateStr('query', queryUnknown);
				const uri = uriUnknown ? validateReadURI(uriUnknown) : null;
				return { query, uri };
			},

			automated_code_review: (params: RawToolParamsObj) => {
				const { uri: uriUnknown } = params;
				const uri = validateReadURI(uriUnknown);
				return { uri };
			},

			generate_tests: (params: RawToolParamsObj) => {
				const { uri: uriUnknown, function_name: functionNameUnknown, test_framework: testFrameworkUnknown } = params;
				const uri = validateWriteURI(uriUnknown);
				const functionName = validateOptionalStr('function_name', functionNameUnknown) ?? undefined;
				const testFramework = validateOptionalStr('test_framework', testFrameworkUnknown) ?? undefined;
				return { uri, functionName, testFramework };
			},

			rename_symbol: (params: RawToolParamsObj) => {
				const { uri: uriUnknown, line: lineUnknown, column: columnUnknown, new_name: newNameUnknown } = params;
				const uri = validateWriteURI(uriUnknown);
				const line = validateNumber(lineUnknown, { default: null });
				const column = validateNumber(columnUnknown, { default: null });
				if (line === null || line < 1) { throw new Error(`Invalid LLM output: line must be a positive integer, got ${lineUnknown}`); }
				if (column === null || column < 1) { throw new Error(`Invalid LLM output: column must be a positive integer, got ${columnUnknown}`); }
				const newName = validateStr('new_name', newNameUnknown);
				return { uri, line, column, newName };
			},

			extract_function: (params: RawToolParamsObj) => {
				const { uri: uriUnknown, start_line: startLineUnknown, end_line: endLineUnknown, function_name: functionNameUnknown } = params;
				const uri = validateWriteURI(uriUnknown);
				const startLine = validateNumber(startLineUnknown, { default: null });
				const endLine = validateNumber(endLineUnknown, { default: null });
				if (startLine === null || startLine < 1) { throw new Error(`Invalid LLM output: start_line must be a positive integer, got ${startLineUnknown}`); }
				if (endLine === null || endLine < 1) { throw new Error(`Invalid LLM output: end_line must be a positive integer, got ${endLineUnknown}`); }
				const functionName = validateStr('function_name', functionNameUnknown);
				if (endLine < startLine) {
					throw new Error(`Invalid LLM output: end_line (${endLine}) must be >= start_line (${startLine})`);
				}
				return { uri, startLine, endLine, functionName };
			},

			// ---

			create_file_or_folder: (params: RawToolParamsObj) => {
				const { uri: uriUnknown } = params;
				const uri = validateWriteURI(uriUnknown);
				const uriStr = validateStr('uri', uriUnknown);
				const isFolder = checkIfIsFolder(uriStr);
				return { uri, isFolder };
			},

			delete_file_or_folder: (params: RawToolParamsObj) => {
				const { uri: uriUnknown, is_recursive: isRecursiveUnknown } = params;
				const uri = validateWriteURI(uriUnknown);
				const isRecursive = validateBoolean(isRecursiveUnknown, { default: false });
				const uriStr = validateStr('uri', uriUnknown);
				const isFolder = checkIfIsFolder(uriStr);
				return { uri, isRecursive, isFolder };
			},

			rewrite_file: (params: RawToolParamsObj) => {
				const { uri: uriStr, new_content: newContentUnknown } = params;
				const uri = validateWriteURI(uriStr);
				const newContent = validateStr('newContent', newContentUnknown);
				return { uri, newContent };
			},

			edit_file: (params: RawToolParamsObj) => {
				const { uri: uriStr, search_replace_blocks: searchReplaceBlocksUnknown, old_string: oldStringUnknown, new_string: newStringUnknown } = params;
				const uri = validateWriteURI(uriStr);
				// Flat str_replace form (preferred for weaker models): two plain string params. Collapse
				// into a single SEARCH/REPLACE block so the existing apply path is reused unchanged. A
				// missing new_string means "delete old_string" → empty replacement.
				// Treat a blank search_replace_blocks as "not provided": models routinely emit every
				// schema field and fill the unused one with "" instead of omitting it — that empty string
				// would otherwise skip this branch and fail apply with a "no valid Search/Replace block".
				const noBlocks = searchReplaceBlocksUnknown === null || searchReplaceBlocksUnknown === undefined
					|| (typeof searchReplaceBlocksUnknown === 'string' && searchReplaceBlocksUnknown.trim() === '');
				if (typeof oldStringUnknown === 'string' && noBlocks) {
					const newString = typeof newStringUnknown === 'string' ? newStringUnknown : '';
					const searchReplaceBlocks = `${ORIGINAL}\n${oldStringUnknown}\n${DIVIDER}\n${newString}\n${FINAL}`;
					return { uri, searchReplaceBlocks };
				}
				const searchReplaceBlocks = validateStr('searchReplaceBlocks', searchReplaceBlocksUnknown);
				return { uri, searchReplaceBlocks };
			},

			// ---

			run_command: (params: RawToolParamsObj) => {
				const { command: commandUnknown, cwd: cwdUnknown, timeout_ms: timeoutMsUnknown, run_in_background: runInBackgroundUnknown } = params;
				const command = validateStr('command', commandUnknown);
				// Anti-shell contract: bounce commands that duplicate dedicated tools (read_file/grep/glob/edit_file/…).
				// Prevents the model from collapsing into shell pipes and hanging the IDE on large stdout.
				const misuse = detectShellMisuse(command, this._shellHardeningService.getConfig());
				if (misuse) {
					throw new ToolValidationError({
						code: 'shell_misuse',
						message: `Command "${command.split('\n')[0].slice(0, 120)}" duplicates the ${misuse.suggestedTool} tool. ${misuse.hint}`,
						hint: misuse.hint,
						suggestedTool: misuse.suggestedTool,
					});
				}
				const cwd = validateOptionalStr('cwd', cwdUnknown);
				const terminalId = generateUuid();
				let timeoutMs = validateNumber(timeoutMsUnknown, { default: null });
				if (timeoutMs !== null) {
					if (timeoutMs < 1_000) { timeoutMs = 1_000; }
					else if (timeoutMs > 600_000) { timeoutMs = 600_000; } // 10 min hard cap (matches Claude-Code Bash)
				}
				const runInBackground = validateBoolean(runInBackgroundUnknown, { default: false });
				return { command, cwd, terminalId, timeoutMs, runInBackground };
			},
			run_nl_command: (params: RawToolParamsObj) => {
				const { nl_input: nlInputUnknown, cwd: cwdUnknown } = params;
				const nlInput = validateStr('nl_input', nlInputUnknown);
				const cwd = validateOptionalStr('cwd', cwdUnknown);
				const terminalId = generateUuid();
				return { nlInput, cwd, terminalId };
			},
			run_persistent_command: (params: RawToolParamsObj) => {
				const { command: commandUnknown, persistent_terminal_id: persistentTerminalIdUnknown, timeout_ms: timeoutMsUnknown } = params;
				const command = validateStr('command', commandUnknown);
				const misuse = detectShellMisuse(command, this._shellHardeningService.getConfig());
				if (misuse) {
					throw new ToolValidationError({
						code: 'shell_misuse',
						message: `Command "${command.split('\n')[0].slice(0, 120)}" duplicates the ${misuse.suggestedTool} tool. ${misuse.hint}`,
						hint: misuse.hint,
						suggestedTool: misuse.suggestedTool,
					});
				}
				const persistentTerminalId = validateProposedTerminalId(persistentTerminalIdUnknown);
				let timeoutMs = validateNumber(timeoutMsUnknown, { default: null });
				if (timeoutMs !== null) {
					if (timeoutMs < 1_000) { timeoutMs = 1_000; }
					else if (timeoutMs > 600_000) { timeoutMs = 600_000; }
				}
				return { command, persistentTerminalId, timeoutMs };
			},
			open_persistent_terminal: (params: RawToolParamsObj) => {
				const { cwd: cwdUnknown } = params;
				const cwd = validateOptionalStr('cwd', cwdUnknown);
				// No parameters needed; will open a new background terminal
				return { cwd };
			},
			kill_persistent_terminal: (params: RawToolParamsObj) => {
				const { persistent_terminal_id: terminalIdUnknown } = params;
				const persistentTerminalId = validateProposedTerminalId(terminalIdUnknown);
				return { persistentTerminalId };
			},
			kill_background_command: (params: RawToolParamsObj) => {
				const { background_id: backgroundIdUnknown } = params;
				const backgroundId = validateStr('background_id', backgroundIdUnknown);
				return { backgroundId };
			},
			read_background_output: (params: RawToolParamsObj) => {
				const { background_id: backgroundIdUnknown } = params;
				const backgroundId = validateStr('background_id', backgroundIdUnknown);
				return { backgroundId };
			},

			// ---

			web_search: (params: RawToolParamsObj) => {
				const { query: queryUnknown, k: kUnknown, refresh: refreshUnknown } = params;
				const query = validateStr('query', queryUnknown);
				const k = validateNumber(kUnknown, { default: 5 });
				if (k === null) {
					throw new Error('Invalid k parameter for web_search');
				}
				const validK = Math.min(Math.max(1, k), 10); // clamp between 1 and 10
				let refresh = false;
				if (refreshUnknown && typeof refreshUnknown === 'string') {
					refresh = refreshUnknown.toLowerCase() === 'true';
				}
				return { query, k: validK, refresh };
			},

			extract_structured: (params: RawToolParamsObj) => {
				const url = validateStr('url', params.url);
				if (!url.startsWith('http://') && !url.startsWith('https://')) {
					throw new Error(`Invalid URL format: ${url}. URL must start with http:// or https://`);
				}
				// Models send the schema as an object or as a JSON string; both are one schema.
				let schema: unknown = params.schema;
				if (typeof schema === 'string') {
					try { schema = JSON.parse(schema); } catch { throw new Error('schema must be a JSON Schema object'); }
				}
				if (!isUsableSchema(schema)) {
					throw new Error('schema must be a JSON Schema object with "type" or "properties"');
				}
				return { url, schema };
			},

			browse_url: (params: RawToolParamsObj) => {
				const { url: urlUnknown, refresh: refreshUnknown } = params;
				const url = validateStr('url', urlUnknown);
				// Basic URL validation
				if (!url.startsWith('http://') && !url.startsWith('https://')) {
					throw new Error(`Invalid URL format: ${url}. URL must start with http:// or https://`);
				}
				try {
					new URL(url); // Validate URL format
				} catch (e) {
					throw new Error(`Invalid URL format: ${url}. Error: ${e}`);
				}
				let refresh = false;
				if (refreshUnknown && typeof refreshUnknown === 'string') {
					refresh = refreshUnknown.toLowerCase() === 'true';
				}
				return { url, refresh };
			},

			vibe_complete: (params: RawToolParamsObj) => {
				// `summary` is best-effort — the call itself is the completion signal, so a
				// missing/non-string summary must not reject the call (that would re-stall the loop).
				const summaryUnknown = (params as { summary?: unknown }).summary;
				const summary = typeof summaryUnknown === 'string' ? summaryUnknown : '';
				const problemUnknown = (params as { problem?: unknown }).problem;
				return { summary, ...(typeof problemUnknown === 'string' && problemUnknown.trim() ? { problem: problemUnknown } : {}) };
			},

			run_code_mode: (params: RawToolParamsObj) => {
				// Настройка проверяется на входе, а не только при показе списка инструментов:
				// вызов мог прийти из истории, повтора или другого транспорта
				if (this._configurationService.getValue<boolean>(CODE_MODE_SETTING_ENABLED) !== true) {
					throw new Error('Code Mode выключен настройкой `vibeide.agent.codeMode` — инструмент не выполняется');
				}
				const script = (params as { script?: unknown }).script;
				if (typeof script !== 'string' || script.trim().length === 0) {
					throw new Error('run_code_mode: параметр `script` обязателен и должен быть непустой строкой');
				}
				if (script.length > CODE_MODE_MAX_SCRIPT_CHARS) {
					throw new Error(`run_code_mode: скрипт длиннее ${CODE_MODE_MAX_SCRIPT_CHARS} символов`);
				}
				return { script };
			},

			tool_search: (params: RawToolParamsObj) => {
				const query = validateStr('query', (params as { query?: unknown }).query);
				const rawMax = (params as { max_results?: unknown }).max_results;
				const parsedMax = typeof rawMax === 'number' ? rawMax : typeof rawMax === 'string' ? Number.parseInt(rawMax, 10) : TOOL_SEARCH_MAX_RESULTS_DEFAULT;
				// Мусор в max_results не отменяет поиск: модель просто получает выдачу по умолчанию
				const maxResults = Math.min(
					!Number.isFinite(parsedMax) || parsedMax <= 0 ? TOOL_SEARCH_MAX_RESULTS_DEFAULT : Math.floor(parsedMax),
					TOOL_SEARCH_MAX_RESULTS_LIMIT,
				);
				return { query, maxResults };
			},

		};

		// VibeIDE D.12: writing to a path that is an existing *directory* previously
		// surfaced a raw FileService "...is actually a directory" stack (logged twice
		// via the bulk-edit create+reload path) and an opaque agent failure. Fail fast
		// with a structured, actionable error before any write side effect.
		const assertTargetNotDirectory = async (uri: URI, action: string): Promise<void> => {
			let isDir = false;
			try { isDir = (await fileService.stat(uri)).isDirectory; } catch { return; } // absent → nothing to guard
			if (isDir) {
				throw new ToolValidationError({
					code: 'target_is_directory',
					message: `Cannot ${action} ${uri.fsPath}: that path is an existing directory, not a file.`,
					hint: 'Use a file path (add a filename under this directory), or delete_file_or_folder if you meant to remove the directory.',
				});
			}
		};

		// Вложенный вызов из Code Mode — обычный вызов инструмента, только попрошенный из песочницы
		// Здесь нет своего пути исполнения: те же validateParams, те же одобрения, те же запреты
		const runCodeModeNestedCall = async (toolName: string, argsJson: string): Promise<{ ok: boolean; text: string }> => {
			const refusal = codeModeToolRefusal(toolName);
			if (refusal) {
				return { ok: false, text: refusal };
			}
			if (!Object.hasOwn(this.validateParams, toolName)) {
				return { ok: false, text: `Инструмента «${toolName}» нет среди встроенных` };
			}
			const name = toolName as BuiltinToolName;
			let params: unknown;
			try {
				const parsed = argsJson.trim() === '' ? {} : JSON.parse(argsJson);
				if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
					return { ok: false, text: 'Аргументы вызова должны быть объектом' };
				}
				params = this.validateParams[name](parsed as RawToolParamsObj);
			} catch (error) {
				return { ok: false, text: codeModeErrorMessage(error) };
			}

			// Одобрение спрашивается по той же категории, что у обычного вызова: скрипт не ярлык
			const approvalType = approvalTypeOfBuiltinToolName[name];
			const globalSettings = this.vibeideSettingsService.state.globalSettings;
			const approvalFacts = toolCallFactsOf(name, approvalType, params as { uri?: unknown; searchInFolder?: unknown; command?: unknown });
			// Флаг взводится только диалогом: он и говорит инструменту, что человек видел именно эту строку
			let humanApproved = false;
			// Скрипт Code Mode — инструмент хода агента: режим разрешений берётся как есть, без режима чата
			if (codeModeNeedsApproval(approvalFacts, {
				mode: globalSettings.chatPermissionMode,
				roots: this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri.fsPath),
				caseInsensitivePaths: isMacintosh || isWindows,
				grants: {
					terminal: globalSettings.autoApprove.terminal === true,
					mcp: globalSettings.autoApprove['MCP tools'] === true,
				},
				confirmDestructiveCommands: this._configurationService.getValue<boolean>('vibeide.agent.confirmDestructiveCommands') !== false,
			})) {
				const { confirmed } = await this.dialogService.confirm({
					message: localize('vibeide.codeMode.approve', "Скрипт Code Mode запрашивает инструмент «{0}»", toolName),
					detail: localize('vibeide.codeMode.approveDetail', "Вызов идёт обычным путём: правила путей, запреты проекта и защита конфигурации действуют."),
					primaryButton: localize('vibeide.codeMode.approveButton', "Разрешить"),
				});
				if (!confirmed) {
					return { ok: false, text: `Пользователь отклонил вызов инструмента «${toolName}»` };
				}
				humanApproved = true;
			}

			let answer: { ok: boolean; text: string };
			try {
				const { result } = await this.callTool[name](params as never, { humanApproved });
				answer = { ok: true, text: this.stringOfResult[name](params as never, result as never) };
			} catch (error) {
				answer = { ok: false, text: codeModeErrorMessage(error) };
			}

			// Аудит с пометкой: в журнале видно, что вызов пришёл из скрипта, а не из хода напрямую
			if (this._auditLogService.isEnabled()) {
				const audit = buildToolCallAudit({ toolName, params: (params ?? {}) as Record<string, unknown> });
				void this._auditLogService.append({
					actor: 'agent', ts: Date.now(), action: 'tool_call:done', ok: answer.ok,
					files: audit.files, meta: { ...audit.meta, codeMode: true }, toolCallId: generateUuid(),
				}).catch(() => { /* аудит — наблюдение, не управление */ });
			}
			return answer;
		};

		this.callTool = {
			read_file: async ({ uri, startLine, endLine, pageNumber, lineLimit, withLineNumbers }) => {
				// .vibe/ignore guard: refuse to read files the project excluded from the agent (e.g.
				// minified single-line bundles that balloon the context window). Fail-safe with a clear
				// hint instead of silently dumping hundreds of thousands of tokens. Every name of the file
				// is asked: a symlink to an ignored bundle is the same bundle.
				if ((await gateRead(uri)).some(name => vibeIgnoreService.isIgnored(name))) {
					throw new Error(`Файл «${uri.fsPath}» закрыт правилом .vibe/ignore — чтение пропущено, чтобы не раздувать контекст. Если эта область нужна, читай несжатую/-debug версию (она многострочная и адресуется по строкам) или временно убери правило из .vibe/ignore.`);
				}
				// Directory guard (0.13.23): read_file on a directory previously threw a
				// cryptic FileOperationError ("...is actually a directory") the model
				// could not act on (observed: agent called read_file on `.vibe`, a folder,
				// and stalled). Following opencode/kilocode (the reference behaviour — they
				// return the listing as a SUCCESS result, not an error → no wasted error
				// round-trip), return the directory entries as the tool result so the agent
				// reads the files inside (study / compare / update). resolve() failure
				// (path missing) falls through to the existing not-found handling below.
				{
					const entry = await fileService.resolve(uri).catch(() => null);
					if (entry?.isDirectory) {
						const names = (entry.children ?? [])
							.map(c => `${c.name}${c.isDirectory ? '/' : ''}`)
							.sort((a, b) => a.localeCompare(b));
						const listing = names.length ? names.join('\n') : '(empty directory)';
						const dirContents = `"${uri.fsPath}" is a DIRECTORY, not a file. Entries (${names.length}):\n${listing}\n\nNext: call read_file on a specific file listed above, or get_dir_tree on this path for a recursive view.`;
						const dirLineCount = dirContents.split('\n').length;
						return { result: { fileContents: dirContents, totalFileLen: dirContents.length, hasNextPage: false, totalNumLines: dirLineCount, linesReturned: dirLineCount, startLineReturned: 1, endLineReturned: dirLineCount, truncatedByLineLimit: false } };
					}
				}
				// VibeIDE: Large file policy — warn on files >200KB (first page only)
				if (pageNumber === 1 && startLine === null && endLine === null) {
					try {
						const stat = await fileService.stat(uri);
						const LARGE_FILE_BYTES = 200 * 1024; // 200KB
						if (stat.size > LARGE_FILE_BYTES) {
							vibeLog.warn('LargeFilePolicy', `File ${uri.fsPath} is ${Math.round(stat.size / 1024)}KB. Reading large files consumes significant context tokens. Consider adding to .vibe/ignore if not needed.`);
						}
					} catch { /* stat failed — ignore, proceed with read */ }
				}
				// Content acquisition (0.13.24): read RAW via fileService instead of
				// creating a full editor TextModel. `vibeideModelService.initializeModel`
				// → `createModelReference` spins up a Monaco model (tokenization +
				// language-detection worker + Extension-Host onDidOpenTextDocument), which
				// blocked the EH on read_file — the [VibeIDE/llmTurn] trace showed every
				// turn fast until a read_file, then EH-unresponsive + crash-recovery while
				// ls_dir/get_dir_tree (raw fileService reads) never hung. Matches
				// opencode/kilocode/continue (all read raw). An already-open VibeIDE model
				// is still reused (reflects unsaved edits, no creation cost).
				const toLf = (s: string) => s.replace(/\r\n/g, '\n');
				let fullText: string | null = null;
				const openModel = vibeideModelService.getModel(uri).model; // existing-only; does NOT create
				if (openModel) {
					fullText = openModel.getValue(EndOfLinePreference.LF);
				} else {
					try { fullText = toLf((await fileService.readFile(uri)).value.toString()); }
					catch { fullText = null; }
				}
				if (fullText === null) {
					// Fallback: locate the file within the workspace by basename (grep-like), then raw-read.
					const requestedName = uri.fsPath.split(/[/\\]/).pop() || uri.fsPath;
					try {
						const query = queryBuilder.file(workspaceContextService.getWorkspace().folders.map(f => f.uri), {
							...agentSearchScope,
							filePattern: requestedName,
							sortByScore: true,
						});
						const data = await fileSearchCapped(query);
						// The guess must pass the rules the named path would have: a typo must not become
						// a way to read a file the project closed.
						const fallback = data.results.map(r => r.resource).find(isReadableResult);
						if (fallback) {
							uri = fallback;
							fullText = toLf((await fileService.readFile(uri)).value.toString());
						}
					} catch { /* ignore and throw original error if still null */ }
					if (fullText === null) { throw new Error(`File not found at the given path (and no file with that name exists in the workspace). The path is likely wrong — use search_for_files or grep to locate the correct file by name, then retry with the path it returns.`); }
				}

				const allLines = fullText.split('\n');
				const totalNumLines = allLines.length;

				// Line-based slice (Claude-Code style): start_line + line_limit drives the window.
				// Falls back to legacy whole-file path when caller passes neither.
				const effectiveLineLimit = lineLimit ?? readFileDefaultLineLimit();
				const isLineRangeMode = startLine !== null || endLine !== null || lineLimit !== null;

				let startLineReturned: number;
				let endLineReturned: number;
				let truncatedByLineLimit = false;

				if (isLineRangeMode || pageNumber === 1) {
					// Window-by-lines first; pageNumber still applies for very long requested ranges.
					const requestedStart = startLine ?? 1;
					const requestedEnd = endLine ?? Math.min(totalNumLines, requestedStart + effectiveLineLimit - 1);
					const windowEnd = Math.min(requestedEnd, requestedStart + effectiveLineLimit - 1, totalNumLines);
					if (windowEnd < requestedEnd) { truncatedByLineLimit = true; }
					startLineReturned = Math.max(1, requestedStart);
					endLineReturned = Math.max(startLineReturned, windowEnd);
				}
				else {
					// pageNumber > 1: legacy char-window kicks in (handled below).
					startLineReturned = 1;
					endLineReturned = totalNumLines;
				}

				// Large-file guard: a FULL default read (no explicit range) of a >200KB file can fit the
				// 2k-line limit (long lines) yet blow a huge chunk of the context in one tool result.
				// Shrink the window to the char budget and flag it partial so the nav hint steers the
				// model to start_line continuation / grep instead. Explicit-range reads are untouched.
				if (!isLineRangeMode && pageNumber === 1 && fullText.length > largeFileThresholdChars()) {
					const cappedEnd = clampLineWindowToCharBudget(allLines, startLineReturned, endLineReturned, largeFileWindowChars());
					if (cappedEnd < endLineReturned) {
						endLineReturned = cappedEnd;
						truncatedByLineLimit = true;
					}
				}

				let contents: string;
				if (isLineRangeMode || pageNumber === 1) {
					// Line window on the raw string (1-based inclusive) — mirrors Monaco's
					// getValueInRange(L1C1..LnC_max, LF): the selected lines joined by \n.
					contents = allLines.slice(startLineReturned - 1, endLineReturned).join('\n');
				}
				else {
					contents = fullText;
				}

				// Byte-level paginate as a hard cap (huge minified files etc).
				const maxCharsPerPage = readFileMaxCharsPerPage();
				const fromIdx = maxCharsPerPage * (pageNumber - 1);
				const toIdx = maxCharsPerPage * pageNumber - 1;
				let fileContents = contents.slice(fromIdx, toIdx + 1);
				const hasNextPage = (contents.length - 1) - toIdx >= 1 || truncatedByLineLimit;
				const totalFileLen = contents.length;
				const linesReturned = endLineReturned - startLineReturned + 1;

				// VibeIDE: Prompt injection guard — sanitize file content before LLM context
				const guardResult = this.vibePromptGuardService.sanitizeFileContent(fileContents, uri.fsPath);
				if (guardResult.warnings.length > 0) {
					fileContents = guardResult.sanitized;
				}

				// Apply line-number prefixes (1-based, tab-separated — `cat -n` style).
				if (withLineNumbers && (isLineRangeMode || pageNumber === 1)) {
					const lines = fileContents.split('\n');
					// Last split element is empty if the slice ended with '\n' — keep it as terminator.
					const labelled: string[] = [];
					for (let i = 0; i < lines.length; i++) {
						const ln = startLineReturned + i;
						if (ln > endLineReturned + 1) { break; }
						if (i === lines.length - 1 && lines[i] === '' && fileContents.endsWith('\n')) {
							labelled.push('');
						} else {
							labelled.push(`${ln}\t${lines[i]}`);
						}
					}
					fileContents = labelled.join('\n');
				}

				// Mark the call so edit_file can later require "must read first". The signature is of
				// the WHOLE file, not the returned page: a later edit is applied to the whole file, so
				// a change outside the page the agent happened to read is just as dangerous.
				this._markFileRead(uri, fullText, openModel ? 'buffer' : 'disk');

				return { result: { fileContents, totalFileLen, hasNextPage, totalNumLines, linesReturned, startLineReturned, endLineReturned, truncatedByLineLimit } };
			},

			ls_dir: async ({ uri, pageNumber }) => {
				await gateRead(uri);
				const dirResult = await computeDirectoryTree1Deep(fileService, uri, pageNumber);
				return { result: dirResult };
			},

			get_dir_tree: async ({ uri }) => {
				await gateRead(uri);
				const str = await this.directoryStrService.getDirectoryStrTool(uri, { budgetMs: scanTimeoutMs() });
				return { result: { str } };
			},

			search_pathnames_only: async ({ query: queryStr, includePattern, pageNumber }) => {

				const query = queryBuilder.file(workspaceContextService.getWorkspace().folders.map(f => f.uri), {
					...agentSearchScope,
					filePattern: queryStr,
					includePattern: includePattern ?? undefined,
					sortByScore: true, // makes results 10x better
					maxResults: GLOB_MAX_RESULTS,
				});
				const data = await fileSearchCapped(query);
				const readable = data.results.filter(r => isReadableResult(r.resource));

				const fromIdx = MAX_CHILDREN_URIs_PAGE * (pageNumber - 1);
				const toIdx = MAX_CHILDREN_URIs_PAGE * pageNumber - 1;
				const uris = readable
					.slice(fromIdx, toIdx + 1) // paginate
					.map(({ resource, results }) => resource);

				const hasNextPage = (readable.length - 1) - toIdx >= 1;
				return { result: { uris, hasNextPage, limitHit: !!data.limitHit } };
			},

			search_for_files: async ({ query: queryStr, isRegex, searchInFolder, pageNumber }) => {
				if (searchInFolder !== null) { await gateRead(searchInFolder); }
				// Try indexer first for non-regex, whole-workspace queries
				let indexedUris: URI[] | null = null;
				if (!isRegex && searchInFolder === null) {
					try {
						const k = MAX_CHILDREN_URIs_PAGE * pageNumber;
						const results = await this.repoIndexerService.query(queryStr, k);
						if (results && results.length) {
							// `query` returns FORMATTED result blobs ("File: <path>:<lines>\nSymbols: …\n
							// Content preview: …"), NOT bare paths. Wrapping the whole blob in URI.file()
							// produced garbage "uris" — click-to-open in the chat tried to open the entire
							// blob as a path (FileOperationError) and the model saw a malformed result.
							// Extract the real file path from each blob's `File:` header and de-dupe by file.
							const seen = new Set<string>();
							const parsed: URI[] = [];
							for (const blob of results) {
								const firstLine = blob.split('\n', 1)[0] ?? '';
								const m = firstLine.match(/^File:\s*(.+)$/);
								if (!m) { continue; }
								const pathOnly = m[1].trim().replace(/:\d+(?:-\d+)?$/, ''); // drop trailing :start[-end] citation
								if (!pathOnly) { continue; }
								let u: URI;
								try { u = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(pathOnly) ? URI.parse(pathOnly) : URI.file(pathOnly); }
								catch { continue; }
								if (!seen.has(u.fsPath)) { seen.add(u.fsPath); parsed.push(u); }
							}
							// Same rules as any other search result: the index remembers files the rules
							// may have closed since it was built.
							const readable = parsed.filter(isReadableResult);
							if (readable.length) { indexedUris = readable; }
						}
					} catch { /* ignore and fall back */ }
				}

				if (indexedUris && indexedUris.length) {
					const fromIdx = MAX_CHILDREN_URIs_PAGE * (pageNumber - 1);
					const toIdx = MAX_CHILDREN_URIs_PAGE * pageNumber - 1;
					const paged = indexedUris.slice(fromIdx, toIdx + 1);
					const hasNextPage = (indexedUris.length - 1) - toIdx >= 1;
					return { result: { queryStr, uris: paged, hasNextPage } };
				}

				// Fallback: ripgrep-backed text search
				const searchFolders = searchInFolder === null ?
					workspaceContextService.getWorkspace().folders.map(f => f.uri)
					: [searchInFolder];

				const query = queryBuilder.text({
					pattern: queryStr,
					isRegExp: isRegex,
				}, searchFolders, { ...agentSearchScope, maxResults: GLOB_MAX_RESULTS });

				// EH-freeze guard (same class as D.19 glob/search_pathnames): raw uncancellable textSearch
				// on a huge tree could hang the Extension Host for minutes. Time-cap via scanTimeoutMs().
				const sfCts = new CancellationTokenSource();
				const sfTimer = setTimeout(() => sfCts.cancel(), scanTimeoutMs());
				let data: Awaited<ReturnType<typeof searchService.textSearch>>;
				try { data = await withSearchRetry(() => searchService.textSearch(query, sfCts.token)); }
				catch (e) {
					// Backend down (rg spawn failed after retries) → clear error, NOT a silent empty
					// result (which the model misreads as "nothing exists" and keeps re-searching).
					// Genuine cancellation/timeout errors don't match the detector → still fail-fast as empty.
					if (isSearchBackendUnavailable(e)) { throw new Error(SEARCH_BACKEND_UNAVAILABLE_MSG); }
					data = { results: [], messages: [] };
				}
				finally { clearTimeout(sfTimer); sfCts.dispose(); }
				const readable = data.results.filter(r => isReadableResult(r.resource));

				const fromIdx = MAX_CHILDREN_URIs_PAGE * (pageNumber - 1);
				const toIdx = MAX_CHILDREN_URIs_PAGE * pageNumber - 1;
				const uris = readable
					.slice(fromIdx, toIdx + 1) // paginate
					.map(({ resource, results }) => resource);

				const hasNextPage = (readable.length - 1) - toIdx >= 1;
				return { result: { queryStr, uris, hasNextPage } };
			},
			glob: async ({ pattern, searchInFolder, pageNumber }) => {
				if (searchInFolder !== null) { await gateRead(searchInFolder); }
				const folders = searchInFolder === null
					? workspaceContextService.getWorkspace().folders.map(f => f.uri)
					: [searchInFolder];
				// Bound the search: a broad pattern (**/*) on a large repo otherwise scans the whole tree
				// under an UNCANCELLABLE search and freezes the Extension Host for minutes (observed:
				// glob **/* on a large repo hung the EH > 10 min). Cap total matches so the backend stops
				// early, and time-cap the search (fileSearchCapped, 10s) as a safety net.
				const query = queryBuilder.file(folders, {
					...agentSearchScope,
					includePattern: pattern,
					expandPatterns: true,
					sortByScore: false,
					maxResults: GLOB_MAX_RESULTS,
				});
				const data = await fileSearchCapped(query);
				const fromIdx = MAX_CHILDREN_URIs_PAGE * (pageNumber - 1);
				const toIdx = MAX_CHILDREN_URIs_PAGE * pageNumber - 1;
				const all = data.results.map(r => r.resource).filter(isReadableResult);
				const uris = all.slice(fromIdx, toIdx + 1);
				const hasNextPage = (all.length - 1) - toIdx >= 1;
				return { result: { uris, hasNextPage, totalMatches: all.length, limitHit: !!data.limitHit } };
			},

			grep: async ({ pattern, glob: globPat, fileType, searchInFolder, outputMode, contextBefore, contextAfter, caseInsensitive, multiline, headLimit, pageNumber }) => {
				if (searchInFolder !== null) { await gateRead(searchInFolder); }
				const folders = searchInFolder === null
					? workspaceContextService.getWorkspace().folders.map(f => f.uri)
					: [searchInFolder];
				// File-type → glob convenience expansion (subset of common ripgrep types).
				const typeToGlob: Record<string, string> = {
					js: '**/*.{js,jsx,mjs,cjs}', ts: '**/*.{ts,tsx}', py: '**/*.py',
					rust: '**/*.rs', go: '**/*.go', java: '**/*.java', md: '**/*.md',
					json: '**/*.json', yaml: '**/*.{yml,yaml}', css: '**/*.{css,scss,less}',
					html: '**/*.{html,htm}',
				};
				const includePattern = globPat ?? (fileType && typeToGlob[fileType.toLowerCase()]) ?? undefined;
				// VS Code search has a single `surroundingContext` knob (not split before/after).
				const surroundingContext = outputMode === 'content' ? Math.max(contextBefore, contextAfter) : 0;
				const textQuery = queryBuilder.text({
					pattern,
					isRegExp: true,
					isCaseSensitive: !caseInsensitive,
					isMultiline: multiline,
				}, folders, {
					...agentSearchScope,
					includePattern,
					expandPatterns: true,
					surroundingContext: surroundingContext || undefined,
					maxResults: headLimit,
				});
				// Hard cap the search so a valid-but-broad pattern over a huge repo cannot hang the EH.
				// D.38: use the same configurable budget as the other scan tools (`scanTimeoutMs()`) instead
				// of a lone hardcoded 15s — one knob (`vibeide.agent.scanTimeoutMs`) governs all searches.
				const grepTimeoutMs = scanTimeoutMs();
				let grepCancelledByTimeout = false;
				const grepCts = new CancellationTokenSource();
				const grepTimer = setTimeout(() => { grepCancelledByTimeout = true; grepCts.cancel(); }, grepTimeoutMs);
				// Actionable hint shared by both cancel paths (throw vs partial-return). A bare
				// "Canceled" error makes the model re-issue the SAME broad grep and grind on a
				// huge repo (model-stalls #011) — tell it to narrow scope instead.
				const grepTimeoutHint = `grep was cancelled after ${Math.round(grepTimeoutMs / 1000)}s — the search scope is too large to scan in time. Narrow it: pass "search_in_folder" to limit the directory, use a more specific "pattern", or set "glob"/"file_type" to fewer files. (pattern: ${JSON.stringify(pattern)})`;
				let data: Awaited<ReturnType<typeof searchService.textSearch>>;
				try {
					data = await withSearchRetry(() => searchService.textSearch(textQuery, grepCts.token));
				} catch (e) {
					if (grepCancelledByTimeout) { throw new Error(grepTimeoutHint); }
					// Backend down (rg spawn failed after retries) — clear, actionable error instead of raw ENOENT.
					if (isSearchBackendUnavailable(e)) { throw new Error(SEARCH_BACKEND_UNAVAILABLE_MSG); }
					throw e;
				} finally {
					clearTimeout(grepTimer);
					grepCts.dispose();
				}
				// Some search backends return partial results on cancel instead of throwing;
				// still surface the truncation so the model narrows rather than trusting an
				// incomplete "few/no matches" result.
				if (grepCancelledByTimeout) { throw new Error(grepTimeoutHint); }

				const matches: Array<{ uri: URI; line: number; column: number; preview: string }> = [];
				const files: Array<{ uri: URI; count?: number }> = [];
				let totalMatches = 0;
				for (const fileMatch of data.results) {
					if (!isReadableResult(fileMatch.resource)) { continue; }
					if (Array.isArray(fileMatch.results)) {
						let perFile = 0;
						for (const r of fileMatch.results) {
							// Search backends return slightly different result shapes across versions
							// (`rangeLocations` vs legacy `range`/`rangeStart*`); probe each optional field.
							const probe = r as TextSearchResultProbe;
							const previewObj = probe.preview;
							if (!previewObj) { continue; }
							perFile++;
							totalMatches++;
							const rangeArr = Array.isArray(probe.rangeLocations) ? probe.rangeLocations[0] : null;
							const startLine = (
								rangeArr?.source?.startLineNumber
								?? probe.rangeStartLineNumber
								?? probe.range?.startLineNumber
								?? 1
							);
							const startCol = (
								rangeArr?.source?.startColumn
								?? probe.rangeStartColumn
								?? probe.range?.startColumn
								?? 1
							);
							if (outputMode === 'content' && matches.length < headLimit) {
								const previewText = typeof previewObj.text === 'string' ? previewObj.text : String(previewObj);
								matches.push({ uri: fileMatch.resource, line: startLine, column: startCol, preview: truncateHeadTail(previewText, 500) });
							}
						}
						files.push({ uri: fileMatch.resource, count: perFile });
					}
				}

				const fromIdx = MAX_CHILDREN_URIs_PAGE * (pageNumber - 1);
				const toIdx = MAX_CHILDREN_URIs_PAGE * pageNumber - 1;
				if (outputMode === 'content') {
					const paged = matches.slice(fromIdx, toIdx + 1);
					const hasNextPage = (matches.length - 1) - toIdx >= 1;
					return { result: { mode: outputMode, matches: paged, files: [], hasNextPage, totalMatches } };
				}
				const pagedFiles = files.slice(fromIdx, toIdx + 1);
				const hasNextPage = (files.length - 1) - toIdx >= 1;
				return { result: { mode: outputMode, matches: [], files: pagedFiles, hasNextPage, totalMatches } };
			},

			search_in_file: async ({ uri, query, isRegex }) => {
				// .vibe/ignore guard (same policy as read_file) — don't let the agent search excluded
				// files and then read the matched lines back into context.
				if ((await gateRead(uri)).some(name => vibeIgnoreService.isIgnored(name))) {
					throw new Error(`Файл «${uri.fsPath}» закрыт правилом .vibe/ignore — поиск пропущен. Используй несжатую/-debug версию или убери правило из .vibe/ignore.`);
				}
				await vibeideModelService.initializeModel(uri);
				let { model } = await vibeideModelService.getModelSafe(uri);
				if (model === null) {
					// Fallback: try to locate the file within the workspace by basename (grep-like)
					const requestedName = uri.fsPath.split(/[/\\]/).pop() || uri.fsPath;
					try {
						const query_ = queryBuilder.file(workspaceContextService.getWorkspace().folders.map(f => f.uri), {
							...agentSearchScope,
							filePattern: requestedName,
							sortByScore: true,
						});
						const data = await fileSearchCapped(query_);
						// Same rule as read_file's guess: the replacement must be readable on its own.
						const fallback = data.results.map(r => r.resource).find(isReadableResult);
						if (fallback) {
							uri = fallback;
							await vibeideModelService.initializeModel(uri);
							model = (await vibeideModelService.getModelSafe(uri)).model;
						}
					} catch { /* ignore and throw original error if still null */ }
					if (model === null) { throw new Error(`File not found at the given path (and no file with that name exists in the workspace). The path is likely wrong — use search_for_files or grep to locate the correct file by name, then retry with the path it returns.`); }
				}
				const contents = model.getValue(EndOfLinePreference.LF);
				const contentOfLine = contents.split('\n');
				const totalLines = contentOfLine.length;
				const regex = isRegex ? new RegExp(query) : null;
				const lines: number[] = [];
				for (let i = 0; i < totalLines; i++) {
					const line = contentOfLine[i];
					if ((isRegex && regex!.test(line)) || (!isRegex && line.includes(query))) {
						const matchLine = i + 1;
						lines.push(matchLine);
					}
				}
				return { result: { lines } };
			},

			read_lint_errors: async ({ uri }) => {
				await gateRead(uri);
				await timeout(1000);
				const { lintErrors } = this._getLintErrors(uri);
				return { result: { lintErrors } };
			},

			git_state: async ({ what }) => {
				if (what === 'coupling') {
					return { result: { what, text: await this._couplingReport() } };
				}
				const text = what === 'diff' ? await this._gitRead.sampledDiffs()
					: what === 'branch' ? await this._gitRead.branch()
						: what === 'log' ? await this._gitRead.log()
							: await this._gitRead.stat();
				return { result: { what, text } };
			},

			open_file: async ({ uri }) => {
				await gateRead(uri);
				// Verify file exists
				const exists = await fileService.exists(uri);
				if (!exists) {
					throw new Error(`File does not exist: ${uri.fsPath}`);
				}
				// Open the file in the editor
				await this.editorService.openEditor({
					resource: uri,
					options: { pinned: false }
				});
				return { result: {} };
			},

			design_review: async ({ severity, viewport, annotate }) => {
				const widths: ViewportLabel[] = viewport === 'both' ? ['desktop', 'mobile'] : [viewport];
				// The project's own design system decides which style tells are its identity, so the
				// context is read before judging rather than after arguing.
				const { context } = await this.designContextService.read();
				const passes: Finding[][] = [];
				let url: string | undefined;
				let truncated = false;
				for (const width of widths) {
					const scan = await this.designScanService.scan(width);
					if (!scan.ok) {
						// One unreachable width means the page is unreachable: reporting the other
						// pass alone would present a partial measurement as a full one.
						return { result: { reachable: false, unreachableReason: unreachableReasonOf(scan), findings: [] } };
					}
					url = scan.snapshot.url;
					truncated = truncated || scan.truncated;
					// The copy of the page is judged off the window thread, the same way the prose check is.
					const pageSlop = await this.textSlopService.pageFindings(scan.snapshot.elements.map(el => el.text));
					passes.push(reviewDesign(scan.snapshot, context, pageSlop ? { pageSlop } : undefined));
				}
				const all = mergeViewportFindings(passes);
				const findings = severity ? all.filter(f => f.severity === severity) : all;
				if (annotate) {
					// Accepted drift is a decision, not a defect — marking it would be nagging on the page.
					this.designScanService.showFindings(findings
						.filter(finding => !finding.accepted)
						.map(finding => ({ selector: finding.selector, rule: finding.rule, severity: finding.severity })));
				}
				return { result: { reachable: true, url, truncated, findings } };
			},

			design_context: async () => {
				const read = await this.designContextService.read();
				const { product, design } = read.context;
				return {
					result: {
						hasWorkspace: read.hasWorkspace,
						sources: read.sources,
						product: product && {
							audience: product.audience,
							positioning: product.positioning,
							platform: product.platform,
							text: product.raw,
						},
						design: design && {
							fonts: design.fonts,
							colors: design.colors,
							namedRules: design.namedRules,
							acceptedDrift: design.acceptedDrift,
							unknownDrift: unknownAcceptedDrift(read.context, ALL_RULE_IDS, canonicalRuleId),
							text: design.raw,
						},
						components: read.context.components && {
							names: read.context.components.notes.map(note => note.name),
							text: read.context.components.raw,
						},
						uiKit: read.context.uiKit && {
							entries: read.context.uiKit.entries,
							componentNames: read.context.uiKit.componentNames,
							text: read.context.uiKit.raw,
						},
					},
				};
			},

			model_council: async ({ question, context }) => {
				const result = await this.modelCouncilService.ask({ question, context: context ?? undefined });
				return { result };
			},

			design_doctor: async () => {
				const read = await this.designContextService.read();
				const scan = await this.designScanService.scan();
				const floor = ALL_RULE_IDS.filter(id => RULE_META[id].ruleClass === 'floor').length;
				return {
					result: {
						context: read.sources,
						page: scan.ok
							? { reachable: true, url: scan.snapshot.url }
							: { reachable: false, unreachableReason: unreachableReasonOf(scan) },
						// One measure, not two: the total counts FINDING IDS (what a user calls a rule),
						// so total === floor + drift. Printing the number of rule functions next to a
						// per-id split gave "53 rules (10 floor, 45 drift)" — arithmetic that does not
						// add up is the fastest way to lose trust in a report. Caught by the live smoke.
						rules: { total: ALL_RULE_IDS.length, floor, drift: ALL_RULE_IDS.length - floor },
						acceptedDrift: {
							count: read.context.design?.acceptedDrift.length ?? 0,
							unknown: unknownAcceptedDrift(read.context, ALL_RULE_IDS, canonicalRuleId),
						},
						hook: {
							mode: this._configurationService.getValue<string>('vibeide.design.hook.mode') ?? 'notify',
							maxAttempts: this._configurationService.getValue<number>('vibeide.design.hook.maxAttempts') ?? 2,
						},
					},
				};
			},

			vibe_text_slop_check: async ({ path, text }) => {
				const tooLarge = () => new Error(localize('vibeide.textSlop.tooLarge', "Текст больше {0} КБ — проверка не выполнялась: детектор рассчитан на прозу и на таком объёме задержал бы окно. Проверьте его частями аргументом text.", TEXT_SLOP_MAX_SIZE / 1024));
				let checked = text ?? '';
				let folder: URI | undefined;
				if (path) {
					// The findings quote the file, so this is a read like any other: the same rules, `.vibe/ignore` included.
					if ((await gateRead(path)).some(name => vibeIgnoreService.isIgnored(name))) {
						throw new Error(localize('vibeide.textSlop.ignored', "Файл «{0}» закрыт правилом .vibe/ignore — проверка не выполнялась.", path.fsPath));
					}
					// An open editor holds what the user sees, unsaved edits included — that is the text to judge.
					const openModel = vibeideModelService.getModel(path).model;
					if (openModel) {
						checked = openModel.getValue(EndOfLinePreference.LF);
					} else {
						try {
							checked = (await fileService.readFile(path, { limits: { size: TEXT_SLOP_MAX_SIZE } })).value.toString();
						} catch (error) {
							if (error instanceof TooLargeFileOperationError) {
								throw tooLarge();
							}
							throw new Error(localize('vibeide.textSlop.unreadable', "Не удалось прочитать {0}: {1}", path.fsPath, error instanceof Error ? error.message : String(error)));
						}
					}
					// A project's own rules are those of the folder the file lives in.
					folder = workspaceContextService.getWorkspaceFolder(path)?.uri;
				}
				if (checked.length > TEXT_SLOP_MAX_SIZE) {
					throw tooLarge();
				}
				const check = await this.textSlopService.check(checked, folder);
				if (!check) {
					// "Not checked" must never read as "clean".
					throw new Error(localize('vibeide.textSlop.noCatalog', "Каталог примет нейрослопа в этой сборке не читается — проверка не выполнялась."));
				}
				return { result: { report: check.report, warnings: [...check.warnings] } };
			},

			design_document: async ({ target, name, audience, positioning, platform, notes, apply }) => {
				/** Путь относительно корня проекта: в карте абсолютные пути бесполезны. */
				const relativePathOf = (uri: URI, roots: readonly URI[]): string => {
					for (const root of roots) {
						const rootPath = root.fsPath.replace(/[\\/]+$/, '');
						if (uri.fsPath.startsWith(rootPath + '/') || uri.fsPath.startsWith(rootPath + '\\')) {
							return uri.fsPath.slice(rootPath.length + 1).replace(/\\/g, '/');
						}
					}
					return uri.fsPath.replace(/\\/g, '/');
				};
				const fallbackName = this.workspaceContextService.getWorkspace().folders[0]?.name ?? 'проект';
				if (target === 'product') {
					const draft = {
						name: name ?? fallbackName,
						audience: audience ?? undefined,
						positioning: positioning ?? undefined,
						platform: platform ?? undefined,
						notes: notes ?? undefined,
					};
					if (!apply) {
						return { result: { target, draft: renderProductContext(draft) } };
					}
					const writtenTo = await this.designContextService.writeProduct(draft);
					return { result: { target, writtenTo, draft: renderProductContext(draft) } };
				}

				if (target === 'uikit') {
					// Снимается с КОДА, а не со страницы: превью показывает, что победило на одном
					// экране, а карта отвечает, что вообще объявлено в проекте. Поэтому здесь нет
					// требования открытого превью — и это единственная ветка, которой оно не нужно.
					const folders = this.workspaceContextService.getWorkspace().folders.map(f => f.uri);
					const query = queryBuilder.file(folders, {
						...agentSearchScope,
						includePattern: '**/*.{css,scss,sass,less,tsx,jsx,vue,svelte}',
						excludePattern: [{ pattern: '**/{node_modules,dist,build,out,.next,coverage}/**' }],
						expandPatterns: true,
						sortByScore: false,
						maxResults: UI_KIT_MAX_FILES,
					});
					const found = await fileSearchCapped(query);
					const sources: UiKitSourceFile[] = [];
					for (const result of found.results.filter(r => isReadableResult(r.resource)).slice(0, UI_KIT_MAX_FILES)) {
						try {
							const content = (await fileService.readFile(result.resource)).value.toString();
							// Огромный сгенерированный бандл ничего не добавляет в карту, зато съедает
							// весь бюджет чтения — а карта нужна про то, что писали руками.
							if (content.length > UI_KIT_MAX_FILE_BYTES) { continue; }
							sources.push({ path: relativePathOf(result.resource, folders), content });
						} catch {
							// Нечитаемый файл — не повод ронять сбор карты: пропускаем и идём дальше.
						}
					}
					const draft = buildUiKitDraft(sources, name ?? fallbackName);
					if (!apply) {
						return { result: { target, draft: draft.markdown } };
					}
					const writtenTo = await this.designContextService.writeUiKit(draft.markdown);
					return { result: { target, writtenTo, draft: draft.markdown } };
				}

				const scan = await this.designScanService.scan();
				if (!scan.ok) {
					return { result: { target, unreachableReason: unreachableReasonOf(scan) } };
				}
				// Decisions already in the file survive a re-measurement: named rules and accepted
				// drift are judgements, and only the measured part is regenerated.
				const existing = (await this.designContextService.read()).context.design;
				const draft = {
					name: name ?? fallbackName,
					...digestSnapshot(scan.snapshot),
					namedRules: existing?.namedRules ?? [],
					acceptedDrift: existing?.acceptedDrift ?? [],
					source: scan.snapshot.url,
				};
				const rendered = renderDesignSystem(draft);
				if (!apply) {
					return { result: { target, draft: rendered } };
				}
				const writtenTo = await this.designContextService.writeDesign(draft);
				return { result: { target, writtenTo, draft: rendered } };
			},

			tasks: async ({ action, title, task_id, to, blocked_reason, dependency_ids, intent }) => {
				const ledger = this._vibeTaskLedgerService;
				const snapshot = async () => {
					const tasks = await ledger.tasks();
					return Promise.all(tasks.map(async (task: Task) => ({
						id: task.id, title: task.title, status: task.status,
						waitingFor: [...await ledger.waitingFor(task.id)],
						blockedReason: task.blockedReason,
					})));
				};

				if (action === 'list') {
					return { result: { action, tasks: await snapshot() } };
				}
				if (action === 'create') {
					if (!title) {
						return { result: { action, tasks: await snapshot(), refused: 'нужно название задачи' } };
					}
					const created = await ledger.create({ title, dependencyIds: dependency_ids ?? [], actor: 'agent', intent: intent ?? undefined });
					return created.ok
						? { result: { action, tasks: await snapshot(), changed: { id: created.task.id, title: created.task.title, status: created.task.status }, repeated: created.repeated } }
						: { result: { action, tasks: await snapshot(), refused: created.error } };
				}
				if (!task_id || !to) {
					return { result: { action, tasks: await snapshot(), refused: 'нужны taskId и целевое состояние' } };
				}
				const moved = await ledger.transition({
					taskId: task_id, to: to as TaskStatus, actor: 'agent',
					blockedReason: blocked_reason ?? undefined, intent: intent ?? undefined,
				});
				return moved.ok
					? { result: { action, tasks: await snapshot(), changed: { id: moved.task.id, title: moved.task.title, status: moved.task.status }, repeated: moved.repeated } }
					: { result: { action, tasks: await snapshot(), refused: moved.error } };
			},

			watch_media: async ({ source, question }) => {
				// A link meets the network gates inside `forTool` (the MCP tool of the editor meets the same ones); a file meets the read rules here
				const report = await this.watchMediaService.forTool({
					input: source,
					question: question ?? '',
					frames: 'describe',
					// A file is played, which is a read like any other: the read rules and `.vibe/ignore` hold for every name it answers to
					authorize: async target => {
						if (isRemoteVideoInput(target)) { return undefined; }
						try {
							const names = await gateRead(URI.file(target));
							return names.some(name => vibeIgnoreService.isIgnored(name))
								? localize('vibeide.watchMedia.ignored', "Файл «{0}» закрыт правилом .vibe/ignore — разбор не выполнялся.", target)
								: undefined;
						} catch (error) {
							return error instanceof Error ? error.message : String(error);
						}
					},
				});
				return { result: { text: report.text, kind: report.kind, title: report.title, durationSec: report.durationSec, frameCount: report.frameCount, describedBy: report.describedBy } };
			},

			docs_search: async ({ query, limit }) => {
				// No service and no I/O: the corpus is compiled into the build, so this is a pure
				// lookup that works offline and describes the installed version.
				const hits = searchVibeDocs(query, limit ?? undefined);
				return {
					result: {
						query,
						filesSearched: getDocsFiles().length,
						// Документация вшита в приложение: на диске проекта этих файлов нет, и
						// `file`/`line` — координаты внутри бандла, а не путь. Признак едет в
						// ответе, потому что иначе модель принимает их за путь и уходит искать
						// одноимённый файл проекта.
						source: 'shipped-docs' as const,
						hits: hits.map(h => ({ file: h.section.file, heading: h.section.heading, line: h.section.line, excerpt: h.excerpt })),
					},
				};
			},

			code_graph: async ({ query, target, to }) => {
				// A node id is either a file or a symbol inside one; the model writes the readable
				// form ('/repo/a.ts' or '/repo/a.ts#doWork') and we translate it to the graph's id.
				const nodeIdOf = (raw: string): string => {
					const hash = raw.indexOf('#');
					return hash === -1 ? fileNodeId(raw) : symbolNodeId(raw.slice(0, hash), raw.slice(hash + 1));
				};
				const flatten = (graph: CodeGraph) => ({
					nodes: graph.nodes.map(node => ({ id: node.id, kind: node.kind, label: node.label, file: node.file, line: node.line })),
					edges: graph.edges.map(edge => ({ from: edge.from, to: edge.to, kind: edge.kind, provenance: edge.provenance })),
				});

				const indexReady = this.codeGraphService.getGraph().nodes.length > 0;
				if (!indexReady) {
					return { result: { indexReady: false, nodes: [], edges: [], trace: null } };
				}

				if (query === 'report') {
					// The same analysis the «Граф проекта» tab shows a person, so the agent and the human read one picture
					// Calls are read on first demand; the report says how far, so partial call links are not read as the whole
					void this.callIndexService.ensureBuilt();
					const calls = this.callIndexService.state;
					const callNote = calls.building ? `\n\nCalls are still being read (${calls.parsed} of ${calls.total} files): call links are partial, ask again later for the full picture.` : '';
					return { result: { indexReady: true, nodes: [], edges: [], trace: null, report: renderReport(analyzeCodeGraph(this.codeGraphService.getGraph())) + callNote } };
				}

				if (query === 'why') {
					// `why` is the enriched path: it reads the file for notes and asks the language
					// provider for symbol ranges, so explanations attach to symbols rather than files.
					const graph = await this.codeGraphService.explain(target);
					return { result: { indexReady: true, ...flatten(graph), trace: null } };
				}

				if (query === 'path') {
					const trace = this.codeGraphService.traceBetween(nodeIdOf(target), nodeIdOf(to!));
					const graph = this.codeGraphService.getGraph();
					const onTrace = new Set(trace ?? []);
					return {
						result: {
							indexReady: true,
							nodes: graph.nodes.filter(node => onTrace.has(node.id)).map(node => ({ id: node.id, kind: node.kind, label: node.label, file: node.file, line: node.line })),
							edges: graph.edges.filter(edge => onTrace.has(edge.from) && onTrace.has(edge.to)).map(edge => ({ from: edge.from, to: edge.to, kind: edge.kind, provenance: edge.provenance })),
							trace: trace ?? null,
						},
					};
				}

				const found = this.codeGraphService.neighborsOf(nodeIdOf(target));
				if (!found) {
					return { result: { indexReady: true, nodes: [], edges: [], trace: null } };
				}
				const around = [found.node, ...found.outgoing.map(entry => entry.node), ...found.incoming.map(entry => entry.node)];
				return {
					result: {
						indexReady: true,
						nodes: around.map(node => ({ id: node.id, kind: node.kind, label: node.label, file: node.file, line: node.line })),
						edges: [...found.outgoing, ...found.incoming].map(entry => ({ from: entry.edge.from, to: entry.edge.to, kind: entry.edge.kind, provenance: entry.edge.provenance })),
						trace: null,
					},
				};
			},

			go_to_definition: async ({ uri, line, column }) => {
				await gateRead(uri);
				await vibeideModelService.initializeModel(uri);
				const { model } = await vibeideModelService.getModelSafe(uri);
				if (model === null) {
					throw new Error(`File does not exist: ${uri.fsPath}`);
				}

				const position = new Position(line, column);
				const definitionProviders = this.languageFeaturesService.definitionProvider.ordered(model);

				const locations: Array<{ uri: URI; startLine: number; startColumn: number; endLine: number; endColumn: number }> = [];

				for (const provider of definitionProviders) {
					const definitions = await provider.provideDefinition(model, position, CancellationToken.None);
					if (!definitions) { continue; }

					const defs = Array.isArray(definitions) ? definitions : [definitions];
					for (const def of defs) {
						if (def.uri && def.range) {
							locations.push({
								uri: def.uri,
								startLine: def.range.startLineNumber,
								startColumn: def.range.startColumn,
								endLine: def.range.endLineNumber,
								endColumn: def.range.endColumn,
							});
						}
					}
				}

				if (locations.length === 0) {
					throw new Error(`No definition found at line ${line}, column ${column} in ${uri.fsPath}`);
				}

				return { result: { locations } };
			},

			find_references: async ({ uri, line, column }) => {
				await gateRead(uri);
				await vibeideModelService.initializeModel(uri);
				const { model } = await vibeideModelService.getModelSafe(uri);
				if (model === null) {
					throw new Error(`File does not exist: ${uri.fsPath}`);
				}

				const position = new Position(line, column);
				const referenceProviders = this.languageFeaturesService.referenceProvider.ordered(model);

				const locations: Array<{ uri: URI; startLine: number; startColumn: number; endLine: number; endColumn: number }> = [];

				for (const provider of referenceProviders) {
					const references = await provider.provideReferences(model, position, { includeDeclaration: true }, CancellationToken.None);
					if (!references) { continue; }

					for (const ref of references) {
						if (ref.uri && ref.range) {
							locations.push({
								uri: ref.uri,
								startLine: ref.range.startLineNumber,
								startColumn: ref.range.startColumn,
								endLine: ref.range.endLineNumber,
								endColumn: ref.range.endColumn,
							});
						}
					}
				}

				return { result: { locations } };
			},

			search_symbols: async ({ query, uri }) => {
				const symbols: Array<{ name: string; kind: string; uri: URI; startLine: number; startColumn: number; endLine: number; endColumn: number }> = [];

				if (uri) {
					await gateRead(uri);
					// Search in specific file
					await vibeideModelService.initializeModel(uri);
					const { model } = await vibeideModelService.getModelSafe(uri);
					if (model === null) {
						throw new Error(`File does not exist: ${uri.fsPath}`);
					}

					const symbolProviders = this.languageFeaturesService.documentSymbolProvider.ordered(model);
					for (const provider of symbolProviders) {
						const docSymbols = await provider.provideDocumentSymbols(model, CancellationToken.None);
						if (!docSymbols) { continue; }

						const processSymbol = (sym: DocumentSymbol, parentName = '') => {
							const fullName = parentName ? `${parentName}.${sym.name}` : sym.name;
							if (fullName.toLowerCase().includes(query.toLowerCase())) {
								symbols.push({
									name: fullName,
									kind: sym.kind?.toString() || 'unknown',
									uri: uri,
									startLine: sym.range.startLineNumber,
									startColumn: sym.range.startColumn,
									endLine: sym.range.endLineNumber,
									endColumn: sym.range.endColumn,
								});
							}
							if (sym.children) {
								for (const child of sym.children) {
									processSymbol(child, fullName);
								}
							}
						};

						const syms = Array.isArray(docSymbols) ? docSymbols : [docSymbols];
						for (const sym of syms) {
							processSymbol(sym);
						}
					}
				} else {
					// Search across workspace - use file search to find files, then search symbols in each
					const query_ = queryBuilder.file(workspaceContextService.getWorkspace().folders.map(f => f.uri), {
						...agentSearchScope,
						filePattern: '*.{ts,js,py,java,go,rs,cpp,c,cs}',
						sortByScore: true,
					});
					const fileSearchResults = await fileSearchCapped(query_);
					const filesToSearch = fileSearchResults.results.map(r => r.resource).filter(isReadableResult).slice(0, 50); // Limit to 50 files for performance

					for (const fileUri of filesToSearch) {
						try {
							await vibeideModelService.initializeModel(fileUri);
							const { model } = await vibeideModelService.getModelSafe(fileUri);
							if (model === null) { continue; }

							const symbolProviders = this.languageFeaturesService.documentSymbolProvider.ordered(model);
							for (const provider of symbolProviders) {
								const docSymbols = await provider.provideDocumentSymbols(model, CancellationToken.None);
								if (!docSymbols) { continue; }

								const processSymbol = (sym: DocumentSymbol, parentName = '') => {
									const fullName = parentName ? `${parentName}.${sym.name}` : sym.name;
									if (fullName.toLowerCase().includes(query.toLowerCase())) {
										symbols.push({
											name: fullName,
											kind: sym.kind?.toString() || 'unknown',
											uri: fileUri,
											startLine: sym.range.startLineNumber,
											startColumn: sym.range.startColumn,
											endLine: sym.range.endLineNumber,
											endColumn: sym.range.endColumn,
										});
									}
									if (sym.children) {
										for (const child of sym.children) {
											processSymbol(child, fullName);
										}
									}
								};

								const syms = Array.isArray(docSymbols) ? docSymbols : [docSymbols];
								for (const sym of syms) {
									processSymbol(sym);
								}
							}
						} catch {
							// Skip files that can't be processed
							continue;
						}
					}
				}

				return { result: { symbols } };
			},

			automated_code_review: async ({ uri }) => {
				await gateRead(uri);
				await vibeideModelService.initializeModel(uri);
				const { model } = await vibeideModelService.getModelSafe(uri);
				if (model === null) {
					throw new Error(`File does not exist: ${uri.fsPath}`);
				}

				const content = model.getValue(EndOfLinePreference.LF);
				const issues: Array<{ severity: 'error' | 'warning' | 'info'; message: string; line: number; column: number; suggestion?: string }> = [];

				// Get lint errors
				await timeout(1000);
				const { lintErrors } = this._getLintErrors(uri);
				if (lintErrors) {
					for (const error of lintErrors) {
						issues.push({
							severity: error.code?.startsWith('E') ? 'error' : 'warning',
							message: error.message,
							line: error.startLineNumber,
							column: 1,
							suggestion: `Fix: ${error.message}`,
						});
					}
				}

				// Basic code quality checks
				const lines = content.split('\n');
				for (let i = 0; i < lines.length; i++) {
					const line = lines[i];
					const lineNum = i + 1;

					// Check for long lines
					if (line.length > 120) {
						issues.push({
							severity: 'info',
							message: `Line ${lineNum} is too long (${line.length} characters). Consider breaking it into multiple lines.`,
							line: lineNum,
							column: 1,
							suggestion: 'Break long lines into multiple lines for better readability.',
						});
					}

					// Check for TODO/FIXME comments
					if (line.match(/TODO|FIXME|XXX|HACK/i)) {
						issues.push({
							severity: 'info',
							message: `Line ${lineNum} contains a TODO/FIXME comment: ${line.trim().substring(0, 50)}`,
							line: lineNum,
							column: 1,
							suggestion: 'Address the TODO/FIXME comment or remove it if no longer needed.',
						});
					}

					// Check for console.log (common in production code)
					if (line.includes('console.log') && !uri.fsPath.includes('test') && !uri.fsPath.includes('spec')) {
						issues.push({
							severity: 'warning',
							message: `Line ${lineNum} contains console.log. Consider removing debug statements in production code.`,
							line: lineNum,
							column: 1,
							suggestion: 'Remove console.log or use a proper logging framework.',
						});
					}
				}

				return { result: { issues } };
			},

			generate_tests: async ({ uri, functionName, testFramework }) => {
				await gateRead(uri); // only reads — the edit it prepares goes through gateWrite
				await vibeideModelService.initializeModel(uri);
				const { model } = await vibeideModelService.getModelSafe(uri);
				if (model === null) {
					throw new Error(`File does not exist: ${uri.fsPath}`);
				}

				const fileExtension = uri.fsPath.split('.').pop()?.toLowerCase() || '';

				// Detect test framework from file extension and project structure
				let detectedFramework = testFramework;
				if (!detectedFramework) {
					if (fileExtension === 'ts' || fileExtension === 'js') {
						detectedFramework = 'jest'; // Default for JS/TS
					} else if (fileExtension === 'py') {
						detectedFramework = 'pytest';
					} else if (fileExtension === 'java') {
						detectedFramework = 'junit';
					} else {
						detectedFramework = 'generic';
					}
				}

				// For now, return a placeholder test structure
				// In a real implementation, this would use an LLM to generate actual tests
				const testFileName = uri.fsPath.replace(/\.(ts|js|py|java)$/, '.test.$1');
				const testFileUri = URI.file(testFileName);

				let testCode = '';
				if (functionName) {
					testCode = `// Generated test for function: ${functionName}\n`;
					testCode += `// Framework: ${detectedFramework}\n\n`;
					testCode += `// TODO: Implement actual test cases for ${functionName}\n`;
					testCode += `// This is a placeholder - implement real test logic\n`;
				} else {
					testCode = `// Generated tests for file: ${uri.fsPath}\n`;
					testCode += `// Framework: ${detectedFramework}\n\n`;
					testCode += `// TODO: Implement test cases for all exported functions/classes\n`;
					testCode += `// This is a placeholder - implement real test logic\n`;
				}

				return { result: { testCode, testFileUri } };
			},

			rename_symbol: async ({ uri, line, column, newName }) => {
				await gateRead(uri); // only reads — the edit it prepares goes through gateWrite
				await vibeideModelService.initializeModel(uri);
				const { model } = await vibeideModelService.getModelSafe(uri);
				if (model === null) {
					throw new Error(`File does not exist: ${uri.fsPath}`);
				}

				// Find all references first
				const position = new Position(line, column);
				const referenceProviders = this.languageFeaturesService.referenceProvider.ordered(model);
				const allReferences: Array<{ uri: URI; range: Range }> = [];

				// Get definition location
				const definitionProviders = this.languageFeaturesService.definitionProvider.ordered(model);
				for (const provider of definitionProviders) {
					const definitions = await provider.provideDefinition(model, position, CancellationToken.None);
					if (definitions) {
						const defs = Array.isArray(definitions) ? definitions : [definitions];
						for (const def of defs) {
							if (def.uri && def.range) {
								const range = Range.lift(def.range);
								if (range) {
									allReferences.push({ uri: def.uri, range });
								}
							}
						}
					}
				}

				// Get all references
				for (const provider of referenceProviders) {
					const references = await provider.provideReferences(model, position, { includeDeclaration: true }, CancellationToken.None);
					if (references) {
						for (const ref of references) {
							if (ref.uri && ref.range) {
								const range = Range.lift(ref.range);
								if (range) {
									allReferences.push({ uri: ref.uri, range });
								}
							}
						}
					}
				}

				// Get old symbol name from definition
				let oldName = '';
				if (allReferences.length > 0) {
					const firstRef = allReferences[0];
					await vibeideModelService.initializeModel(firstRef.uri);
					const { model: refModel } = await vibeideModelService.getModelSafe(firstRef.uri);
					if (refModel) {
						const rangeText = refModel.getValueInRange(firstRef.range, EndOfLinePreference.LF);
						oldName = rangeText.trim();
					}
				}

				if (!oldName) {
					throw new Error(`Could not determine symbol name at line ${line}, column ${column}`);
				}

				// Collect all changes
				const changes: Array<{ uri: URI; oldText: string; newText: string; line: number; column: number }> = [];
				for (const ref of allReferences) {
					await vibeideModelService.initializeModel(ref.uri);
					const { model: refModel } = await vibeideModelService.getModelSafe(ref.uri);
					if (refModel) {
						const rangeText = refModel.getValueInRange(ref.range, EndOfLinePreference.LF);
						if (rangeText.trim() === oldName) {
							changes.push({
								uri: ref.uri,
								oldText: rangeText,
								newText: newName,
								line: ref.range.startLineNumber,
								column: ref.range.startColumn,
							});
						}
					}
				}

				return { result: { changes } };
			},

			extract_function: async ({ uri, startLine, endLine, functionName }) => {
				await gateRead(uri); // only reads — the edit it prepares goes through gateWrite
				await vibeideModelService.initializeModel(uri);
				const { model } = await vibeideModelService.getModelSafe(uri);
				if (model === null) {
					throw new Error(`File does not exist: ${uri.fsPath}`);
				}

				const totalLines = model.getLineCount();
				if (startLine > totalLines || endLine > totalLines) {
					throw new Error(`Line range ${startLine}-${endLine} is out of bounds (file has ${totalLines} lines)`);
				}

				// Get the code to extract
				const range = new Range(startLine, 1, endLine, Number.MAX_SAFE_INTEGER);
				const codeToExtract = model.getValueInRange(range, EndOfLinePreference.LF);

				// Determine indentation from the first line
				const firstLine = model.getLineContent(startLine);
				const indentMatch = firstLine.match(/^(\s*)/);
				const baseIndent = indentMatch ? indentMatch[1] : '';
				const functionIndent = baseIndent;

				// Create function signature (simplified - in real implementation would analyze parameters)
				const newFunctionCode = `${functionIndent}function ${functionName}() {\n${codeToExtract.split('\n').map(line => `${functionIndent}  ${line}`).join('\n')}\n${functionIndent}}\n`;

				// Create replacement (function call)
				const replacementCode = `${baseIndent}${functionName}();\n`;

				return { result: { newFunctionCode, replacementCode, insertLine: startLine } };
			},

			// ---

			create_file_or_folder: async ({ uri, isFolder }) => {
				await gateWrite(uri);
				if (!isFolder) {
					await assertTargetNotDirectory(uri, 'create file');
					await this._checkAdvisoryTerritorialLocks(uri);
				}
				// Pre-flight: if creating a file, ensure the parent directory exists.
				// Without this the underlying createFile fails with an obscure FS error;
				// surface a structured error the model can act on (suggest mkdir / create folder).
				if (!isFolder) {
					const parentUri = URI.from({
						scheme: uri.scheme,
						authority: uri.authority,
						path: uri.path.replace(/[/\\][^/\\]*$/, '') || '/',
					});
					try {
						const parentStat = await fileService.stat(parentUri);
						if (!parentStat.isDirectory) {
							throw new ToolValidationError({
								code: 'parent_not_directory',
								message: `Cannot create ${uri.fsPath}: parent path ${parentUri.fsPath} exists but is not a directory.`,
								hint: 'Pick a different location or delete the colliding entry.',
							});
						}
					} catch (e) {
						if (e instanceof ToolValidationError) { throw e; }
						throw new ToolValidationError({
							code: 'parent_dir_missing',
							message: `Cannot create ${uri.fsPath}: parent directory ${parentUri.fsPath} does not exist.`,
							hint: 'Create the parent directory first by calling create_file_or_folder with a trailing "/" on the path.',
							suggestedTool: 'create_file_or_folder',
						});
					}
				}
				if (isFolder) { await fileService.createFolder(uri); }
				else {
					await fileService.createFile(uri);
					// Newly-created file is implicitly "known" content — allow subsequent edit_file without
					// a re-read. It is empty and not yet open in an editor, hence the disk-side signature.
					this._markFileRead(uri, '', 'disk');
				}
				return { result: {} };
			},

			delete_file_or_folder: async ({ uri, isRecursive }) => {
				await gateWrite(uri, true);
				await fileService.del(uri, { recursive: isRecursive });
				return { result: {} };
			},

			rewrite_file: async ({ uri, newContent }) => {
				await gateWrite(uri);
				await assertTargetNotDirectory(uri, 'write file');
				await vibeideModelService.initializeModel(uri);
				const streamState = this.commandBarService.getStreamState(uri);
				if (streamState === 'streaming') {
					// Only block if actually streaming to the same file - allow if streaming to different file
					throw new Error(`Cannot edit file ${uri.fsPath}: Another operation is currently streaming changes to this file. Please wait for it to complete or cancel it first.`);
				}
				await this._checkAdvisoryTerritorialLocks(uri);
				// Auto-stash before rewrite (roadmap §L988): preserve dirty working tree before agent overwrites.
				const _stashDecisionRw = decideAutoStash({
					setting: this._gitAutoStashService.getMode(),
					dirtyFiles: this._textFileService.isDirty(uri) ? [uri.fsPath] : [],
					editTargets: [uri.fsPath],
				});
				if (_stashDecisionRw.kind === 'stash') {
					await this._gitAutoStashService.createStash(uri.fsPath);
				}
				// rewrite_file must create the file when missing AND have a resolvable editor model —
				// otherwise instantlyRewriteFile finds no model (`if (!model) return`) and silently does
				// nothing while the tool reports success (empty file). Two failure modes, both via the
				// existence cache in initializeModel:
				//  (A) the initializeModel at the top of this handler stat'd the absent path and cached
				//      `exists:false`; after createFile, a re-init reads that stale entry and skips the model.
				//  (B) the file was created by an earlier create_file_or_folder that left a stale
				//      `exists:false`, so the model is never resolved here at all.
				// Fix: create if missing, then UNCONDITIONALLY invalidate the cache + re-init, and require a
				// model before writing — a missing model becomes a loud tool_error, never silent success.
				// (User reports 2026-05-29 "Wrote does not create on first try" and 2026-06-10 "rewrite_file
				// reported success but the files were empty".)
				if (!(await fileService.exists(uri))) {
					await fileService.createFile(uri);
				}
				vibeideModelService.invalidateExistenceCache(uri);
				await vibeideModelService.initializeModel(uri);
				const modelForRewrite = vibeideModelService.getModel(uri).model;
				if (!modelForRewrite) {
					throw new Error(`Could not open an editable model for ${uri.fsPath} — the rewrite was NOT applied (no content written). The path may be unreadable or locked. Retry; if it persists, verify the path.`);
				}
				// Truncation guard: refuse to overwrite a SUBSTANTIAL existing file with content that is a
				// small fraction of it — almost always means the model re-emitted the whole file but its
				// output was cut off mid-stream, silently shrinking the file (data loss). New/empty files
				// (existingLen 0) never trip this. Incident 2026-06-11: minimax rewrote large files down to
				// ~11 lines, then resorted to throwaway patch scripts. Tunable / disengageable via config.
				if (this._configurationService.getValue<boolean>('vibeide.tools.rewriteFileTruncationGuard') ?? true) {
					const existingLen = modelForRewrite.getValueLength();
					const newLen = newContent.length;
					const minChars = Math.max(0, this._configurationService.getValue<number>('vibeide.tools.rewriteFileTruncationMinChars') ?? 2000);
					const ratio = Math.min(1, Math.max(0, this._configurationService.getValue<number>('vibeide.tools.rewriteFileTruncationRatio') ?? 0.3));
					if (existingLen >= minChars && newLen < existingLen * ratio) {
						const pct = Math.round((newLen / Math.max(1, existingLen)) * 100);
						throw new ToolValidationError({
							code: 'rewrite_truncation_suspected',
							message: `Refusing to overwrite ${uri.fsPath}: the current file is ${existingLen} chars but new_content is only ${newLen} (${pct}% of it). This usually means the content was truncated mid-output.`,
							hint: `Re-send the COMPLETE intended file content, or use edit_file for a targeted change. If this large reduction is intentional, set vibeide.tools.rewriteFileTruncationGuard to false.`,
							suggestedTool: 'edit_file',
						});
					}
				}
				await editCodeService.callBeforeApplyOrEdit({ from: 'ClickApply', uri });
				// AI provenance marker (opt-in via vibeide.aiProvenance.markGeneratedCode).
				let effectiveContent = newContent;
				if (shouldMarkProvenance(this._configurationService.getValue('vibeide.aiProvenance.markGeneratedCode'))) {
					// Language ID, not the file extension: LANGUAGE_COMMENT_SYNTAX is keyed by id
					// (`python`, `shellscript`), so passing `py`/`sh` missed every entry and fell back
					// to `//` — a syntax error in Python, YAML, shell and Markdown alike.
					const languageId = this.languageService.guessLanguageIdByFilepathOrFirstLine(uri) ?? '';
					if (isKnownProvenanceLanguage(languageId)) {
						const marker = formatProvenanceMarker(languageId, 'vibeide-agent', new Date().toISOString());
						if (!effectiveContent.startsWith(marker)) {
							effectiveContent = marker + '\n' + effectiveContent;
						}
					}
				}
				// Снимок ДО записи: у перезаписи целого файла нет половины «что добавили», и без него
				// объявления, прожившие в файле год, выглядели бы только что придуманными.
				const contentBeforeRewrite = modelForRewrite.getValue();
				editCodeService.instantlyRewriteFile({ uri, newContent: effectiveContent });
				// After rewrite we know the exact content — subsequent edit_file does not need a re-read.
				this._markFileRead(uri, effectiveContent, 'buffer');
				// Persist to disk and verify. instantlyRewriteFile triggers a save as a
				// floating promise, so a save failure would otherwise be swallowed while the
				// tool still reports success — the editor model holds the new content but disk
				// stays stale. Save explicitly and surface a tool_error if the file is still dirty.
				await vibeideModelService.saveModel(uri);
				if (this._textFileService.isDirty(uri)) {
					throw new Error(`Applied changes to ${uri.fsPath} in the editor but could not save them to disk (the file is still unsaved). It may be read-only, locked by another process, or blocked by a save participant. Verify the file and retry.`);
				}
				// at end, get lint errors
				const lintErrorsPromise = Promise.resolve().then(async () => {
					await timeout(2000);
					const quickFixesApplied = await this._applyFreeQuickFixes(uri);
					await this._settleQuickFixes(uri, quickFixesApplied, vibeideModelService);
					const { lintErrors } = this._getLintErrors(uri);
					const reinvented = await this._checkReinventedInRewrite(uri, contentBeforeRewrite, effectiveContent);
					return { lintErrors, quickFixesApplied, reinvented };
				});
				return { result: lintErrorsPromise };
			},

			edit_file: async ({ uri, searchReplaceBlocks }) => {
				await gateWrite(uri);
				await assertTargetNotDirectory(uri, 'edit file');
				// Pre-flight: SEARCH/REPLACE editing without prior knowledge of the file content
				// is almost certainly hallucinated. Require a read_file call in this session for
				// pre-existing files. Skip for files we just created (not yet on disk).
				const fileExistsForEdit = await fileService.exists(uri);
				if (fileExistsForEdit && !this._hasBeenRead(uri)) {
					throw new ToolValidationError({
						code: 'edit_without_read',
						message: `Refusing to edit ${uri.fsPath}: it has not been read in this session. SEARCH/REPLACE blocks against unseen file content are unreliable.`,
						hint: 'Call read_file first, then issue edit_file using the exact text you observed.',
						suggestedTool: 'read_file',
					});
				}
				await this._checkAdvisoryTerritorialLocks(uri);
				// Pre-apply verification: "was it read" says nothing about the window between the read
				// and this write, and that window is where the user types, another agent edits, a build
				// regenerates, `git checkout` swaps a branch. A SEARCH block that still matches after
				// such a change silently overwrites someone else's work.
				if (fileExistsForEdit && preApplyVerificationEnabled()) {
					const liveModel = vibeideModelService.getModel(uri).model;
					const currentContent = liveModel
						? liveModel.getValue(EndOfLinePreference.LF)
						: (await fileService.readFile(uri)).value.toString().replace(/\r\n/g, '\n');
					const verdict = this._verifyFileBase(uri, currentContent, liveModel ? 'buffer' : 'disk');
					if (blocksApply(verdict)) {
						// Drop the stale baseline so the retry path is unambiguous: the next attempt hits
						// the "must read first" pre-flight instead of this one, and the model is told the
						// same thing either way — read the file again.
						this._filesReadInSession.delete(uri.toString());
						throw new ToolValidationError({
							code: 'file_changed_since_read',
							message: verdict.kind === 'source-changed'
								? `Refusing to edit ${uri.fsPath}: you read it from ${verdict.from}, but the edit would apply to ${verdict.to}. Unsaved editor state may differ from the file you saw.`
								: `Refusing to edit ${uri.fsPath}: its content changed after you read it. Applying the edit now could overwrite someone else's change.`,
							hint: 'Call read_file again and rebuild the edit against the current content.',
							suggestedTool: 'read_file',
						});
					}
				}
				// Same stale-existence-cache guard as rewrite_file: invalidate + re-init so the model
				// resolves for a just-created file, and require it before applying edits — a missing
				// model must surface as a tool_error, not a silent no-op against an empty buffer.
				vibeideModelService.invalidateExistenceCache(uri);
				await vibeideModelService.initializeModel(uri);
				if (!vibeideModelService.getModel(uri).model) {
					throw new Error(`Could not open an editable model for ${uri.fsPath} — the edit was NOT applied. The path may be missing, unreadable, or locked. Read the file and retry.`);
				}
				const streamState = this.commandBarService.getStreamState(uri);
				if (streamState === 'streaming') {
					// Only block if actually streaming to the same file - allow if streaming to different file
					throw new Error(`Cannot edit file ${uri.fsPath}: Another operation is currently streaming changes to this file. Please wait for it to complete or cancel it first.`);
				}
				// Auto-stash before edit (roadmap §L988): preserve dirty working tree before agent applies search-replace.
				const _stashDecisionEd = decideAutoStash({
					setting: this._gitAutoStashService.getMode(),
					dirtyFiles: this._textFileService.isDirty(uri) ? [uri.fsPath] : [],
					editTargets: [uri.fsPath],
				});
				if (_stashDecisionEd.kind === 'stash') {
					await this._gitAutoStashService.createStash(uri.fsPath);
				}
				await editCodeService.callBeforeApplyOrEdit({ from: 'ClickApply', uri });
				const applyInfo = editCodeService.instantlyApplySearchReplaceBlocks({ uri, searchReplaceBlocks });
				// Indentation mismatch surfaced as an informative note (NOT an error — the edit applied).
				// Tells the model the tool auto-aligned its block so it does not misread a ragged diff as a
				// tool "trim" bug and spiral retrying. See helpers/reindentSearchReplace.ts.
				let indentationNote: string | null = null;
				if (applyInfo.indentAdjustments.length > 0) {
					const widths = Array.from(new Set(applyInfo.indentAdjustments.map(a => a.fileIndentWidth))).sort((a, b) => a - b);
					indentationNote = `Отступ твоего old_string/new_string не совпал с файлом (отступ якорной строки: ${widths.join('/')} пробел(ов)) — я УЖЕ автоматически выровнял блок по файлу, правка применена корректно. НЕ присылай повторные правки только ради пробелов/отступа и не перечитывай файл по кругу из-за этого: посмотри diff ОДИН раз. Если отступ в diff ВСЁ ЕЩЁ неверный — пришли new_string с ТОЧНЫМ отступом КАЖДОЙ строки (включая первую) ИЛИ используй rewrite_file для всего блока.`;
				}
				// File content has just been mutated — re-mark as read so chained edits still pass the
				// guard, and so the pre-apply check compares against what we just wrote.
				this._markFileRead(uri, vibeideModelService.getModel(uri).model?.getValue(EndOfLinePreference.LF) ?? '', 'buffer');
				// Persist to disk and verify (see rewrite_file): a failed save must surface as a
				// tool_error rather than a silent success with stale on-disk content.
				await vibeideModelService.saveModel(uri);
				if (this._textFileService.isDirty(uri)) {
					throw new Error(`Applied edits to ${uri.fsPath} in the editor but could not save them to disk (the file is still unsaved). It may be read-only, locked by another process, or blocked by a save participant. Verify the file and retry.`);
				}

				// at end, get lint errors
				const lintErrorsPromise = Promise.resolve().then(async () => {
					await timeout(2000);
					const quickFixesApplied = await this._applyFreeQuickFixes(uri);
					await this._settleQuickFixes(uri, quickFixesApplied, vibeideModelService);
					const { lintErrors } = this._getLintErrors(uri);
					// Не изобретён ли компонент заново. Считается по тому, что правка ДОБАВЛЯЕТ, а не
					// по готовому файлу: на готовом новый `.card-wrapper` неотличим от написанного год
					// назад. Молчит, когда карты в проекте нет — советовать сверяться с несуществующим
					// файлом значит учить игнорировать и всё остальное в ответе.
					const reinvented = await this._checkReinventedComponents(uri, searchReplaceBlocks);
					return { lintErrors, indentationNote, quickFixesApplied, reinvented };
				});

				return { result: lintErrorsPromise };
			},
			// ---
			run_command: async ({ command, cwd, terminalId, timeoutMs, runInBackground }, opts) => {
				await this._gateDestructiveCommand(command, opts?.humanApproved === true);

				const env = await this._slotEnvOf(cwd);
				// Background mode: spin up a persistent (but hidden) terminal, kick off the command,
				// and return immediately with a backgroundId. The caller polls via read_background_output
				// or kills via kill_background_command.
				if (runInBackground) {
					const persistentTerminalId = await this.terminalToolService.createPersistentTerminal({ cwd, env });
					const backgroundId = generateUuid();
					const startedAt = Date.now();
					this._backgroundCommands.set(backgroundId, { persistentTerminalId, command, startedAt });
					// Watch it to the end instead of forgetting it. The agent still gets its
					// backgroundId immediately — this only adds a report when the command STOPS,
					// which is the difference between polling and being told. A killed command is
					// silent: `kill_background_command` drops the entry, and the check below sees
					// that it is gone.
					void (async () => {
						try {
							const { resPromise } = await this.terminalToolService.runCommand(command, { type: 'persistent', persistentTerminalId, timeoutMs: timeoutMs ?? 600_000, detectCompletion: true });
							const { resolveReason } = await resPromise;
							const entry = this._backgroundCommands.get(backgroundId);
							// Gone means killed on purpose — stay silent. The entry itself STAYS on a
							// natural exit: `read_background_output` addresses it by id, and the output
							// of a finished command is exactly what the agent wants next.
							if (!entry) { return; }
							entry.exitedAt = Date.now();
							this._onDidBackgroundCommandExit.fire({ backgroundId, command, resolveReason, durationMs: entry.exitedAt - startedAt });
						} catch {
							// The terminal itself broke. Nothing to report that the agent could act on,
							// and throwing here would surface as an unhandled rejection in the window.
						}
					})();
					return {
						result: Promise.resolve({
							result: `Command started in background. Use read_background_output with background_id="${backgroundId}" to fetch output, or kill_background_command to stop it.`,
							resolveReason: { type: 'done' as const, exitCode: 0 },
							backgroundId,
						}),
					};
				}

				const { resPromise, interrupt } = await this.terminalToolService.runCommand(command, { type: 'temporary', cwd, terminalId, timeoutMs: timeoutMs ?? undefined, env });
				return { result: resPromise, interruptTool: interrupt };
			},
			handoff: async ({ action, title, done, blockers, next, environment }) => {
				const folder = this.workspaceContextService.getWorkspace().folders[0]?.uri;
				if (!folder) {
					return { result: { action, message: 'Папка проекта не открыта — хендоффу негде жить.' } };
				}
				const dir = URI.joinPath(folder, ...HANDOFF_DIR.split('/'));
				if (action === 'read') {
					// Берётся САМЫЙ СВЕЖИЙ: хендоффов со временем накапливается много, и «прочитай
					// хендофф» без уточнения означает «последний», а не «все сразу».
					let entries: Array<{ name: string }> = [];
					try {
						entries = (await this.fileService.resolve(dir)).children?.map(c => ({ name: c.name })) ?? [];
					} catch {
						return { result: { action, message: 'Хендоффов в проекте ещё нет.' } };
					}
					const latest = entries.map(e => e.name).filter(n => n.endsWith('.md')).sort().pop();
					if (!latest) {
						return { result: { action, message: 'Хендоффов в проекте ещё нет.' } };
					}
					const text = (await this.fileService.readFile(URI.joinPath(dir, latest))).value.toString();
					return { result: { action, path: `${HANDOFF_DIR}/${latest}`, text, message: `Прочитан хендофф ${latest}.` } };
				}

				const handoff = { title: title ?? '', done, blockers, next, environment: environment ?? undefined, createdAtMs: Date.now() };
				const problems = validateHandoff(handoff);
				// Неполный хендофф всё равно пишется: он лучше ненаписанного, а решать, дописывать ли,
				// должен человек. Но замечания возвращаются агенту, чтобы молчаливо неполный не
				// превратился в ту же передачу «на словах», ради замены которой формат и заведён.
				const name = `${new Date(handoff.createdAtMs).toISOString().replace(/[:.]/g, '-')}.md`;
				const target = URI.joinPath(dir, name);
				await this.fileService.writeFile(target, VSBuffer.fromString(renderHandoff(handoff)));
				return {
					result: {
						action,
						path: `${HANDOFF_DIR}/${name}`,
						problems: problems.length > 0 ? problems : undefined,
						message: `Хендофф записан: ${HANDOFF_DIR}/${name}.`,
					},
				};
			},

			expand_output: async ({ ref, query }) => {
				return { result: this._outputArchive.expand(ref, query ?? undefined) };
			},

			learning_state: async () => {
				const folder = this.workspaceContextService.getWorkspace().folders[0]?.uri;
				if (!folder) {
					return {
						result: {
							missionReady: false, missingQuestions: [], lessons: [], records: [],
							difficulty: 'hold' as const, difficultyReason: '', revisit: [],
							message: 'Папка не открыта — учебному workspace негде жить.',
						},
					};
				}
				const dir = URI.joinPath(folder, ...LEARNING_DIR.split('/'));
				const readText = async (...segments: string[]): Promise<string> => {
					try {
						return (await this.fileService.readFile(URI.joinPath(dir, ...segments))).value.toString();
					} catch {
						return '';
					}
				};
				const listNames = async (subdir: string): Promise<string[]> => {
					try {
						const stat = await this.fileService.resolve(URI.joinPath(dir, subdir));
						return (stat.children ?? []).filter(child => !child.isDirectory).map(child => child.name).sort();
					} catch {
						return [];
					}
				};

				const [missionMarkdown, resources, notes, lessons, recordNames] = await Promise.all([
					readText(MISSION_FILE), readText(RESOURCES_FILE), readText(NOTES_FILE),
					listNames(LESSONS_SUBDIR), listNames(RECORDS_SUBDIR),
				]);
				const recordMarkdowns = await Promise.all(recordNames.map(name => readText(RECORDS_SUBDIR, name)));

				const thresholds: IDifficultyThresholds = {
					stuckRepeatsForEasier: this._configurationService.getValue<number>('vibeide.learning.stuckRepeatsForEasier') ?? 2,
					cleanRunForHarder: this._configurationService.getValue<number>('vibeide.learning.cleanRunForHarder') ?? 2,
				};
				const summary = summarizeLearning({ missionMarkdown, lessonCount: lessons.length, recordMarkdowns, thresholds });

				return {
					result: {
						missionReady: summary.missionReady,
						missingQuestions: [...summary.missingQuestions],
						mission: summary.missionReady ? summary.mission : undefined,
						resources: resources.trim() || undefined,
						notes: notes.trim() || undefined,
						lessons,
						records: summary.records.map(record => ({ lesson: record.lesson, learned: [...record.learned], stuck: [...record.stuck] })),
						difficulty: summary.verdict.difficulty,
						difficultyReason: summary.verdict.reason,
						revisit: [...summary.verdict.revisit],
						message: summary.missionReady
							? `Учебный workspace: уроков ${lessons.length}, записей ${summary.records.length}.`
							: 'Миссия не заполнена — обучение начинать нельзя.',
					},
				};
			},

			learning_record: async ({ lesson, learned, stuck }) => {
				const folder = this.workspaceContextService.getWorkspace().folders[0]?.uri;
				if (!folder) {
					return { result: { message: 'Папка не открыта — записывать след урока некуда.' } };
				}
				const record: ILearningRecord = { lesson, learned, stuck, createdAtMs: Date.now() };
				// Имя по времени: записи читаются в хронологическом порядке, и лексикографическая
				// сортировка обязана совпадать с ним — от неё зависит вердикт по сложности.
				const name = `${new Date(record.createdAtMs).toISOString().replace(/[:.]/g, '-')}.md`;
				const target = URI.joinPath(folder, ...LEARNING_DIR.split('/'), RECORDS_SUBDIR, name);
				await this.fileService.writeFile(target, VSBuffer.fromString(renderRecord(record)));
				// Пустое «Освоено» — не отказ в записи, а замечание: урок без единого усвоенного
				// пункта бывает, но молчаливо записанный он выглядит как удачный.
				const problems = learned.length === 0
					? ['пустое «Освоено» — если ученик ничего не показал, следующий урок должен это учесть']
					: undefined;
				return {
					result: {
						path: `${LEARNING_DIR}/${RECORDS_SUBDIR}/${name}`,
						problems,
						message: `След урока записан: ${LEARNING_DIR}/${RECORDS_SUBDIR}/${name}.`,
					},
				};
			},

			review_checklist: async ({ summary, items }) => {
				// Здесь только сборка структуры: положить её в тред может лишь оркестрация (у неё есть
				// идентификатор треда, а зависеть от неё этот сервис не может — вышел бы цикл).
				const checklist: ReviewChecklist = {
					createdAtMs: Date.now(),
					summary,
					items: items.map(item => ({ id: generateUuid(), text: item.text, how: item.how, status: 'pending' as const })),
				};
				return {
					result: {
						itemCount: checklist.items.length,
						message: `Чек-лист из ${checklist.items.length} пунктов отдан пользователю на проверку.`,
						checklist,
					},
				};
			},

			measure_metric: async ({ purpose, summary }) => {
				const command = this._configurationService.getValue<string>('vibeide.agent.optimize.command')?.trim() ?? '';
				if (!command) {
					return {
						result: {
							configured: false,
							message: 'Команда замера не задана (vibeide.agent.optimize.command). Мерить нечем.',
						},
					};
				}

				const metricPath = this._configurationService.getValue<string>('vibeide.agent.optimize.metric')?.trim() ?? '';
				const contract: MetricContract = metricPath ? { kind: 'jsonField', path: metricPath } : { kind: 'lastLine' };
				const direction = this._configurationService.getValue<string>('vibeide.agent.optimize.direction') === 'higher'
					? MetricDirection.Higher
					: MetricDirection.Lower;
				const noiseThreshold = this._configurationService.getValue<number>('vibeide.agent.optimize.noiseThreshold') ?? 0.02;
				// Бюджет один и тот же для базы и для каждой попытки — в этом весь смысл: иначе
				// выигрыш приходит от более долгого прогона, а не от лучшего решения.
				const timeoutMs = this._configurationService.getValue<number>('vibeide.agent.optimize.timeoutMs') ?? 300_000;

				const terminalId = generateUuid();
				const { resPromise } = await this.terminalToolService.runCommand(command, { type: 'temporary', cwd: null, terminalId, timeoutMs });
				const run = await resPromise;
				const measured = readMeasurement({ stdout: run.result, contract });

				if (!measured.ok) {
					return {
						result: {
							configured: true,
							unavailableReason: measured.reason,
							verdict: 'unmeasured' as const,
							message: describeVerdict({ verdict: OptimizationVerdict.Unmeasured, improvement: 0, improvementRatio: 0 }, measured.reason),
						},
					};
				}

				if (purpose === 'baseline') {
					// База сбрасывает журнал: с этого момента сравнивать со старыми попытками
					// бессмысленно — они относятся к другому состоянию кода.
					this._optimizationBaseline = measured.value;
					this._optimizationAttempts = [];
					return {
						result: {
							configured: true,
							value: measured.value,
							message: `База зафиксирована: ${measured.value}. Дальше каждая правка сверяется с ней.`,
						},
					};
				}

				if (this._optimizationBaseline === undefined) {
					return {
						result: {
							configured: true,
							value: measured.value,
							unavailableReason: 'База не зафиксирована.',
							message: 'Сначала сделайте замер с purpose=baseline — сравнивать не с чем.',
						},
					};
				}

				const decision = decideOptimization({
					baseline: this._optimizationBaseline,
					candidate: measured.value,
					direction,
					noiseThreshold,
				});
				this._optimizationAttempts.push({
					attempt: this._optimizationAttempts.length + 1,
					summary: summary ?? 'без описания',
					value: measured.value,
					verdict: decision.verdict,
					improvementRatio: decision.improvementRatio,
				});
				// База двигается только за удержанной правкой: иначе следующая попытка сравнивалась
				// бы с откаченным состоянием, которого на диске уже нет.
				if (decision.verdict === OptimizationVerdict.Keep) {
					this._optimizationBaseline = measured.value;
				}

				return {
					result: {
						configured: true,
						value: measured.value,
						baseline: this._optimizationBaseline,
						verdict: decision.verdict,
						improvementRatio: decision.improvementRatio,
						consecutiveFailures: consecutiveFailures(this._optimizationAttempts),
						message: describeVerdict(decision),
					},
				};
			},

			run_nl_command: async ({ nlInput, cwd, terminalId }) => {
				// Parse natural language to shell command.
				const parsed = await this.nlShellParserService.parseNLToShell(nlInput, cwd, CancellationToken.None);

				// Anti-shell contract still applies AFTER parsing — the parser may have produced
				// a `cat`/`grep`/`findstr` form which we want to redirect to dedicated tools.
				const misuse = detectShellMisuse(parsed.command);
				if (misuse) {
					throw new ToolValidationError({
						code: 'shell_misuse',
						message: `Parsed command "${parsed.command.slice(0, 120)}" duplicates the ${misuse.suggestedTool} tool. ${misuse.hint}`,
						hint: misuse.hint,
						suggestedTool: misuse.suggestedTool,
					});
				}

				// Разбор естественного языка мог не увидеть абсолютный путь вне проекта: тогда
				// решает та же проверка, что и у обычной команды — иначе критичный путь прошёл бы
				if (!parsed.requiresConfirmation) {
					await this._gateDestructiveCommand(parsed.command);
				}

				// L1053 — chat-mode confirm dialog UI. Service sets
				// `requiresConfirmation = estimatedRisk !== 'low'`; both medium (ambiguous)
				// and high (destructive) need an explicit confirm before execute.
				if (parsed.requiresConfirmation) {
					const isHigh = parsed.estimatedRisk === 'high';
					const { confirmed } = await this.dialogService.confirm({
						type: isHigh ? 'warning' : 'info',
						message: isHigh
							? localize('vibeide.commandRisk.high', "Команда выглядит разрушительной")
							: localize('vibeide.commandRisk.medium', "Проверьте команду перед запуском"),
						detail: isHigh
							? localize('vibeide.commandRisk.high.detail', "{0}\n\n{1}\n\nКоманда может безвозвратно уничтожить данные. Запускайте, только если уверены.", parsed.command, parsed.explanation || '')
							: localize('vibeide.commandRisk.medium.detail', "{0}\n\n{1}\n\nРиск неоднозначный: подтвердите, что команда делает именно то, что вы ожидаете.", parsed.command, parsed.explanation || ''),
						primaryButton: isHigh
							? localize('vibeide.commandRisk.high.run', "Всё равно выполнить")
							: localize('vibeide.commandRisk.medium.run', "Выполнить"),
					});
					if (!confirmed) {
						// Model-facing, and deliberately says WHO decided: a refusal that reads like a
						// tool failure invites the model to retry the same command.
						const abortMsg = `[Пользователь не подтвердил ${isHigh ? 'разрушительную' : 'неоднозначную'} команду. Решение принял человек — не повторяйте её, предложите более безопасный путь.]`;
						return {
							result: Promise.resolve({
								result: abortMsg,
								resolveReason: { type: 'done' as const, exitCode: 1 },
								parsedCommand: parsed.command,
								explanation: parsed.explanation,
							}),
						};
					}
				}

				// Execute the parsed command.
				const { resPromise, interrupt } = await this.terminalToolService.runCommand(parsed.command, { type: 'temporary', cwd, terminalId });

				// Wrap result to include parsed command info and mask secrets
				const maskedResPromise = resPromise.then(async (res) => {
					// Mask secrets in the result
					const secretResult = this.secretDetectionService.detectSecrets(res.result);
					const maskedResult = secretResult.hasSecrets ? secretResult.redactedText : res.result;

					return {
						result: maskedResult,
						resolveReason: res.resolveReason,
						parsedCommand: parsed.command,
						explanation: parsed.explanation,
					};
				});

				return { result: maskedResPromise, interruptTool: interrupt };
			},
			run_persistent_command: async ({ command, persistentTerminalId, timeoutMs }, opts) => {
				await this._gateDestructiveCommand(command, opts?.humanApproved === true);
				const { resPromise, interrupt } = await this.terminalToolService.runCommand(command, { type: 'persistent', persistentTerminalId, timeoutMs: timeoutMs ?? undefined });
				return { result: resPromise, interruptTool: interrupt };
			},
			open_persistent_terminal: async ({ cwd }) => {
				const persistentTerminalId = await this.terminalToolService.createPersistentTerminal({ cwd });
				return { result: { persistentTerminalId } };
			},
			kill_persistent_terminal: async ({ persistentTerminalId }) => {
				// Close the background terminal by sending exit
				await this.terminalToolService.killPersistentTerminal(persistentTerminalId);
				return { result: {} };
			},
			kill_background_command: async ({ backgroundId }) => {
				const entry = this._backgroundCommands.get(backgroundId);
				if (!entry) {
					return { result: { killed: false, backgroundId } };
				}
				try {
					await this.terminalToolService.killPersistentTerminal(entry.persistentTerminalId);
				} catch { /* already gone — treat as killed */ }
				this._backgroundCommands.delete(backgroundId);
				return { result: { killed: true, backgroundId } };
			},
			read_background_output: async ({ backgroundId }) => {
				const entry = this._backgroundCommands.get(backgroundId);
				if (!entry) {
					throw new ToolValidationError({
						code: 'unknown_background_id',
						message: `No background command with id "${backgroundId}". It may have been killed or never started.`,
						hint: 'Start a command with run_command + run_in_background=true to obtain a background_id.',
					});
				}
				// The persistent terminal outlives the command that ran in it, so its existence alone
				// answers "is the terminal there", not "is the command still going" — polling used to
				// see `isRunning: true` forever. Now the watcher stamps the real end.
				const isRunning = entry.exitedAt === undefined && this.terminalToolService.persistentTerminalExists(entry.persistentTerminalId);
				let output = '';
				try {
					output = await this.terminalToolService.readTerminal(entry.persistentTerminalId);
				} catch (e) {
					output = `(failed to read background terminal: ${(e as Error)?.message ?? e})`;
				}
				// Apply head+tail cap so we never blow the chat with a multi-MB tail.
				output = truncateHeadTail(output, 80_000);
				return { result: { backgroundId, output, isRunning } };
			},

			// ---

			web_search: async ({ query, k, refresh }) => {
				// Check offline/privacy mode (centralized gate)
				this._offlineGate.ensureNotOfflineOrPrivacy('Web search', false);

				const cacheKey = `search:${query}:${k}`;
				const cached = this._webSearchCache.get(cacheKey);
				if (!refresh && cached && Date.now() - cached.timestamp < this._cacheTTL) {
					return { result: { results: cached.results } };
				}

				const maxResults = k ?? 5;
				let lastError: Error | null = null;
				const errors: string[] = [];

				// Try multiple search methods with retries
				// Methods that use webContentExtractorService run in main process and bypass CORS
				const searchMethods: Array<{ name: string; method: () => Promise<Array<{ title: string; snippet: string; url: string }>> }> = [
					// Method 1: DuckDuckGo Instant Answer API (fast, direct API - may hit CORS but worth trying first)
					{
						name: 'DuckDuckGo Instant Answer API',
						method: async () => {
							const instantUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
							try {
								const response = await this.requestService.request({
									type: 'GET',
									url: instantUrl,
									timeout: 10000,
									callSite: 'vibeToolsDDGInstant',
								}, CancellationToken.None);

								const json = await asJson<DuckDuckGoInstantAnswer>(response);
								const results: Array<{ title: string; snippet: string; url: string }> = [];

								if (json?.AbstractText) {
									results.push({
										title: json.Heading || query,
										snippet: json.AbstractText,
										url: json.AbstractURL || `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
									});
								}

								if (json?.RelatedTopics && Array.isArray(json.RelatedTopics)) {
									for (const topic of json.RelatedTopics.slice(0, maxResults - results.length)) {
										if (topic?.Text && topic?.FirstURL) {
											results.push({
												title: topic.Text.split(' - ')[0] || topic.Text.substring(0, 100),
												snippet: topic.Text,
												url: topic.FirstURL,
											});
										}
									}
								}

								if (results.length === 0) {
									throw new Error('No results from DuckDuckGo Instant Answer API');
								}

								return results;
							} catch (error) {
								const errorMsg = error instanceof Error ? error.message : String(error);
								// Check if it's a CORS or network error
								if (errorMsg.includes('CORS') || errorMsg.includes('Failed to fetch') || errorMsg.includes('NetworkError')) {
									throw new Error(`Network/CORS error: ${errorMsg}. The DuckDuckGo API may be blocked.`);
								}
								throw error;
							}
						}
					},
					// Method 2: DuckDuckGo HTML search via webContentExtractorService (reliable, bypasses CORS)
					{
						name: 'DuckDuckGo HTML via webContentExtractorService',
						method: async () => {
							const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
							try {
								const uri = URI.parse(searchUrl);
								const extracted = await this.webContentExtractorService.extract([uri]);

								if (!extracted || extracted.length === 0 || extracted[0]?.status !== 'ok' || !extracted[0].result) {
									throw new Error('Failed to extract DuckDuckGo search results');
								}

								const content = extracted[0].result;
								const results: Array<{ title: string; snippet: string; url: string }> = [];

								// Helper function to extract real URL from DuckDuckGo redirect
								const extractRealUrl = (url: string): string | null => {
									if (!url || !url.startsWith('http')) { return null; }

									// Check if it's a DuckDuckGo redirect URL
									if (url.includes('duckduckgo.com/l/')) {
										try {
											const urlObj = new URL(url);
											const uddgParam = urlObj.searchParams.get('uddg');
											if (uddgParam) {
												return decodeURIComponent(uddgParam);
											}
										} catch (e) {
											// If URL parsing fails, try regex extraction
											const uddgMatch = url.match(/uddg=([^&]+)/);
											if (uddgMatch) {
												try {
													return decodeURIComponent(uddgMatch[1]);
												} catch (e2) {
													// Ignore decode errors
												}
											}
										}
									}

									// Not a redirect, return as-is
									return url;
								};

								// Strategy 1: Parse markdown links [text](url) - most reliable
								const markdownLinkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;
								const markdownLinks: Array<{ url: string; title: string; index: number }> = [];
								let match;
								markdownLinkRegex.lastIndex = 0;

								while ((match = markdownLinkRegex.exec(content)) !== null && markdownLinks.length < maxResults * 2) {
									const rawUrl = match[2].trim();
									const title = match[1].trim();

									// Skip empty titles or URLs
									if (!title || !rawUrl) { continue; }

									// Extract real URL (handles DuckDuckGo redirects)
									const realUrl = extractRealUrl(rawUrl);
									if (!realUrl) { continue; }

									// Filter out DuckDuckGo internal links and invalid URLs
									if (realUrl.startsWith('http://') || realUrl.startsWith('https://')) {
										if (!realUrl.includes('duckduckgo.com') &&
											!realUrl.includes('duck.com') &&
											!realUrl.startsWith('#') &&
											realUrl.length < 500) {
											markdownLinks.push({ url: realUrl, title, index: match.index });
											if (markdownLinks.length >= maxResults) {
												break;
											}
										}
									}
								}

								// Sort by position in content
								markdownLinks.sort((a, b) => a.index - b.index);

								for (let i = 0; i < Math.min(markdownLinks.length, maxResults); i++) {
									const link = markdownLinks[i];

									// Try to extract snippet from content around the link
									let snippet = '';
									const linkPattern = `[${link.title}](${link.url})`;
									const linkIndex = content.indexOf(linkPattern, link.index);
									if (linkIndex >= 0) {
										const start = Math.max(0, linkIndex - 100);
										const end = Math.min(content.length, linkIndex + linkPattern.length + 200);
										const context = content.substring(start, end)
											.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
											.replace(/<[^>]*>/g, ' ')
											.replace(/\s+/g, ' ')
											.trim();
										snippet = context.substring(0, 200);
									}

									results.push({
										title: link.title,
										snippet: snippet || 'No snippet available',
										url: link.url,
									});
								}

								// Strategy 2: Fallback - extract URLs directly if we don't have enough results
								if (results.length < maxResults) {
									const existingUrls = new Set(results.map(r => r.url));
									const urlRegex = /https?:\/\/[^\s<>"'\n\r\)]+/gi;
									const urlMatches: Array<{ url: string; index: number }> = [];

									urlRegex.lastIndex = 0;
									const needed = maxResults - results.length;
									while ((match = urlRegex.exec(content)) !== null && urlMatches.length < needed * 2) {
										const rawUrl = match[0].replace(/[.,;:!?]+$/, '');

										// Extract real URL from DuckDuckGo redirect if needed
										const realUrl = extractRealUrl(rawUrl);
										if (!realUrl) { continue; }

										if (realUrl.length > 10 && realUrl.length < 500 &&
											!realUrl.includes('duckduckgo.com') &&
											!realUrl.includes('duck.com') &&
											!existingUrls.has(realUrl)) {
											urlMatches.push({ url: realUrl, index: match.index });
											if (urlMatches.length >= needed) {
												break;
											}
										}
									}

									urlMatches.sort((a, b) => a.index - b.index);

									for (let i = 0; i < Math.min(urlMatches.length, needed); i++) {
										const { url, index } = urlMatches[i];

										// Extract context around URL for title/snippet
										const start = Math.max(0, index - 100);
										const end = Math.min(content.length, index + url.length + 200);
										const context = content.substring(start, end)
											.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
											.replace(/<[^>]*>/g, ' ')
											.replace(/\s+/g, ' ')
											.trim();

										// Extract title from before URL
										const beforeUrl = content.substring(start, index).trim();
										const words = beforeUrl.split(/\s+/).filter(w => w.length > 2);
										const title = words.length > 0
											? words.slice(-5).join(' ').substring(0, 100)
											: url;

										// Extract snippet from after URL
										const afterUrl = content.substring(index + url.length, end).trim();
										const snippet = afterUrl.substring(0, 200) || context.substring(0, 200) || 'No snippet available';

										results.push({
											title: title || url,
											snippet: snippet,
											url: url,
										});
									}
								}

								if (results.length === 0) {
									// Provide diagnostic info
									const contentPreview = content.substring(0, 1000).replace(/\s+/g, ' ');
									const hasUrls = /https?:\/\//i.test(content);
									const hasMarkdownLinks = /\[.*?\]\(.*?\)/.test(content);

									throw new Error(
										`No results found in DuckDuckGo search. ` +
										`Content length: ${content.length}, ` +
										`Has URLs: ${hasUrls}, ` +
										`Has markdown links: ${hasMarkdownLinks}, ` +
										`Preview: ${contentPreview.substring(0, 300)}...`
									);
								}

								return results;
							} catch (error) {
								throw error;
							}
						}
					},
				];

				// Try each method (with single retry only for transient errors)
				for (const { name, method } of searchMethods) {
					for (let attempt = 0; attempt < 2; attempt++) {
						try {
							const results = await method();
							const resultData = { results };
							this._webSearchCache.set(cacheKey, { ...resultData, timestamp: Date.now() });
							return { result: resultData };
						} catch (error) {
							const errorMsg = error instanceof Error ? error.message : String(error);
							errors.push(`${name}: ${errorMsg}`);
							lastError = error instanceof Error ? error : new Error(String(error));

							// Only retry on transient errors (network/timeout), not parsing errors
							const isTransientError = errorMsg.includes('timeout') ||
								errorMsg.includes('network') ||
								errorMsg.includes('CORS') ||
								errorMsg.includes('Failed to fetch');

							if (attempt < 1 && isTransientError) {
								// Shorter wait before retry (500ms instead of 1000ms)
								await new Promise(resolve => setTimeout(resolve, 500));
							} else {
								// Don't retry parsing errors or if we've already retried
								break;
							}
						}
					}
				}

				// All methods failed
				const errorMessage = lastError?.message || 'Unknown error';
				const allErrors = errors.length > 0 ? errors.join('; ') : errorMessage;
				throw new Error(`Web search failed: ${allErrors}. This could be due to network issues or all search services being temporarily unavailable. Please check your internet connection and try again.`);
			},

			extract_structured: async ({ url, schema }) => {
				this._offlineGate.ensureNotOfflineOrPrivacy('Structured extraction', false);
				const modelRef = (this._configurationService.getValue<string>(EXTRACT_MODEL_KEY) ?? '').trim();
				const model = parseModelRef(modelRef);
				if (!model) {
					throw new Error(`Структурное извлечение выключено: задайте модель в настройке ${EXTRACT_MODEL_KEY} в форме «провайдер/модель», например openRouter/inference-net/schematron-v2-turbo.`);
				}
				// Same network filter as browse_url, asked before the page is fetched.
				const requested = URI.parse(url);
				if (!this._networkFilter.isUriAllowed(requested)) {
					throw new Error(this._networkFilter.formatError(requested));
				}
				const response = await this.requestService.request({ type: 'GET', url, timeout: 15000, callSite: 'vibeToolsExtract' }, CancellationToken.None);
				const rawHtml = await asTextOrError(response);
				if (!rawHtml) {
					throw new Error(`Не удалось загрузить страницу: ${url}`);
				}
				const { html, truncated } = cleanHtmlForExtraction(rawHtml);
				const answer = await this._askExtractionModel({ providerName: model.providerName as ProviderName, modelName: model.modelName }, html, schema);
				const parsed = parseExtractionAnswer(answer);
				if (!parsed.ok) {
					throw new Error(`Извлечение не удалось: ${parsed.reason}.`);
				}
				return { result: { data: parsed.data, url, model: modelRef, truncated } };
			},

			browse_url: async ({ url, refresh }) => {
				// Check offline/privacy mode (centralized gate)
				this._offlineGate.ensureNotOfflineOrPrivacy('URL browsing', false);

				// The agent network filter is asked HERE, before either way of loading the page. The
				// content extractor consulted it on its own, but the fallback below went straight to
				// the request service — so a filter the user switched on stopped nothing the moment
				// the extractor failed. One check in front of both paths leaves no path around it.
				const requested = URI.parse(url);
				if (!this._networkFilter.isUriAllowed(requested)) {
					throw new Error(this._networkFilter.formatError(requested));
				}

				const cacheKey = `browse:${url}`;
				const cached = this._browseCache.get(cacheKey);
				if (!refresh && cached && Date.now() - cached.timestamp < this._cacheTTL) {
					return { result: { content: cached.content, title: cached.title, url: cached.url, metadata: cached.metadata } };
				}

				try {
					const uri = URI.parse(url);
					const useHeadless = this.vibeideSettingsService.state.globalSettings.useHeadlessBrowsing !== false; // Default to true

					// Try using web content extractor first if headless browsing is enabled (better for complex pages)
					if (useHeadless) {
						try {
							const extracted = await this.webContentExtractorService.extract([uri]);
							const first = extracted?.[0];
							if (first?.status === 'ok') {
								const content = first.result;
								// Try to extract title from URL or content
								const titleMatch = content.match(/^[^\n]{0,200}/);
								const title = titleMatch ? titleMatch[0].trim().substring(0, 100) : undefined;

								const resultData = { content, title, url, metadata: {} };
								this._browseCache.set(cacheKey, { ...resultData, timestamp: Date.now() });
								return { result: resultData };
							} else if (first?.status === 'redirect' && !refresh) {
								return this.callTool.browse_url({
									url: first.toURI.toString(),
									refresh
								});
							}
							// fallthrough for error status
						} catch (extractorError) {
							// Fallback to direct fetch if extractor fails
						}
					}

					// Fallback: fetch and extract text manually (always available as backup)
					const response = await this.requestService.request({
						type: 'GET',
						url,
						timeout: 15000,
						callSite: 'vibeToolsWebFetch',
					}, CancellationToken.None);

					const html = await asTextOrError(response);
					if (!html) {
						throw new Error('Failed to fetch page content');
					}

					// Simple HTML to text extraction
					let text = html
						.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
						.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
						.replace(/<[^>]+>/g, ' ')
						.replace(/\s+/g, ' ')
						.trim();

					// Extract title
					const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
					const title = titleMatch ? titleMatch[1].trim() : undefined;

					// Limit content size
					if (text.length > 50000) {
						text = text.substring(0, 50000) + '... (content truncated)';
					}

					const resultData = { content: text, title, url, metadata: {} };
					this._browseCache.set(cacheKey, { ...resultData, timestamp: Date.now() });
					return { result: resultData };
				} catch (error) {
					const errorMessage = error instanceof Error ? error.message : String(error);
					throw new Error(`Failed to browse URL ${url}: ${errorMessage}. Please check the URL and your internet connection.`);
				}
			},
			vibe_complete: async ({ summary }) => {
				// No-op control signal: the agent loop short-circuits on this call and ends the
				// run BEFORE dispatch reaches here. Implemented for type-completeness / safety.
				return { result: { summary } };
			},
			run_code_mode: async ({ script }) => {
				const limits = codeModeLimits(this._configurationService.getValue<number>(CODE_MODE_SETTING_TIMEOUT_SEC));
				const outcome = await this._codeModeSandbox.run(script, {
					timeoutSec: limits.timeoutSec,
					maxCalls: limits.maxCalls,
					callTool: runCodeModeNestedCall,
				});
				const output = buildCodeModeReport({
					logs: outcome.logs,
					valueText: outcome.valueText,
					valueError: outcome.valueError,
					calls: outcome.calls,
					error: outcome.error,
				});
				return {
					result: {
						output,
						calls: outcome.calls.map(call => ({ tool: call.tool, ok: call.ok, ...(call.error ? { error: call.error } : {}) })),
						// Отчёт обрезан — сказать об этом прямо, иначе модель считает вывод полным
						truncated: output.length >= CODE_MODE_MAX_OUTPUT_CHARS,
					},
				};
			},
			tool_search: async ({ query, maxResults }) => {
				const matches = searchTools(query, this._toolSearchCandidates(), maxResults);
				// Момент, когда список инструментов в запросе меняется: следующая строка «cache miss» в журнале относится к ней
				if (matches.length > 0) {
					vibeLog.info('toolSearch', 'load', { names: matches.map(match => match.name) });
					this._harnessMetrics.noteToolSearchLoad();
				}
				return { result: { loaded: matches.map(match => match.name), matches } };
			},
		};


		const nextPageStr = (hasNextPage: boolean) => hasNextPage ? '\n\n(more on next page...)' : '';

		// Cap individual search-tool outputs so a single greedy result (e.g. `grep "**/*"`
		// matching 700+ files) can't blow up the LLM context and crash aggregator-proxied
		// models. Cap is read fresh per-call so a config change applies immediately.
		// Uses head+tail truncation: model sees the start and the end with a `[truncated]`
		// marker in the middle, which preserves enough signal to refine the next call.
		const truncateSearchOutput = (s: string): string => {
			const cap = Math.max(1000, Math.min(50000,
				this._configurationService.getValue<number>('vibeide.tools.searchMaxChars') ?? 8000
			));
			return truncateHeadTail(s, cap);
		};

		// Tell the model what the editor already repaired: a file that silently differs from what the
		// model wrote is exactly how a confident model starts "fixing" what is no longer broken.
		const quickFixNote = (applied: string[] | undefined) => applied?.length
			? ` The editor applied its own quick fixes first (no tokens spent): ${applied.join('; ')}.`
			: '';

		const stringifyLintErrors = (lintErrors: LintErrorItem[]) => {
			return lintErrors
				.map((e, i) => `Error ${i + 1}:\nLines Affected: ${e.startLineNumber}-${e.endLineNumber}\nError message:${e.message}`)
				.join('\n\n')
				.substring(0, readFileMaxCharsPerPage());
		};

		// given to the LLM after the call for successful tool calls
		this.stringOfResult = {
			read_file: (params, result) => {
				const window = result.startLineReturned && result.endLineReturned
					? `lines ${result.startLineReturned}-${result.endLineReturned} of ${result.totalNumLines}`
					: `${result.totalNumLines} lines`;
				// Navigation hint at the TOP (before the body) so the model reads it first — mirrors
				// opencode/kilo/roo/crush. Goal: stop the read→forget→re-read loop by pointing the model
				// at ranged continuation and at grep/search_in_file instead of re-reading the whole file.
				const nav = result.truncatedByLineLimit
					? `⚠️ Partial read (${window}). To continue: read_file with start_line=${result.endLineReturned + 1}. To jump to specific content, prefer grep/search_in_file over re-reading the whole file.\n`
					: result.hasNextPage
						? `⚠️ Partial read (${window}; ${result.totalFileLen} chars on this page, file has more). Continue with page_number, or use grep/search_in_file to jump to content — avoid re-reading the whole file.\n`
						: '';
				return `${nav}${toolParamUri('read_file', params).fsPath} (${window})\n\`\`\`\n${result.fileContents}\n\`\`\``;
			},
			ls_dir: (params, result) => {
				const dirTreeStr = stringifyDirectoryTree1Deep(params, result);
				return truncateSearchOutput(dirTreeStr); // + nextPageStr(result.hasNextPage) // already handles num results remaining
			},
			get_dir_tree: (params, result) => {
				return truncateSearchOutput(result.str);
			},
			search_pathnames_only: (params, result) => {
				const capNote = result.limitHit ? `\n(results capped — refine the query or include_pattern)` : '';
				if (result.uris.length === 0 && result.limitHit) {
					return `Pathname search timed out (scope too large). Refine the query or pass include_pattern.`;
				}
				return truncateSearchOutput(result.uris.map(uri => uri.fsPath).join('\n') + nextPageStr(result.hasNextPage) + capNote);
			},
			search_for_files: (params, result) => {
				return truncateSearchOutput(result.uris.map(uri => uri.fsPath).join('\n') + nextPageStr(result.hasNextPage));
			},
			glob: (params, result) => {
				if (result.uris.length === 0) {
					// D.21: distinguish "search too broad / timed out" (limitHit) from genuinely empty,
					// so the model narrows instead of re-issuing the same broad pattern in a loop.
					return result.limitHit
						? `Search for "${params.pattern}" was too broad to finish in time. Narrow the pattern (e.g. a subfolder) or pass search_in_folder.`
						: `No files match pattern "${params.pattern}".`;
				}
				const capNote = result.limitHit ? `\n(results capped — more matches exist; narrow the pattern or pass search_in_folder)` : '';
				const header = `Matched ${result.totalMatches}${result.limitHit ? '+' : ''} file${result.totalMatches === 1 ? '' : 's'} for "${params.pattern}":\n`;
				return truncateSearchOutput(header + result.uris.map(uri => uri.fsPath).join('\n') + nextPageStr(result.hasNextPage) + capNote);
			},
			grep: (params, result) => {
				if (result.totalMatches === 0) {
					return `No matches for "${params.pattern}".`;
				}
				if (result.mode === 'files_with_matches') {
					return truncateSearchOutput(`${result.totalMatches} match${result.totalMatches === 1 ? '' : 'es'} across ${result.files.length} file${result.files.length === 1 ? '' : 's'}:\n` +
						result.files.map(f => f.uri.fsPath).join('\n') + nextPageStr(result.hasNextPage));
				}
				if (result.mode === 'count') {
					return truncateSearchOutput(`${result.totalMatches} match${result.totalMatches === 1 ? '' : 'es'} across ${result.files.length} file${result.files.length === 1 ? '' : 's'}:\n` +
						result.files.map(f => `${f.uri.fsPath}: ${f.count ?? 0}`).join('\n') + nextPageStr(result.hasNextPage));
				}
				return truncateSearchOutput(`${result.totalMatches} match${result.totalMatches === 1 ? '' : 'es'}:\n` +
					result.matches.map(m => `${m.uri.fsPath}:${m.line}:${m.column}\n${m.preview}`).join('\n\n') + nextPageStr(result.hasNextPage));
			},
			search_in_file: (params, result) => {
				const { model } = vibeideModelService.getModel(params.uri);
				if (!model) { return '<Error getting string of result>'; }
				const lines = result.lines.map(n => {
					const lineContent = model.getValueInRange({ startLineNumber: n, startColumn: 1, endLineNumber: n, endColumn: Number.MAX_SAFE_INTEGER }, EndOfLinePreference.LF);
					return `Line ${n}:\n\`\`\`\n${lineContent}\n\`\`\``;
				}).join('\n\n');
				return lines;
			},
			read_lint_errors: (params, result) => {
				return result.lintErrors ?
					stringifyLintErrors(result.lintErrors)
					: 'No lint errors found.';
			},
			git_state: (_params, result) => {
				// Returned verbatim: git's own wording is what the model reads best, and reformatting
				// it here would drop whatever we did not think to keep.
				return result.text;
			},
			open_file: (params, _result) => {
				return `File opened: ${params.uri.fsPath}`;
			},
			design_review: (_params, result) => {
				if (!result.reachable) {
					return `Не удалось измерить страницу: ${result.unreachableReason}. Это НЕ значит, что проблем нет — значит, что проверка не выполнялась.`;
				}
				if (!result.findings.length) {
					return `Проверено${result.url ? ` (${result.url})` : ''}: замечаний нет.${result.truncated ? ' Внимание: страница крупная, в снимок попала только её часть.' : ''}`;
				}
				const counts = summarize(result.findings);
				const describe = (f: typeof result.findings[number]) =>
					`[${f.accepted ? 'осознанно' : f.severity}] ${f.rule}${f.viewport ? ` (${f.viewport === 'mobile' ? 'мобильный' : 'десктоп'})` : ''} — ${f.message}`
					+ `\n    где: ${f.selector}\n    почему: ${f.why}\n    измерено: ${f.evidence}`
					+ (f.accepted ? `\n    принято проектом: ${f.accepted.reason || 'без причины в design.md'}` : '');
				const live = result.findings.filter(f => !f.accepted);
				const accepted = result.findings.filter(f => f.accepted);
				const head = `Проверено${result.url ? ` (${result.url})` : ''}: ${counts.error} ошибок, ${counts.warning} предупреждений, ${counts.info} замечаний по вкусу`
					+ (counts.accepted ? `; ещё ${counts.accepted} находок проект объявил своей идентичностью.` : '.');
				const acceptedBlock = accepted.length
					? `\n\nОсознанные отклонения (не чинить, это решение проекта):\n${accepted.map(describe).join('\n')}`
					: '';
				const tail = result.truncated ? '\n\nСтраница крупная — в снимок попала только её часть, проверьте остальное отдельно.' : '';
				return `${head}\n\n${live.map(describe).join('\n')}${acceptedBlock}${tail}`;
			},

			design_context: (_params, result) => {
				if (!result.hasWorkspace) {
					return 'Папка проекта не открыта — читать дизайн-контекст неоткуда.';
				}
				if (!result.product && !result.design && !result.components && !result.uiKit) {
					return 'Дизайн-контекста в проекте нет: ни product.md, ни design.md.\n\nЭто значит, что любая генерация интерфейса будет обобщённой. Предложите пользователю собрать контекст: два вопроса про продукт (design_document target=product) и снятие визуальной системы с живой страницы (design_document target=system).';
				}
				const parts: string[] = [];
				// Карта идёт ПЕРВОЙ и до всего остального: она отвечает на вопрос «есть ли уже
				// готовое», и только потом остальные файлы отвечают «каким оно должно быть».
				// Порядок здесь — не оформление: модель, прочитавшая палитру раньше карты, уже
				// начала придумывать компонент, которого не надо было придумывать.
				if (result.uiKit) {
					const names = result.uiKit.componentNames.length
						? `\n\nИмена, на которые ссылаться дословно: ${result.uiKit.componentNames.join(', ')}.`
						: '';
					const layers = result.uiKit.entries.length
						? `\n\nГде что лежит:\n${result.uiKit.entries.map(e => `• ${e.layer} → ${e.file}${e.contains ? ` (${e.contains})` : ''}`).join('\n')}`
						: '';
					parts.push(`# Карта UI проекта (${result.sources.uiKit})\n\nПРЕЖДЕ ЧЕМ СОЗДАВАТЬ ЭЛЕМЕНТ ИНТЕРФЕЙСА — найдите его здесь. Если он есть, используйте существующий и не заводите новый: именно из «не нашёл и сделал свой» получается интерфейс, где пять разных кнопок.${names}${layers}\n\n${result.uiKit.text.trim()}`);
				}
				if (result.product) {
					parts.push(`# Продукт (${result.sources.product})\n\n${result.product.text.trim()}`);
				} else {
					parts.push('Файла product.md нет: для кого продукт и чем он отличается — неизвестно. Спросите пользователя, не выдумывайте.');
				}
				if (result.design) {
					const rules = result.design.namedRules.length
						? `\n\nИменованные правила, на которые надо ссылаться по имени: ${result.design.namedRules.map(rule => `«${rule.name}»`).join(', ')}.`
						: '\n\nИменованных правил нет — инварианты этой системы нигде не зафиксированы.';
					const drift = result.design.acceptedDrift.length
						? `\nПроект объявил своей идентичностью: ${result.design.acceptedDrift.map(item => item.rule).join(', ')} — это не дефекты.`
						: '';
					const unknown = result.design.unknownDrift.length
						? `\nВНИМАНИЕ: в разделе «Детектор» указаны несуществующие правила (${result.design.unknownDrift.join(', ')}) — они не отключают ничего, скорее всего опечатка.`
						: '';
					parts.push(`# Дизайн-система (${result.sources.design})\n\n${result.design.text.trim()}${rules}${drift}${unknown}`);
				} else {
					parts.push('Файла design.md нет: палитра, гарнитуры и правила не зафиксированы. Снимите систему с живой страницы через design_document target=system.');
				}
				if (result.components) {
					// Памятки идут целиком и последними — их читают перед тем, как строить компонент,
					// а не после. Детектор эти упущения не поймает: состояния отправки и пустоты на
					// снимке готовой страницы просто нет.
					parts.push(`# Памятки по компонентам (${result.sources.components})\n\nПрочитать памятку ДО того, как писать компонент такого вида: ${result.components.names.join(', ')}.\n\n${result.components.text.trim()}`);
				}
				return parts.join('\n\n');
			},

			model_council: (params, result) => {
				return formatCouncilResult({ question: params.question, context: params.context ?? undefined }, result);
			},

			design_doctor: (_params, result) => {
				const lines = [
					result.context.product ? `Продукт: ${result.context.product}` : 'Продукт: файла нет — стратегия не зафиксирована, генерация будет обобщённой.',
					result.context.design ? `Дизайн-система: ${result.context.design}` : 'Дизайн-система: файла нет — палитра и правила не зафиксированы.',
					result.page.reachable ? `Страница измеряется: ${result.page.url ?? 'превью открыто'}` : `Страницу измерить нельзя: ${result.page.unreachableReason}`,
					`Правил активно: ${result.rules.total} (пол качества — ${result.rules.floor} признаков, стилевых — ${result.rules.drift}).`,
					`Осознанных отклонений в проекте: ${result.acceptedDrift.count}.`,
					`Хук: ${result.hook.mode}${result.hook.mode === 'enforceFloor' ? ` (до ${result.hook.maxAttempts} возвратов)` : ''}.`,
				];
				if (result.acceptedDrift.unknown.length) {
					lines.push(`ВНИМАНИЕ: правил с такими id не существует — ${result.acceptedDrift.unknown.join(', ')}. Они ничего не отключают; скорее всего опечатка в design.md.`);
				}
				return lines.join('\n');
			},

			vibe_text_slop_check: (_params, result) => renderSlopReport(result.report, result.warnings),

			design_document: (_params, result) => {
				if (result.unreachableReason) {
					return `Не удалось снять систему: ${result.unreachableReason}. Ничего не записано — пустая дизайн-система хуже отсутствующей.`;
				}
				if (!result.writtenTo) {
					return `Черновик ${result.target === 'product' ? 'product.md' : 'design.md'} (НЕ записан, покажите пользователю и спросите, что поправить):\n\n${result.draft ?? ''}`;
				}
				return `Записано в ${result.writtenTo}. Файл принадлежит пользователю — предложите прочитать и вычеркнуть лишнее.\n\n${result.draft ?? ''}`;
			},

			tasks: (_params, result) => {
				const lines = result.tasks.map(task => {
					const parts = [`[${task.status}]`, task.title, `id=${task.id}`];
					if (task.waitingFor.length > 0) {
						// Ids, not a count: the model's next move is usually to finish one of them.
						parts.push(`waiting for: ${task.waitingFor.join(', ')}`);
					}
					if (task.blockedReason) {
						parts.push(`blocked: ${task.blockedReason}`);
					}
					return parts.join(' · ');
				});
				const header: string[] = [];
				if (result.refused) {
					// Refusals are stated as such. A model told only «nothing happened» tries again the
					// same way; a model told why can choose a different move.
					header.push(`Refused: ${result.refused}`);
				} else if (result.repeated) {
					header.push('This call repeated an earlier one — nothing changed, by design.');
				} else if (result.changed) {
					header.push(`Now: "${result.changed.title}" is ${result.changed.status}.`);
				}
				header.push(result.tasks.length > 0 ? `Register (${result.tasks.length}):` : 'The register is empty.');
				return [...header, ...lines].join('\n');
			},

			watch_media: (_params, result) => result.text,

			docs_search: (params, result) => {
				// The empty case names the corpus size and says what to do instead. A bare "nothing
				// found" is what makes a model improvise; this closes that door explicitly.
				if (!result.hits.length) {
					return `No match for "${params.query}" in VibeIDE's bundled documentation (${result.filesSearched} file(s) searched). This means the topic is NOT documented here — ask the user instead of inventing an answer. Note that internal engineering notes (docs/knowledge) are not indexed.`;
				}
				const lines = result.hits.map(hit => {
					const where = hit.heading ? `${hit.file} › ${hit.heading}` : hit.file;
					return `--- ${where} (line ${hit.line})\n${hit.excerpt}`;
				});
				// The coordinates look like a file path, so a model reads them as one, calls
				// `read_file`, gets "not found" — and then either declares the documentation
				// unreachable or, worse, opens a same-named file in the user's project and quotes
				// it as ours. Both happened on one live run (2026-08-16), so say it outright:
				// these names live inside the app, the excerpt is the whole of what can be read,
				// and a project file with the same name is a different document.
				return `Found ${result.hits.length} section(s) for "${params.query}" in VibeIDE's bundled documentation (${result.filesSearched} file(s) searched). Cite file and heading when you rely on this.

These names are locations INSIDE the app bundle, not paths on disk — do not pass them to \`read_file\`, \`glob\` or \`search_for_files\`, and do not treat a same-named file in the user's project as this document. The excerpt below is the readable content; for more, search again with a narrower query.

${lines.join('\n\n')}`;
			},

			handoff: (_params, result) => {
				if (result.text) {
					return `${result.message}\n\n${result.text}`;
				}
				const problems = result.problems?.length
					? `\nНезаполнено: ${result.problems.join('; ')}. Допиши, если знаешь ответ, — принимающему это и нужно.`
					: '';
				return `${result.message}${problems}`;
			},

			expand_output: (params, result) => {
				if (!result.found) {
					return `${result.message} Не перезапускай команду ради этого сам — сперва скажи пользователю, что подробность недоступна.`;
				}
				const more = result.truncated
					? `\n\n[показаны первые ${result.shownLines} из ${result.totalLines} строк — сузь запрос параметром query]`
					: '';
				return `Команда: ${result.command}\n${result.message}\n\n${result.text}${more}`;
			},

			learning_state: (_params, result) => {
				if (!result.missionReady) {
					const questions = result.missingQuestions.map(question => `- ${question}`).join('\n');
					return `${result.message}\n\nAsk the learner these, then write the answers into ${LEARNING_DIR}/${MISSION_FILE} before building any lesson:\n${questions}\n\nDo not answer them on their behalf, and do not start teaching around them: a lesson built without a mission is a retelling of a textbook — correct and useless.`;
				}
				const mission = result.mission;
				const missionText = mission
					? `Зачем: ${mission.why}\nУровень: ${mission.level}\nУспех: ${mission.success}\nФормат: ${mission.format}`
					: '';
				const history = result.records.length === 0
					? 'Записей пока нет — это первый урок.'
					: result.records.map(record => {
						const stuck = record.stuck.length > 0 ? `застрял: ${record.stuck.join('; ')}` : 'без застреваний';
						return `- ${record.lesson} — освоено: ${record.learned.join('; ') || '—'}; ${stuck}`;
					}).join('\n');
				const instruction = result.difficulty === 'easier'
					? `Build the next lesson around exactly this, do not move on: ${result.revisit.join('; ')}.`
					: result.difficulty === 'harder'
						? `Step the difficulty up by one notch — not a whole course, one step.`
						: `Hold the current level.`;
				const sources = result.resources
					? `\n\nИсточники (учить только по ним):\n${result.resources.trim()}`
					: `\n\nВ ${LEARNING_DIR}/${RESOURCES_FILE} источников нет. Ask the learner for the primary sources rather than teaching from memory.`;
				const notes = result.notes ? `\n\nПредпочтения ученика:\n${result.notes.trim()}` : '';
				return `${result.message}\n\n${missionText}\n\nИстория:\n${history}\n\nСложность: ${result.difficulty} — ${result.difficultyReason}\n${instruction}${sources}${notes}\n\nEnd the lesson with a 'learning_record' call; nothing else survives this thread.`;
			},

			learning_record: (_params, result) => {
				const problems = result.problems?.length ? `\n${result.problems.join('; ')}.` : '';
				return `${result.message}${problems} Следующая сессия начнёт с этой записи, а не с нуля.`;
			},

			review_checklist: (_params, result) => {
				// Агенту возвращается только факт: список ушёл человеку. Пересказывать ему его же
				// пункты незачем — он их и написал, а вот итог проверки придёт отдельным сообщением.
				return `${result.message} Не отвечай «готово», пока не придёт результат проверки: пункты, отмеченные как нерабочие, вернутся тебе словами пользователя.`;
			},

			measure_metric: (params, result) => {
				if (!result.configured) {
					return `${result.message} Ask the user to set 'vibeide.agent.optimize.command' — do not substitute a benchmark of your own, and do not judge the change by reading the code.`;
				}
				if (result.verdict === 'unmeasured' || result.value === undefined) {
					return `${result.message}\n\nThe measurement failed, which is not the same as the change being bad. Fix the measurement command first; do not draw a conclusion from a missing number.`;
				}
				if (params.purpose === 'baseline') {
					return `${result.message}\n\nMake one change at a time, then measure again with purpose='candidate'.`;
				}

				const tail = result.verdict === 'keep'
					? `Keep it. The baseline is now ${result.baseline}.`
					: `Roll this change back before trying the next idea — the baseline is still ${result.baseline}.`;
				const streak = (result.consecutiveFailures ?? 0) >= 3
					? `\n\n${result.consecutiveFailures} attempts in a row without an improvement. The cheap ideas are spent: say what you tried and stop, rather than burning the budget on more of the same.`
					: '';
				return `Measured ${result.value} against a baseline of ${result.baseline}. ${result.message}\n\n${tail}${streak}`;
			},

			code_graph: (params, result) => {
				if (!result.indexReady) {
					return `The repository index has not warmed up yet, so the code graph is empty. This means "not indexed", not "not connected" — fall back to search for now.`;
				}
				if (params.query === 'report') {
					return result.report ?? '';
				}
				// Provenance goes into every line: without it the model cannot tell a fact read from
				// the source from a resolver's guess, and the whole point of the graph is lost.
				const label = (id: string) => result.nodes.find(node => node.id === id)?.label ?? id;
				const edgeLines = result.edges.map(edge => `${label(edge.from)} --${edge.kind} (${edge.provenance})--> ${label(edge.to)}`);

				if (params.query === 'path') {
					if (!result.trace) {
						return `No connection found between ${params.target} and ${params.to} within the graph.`;
					}
					return `Path (${result.trace.length} nodes):\n${result.trace.map(label).join('\n  -> ')}\n\nEdges:\n${edgeLines.join('\n')}`;
				}
				if (result.nodes.length === 0) {
					return `Nothing known about ${params.target}. Either the path is wrong, or the file is outside the indexed workspace.`;
				}
				const notes = result.nodes.filter(node => node.kind === 'note');
				const header = params.query === 'why'
					? `Why ${params.target} is in the picture:`
					: `Neighbours of ${params.target}:`;
				return [
					header,
					...edgeLines,
					notes.length > 0 ? `\nNotes explaining this code:\n${notes.map(note => `  ${note.file}:${note.line ?? '?'} ${note.label}`).join('\n')}` : '',
				].filter(Boolean).join('\n');
			},
			go_to_definition: (params, result) => {
				if (result.locations.length === 0) {
					return `No definition found at line ${params.line}, column ${params.column} in ${params.uri.fsPath}`;
				}
				return result.locations.map((loc, i) =>
					`Definition ${i + 1}: ${loc.uri.fsPath}:${loc.startLine}:${loc.startColumn}`
				).join('\n');
			},
			find_references: (params, result) => {
				if (result.locations.length === 0) {
					return `No references found for symbol at line ${params.line}, column ${params.column} in ${params.uri.fsPath}`;
				}
				return `Found ${result.locations.length} reference(s):\n${result.locations.map((loc, i) =>
					`${i + 1}. ${loc.uri.fsPath}:${loc.startLine}:${loc.startColumn}`
				).join('\n')}`;
			},
			search_symbols: (params, result) => {
				if (result.symbols.length === 0) {
					return `No symbols found matching "${params.query}"${params.uri ? ` in ${params.uri.fsPath}` : ' in workspace'}`;
				}
				return `Found ${result.symbols.length} symbol(s):\n${result.symbols.map((sym, i) =>
					`${i + 1}. ${sym.name} (${sym.kind}) - ${sym.uri.fsPath}:${sym.startLine}:${sym.startColumn}`
				).join('\n')}`;
			},
			automated_code_review: (params, result) => {
				if (result.issues.length === 0) {
					return `No issues found in ${params.uri.fsPath}. Code looks good!`;
				}
				const bySeverity = { error: [] as typeof result.issues, warning: [] as typeof result.issues, info: [] as typeof result.issues };
				for (const issue of result.issues) {
					bySeverity[issue.severity].push(issue);
				}
				let output = `Code review for ${params.uri.fsPath}:\n\n`;
				if (bySeverity.error.length > 0) {
					output += `Errors (${bySeverity.error.length}):\n${bySeverity.error.map(i => `  Line ${i.line}: ${i.message}${i.suggestion ? `\n    Suggestion: ${i.suggestion}` : ''}`).join('\n')}\n\n`;
				}
				if (bySeverity.warning.length > 0) {
					output += `Warnings (${bySeverity.warning.length}):\n${bySeverity.warning.map(i => `  Line ${i.line}: ${i.message}${i.suggestion ? `\n    Suggestion: ${i.suggestion}` : ''}`).join('\n')}\n\n`;
				}
				if (bySeverity.info.length > 0) {
					output += `Info (${bySeverity.info.length}):\n${bySeverity.info.map(i => `  Line ${i.line}: ${i.message}${i.suggestion ? `\n    Suggestion: ${i.suggestion}` : ''}`).join('\n')}`;
				}
				return output;
			},
			generate_tests: (params, result) => {
				return `Generated test file: ${result.testFileUri.fsPath}\n\nTest code:\n\`\`\`\n${result.testCode}\n\`\`\``;
			},
			rename_symbol: (params, result) => {
				if (result.changes.length === 0) {
					return `No changes made. Could not find symbol to rename at line ${params.line}, column ${params.column} in ${params.uri.fsPath}`;
				}
				return `Renamed symbol to "${params.newName}" in ${result.changes.length} location(s):\n${result.changes.map((c, i) =>
					`${i + 1}. ${c.uri.fsPath}:${c.line}:${c.column}`
				).join('\n')}`;
			},
			extract_function: (params, result) => {
				return `Extracted function "${params.functionName}" from lines ${params.startLine}-${params.endLine}.\n\nNew function:\n\`\`\`\n${result.newFunctionCode}\n\`\`\`\n\nReplacement code:\n\`\`\`\n${result.replacementCode}\n\`\`\``;
			},
			// ---
			create_file_or_folder: (params, result) => {
				if (params.isFolder) {
					return `Folder created at ${params.uri.fsPath}.`;
				}
				// Be explicit that the file is EMPTY. Models otherwise read "successfully
				// created" as "created with the content I intended" and move on without
				// ever writing it — the file stays 0 bytes until the user notices.
				return `Empty file created at ${params.uri.fsPath}. It has NO content yet (0 bytes). To write its contents, call rewrite_file with this uri now — do not assume the file contains anything until you have written it.`;
			},
			delete_file_or_folder: (params, result) => {
				return `URI ${params.uri.fsPath} successfully deleted.`;
			},
			edit_file: (params, result) => {
				const lintErrsString = (
					this.vibeideSettingsService.state.globalSettings.includeToolLintErrors ?
						(result.lintErrors ? ` Lint errors found after change:\n${stringifyLintErrors(result.lintErrors)}.\nIf this is related to a change made while calling this tool, you might want to fix the error.`
							: ` No lint errors found.`)
						: '');

				const indentNote = result.indentationNote ? `\n${result.indentationNote}` : '';
				// Предупреждение идёт ПОСЛЕ подтверждения правки: файл изменён, это факт, и подменять
				// его тревогой нельзя — иначе агент решит, что правка не прошла, и станет повторять её.
				const reinventedNote = result.reinvented ? `\n\n${result.reinvented}` : '';
				return `Change successfully made to ${params.uri.fsPath}.${quickFixNote(result.quickFixesApplied)}${lintErrsString}${indentNote}${reinventedNote}`;
			},
			rewrite_file: (params, result) => {
				const quickFixes = quickFixNote(result.quickFixesApplied);
				const lintErrsString = (
					this.vibeideSettingsService.state.globalSettings.includeToolLintErrors ?
						(result.lintErrors ? ` Lint errors found after change:\n${stringifyLintErrors(result.lintErrors)}.\nIf this is related to a change made while calling this tool, you might want to fix the error.`
							: ` No lint errors found.`)
						: '');

				// Как и в edit_file: предупреждение после подтверждения записи, а не вместо него.
				const reinventedNote = result.reinvented ? `\n\n${result.reinvented}` : '';
				return `Change successfully made to ${params.uri.fsPath}.${quickFixes}${lintErrsString}${reinventedNote}`;
			},
			run_command: (params, result) => {
				const { resolveReason, result: result_, backgroundId } = result;
				if (backgroundId) {
					return `${result_}\n(background_id=${backgroundId})`;
				}
				// success
				if (resolveReason.type === 'done') {
					return `${result_}\n(exit code ${resolveReason.exitCode})`;
				}
				// normal command — inactivity timeout TERMINATES the command (temporary terminal is
				// disposed via interrupt()), so the output is PARTIAL. Make non-completion explicit so
				// the agent doesn't treat it as a finished step (roadmap #1640).
				if (resolveReason.type === 'timeout') {
					const usedTimeoutMs = params.timeoutMs ?? MAX_TERMINAL_INACTIVE_TIME * 1000;
					const awaitingInput = looksLikeShellAwaitingInput(typeof result_ === 'string' ? result_ : '');
					return `${result_}\n${formatTerminalTimeoutNotice(Math.round(usedTimeoutMs / 1000), awaitingInput)}`;
				}
				throw new Error(`Unexpected internal error: Terminal command did not resolve with a valid reason.`);
			},
			run_nl_command: (params, result) => {
				const { resolveReason, result: result_, parsedCommand, explanation } = result;
				const commandInfo = `Parsed command: \`${parsedCommand}\`\n${explanation}\n\n`;
				// success
				if (resolveReason.type === 'done') {
					return `${commandInfo}${result_}\n(exit code ${resolveReason.exitCode})`;
				}
				// normal command
				if (resolveReason.type === 'timeout') {
					const awaitingInput = looksLikeShellAwaitingInput(typeof result_ === 'string' ? result_ : '');
					const tail = awaitingInput
						? ' The shell was waiting for more input (a ">>" continuation prompt) — most likely an unterminated quote or here-string. Do NOT retry the same command; to write file contents use the rewrite_file or edit_file tool instead of building the file line-by-line in the shell.'
						: ' To try with more time, open a persistent terminal and run the command there.';
					return `${commandInfo}${result_}\nTerminal command ran, but was automatically killed by VibeIDE after ${MAX_TERMINAL_INACTIVE_TIME}s of inactivity and did not finish successfully.${tail}`;
				}
				throw new Error(`Unexpected internal error: Terminal command did not resolve with a valid reason.`);
			},

			run_persistent_command: (params, result) => {
				const { resolveReason, result: result_, } = result;
				const { persistentTerminalId } = params;
				// success
				if (resolveReason.type === 'done') {
					return `${result_}\n(exit code ${resolveReason.exitCode})`;
				}
				// bg command
				if (resolveReason.type === 'timeout') {
					const awaitingInput = looksLikeShellAwaitingInput(typeof result_ === 'string' ? result_ : '');
					const suffix = awaitingInput
						? ` The shell is waiting for more input (a ">>" continuation prompt) and will not proceed on its own — most likely an unterminated quote or here-string. Cancel it with kill_persistent_terminal and use rewrite_file/edit_file to write file contents instead of building the file line-by-line in the shell.`
						: '';
					return `${result_}\nTerminal command is running in terminal ${persistentTerminalId}. The given outputs are the results after ${MAX_TERMINAL_BG_COMMAND_TIME} seconds.${suffix}`;
				}
				throw new Error(`Unexpected internal error: Terminal command did not resolve with a valid reason.`);
			},

			open_persistent_terminal: (_params, result) => {
				const { persistentTerminalId } = result;
				return `Successfully created persistent terminal. persistentTerminalId="${persistentTerminalId}"`;
			},
			kill_persistent_terminal: (params, _result) => {
				return `Successfully closed terminal "${params.persistentTerminalId}".`;
			},
			kill_background_command: (_params, result) => {
				return result.killed
					? `Killed background command "${result.backgroundId}".`
					: `No active background command with id "${result.backgroundId}" — it may have already exited.`;
			},
			read_background_output: (_params, result) => {
				const status = result.isRunning ? 'still running' : 'finished';
				return `Background command "${result.backgroundId}" (${status}):\n\`\`\`\n${result.output}\n\`\`\``;
			},

			// ---

			web_search: (params, result) => {
				if (result.results.length === 0) {
					return `No search results found for "${params.query}".`;
				}
				return result.results.map((r, i) =>
					`${i + 1}. ${r.title}\n   URL: ${r.url}\n   ${r.snippet}`
				).join('\n\n');
			},

			extract_structured: (_params, result) => {
				const note = result.truncated ? '\n\n(страница была длиннее окна модели и обрезана — поля из её конца могли не попасть)' : '';
				return `Извлечено из ${result.url} моделью ${result.model}:\n\n${JSON.stringify(result.data, null, 2)}${note}`;
			},
			browse_url: (params, result) => {
				const titleStr = result.title ? `Title: ${result.title}\n\n` : '';
				const metadataStr = result.metadata?.publishedDate ? `Published: ${result.metadata.publishedDate}\n\n` : '';
				return `${titleStr}${metadataStr}Content from ${result.url}:\n\n${result.content.substring(0, 10000)}${result.content.length > 10000 ? '\n\n... (content truncated)' : ''}`;
			},
			vibe_complete: (_params, result) => {
				// Normally unreached (loop short-circuits before dispatch); harmless otherwise.
				return result.summary ? `Ход завершён. Итог: ${result.summary}` : 'Ход завершён.';
			},
			run_code_mode: (_params, result) => {
				// Отчёт собран заранее: значение скрипта, вывод и список вызовов уже размечены
				return result.output;
			},
			tool_search: (_params, result) => {
				if (result.matches.length === 0) {
					// Пустая выдача без списка кандидатов читается как «инструментов нет вовсе» — модель начинает выдумывать имена
					const candidates = this._toolSearchCandidates().map(tool => tool.name);
					return `No matching tools. Available candidates: ${candidates.join(', ') || '(none)'}`;
				}
				return [
					`Loaded: ${result.loaded.join(', ')}`,
					...result.matches.map(match => `${match.name} — ${match.description}`),
				].join('\n');
			},
		};



	}

	/**
	 * Кандидаты `tool_search`: всё, что `availableTools` отдал бы в текущем режиме чата без откладывания
	 *
	 * MCP приходят из `mcpService` — того же источника, из которого рендерер передаёт их в запрос,
	 * поэтому выдача совпадает с тем, что модель увидела бы схемами
	 */
	private _toolSearchCandidates(): InternalToolInfo[] {
		const chatMode = this.vibeideSettingsService.state.globalSettings.chatMode;
		const tools = availableTools(chatMode, this._mcpService.getMCPTools()) ?? [];
		return tools.filter(tool => tool.name !== TOOL_SEARCH_TOOL_NAME);
	}

	/**
	 * Что история говорит о файлах, которые правятся прямо сейчас.
	 *
	 * Набор файлов берётся из рабочей папки, а не от модели: вопрос «что вы забыли тронуть» имеет
	 * смысл только про фактическую правку, а не про ту, которую агент собирался сделать.
	 */
	private async _couplingReport(): Promise<string> {
		const changed = changedFilesFromStat(await this._gitRead.stat());
		if (changed.length === 0) {
			return localize('vibeide.coupling.noChanges', "Изменений нет — сопоставлять с историей нечего.");
		}
		const days = this._configurationService.getValue<number>('vibeide.coupling.historyDays') ?? 365;
		const maxCommits = this._configurationService.getValue<number>('vibeide.coupling.maxCommits') ?? 2000;
		const thresholds: ICouplingThresholds = {
			maxFilesPerCommit: this._configurationService.getValue<number>('vibeide.coupling.maxFilesPerCommit') ?? DEFAULT_COUPLING_THRESHOLDS.maxFilesPerCommit,
			minPairCommits: this._configurationService.getValue<number>('vibeide.coupling.minPairCommits') ?? DEFAULT_COUPLING_THRESHOLDS.minPairCommits,
			minPairRatio: this._configurationService.getValue<number>('vibeide.coupling.minPairRatio') ?? DEFAULT_COUPLING_THRESHOLDS.minPairRatio,
			bugWindowDays: this._configurationService.getValue<number>('vibeide.coupling.bugWindowDays') ?? DEFAULT_COUPLING_THRESHOLDS.bugWindowDays,
		};

		const commits = parseCommitLog(await this._gitRead.couplingLog(days, maxCommits));
		if (commits.length === 0) {
			return localize('vibeide.coupling.noHistory', "История за выбранное окно пуста — выводы делать не из чего.");
		}
		const pairs = coupledWith(commits, changed, thresholds);
		const bugs = bugHistory(commits, changed, Date.now(), thresholds);
		return `${localize('vibeide.coupling.changed', "Сейчас изменены: {0}", changed.join(', '))}\n\n${renderCoupling(pairs, bugs)}`;
	}

	/** Roadmap § B.2: advisory territorial locks (.vibe/agent-locks.json) — supervised blocks, auto → audit */
	private async _checkAdvisoryTerritorialLocks(uri: URI): Promise<void> {
		const conflict = await this._agentTerritorialLockService.evaluateWrite(uri);
		if (!conflict) {
			return;
		}
		const mode = this.vibeideSettingsService.state.globalSettings.chatPermissionMode;
		const autoEdits = EDIT_APPROVAL_FREE_PERMISSION_MODES.includes(mode);
		const holders = conflict.holders.join(', ');
		const patterns = conflict.patterns.join(', ');
		const detail = `holders=${holders}; patterns=${patterns}`;
		if (autoEdits) {
			if (this._auditLogService.isEnabled()) {
				void this._auditLogService.append({
					ts: Date.now(),
					actor: 'agent',
					action: 'advisory_territorial_lock',
					ok: true,
					files: [uri.fsPath],
					meta: { holders: conflict.holders, patterns: conflict.patterns },
				});
			}
			vibeLog.warn('tools', `Advisory territorial lock (auto edit, audit): ${detail}`);
			return;
		}
		throw new Error(`[VibeIDE] Advisory territorial lock — write blocked in supervised mode (${detail}). Adjust .vibe/agent-locks.json or use an approved/auto edit workflow.`);
	}

	/**
	 * Переменные слота дерева агента, в котором запускается команда: свой порт и имя стенда
	 * Слот берётся по папке запуска, поэтому инструменту не нужен лишний параметр, а команда вне дерева идёт как раньше
	 */
	private async _slotEnvOf(cwd: string | null | undefined): Promise<Record<string, string> | undefined> {
		const root = cwd ? agentWorktreeRootOf(cwd, WORKTREE_DIR) : undefined;
		if (!root) {
			return undefined;
		}
		try {
			const content = await this.fileService.readFile(URI.joinPath(URI.file(root), WORKTREE_SLOT_ENV_FILE));
			const env = parseSlotEnvFile(content.value.toString());
			return Object.keys(env).length > 0 ? env : undefined;
		} catch {
			// Дерево без слота (слоты выключены или все заняты) — команда идёт с обычным окружением
			return undefined;
		}
	}

	/**
	 * Detects dangerous terminal commands that may cause data loss or system changes.
	 * Returns 'high' for extremely dangerous commands, 'medium' for potentially risky, or 'low' for safe.
	 */

	/**
	 * Stops before a destructive shell command and asks the human, in words, about THIS command.
	 *
	 * The deterministic classifier already existed (`analyzeNLShellSafety`, with tests and named
	 * reasons) but was wired only to the natural-language parser — the terminal tool, the path the
	 * agent actually uses, judged nothing about content. What stood here instead was a warning
	 * notification: it appeared next to a command that ran anyway, which is a label on a decision
	 * already made, not a decision point.
	 *
	 * The whole line is judged, not its first word: the dangerous half of `npm test && rm -rf build`
	 * is the half after the `&&`.
	 *
	 * `ambiguous` is deliberately NOT gated. It means "a bare `git`/`npm` without arguments" — that
	 * is a question for the natural-language parser, which has to guess an intent; a shell line that
	 * says exactly `git` is harmless, and a dialog there would train the user to click through.
	 *
	 * Risky-but-not-destructive commands still only get a notification. Code fetched from the network
	 * and handed to an interpreter (`curl … | sh`) is destructive and stops here like `rm -rf`.
	 */
	private async _gateDestructiveCommand(command: string, humanApproved = false): Promise<void> {
		// Человек уже одобрил именно эту строку в карточке, видя команду и причину вопроса: второй диалог — тот же вопрос
		if (humanApproved) {
			return;
		}
		const roots = this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri.fsPath);
		const outside = commandPathsOutsideScope(command, { roots, caseInsensitive: isMacintosh || isWindows });
		const critical = outside.some(item => item.critical);
		const destructive = analyzeShellLine(command);
		const confirmationDisabled = this._configurationService.getValue<boolean>('vibeide.agent.confirmDestructiveCommands') === false;

		if (!destructive && outside.length === 0) {
			if (this._isRiskyCommand(command)) {
				this.notificationService.info(localize('vibeide.riskyCommand', "Команда с риском: {0}. Проверьте её перед выполнением.", command.split('\n')[0].slice(0, 300)));
			}
			return;
		}
		// Выключенная настройка снимает вопрос о разрушительности, но не о том, что команда
		// адресует корень тома: такой путь не должен выполняться без человека никогда
		if (confirmationDisabled && !critical) {
			if (destructive) {
				this.notificationService.warn(`⚠️ Разрушительная команда выполнена без подтверждения (проверка выключена): ${command}`);
			} else if (this._isRiskyCommand(command)) {
				this.notificationService.info(localize('vibeide.riskyCommand', "Команда с риском: {0}. Проверьте её перед выполнением.", command.split('\n')[0].slice(0, 300)));
			}
			return;
		}
		const outsideDetail = outside.length > 0 ? describeOutsidePaths(outside) : '';
		const criticalDetail = critical
			? localize('vibeide.outsidePathsCommand.critical', "Среди путей есть корень диска или домашней папки: очистка такого пути уничтожает всё, что на нём есть.")
			: '';
		const destructiveDetail = destructive
			? localize('vibeide.destructiveCommand.detail', "{0}\n\nПризнаки: {1}\n\nЭто действие может уничтожить данные, и отменить его нечем.", command.split('\n')[0].slice(0, 300), destructive.reasons.join(', '))
			: '';
		const detail = [outsideDetail, criticalDetail, destructiveDetail].filter(part => part.length > 0).join('\n\n');
		const { confirmed } = await this.dialogService.confirm({
			type: 'warning',
			message: outside.length > 0
				? localize('vibeide.outsidePathsCommand', "Команда работает с путями вне проекта")
				: localize('vibeide.destructiveCommand', "Выполнить разрушительную команду?"),
			detail,
			primaryButton: localize('vibeide.destructiveCommand.run', "Выполнить"),
		});
		if (!confirmed) {
			if (outside.length > 0) {
				throw new ToolValidationError({
					code: 'outside_paths_declined',
					message: `Пользователь отказался выполнять команду с путями вне проекта (${outside.map(item => item.path).join(', ')}). Предложите путь внутри папок проекта или спросите, что делать.`,
					hint: 'Не повторяйте ту же команду: решение принял человек.',
				});
			}
			throw new ToolValidationError({
				code: 'destructive_command_declined',
				message: `Пользователь отказался выполнять разрушительную команду (${destructive?.reasons.join(', ')}). Предложите более безопасный путь или спросите, что делать.`,
				hint: 'Не повторяйте ту же команду: решение принял человек.',
			});
		}
	}

	/**
	 * Risky but not destructive — worth a line in the notifications, not a dialog.
	 *
	 * Destructive commands (data loss, code from the network) are decided by `analyzeShellLine` and
	 * gated above. This used to grade a 'high' tier as well, and nothing read it: the caller acted on
	 * 'medium' alone, so the most dangerous patterns here (`curl … | sh`, `git push -f`, `fdisk`)
	 * produced no signal at all. Those now live in the analyzer, where they stop the command; what is
	 * left here only informs.
	 */
	private _isRiskyCommand(command: string): boolean {
		const normalizedCmd = command.trim().toLowerCase();
		// Lower-case patterns only: the command is lower-cased above, and the capital `-R` that
		// `chown -R` / `pacman -R` were written with never matched anything.
		const riskyPatterns = [
			/sudo\s+/,            // Privilege escalation
			/chmod\s+/,           // Permission changes
			/chown\s+/,           // Ownership changes
			/rm\s+/,              // Delete (but not recursive)
			/del\s+/,             // Windows delete
			/rmdir\s+/,           // Directory removal
			/unlink\s+/,          // File unlinking
			/mv\s+.*\s+\.\.\//,   // Moving files outside workspace
			/cp\s+.*\s+\.\.\//,   // Copying files outside workspace
			/git\s+push/,         // Git push (could push to wrong remote)
			/git\s+reset/,        // Git reset
			/npm\s+install\s+-g/, // Global npm installs
			/pip\s+install\s+--user/, // User-level pip installs
			/uninstall/,          // npm/pip/apt uninstalls
			/purge\s+/,
			/docker\s+rm/,        // Docker container removal
			/docker\s+rmi/,       // Docker image removal
			/kubectl\s+delete/,   // Kubernetes deletion
			/systemctl\s+/,
			/service\s+/,
			/apt\s+remove/,
			/yum\s+remove/,
			/pacman\s+-r/,
			/echo\s+.*\|\s*(?:ba|z)?sh\b/, // Local text piped into a shell
		];
		return riskyPatterns.some(pattern => pattern.test(normalizedCmd));
	}

	/**
	 * Record what the agent now knows about a file: its content and where that content came from.
	 * Called after a read and after every successful write, so a chain of edits keeps passing the
	 * pre-apply check while a change made by anyone else does not.
	 */
	private _markFileRead(uri: URI, content: string, source: FileBaseSource): void {
		this._filesReadInSession.set(uri.toString(), captureFileBase(content, source));
	}

	private _hasBeenRead(uri: URI): boolean {
		return this._filesReadInSession.has(uri.toString());
	}

	/** Compare the file as the agent read it against the content it is about to write over. */
	private _verifyFileBase(uri: URI, currentContent: string, source: FileBaseSource): FileBaseVerdict {
		return verifyFileBase(this._filesReadInSession.get(uri.toString()), captureFileBase(currentContent, source));
	}

	/**
	 * Let the editor fix what it can before the remaining errors are billed to the model.
	 *
	 * A missing import, an unused qualifier, a misspelled member — the language service repairs
	 * these deterministically and for free, while the agent loop was paying tokens for a round trip
	 * to fix them. Applied fixes are reported back to the model so a file changing under it is never
	 * a surprise. Failure is not fatal: the errors simply travel to the model as before.
	 */
	/**
	 * То же для перезаписи файла целиком: сравнивается со снимком ДО записи, поэтому объявления,
	 * которые в файле уже были, находкой не считаются.
	 */
	private async _checkReinventedInRewrite(uri: URI, previousContent: string, newContent: string): Promise<string | undefined> {
		try {
			if (!touchesUi([uri.fsPath])) { return undefined; }
			const { context } = await this.designContextService.read();
			const names = context.uiKit?.componentNames ?? [];
			if (names.length === 0) { return undefined; }
			const found = findReinventedInRewrite(previousContent, newContent, names);
			return renderReinventedWarning(found, '.vibe/design/uiKit.md') || undefined;
		} catch {
			// Проверка вспомогательная: её поломка не должна отменять успешную перезапись.
			return undefined;
		}
	}

	/**
	 * Предупреждение, если правка объявляет компонент, который в проекте уже есть.
	 *
	 * Только для файлов интерфейса: объявление класса в тесте или в документации ничего не дублирует.
	 * Из блоков SEARCH/REPLACE берутся только REPLACE-части — SEARCH это то, что было, и объявления
	 * в нём принадлежат существующему коду.
	 */
	private async _checkReinventedComponents(uri: URI, searchReplaceBlocks: string): Promise<string | undefined> {
		try {
			if (!touchesUi([uri.fsPath])) { return undefined; }
			const { context } = await this.designContextService.read();
			const names = context.uiKit?.componentNames ?? [];
			if (names.length === 0) { return undefined; }
			const added = extractReplaceSides(searchReplaceBlocks);
			const found = findReinventedComponents(added, names);
			return renderReinventedWarning(found, '.vibe/design/uiKit.md') || undefined;
		} catch {
			// Проверка вспомогательная: её поломка не должна отменять успешную правку файла.
			return undefined;
		}
	}

	private async _applyFreeQuickFixes(uri: URI): Promise<string[] | undefined> {
		if (!(this._configurationService.getValue<boolean>('vibeide.tools.autoQuickFix') ?? true)) {
			return undefined;
		}
		try {
			const applied = await this._errorDetectionService.applyPreferredQuickFixes(uri);
			return applied.length > 0 ? applied : undefined;
		} catch (error) {
			vibeLog.warn('toolsService', '[toolsService] quick-fix pass failed:', error);
			return undefined;
		}
	}

	/**
	 * Land the quick-fix pass: write it to disk and refresh the file's signature.
	 *
	 * Both halves are required and both were missing at first. The fixes are applied to the text
	 * model AFTER the tool's own save, so without saving again the file stays dirty and disk keeps
	 * the unfixed content. And the signature was recorded BEFORE the pass, so the very next edit to
	 * the same file failed pre-apply verification against a file this tool had changed itself.
	 */
	private async _settleQuickFixes(
		uri: URI,
		applied: string[] | undefined,
		modelService: IVibeideModelService,
	): Promise<void> {
		if (!applied?.length) { return; }
		try {
			await modelService.saveModel(uri);
		} catch (error) {
			vibeLog.warn('toolsService', '[toolsService] saving quick-fixes failed:', error);
		}
		this._markFileRead(uri, modelService.getModel(uri).model?.getValue(EndOfLinePreference.LF) ?? '', 'buffer');
	}

	private _getLintErrors(uri: URI): { lintErrors: LintErrorItem[] | null } {
		const lintErrors = this.markerService
			.read({ resource: uri })
			.filter(l => l.severity === MarkerSeverity.Error || l.severity === MarkerSeverity.Warning)
			.slice(0, 100)
			.map(l => ({
				code: typeof l.code === 'string' ? l.code : l.code?.value || '',
				message: (l.severity === MarkerSeverity.Error ? '(error) ' : '(warning) ') + l.message,
				startLineNumber: l.startLineNumber,
				endLineNumber: l.endLineNumber,
			} satisfies LintErrorItem));

		if (!lintErrors.length) { return { lintErrors: null }; }
		return { lintErrors, };
	}



	/**
	 * One extraction call, the way the extraction model expects it: a single user message holding the
	 * page, no system prompt, the schema in `response_format`. It never goes through the chat path,
	 * which would add a system prompt the model cannot take.
	 */
	private _askExtractionModel(selection: ModelSelection, html: string, schema: Record<string, unknown>): Promise<string> {
		return new Promise<string>((resolve, reject) => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const finish = (outcome: { text?: string; error?: string }) => {
				if (settled) { return; }
				settled = true;
				if (timer !== undefined) { clearTimeout(timer); }
				if (outcome.error !== undefined) { reject(new Error(`Модель извлечения не ответила: ${outcome.error}`)); }
				else { resolve(outcome.text ?? ''); }
			};
			const requestId = this._llmMessageService.sendLLMMessage({
				messagesType: 'chatMessages',
				messages: [{ role: 'user', content: html } as never],
				separateSystemMessage: undefined,
				chatMode: 'normal',
				modelSelection: selection,
				modelSelectionOptions: undefined,
				overridesOfModel: this.vibeideSettingsService.state.overridesOfModel,
				extraBody: extractionRequestBody(schema),
				onText: () => { },
				onFinalMessage: p => finish({ text: p.fullText }),
				onError: e => finish({ error: e.message || String(e) }),
				onAbort: () => finish({ error: 'запрос прерван' }),
				logging: { loggingName: `Extract/${selection.providerName}` },
			});
			if (requestId === null) {
				finish({ error: 'провайдер не принял запрос' });
				return;
			}
			timer = setTimeout(() => {
				this._llmMessageService.abort(requestId);
				finish({ error: `нет ответа за ${EXTRACT_TIMEOUT_MS / 1000} с` });
			}, EXTRACT_TIMEOUT_MS);
		});
	}
}

registerSingleton(IToolsService, ToolsService, InstantiationType.Eager);
