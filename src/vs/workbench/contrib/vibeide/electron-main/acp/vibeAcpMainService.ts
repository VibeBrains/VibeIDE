/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { isHttpAcpMcpServer } from '../../common/acp/acpMcpExport.js';
import { promises as fsPromises } from 'fs';
import { ChildProcessWithoutNullStreams } from 'child_process';
import crossSpawn from 'cross-spawn';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { raceTimeout } from '../../../../../base/common/async.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { isAbsolute, join } from '../../../../../base/common/path.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ACP_TRACE_FRAMES_KEY } from '../../common/acp/acpTrace.js';
import { vibeLog } from '../../common/vibeLog.js';
import {
	ACP_AGENT_METHOD,
	ACP_CLIENT_METHOD,
	AcpAuthState,
	AcpContentBlock,
	AcpReconnectMode,
	AcpStreamDecoder,
	AcpStopReason,
	AcpToolStatus,
	IAcpAuthMethod,
	IAcpAuthStatus,
	IAcpCommand,
	IAcpConfigOption,
	IAcpPromptCapabilities,
	IAcpQuotaStatus,
	JSON_RPC_ERROR,
	JsonValue,
	agentSupportsClose,
	agentSupportsSystemPrompt,
	agentSupportsAuthStatus,
	agentSupportsQuotaStatus,
	authMethodsOf,
	authStatusOf,
	cancelledRequestIdOf,
	configOptionsOf,
	encodeMessage,
	errorFrame,
	initializeParams,
	isNotification,
	isRequest,
	isResponse,
	isToolOpen,
	newSessionParams,
	agentSupportsHttpMcp,
	agentSupportsSessionOptions,
	initialConfigOptionsOf,
	parseSessionUpdate,
	quotaStatusOf,
	promptCapabilitiesOf,
	promptParams,
	reconnectModesOf,
	requestFrame,
	resultFrame,
	returnToSessionParams,
	sessionRefsOf,
	setConfigOptionParams,
	stopReasonOf,
	toolCallFacts,
} from '../../common/acp/acpProtocol.js';
import { AcpEvent, IAcpAgentLaunch, IAcpReconnection, IAcpSession, IVibeAcpMain } from '../../common/acp/acpTypes.js';
import { IAcpTokenSpend } from '../../common/acp/acpSessionLog.js';
import { ACP_EDIT_TOOL_KIND, AcpFileBefore, isInsideRoot } from '../../common/acp/acpEditBaseline.js';
import { visibleDiffs } from '../../common/acp/acpPermissionCard.js';
import { readFileBefore } from './acpFileBefore.js';

/** Отказ агента на вызов: код нужен, чтобы отличать «не авторизован» от прочих бед. */
class AcpCallError extends Error {
	constructor(message: string, readonly code: number) {
		super(`${message} (код ${code})`);
	}
}

/**
 * Похоже ли на «войдите».
 *
 * Кода для этого случая в JSON-RPC нет: адаптер Claude Code отвечает -32000 (диапазон, отданный
 * спецификацией на усмотрение реализации) со словами «Authentication required». Поэтому смотрим
 * и на код, и на текст: полагаться на один код значит принять за отказ входа любую чужую ошибку
 * из того же диапазона.
 */
function isAuthRequired(err: unknown): boolean {
	const message = err instanceof Error ? err.message.toLowerCase() : '';
	return /auth/.test(message) && (err instanceof AcpCallError ? err.code <= -32000 : true);
}

/** Окружение дочернего процесса: своё поверх нашего, за вычетом чужих меток сессии. */
/**
 * The agent's environment: the IDE's own, then the login shell's on top, then the entry's.
 *
 * The shell layer is what makes `npx`, `uvx` and version-managed `node` resolve: an app opened from the
 * Dock does not inherit `PATH` from `~/.zshrc`, so for the agent those commands do not exist. VS Code
 * resolves the login shell's environment once for its terminals and extension host; agents get the same.
 */
export function childEnv(extra: Readonly<Record<string, string>> | undefined, shellEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, ...shellEnv, ...(extra ?? {}) };
	for (const marker of NESTED_SESSION_MARKERS) {
		if (extra && marker in extra) { continue; }
		delete env[marker];
	}
	return env;
}

interface IPendingCall {
	readonly resolve: (result: JsonValue) => void;
	readonly reject: (error: Error) => void;
	/** Метод вызова: по ответу `session/load` видно границу воспроизведения (сводка 23.12.2026) */
	readonly method?: string;
	/** Сессия, которую восстанавливает `session/load`: живые кадры после ответа адресуются ей */
	readonly sessionId?: string;
}

