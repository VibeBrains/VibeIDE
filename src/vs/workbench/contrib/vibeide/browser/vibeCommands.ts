/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IVibeTokenBudgetService } from '../common/vibeTokenBudgetService.js';
import { IVibeAgentHistoryService } from '../common/vibeAgentHistoryService.js';
import { IVibeMemoryDecayService } from '../common/vibeMemoryDecayService.js';
import { IVibePlanSimilarSearchService } from '../common/vibePlanSimilarSearchService.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { localize, localize2 } from '../../../../nls.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { joinPath } from '../../../../base/common/resources.js';
import { IVibeideSCMService } from '../common/vibeideSCMTypes.js';
import { IVibeGitWorktreeService, WorktreeInfo } from '../common/vibeGitWorktreeService.js';
import type { PendingWorktreeApply, WorktreeApplyJournalState } from '../common/worktreeApplyJournal.js';
import { vibeDefaultContent } from '../common/vibeDefaults.js';
import { waiveRequirement } from '../common/taskBrief.js';
import { buildAcceptanceGoal, parseAcceptance, summarizeAcceptance } from '../common/blindAcceptance.js';
import { IVibeSubagentService } from '../common/vibeSubagentService.js';
import { briefFileName } from '../common/taskBriefFile.js';
import { vibeLog } from '../common/vibeLog.js';
import { describeConflictsForAgent, MergeConflictReport, parseMergeConflicts } from '../common/vibeMergeConflictService.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { URI } from '../../../../base/common/uri.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../platform/quickinput/common/quickInput.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { GITHUB_TOKEN_SECRET_KEY } from '../common/vibeJobPRCompletionService.js';
import { IVibeSkillsLibraryService, describeSkillRequirements } from '../common/vibeSkillsLibraryService.js';
import { IFileDialogService, IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ITerminalService } from '../../../contrib/terminal/browser/terminal.js';
import { TerminalLocation } from '../../../../platform/terminal/common/terminal.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { formatAgentTurnTrace, getAgentTurnTrace } from '../common/agentTurnTrace.js';
import { buildTurnSummary, formatTurnSummary } from '../common/agentTurnSummary.js';
import { isCodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { ITextResourceEditorInput } from '../../../../platform/editor/common/editor.js';
import { IChatThreadService } from './chatThreadService.js';
import { IVibePlanBindingRegistry } from './vibePlanBindingRegistry.js';
import { IVibePersistedPlanService } from '../common/vibePersistedPlanService.js';
import { decodeLease, selectAllForEmergencyStop, PlanExecutionLease } from '../common/planLeaseLifecycle.js';
import { VIBEIDE_VIEW_CONTAINER_ID } from './sidebarPane.js';
import type { ChatMessage, PlanMessage } from '../common/chatThreadServiceTypes.js';
import { ISecretDetectionService } from '../common/secretDetectionService.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IAuditLogService } from '../common/auditLogService.js';
import { IVibeideSettingsService } from '../common/vibeideSettingsService.js';
import { ProviderId } from '../common/vibeideSettingsTypes.js';
import { isWindows, isMacintosh, isLinux } from '../../../../base/common/platform.js';
import { VIBE_COMMAND_CATEGORY } from '../common/vibeCommandCategory.js';
import { groupSkillsByDomain, shouldGroupSkills } from '../common/skillDomains.js';
import { skillOriginLabel } from '../common/vibeSkillProvenance.js';
import { describeSkillTrust } from '../common/skillApproval.js';

const VIBEIDE_OPEN_SIDEBAR_CMD = 'vibeide.sidebar.open';

const COMMUNITY_MANIFEST_FORMAT = 'vibe-community-skill-manifest-v1';
const COMMUNITY_CATALOG_FORMAT = 'vibe-community-skills-catalog-v1';

function assertJsonRecord(json: unknown): asserts json is Record<string, unknown> {
	if (!json || typeof json !== 'object' || Array.isArray(json)) {
		throw new Error(localize('vibeideSkillsCommunityExpectObject', 'Некорректный JSON: ожидается объект.'));
	}
}

type ParsedCommunityManifest = { skillId: string; skillMarkdown: string };

/**
 * Run a maintenance script in a dedicated integrated terminal (Panel). Replaces the old
 * `require('child_process').execSync(...)` calls that throw in the renderer process. Output is
 * visible to the user; cwd is the workspace folder (these scripts assume the VibeIDE repo).
 */
async function runInVibeTerminal(terminal: ITerminalService, name: string, cmd: string): Promise<void> {
	const t = await terminal.createTerminal({ location: TerminalLocation.Panel, config: { name } });
	await terminal.setActiveInstance(t);
	await terminal.focusActiveInstance();
	await t.sendText(cmd, true);
}

function parseCommunitySkillManifest(json: unknown): ParsedCommunityManifest {
	assertJsonRecord(json);
	if (json.format !== COMMUNITY_MANIFEST_FORMAT) {
		throw new Error(localize('vibeideSkillsCommunityBadManifestFmt', 'JSON манифеста должен содержать поле format "{0}".', COMMUNITY_MANIFEST_FORMAT));
	}
	const skillId = json.skillId;
	const skillMarkdown = json.skillMarkdown;
	if (typeof skillId !== 'string' || !skillId.trim()) {
		throw new Error(localize('vibeideSkillsCommunityBadSkillId', 'manifest.skillId обязателен.'));
	}
	if (typeof skillMarkdown !== 'string' || !skillMarkdown.trim()) {
		throw new Error(localize('vibeideSkillsCommunityBadBody', 'manifest.skillMarkdown обязателен.'));
	}
	return { skillId: skillId.trim(), skillMarkdown: skillMarkdown.replace(/\r\n/g, '\n') };
}

interface CommunityCatalogEntry {
	id: string;
	name?: string;
	manifestUrl: string;
	sha256?: string;
}

function parseCommunitySkillsCatalog(json: unknown): CommunityCatalogEntry[] {
	assertJsonRecord(json);
	if (json.format !== COMMUNITY_CATALOG_FORMAT) {
		throw new Error(localize('vibeideSkillsCommunityBadCatalogFmt', 'JSON каталога должен содержать поле format "{0}".', COMMUNITY_CATALOG_FORMAT));
	}
	const entries = json.entries;
	if (!Array.isArray(entries)) {
		throw new Error(localize('vibeideSkillsCommunityBadEntries', 'catalog.entries должен быть массивом.'));
	}
	return entries.map((e: unknown, i: number) => {
		assertJsonRecord(e);
		const id = e.id;
		const manifestUrl = e.manifestUrl;
		if (typeof id !== 'string' || !id.trim()) {
			throw new Error(localize('vibeideSkillsCommunityBadEntryId', 'entries[{0}].id обязателен.', String(i)));
		}
		if (typeof manifestUrl !== 'string' || !manifestUrl.trim()) {
			throw new Error(localize('vibeideSkillsCommunityBadEntryUrl', 'entries[{0}].manifestUrl обязателен.', String(i)));
		}
		const sha256 = typeof e.sha256 === 'string' && e.sha256.trim() ? e.sha256.trim().toLowerCase() : undefined;
		const name = typeof e.name === 'string' ? e.name : undefined;
		return { id: id.trim(), name, manifestUrl: manifestUrl.trim(), sha256 };
	});
}

async function vibeCommunitySha256Hex(text: string): Promise<string> {
	const hash = Array.from(
		new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
	).map(b => b.toString(16).padStart(2, '0')).join('');
	return hash;
}

async function vibeCommunityFetchText(urlStr: string): Promise<string> {
	const res = await fetch(urlStr);
	if (!res.ok) {
		throw new Error(localize('vibeideSkillsCommunityHttpErr', 'HTTP {0} при загрузке URL.', String(res.status)));
	}
	return (await res.text()).replace(/\r\n/g, '\n');
}

function sanitizeCommunitySkillFolderId(skillId: string): string {
	const s = skillId.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
	return s.length ? s : 'imported-skill';
}

function findLastAssistantDisplayContent(messages: ChatMessage[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role === 'assistant') {
			const c = m.displayContent?.trim();
			if (c) {
				return m.displayContent;
			}
		}
	}
	return '';
}

/** Resolved up-front: ServicesAccessor is invalid after the first `await` in command handlers (invokeFunction). */
type InstallCommunitySkillServices = {
	workspace: IWorkspaceContextService;
	files: IFileService;
	cmds: ICommandService;
	notifications: INotificationService;
	log: ILogService;
};

async function installCommunitySkillMarkdown(
	services: InstallCommunitySkillServices,
	skillIdRaw: string,
	skillMarkdown: string,
	logSuffix: string,
): Promise<void> {
	const { workspace, files, cmds, notifications, log } = services;
	const roots = workspace.getWorkspace().folders;
	if (!roots.length) {
		notifications.notify({
			severity: Severity.Warning,
			message: localize('vibeideSkillsCommunityNoWs', 'Сначала откройте папку рабочей области.'),
		});
		return;
	}
	const skillId = sanitizeCommunitySkillFolderId(skillIdRaw);
	const skillsRoot = joinPath(roots[0].uri, '.vibe', 'skills');
	const skillDir = joinPath(skillsRoot, skillId);
	await files.createFolder(skillDir);
	const uri = joinPath(skillDir, 'SKILL.md');
	await files.writeFile(uri, VSBuffer.fromString(skillMarkdown.trimEnd() + '\n'));
	await cmds.executeCommand('vscode.open', uri);
	log.info(`[VibeIDE] Community skill installed: ${uri.fsPath} (${logSuffix})`);
	notifications.notify({
		severity: Severity.Info,
		message: localize('vibeideSkillsCommunityInstalled', 'Скилл агента установлен в .vibe/skills/{0}/', skillId),
	});
}

/**
 * VibeIDE Commands — registered in Command Palette.
 * All VibeIDE actions available via Ctrl+Shift+P without full UI.
 */

// Trust Score commands
CommandsRegistry.registerCommand('vibeide.trustScore.toggle', async (accessor: ServicesAccessor) => {
	const config = accessor.get(IConfigurationService);
	const log = accessor.get(ILogService);
	const current = config.getValue<string>('vibeide.trustScore.level') || 'manual';
	const next = current === 'manual' ? 'supervised' : current === 'supervised' ? 'auto' : 'manual';
	await config.updateValue('vibeide.trustScore.level', next, ConfigurationTarget.USER);
	log.info(`[VibeIDE] Trust Score: ${current} → ${next}`);
});

