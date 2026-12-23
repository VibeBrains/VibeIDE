/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { URI } from '../../../../base/common/uri.js';
import { RawMCPToolCall } from './mcpServiceTypes.js';
import { SnakeCaseKeys } from './prompt/snakeCase.js';
import { RawToolParamsObj } from './sendLLMMessageTypes.js';
import { ReviewChecklist } from './chatThreadServiceTypes.js';
import { SlopReport } from './textSlop/textSlop.js';
import type { IToolSearchMatch } from './prompt/toolDeferral.js';



export type TerminalResolveReason = { type: 'timeout' } | { type: 'done'; exitCode: number };

export type LintErrorItem = { code: string; message: string; startLineNumber: number; endLineNumber: number };

// Partial of IFileStat
export type ShallowDirectoryItem = {
	uri: URI;
	name: string;
	isDirectory: boolean;
	isSymbolicLink: boolean;
};


/**
 * Categories of user-approval required for a tool. `'MCP tools'` is the
 * generic bucket for external MCP servers — built-in tools never use it
 * (their categories are 'edits' / 'terminal').
 *
 * The mapping `(builtin tool name) → ToolApprovalType` is no longer hand-
 * curated here — each per-tool module under `prompt/tools/*` declares its
 * own `approvalType` field on its `ToolDef`, and the consolidated Record
 * `approvalTypeOfBuiltinToolName` is DERIVED from `builtinToolDefs` in
 * `prompt/tools/index.ts`. Single source of truth = each tool's module.
 *
 * Consumers that need the runtime Record import it from prompt/tools:
 *   import { approvalTypeOfBuiltinToolName } from '../common/prompt/tools/index.js'
 */
export type ToolApprovalType = 'edits' | 'terminal' | 'MCP tools';

export const toolApprovalTypes = new Set<ToolApprovalType>(['edits', 'terminal', 'MCP tools']);

/** Что вызывающий знает о человеке сверх решения: одобрил ли он уже именно этот вызов */
export interface IBuiltinToolCallOptions {
	/** человек одобрил этот вызов в карточке, видя команду и причину вопроса */
	readonly humanApproved?: boolean;
}