interface IAgentProcess {
	readonly launch: IAcpAgentLaunch;
	readonly child: ChildProcessWithoutNullStreams;
	readonly decoder: AcpStreamDecoder;
	readonly pending: Map<number, IPendingCall>;
	sessionId?: string;
	nextId: number;
	/** Способы входа, объявленные агентом: понадобятся, когда он откажет по авторизации. */
	authMethods: readonly IAcpAuthMethod[];
	/** The agent declared `session/close`: a session ends with it before the process is ended */
	closeSupported?: boolean;
	/** The agent declared client system prompts: only then may `systemPrompt` ride in a session request */
	systemPromptSupported?: boolean;
	/** Гость объявил `session/options`: только ему можно прислать начальные значения настроек */
	optionsSupported?: boolean;
	/** The agent declared `auth/status`: only then may we ask about the login state before a session */
	authStatusSupported?: boolean;
	/** The login state the agent last reported; `unknown` until it says otherwise */
	authState?: AcpAuthState;
	/** Полный снимок входа: последний кадр остаётся текущим состоянием и во время воспроизведения */
	authStatus?: IAcpAuthStatus;
	/** Последний снимок квот гостя: переживает воспроизведение и доезжает до окна при передаче сессии */
	quota?: IAcpQuotaStatus;
	/** Последний расход токенов гостя (v1.26): текущее состояние, а не история воспроизведения */
	tokenSpend?: IAcpTokenSpend;
	/** The login hint was already shown for the current state: a repeated notification must not repeat it */
	authHintShown?: boolean;
	/** What the agent declared it accepts in a prompt; known from the greeting on, before any session */
	promptCapabilities: IAcpPromptCapabilities;
	/** The session's settings as the agent last reported them — a boolean's change has to say its type */
	configOptions?: readonly IAcpConfigOption[];
	/** The agent's own slash commands as it last announced them; they may come before the session is handed over */
	commands?: readonly IAcpCommand[];
	/**
	 * Set when we end the process ourselves. Its exit is then the expected outcome, not a broken
	 * connection: reporting it would log an error on every ordinary close and offer to reconnect a
	 * session the person has just closed.
	 */
	closing?: boolean;
	/** Set once the death is handled: `error` and `exit` both arrive for one death. */
	failed?: boolean;
	/**
	 * Set while `session/load` replays the conversation. The replay is history the person already sees
	 * in the feed; passing it on would show every message and every edit twice, and journal them twice.
	 * Кадры compaction уходят вместе со всеми прочими: воспроизведённая сущность приезжает под НОВЫМ
	 * id (uuid сообщения со сводкой, а не живой compaction id), слить их не выйдет, а пересылка лишь
	 * продублировала бы строку «Контекст сжат», которая уже есть в треде
	 */
	replaying?: boolean;
	/** Files whose state before the edit has been read this turn: the first touch is the baseline, later frames do not reread */
	readonly beforeTaken: Set<string>;
	/** Calls known as edits: a later frame may omit the kind, but the files it names are still the edit's */
	readonly editCalls: Set<string>;
	/** Дочерние сессии, о которых лента уже сказала: повтор той же ссылки — не новость */
	readonly childSessions: Set<string>;
}

/** What the agent told about the session before it was handed over: its settings, commands and current snapshots */
function sessionStateOf(agent: IAgentProcess): Pick<IAcpSession, 'configOptions' | 'commands' | 'promptCapabilities' | 'authStatus' | 'quota' | 'tokenSpend'> {
	return {
		promptCapabilities: agent.promptCapabilities,
		...(agent.configOptions ? { configOptions: agent.configOptions } : {}),
		...(agent.commands ? { commands: agent.commands } : {}),
		...(agent.authStatus ? { authStatus: agent.authStatus } : {}),
		...(agent.quota ? { quota: agent.quota } : {}),
		...(agent.tokenSpend ? { tokenSpend: agent.tokenSpend } : {}),
	};
}

/** How long a close waits for the agent to save the session before the process is ended anyway */
const ACP_CLOSE_TIMEOUT_MS = 3_000;

/**
 * Переменные, которыми Claude Code метит свою сессию.
 *
 * Унаследованные, они заставляют агента считать себя запущенным внутри другой своей сессии и
 * отказываться стартовать («nested sessions share runtime resources»). Проверено живьём: с ними
 * `session/new` падает, без них проходит. Гасятся у ЛЮБОГО агента — чужие переменные чужого
 * инструмента не должны доставаться никому.
 */
const NESTED_SESSION_MARKERS = [
	'CLAUDECODE',
	'CLAUDE_CODE_ENTRYPOINT',
	'CLAUDE_CODE_SESSION_ID',
	'CLAUDE_CODE_HOST_SESSION_ID',
	'CLAUDE_CODE_CHILD_SESSION',
	'CLAUDE_CODE_MESSAGING_SOCKET',
	'CLAUDE_CODE_MESSAGING_TOKEN',
	'CLAUDE_CODE_EXECPATH',
	'CLAUDE_AGENT_SDK_VERSION',
	// Режим «простой» включает у Claude Code голый запуск: без входа, CLAUDE.md и правил пользователя,
	// и адаптер отвечает «Authentication required»
	'CLAUDE_CODE_SIMPLE',
] as const;

/**
 * Хост ACP: VibeIDE как клиент, внешний агент как процесс.
 *
 * Зачем это поверх уже готового моста к Claude Code через его SDK. Там агент правит файлы САМ,
 * мимо IDE: его работу не видят ни подтверждения, ни журнал, ни снимок рабочей папки. Здесь всё
 * наоборот — файл читается и пишется запросом к нам (`fs/read_text_file`, `fs/write_text_file`),
 * а перед действием агент спрашивает разрешение (`session/request_permission`), и вопрос уходит
 * человеку. Агент перестаёт быть соседом по папке и становится гостем редактора.
 *
 * Процесс живёт в main по той же причине, что поллер Telegram: он один на приложение.
 */
export class VibeAcpMainService extends Disposable implements IVibeAcpMain {

	/** @param _shellEnv the login shell's environment, resolved (and cached) the way VS Code does for its terminals. */
	constructor(
		private readonly _shellEnv: () => Promise<NodeJS.ProcessEnv>,
		private readonly _log: ILogService,
		private readonly _configurationService: IConfigurationService,
	) {
		super();
	}

	private readonly _onEvent = this._register(new Emitter<AcpEvent>());
	readonly onEvent: Event<AcpEvent> = this._onEvent.event;

	/** Агенты по идентификатору сессии. */
	private readonly _agents = new Map<string, IAgentProcess>();
	/** Запросы разрешения, ждущие ответа человека: наш id → чем ответить агенту. */
	private readonly _permissions = new Map<string, { readonly agent: IAgentProcess; readonly rpcId: number | string }>();

	/**
	 * Кадры ACP в журнал: по умолчанию молчит и включается настройкой
	 * Только id, метод, статус и заголовок — содержимое файлов и диффов в журнал не попадает
	 */
	private _trace(text: string): void {
		if (this._configurationService.getValue<boolean>(ACP_TRACE_FRAMES_KEY) !== true) { return; }
		this._log.trace(`[ACP] ${text}`);
	}