// Direct Trust Score level setters (bound to Ctrl+Shift+1/2/3). Were empty stubs — now they
// actually write `vibeide.trustScore.level` and confirm with a toast (mirrors trustScore.toggle).
for (const { id, level, label } of [
	{ id: 'vibeide.trustScore.setManual', level: 'manual', label: localize('vibeide.trustScore.manual', 'Ручной (Manual) 🟢') },
	{ id: 'vibeide.trustScore.setSupervised', level: 'supervised', label: localize('vibeide.trustScore.supervised', 'Под наблюдением (Supervised) 🟡') },
	{ id: 'vibeide.trustScore.setAuto', level: 'auto', label: localize('vibeide.trustScore.auto', 'Авто (Auto) 🔴') },
] as const) {
	CommandsRegistry.registerCommand(id, async (accessor: ServicesAccessor) => {
		const config = accessor.get(IConfigurationService);
		const notifications = accessor.get(INotificationService);
		await config.updateValue('vibeide.trustScore.level', level, ConfigurationTarget.USER);
		notifications.notify({ severity: Severity.Info, message: localize('vibeide.trustScore.setDone', 'Trust Score: режим — {0}.', label) });
	});
}

// GitHub token for job-PR creation — stored in OS-encrypted secret storage, NEVER in settings.json.
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.git.setGithubToken',
			f1: true,
			title: localize2('vibeide.git.setToken.title', 'Задать GitHub-токен для job-PR'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInput = accessor.get(IQuickInputService);
		const secrets = accessor.get(ISecretStorageService);
		const notifications = accessor.get(INotificationService);
		const token = await quickInput.input({
			prompt: localize('vibeide.git.setToken.prompt', 'GitHub-токен для создания PR фоновыми задачами. Хранится в зашифрованном хранилище ОС (Keychain/DPAPI/libsecret), не в settings.json. Оставьте пустым, чтобы удалить.'),
			password: true,
			placeHolder: localize('vibeide.git.setToken.placeholder', 'ghp_… / github_pat_…'),
		});
		if (token === undefined) { return; } // отменено
		if (token.trim() === '') {
			await secrets.delete(GITHUB_TOKEN_SECRET_KEY);
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.git.setToken.cleared', 'GitHub-токен удалён.') });
			return;
		}
		await secrets.set(GITHUB_TOKEN_SECRET_KEY, token.trim());
		notifications.notify({ severity: Severity.Info, message: localize('vibeide.git.setToken.done', 'GitHub-токен сохранён в зашифрованном хранилище ОС.') });
	}
});

// Token budget
CommandsRegistry.registerCommand('vibeide.tokenBudget.reset', (accessor: ServicesAccessor) => {
	const budget = accessor.get(IVibeTokenBudgetService);
	const notifications = accessor.get(INotificationService);
	budget.resetSession();
	notifications.notify({ severity: Severity.Info, message: localize('vibeide.tokenBudget.resetDone', 'Бюджет токенов сессии сброшен.') });
});

// Wired to the provider status bar (click). Was log-only → invisible. Now shows a toast.
CommandsRegistry.registerCommand('vibeide.tokenBudget.status', (accessor: ServicesAccessor) => {
	const budget = accessor.get(IVibeTokenBudgetService);
	const notifications = accessor.get(INotificationService);
	const status = budget.getStatus();
	notifications.notify({
		severity: Severity.Info,
		message: localize('vibeide.tokenBudget.statusMsg', 'Бюджет токенов: {0}/{1} ({2}%) за сессию.',
			status.sessionTokensUsed.toLocaleString(), status.sessionTokensLimit.toLocaleString(), status.percentUsed.toFixed(0)),
	});
});

CommandsRegistry.registerCommand('vibeide.emergencyStopAllAgents', async (accessor: ServicesAccessor) => {
	const chat = accessor.get(IChatThreadService);
	const notifications = accessor.get(INotificationService);
	const fileService = accessor.get(IFileService);
	const workspace = accessor.get(IWorkspaceContextService);
	const persistedPlans = accessor.get(IVibePersistedPlanService);
	const log = accessor.get(ILogService);

	const n = await chat.emergencyStopAllAgents();

	// Clear all on-disk execution leases across every workspace folder.
	let clearedLeases = 0;
	for (const folder of workspace.getWorkspace().folders) {
		try {
			const leasesDir = joinPath(folder.uri, '.vibe', 'plans', '.leases');
			let dir;
			try {
				dir = await fileService.resolve(leasesDir);
			} catch {
				continue;
			}
			if (!dir.children || dir.children.length === 0) {
				continue;
			}
			const leases: PlanExecutionLease[] = [];
			for (const child of dir.children) {
				if (child.isDirectory || !child.name.endsWith('.json')) {
					continue;
				}
				try {
					const buf = await fileService.readFile(child.resource);
					const decoded = decodeLease(JSON.parse(buf.value.toString()));
					if (decoded.ok) {
						leases.push(decoded.value);
					}
				} catch { /* skip unreadable */ }
			}
			const toStop = selectAllForEmergencyStop(leases);
			for (const lease of toStop) {
				try {
					await persistedPlans.clearExecutionLease(folder.uri, lease.planId);
					clearedLeases++;
				} catch (e) {
					log.warn(`[EmergencyStop] failed to clear lease ${lease.planId}: ${(e as Error).message}`);
				}
			}
		} catch (e) {
			log.warn(`[EmergencyStop] lease scan failed for ${folder.uri.toString()}: ${(e as Error).message}`);
		}
	}

	notifications.notify({
		severity: Severity.Info,
		message: localize(
			'vibeideEmergencyStopDone',
			'Аварийная остановка: прервано тредов агента: {0}; снято дисковых лиз выполнения: {1}.',
			n,
			clearedLeases,
		),
	});
});

// Removed: `vibeide.dms.stop` and `vibeide.loopDetector.reset` — Phase-2 stubs that only logged,
// never implemented, and referenced nowhere (no keybinding / status bar / menu). Dead code.

// Context guard
// `vibeide.context.status` moved to vibeContextReportContribution.ts — it now opens a full
// context-composition report (gauge + per-segment table) instead of logging one line.

// Agent history
CommandsRegistry.registerCommand('vibeide.agentHistory.show', (accessor: ServicesAccessor) => {
	const history = accessor.get(IVibeAgentHistoryService);
	const notifications = accessor.get(INotificationService);
	const entries = history.getCurrentSessionHistory();
	if (entries.length === 0) {
		notifications.notify({ severity: Severity.Info, message: localize('vibeide.agentHistory.empty', 'История действий агента в этой сессии пуста.') });
		return;
	}
	const tail = entries.slice(-5).map(e => `• ${e.action}: ${e.description.slice(0, 80)}`).join('\n');
	notifications.notify({
		severity: Severity.Info,
		message: localize('vibeide.agentHistory.msg', 'Действий агента за сессию: {0}. Последние:\n{1}', entries.length, tail),
	});
});

// Memory decay
CommandsRegistry.registerCommand('vibeide.memory.persist', (accessor: ServicesAccessor) => {
	const memory = accessor.get(IVibeMemoryDecayService);
	const notifications = accessor.get(INotificationService);
	memory.persist();
	notifications.notify({ severity: Severity.Info, message: localize('vibeide.memory.persistDone', 'Память агента сохранена на диск.') });
});

// Semantic search — when invoked without a query (palette/keybinding), prompt for one, then show
/**
 * Показывает пошаговый трейс текущего хода агента в редакторе.
 *
 * Кольцо само по себе бесполезно, пока в него нельзя заглянуть: вопрос «почему агент пошёл не
 * туда» задают ПОСЛЕ того, как он уже пошёл, и ответ должен открываться одной командой, а не
 * собираться из логов. Открывается как обычный текст — его можно скопировать в issue целиком.
 */
/**
 * Комментарий к строке кода → в пакет правок.
 *
 * Роадмап предполагал построить свой богатый diff-компонент в React. Взят другой путь: дифф
 * агента УЖЕ отрисован в настоящем редакторе (`editCodeService` показывает его инлайном), и свой
 * просмотрщик был бы хуже родного на переносах, свёрнутых ханках и больших файлах — то есть мы
 * построили бы худшую копию того, что и так есть. Комментарий берётся там, где человек уже смотрит
 * на изменение: курсор на строке, команда, одна фраза.
 *
 * Правка попадает в тот же пакет, что и клики по превью, и уезжает агенту тем же заданием —
 * «сначала прочитай код всех мест, потом правь». Два входа, один цикл.
 */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.diff.commentLine',
			f1: true,
			title: localize2('vibeide.diff.commentLine.title', 'Комментарий к строке → в пакет правок'),
			category: VIBE_COMMAND_CATEGORY,
			menu: [{ id: MenuId.EditorContext, group: 'vibeide', order: 10 }],
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const chatThreadService = accessor.get(IChatThreadService);
		const editorService = accessor.get(IEditorService);
		const quickInput = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);

		const editor = accessor.get(ICodeEditorService).getActiveCodeEditor();
		const resource = editor?.getModel()?.uri ?? editorService.activeEditor?.resource;
		if (!editor || !resource) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.diff.noEditor', 'Нет открытого файла — комментировать нечего.') });
			return;
		}
		const threadId = chatThreadService.state.currentThreadId;
		if (!threadId) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.diff.noThread', 'Нет активного чата — пакет правок собирать некуда.') });
			return;
		}

		const line = editor.getPosition()?.lineNumber ?? 1;
		const lineText = editor.getModel()?.getLineContent(line)?.trim() ?? '';
		const note = await quickInput.input({
			prompt: localize('vibeide.diff.prompt', 'Что не так с этой строкой?'),
			placeHolder: lineText.slice(0, 80),
		});
		// Отмена ввода — это отказ, а не пустой комментарий: молча положить в пакет место без
		// описания здесь нельзя, человек передумал.
		if (note === undefined) { return; }

		const relative = accessor.get(ILabelService).getUriLabel(resource, { relative: true });
		chatThreadService.addEditBatchItem(threadId, {
			source: 'code',
			page: `${relative}:${line}`,
			file: `${relative}:${line}`,
			note: note.trim(),
		});
		chatThreadService.setEditBatchCollecting(threadId, true);
		notifications.notify({ severity: Severity.Info, message: localize('vibeide.diff.added', 'Строка {0}:{1} добавлена в пакет правок.', relative, line) });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.preview.toggleEditBatch',
			f1: true,
			title: localize2('vibeide.preview.toggleEditBatch.title', 'Копить правки пакетом (прицел в превью)'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const chatThreadService = accessor.get(IChatThreadService);
		const notifications = accessor.get(INotificationService);
		const threadId = chatThreadService.state.currentThreadId;
		if (!threadId) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.batch.noThread', 'Нет активного чата — пакет правок собирать некуда.') });
			return;
		}
		const collecting = chatThreadService.state.allThreads[threadId]?.state.editBatch?.collecting === true;
		chatThreadService.setEditBatchCollecting(threadId, !collecting);
		notifications.notify({
			severity: Severity.Info,
			message: collecting
				? localize('vibeide.batch.off', 'Сбор пакета выключен — клик прицела снова отправляет правку сразу.')
				: localize('vibeide.batch.on', 'Сбор пакета включён — клики прицелом копятся списком в чате.'),
		});
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.agent.showTurnTrace',
			f1: true,
			title: localize2('vibeide.agent.showTurnTrace.title', 'Показать трейс хода агента'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const chatThreadService = accessor.get(IChatThreadService);
		const editorService = accessor.get(IEditorService);
		const notifications = accessor.get(INotificationService);
		const threadId = chatThreadService.state.currentThreadId;
		if (!threadId) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.trace.noThread', 'Нет активного треда — трейс показывать не для чего.') });
			return;
		}
		const text = formatAgentTurnTrace(threadId, getAgentTurnTrace());
		await editorService.openEditor({ resource: undefined, contents: text, languageId: 'plaintext', options: { pinned: true } });
	}
});