// PARAMS OF TOOL CALL
export type BuiltinToolCallParams = {
	'read_file': { uri: URI; startLine: number | null; endLine: number | null; pageNumber: number; lineLimit: number | null; withLineNumbers: boolean };
	'ls_dir': { uri: URI; pageNumber: number };
	'get_dir_tree': { uri: URI };
	'search_pathnames_only': { query: string; includePattern: string | null; pageNumber: number };
	'search_for_files': { query: string; isRegex: boolean; searchInFolder: URI | null; pageNumber: number };
	'search_in_file': { uri: URI; query: string; isRegex: boolean };
	'glob': { pattern: string; searchInFolder: URI | null; pageNumber: number };
	'grep': { pattern: string; glob: string | null; fileType: string | null; searchInFolder: URI | null; outputMode: 'content' | 'files_with_matches' | 'count'; contextBefore: number; contextAfter: number; caseInsensitive: boolean; multiline: boolean; headLimit: number; pageNumber: number };
	'read_lint_errors': { uri: URI };
	'git_state': { what: 'status' | 'diff' | 'branch' | 'log' | 'coupling' };
	'expand_output': { ref: string; query: string | null };
	'open_file': { uri: URI };
	'go_to_definition': { uri: URI; line: number; column: number };
	'find_references': { uri: URI; line: number; column: number };
	'code_graph': { query: 'neighbors' | 'path' | 'why' | 'report'; target: string; to: string | null };
	'measure_metric': { purpose: 'baseline' | 'candidate'; summary: string | null };
	'review_checklist': { summary: string; items: Array<{ text: string; how?: string }> };
	'handoff': { action: 'write' | 'read'; title: string | null; done: string[]; blockers: string[]; next: string[]; environment: string | null };
	// Читать нечего сужать: ответ целиком и есть контекст обучения.
	'learning_state': Record<never, never>;
	'learning_record': { lesson: string; learned: string[]; stuck: string[] };
	'docs_search': { query: string; limit: number | null };
	'tasks': {
		action: 'list' | 'create' | 'transition';
		title: string | null;
		task_id: string | null;
		to: string | null;
		blocked_reason: string | null;
		dependency_ids: string[] | null;
		intent: string | null;
	};
	'design_review': { severity: 'error' | 'warning' | 'info' | null; viewport: 'desktop' | 'mobile' | 'both'; annotate: boolean };
	// No parameters: the context is whatever the project wrote, and there is nothing to narrow.
	'design_context': Record<never, never>;
	'design_doctor': Record<never, never>;
	// One of the two: `text` when the text is in hand, `path` when it is in a file.
	'vibe_text_slop_check': { path: URI | null; text: string | null };
	'model_council': { question: string; context: string | null };
	'design_document': {
		target: 'product' | 'uikit' | 'system';
		name: string | null;
		audience: string | null;
		positioning: string | null;
		platform: 'web' | 'ios' | 'android' | 'adaptive' | null;
		notes: string | null;
		apply: boolean;
	};
	'search_symbols': { query: string; uri: URI | null };
	'automated_code_review': { uri: URI };
	'generate_tests': { uri: URI; functionName?: string; testFramework?: string };
	'rename_symbol': { uri: URI; line: number; column: number; newName: string };
	'extract_function': { uri: URI; startLine: number; endLine: number; functionName: string };
	// ---
	'rewrite_file': { uri: URI; newContent: string };
	// `searchReplaceBlocks` is the multi-marker form; `oldString`/`newString` are the flat str_replace
	// form (easier for weaker models — they emit two plain string params instead of a marker blob).
	// Validation collapses old/new into a single block, so the exec handler only reads
	// `searchReplaceBlocks`; the flat fields are schema-facing only.
	'edit_file': { uri: URI; searchReplaceBlocks: string; oldString?: string; newString?: string };
	'create_file_or_folder': { uri: URI; isFolder: boolean };
	'delete_file_or_folder': { uri: URI; isRecursive: boolean; isFolder: boolean };
	// ---
	'run_command': { command: string; cwd: string | null; terminalId: string; timeoutMs: number | null; runInBackground: boolean };
	'run_nl_command': { nlInput: string; cwd: string | null; terminalId: string };
	'open_persistent_terminal': { cwd: string | null };
	'run_persistent_command': { command: string; persistentTerminalId: string; timeoutMs: number | null };
	'kill_persistent_terminal': { persistentTerminalId: string };
	'kill_background_command': { backgroundId: string };
	'read_background_output': { backgroundId: string };
	// ---
	'web_search': { query: string; k?: number; refresh?: boolean };
	'browse_url': { url: string; refresh?: boolean };
	/** Extraction by a dedicated model: the page's HTML and a JSON Schema in, JSON matching it out. */
	'extract_structured': { url: string; schema: Record<string, unknown> };
	/** `source` is a link, or a path already resolved and checked like a read_file path; `question` is what to find out */
	'watch_media': { source: string; question: string | null };
	// ---
	'vibe_complete': { summary: string; problem?: string };
	// Один скрипт вместо серии вызовов: внутри он сам зовёт `tools.<имя>(args)`
	'run_code_mode': { script: string };
	// Достаёт схемы отложенных инструментов; maxResults ограничен TOOL_SEARCH_MAX_RESULTS_LIMIT
	'tool_search': { query: string; maxResults: number };
};