	async startSession(launch: IAcpAgentLaunch): Promise<IAcpSession> {
		const { agent, mcpServers } = await this._spawnAndGreet(launch);
		let sessionId: string;
		try {
			sessionId = await this._openSession(agent, 'new', undefined, mcpServers);
		} catch (err) {
			this._close(agent);
			throw err;
		}
		this._adopt(agent, sessionId);
		vibeLog.info('ACP', `${launch.name}: сессия ${sessionId} в ${launch.cwd}`);
		return { sessionId, agentName: launch.name, ...sessionStateOf(agent) };
	}

	/**
	 * A new process for a session whose agent died, then the strongest way back the agent declared.
	 *
	 * `resume` and `load` may still fail — an agent that crashed may never have saved the session it
	 * declares it can load — so each failure falls through to the next way, and `new` ends the chain.
	 * The mode returned tells the caller what the agent remembers, which the person has to be told.
	 */
	async reconnectSession(previousSessionId: string, launch: IAcpAgentLaunch): Promise<IAcpReconnection> {
		// Two processes on one session would answer each other's prompts; a live one is ended first.
		if (this._agents.has(previousSessionId)) {
			await this.endSession(previousSessionId);
		}
		const { agent, greeting, mcpServers } = await this._spawnAndGreet(launch);
		for (const mode of reconnectModesOf(greeting)) {
			try {
				const sessionId = await this._openSession(agent, mode, previousSessionId, mcpServers);
				this._adopt(agent, sessionId);
				vibeLog.info('ACP', `${launch.name}: сессия ${sessionId} восстановлена способом ${mode}`);
				return { sessionId, agentName: launch.name, mode, ...sessionStateOf(agent) };
			} catch (err) {
				// A dead process fails every next way too; the last way has nothing to fall back to.
				if (agent.failed || mode === 'new') {
					this._close(agent);
					throw err;
				}
				vibeLog.warn('ACP', `${launch.name}: ${mode} не удался (${err instanceof Error ? err.message : String(err)}) — пробую следующий способ`);
			}
		}
		throw new Error(`${launch.name}: способа вернуть сессию не нашлось`);
	}

	/** Spawn the agent and introduce ourselves; a process that fails the introduction is killed, not left behind. */
	private async _spawnAndGreet(launch: IAcpAgentLaunch): Promise<{ readonly agent: IAgentProcess; readonly greeting: JsonValue; readonly mcpServers: readonly JsonValue[] }> {
		// Through cross-spawn, not `child_process.spawn`: without a shell Windows cannot start `npx` or
		// `uvx` at all — they are `.cmd` shims — and a shell would split arguments with spaces. The MCP
		// SDK starts stdio servers the same way, which is why `npx` servers work there.
		const shellEnv = await this._shellEnv();
		const child = crossSpawn(launch.command, [...launch.args], {
			cwd: launch.cwd,
			env: childEnv(launch.env, shellEnv),
			stdio: ['pipe', 'pipe', 'pipe'],
			shell: false,
		}) as ChildProcessWithoutNullStreams;

		const agent: IAgentProcess = { launch, child, decoder: new AcpStreamDecoder(), pending: new Map(), nextId: 1, authMethods: [], promptCapabilities: promptCapabilitiesOf(undefined), beforeTaken: new Set(), editCalls: new Set(), childSessions: new Set() };
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', chunk => this._onStdout(agent, String(chunk)));
		// stderr агента — не протокол, а его собственные жалобы. В лог, но не в разбор: смешать
		// их с потоком сообщений значит поломать связь из-за чужого предупреждения.
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', chunk => vibeLog.debug('ACP', `${launch.name}: ${String(chunk).trim()}`));
		child.on('error', err => this._fail(agent, `процесс не запустился: ${err.message}`));
		// A process killed by a signal has no exit code: «с кодом null» tells the person nothing.
		child.on('exit', (code, signal) => this._fail(agent, code !== null
			? `процесс агента завершился с кодом ${code}`
			: `процесс агента остановлен сигналом ${signal}`));

		let greeting: JsonValue;
		try {
			greeting = await this._call(agent, ACP_AGENT_METHOD.initialize, initializeParams());
		} catch (err) {
			this._close(agent);
			throw err;
		}
		agent.authMethods = authMethodsOf(greeting);
		agent.closeSupported = agentSupportsClose(greeting);
		agent.systemPromptSupported = agentSupportsSystemPrompt(greeting);
		agent.optionsSupported = agentSupportsSessionOptions(greeting);
		agent.promptCapabilities = promptCapabilitiesOf(greeting);
		agent.authStatusSupported = agentSupportsAuthStatus(greeting);
		// Состояние входа узнаём до сессии: иначе о нём станет известно только из отказа на первый ход.
		// Неответ на необязательный вопрос не повод не начинать: состояние остаётся неизвестным.
		if (agent.authStatusSupported) {
			try {
				agent.authStatus = authStatusOf(await this._call(agent, ACP_AGENT_METHOD.authStatus, {}));
				agent.authState = agent.authStatus.state;
			} catch (err) {
				agent.authState = 'unknown';
				this._trace(`${launch.name}: auth/status не ответил (${err instanceof Error ? err.message : String(err)}) — состояние неизвестно`);
			}
		}
		// Остаток квот спрашиваем до сессии (сводка 08.12.2026): неответ не мешает работе
		if (agentSupportsQuotaStatus(greeting)) {
			try {
				agent.quota = quotaStatusOf(await this._call(agent, ACP_AGENT_METHOD.quotaStatus, {}));
			} catch (err) {
				this._trace(`${launch.name}: quota/status не ответил (${err instanceof Error ? err.message : String(err)}) — квоты неизвестны`);
			}
		}
		// HTTP-серверы отсеиваются здесь, а не в окне: поддержку такого транспорта агент объявляет
		// в рукопожатии, и раньше этого момента узнать её неоткуда. Отсеянное называется в журнале —
		// у гостя это выглядело бы как неработающий сервер без всякой причины.
		const wanted = launch.mcpServers ?? [];
		const httpOk = agentSupportsHttpMcp(greeting);
		const mcpServers = httpOk ? wanted : wanted.filter(server => !isHttpAcpMcpServer(server));
		if (mcpServers.length !== wanted.length) {
			const dropped = wanted.filter(server => isHttpAcpMcpServer(server)).map(server => server.name);
			vibeLog.warn('ACP', `${launch.name}: агент не объявил MCP поверх HTTP — не переданы серверы ${dropped.join(', ')}`);
		}
		if (mcpServers.length > 0) {
			vibeLog.info('ACP', `${launch.name}: гостю переданы MCP-серверы ${mcpServers.map(server => server.name).join(', ')}`);
		}
		return { agent, greeting, mcpServers: mcpServers as unknown as JsonValue[] };
	}