/**
 * «Показать сводку хода» — короткий отчёт «что сделано / почему / что осталось» по журналу
 * аудита текущего треда и диффу рабочей папки.
 *
 * Журнал хранит события, а не переписку: сводка честно называет причины и исходы из записей,
 * а не пересказывает ответы модели. Журнал выключен — говорим об этом прямо, а не показываем
 * пустой отчёт, который легко принять за «ничего не делали».
 */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.agent.showTurnSummary',
			f1: true,
			title: localize2('vibeide.agent.showTurnSummary.title', 'Показать сводку хода'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const chatThreadService = accessor.get(IChatThreadService);
		const audit = accessor.get(IAuditLogService);
		const notifications = accessor.get(INotificationService);
		const editorService = accessor.get(IEditorService);
		const workspace = accessor.get(IWorkspaceContextService);
		const scm = accessor.get(IVibeideSCMService);

		const threadId = chatThreadService.state.currentThreadId;
		if (!threadId) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.turnSummary.noThread', 'Нет активного треда — сводку хода собирать не по чему.') });
			return;
		}
		if (!audit.isEnabled()) {
			notifications.notify({
				severity: Severity.Info,
				message: localize('vibeide.turnSummary.auditOff', 'Журнал аудита выключен — включите настройку `{0}`, иначе сводке не из чего собираться.', 'vibeide.audit.enable'),
			});
			return;
		}

		const events = await audit.queryRecent(500);
		let diffStatText: string | undefined;
		const folder = workspace.getWorkspace().folders[0];
		if (folder) {
			try {
				diffStatText = await scm.gitStat(folder.uri.fsPath);
			} catch {
				// Не git-репозиторий или git недоступен: раздел диффа просто не показываем
				diffStatText = undefined;
			}
		}
		const text = formatTurnSummary(buildTurnSummary({ threadId, events, diffStatText }));
		await editorService.openEditor({ resource: undefined, contents: text, languageId: 'plaintext', options: { pinned: true } });
	}
});

// Kept as an id for menus and keybindings that name it; the search itself is the repo index picker
CommandsRegistry.registerCommand('vibeide.search.semantic', (accessor: ServicesAccessor, query?: string) =>
	accessor.get(ICommandService).executeCommand('vibe.codebase.query', query));

// Diff preview hint — informational. Was log-only; now a visible toast.
CommandsRegistry.registerCommand('vibeide.diff.showComplexity', (accessor: ServicesAccessor) => {
	const notifications = accessor.get(INotificationService);
	notifications.notify({ severity: Severity.Info, message: localize('vibeide.diff.complexityHint', 'Индикатор сложности диффа отображается на панели diff при открытом сравнении.') });
});

// Checkpoint prune — run the maintenance script in a terminal (renderer execSync threw).
CommandsRegistry.registerCommand('vibeide.checkpoint.prune', async (accessor: ServicesAccessor) => {
	await runInVibeTerminal(accessor.get(ITerminalService), 'VibeIDE Checkpoint Prune', 'node scripts/vibe-checkpoint-prune.js --keep-last 50');
});

// Vibe doctor
CommandsRegistry.registerCommand('vibeide.doctor.run', async (accessor: ServicesAccessor) => {
	await runInVibeTerminal(accessor.get(ITerminalService), 'VibeIDE Doctor', 'node scripts/vibe-doctor.js');
});

// Export audit log (GDPR)
// Through the service, not `scripts/vibe-session-export.js`: that script lives in the VibeIDE repository, and the
// terminal ran it in the user's own folder, where it does not exist.
CommandsRegistry.registerCommand('vibeide.audit.export', async (accessor: ServicesAccessor) => {
	const audit = accessor.get(IAuditLogService);
	const fileDialog = accessor.get(IFileDialogService);
	const fileService = accessor.get(IFileService);
	const notifications = accessor.get(INotificationService);
	const target = await fileDialog.showSaveDialog({
		title: localize('vibeide.audit.export.title', 'Сохранить журнал аудита'),
		defaultUri: joinPath(await fileDialog.defaultFilePath(), 'vibe-audit-export.json'),
		filters: [{ name: 'JSON', extensions: ['json'] }],
	});
	if (!target) { return; }
	await fileService.writeFile(target, VSBuffer.fromString(await audit.exportAll()));
	notifications.info(localize('vibeide.audit.export.done', 'Журнал аудита сохранён: {0}', target.fsPath));
});

CommandsRegistry.registerCommand('vibeide.audit.deleteAll', async (accessor: ServicesAccessor) => {
	const dialog = accessor.get(IDialogService);
	const audit = accessor.get(IAuditLogService);
	const notifications = accessor.get(INotificationService);
	const confirmed = await dialog.confirm({
		message: localize('vibeide.audit.deleteAll.confirm', 'Удалить весь журнал аудита VibeIDE?'),
		detail: localize('vibeide.audit.deleteAll.detail2', 'Операция необратима: журнал этой рабочей области будет удалён.'),
		primaryButton: localize('vibeide.audit.deleteAll.primary', 'Удалить'),
	});
	if (!confirmed.confirmed) { return; }
	await audit.deleteAll();
	notifications.info(localize('vibeide.audit.deleteAll.done', 'Журнал аудита удалён.'));
});

/**
 * «Проверить целостность журнала аудита» — читает цепочку хешей и говорит вердикт словами.
 *
 * Без этой команды цепочка была бы доказательством, которое некому предъявить: файл несёт признаки
 * подделки, а посмотреть на них человек не может. Вердикт намеренно различает три исхода, а не два:
 * «сходится», «расходится вот на этой строке» и «проверять нечего» — журнал выключен или пуст.
 * Слить последнее с первым значило бы отвечать «всё в порядке» там, где ничего не проверялось.
 */
registerAction2(class VibeAuditVerify extends Action2 {
	constructor() {
		super({
			id: 'vibeide.audit.verifyIntegrity',
			title: localize2('vibeide.audit.verifyIntegrity', 'Проверить целостность журнала аудита'),
			category: VIBE_COMMAND_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const audit = accessor.get(IAuditLogService);
		const dialogs = accessor.get(IDialogService);
		const verdict = await audit.verifyIntegrity();
		if (!verdict) {
			await dialogs.info(
				localize('vibeide.audit.verify.nothing', 'Проверять нечего'),
				localize('vibeide.audit.verify.nothingDetail', 'Журнал аудита выключен или ещё пуст. Это НЕ значит «всё в порядке» — значит, что проверять было нечего. Включается настройкой `{0}`.', 'vibeide.audit.enable'),
			);
			return;
		}
		if (verdict.ok) {
			// Записи, сделанные до появления цепочки, называются отдельным числом, а не растворяются
			// в «проверено N»: «проверено 3 из 5» и «проверено 5» — разные утверждения, и человек,
			// читающий вердикт, имеет право на разницу.
			const detail = verdict.legacyPrefix
				? localize(
					'vibeide.audit.verify.okLegacyDetail',
					'Проверено записей: {0}. Каждая ссылается на предыдущую, разрывов нет.\n\nПервые {1} записи сделаны до появления цепочки (перенесены из старого журнала) — их подлинность подтвердить нечем, но и признаков правки в файле нет.',
					verdict.checked,
					verdict.legacyPrefix,
				)
				: localize('vibeide.audit.verify.okDetail', 'Проверено записей: {0}. Каждая ссылается на предыдущую, разрывов нет.', verdict.checked);
			await dialogs.info(localize('vibeide.audit.verify.ok', 'Журнал цел'), detail);
			return;
		}
		const reason = verdict.reason === 'broken-link'
			? localize('vibeide.audit.verify.brokenLink', 'запись не ссылается на предыдущую — строку выше либо удалили, либо изменили')
			: verdict.reason === 'unchained'
				? localize('vibeide.audit.verify.unchained', 'у записи снята связь с предыдущей')
				: localize('vibeide.audit.verify.unparsable', 'строка не читается как запись журнала');
		await dialogs.error(
			localize('vibeide.audit.verify.broken', 'Журнал изменён после записи'),
			localize('vibeide.audit.verify.brokenDetail', 'Строка {0}: {1}.\n\nЗаписи до неё проверены и в порядке. Файл: {2}', verdict.line, reason, 'vibeide.audit.path'),
		);
	}
});

// Transparency dashboard
CommandsRegistry.registerCommand('vibeide.transparency.show', async (accessor: ServicesAccessor) => {
	await runInVibeTerminal(accessor.get(ITerminalService), 'VibeIDE Transparency', 'node scripts/vibe-transparency-dashboard.js --markdown');
});

// --- Plan Mode commands ---

// Switch chat mode to Plan (accessible from Command Palette)
CommandsRegistry.registerCommand('vibeide.chatMode.plan', (accessor: ServicesAccessor) => {
	const settings = accessor.get(IVibeideSettingsService);
	settings.setGlobalSetting('chatMode', 'plan');
	accessor.get(ILogService).info('[VibeIDE] Chat mode → Plan');
});

// Pre-flight plan: approve (keyboard: Enter when vibeide.preFlightPlanOpen)
// Wires into the existing PlanComponent approval flow via the chat thread
CommandsRegistry.registerCommand('vibeide.preFlight.approve', (accessor: ServicesAccessor) => {
	// The actual approval is handled by the React PlanComponent handleApprove / handleExecuteInAgent.
	// This command serves as a keyboard binding hook; the UI listens to this via the when-context.
	accessor.get(ILogService).info('[VibeIDE] Pre-flight approve triggered');
});

// Pre-flight plan: cancel (keyboard: Escape when vibeide.preFlightPlanOpen)
CommandsRegistry.registerCommand('vibeide.preFlight.cancel', (accessor: ServicesAccessor) => {
	accessor.get(ILogService).info('[VibeIDE] Pre-flight cancel triggered');
});

/** Built-in plan dashboard / tooling: bound executor sessions per persisted planId (workspace folder[0]). */
CommandsRegistry.registerCommand('vibeide.plans.bindingSnapshot', (accessor: ServicesAccessor, planId?: string) => {
	const workspace = accessor.get(IWorkspaceContextService);
	const reg = accessor.get(IVibePlanBindingRegistry);
	const folders = workspace.getWorkspace().folders;
	if (!folders.length || !planId) {
		return { count: 0, threadIds: [] as string[] };
	}
	const threadIds = reg.getThreadIds(folders[0]!.uri, String(planId));
	return { count: threadIds.length, threadIds };
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.skills.showFolder',
			f1: true,
			title: localize2('vibeideSkillsShowFolderTitle', 'Открыть папку скиллов агента (.vibe/skills)'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const workspace = accessor.get(IWorkspaceContextService);
		const files = accessor.get(IFileService);
		const cmds = accessor.get(ICommandService);
		const notifications = accessor.get(INotificationService);
		const roots = workspace.getWorkspace().folders;
		if (!roots.length) {
			notifications.notify({
				severity: Severity.Warning,
				message: localize('vibeideSkillsNoWs', 'Сначала откройте папку рабочей области.'),
			});
			return;
		}
		const skillsDir = joinPath(roots[0].uri, '.vibe', 'skills');
		await files.createFolder(skillsDir);
		await cmds.executeCommand('revealInExplorer', skillsDir);
	}
});

// Reset auto-detected tool-format overrides. The agent loop auto-downgrades a
// model to XML-fallback after repeated native-FC tool failures (roadmap O.9/O.11,
// model-stalls #008), writing an `_autoDetected` override. That recovers
// stability but is sticky — if the provider/model later behaves, the model stays
// in slower XML mode. This command clears all such overrides in one click so the
// next call retries native function-calling. Manual overrides (no `_autoDetected`)
// are left untouched. Mirrors the per-model clear in chatThreadService O.11.
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.toolFormat.resetAutoDetectedOverrides',
			f1: true,
			title: localize2('vibeideResetToolFormatTitle', 'Сбросить авто-определённые tool-format оверрайды (включить native tool calling)'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const settings = accessor.get(IVibeideSettingsService);
		const notifications = accessor.get(INotificationService);

		const overridesOfModel = settings.state.overridesOfModel;
		const toClear: { provider: ProviderId; model: string }[] = [];
		for (const provider of Object.keys(overridesOfModel)) {
			const models = overridesOfModel[provider];
			if (!models) { continue; }
			for (const model of Object.keys(models)) {
				if (models[model]?._autoDetected) { toClear.push({ provider, model }); }
			}
		}

		if (toClear.length === 0) {
			notifications.info(localize('vibeideResetToolFormatNone', 'Авто-определённых tool-format оверрайдов нет — все модели уже в исходном режиме.'));
			return;
		}

		for (const { provider, model } of toClear) {
			await settings.setOverridesOfModel(provider, model, undefined);
		}

		notifications.info(localize(
			'vibeideResetToolFormatDone',
			'Сброшено авто-оверрайдов tool-format: {0}. При следующем вызове модели снова попробуют native function-calling: {1}.',
			toClear.length,
			toClear.map(t => `${t.provider}/${t.model}`).join(', '),
		));
	}
});

