/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { ProxyChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { localize } from '../../../../../nls.js';
import { vibeLog } from '../../common/vibeLog.js';
import type { GuestFailureClass } from '../../common/llmErrorRetry.js';
import { hooksFor, parseHookConfig, VibeHook, VibeHookConfig, VibeHookEvent } from '../../common/hooks/hookConfig.js';
import { decideHooks, decisionVerdictOf, VibeHookDecision, VibeHookVerdict, verdictOf } from '../../common/hooks/hookOutcome.js';
import { IVibeHooksMain, IVibeHooksService, VIBE_HOOKS_CHANNEL, VibeHookPayload, VibeHooksConfigKeys } from '../../common/hooks/vibeHookTypes.js';
import { VibeDecisionOutcome, VibeGeminiDecisionTarget } from '../../common/hooks/geminiDecision.js';
import { IVibeDynamicProvidersService } from '../../browser/vibeDynamicProvidersService.js';
import { DEFAULT_TRAIL_LIMITS, recordToolCall, ToolTrailEntry, ToolTrailView, TrailLimits, trailView } from '../../common/hooks/toolCallTrail.js';
import { DEFAULT_EXFILTRATION_WINDOW_SECONDS, describeExfiltrationFinding, findExfiltrationSequences } from '../../common/hooks/exfiltrationSequence.js';

const HOOKS_FILE = ['.vibe', 'hooks.json'];

/** How much of a draft a gate script gets. A hook decides on a sample, not on a megabyte. */
const PIPELINE_ANSWER_LIMIT = 4000;

/**
 * Сколько молчать о той же связке «секрет → сеть».
 *
 * Ten minutes rather than «once per session»: the pair stays in the trail for several calls, so
 * without silence the warning repeats on each of them; but the same pair forming AGAIN later is a
 * stronger signal than the first time, and suppressing it forever would hide exactly the case worth
 * seeing. Ours, not the report's — it publishes no thresholds.
 */
const SEQUENCE_REPEAT_SILENCE_MS = 10 * 60 * 1000;

const NOTHING: VibeHookDecision = { blocked: false, ran: false, agentMessage: undefined, brokenHooks: [] };

/**
 * Project hooks: deterministic commands around the agent loop.
 *
 * Three conditions must all hold before a single hook runs, and each covers a different way this
 * could hurt someone:
 *
 * - **the setting is on** — cloning a repository must never be enough to execute its code;
 * - **the workspace is trusted** — the same guarantee VS Code already gives for tasks and
 *   debuggers, reused rather than invented;
 * - **the file parses** — a half-understood hook is not run at all.
 */
class VibeHooksService extends Disposable implements IVibeHooksService {
	readonly _serviceBrand: undefined;

	private readonly _main: IVibeHooksMain;
	/** Cached config; dropped whenever the file changes. */
	private _cached: Promise<VibeHookConfig> | undefined;
	/** Problems already told to the user — a broken hook must not nag on every tool call. */
	private readonly _reported = new Set<string>();

	/** Recent tool calls, so a hook can judge a sequence rather than a single call. */
	private _trail: readonly ToolTrailEntry[] = [];

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
		@IFileService private readonly _files: IFileService,
		@IConfigurationService private readonly _configuration: IConfigurationService,
		@INotificationService private readonly _notifications: INotificationService,
		@IWorkspaceContextService private readonly _workspace: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly _trust: IWorkspaceTrustManagementService,
		@IVibeDynamicProvidersService private readonly _dynamicProviders: IVibeDynamicProvidersService,
	) {
		super();
		this._main = ProxyChannel.toService<IVibeHooksMain>(mainProcessService.getChannel(VIBE_HOOKS_CHANNEL));

		const file = this._hooksFile();
		if (file) {
			this._register(this._files.watch(file));
			this._register(this._files.onDidFilesChange(e => {
				if (e.affects(file)) {
					this._cached = undefined;
					this._reported.clear();
				}
			}));
		}
	}

	private _folder(): URI | undefined {
		return this._workspace.getWorkspace().folders[0]?.uri;
	}

	private _hookName(hook: VibeHook): string {
		return hook.label ?? (hook.kind === 'gemini-decision' ? (hook.question ?? 'вопрос модели') : hook.command);
	}

	/**
	 * The first active `protocol: "gemini"` provider that declares a Decisions API address.
	 * Without `decisions.url` the hook has no endpoint and is treated as unavailable, never blocking.
	 */
	private _decisionTarget(): VibeGeminiDecisionTarget | undefined {
		for (const provider of this._dynamicProviders.getState().providers) {
			if (provider.entry.active === false || provider.paramsMissing.length) {
				continue;
			}
			if (provider.entry.protocol !== 'gemini') {
				continue;
			}
			const decisions = provider.entry.decisions;
			const url = typeof decisions?.url === 'string' ? decisions.url.trim() : '';
			if (!url) {
				continue;
			}
			return {
				url,
				model: typeof decisions?.model === 'string' ? decisions.model.trim() || undefined : undefined,
				auth: provider.entry.auth,
				headers: provider.entry.headers,
				query: provider.entry.query,
				apiKey: this._dynamicProviders.getResolvedApiKey(provider.id),
				apiKeyEnv: provider.entry.apiKeyEnv,
			};
		}
		return undefined;
	}

	private async _askDecision(hook: VibeHook): Promise<VibeDecisionOutcome> {
		const target = this._decisionTarget();
		if (!target) {
			return { kind: 'unavailable', reason: 'config' };
		}
		try {
			return await this._main.runDecision({ target, question: hook.question ?? '', timeoutMs: hook.timeoutMs });
		} catch (e) {
			vibeLog.error('Hooks', `decision hook failed: ${(e as Error).message}`);
			return { kind: 'unavailable', reason: 'network' };
		}
	}

	private _hooksFile(): URI | undefined {
		const folder = this._folder();
		return folder ? joinPath(folder, ...HOOKS_FILE) : undefined;
	}

	readConfig(): Promise<VibeHookConfig> {
		if (!this._cached) {
			this._cached = this._read();
		}
		return this._cached;
	}

	private async _read(): Promise<VibeHookConfig> {
		const file = this._hooksFile();
		if (!file) {
			return { hooks: [], problems: [] };
		}
		try {
			const content = await this._files.readFile(file);
			return parseHookConfig(content.value.toString());
		} catch {
			return { hooks: [], problems: [] }; // no file is the normal case, not a problem
		}
	}

	async run(event: VibeHookEvent, context: { toolName?: string; params?: { [name: string]: unknown }; mcpServerName?: string; changedFiles?: readonly string[]; pipeline?: string; step?: number; role?: string; model?: string; wave?: string; answer?: string; agentId?: string; failureClass?: GuestFailureClass; failureTimeoutMs?: number; recoveredAfter?: GuestFailureClass }): Promise<VibeHookDecision> {
		try {
			// Remembered before the enabled/trust checks below, and before we know whether any hook
			// matches: a trail with holes in it is worse than no trail, because a rule written
			// against it would read «nothing happened» where something did. Switching hooks on
			// mid-session then gives the next call real history instead of an empty list.
			const now = Date.now();
			const limits = this._trailLimits();
			if (event === 'preToolUse' && context.toolName) {
				this._trail = recordToolCall(this._trail, {
					toolName: context.toolName,
					params: context.params,
					mcpServerName: context.mcpServerName,
				}, now, limits);
				// Проверяется здесь же, а не в конце хода: пара «прочитал секрет — пошёл в сеть»
				// интересна в момент, когда она сложилась, а не при разборе журнала потом.
				// Ход НЕ останавливается — см. модуль: порогов в первоисточнике нет, а стоп по
				// придуманному порогу стоил бы дороже пропущенной пары.
				this._reportExfiltrationSequences(trailView(this._trail, now, limits));
			}
			const folder = this._folder();
			if (!folder) {
				return NOTHING;
			}
			if (this._configuration.getValue<boolean>(VibeHooksConfigKeys.enabled) !== true) {
				await this._offerToEnable();
				return NOTHING;
			}
			if (!this._trust.isWorkspaceTrusted()) {
				return NOTHING;
			}

			const config = await this.readConfig();
			this._reportProblems(config);
			const hooks = hooksFor(config, event, context.toolName);
			if (!hooks.length) {
				return NOTHING;
			}

			const payload: VibeHookPayload = {
				event,
				tool: context.toolName,
				params: context.params,
				cwd: folder.fsPath,
				changedFiles: context.changedFiles,
				// The current call is dropped only where there IS one: for `preToolUse` it was just
				// appended, and for `postToolUse` the last entry is that same call, so in both cases it
				// is already in `tool`/`params` and would be counted twice. `turnEnd` has no current
				// call — slicing there would hide the turn's last tool from the hook that exists to
				// look at what the turn did.
				recent: trailView(event === 'turnEnd' || event === 'pipelineStepEnd' ? this._trail : this._trail.slice(0, -1), now, limits),
				pipeline: context.pipeline,
				step: context.step,
				role: context.role,
				model: context.model,
				wave: context.wave,
				// Truncated deliberately — see the field's note in `VibeHookPayload`.
				answer: context.answer === undefined ? undefined : context.answer.slice(0, PIPELINE_ANSWER_LIMIT),
				agentId: context.agentId,
				failureClass: context.failureClass,
				failureTimeoutMs: context.failureTimeoutMs,
				recoveredAfter: context.recoveredAfter,
			};

			// Sequential on purpose: hooks of one event are a chain the project wrote in order,
			// and a refusal should stop the rest rather than race them.
			const geminiDecisionEnabled = this._configuration.getValue<boolean>(VibeHooksConfigKeys.geminiDecisionEnabled) === true;
			const verdicts: VibeHookVerdict[] = [];
			for (const hook of hooks) {
				let verdict: VibeHookVerdict;
				if (hook.kind === 'gemini-decision') {
					if (!geminiDecisionEnabled) {
						this._notifyOnce(localize('vibeide.hooks.geminiDecision.disabled', "Хук «{0}» пропущен: включите настройку «Хуки: Gemini Decision», чтобы спрашивать модель о действии.", this._hookName(hook)));
						continue;
					}
					verdict = decisionVerdictOf(hook, await this._askDecision(hook));
				} else {
					const result = await this._main.runHook({
						command: hook.command,
						cwd: folder.fsPath,
						timeoutMs: hook.timeoutMs,
						event,
						toolName: context.toolName,
						payload,
					});
					verdict = verdictOf({ hook, ...result });
				}
				verdicts.push(verdict);
				if (verdict.kind === 'refuse') {
					break;
				}
			}

			const decision = decideHooks(event, verdicts);
			for (const broken of decision.brokenHooks) {
				this._notifyOnce(broken);
			}
			return decision;
		} catch (e) {
			// The machinery failing is our bug, not the project's policy: say it and let the turn go on.
			vibeLog.error('Hooks', `hook machinery failed on ${event}: ${(e as Error).message}`);
			return NOTHING;
		}
	}

	/** How far back the trail reaches, as the project configured it. */
	/**
	 * Когда о связке говорили в последний раз.
	 *
	 * Время, а не факт: связка остаётся в следе несколько вызовов подряд, и без подавления
	 * предупреждение повторялось бы на каждом. Но подавлять НАВСЕГДА нельзя — если та же пара
	 * сложилась снова через час, это более тревожно, а не менее, и промолчать здесь значит
	 * оставить человека без единственного признака ровно тогда, когда он важнее всего.
	 */
	private readonly _reportedSequences = new Map<string, number>();

	/**
	 * Сообщить о замеченной паре — один раз на связку.
	 *
	 * Уведомление предупреждающее, а не блокирующее: агент, честно прочитавший конфиг и следом
	 * открывший документацию, выглядит точно так же. Ценность в том, что пара становится ВИДНА
	 * сразу, а не восстанавливается задним числом — если вообще восстанавливается.
	 */
	private _reportExfiltrationSequences(trail: readonly ToolTrailView[]): void {
		const configured = this._configuration.getValue<number>(VibeHooksConfigKeys.sequenceWindowSeconds);
		const windowSeconds = typeof configured === 'number' && Number.isFinite(configured) && configured >= 0
			? configured
			: DEFAULT_EXFILTRATION_WINDOW_SECONDS;
		// Ноль — осознанное выключение проверки, а не «окно нулевой ширины»: пара с нулевым
		// промежутком и так не считается последовательностью, и без этой ветки настройка выглядела
		// бы работающей, ничего не выключая.
		if (windowSeconds === 0) {
			return;
		}
		const now = Date.now();
		for (const finding of findExfiltrationSequences(trail, windowSeconds)) {
			const key = `${finding.secretPath}|${finding.networkTool}|${finding.server ?? ''}`;
			const saidAt = this._reportedSequences.get(key);
			if (saidAt !== undefined && now - saidAt < SEQUENCE_REPEAT_SILENCE_MS) {
				continue;
			}
			this._reportedSequences.set(key, now);
			const line = describeExfiltrationFinding(finding);
			vibeLog.warn('Hooks', `Последовательность «секрет → сеть»: ${line}`);
			this._notifications.warn(`Агент ${line}. Если это не то, о чём вы просили, — отзовите ключи из этого файла.`);
		}
	}

	private _trailLimits(): TrailLimits {
		const length = this._configuration.getValue<number>(VibeHooksConfigKeys.trailLength);
		const minutes = this._configuration.getValue<number>(VibeHooksConfigKeys.trailMinutes);
		return {
			length: typeof length === 'number' && length >= 0 ? Math.floor(length) : DEFAULT_TRAIL_LIMITS.length,
			ttlMs: typeof minutes === 'number' && minutes > 0 ? Math.floor(minutes) * 60_000 : DEFAULT_TRAIL_LIMITS.ttlMs,
		};
	}

	/** Says once per session that the project ships hooks while the setting is off. */
	private async _offerToEnable(): Promise<void> {
		const config = await this.readConfig();
		if (!config.hooks.length || this._reported.has('disabled')) {
			return;
		}
		this._reported.add('disabled');
		this._notifications.notify({
			severity: Severity.Info,
			message: localize('vibeide.hooks.disabled', "В проекте описаны хуки ({0} шт.), но они выключены. Хуки выполняют команды проекта — включайте только для репозиториев, которым доверяете.", config.hooks.length),
			actions: {
				primary: [{
					id: 'vibeide.hooks.enable',
					label: localize('vibeide.hooks.enable', "Включить хуки"),
					tooltip: '',
					class: undefined,
					enabled: true,
					run: async () => { await this._configuration.updateValue(VibeHooksConfigKeys.enabled, true); },
				}],
			},
		});
	}

	private _reportProblems(config: VibeHookConfig): void {
		for (const problem of config.problems) {
			this._notifyOnce(problem);
		}
	}

	private _notifyOnce(text: string): void {
		if (this._reported.has(text)) {
			return;
		}
		this._reported.add(text);
		vibeLog.warn('Hooks', text);
		this._notifications.warn(text);
	}
}

registerSingleton(IVibeHooksService, VibeHooksService, InstantiationType.Delayed);