	/** Open a session the given way; resolves to its id. `resume` and `load` come back to `previousSessionId`. */
	private async _openSession(agent: IAgentProcess, mode: AcpReconnectMode, previousSessionId: string | undefined, mcpServers: readonly JsonValue[]): Promise<string> {
		const cwd = agent.launch.cwd;
		// Правила проекта шлём только тому, кто объявил поле: иначе агент вправе отказать на всём запросе
		const systemPrompt = agent.systemPromptSupported ? await this._sessionSystemPrompt(cwd) : undefined;
		// Настройки, выбранные человеком для этого агента раньше: сессия начинается с них, а не с чужих умолчаний
		const initialOptions = agent.optionsSupported ? initialConfigOptionsOf(agent.launch.initialConfigOptions) : [];
		if (mode === 'new' || !previousSessionId) {
			const created = await this._callSession(agent, ACP_AGENT_METHOD.newSession,
				newSessionParams(cwd, mcpServers, systemPrompt, initialOptions),
				newSessionParams(cwd, mcpServers, undefined, initialOptions));
			const sessionId = readString(created, 'sessionId');
			if (!sessionId) {
				throw new Error(`${agent.launch.name} не вернул идентификатор сессии`);
			}
			agent.configOptions = configOptionsOf(created) ?? agent.configOptions;
			return sessionId;
		}
		if (mode === 'resume') {
			const resumed = await this._callSession(agent, ACP_AGENT_METHOD.resumeSession,
				returnToSessionParams(previousSessionId, cwd, mcpServers, systemPrompt, initialOptions),
				returnToSessionParams(previousSessionId, cwd, mcpServers, undefined, initialOptions));
			agent.configOptions = configOptionsOf(resumed) ?? agent.configOptions;
			return previousSessionId;
		}
		// The agent streams the whole conversation before it answers `session/load`.
		agent.replaying = true;
		try {
			const loaded = await this._callSession(agent, ACP_AGENT_METHOD.loadSession,
				returnToSessionParams(previousSessionId, cwd, mcpServers, systemPrompt, initialOptions),
				returnToSessionParams(previousSessionId, cwd, mcpServers, undefined, initialOptions));
			agent.configOptions = configOptionsOf(loaded) ?? agent.configOptions;
		} finally {
			agent.replaying = false;
		}
		return previousSessionId;
	}