// Capture a project rule into .vibe/rules.md (roadmap 3061). Prefills from the
// active editor selection when there is one, then appends the entered text as a
// markdown bullet — quick way to turn an observation into a persisted agent rule.
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.rules.addRule',
			f1: true,
			title: localize2('vibeideAddRuleTitle', 'Добавить правило в .vibe/rules.md'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInput = accessor.get(IQuickInputService);
		const workspace = accessor.get(IWorkspaceContextService);
		const files = accessor.get(IFileService);
		const editorService = accessor.get(IEditorService);
		const notifications = accessor.get(INotificationService);

		const roots = workspace.getWorkspace().folders;
		if (!roots.length) {
			notifications.notify({ severity: Severity.Warning, message: localize('vibeideAddRuleNoWs', 'Сначала откройте папку рабочей области.') });
			return;
		}

		// Best-effort prefill from the active editor selection (optional — the
		// command still works via manual input if there's no usable selection).
		let prefill = '';
		try {
			const ctrl = editorService.activeTextEditorControl;
			if (isCodeEditor(ctrl)) {
				const sel = ctrl.getSelection();
				const model = ctrl.getModel();
				if (sel && model && !sel.isEmpty()) { prefill = model.getValueInRange(sel).trim(); }
			}
		} catch { /* prefill is optional */ }

		const entered = await quickInput.input({
			prompt: localize('vibeideAddRulePrompt', 'Текст правила — будет добавлен в .vibe/rules.md'),
			value: prefill,
			placeHolder: localize('vibeideAddRulePlaceholder', 'например: всегда запускать тесты перед коммитом'),
		});
		const rule = entered?.trim();
		if (!rule) { return; }

		const vibeDir = joinPath(roots[0].uri, '.vibe');
		const rulesUri = joinPath(vibeDir, 'rules.md');
		await files.createFolder(vibeDir);
		let existing = '';
		try { existing = (await files.readFile(rulesUri)).value.toString(); } catch { /* file may not exist yet */ }
		const sep = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
		await files.writeFile(rulesUri, VSBuffer.fromString(`${existing}${sep}- ${rule}\n`));
		notifications.info(localize('vibeideAddRuleDone', 'Правило добавлено в .vibe/rules.md.'));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.skills.newTemplate',
			f1: true,
			title: localize2('vibeideSkillsNewTemplateTitle', 'Новый шаблон скилла агента (.vibe/skills)'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const workspace = accessor.get(IWorkspaceContextService);
		const filesAccessor = accessor.get(IFileService);
		const cmds = accessor.get(ICommandService);
		const notifications = accessor.get(INotificationService);
		const roots = workspace.getWorkspace().folders;
		if (!roots.length) {
			notifications.notify({
				severity: Severity.Warning,
				message: localize('vibeideSkillsTplNoWs', 'Сначала откройте папку рабочей области.'),
			});
			return;
		}
		const logService = accessor.get(ILogService);
		const skillsRoot = joinPath(roots[0].uri, '.vibe', 'skills');
		await filesAccessor.createFolder(skillsRoot);
		const slug = `new-skill-${Date.now()}`;
		const skillDir = joinPath(skillsRoot, slug);
		await filesAccessor.createFolder(skillDir);
		const uri = joinPath(skillDir, 'SKILL.md');
		const tpl = [
			'---',
			`name: ${slug}`,
			'description: Кратко, когда использовать этот навык (до ~1024 символов).',
			'vibeVersion: 1.0.0',
			'---',
			'',
			'# Новый навык',
			'',
			'<!-- Редактируйте тело. В чате: /skill:' + slug + ' -->',
			'',
			'1. Зачем нужен навык одним абзацем.',
			'2. Основные шаги модели.',
			'',
		].join('\n');
		await filesAccessor.writeFile(uri, VSBuffer.fromString(tpl));
		await cmds.executeCommand('vscode.open', uri);
		logService.info(`[VibeIDE] New skill scaffold: ${uri.fsPath}`);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.skills.pickSession',
			f1: true,
			title: localize2('vibeideSkillsPickSessionTitle', 'Скиллы — выбрать для сессии'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const skillsLib = accessor.get(IVibeSkillsLibraryService);
		const cfg = accessor.get(IConfigurationService);
		const qi = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const workspace = accessor.get(IWorkspaceContextService);
		if (!workspace.getWorkspace().folders.length) {
			notifications.notify({ severity: Severity.Warning, message: localize('vibeideSkillsPickNoWs', 'Сначала откройте папку рабочей области.') });
			return;
		}
		const loaded = await skillsLib.getSkills();
		if (!loaded.length) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeideSkillsPickNone', 'Скиллы в .vibe/skills и глобальных путях не найдены.') });
			return;
		}

		const active = new Set((cfg.getValue<string[]>('vibeide.skills.sessionActiveIds') ?? []).map(s => s.trim().toLowerCase()).filter(Boolean));
		const toItem = (s: typeof loaded[number]): IQuickPickItem & { picked?: boolean } => {
			// Требования показываются здесь, в момент выбора: скилл, которому нужен ffmpeg или
			// доступ к терминалу, должен сообщать об этом до включения, а не отказом в работе.
			const requirements = describeSkillRequirements(s);
			// Происхождение — по всему каталогу скилла, как его посчитала библиотека: скилл —
			// единственное в `.vibe`, что регулярно приходит от чужих людей, а по тексту помощник не
			// отличается от вредителя. Скилл, которого агент пока не видит, говорит об этом тут же.
			const origin = s.package ? skillOriginLabel(s.package.origin) : undefined;
			const trust = s.package && !skillsLib.isSkillAvailableToModel(s) ? describeSkillTrust(s.package.trust) : undefined;
			// Версия набора — рядом с происхождением: по ней видно, обновился ли навык у вас
			const version = s.vibeVersion ? localize('vibeideSkillsVersion', 'версия {0}', s.vibeVersion) : undefined;
			return {
				label: s.skillId,
				description: s.description.length > 140 ? `${s.description.slice(0, 137)}…` : s.description,
				// Происхождение идёт первым: оно решает, стоит ли вообще читать требования.
				detail: [origin, trust, version, requirements ? `⚙ ${requirements}` : undefined].filter(Boolean).join(' · ') || undefined,
				picked: active.has(s.skillId.toLowerCase()),
			};
		};
		// Разделы по домену (первый тег скилла). Плоский список читается, пока скиллов десяток;
		// на трёх десятках человек проглядывает все описания в поисках «того, про деплой».
		// Группировка включается только когда разделов больше одного и список успел вырасти —
		// заголовок над всем списком это не структура, а лишняя строка.
		const groups = groupSkillsByDomain(loaded);
		type SkillPick = (IQuickPickItem & { picked?: boolean }) | IQuickPickSeparator;
		const items: SkillPick[] = shouldGroupSkills(groups, loaded.length)
			? groups.flatMap((g): SkillPick[] => [{ type: 'separator', label: g.label }, ...g.skills.map(toItem)])
			: loaded.map(toItem);
		const picked = await qi.pick(items, {
			canPickMany: true,
			placeHolder: localize('vibeideSkillsPickPh', 'Включить/выключить скиллы для обнаружения GUIDELINES (пустой выбор = все скиллы)'),
		});
		if (picked === undefined) {
			return;
		}
		// Разделители сюда не приходят по типу: `pick` возвращает только выбираемые элементы,
		// поэтому имя раздела не может уехать в список активных скиллов под видом id.
		const next = picked.map(p => p.label).filter(Boolean);
		await cfg.updateValue('vibeide.skills.sessionActiveIds', next, ConfigurationTarget.WORKSPACE);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.skills.clearSession',
			f1: true,
			title: localize2('vibeideSkillsClearSessionTitle', 'Скиллы — очистить фильтр сессии'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IConfigurationService).updateValue('vibeide.skills.sessionActiveIds', [], ConfigurationTarget.WORKSPACE);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.plans.newInWorkspace',
			f1: true,
			title: localize2('vibeidePlansNewInWorkspaceTitle', 'Новый план в рабочей области (.vibe/plans)'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const workspace = accessor.get(IWorkspaceContextService);
		const files = accessor.get(IFileService);
		const cmds = accessor.get(ICommandService);
		const notifications = accessor.get(INotificationService);
		const roots = workspace.getWorkspace().folders;
		if (!roots.length) {
			notifications.notify({
				severity: Severity.Warning,
				message: localize('vibeidePlansNoWs', 'Сначала откройте папку рабочей области.'),
			});
			return;
		}
		const logService = accessor.get(ILogService);
		const wf = roots[0].uri;
		const plansDir = joinPath(wf, '.vibe', 'plans');
		await files.createFolder(plansDir);
		const planId = generateUuid();
		const createdAt = new Date().toISOString();
		const fileUri = joinPath(plansDir, `manual-${Date.now()}.plan.md`);
		const text = [
			'---',
			`planId: "${planId}"`,
			'vibeVersion: "1"',
			'planRevision: 1',
			'status: draft',
			`createdAt: "${createdAt}"`,
			`workspaceRootUri: "${wf.toString(true)}"`,
			'# Optional: providerId/modelId for routing — not raw API keys.',
			'# activeModel: { "providerId": "openai", "modelName": "gpt-4o" }',
			'---',
			'',
			'# Plan',
			'',
			'## Goal',
			'',
			'(Describe objective.)',
			'',
			'## Steps',
			'',
			'- [ ] Step 1',
			'',
		].join('\n');
		await files.writeFile(fileUri, VSBuffer.fromString(text));
		await cmds.executeCommand('vscode.openWith', fileUri, 'vibeide.planDashboard');
		logService.info(`[VibeIDE] New plan template: ${fileUri.fsPath}`);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.plans.showPlansFolder',
			f1: true,
			title: localize2('vibeidePlansShowFolderTitle', 'Открыть папку .vibe/plans в проводнике'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const workspace = accessor.get(IWorkspaceContextService);
		const files = accessor.get(IFileService);
		const cmds = accessor.get(ICommandService);
		const notifications = accessor.get(INotificationService);
		const roots = workspace.getWorkspace().folders;
		if (!roots.length) {
			notifications.notify({
				severity: Severity.Warning,
				message: localize('vibeidePlansShowNoWs', 'Сначала откройте папку рабочей области.'),
			});
			return;
		}
		const plansDir = joinPath(roots[0].uri, '.vibe', 'plans');
		await files.createFolder(plansDir);
		await cmds.executeCommand('revealInExplorer', plansDir);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.plans.explainRisk',
			f1: true,
			title: localize2('vibeidePlansExplainRiskTitle', 'VibeIDE Plan: Объяснить риски плана (эвристический анализ)'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const files = accessor.get(IFileService);
		const notifications = accessor.get(INotificationService);
		const editors = accessor.get(IEditorService);

		let uri: URI | undefined;
		const fromArg = args[0];
		if (URI.isUri(fromArg)) {
			uri = fromArg;
		} else if (typeof fromArg === 'string') {
			try {
				uri = URI.parse(fromArg);
			} catch {
				uri = undefined;
			}
		}
		if (!uri) {
			const active = editors.activeEditor?.resource;
			if (active?.scheme === 'file' && active.fsPath.toLowerCase().endsWith('.plan.md')) {
				uri = active;
			}
		}
		if (!uri || uri.scheme !== 'file' || !uri.fsPath.toLowerCase().endsWith('.plan.md')) {
			notifications.notify({
				severity: Severity.Warning,
				message: localize('vibeidePlansExplainRiskNeedPlan', 'Откройте файл `.plan.md` или используйте **Объяснить риски** с панели плана, пока открыта нужная вкладка.'),
			});
			return;
		}

		let text: string;
		try {
			text = (await files.readFile(uri)).value.toString();
		} catch {
			notifications.notify({
				severity: Severity.Error,
				message: localize('vibeidePlansExplainRiskReadFail', 'Не удалось прочитать файл плана.'),
			});
			return;
		}

		const urlRe = /\bhttps?:\/\/[^\s)<>'"]+/gi;
		const urlMatches = text.match(urlRe);
		const urlCount = urlMatches ? urlMatches.length : 0;
		const gitPush = /\bgit\s+push\b/i.test(text);
		const mcpHints = /\bmcp\b/i.test(text) || /type:\s*mcp/i.test(text);
		let secretCueLines = 0;
		const secretCue = /\b(api[_-]?key|client_secret|password|passwd|bearer\s+token|secret)\b/i;
		for (const line of text.split(/\r?\n/)) {
			if (secretCue.test(line) && /[=:]/.test(line)) {
				secretCueLines++;
			}
		}

		notifications.notify({
			severity: Severity.Info,
			message: localize(
				'vibeidePlansExplainRiskSummary',
				'Риски плана (эвристика, значения секретов не показываются): внешних URL ≈ {0}; git push упоминается: {1}; признаки MCP: {2}; строки, похожие на присвоение секрета ≈ {3}. Проверьте перед запуском.',
				urlCount,
				gitPush ? localize('vibeideAffirmative', 'да') : localize('vibeideNegative', 'нет'),
				mcpHints ? localize('vibeideAffirmative', 'да') : localize('vibeideNegative', 'нет'),
				secretCueLines,
			),
		});
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.plans.findSimilar',
			f1: true,
			title: localize2('vibeidePlansFindSimilarTitle', 'VibeIDE Plan: Найти похожие завершённые планы (локально)'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInput = accessor.get(IQuickInputService);
		const planSearch = accessor.get(IVibePlanSimilarSearchService);
		const editors = accessor.get(IEditorService);
		const notifications = accessor.get(INotificationService);
		const workspace = accessor.get(IWorkspaceContextService);

		if (!workspace.getWorkspace().folders.length) {
			notifications.notify({ severity: Severity.Warning, message: localize('vibeidePlansFindSimilarNoWs', 'Сначала откройте папку рабочей области.') });
			return;
		}

		const query = await quickInput.input({
			title: localize('vibeidePlansFindSimilarInputTitle', 'Опишите план, который ищете'),
			placeHolder: localize('vibeidePlansFindSimilarPlaceholder', 'например: рефакторинг авторизации, добавить RU-локаль, исправить UI чекпоинта'),
		});
		if (!query?.trim()) {
			return;
		}

		const hits = await planSearch.findSimilarPlans(query.trim(), 12);
		if (!hits.length) {
			notifications.notify({
				severity: Severity.Info,
				message: localize('vibeidePlansFindSimilarEmpty', 'Файлы `.plan.md` в `.vibe/plans/` не найдены или ни один не совпал.'),
			});
			return;
		}

		const items: (IQuickPickItem & { resource?: URI })[] = hits.map(h => ({
			label: h.label,
			description: localize('vibeidePlansFindSimilarItemDescription', '{0}% · {1}', (h.score * 100).toFixed(0), h.preview),
			resource: h.uri,
		}));

		const picked = await quickInput.pick(items, {
			canPickMany: false,
			placeHolder: localize('vibeidePlansFindSimilarPick', 'Открыть план'),
		});
		if (picked?.resource) {
			const input: ITextResourceEditorInput = { resource: picked.resource, options: { transient: true } };
			await editors.openEditor(input);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.context.attachApiSpec',
			f1: true,
			title: localize2('vibeideAttachApiSpecTitle', 'Прикрепить спецификацию OpenAPI / GraphQL к чату'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const workspace = accessor.get(IWorkspaceContextService);
		const fileDialog = accessor.get(IFileDialogService);
		const chatThreads = accessor.get(IChatThreadService);
		const views = accessor.get(IViewsService);
		const cmds = accessor.get(ICommandService);
		const notifications = accessor.get(INotificationService);
		const lang = accessor.get(ILanguageService);
		const log = accessor.get(ILogService);

		const roots = workspace.getWorkspace().folders;
		if (!roots.length) {
			notifications.notify({
				severity: Severity.Warning,
				message: localize('vibeideAttachSpecNoWs', 'Сначала откройте папку рабочей области.'),
			});
			return;
		}

		const picked = await fileDialog.showOpenDialog({
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: false,
			defaultUri: roots[0].uri,
			title: localize('vibeideAttachSpecDialogTitle', 'Выберите спецификацию OpenAPI (YAML/JSON) или схему GraphQL'),
			filters: [
				{ name: localize('vibeideAttachSpecFilterApiSpecs', 'API-спецификации'), extensions: ['yaml', 'yml', 'json', 'graphql', 'gql'] },
				{ name: localize('vibeideAttachSpecFilterAllFiles', 'Все файлы'), extensions: ['*'] },
			],
		});
		const uri = picked?.[0];
		if (!uri) {
			return;
		}
		if (!workspace.isInsideWorkspace(uri)) {
			notifications.notify({
				severity: Severity.Warning,
				message: localize('vibeideAttachSpecOutsideWs', 'Выберите файл внутри рабочей области.'),
			});
			return;
		}

		await views.openViewContainer(VIBEIDE_VIEW_CONTAINER_ID);
		await cmds.executeCommand(VIBEIDE_OPEN_SIDEBAR_CMD);

		const languageId = lang.guessLanguageIdByFilepathOrFirstLine(uri);
		chatThreads.addNewStagingSelection({
			type: 'File',
			uri,
			language: languageId || '',
			state: { wasAddedAsCurrentFile: false },
		});

		notifications.notify({
			severity: Severity.Info,
			message: localize('vibeideAttachSpecDone', 'Файл спецификации прикреплён к контексту чата: {0}', uri.fsPath),
		});
		log.info(`[VibeIDE] attachApiSpec: ${uri.fsPath}`);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.skills.importCommunityUrl',
			f1: true,
			title: localize2('vibeideSkillsImportCommunityUrlTitle', 'Импортировать скилл агента из URL (манифест сообщества или сырой SKILL.md)'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const qi = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const installSkillServices: InstallCommunitySkillServices = {
			workspace: accessor.get(IWorkspaceContextService),
			files: accessor.get(IFileService),
			cmds: accessor.get(ICommandService),
			notifications,
			log: accessor.get(ILogService),
		};
		const urlRaw = await qi.input({
			prompt: localize('vibeideSkillsCommunityUrlPrompt', 'HTTPS URL манифеста JSON скилла сообщества или сырого файла SKILL.md'),
			placeHolder: 'https://…',
			ignoreFocusLost: true,
			validateInput: async (v) => (!v.trim() ? localize('vibeideSkillsCommunityUrlRequired', 'Введите URL.') : undefined),
		});
		if (urlRaw === undefined || !urlRaw.trim()) {
			return;
		}
		const expectSha = (await qi.input({
			prompt: localize('vibeideSkillsCommunityShaPrompt', 'Ожидаемый SHA-256 тела ответа (необязательно; оставьте пустым, чтобы пропустить)'),
			ignoreFocusLost: true,
		}))?.trim().toLowerCase() ?? '';
		let text: string;
		try {
			text = await vibeCommunityFetchText(urlRaw.trim());
		} catch (e) {
			notifications.notify({ severity: Severity.Error, message: String(e) });
			return;
		}
		let hex = '';
		try {
			hex = await vibeCommunitySha256Hex(text);
		} catch (e) {
			notifications.notify({ severity: Severity.Error, message: String(e) });
			return;
		}
		if (expectSha && expectSha !== hex) {
			notifications.notify({
				severity: Severity.Error,
				message: localize('vibeideSkillsCommunityShaMismatch', 'Несоответствие SHA-256 (получен {0}).', hex),
			});
			return;
		}

		let parsedJson: unknown | null = null;
		try {
			parsedJson = JSON.parse(text);
		} catch {
			parsedJson = null;
		}
		if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson) &&
			(parsedJson as Record<string, unknown>).format === COMMUNITY_MANIFEST_FORMAT) {
			try {
				const m = parseCommunitySkillManifest(parsedJson);
				await installCommunitySkillMarkdown(installSkillServices, m.skillId, m.skillMarkdown, `manifest sha=${hex.slice(0, 12)}`);
			} catch (e) {
				notifications.notify({ severity: Severity.Error, message: String(e) });
			}
			return;
		}
		const trimmed = text.trimStart();
		if (!trimmed.startsWith('---')) {
			notifications.notify({
				severity: Severity.Error,
				message: localize('vibeideSkillsCommunityNeither', 'Тело URL не является ни JSON-манифестом сообщества, ни SKILL.md с YAML frontmatter (---).'),
			});
			return;
		}
		const skillIdRaw = await qi.input({
			prompt: localize('vibeideSkillsCommunityRawIdPrompt', 'Id папки скилла (имя директории в .vibe/skills/)'),
			value: `imported-${Date.now()}`,
			ignoreFocusLost: true,
			validateInput: async (v) => (!v.trim() ? localize('vibeideSkillsCommunityIdRequired', 'Введите id скилла.') : undefined),
		});
		if (skillIdRaw === undefined || !skillIdRaw.trim()) {
			return;
		}
		await installCommunitySkillMarkdown(installSkillServices, skillIdRaw.trim(), trimmed, `raw SKILL sha=${hex.slice(0, 12)}`);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.skills.browseCommunityCatalog',
			f1: true,
			title: localize2('vibeideSkillsBrowseCommunityCatalogTitle', 'Просмотр каталога скиллов агента сообщества'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const qi = accessor.get(IQuickInputService);
		const cfg = accessor.get(IConfigurationService);
		const notifications = accessor.get(INotificationService);
		const installSkillServices: InstallCommunitySkillServices = {
			workspace: accessor.get(IWorkspaceContextService),
			files: accessor.get(IFileService),
			cmds: accessor.get(ICommandService),
			notifications,
			log: accessor.get(ILogService),
		};
		const defaultCatalog = (cfg.getValue<string>('vibeide.skills.communityCatalogUrl') ?? '').trim();
		const catalogUrl = await qi.input({
			prompt: localize('vibeideSkillsCommunityCatalogUrlPrompt', 'HTTPS URL JSON-каталога ({0})', COMMUNITY_CATALOG_FORMAT),
			value: defaultCatalog,
			ignoreFocusLost: true,
			validateInput: async (v) => (!v.trim() ? localize('vibeideSkillsCommunityCatalogUrlRequired', 'Введите URL каталога или задайте vibeide.skills.communityCatalogUrl.') : undefined),
		});
		if (catalogUrl === undefined || !catalogUrl.trim()) {
			return;
		}
		let entries: CommunityCatalogEntry[];
		try {
			const body = await vibeCommunityFetchText(catalogUrl.trim());
			entries = parseCommunitySkillsCatalog(JSON.parse(body));
		} catch (e) {
			notifications.notify({ severity: Severity.Error, message: String(e) });
			return;
		}
		if (!entries.length) {
			notifications.notify({
				severity: Severity.Info,
				message: localize('vibeideSkillsCommunityCatalogEmpty', 'Каталог не содержит записей.'),
			});
			return;
		}
		const sel = await qi.pick(
			entries.map(e => ({
				label: e.id,
				description: e.name ?? '',
				detail: e.manifestUrl,
			})),
			{
				placeHolder: localize('vibeideSkillsCommunityPickEntry', 'Выберите скилл для установки'),
				canPickMany: false,
			},
		);
		if (!sel) {
			return;
		}
		const entry = entries.find(e => e.id === sel.label);
		if (!entry) {
			return;
		}
		let manifestText: string;
		try {
			manifestText = await vibeCommunityFetchText(entry.manifestUrl);
		} catch (e) {
			notifications.notify({ severity: Severity.Error, message: String(e) });
			return;
		}
		const hex = await vibeCommunitySha256Hex(manifestText);
		if (entry.sha256 && entry.sha256.toLowerCase() !== hex) {
			notifications.notify({
				severity: Severity.Error,
				message: localize('vibeideSkillsCommunityManifestShaMismatch', 'Несоответствие SHA-256 манифеста для "{0}".', entry.id),
			});
			return;
		}
		try {
			const m = parseCommunitySkillManifest(JSON.parse(manifestText));
			await installCommunitySkillMarkdown(installSkillServices, m.skillId, m.skillMarkdown, `catalog:${entry.id} sha=${hex.slice(0, 12)}`);
		} catch (e) {
			notifications.notify({ severity: Severity.Error, message: String(e) });
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.skills.saveAsFromChat',
			f1: true,
			title: localize2('vibeideSkillsSaveAsFromChatTitle', 'Сохранить последний ответ ассистента как скилл агента'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const chat = accessor.get(IChatThreadService);
		const secrets = accessor.get(ISecretDetectionService);
		const qi = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const workspace = accessor.get(IWorkspaceContextService);
		const installSkillServices: InstallCommunitySkillServices = {
			workspace,
			files: accessor.get(IFileService),
			cmds: accessor.get(ICommandService),
			notifications,
			log: accessor.get(ILogService),
		};
		const roots = workspace.getWorkspace().folders;
		if (!roots.length) {
			notifications.notify({
				severity: Severity.Warning,
				message: localize('vibeideSkillsSaveChatNoWs', 'Сначала откройте папку рабочей области.'),
			});
			return;
		}
		const raw = findLastAssistantDisplayContent(chat.getCurrentThread().messages as ChatMessage[]);
		if (!raw.trim()) {
			notifications.notify({
				severity: Severity.Info,
				message: localize('vibeideSkillsSaveChatEmpty', 'В текущем треде нет сообщений ассистента с текстом.'),
			});
			return;
		}
		const redacted = secrets.detectSecrets(raw).redactedText;
		const slug = await qi.input({
			prompt: localize('vibeideSkillsSaveChatIdPrompt', 'Id скилла (имя папки в .vibe/skills/)'),
			value: `from-chat-${Date.now()}`,
			ignoreFocusLost: true,
			validateInput: async (v) => (!v.trim() ? localize('vibeideSkillsSaveChatIdRequired', 'Введите id скилла.') : undefined),
		});
		if (slug === undefined || !slug.trim()) {
			return;
		}
		const description = await qi.input({
			prompt: localize('vibeideSkillsSaveChatDescPrompt', 'Краткое описание (YAML frontmatter — когда использовать этот скилл)'),
			value: localize('vibeideSkillsSaveChatDescDefault', 'Сохранено из чата — отредактируйте описание после установки.'),
			ignoreFocusLost: true,
			validateInput: async (v) => (!v.trim() ? localize('vibeideSkillsSaveChatDescRequired', 'Введите описание.') : undefined),
		});
		if (description === undefined || !description.trim()) {
			return;
		}
		const nameForYaml = sanitizeCommunitySkillFolderId(slug.trim());
		const escDesc = description.trim().replace(/\\/g, '\\\\').replace(/"/g, '\\"');
		const skillMarkdown = [
			'---',
			`name: ${nameForYaml}`,
			`description: "${escDesc}"`,
			'vibeVersion: 1.0.0',
			'---',
			'',
			'# Saved from chat',
			'',
			'<!-- Body generated from the last assistant reply in this thread (secrets redacted). -->',
			'',
			redacted.trim(),
			'',
		].join('\n');
		await installCommunitySkillMarkdown(installSkillServices, nameForYaml, skillMarkdown, 'save-as-from-chat');
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.copyIssueReport',
			f1: true,
			title: localize2('vibeideCopyIssueReportTitle', 'Скопировать диагностический отчёт для отчёта об ошибке'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const productService = accessor.get(IProductService);
		const clipboard = accessor.get(IClipboardService);
		const audit = accessor.get(IAuditLogService);
		const settings = accessor.get(IVibeideSettingsService);
		const chat = accessor.get(IChatThreadService);
		const secrets = accessor.get(ISecretDetectionService);
		const notifications = accessor.get(INotificationService);

		const os = isWindows ? 'win32' : isMacintosh ? 'darwin' : isLinux ? 'linux' : 'unknown';
		const version = productService.version ?? 'unknown';
		const vibeVersion = productService.vibeVersion ?? 'unknown';
		const commit = typeof productService.commit === 'string' ? productService.commit : '';
		const name = productService.nameShort ?? 'VibeIDE';

		const sel = settings.state.modelSelectionOfFeature['Chat'];
		const providerLine =
			sel && !(sel.providerName === 'auto' && sel.modelName === 'auto')
				? `${sel.providerName} / ${sel.modelName}`
				: 'auto';

		const thread = chat.getCurrentThread();
		let planCtx = 'no plan message in current thread';
		for (let i = thread.messages.length - 1; i >= 0; i--) {
			const m = thread.messages[i];
			if (m.role === 'plan') {
				const p = m as PlanMessage;
				planCtx = `persistedPlanId: ${p.persistedPlanId ?? '(none)'}; approval: ${p.approvalState ?? 'n/a'}`;
				break;
			}
		}

		let auditLines: string;
		if (audit.isEnabled()) {
			const events = await audit.queryRecent(40);
			const slim = events.map(e => {
				const metaStr =
					e.meta !== undefined ? secrets.detectSecrets(JSON.stringify(e.meta)).redactedText : '';
				const files = e.files?.map(f => {
					const norm = f.replace(/\\/g, '/');
					const parts = norm.split('/');
					return parts[parts.length - 1] || '(file)';
				});
				return {
					ts: e.ts,
					action: e.action,
					ok: e.ok,
					files,
					model: e.model,
					meta: metaStr.slice(0, 2000),
				};
			});
			auditLines = JSON.stringify(slim, null, 2);
		} else {
			auditLines = '(audit disabled — enable vibeide.audit.enable to include events)';
		}

		const report = [
			'## VibeIDE issue diagnostic',
			'',
			`**VibeIDE:** ${vibeVersion}${commit ? ` (${commit.slice(0, 7)})` : ''} — base ${name} ${version}`,
			`**OS:** ${os}`,
			`**Chat model (ids only):** ${providerLine}`,
			`**Current thread:** ${thread.id.slice(0, 8)}… — ${planCtx}`,
			'',
			'### Recent audit (redacted, basename-only paths)',
			'',
			'```json',
			auditLines,
			'```',
			'',
			'_No API keys: metadata passed through secret detection._',
		].join('\n');

		await clipboard.writeText(report);
		notifications.notify({
			severity: Severity.Info,
			message: localize('vibeideCopyIssueReportDone', 'Диагностический отчёт скопирован в буфер обмена.'),
		});
	}
});

/**
 * «Разрешить конфликты слияния» — конфликт остаётся конфликтом, а работа уходит агенту.
 *
 * Сторону не выбирает ни команда, ни эвристика: задание называет файлы и места, а решает тот, кто
 * прочитает обе стороны. Файлы берутся у git (`diff --diff-filter=U`), а не поиском по маркерам:
 * маркер в чужом коде или в тесте — не конфликт слияния, и вести из-за него агента в правку незачем.
 */
registerAction2(class VibeResolveMergeConflicts extends Action2 {
	constructor() {
		super({
			id: 'vibeide.git.resolveMergeConflicts',
			f1: true,
			title: localize2('vibeide.git.resolveMergeConflicts.title', 'Разрешить конфликты слияния'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const notifications = accessor.get(INotificationService);
		const workspace = accessor.get(IWorkspaceContextService);
		const fileService = accessor.get(IFileService);
		const chatThreadService = accessor.get(IChatThreadService);
		const scm = accessor.get(IVibeideSCMService);

		const folder = workspace.getWorkspace().folders[0];
		if (!folder) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.git.noFolder', 'Нет открытой папки проекта.') });
			return;
		}

		let conflicted: string[];
		try {
			conflicted = (await scm.listConflictedFiles(folder.uri.fsPath)).filter(Boolean);
		} catch (error) {
			notifications.notify({ severity: Severity.Warning, message: localize('vibeide.git.listFailed', 'Не удалось спросить git о конфликтах: {0}', String(error instanceof Error ? error.message : error)) });
			return;
		}
		if (conflicted.length === 0) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.git.noConflicts', 'Неразрешённых конфликтов слияния нет.') });
			return;
		}

		const reports: MergeConflictReport[] = [];
		for (const relative of conflicted) {
			try {
				const uri = joinPath(folder.uri, relative);
				const content = (await fileService.readFile(uri)).value.toString();
				reports.push(parseMergeConflicts(relative, content));
			} catch (error) {
				vibeLog.warn('mergeConflicts', `Файл ${relative} не прочитан: ${error}`);
			}
		}
		if (reports.length === 0) {
			notifications.notify({ severity: Severity.Warning, message: localize('vibeide.git.unreadable', 'Git назвал конфликтные файлы, но прочитать их не удалось.') });
			return;
		}

		const threadId = chatThreadService.state.currentThreadId;
		const task = describeConflictsForAgent(reports);
		await chatThreadService.addUserMessageAndStreamResponse({ userMessage: task, threadId, displayContent: task });
	}
});

/**
 * Прерванный перенос работы роли в папку: докатить или откатить — решает человек
 *
 * Оба действия идемпотентны: повтор после нового сбоя продолжает с того же места, а не начинает заново.
 * Откат необратим для правок, сделанных в затронутых файлах после сбоя, поэтому спрашивается подтверждением.
 */
async function runPendingApplyAction(context: {
	readonly pending: PendingWorktreeApply;
	readonly worktrees: IVibeGitWorktreeService;
	readonly quickInput: IQuickInputService;
	readonly dialogs: IDialogService;
	readonly notifications: INotificationService;
}): Promise<void> {
	const { pending, worktrees, quickInput, dialogs, notifications } = context;
	const progress = localize('vibeide.worktrees.applyProgress', 'сделано путей: {0} из {1}', pending.applied, pending.total);
	const choice = await quickInput.pick<IQuickPickItem & { action: 'recover' | 'abandon' }>([
		{
			label: localize('vibeide.worktrees.applyRecover', 'Докатить перенос до конца'),
			description: pending.branch,
			detail: localize('vibeide.worktrees.applyRecoverHint', 'Работа роли доедет в папку проекта ({0})', progress),
			action: 'recover',
		},
		{
			label: localize('vibeide.worktrees.applyAbandon', 'Откатить к состоянию до переноса'),
			description: pending.branch,
			detail: localize('vibeide.worktrees.applyAbandonHint', 'Файлы, затронутые переносом, вернутся к тому, что было до него; правки в них после сбоя пропадут ({0})', progress),
			action: 'abandon',
		},
	], { title: localize('vibeide.worktrees.applyTitle', 'Прерванный перенос работы «{0}» в папку проекта', pending.branch) });
	if (!choice) { return; }

	if (choice.action === 'abandon') {
		const { confirmed } = await dialogs.confirm({
			message: localize('vibeide.worktrees.applyAbandonConfirm', 'Откатить прерванный перенос работы «{0}»?', pending.branch),
			detail: localize('vibeide.worktrees.applyAbandonConfirmDetail', 'Затронутые переносом файлы вернутся к состоянию до него. Всё, что вы правили в них после сбоя, пропадёт. Работа роли останется в её ветке.'),
			primaryButton: localize('vibeide.worktrees.applyAbandonBtn', 'Откатить'),
			type: 'warning',
		});
		if (!confirmed) { return; }
	}

	try {
		const outcome = choice.action === 'recover' ? await worktrees.recoverPendingApply() : await worktrees.abandonPendingApply();
		if (outcome.kind === 'completed') {
			notifications.notify({
				severity: Severity.Info,
				message: localize('vibeide.worktrees.applyRecovered', 'Перенос работы «{0}» докачен, путей: {1} — работа в папке проекта. Дерево и ветку теперь убирает «Влить в проект»: переносить уже нечего.', outcome.branch, outcome.applied),
			});
		} else if (outcome.kind === 'abandoned') {
			notifications.notify({
				severity: Severity.Info,
				message: localize('vibeide.worktrees.applyAbandoned', 'Прерванный перенос работы «{0}» откачен, путей: {1}. Работа роли осталась в её ветке.', outcome.branch, outcome.restored),
			});
		} else {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.worktrees.applyNothing', 'Прерванного переноса работы в папку нет — ничего не тронуто.') });
		}
	} catch (error) {
		notifications.notify({ severity: Severity.Error, message: localize('vibeide.worktrees.applyFailed', 'Довести прерванный перенос не удалось: {0}', String(error instanceof Error ? error.message : error)) });
	}
}

/**
 * Деревья агентов: что осталось от ролей, работавших в изоляции, и что с этим делать.
 *
 * Изоляция роли (`vibeide.subagent.worktree`) оставляет работу в ветке дерева — вливает её сама
 * только под автопилотом. Без этой команды забрать работу можно было лишь из терминала, руками
 * набирая `git merge` и `git worktree remove` в правильном порядке; неверный порядок теряет работу
 * при конфликте. Здесь тот же порядок зашит, а необратимое действие спрашивает подтверждение.
 */
registerAction2(class VibeAgentWorktrees extends Action2 {
	constructor() {
		super({
			id: 'vibeide.agent.worktrees',
			f1: true,
			title: localize2('vibeide.agent.worktrees.title', 'Деревья агентов'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const notifications = accessor.get(INotificationService);
		const quickInput = accessor.get(IQuickInputService);
		const dialogs = accessor.get(IDialogService);
		const worktrees = accessor.get(IVibeGitWorktreeService);
		const commands = accessor.get(ICommandService);

		// Прерванный перенос работы в папку — до списка деревьев: папка недописана, и разбираться
		// с этим важнее, чем вливать что-то ещё. Один и тот же путь «recover или abandon» и есть
		// явное действие над застрявшим журналом: другого места у него нет
		let pendingApply: WorktreeApplyJournalState;
		try {
			pendingApply = await worktrees.pendingApply();
		} catch (error) {
			notifications.notify({ severity: Severity.Warning, message: localize('vibeide.worktrees.applyReadFailed', 'Не удалось прочитать журнал переноса работы в папку: {0}', String(error instanceof Error ? error.message : error)) });
			return;
		}
		if (pendingApply.kind === 'broken') {
			notifications.notify({
				severity: Severity.Error,
				message: localize('vibeide.worktrees.applyBroken', 'Журнал переноса работы в папку испорчен: {0}. Состояние папки до переноса держат ссылки refs/vibe/worktree-apply/*; новый перенос поверх испорченного не начнётся.', pendingApply.path),
			});
			return;
		}
		if (pendingApply.kind === 'pending') {
			await runPendingApplyAction({ pending: pendingApply.pending, worktrees, quickInput, dialogs, notifications });
			return;
		}

		let trees: readonly WorktreeInfo[];
		try {
			trees = await worktrees.listAgentWorktrees();
		} catch (error) {
			notifications.notify({ severity: Severity.Warning, message: localize('vibeide.worktrees.listFailed', 'Не удалось спросить git о деревьях: {0}', String(error instanceof Error ? error.message : error)) });
			return;
		}
		if (trees.length === 0) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.worktrees.none', 'Деревьев агентов нет — все роли работали в общей папке или их работа уже влита.') });
			return;
		}

		const picked = await quickInput.pick(
			trees.map(wt => {
				// Первый порт — то, что человеку нужно узнать раньше всего: конфликт стендов виден по нему
				const port = wt.slotEnv ? Object.entries(wt.slotEnv).find(([name]) => name !== 'VIBE_SLOT' && name !== 'COMPOSE_PROJECT_NAME') : undefined;
				const slotNote = wt.slot !== undefined ? ` · слот ${wt.slot}${port ? ` · ${port[0]}=${port[1]}` : ''}` : '';
				return { label: wt.branch, description: `${wt.path}${slotNote}`, wt };
			}),
			{ title: localize('vibeide.worktrees.pick', 'Дерево агента'), placeHolder: localize('vibeide.worktrees.pickPlaceholder', 'Работа роли, не влитая в проект') });
		if (!picked) { return; }

		type WorktreeAction = 'merge' | 'open' | 'discard';
		const action = await quickInput.pick<IQuickPickItem & { action: WorktreeAction }>([
			{ label: localize('vibeide.worktrees.merge', 'Влить в проект'), description: picked.wt.branch, action: 'merge' },
			{ label: localize('vibeide.worktrees.open', 'Открыть папку дерева'), description: picked.wt.path, action: 'open' },
			{ label: localize('vibeide.worktrees.discard', 'Выбросить вместе с работой'), description: localize('vibeide.worktrees.discardHint', 'Необратимо'), action: 'discard' },
		], { title: picked.wt.branch });
		if (!action) { return; }

		if (action.action === 'open') {
			await commands.executeCommand('revealFileInOS', URI.file(picked.wt.path));
			return;
		}

		if (action.action === 'discard') {
			// Число файлов тут не назвать, не прочитав дерево, поэтому подтверждение говорит прямо:
			// исчезает вся работа роли. Обещать точность, которой нет, хуже, чем её не обещать.
			const { confirmed } = await dialogs.confirm({
				message: localize('vibeide.worktrees.discardConfirm', 'Выбросить дерево «{0}» вместе со всей работой роли?', picked.wt.branch),
				detail: localize('vibeide.worktrees.discardDetail', 'Ветка и её коммиты будут удалены безвозвратно. Отменить это нечем.'),
				primaryButton: localize('vibeide.worktrees.discardBtn', 'Выбросить'),
				type: 'warning',
			});
			if (!confirmed) { return; }
			try {
				await worktrees.discardWorktree(picked.wt.id);
				notifications.notify({ severity: Severity.Info, message: localize('vibeide.worktrees.discarded', 'Дерево «{0}» выброшено.', picked.wt.branch) });
			} catch (error) {
				notifications.notify({ severity: Severity.Error, message: localize('vibeide.worktrees.discardFailed', 'Выбросить дерево «{0}» не удалось: {1}', picked.wt.branch, String(error instanceof Error ? error.message : error)) });
			}
			return;
		}

		try {
			const outcome = await worktrees.mergeWorktree(picked.wt.id);
			switch (outcome.kind) {
				case 'merged':
					notifications.notify({ severity: Severity.Info, message: localize('vibeide.worktrees.merged', 'Ветка «{0}» влита, дерево убрано.', picked.wt.branch) });
					break;
				case 'applied':
					notifications.notify({ severity: Severity.Info, message: localize('vibeide.worktrees.applied', "Работа «{0}» перенесена в папку проекта незакоммиченными правками (файлов: {1}), дерево убрано.", picked.wt.branch, outcome.files) });
					break;
				case 'unchanged':
					notifications.notify({ severity: Severity.Info, message: localize('vibeide.worktrees.unchanged', "Работа «{0}» не меняет папку проекта — переносить было нечего, дерево убрано.", picked.wt.branch) });
					break;
				case 'conflict':
					// Конфликтных маркеров в папке нет — она не тронута, поэтому команда разбора конфликтов тут не поможет
					notifications.notify({
						severity: Severity.Warning,
						message: localize('vibeide.worktrees.conflict', "Работа «{0}» расходится с правками, сделанными в папке после её старта: {1}. Папка не тронута, дерево и ветка на месте — сведите эти файлы вручную или выбросьте дерево.", picked.wt.branch, outcome.files.join(', ')),
					});
					break;
			}
		} catch (error) {
			// Конфликт слияния — не потеря: дерево и ветка остаются, и разобрать конфликт есть чем.
			notifications.notify({
				severity: Severity.Warning,
				message: localize('vibeide.worktrees.mergeFailed', 'Слить «{0}» не удалось (вероятен конфликт): {1}. Дерево и ветка на месте — воспользуйтесь командой «Разрешить конфликты слияния».', picked.wt.branch, String(error instanceof Error ? error.message : error)),
			});
		}
	}
});

/**
 * Создать `AGENTS.md` в корне проекта из шаблона набора.
 *
 * Шаблон засевается в `.vibe/AGENTS.template.md`, а не в корень: `AGENTS.md` — файл репозитория
 * пользователя, он едет в коммит и его читают чужие агенты (Codex, Copilot в пул-реквесте). Создать
 * его без спроса значит записать в чужой репозиторий, поэтому файл кладётся сюда командой — так же,
 * как файл базового языка даётся кнопкой, а не засевается.
 *
 * Существующий файл не трогается ни при каких условиях: в нём правила, которые писал человек.
 */
registerAction2(class VibeCreateAgentsMd extends Action2 {
	constructor() {
		super({
			id: 'vibeide.rules.createAgentsMd',
			f1: true,
			title: localize2('vibeide.rules.createAgentsMd.title', 'Создать AGENTS.md'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const notifications = accessor.get(INotificationService);
		const workspace = accessor.get(IWorkspaceContextService);
		const fileService = accessor.get(IFileService);
		const editorService = accessor.get(IEditorService);

		const folder = workspace.getWorkspace().folders[0];
		if (!folder) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.agentsMd.noFolder', 'Нет открытой папки проекта.') });
			return;
		}
		const target = joinPath(folder.uri, 'AGENTS.md');
		if (await fileService.exists(target)) {
			// Открыть, а не перезаписать: человек просил файл — он уже есть, и показать его полезнее,
			// чем отказать. Содержимое остаётся его.
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.agentsMd.exists', 'AGENTS.md уже есть в корне проекта — открываю его.') });
			await editorService.openEditor({ resource: target });
			return;
		}

		// Шаблон берётся из набора, а не из строки в коде: набор общий с VibeIDEA, и вторая копия
		// текста разъехалась бы с первой молча.
		const template = vibeDefaultContent('AGENTS.template.md');
		if (template === undefined) {
			notifications.notify({ severity: Severity.Warning, message: localize('vibeide.agentsMd.noTemplate', 'Шаблон AGENTS.md не найден в наборе — сборка собрана без него.') });
			return;
		}
		try {
			await fileService.writeFile(target, VSBuffer.fromString(template));
		} catch (error) {
			notifications.notify({ severity: Severity.Error, message: localize('vibeide.agentsMd.writeFailed', 'Создать AGENTS.md не удалось: {0}', String(error instanceof Error ? error.message : error)) });
			return;
		}
		await editorService.openEditor({ resource: target });
	}
});

/**
 * Требования задачи: посмотреть, что обещано, и снять требование.
 *
 * Снятие живёт ЗДЕСЬ, а не среди инструментов агента, и это не вопрос удобства. Снять требование —
 * значит отказаться от части просьбы; такое решение принимает тот, кто просил. Дай агенту эту
 * возможность — и слепая приёмка превратится в самоаттестацию: не сделал, вычеркнул, отчитался.
 */
registerAction2(class VibeTaskRequirements extends Action2 {
	constructor() {
		super({
			id: 'vibeide.task.requirements',
			f1: true,
			title: localize2('vibeide.task.requirements.title', 'Требования задачи'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const notifications = accessor.get(INotificationService);
		const quickInput = accessor.get(IQuickInputService);
		const workspace = accessor.get(IWorkspaceContextService);
		const plans = accessor.get(IVibePersistedPlanService);
		const chatThreadService = accessor.get(IChatThreadService);

		const folder = workspace.getWorkspace().folders[0];
		if (!folder) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.requirements.noFolder', 'Нет открытой папки проекта.') });
			return;
		}
		const threadId = chatThreadService.state.currentThreadId;
		const messages = chatThreadService.state.allThreads[threadId]?.messages ?? [];
		// Сужение по роли до поиска: у общего сообщения треда поля `briefId` нет и быть не должно.
		const briefId = [...messages].reverse()
			.filter((m): m is Extract<typeof m, { role: 'plan' }> => m.role === 'plan')
			.find(m => m.briefId)?.briefId;
		if (!briefId) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.requirements.none', 'У этого разговора нет разобранной задачи — требований пока нет.') });
			return;
		}
		const brief = await plans.loadBrief(folder.uri, briefId);
		if (!brief) {
			notifications.notify({ severity: Severity.Warning, message: localize('vibeide.requirements.missing', 'Файл требований не найден: {0}', briefFileName(briefId)) });
			return;
		}

		const picked = await quickInput.pick(
			brief.requirements.map(requirement => ({
				label: `${requirement.waived ? '$(check) ' : ''}${requirement.id}. ${requirement.quote}`,
				description: requirement.waived ? localize('vibeide.requirements.waivedBy', 'снято: {0}', requirement.waived.reason) : undefined,
				requirement,
			})),
			{ title: localize('vibeide.requirements.pick', 'Требования задачи'), placeHolder: localize('vibeide.requirements.pickHint', 'Выберите требование, чтобы снять его с исполнения') });
		if (!picked) { return; }
		if (picked.requirement.waived) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.requirements.already', 'Это требование уже снято.') });
			return;
		}

		// Причина обязательна: «вычеркнуто без объяснения» через месяц неотличимо от забытого.
		const reason = await quickInput.input({
			title: localize('vibeide.requirements.waiveTitle', 'Снять требование {0}', picked.requirement.id),
			prompt: picked.requirement.quote,
			placeHolder: localize('vibeide.requirements.waivePrompt', 'Почему это требование больше не нужно выполнять'),
		});
		if (reason === undefined) { return; }
		const updated = waiveRequirement(brief, picked.requirement.id, reason, Date.now());
		if (!updated) {
			notifications.notify({ severity: Severity.Warning, message: localize('vibeide.requirements.needReason', 'Требование не снято: нужна причина.') });
			return;
		}
		await plans.saveBrief(folder.uri, updated);
		notifications.notify({ severity: Severity.Info, message: localize('vibeide.requirements.waived', 'Требование {0} снято с исполнения.', picked.requirement.id) });
	}
});

/**
 * Слепая приёмка: сверить сделанное с исходным текстом задачи — и больше ни с чем.
 *
 * Приёмщик получает задание, собранное `buildAcceptanceGoal`, который плана не принимает вовсе:
 * изоляция структурная, а не обещанная. Роль read-only (`explore`) — приёмщик говорит правду о
 * работе, а не улучшает её; дай ему право писать, и он перестанет быть независимым.
 */
registerAction2(class VibeBlindAcceptance extends Action2 {
	constructor() {
		super({
			id: 'vibeide.task.blindAcceptance',
			f1: true,
			title: localize2('vibeide.task.blindAcceptance.title', 'Слепая приёмка задачи'),
			category: VIBE_COMMAND_CATEGORY,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const notifications = accessor.get(INotificationService);
		const workspace = accessor.get(IWorkspaceContextService);
		const plans = accessor.get(IVibePersistedPlanService);
		const chatThreadService = accessor.get(IChatThreadService);
		const subagents = accessor.get(IVibeSubagentService);

		const folder = workspace.getWorkspace().folders[0];
		if (!folder) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.acceptance.noFolder', 'Нет открытой папки проекта.') });
			return;
		}
		const threadId = chatThreadService.state.currentThreadId;
		const messages = chatThreadService.state.allThreads[threadId]?.messages ?? [];
		const briefId = [...messages].reverse()
			.filter((m): m is Extract<typeof m, { role: 'plan' }> => m.role === 'plan')
			.find(m => m.briefId)?.briefId;
		const brief = briefId ? await plans.loadBrief(folder.uri, briefId) : undefined;
		if (!brief) {
			notifications.notify({ severity: Severity.Info, message: localize('vibeide.acceptance.noBrief', 'У этого разговора нет разобранной задачи — принимать не по чему.') });
			return;
		}

		const changed = chatThreadService.changedPathsOfThread(threadId);
		const { awaitResult } = await subagents.spawnExplore({
			parentThreadId: threadId,
			goal: buildAcceptanceGoal(brief, changed),
		});
		const result = await awaitResult();
		const lines = parseAcceptance(result.summary ?? '', brief.requirements);
		const report = [
			localize('vibeide.acceptance.header', 'Слепая приёмка: {0}', summarizeAcceptance(lines)),
			'',
			...lines.map(line => `${line.id} — ${line.verdict}: ${line.note}`),
		].join('\n');
		// Отчёт уходит в тред: приёмка — это разговор о работе, а не всплывающее окно, которое
		// закрывается и не находится.
		await chatThreadService.addUserMessageAndStreamResponse({ userMessage: report, threadId, displayContent: report });
	}
});