// RESULT OF TOOL CALL
export type BuiltinToolResultType = {
	'read_file': { fileContents: string; totalFileLen: number; totalNumLines: number; hasNextPage: boolean; linesReturned: number; startLineReturned: number; endLineReturned: number; truncatedByLineLimit: boolean };
	'ls_dir': { children: ShallowDirectoryItem[] | null; hasNextPage: boolean; hasPrevPage: boolean; itemsRemaining: number };
	'get_dir_tree': { str: string };
	'search_pathnames_only': { uris: URI[]; hasNextPage: boolean; limitHit: boolean };
	'search_for_files': { uris: URI[]; hasNextPage: boolean };
	'search_in_file': { lines: number[] };
	'glob': { uris: URI[]; hasNextPage: boolean; totalMatches: number; limitHit: boolean };
	'grep': { mode: 'content' | 'files_with_matches' | 'count'; matches: Array<{ uri: URI; line: number; column: number; preview: string }>; files: Array<{ uri: URI; count?: number }>; hasNextPage: boolean; totalMatches: number };
	'read_lint_errors': { lintErrors: LintErrorItem[] | null };
	// Plain text on purpose: git's own output is what the model is best at reading, and parsing it
	// into a structure here would throw away the parts we did not think to model.
	'git_state': { what: 'status' | 'diff' | 'branch' | 'log' | 'coupling'; text: string };
	'expand_output': { found: boolean; command?: string; text?: string; totalLines?: number; shownLines?: number; truncated?: boolean; message: string };
	'open_file': {};
	'go_to_definition': { locations: Array<{ uri: URI; startLine: number; startColumn: number; endLine: number; endColumn: number }> };
	'find_references': { locations: Array<{ uri: URI; startLine: number; startColumn: number; endLine: number; endColumn: number }> };
	// `indexReady: false` means the repo index has not warmed yet — an empty answer then means
	// "we don't know", not "nothing is connected", and the stringifier says so out loud.
	// `filesSearched` travels with the hits so an empty list can say WHAT was searched. "Not
	// documented" and "the tool is broken" are different answers, and a silent empty result reads
	// as the latter — which is what sent the agent guessing on the internet in the first place.
	// `file` — имя ВНУТРИ вшитой документации, а не путь на диске: этих файлов в проекте
	// пользователя нет. Читается такой источник только полем `excerpt` и повторным поиском.
	// Без явного признака модель принимает координаты за путь, зовёт `read_file`, получает
	// «не найдено» — и либо объявляет документацию недоступной, либо (хуже) открывает
	// одноимённый файл проекта и цитирует его как нашу документацию. Прецедент 16.08.2026.
	'docs_search': {
		query: string;
		filesSearched: number;
		/** Источник: вшит в приложение — на диске проекта его нет. */
		source: 'shipped-docs';
		hits: Array<{ file: string; heading: string; line: number; excerpt: string }>;
	};
	'tasks': {
		action: 'list' | 'create' | 'transition';
		/** Present for every action: the register as it stands after the call. */
		tasks: Array<{ id: string; title: string; status: string; waitingFor: string[]; blockedReason?: string }>;
		/** What this particular call changed, when it changed something. */
		changed?: { id: string; title: string; status: string };
		/** True when the call was a repeat of one already applied — nothing changed, by design. */
		repeated?: boolean;
		/** Why the call was refused, in the register's own words. */
		refused?: string;
	};
	'code_graph': {
		indexReady: boolean;
		nodes: Array<{ id: string; kind: string; label: string; file: string; line?: number }>;
		edges: Array<{ from: string; to: string; kind: string; provenance: string }>;
		trace: string[] | null;
		/** `report` only: subsystems, hub files and surprising links as text */
		report?: string;
	};
	// Вердикт принимает ИНСТРУМЕНТ, а не модель: агент, сам себе судья, склонен считать
	// улучшением любое изменение. Поэтому наружу отдаётся готовое решение и число, на котором
	// оно основано, — спорить с ним можно только новым замером.
	'measure_metric': {
		configured: boolean;
		/** Причина, когда замерить не удалось: команда не задана, упала, не дала числа. */
		unavailableReason?: string;
		value?: number;
		baseline?: number;
		verdict?: 'keep' | 'discard' | 'noise' | 'unmeasured';
		improvementRatio?: number;
		message: string;
		/** Сколько попыток подряд не дали улучшения — сигнал остановиться. */
		consecutiveFailures?: number;
	};
	// Готовый чек-лист едет РЕЗУЛЬТАТОМ, а не выставляется инструментом напрямую: `toolsService`
	// не может зависеть от сервиса тредов (тот зависит от него — вышел бы цикл), а идентификатор
	// треда известен только на стороне оркестрации. Она и применит.
	'review_checklist': { itemCount: number; message: string; checklist: ReviewChecklist };
	'handoff': { action: 'write' | 'read'; path?: string; text?: string; problems?: string[]; message: string };
	// Вердикт по сложности принимает ИНСТРУМЕНТ, а не модель — по той же причине, что и в
	// `measure_metric`: сам себе судья, модель считает удачным собственный урок. Здесь цена ошибки
	// выше: перехвалив ученика, следующий урок делают неподъёмным, и обучение кончается.
	'learning_state': {
		/** false — миссии нет или она неполна; учить нельзя, надо спросить `missingQuestions`. */
		missionReady: boolean;
		missingQuestions: string[];
		mission?: { why: string; level: string; success: string; format: string };
		/** Первоисточники как есть, текстом: чем разрешено учить. */
		resources?: string;
		notes?: string;
		lessons: string[];
		records: Array<{ lesson: string; learned: string[]; stuck: string[] }>;
		difficulty: 'easier' | 'hold' | 'harder';
		difficultyReason: string;
		/** Темы, к которым нужно вернуться (непусто только при 'easier'). */
		revisit: string[];
		message: string;
	};
	'learning_record': { path?: string; problems?: string[]; message: string };
	// `reachable: false` — превью не открыто или это dev-server/Docker, где скрипт-моста нет.
	// Пустой список находок тогда читался бы как «чисто», а правда — «не измеряли».
	'design_review': {
		reachable: boolean;
		unreachableReason?: string;
		url?: string;
		truncated?: boolean;
		findings: Array<{
			rule: string;
			severity: 'error' | 'warning' | 'info';
			ruleClass: 'floor' | 'drift';
			message: string;
			why: string;
			selector: string;
			evidence: string;
			viewport?: 'desktop' | 'mobile';
			accepted?: { reason: string };
		}>;
	};
	// The project's design context. `written: false` with no files is "nothing written yet" —
	// distinct from an empty design system, which would read as "decided to have nothing".
	'design_context': {
		hasWorkspace: boolean;
		sources: { product?: string; design?: string; components?: string; uiKit?: string };
		product?: { audience?: string; positioning?: string; platform?: string; text: string };
		design?: {
			fonts: string[];
			colors: string[];
			namedRules: Array<{ name: string; body: string }>;
			acceptedDrift: Array<{ rule: string; reason: string }>;
			unknownDrift: string[];
			text: string;
		};
		/** Памятки по видам компонентов — читаются ДО создания, детектору они не видны. */
		components?: { names: string[]; text: string };
		/** Карта того, что в проекте уже построено: имена компонентов и где они лежат. */
		uiKit?: { entries: Array<{ layer: string; file: string; contains: string }>; componentNames: string[]; text: string };
	};
	'design_document': {
		target: 'product' | 'uikit' | 'system';
		/** Set when the file was written; absent when only a draft came back. */
		writtenTo?: string;
		draft?: string;
		/** Set when 'system' could not measure the page — nothing was written in that case. */
		unreachableReason?: string;
	};
	// Whether the design machinery can work here at all, and what is missing if not.
	'design_doctor': {
		context: { product?: string; design?: string };
		page: { reachable: boolean; url?: string; unreachableReason?: string };
		rules: { total: number; floor: number; drift: number };
		acceptedDrift: { count: number; unknown: string[] };
		hook: { mode: string; maxAttempts: number };
	};
	// `warnings` — what could not be applied from the catalogue or from `.vibe/slop.json`; each names its file.
	'vibe_text_slop_check': { report: SlopReport; warnings: string[] };
	// Several models answered the same question; one folded the answers.
	// Shape mirrors `CouncilResult` exactly (including `summary: string | undefined`), so the
	// pure formatter can take the tool result without a copy or a cast.
	'model_council': {
		summary: string | undefined;
		summaryError?: string;
		opinions: readonly { readonly providerName: string; readonly modelName: string; readonly text: string; readonly error?: string; readonly durationMs: number }[];
		challenge?: { readonly providerName: string; readonly modelName: string; readonly text: string; readonly error?: string; readonly durationMs: number; readonly floating?: boolean };
	};
	'search_symbols': { symbols: Array<{ name: string; kind: string; uri: URI; startLine: number; startColumn: number; endLine: number; endColumn: number }> };
	'automated_code_review': { issues: Array<{ severity: 'error' | 'warning' | 'info'; message: string; line: number; column: number; suggestion?: string }> };
	'generate_tests': { testCode: string; testFileUri: URI };
	'rename_symbol': { changes: Array<{ uri: URI; oldText: string; newText: string; line: number; column: number }> };
	'extract_function': { newFunctionCode: string; replacementCode: string; insertLine: number };
	// ---
	'rewrite_file': Promise<{
		lintErrors: LintErrorItem[] | null;
		quickFixesApplied?: string[];
		/** Предупреждение, если перезапись заводит компонент, который уже есть в карте UI. */
		reinvented?: string;
	}>;
	'edit_file': Promise<{ lintErrors: LintErrorItem[] | null; indentationNote?: string | null; quickFixesApplied?: string[]; /** Предупреждение, если правка заводит компонент, который уже есть в карте UI. */ reinvented?: string }>;
	'create_file_or_folder': {};
	'delete_file_or_folder': {};
	// ---
	'run_command': { result: string; resolveReason: TerminalResolveReason; backgroundId?: string };
	'run_nl_command': { result: string; resolveReason: TerminalResolveReason; parsedCommand: string; explanation: string };
	'run_persistent_command': { result: string; resolveReason: TerminalResolveReason };
	'open_persistent_terminal': { persistentTerminalId: string };
	'kill_persistent_terminal': {};
	'kill_background_command': { killed: boolean; backgroundId: string };
	'read_background_output': { backgroundId: string; output: string; isRunning: boolean };
	// ---
	'web_search': { results: Array<{ title: string; snippet: string; url: string }> };
	'browse_url': { content: string; title?: string; url: string; metadata?: { publishedDate?: string } };
	'extract_structured': { data: unknown; url: string; model: string; truncated: boolean };
	// `text` is the whole answer for the model; the rest is what the chat shows in the card.
	'watch_media': { text: string; kind: 'video' | 'audio'; title?: string; durationSec?: number; frameCount: number; describedBy?: string };
	// `output` — уже собранный отчёт (вывод, значение, ошибки), `calls` — для аудита и карточки в чате
	'run_code_mode': { output: string; calls: Array<{ tool: string; ok: boolean; error?: string }>; truncated: boolean };
	// `loaded` — имена, которые теперь видны модели; `matches` — что она о них узнала
	'tool_search': { loaded: string[]; matches: IToolSearchMatch[] };
	// ---
	'vibe_complete': { summary: string; problem?: string };
};


export type ToolCallParams<T extends BuiltinToolName | (string & {})> = T extends BuiltinToolName ? BuiltinToolCallParams[T] : RawToolParamsObj;
export type ToolResult<T extends BuiltinToolName | (string & {})> = T extends BuiltinToolName ? BuiltinToolResultType[T] : RawMCPToolCall;

export type BuiltinToolName = keyof BuiltinToolResultType;

// Param-name set for a built-in tool — derived from the snake-cased call-params
// shape rather than from `typeof builtinTools` to avoid importing the runtime
// `builtinTools` value (which now lives behind a registry and would form a
// cycle through prompt/tools/index.ts).
type BuiltinToolParamNameOfTool<T extends BuiltinToolName> = keyof SnakeCaseKeys<BuiltinToolCallParams[T]>;
export type BuiltinToolParamName = { [T in BuiltinToolName]: BuiltinToolParamNameOfTool<T> }[BuiltinToolName];


export type ToolName = BuiltinToolName | (string & {});
export type ToolParamName<T extends ToolName> = T extends BuiltinToolName ? BuiltinToolParamNameOfTool<T> : string;