	/** Текст `.vibe/rules.md` рабочей папки; нет файла или он пуст — правила не шлём */
	private async _sessionSystemPrompt(cwd: string): Promise<string | undefined> {
		try {
			const text = await fsPromises.readFile(join(cwd, '.vibe', 'rules.md'), 'utf8');
			return text.trim() ? text : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * Запрос жизненного цикла сессии с правилами и запасной путь без них.
	 * Агент, объявивший поле, но не принявший его, отвечает `-32602`: сессия важнее правил,
	 * поэтому повторяем один раз без поля, а не оставляем человека без агента.
	 */
	private async _callSession(agent: IAgentProcess, method: string, withPrompt: JsonValue, withoutPrompt: JsonValue): Promise<JsonValue> {
		// Поля нет — повторять нечего: запасной запрос совпал бы с первым
		if ((withPrompt as Record<string, JsonValue>)['systemPrompt'] === undefined) {
			return this._call(agent, method, withPrompt);
		}
		try {
			return await this._call(agent, method, withPrompt);
		} catch (err) {
			if (!(err instanceof AcpCallError) || err.code !== JSON_RPC_ERROR.invalidParams) { throw err; }
			this._trace(`${agent.launch.name}: ${method} отверг systemPrompt (${err.code}) — повтор без правил`);
			return this._call(agent, method, withoutPrompt);
		}
	}

	private _adopt(agent: IAgentProcess, sessionId: string): void {
		agent.sessionId = sessionId;
		this._agents.set(sessionId, agent);
		// Идентификатор сессии теперь есть, и подсказку о входе можно показать до первого сообщения
		this._hintAuthIfNeeded(agent);
	}

	/** Показать подсказку входа для активной сессии, если агент уже сказал, что вход нужен */
	private _hintAuthIfNeeded(agent: IAgentProcess): void {
		const { sessionId } = agent;
		if (agent.authState !== 'unauthenticated' || !sessionId || this._agents.get(sessionId) !== agent || agent.authHintShown) { return; }
		agent.authHintShown = true;
		this._onEvent.fire({ kind: 'authRequired', sessionId, agentName: agent.launch.name, methods: agent.authMethods });
	}

	/** End a process on purpose: its exit must not read as a broken connection. */
	private _close(agent: IAgentProcess): void {
		agent.closing = true;
		agent.child.kill();
	}

	async prompt(sessionId: string, blocks: readonly AcpContentBlock[]): Promise<AcpStopReason> {
		const agent = this._require(sessionId);
		// Новый ход: первое касание файла снова задаёт базу для разбора правок
		agent.beforeTaken.clear();
		agent.editCalls.clear();
		let result: JsonValue;
		try {
			result = await this._call(agent, ACP_AGENT_METHOD.prompt, promptParams(sessionId, blocks));
		} catch (err) {
			// Отказ по авторизации выглядит как обычная ошибка вызова, и человек видит голый код.
			// Между тем ответ на неё известен и лежит в способах входа, объявленных при знакомстве.
			if (isAuthRequired(err)) {
				// Отказ показывает подсказку всегда: вход мог сорваться и после уже показанной
				agent.authState = 'unauthenticated';
				agent.authHintShown = true;
				this._onEvent.fire({ kind: 'authRequired', sessionId, agentName: agent.launch.name, methods: agent.authMethods });
			}
			throw err;
		}
		const stopReason = stopReasonOf(readValue(result, 'stopReason'));
		this._onEvent.fire({ kind: 'done', sessionId, stopReason });
		return stopReason;
	}

	async answerPermission(requestId: string, optionId: string | undefined): Promise<void> {
		const pending = this._permissions.get(requestId);
		if (!pending) { return; }
		this._permissions.delete(requestId);
		this._trace(`${pending.agent.launch.name}: ответ requestId=${requestId} ${optionId ? `optionId=${optionId}` : 'отказ'}`);
		// Отказ выражается отменой, а не «выбран вариант отказа»: варианты придумывает агент, и
		// угадывать, который из них означает «нет», нельзя.
		const outcome: JsonValue = optionId
			? { outcome: 'selected', optionId }
			: { outcome: 'cancelled' };
		this._send(pending.agent, resultFrame(pending.rpcId, { outcome }));
	}

	async cancel(sessionId: string): Promise<void> {
		const agent = this._agents.get(sessionId);
		if (!agent) { return; }
		// Отмена — уведомление, ответа на неё нет: агент прекращает ход и сам сообщит причину
		// остановки в ответе на текущий prompt.
		this._send(agent, { jsonrpc: '2.0', method: ACP_AGENT_METHOD.cancel, params: { sessionId } });
		// ACP asks a client that cancels a turn to answer the turn's open permission requests as cancelled
		for (const [requestId, pending] of [...this._permissions]) {
			if (pending.agent !== agent) { continue; }
			this._permissions.delete(requestId);
			this._trace(`${agent.launch.name}: ответ requestId=${requestId} отмена хода`);
			this._send(agent, resultFrame(pending.rpcId, { outcome: { outcome: 'cancelled' } }));
			this._onEvent.fire({ kind: 'permissionWithdrawn', sessionId, requestId });
		}
	}

	async endSession(sessionId: string): Promise<void> {
		const agent = this._agents.get(sessionId);
		if (!agent) { return; }
		this._agents.delete(sessionId);
		this._releasePermissionsOf(agent);
		// An agent that keeps sessions across runs saves this one on `session/close`; a silent or broken agent
		// does not hold the close up — the process is ended either way
		if (agent.closeSupported && !agent.failed) {
			await raceTimeout(this._call(agent, ACP_AGENT_METHOD.closeSession, { sessionId }).catch(() => undefined), ACP_CLOSE_TIMEOUT_MS);
		}
		this._close(agent);
	}

	async setConfigOption(sessionId: string, configId: string, value: string | boolean): Promise<readonly IAcpConfigOption[]> {
		const agent = this._require(sessionId);
		const result = await this._call(agent, ACP_AGENT_METHOD.setConfigOption, setConfigOptionParams(sessionId, configId, value));
		// The answer is the whole state: a model switch may change the modes on offer, not only the model
		const options = configOptionsOf(result);
		if (options) {
			agent.configOptions = options;
		}
		return agent.configOptions ?? [];
	}

	// ── Приём ────────────────────────────────────────────────────────────────

	/** Снимок входа из `auth/status_update`: он может прийти в любой момент после initialize */
	private _onAuthStatus(agent: IAgentProcess, params: JsonValue | undefined): void {
		const status = authStatusOf(params);
		const changed = status.state !== agent.authState;
		agent.authStatus = status;
		agent.authState = status.state;
		// Новое состояние снова делает подсказку уместной: вход мог понадобиться заново
		if (changed) { agent.authHintShown = false; }
		// Не вошедший агент будит только активные сессии; прочие переходы молчаливы
		if (status.state === 'unauthenticated') {
			this._hintAuthIfNeeded(agent);
		}
	}

	/**
	 * Снимок квот из `quota/status_update` (сводка 08.12.2026): последний кадр — текущее состояние.
	 * Во время воспроизведения `session/load` он не показывается заново, но сохраняется для передачи
	 * сессии (сводка 23.12.2026: для снимков входа и квот берётся актуальный, а не исторический)
	 */
	private _onQuotaStatus(agent: IAgentProcess, params: JsonValue | undefined): void {
		const status = quotaStatusOf(params);
		if (!status) {
			this._trace(`${agent.launch.name}: quota/status_update без понятных пулов пропущен`);
			return;
		}
		agent.quota = status;
		const { sessionId } = agent;
		if (sessionId && !agent.replaying) {
			this._onEvent.fire({ kind: 'quota', sessionId, status });
		}
	}

	private _onStdout(agent: IAgentProcess, chunk: string): void {
		const { messages, garbage } = agent.decoder.push(chunk);
		for (const line of garbage) {
			vibeLog.debug('ACP', `${agent.launch.name} напечатал не протокол: ${line.slice(0, 200)}`);
		}
		for (const message of messages) {
			if (isResponse(message)) {
				const pending = agent.pending.get(message.id as number);
				if (!pending) { continue; }
				agent.pending.delete(message.id as number);
				if (message.error) {
					pending.reject(new AcpCallError(message.error.message, message.error.code));
				} else {
					// Ответ на session/load — граница истории и живых кадров: идущий следом в том же
					// куске stdout update уже живой и не должен потеряться (сводка 23.12.2026)
					if (pending.method === ACP_AGENT_METHOD.loadSession) {
						agent.replaying = false;
						if (pending.sessionId) { agent.sessionId = pending.sessionId; }
					}
					pending.resolve(message.result ?? null);
				}
				continue;
			}
			if (isRequest(message)) {
				void this._serve(agent, message.id, message.method, message.params);
				continue;
			}
			if (isNotification(message) && message.method === ACP_CLIENT_METHOD.sessionUpdate) {
				this._onUpdate(agent, message.params);
				continue;
			}
			if (isNotification(message) && message.method === ACP_CLIENT_METHOD.authStatusUpdate) {
				this._onAuthStatus(agent, message.params);
				continue;
			}
			if (isNotification(message) && message.method === ACP_CLIENT_METHOD.quotaStatusUpdate) {
				this._onQuotaStatus(agent, message.params);
				continue;
			}
			if (isNotification(message) && message.method === ACP_CLIENT_METHOD.cancelRequest) {
				const rpcId = cancelledRequestIdOf(message.params);
				this._trace(`${agent.launch.name}: $/cancel_request rpcId=${rpcId ?? 'весь ход'}`);
				this._withdraw(agent, rpcId);
			}
		}
	}

	/**
	 * Файлы, которые собирается править вызов-правка, читаются сразу: после записи прежний текст уже не получить
	 * Берутся кадры, пока вызов не закончился: на завершающем кадре файл уже записан
	 */
	private _captureBeforeEdit(agent: IAgentProcess, toolCallId: string, toolKind: string, status: AcpToolStatus, paths: readonly string[]): void {
		if (toolCallId && toolKind === ACP_EDIT_TOOL_KIND) { agent.editCalls.add(toolCallId); }
		if (!toolCallId || !agent.editCalls.has(toolCallId) || !isToolOpen(status)) { return; }
		this._captureBefore(agent, paths);
	}

	private _captureBefore(agent: IAgentProcess, paths: readonly string[]): void {
		const { sessionId } = agent;
		if (!sessionId || agent.replaying) { return; }
		const files: AcpFileBefore[] = [];
		for (const raw of paths) {
			const path = isAbsolute(raw) ? raw : join(agent.launch.cwd, raw);
			// Только рабочая папка сессии: база нужна для разбора правок проекта, а читать чужие файлы по слову агента незачем
			if (agent.beforeTaken.has(path) || !isInsideRoot(agent.launch.cwd, path)) { continue; }
			agent.beforeTaken.add(path);
			const before = readFileBefore(path);
			if (before) { files.push(before); }
		}
		if (files.length > 0) {
			this._onEvent.fire({ kind: 'before', sessionId, files });
		}
	}

	/**
	 * Что рассказал агент о своей работе.
	 *
	 * Вызовы инструментов важны наравне с текстом: правку файла Claude Code делает сам, и о том,
	 * ЧТО именно изменилось, мы узнаём только отсюда — из диффа в кадре, а не из запроса на запись.
	 */
	private _onUpdate(agent: IAgentProcess, params: JsonValue | undefined): void {
		const update = parseSessionUpdate(params);
		// Имя кадра (`tool_call` или `tool_call_update`) нужно журналу: по нему видно, первый это кадр вызова или дополнение
		const frame = readString(readObject(params, 'update'), 'sessionUpdate');
		if (!update) {
			// Кадр из будущей версии протокола не должен ронять сессию: пишем в журнал и идём дальше
			this._trace(`${agent.launch.name}: пропущен незнакомый кадр ${frame ?? 'без sessionUpdate'}`);
			return;
		}
		const sessionId = agent.sessionId;
		// The replay of `session/load` is history already on screen — but a settings change during it is the current
		// state. It is kept even before the session is adopted, and the reconnection hands it over
		if (update.kind === 'config') {
			agent.configOptions = update.options;
			if (sessionId) {
				this._onEvent.fire({ kind: 'config', sessionId, options: update.options });
			}
			return;
		}
		// The commands are the agent's current state too, not history: kept during a replay and before adoption
		if (update.kind === 'commands') {
			agent.commands = update.commands;
			if (sessionId) {
				this._onEvent.fire({ kind: 'commands', sessionId, commands: update.commands });
			}
			return;
		}
		// Расход токенов (v1.26) — тоже текущее состояние: последний кадр переживает воспроизведение
		// и доезжает до окна снимком при передаче сессии, не дублируя историю
		if (update.kind === 'tokens') {
			const previous = agent.tokenSpend;
			const usage = update.usage ?? previous?.usage;
			const cumulative = update.cumulative ?? previous?.cumulative;
			const costUsd = update.costUsd ?? previous?.costUsd;
			const costCurrency = update.costCurrency ?? previous?.costCurrency;
			agent.tokenSpend = {
				...(usage ? { usage } : {}),
				...(cumulative ? { cumulative } : {}),
				...(costUsd === undefined ? {} : { costUsd }),
				...(costCurrency === undefined ? {} : { costCurrency }),
			};
			if (sessionId && !agent.replaying) {
				this._onEvent.fire({
					kind: 'tokens',
					sessionId,
					...(update.usage === undefined ? {} : { usage: update.usage }),
					...(update.cumulative === undefined ? {} : { cumulative: update.cumulative }),
					...(update.costUsd === undefined ? {} : { costUsd: update.costUsd }),
					...(update.costCurrency === undefined ? {} : { costCurrency: update.costCurrency }),
				});
			}
			return;
		}
		if (!sessionId || agent.replaying) { return; }
		switch (update.kind) {
			case 'text':
				this._onEvent.fire({ kind: 'text', sessionId, text: update.text, thought: update.thought });
				return;
			case 'tool':
				this._trace(`${agent.launch.name}: ${frame ?? 'tool_call'} toolCallId=${update.toolCallId} status=${update.status}`);
				this._captureBeforeEdit(agent, update.toolCallId, update.toolKind, update.status, update.paths);
				this._onEvent.fire({
					kind: 'tool',
					sessionId,
					toolCallId: update.toolCallId,
					title: update.title,
					name: update.name,
					toolKind: update.toolKind,
					status: update.status,
					paths: update.paths,
					// Дифф без правки («было» совпало со «стало») не доходит до окна «было → стало»
					diffs: visibleDiffs(update.diffs),
					output: update.output,
					...(update.exitCode === undefined ? {} : { exitCode: update.exitCode }),
				});
				// Строка о ребёнке идёт после карточки вызова: человек сначала видит вызов, потом — с кем он работает
				this._onChildSessions(agent, sessionId, readObject(params, 'update'));
				return;
			case 'usage':
				this._onEvent.fire({
					kind: 'usage',
					sessionId,
					used: update.used,
					size: update.size,
					...(update.costUsd === undefined ? {} : { costUsd: update.costUsd }),
					...(update.costCurrency === undefined ? {} : { costCurrency: update.costCurrency }),
					...(update.origin === undefined ? {} : { origin: update.origin }),
				});
				return;
			case 'notice':
				this._onEvent.fire({ kind: 'notice', sessionId, severity: update.severity, title: update.title, ...(update.description === undefined ? {} : { description: update.description }) });
				return;
			case 'compaction':
				this._onEvent.fire({ kind: 'compaction', sessionId, compactionId: update.compactionId, status: update.status, ...(update.summary === undefined ? {} : { summary: update.summary }), ...(update.error === undefined ? {} : { error: update.error }) });
				return;
			case 'compactionChunk':
				this._onEvent.fire({ kind: 'compactionChunk', sessionId, compactionId: update.compactionId, text: update.text });
				return;
			case 'suggestions':
				this._onEvent.fire({ kind: 'suggestions', sessionId, suggestions: update.suggestions });
				return;
			case 'subagent':
				this._onChildSession(agent, sessionId, update.sessionId, update.title);
				return;
			case 'rewind':
				this._onEvent.fire({ kind: 'rewind', sessionId, diffs: visibleDiffs(update.diffs) });
				return;
			default:
				// Разбор знает больше кадров, чем окно умеет показать; молча терять их нельзя — в журнале остаётся след
				this._trace(`${agent.launch.name}: кадр ${frame ?? 'без sessionUpdate'} не показывается`);
				return;
		}
	}

	/**
	 * Ссылки на дочерние сессии из контента вызова (v1.31): агент запустил ребёнка и указал его
	 * в `content` как `type: "session"`. В ленте это строка, поэтому разбираем контент вызова
	 */
	private _onChildSessions(agent: IAgentProcess, sessionId: string, raw: JsonValue | undefined): void {
		for (const childSessionId of sessionRefsOf(raw)) {
			this._onChildSession(agent, sessionId, childSessionId);
		}
	}

	/** Строка о дочерней сессии — один раз на сессию: кадров с одной и той же ссылкой бывает много */
	private _onChildSession(agent: IAgentProcess, sessionId: string, childSessionId: string, title?: string): void {
		if (agent.childSessions.has(childSessionId)) { return; }
		agent.childSessions.add(childSessionId);
		this._onEvent.fire({ kind: 'subagent', sessionId, childSessionId, ...(title === undefined ? {} : { title }) });
	}

	/**
	 * Обслуживание запроса агента — то, ради чего протокол и заводился.
	 *
	 * Чтение и запись идут через нас, а не мимо: файл, который агент собирается изменить, проходит
	 * через IDE, и та знает о правке. Незнакомый метод получает честный отказ `methodNotFound`,
	 * а не молчание: агент, не дождавшийся ответа, зависает навсегда.
	 */
	private async _serve(agent: IAgentProcess, id: number | string, method: string, params: JsonValue | undefined): Promise<void> {
		try {
			if (method === ACP_CLIENT_METHOD.readTextFile) {
				const path = readString(params, 'path');
				if (!path) { throw new Error('в запросе нет пути'); }
				const content = await fsPromises.readFile(path, 'utf8');
				this._send(agent, resultFrame(id, { content }));
				return;
			}
			if (method === ACP_CLIENT_METHOD.writeTextFile) {
				const path = readString(params, 'path');
				const content = readString(params, 'content');
				if (!path) { throw new Error('в запросе нет пути'); }
				// Файл меняем мы, поэтому и базу снимаем сами — до записи
				this._captureBefore(agent, [path]);
				await fsPromises.writeFile(path, content ?? '', 'utf8');
				if (agent.sessionId) {
					this._onEvent.fire({ kind: 'wrote', sessionId: agent.sessionId, path });
				}
				this._send(agent, resultFrame(id, {}));
				return;
			}
			if (method === ACP_CLIENT_METHOD.requestPermission) {
				this._askHuman(agent, id, params);
				return;
			}
			this._send(agent, errorFrame(id, JSON_RPC_ERROR.methodNotFound, `метод ${method} не поддерживается`));
		} catch (err) {
			this._send(agent, errorFrame(id, JSON_RPC_ERROR.internal, err instanceof Error ? err.message : String(err)));
		}
	}

	/**
	 * Запрос разрешения уходит человеку и ЖДЁТ.
	 *
	 * Ответ агенту не отправляется до решения: пока человек молчит, ход стоит. Автоматический
	 * отказ по времени означал бы, что агент пошёл другим путём, пока владелец отвлёкся.
	 *
	 * Здесь же — единственный момент, когда правка ещё не применена, а уже известна целиком:
	 * вместе с вопросом наружу уезжают пути и дифф, и по ним снимается чекпоинт.
	 */
	private _askHuman(agent: IAgentProcess, rpcId: number | string, params: JsonValue | undefined): void {
		const requestId = generateUuid();
		this._permissions.set(requestId, { agent, rpcId });
		const toolCall = readObject(params, 'toolCall');
		const facts = toolCallFacts(toolCall ?? null);
		const toolCallId = readString(toolCall, 'toolCallId') ?? '';
		this._trace(`${agent.launch.name}: session/request_permission requestId=${requestId} rpcId=${rpcId} toolCallId=${toolCallId} title=${facts.title || facts.name || facts.toolKind || 'действие'}`);
		this._captureBeforeEdit(agent, toolCallId, facts.toolKind, 'pending', facts.paths);
		const rawOptions = readValue(params, 'options');
		const options = Array.isArray(rawOptions)
			? rawOptions
				.map(option => ({
					optionId: readString(option, 'optionId') ?? '',
					name: readString(option, 'name') ?? '',
					kind: readString(option, 'kind') ?? '',
				}))
				.filter(option => option.optionId)
			: [];
		this._onEvent.fire({
			kind: 'permission',
			request: {
				requestId,
				// The owner session, not the child one: a subagent's question is shown in the chat that started it
				sessionId: agent.sessionId ?? '',
				requestSessionId: readString(params, 'sessionId') ?? '',
				toolCallId: readString(toolCall, 'toolCallId') ?? '',
				// Имя инструмента идёт вторым: человеку «edit_file» говорит больше, чем слово «действие».
				title: facts.title || facts.name || facts.toolKind || 'действие',
				name: facts.name,
				toolKind: facts.toolKind,
				command: facts.command,
				detail: describeToolCall(toolCall),
				paths: facts.paths,
				diffs: visibleDiffs(facts.diffs),
				options,
			},
		});
	}

	/**
	 * The agent withdrew a question it asked (`$/cancel_request`): the card closes, and the request gets `-32800`
	 * Left open, the question would wait for a person whose answer the agent no longer reads
	 * A request already answered, or one served at once (a file read or write), has nothing left to withdraw
	 */
	private _withdraw(agent: IAgentProcess, rpcId: number | string | undefined): void {
		// Без requestId `$/cancel_request` снимает весь ход: закрываем все открытые вопросы агента,
		// включая вопросы его дочерних сессий, иначе их карточки останутся висеть без ответа.
		if (rpcId === undefined) {
			for (const [requestId, pending] of [...this._permissions]) {
				if (pending.agent !== agent) { continue; }
				this._permissions.delete(requestId);
				this._send(agent, errorFrame(pending.rpcId, JSON_RPC_ERROR.requestCancelled, 'Request cancelled'));
				if (agent.sessionId) {
					this._onEvent.fire({ kind: 'permissionWithdrawn', sessionId: agent.sessionId, requestId });
				}
			}
			return;
		}
		for (const [requestId, pending] of this._permissions) {
			if (pending.agent !== agent || pending.rpcId !== rpcId) { continue; }
			this._permissions.delete(requestId);
			this._send(agent, errorFrame(rpcId, JSON_RPC_ERROR.requestCancelled, 'Request cancelled'));
			if (agent.sessionId) {
				this._onEvent.fire({ kind: 'permissionWithdrawn', sessionId: agent.sessionId, requestId });
			}
			return;
		}
	}

	// ── Отправка ─────────────────────────────────────────────────────────────

	private _call(agent: IAgentProcess, method: string, params: JsonValue): Promise<JsonValue> {
		const id = agent.nextId++;
		const rawSessionId = method === ACP_AGENT_METHOD.loadSession ? readString(params, 'sessionId') : undefined;
		return new Promise<JsonValue>((resolve, reject) => {
			agent.pending.set(id, { resolve, reject, method, ...(rawSessionId ? { sessionId: rawSessionId } : {}) });
			this._send(agent, requestFrame(id, method, params));
		});
	}

	private _send(agent: IAgentProcess, message: Parameters<typeof encodeMessage>[0]): void {
		try {
			agent.child.stdin.write(encodeMessage(message));
		} catch (err) {
			this._fail(agent, `не удалось написать агенту: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private _require(sessionId: string): IAgentProcess {
		const agent = this._agents.get(sessionId);
		if (!agent) { throw new Error(`сессия ${sessionId} не найдена`); }
		return agent;
	}

	/**
	 * Оборвалась связь: незавершённые вызовы отклоняются, иначе они висят вечно.
	 *
	 * Only this process is taken off the map: after `resume` or `load` a new process serves the same
	 * session id, and the late `exit` of the dead one must not unregister it.
	 */
	private _fail(agent: IAgentProcess, reason: string): void {
		if (agent.failed) { return; }
		agent.failed = true;
		for (const [, pending] of agent.pending) {
			pending.reject(new Error(reason));
		}
		agent.pending.clear();
		this._releasePermissionsOf(agent);
		if (agent.closing) { return; }
		if (agent.sessionId && this._agents.get(agent.sessionId) === agent) {
			this._agents.delete(agent.sessionId);
		}
		this._onEvent.fire({ kind: 'failed', sessionId: agent.sessionId, error: reason });
	}

	/** Запросы разрешения умершего агента снимаются: отвечать уже некому. */
	private _releasePermissionsOf(agent: IAgentProcess): void {
		for (const [requestId, pending] of [...this._permissions]) {
			if (pending.agent === agent) { this._permissions.delete(requestId); }
		}
	}

	override dispose(): void {
		for (const sessionId of [...this._agents.keys()]) {
			void this.endSession(sessionId);
		}
		super.dispose();
	}
}

// ── Чтение чужого JSON: терпимо, без исключений на форме ──────────────────────

const readValue = (source: JsonValue | undefined, key: string): JsonValue | undefined =>
	source && typeof source === 'object' && !Array.isArray(source) ? (source as Record<string, JsonValue>)[key] : undefined;

const readString = (source: JsonValue | undefined, key: string): string | undefined => {
	const value = readValue(source, key);
	return typeof value === 'string' && value ? value : undefined;
};

const readObject = (source: JsonValue | undefined, key: string): JsonValue | undefined => {
	const value = readValue(source, key);
	return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
};

/**
 * Человеческое описание того, что агент собирается сделать.
 *
 * Показывать сырой JSON нельзя: решение принимается за секунды. Поля берутся те, что спецификация
 * называет для вызова инструмента, а незнакомая форма честно сворачивается в усечённый дамп —
 * потерять поле, ради которого человек и смотрит, хуже, чем показать лишнее.
 */
export function describeToolCall(toolCall: JsonValue | undefined): string {
	const title = readString(toolCall, 'title');
	const kind = readString(toolCall, 'kind');
	const locations = readValue(toolCall, 'locations');
	const paths = Array.isArray(locations)
		? locations.map(location => readString(location, 'path')).filter(Boolean).slice(0, 5)
		: [];
	const head = [kind, title].filter(Boolean).join(': ');
	if (paths.length > 0) {
		return `${head || 'действие'}\n${paths.join('\n')}`;
	}
	if (head) { return head; }
	try {
		return JSON.stringify(toolCall ?? {}).slice(0, 300);
	} catch {
		return 'действие без описания';
	}
}
