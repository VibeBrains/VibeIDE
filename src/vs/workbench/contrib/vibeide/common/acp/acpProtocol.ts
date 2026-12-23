/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Agent Client Protocol — транспорт и диспетчер, чистая часть.
 *
 * ACP описывает разговор редактора с внешним агентом поверх JSON-RPC 2.0: агент живёт отдельным
 * процессом, редактор даёт ему файлы, терминал и разрешения. Ради этого разговора всё и затевалось:
 * работа внешнего агента должна быть видна IDE так же, как работа собственного.
 *
 * Живой прогон с Claude Code поправил замысел в важном месте. Клиентскую файловую систему
 * (`fs/read_text_file`, `fs/write_text_file`) он не вызывает вовсе — правит своими инструментами,
 * а нам присылает вызов инструмента с готовым диффом и спрашивает разрешение ДО применения.
 * Значит воротами служит не запись файла, а `session/request_permission` и кадры `tool_call`:
 * в них есть и путь, и «было → стало». Клиентская ФС остаётся реализованной — ею пользуются
 * другие агенты, — но полагаться на неё как на единственный источник правды нельзя.
 *
 * Модуль занимается ровно двумя вещами: режет поток на сообщения и разводит их по обработчикам.
 * Ни процессов, ни файловой системы — поэтому проверяется из `test/common/`.
 */

/** Версия протокола, с которой мы здороваемся. Согласование возвращает агент в ответе. */
export const ACP_PROTOCOL_VERSION = 1;

/** Методы, которые вызывает КЛИЕНТ (мы) у агента. */
export const ACP_AGENT_METHOD = {
	initialize: 'initialize',
	authenticate: 'authenticate',
	authStatus: 'auth/status',
	newSession: 'session/new',
	loadSession: 'session/load',
	resumeSession: 'session/resume',
	prompt: 'session/prompt',
	cancel: 'session/cancel',
	setConfigOption: 'session/set_config_option',
	closeSession: 'session/close',
	/** Неустойчиво в ACP v1 (сводка 08.12.2026): остаток квот агента до начала сессии */
	quotaStatus: 'quota/status',
	/** Только v2: в v1 у гостя не включаем — метод не вызывается (сводка 17.12.2026) */
	rewindSession: 'session/rewind',
	/** Неустойчиво в ACP v1 (сводка 10.12.2026): ветка сессии без курсора допустима (сводка 23.12.2026) */
	forkSession: 'session/fork',
} as const;

/** Методы, которые агент вызывает у НАС. Реализовать их — и значит быть хостом. */
export const ACP_CLIENT_METHOD = {
	requestPermission: 'session/request_permission',
	readTextFile: 'fs/read_text_file',
	writeTextFile: 'fs/write_text_file',
	sessionUpdate: 'session/update',
	/** Полный снимок состояния входа: может прийти в любой момент после initialize */
	authStatusUpdate: 'auth/status_update',
	/** Снимок остатка квот гостя (сводка 08.12.2026): может прийти в любой момент после initialize */
	quotaStatusUpdate: 'quota/status_update',
	/** The agent withdraws a request it sent us; the answer to that request is `requestCancelled` */
	cancelRequest: '$/cancel_request',
} as const;

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface IJsonRpcRequest {
	readonly jsonrpc: '2.0';
	readonly id: number | string;
	readonly method: string;
	readonly params?: JsonValue;
}

export interface IJsonRpcNotification {
	readonly jsonrpc: '2.0';
	readonly method: string;
	readonly params?: JsonValue;
}

export interface IJsonRpcResponse {
	readonly jsonrpc: '2.0';
	readonly id: number | string;
	readonly result?: JsonValue;
	readonly error?: { readonly code: number; readonly message: string; readonly data?: JsonValue };
}

export type JsonRpcMessage = IJsonRpcRequest | IJsonRpcNotification | IJsonRpcResponse;

/** Коды ошибок JSON-RPC, которые мы реально отдаём. */
export const JSON_RPC_ERROR = {
	parse: -32700,
	invalidRequest: -32600,
	methodNotFound: -32601,
	/** Недопустимые параметры: так агент отвечает на поле, которого он не знает */
	invalidParams: -32602,
	internal: -32603,
	/** The request was withdrawn with `$/cancel_request` before it was answered (ACP v1 cancellation) */
	requestCancelled: -32800,
} as const;

/**
 * Разбор потока на сообщения.
 *
 * ACP передаёт по одному JSON на строку (`\n`-разделённый поток stdio). Приёмник накапливает
 * хвост, потому что процесс отдаёт данные кусками произвольного размера, и сообщение почти всегда
 * приходит разрезанным — читать каждый кусок как готовый JSON значит терять их все.
 *
 * Битая строка не роняет разбор: она возвращается отдельным списком. Агент может напечатать в
 * stdout что угодно — предупреждение рантайма, отладочную строку, — и обрыв связи из-за чужого
 * `console.log` был бы худшим способом узнать об этом.
 */
export class AcpStreamDecoder {
	private _tail = '';

	push(chunk: string): { readonly messages: JsonRpcMessage[]; readonly garbage: string[] } {
		const messages: JsonRpcMessage[] = [];
		const garbage: string[] = [];
		this._tail += chunk;

		let newline = this._tail.indexOf('\n');
		while (newline !== -1) {
			const line = this._tail.slice(0, newline).trim();
			this._tail = this._tail.slice(newline + 1);
			newline = this._tail.indexOf('\n');
			if (!line) { continue; }
			const parsed = parseMessage(line);
			if (parsed) { messages.push(parsed); } else { garbage.push(line); }
		}
		return { messages, garbage };
	}

	/** Сколько байт ждёт продолжения — для диагностики зависшего агента. */
	get pending(): number {
		return this._tail.length;
	}
}

/** Разбор одной строки. `undefined` — не наше сообщение, а не исключение. */
export function parseMessage(line: string): JsonRpcMessage | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (!value || typeof value !== 'object' || Array.isArray(value)) { return undefined; }
	const record = value as Record<string, unknown>;
	if (record['jsonrpc'] !== '2.0') { return undefined; }
	const hasId = record['id'] !== undefined && record['id'] !== null;
	const hasMethod = typeof record['method'] === 'string';
	if (hasMethod) {
		return hasId ? (record as unknown as IJsonRpcRequest) : (record as unknown as IJsonRpcNotification);
	}
	// Ответ обязан нести id: без него непонятно, на что он отвечает, и связать его не с чем.
	return hasId ? (record as unknown as IJsonRpcResponse) : undefined;
}

export const isRequest = (message: JsonRpcMessage): message is IJsonRpcRequest =>
	typeof (message as IJsonRpcRequest).method === 'string' && (message as IJsonRpcRequest).id !== undefined;

export const isNotification = (message: JsonRpcMessage): message is IJsonRpcNotification =>
	typeof (message as IJsonRpcNotification).method === 'string' && (message as IJsonRpcRequest).id === undefined;

export const isResponse = (message: JsonRpcMessage): message is IJsonRpcResponse =>
	typeof (message as IJsonRpcRequest).method !== 'string' && (message as IJsonRpcResponse).id !== undefined;

/** Сериализация: одно сообщение — одна строка. */
export const encodeMessage = (message: JsonRpcMessage): string => `${JSON.stringify(message)}\n`;

export const requestFrame = (id: number, method: string, params?: JsonValue): IJsonRpcRequest =>
	({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });

export const resultFrame = (id: number | string, result: JsonValue): IJsonRpcResponse =>
	({ jsonrpc: '2.0', id, result });

export const errorFrame = (id: number | string, code: number, message: string): IJsonRpcResponse =>
	({ jsonrpc: '2.0', id, error: { code, message } });

/**
 * Параметры `initialize`.
 *
 * Возможности объявляются честно: `fs.readTextFile`/`writeTextFile` — потому что мы их реально
 * обслуживаем. Заявить возможность, которой нет, значит получить от агента запрос, на который
 * придётся ответить ошибкой в середине его работы.
 */
export const initializeParams = (): JsonValue => ({
	protocolVersion: ACP_PROTOCOL_VERSION,
	clientCapabilities: {
		fs: { readTextFile: true, writeTextFile: true },
		terminal: false,
		// Шапка сессии показывает булеву настройку флажком: без этого объявления агент её не пришлёт
		// Notices и compaction — объекты, а не булевы: проверки поддержки у адаптера смотрят именно на
		// объект. Оба кадра разобраны и показаны ниже, поэтому объявление capability ничего не теряет
		// Подсказки промптов (v1.32): агент шлёт их только тому, кто объявил `promptSuggestions`.
		// Пустой объект — согласие на `text` и `resource_link`, других блоков в подсказках мы не умеем
		session: { configOptions: { boolean: {} }, notices: {}, compaction: {}, promptSuggestions: {} },
		// A command's output comes in `_meta.terminal_output` and its exit code in `_meta.terminal_exit` of the call
		// Without the marker an agent folds the output into a text block, and the exit code is lost
		_meta: { terminal_output: true },
	},
	clientInfo: { name: 'VibeIDE', version: '1' },
});

/**
 * Объявил ли агент поддержку MCP поверх HTTP (`agentCapabilities.mcpCapabilities.http`).
 *
 * Stdio-серверы спецификация объявляет поддержанными всегда, а HTTP — только по этому флагу.
 * Отправить HTTP-запись агенту, который её не понимает, значит получить у него молча неработающий
 * сервер: он не обязан ни отказать, ни пожаловаться.
 */
export function agentSupportsHttpMcp(greeting: JsonValue): boolean {
	const caps = (greeting as { agentCapabilities?: { mcpCapabilities?: { http?: unknown } } } | null)?.agentCapabilities;
	return caps?.mcpCapabilities?.http === true;
}

/**
 * What the agent accepts in a prompt, from `agentCapabilities.promptCapabilities`
 * `text` and `resource_link` are mandatory for every agent by the spec; the three below are declared
 * An absent field is `false`: a block the agent did not declare may be refused or dropped without a word
 */
export interface IAcpPromptCapabilities {
	readonly image: boolean;
	readonly audio: boolean;
	/** A `resource` block with the contents inside; without it the agent gets a `resource_link` and reads the file itself */
	readonly embeddedContext: boolean;
}

export function promptCapabilitiesOf(greeting: JsonValue | undefined): IAcpPromptCapabilities {
	const caps = objectAt(asObject(greeting)?.['agentCapabilities'], 'promptCapabilities');
	return {
		image: caps?.['image'] === true,
		audio: caps?.['audio'] === true,
		embeddedContext: caps?.['embeddedContext'] === true,
	};
}

/**
 * Объявил ли агент поддержку клиентского системного промпта
 * (`agentCapabilities.sessionCapabilities.systemPrompt`).
 *
 * Схема требует объект: `{}` — поддержка режима `append`, отсутствие или `null` — нет.
 * `true` принимаем тоже: агент сказал о намерении ясно, а строгость схемы здесь ничего не защищает.
 */
export function agentSupportsSystemPrompt(greeting: JsonValue | undefined): boolean {
	const session = asObject(asObject(asObject(greeting)?.['agentCapabilities'])?.['sessionCapabilities']);
	const supported = session?.['systemPrompt'];
	return supported === true || !!asObject(supported);
}

/**
 * Объявил ли агент поддержку `session/options` (`agentCapabilities.sessionCapabilities.options`).
 *
 * Тот же флаг разрешает и начальные значения настроек в запросе создания сессии: без него
 * `configOptions` в параметрах — поле, которого агент не ждёт. Стабилизировано в ACP v1.26.0
 * (сводка 17.12.2026), путь capability тот же — сверено с текущими записями `.vibe/agents.json`
 */
export function agentSupportsSessionOptions(greeting: JsonValue | undefined): boolean {
	const options = asObject(objectAt(asObject(greeting)?.['agentCapabilities'], 'sessionCapabilities'))?.['options'];
	return options === true || !!asObject(options);
}

/** Выбор человека, который хост запомнил для агента: настройка и её значение */
export interface IAcpInitialConfigOption {
	readonly configId: string;
	readonly value: string | boolean;
}

/**
 * Начальные значения настроек в форме `InitialSessionConfigOption`
 *
 * Схема просит `type` только у булевых: у строкового значения тип `value_id` подразумевается сам.
 * Запись без идентификатора пропускается — агенту нечего с ней делать
 */
export function initialConfigOptionsOf(options: readonly IAcpInitialConfigOption[] | undefined): readonly JsonValue[] {
	const entries: JsonValue[] = [];
	for (const option of options ?? []) {
		if (!option.configId) { continue; }
		entries.push(typeof option.value === 'boolean'
			? { configId: option.configId, type: 'boolean', value: option.value }
			: { configId: option.configId, value: option.value });
	}
	return entries;
}

/** Поле `systemPrompt` запроса жизненного цикла сессии: правила проекта в режиме `append` */
const systemPromptField = (text: string | undefined): JsonValue | undefined => {
	if (!text || !text.trim()) { return undefined; }
	return { mode: 'append', content: [{ type: 'text', text }] };
};

/** Способ войти, объявленный агентом в ответе на `initialize`. */
export interface IAcpAuthMethod {
	readonly id: string;
	readonly name: string;
	readonly description: string;
}

/**
 * Способы входа из ответа на `initialize`.
 *
 * Нужны не для автоматического входа, а для честного сообщения человеку: агент, отвечающий на ход
 * «Authentication required», без этого списка не объясняет, ЧТО делать. Claude Code, например,
 * ждёт `claude /login` в терминале и метод `authenticate` не реализует вовсе.
 */
export function authMethodsOf(initializeResult: JsonValue | undefined): readonly IAcpAuthMethod[] {
	const raw = asObject(initializeResult)?.['authMethods'];
	if (!Array.isArray(raw)) { return []; }
	const methods: IAcpAuthMethod[] = [];
	for (const entry of raw) {
		const record = asObject(entry);
		const id = stringAt(record, 'id');
		if (!id) { continue; }
		methods.push({ id, name: stringAt(record, 'name') ?? id, description: stringAt(record, 'description') ?? '' });
	}
	return methods;
}

/** Состояние входа, о котором агент рассказал сам; незнакомая строка означает «неизвестно» */
export type AcpAuthState = 'authenticated' | 'unauthenticated' | 'not_required' | 'unknown';

/** Аккаунт агента: только для показа человеку, в журнал и трассу не попадает */
export interface IAcpAuthAccount {
	readonly label: string;
	readonly active?: boolean;
	readonly name?: string;
	readonly email?: string;
	readonly organization?: string;
}

/** Ответ на `auth/status` и уведомление `auth/status_update` несут один и тот же снимок */
export interface IAcpAuthStatus {
	readonly state: AcpAuthState;
	readonly accounts: readonly IAcpAuthAccount[];
}

/**
 * Объявил ли агент поддержку `auth/status` (`agentCapabilities.auth.status`).
 *
 * Схема требует объект: `{}` — поддержка, отсутствие или `null` — нет. `true` принимаем тоже:
 * агент сказал о намерении ясно, а строгость схемы здесь ничего не защищает.
 */
export function agentSupportsAuthStatus(greeting: JsonValue | undefined): boolean {
	const status = asObject(asObject(asObject(greeting)?.['agentCapabilities'])?.['auth'])?.['status'];
	return status === true || !!asObject(status);
}

/**
 * Снимок входа из ответа на `auth/status` или уведомления `auth/status_update`.
 *
 * Действовать можно только по `state`: незнакомое значение — `unknown`. Кривое поле аккаунта
 * игнорируется, запись без метки пропускается — показ важнее строгости, но выдумывать нечего.
 */
export function authStatusOf(result: JsonValue | undefined): IAcpAuthStatus {
	const record = asObject(result);
	const rawState = record?.['state'];
	const state: AcpAuthState = rawState === 'authenticated' || rawState === 'unauthenticated' || rawState === 'not_required'
		? rawState
		: 'unknown';
	const accounts: IAcpAuthAccount[] = [];
	const rawAccounts = record?.['accounts'];
	if (Array.isArray(rawAccounts)) {
		for (const entry of rawAccounts) {
			const account = asObject(entry);
			const label = stringAt(account, 'label');
			if (!label) { continue; }
			const active = account?.['active'];
			const name = stringAt(account, 'name');
			const email = stringAt(account, 'email');
			const organization = stringAt(account, 'organization');
			accounts.push({
				label,
				...(typeof active === 'boolean' ? { active } : {}),
				...(name ? { name } : {}),
				...(email ? { email } : {}),
				...(organization ? { organization } : {}),
			});
		}
	}
	return { state, accounts };
}

/**
 * Объявил ли агент поддержку `quota/status` (`agentCapabilities.quota.status`).
 *
 * Как и у auth/status, схема требует объект; `true` принимаем тоже, отсутствие и `null` — нет.
 * Точная форма снимка в сводке 08.12.2026 не приведена, поэтому разбор ниже терпим к именам полей.
 */
export function agentSupportsQuotaStatus(greeting: JsonValue | undefined): boolean {
	const status = asObject(asObject(asObject(greeting)?.['agentCapabilities'])?.['quota'])?.['status'];
	return status === true || !!asObject(status);
}

/** Один пул квоты гостя: сколько осталось и сколько всего; URL — ссылка на условия/пополнение (сводка 12.12.2026) */
export interface IAcpQuotaPool {
	readonly label: string;
	readonly remaining?: number;
	readonly limit?: number;
	readonly used?: number;
	readonly unit?: string;
	readonly resetsAt?: string;
	readonly url?: string;
}

/** Снимок остатка квот из `quota/status` и `quota/status_update` */
export interface IAcpQuotaStatus {
	readonly pools: readonly IAcpQuotaPool[];
}

/**
 * Снимок квот. Сводки называют «quota pools» и URL в них, но точных имён полей не дают;
 * поэтому принимаем `pools` (и `quotas`/`quotaPools` как близкие формы), запись без метки и
 * чисел пропускаем. Незнакомый кадр по-прежнему молча отбрасывается — `undefined` без пулов.
 */
export function quotaStatusOf(result: JsonValue | undefined): IAcpQuotaStatus | undefined {
	const record = asObject(result);
	if (!record) { return undefined; }
	const raw = Array.isArray(record['pools']) ? record['pools'] : Array.isArray(record['quotas']) ? record['quotas'] : record['quotaPools'];
	if (!Array.isArray(raw)) { return undefined; }
	const pools: IAcpQuotaPool[] = [];
	for (const entry of raw) {
		const pool = asObject(entry);
		if (!pool) { continue; }
		const label = stringAt(pool, 'label') ?? stringAt(pool, 'name') ?? stringAt(pool, 'id');
		const remaining = numberAt(pool, 'remaining');
		const limit = numberAt(pool, 'limit') ?? numberAt(pool, 'total') ?? numberAt(pool, 'size');
		const used = numberAt(pool, 'used');
		if (!label || (remaining === undefined && limit === undefined && used === undefined)) { continue; }
		const unit = stringAt(pool, 'unit');
		const resetsAt = stringAt(pool, 'resetsAt') ?? stringAt(pool, 'resetAt');
		const url = stringAt(pool, 'url');
		pools.push({
			label,
			...(remaining === undefined ? {} : { remaining }),
			...(limit === undefined ? {} : { limit }),
			...(used === undefined ? {} : { used }),
			...(unit ? { unit } : {}),
			...(resetsAt ? { resetsAt } : {}),
			...(url ? { url } : {}),
		});
	}
	return pools.length > 0 ? { pools } : undefined;
}

/** Объявил ли агент `session/fork` (`agentCapabilities.sessionCapabilities.fork`); курсор необязателен */
export function agentSupportsFork(greeting: JsonValue | undefined): boolean {
	const fork = asObject(asObject(asObject(greeting)?.['agentCapabilities'])?.['sessionCapabilities'])?.['fork'];
	return fork === true || !!asObject(fork);
}

/** Счётчики токенов гостя: имена полей — по сводкам 17.12 и 23.12.2026, точная схема недоступна */
export interface IAcpTokenCounts {
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly cacheReadTokens?: number;
	readonly cacheWriteTokens?: number;
	readonly totalTokens?: number;
}

/**
 * Снимок `token_usage` (неустойчиво в ACP v1.26.0): последний ход и накопленное.
 *
 * `usage` — счётчики кадра, `cumulativeUsage` — накопленные за сессию; оба необязательны, но
 * пустой снимок не показывается. `cumulativeUsage` числом принимаем как общий итог.
 */
export function tokenUsageOf(result: JsonValue | undefined): { readonly usage?: IAcpTokenCounts; readonly cumulative?: IAcpTokenCounts; readonly costUsd?: number; readonly costCurrency?: string } | undefined {
	const record = asObject(result);
	if (!record) { return undefined; }
	const usage = tokenCountsOf(record['usage']) ?? (record['cumulativeUsage'] === undefined ? tokenCountsOf(record as JsonValue) : undefined);
	const rawCumulative = record['cumulativeUsage'];
	const cumulative = typeof rawCumulative === 'number' && Number.isFinite(rawCumulative)
		? { totalTokens: rawCumulative }
		: tokenCountsOf(rawCumulative);
	if (!usage && !cumulative) { return undefined; }
	const cost = objectAt(record, 'cost');
	const costUsd = numberAt(cost, 'amount');
	const costCurrency = stringAt(cost, 'currency');
	return {
		...(usage ? { usage } : {}),
		...(cumulative ? { cumulative } : {}),
		...(costUsd === undefined ? {} : { costUsd }),
		...(costCurrency === undefined ? {} : { costCurrency }),
	};
}

function tokenCountsOf(raw: JsonValue | undefined): IAcpTokenCounts | undefined {
	const record = asObject(raw);
	if (!record) { return undefined; }
	const inputTokens = numberAt(record, 'inputTokens');
	const outputTokens = numberAt(record, 'outputTokens');
	const cacheReadTokens = numberAt(record, 'cacheReadTokens');
	const cacheWriteTokens = numberAt(record, 'cacheWriteTokens');
	const totalTokens = numberAt(record, 'totalTokens');
	if (inputTokens === undefined && outputTokens === undefined && cacheReadTokens === undefined && cacheWriteTokens === undefined && totalTokens === undefined) { return undefined; }
	return {
		...(inputTokens === undefined ? {} : { inputTokens }),
		...(outputTokens === undefined ? {} : { outputTokens }),
		...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
		...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
		...(totalTokens === undefined ? {} : { totalTokens }),
	};
}

/**
 * Параметры `session/new`. Путь обязан быть абсолютным — это требование спецификации.
 *
 * Пустой список, а не отсутствие поля: спецификация объявляет `mcpServers` обязательным, и агент
 * вправе отказать в создании сессии, не найдя его. Непустой список — это КОНФИГУРАЦИИ серверов, к
 * которым гость подключается сам (правила отбора — `acpMcpExport.ts`).
 */
export const newSessionParams = (
	cwd: string,
	mcpServers: readonly JsonValue[] = [],
	systemPrompt?: string,
	initialConfigOptions?: readonly JsonValue[],
): JsonValue => {
	const prompt = systemPromptField(systemPrompt);
	return {
		cwd,
		mcpServers: [...mcpServers],
		// Поле уходит только когда агент объявил возможность — решает вызывающий
		...(prompt === undefined ? {} : { systemPrompt: prompt }),
		// Настройки, выбранные человеком в прошлый раз: сессия начинается с них, а не с чужих умолчаний
		...configOptionsField(initialConfigOptions),
	};
};

/**
 * How a session whose agent process died can come back, strongest first.
 *
 * - `resume` — the same session, and the agent does not replay the history: the transcript the person
 *   sees is already ours, so nothing is duplicated.
 * - `load` — the same session, but the agent replays the whole conversation before answering; the
 *   host has to swallow the replay, or the feed and the journal would show everything twice.
 * - `new` — a fresh session: the agent does not remember what was said, and the person must be told.
 */
export type AcpReconnectMode = 'resume' | 'load' | 'new';

/**
 * The ways back this agent declared in its `initialize` answer, strongest first; `new` always ends
 * the list. `session/resume` is declared by the presence of `agentCapabilities.sessionCapabilities.resume`
 * (an object), `session/load` by `agentCapabilities.loadSession === true`. Calling either without the
 * declaration is forbidden by the spec.
 */
export function reconnectModesOf(greeting: JsonValue | undefined): readonly AcpReconnectMode[] {
	const caps = asObject(asObject(greeting)?.['agentCapabilities']);
	const modes: AcpReconnectMode[] = [];
	// The schema makes `resume` an object; an agent sending `true` has declared it just the same.
	const resume = asObject(caps?.['sessionCapabilities'])?.['resume'];
	if (resume === true || asObject(resume)) {
		modes.push('resume');
	}
	if (caps?.['loadSession'] === true) {
		modes.push('load');
	}
	modes.push('new');
	return modes;
}

/**
 * Whether the agent declared `session/close` (`agentCapabilities.sessionCapabilities.close`)
 * Without it a session is ended by ending the process; calling an undeclared method is forbidden by the spec
 */
export function agentSupportsClose(greeting: JsonValue | undefined): boolean {
	const close = asObject(objectAt(asObject(greeting)?.['agentCapabilities'], 'sessionCapabilities'))?.['close'];
	return close === true || !!asObject(close);
}

/** One value of a select option; `group` names the group it came in, when the agent grouped them */
export interface IAcpConfigChoice {
	readonly value: string;
	readonly name: string;
	readonly description?: string;
	readonly group?: string;
}

/**
 * A setting of a guest session the agent exposes: its model, its mode, how hard it thinks
 * `category` is only a hint for placement; the option is identified by `id` alone
 */
export type IAcpConfigOption = {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	readonly category?: string;
} & (
		| { readonly type: 'select'; readonly currentValue: string; readonly choices: readonly IAcpConfigChoice[] }
		| { readonly type: 'boolean'; readonly currentValue: boolean }
	);

/**
 * The session's settings from a response or an update carrying `configOptions`; `undefined` when the field is absent
 * An option of an unknown type, or one whose current value does not match its type, is skipped: a control that
 * cannot show the agent's state would show a false one
 */
export function configOptionsOf(source: JsonValue | undefined): readonly IAcpConfigOption[] | undefined {
	const raw = asObject(source)?.['configOptions'];
	if (!Array.isArray(raw)) { return undefined; }
	const options: IAcpConfigOption[] = [];
	for (const entry of raw) {
		const record = asObject(entry);
		const id = stringAt(record, 'id');
		if (!record || !id) { continue; }
		const base = {
			id,
			name: stringAt(record, 'name') ?? id,
			...(stringAt(record, 'description') ? { description: stringAt(record, 'description') } : {}),
			...(stringAt(record, 'category') ? { category: stringAt(record, 'category') } : {}),
		};
		const current = record['currentValue'];
		if (record['type'] === 'boolean' && typeof current === 'boolean') {
			options.push({ ...base, type: 'boolean', currentValue: current });
		} else if (record['type'] === 'select' && typeof current === 'string') {
			options.push({ ...base, type: 'select', currentValue: current, choices: configChoicesOf(record['options']) });
		}
	}
	return options;
}

/** Values of a select, flat or in groups; the group's name rides on each of its values */
function configChoicesOf(raw: JsonValue | undefined): readonly IAcpConfigChoice[] {
	if (!Array.isArray(raw)) { return []; }
	const choices: IAcpConfigChoice[] = [];
	const push = (entry: JsonValue, group?: string) => {
		const record = asObject(entry);
		const value = stringAt(record, 'value');
		if (!value) { return; }
		const description = stringAt(record, 'description');
		choices.push({ value, name: stringAt(record, 'name') ?? value, ...(description ? { description } : {}), ...(group ? { group } : {}) });
	};
	for (const entry of raw) {
		const record = asObject(entry);
		const nested = record?.['options'];
		if (Array.isArray(nested)) {
			const group = stringAt(record, 'name') ?? stringAt(record, 'group');
			nested.forEach(inner => push(inner, group));
		} else {
			push(entry);
		}
	}
	return choices;
}

/** Params of `session/set_config_option`; a boolean says its type, as the spec asks */
export function setConfigOptionParams(sessionId: string, configId: string, value: string | boolean): JsonValue {
	return typeof value === 'boolean'
		? { sessionId, configId, type: 'boolean', value }
		: { sessionId, configId, value };
}

/** Params of `session/resume` and `session/load`: the same shape, the session to come back to. */
export const returnToSessionParams = (
	sessionId: string,
	cwd: string,
	mcpServers: readonly JsonValue[] = [],
	systemPrompt?: string,
	initialConfigOptions?: readonly JsonValue[],
): JsonValue => {
	const prompt = systemPromptField(systemPrompt);
	return {
		sessionId,
		cwd,
		mcpServers: [...mcpServers],
		// Возвращаясь в сессию, шлём то же, что при создании: иначе агент может потерять правила
		...(prompt === undefined ? {} : { systemPrompt: prompt }),
		...configOptionsField(initialConfigOptions),
	};
};

/**
 * Поле начальных настроек: пустой список агенту не нужен, а `null` и отсутствие для него равны
 *
 * Объявление функции, а не `const`: `newSessionParams` выше ссылается на неё при вызове, и порядок
 * строк в файле не должен решать, будет ли она к этому моменту определена
 */
function configOptionsField(initialConfigOptions: readonly JsonValue[] | undefined): { configOptions?: JsonValue[] } {
	return initialConfigOptions && initialConfigOptions.length > 0 ? { configOptions: [...initialConfigOptions] } : {};
}

/**
 * A block of a prompt, as the spec shapes it
 * `text` and `resource_link` go to every agent; `resource` only when the agent declared `embeddedContext`,
 * `image` only with `image` (see `IAcpPromptCapabilities`)
 */
export type AcpContentBlock =
	| { readonly type: 'text'; readonly text: string }
	| { readonly type: 'resource_link'; readonly uri: string; readonly name: string }
	| { readonly type: 'resource'; readonly resource: { readonly uri: string; readonly text: string } }
	| { readonly type: 'image'; readonly data: string; readonly mimeType: string };

/** Параметры `session/prompt`: сообщение пользователя блоками содержимого. */
export const promptParams = (sessionId: string, blocks: readonly AcpContentBlock[]): JsonValue => ({
	sessionId,
	prompt: blocks.map(block => block as unknown as JsonValue),
});

/**
 * Почему агент остановился.
 *
 * Значения приходят от агента как строки; неизвестное не приводится к «завершено» — иначе
 * прерванный ход выглядел бы успешным.
 */
export type AcpStopReason = 'completed' | 'cancelled' | 'refusal' | 'max_turns' | 'max_tokens' | 'unknown';

export function stopReasonOf(raw: unknown): AcpStopReason {
	const value = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
	switch (value) {
		case 'completed':
		case 'end_turn':
			return 'completed';
		case 'cancelled':
		case 'canceled':
			return 'cancelled';
		case 'refusal':
			return 'refusal';
		case 'max_turn_requests':
		case 'reached_max_turns':
		case 'max_turns':
			return 'max_turns';
		case 'max_tokens':
			return 'max_tokens';
		default:
			return 'unknown';
	}
}

/** Правка файла так, как её показывает агент: до и после, без применения. */
export interface IAcpDiff {
	readonly path: string;
	readonly oldText: string;
	readonly newText: string;
}

/** Стадия вызова инструмента. Неизвестное не выдаётся за завершённое. */
/**
 * Стадия вызова инструмента.
 *
 * `cancelled` объявлен в схеме v2 и прислать его вправе любой агент — без ветки он сворачивался
 * в «неизвестно», то есть отменённое выглядело как «непонятно, чем кончилось».
 */
export type AcpToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled' | 'unknown';

/** A call that has not ended: `unknown` counts, because an agent that sent no recognizable stage has not said it ended either */
export function isToolOpen(status: AcpToolStatus): boolean {
	return status !== 'completed' && status !== 'failed' && status !== 'cancelled';
}

/**
 * Что приехало в `session/update`.
 *
 * Разбор шире, чем «взять текст», по факту живого прогона: Claude Code клиентскую файловую
 * систему не вызывает — правит сам, а нам присылает вызов инструмента с готовым диффом. Значит
 * единственный достоверный источник знания о правке — эти кадры, и терять их нельзя.
 */
export type AcpUpdate =
	/** Кусок ответа или размышления агента. */
	| { readonly kind: 'text'; readonly text: string; readonly thought: boolean }
	/** Вызов инструмента: чем занят агент и что именно меняет. */
	| { readonly kind: 'tool'; readonly toolCallId: string; readonly title: string; readonly name: string; readonly toolKind: string; readonly status: AcpToolStatus; readonly paths: readonly string[]; readonly diffs: readonly IAcpDiff[]; readonly output: string; readonly exitCode?: number }
	/** Расход контекста и денег за ход: `costUsd` — сумма в единицах `costCurrency` */
	| { readonly kind: 'usage'; readonly used: number; readonly size: number; readonly costUsd?: number; readonly costCurrency?: string; readonly origin?: string }
	/** The agent changed the session's settings itself: the full list, as in a response */
	| { readonly kind: 'config'; readonly options: readonly IAcpConfigOption[] }
	/** The agent's own slash commands: the whole list, replacing the previous one */
	| { readonly kind: 'commands'; readonly commands: readonly IAcpCommand[] }
	/**
	 * Живое уведомление агента вне истории диалога (стабильно в ACP v1.25+): остановка задачи,
	 * смена режима, сбой. Показывается отдельной строкой с тяжестью; `other` — значение вне
	 * известных трёх, зарезервированное схемой, показывается нейтрально
	 */
	| { readonly kind: 'notice'; readonly severity: AcpNoticeSeverity; readonly title: string; readonly description?: string }
	/**
	 * Сущность «сжатие контекста»: открытие, patch-поля и завершение. `summary`/`error` со
	 * смыслом «поле прислано» — заменяют накопленное (пустая строка стирает); отсутствие поля —
	 * «не менять». Кадры одного `compactionId` сходятся в одну запись журнала
	 */
	| { readonly kind: 'compaction'; readonly compactionId: string; readonly status: AcpCompactionStatus; readonly summary?: string; readonly error?: string }
	/** Кусок сводки сжатия, дописываемый к сущности; первый увиденный id создаёт её в работе */
	| { readonly kind: 'compactionChunk'; readonly compactionId: string; readonly text: string }
	/** Подсказки следующего промпта (v1.32): список заменяет прежний, пустой снимает его */
	| { readonly kind: 'suggestions'; readonly suggestions: readonly IAcpPromptSuggestion[] }
	/** Гость объявил дочернюю сессию (v1.31): в ленте это строка, а не молчание */
	| { readonly kind: 'subagent'; readonly sessionId: string; readonly title?: string; readonly description?: string }
	/** Расход токенов гостя (v1.26, неустойчиво): usage — за ход, cumulative — за сессию */
	| { readonly kind: 'tokens'; readonly usage?: IAcpTokenCounts; readonly cumulative?: IAcpTokenCounts; readonly costUsd?: number; readonly costCurrency?: string }
	/** Откат сессии (v1.26, v2): кадр несёт «было → стало», если агент его прислал */
	| { readonly kind: 'rewind'; readonly diffs: readonly IAcpDiff[] };

/**
 * Подсказка промпта: то, что человек, возможно, отправит следующим
 *
 * `prompt` хранится блоками, как их примет `session/prompt`: принятую подсказку можно отправить без
 * переделки. `text` — то, что встаёт в поле ввода, и только он есть у нас на поверхности
 */
export interface IAcpPromptSuggestion {
	readonly prompt: readonly AcpContentBlock[];
	readonly text: string;
}

/**
 * Подсказки из кадра
 *
 * Подсказка с блоком, которого мы не объявляли, отбрасывается целиком: выброшенный блок меняет
 * смысл промпта, и показать остальное значило бы предложить человеку не то, что сказал агент
 */
function promptSuggestionsOf(raw: JsonValue | undefined): readonly IAcpPromptSuggestion[] {
	if (!Array.isArray(raw)) { return []; }
	const suggestions: IAcpPromptSuggestion[] = [];
	for (const entry of raw) {
		const blocks = asObject(entry)?.['prompt'];
		if (!Array.isArray(blocks) || blocks.length === 0) { continue; }
		const prompt: AcpContentBlock[] = [];
		const parts: string[] = [];
		let usable = true;
		for (const block of blocks) {
			const record = asObject(block);
			if (record?.['type'] === 'text') {
				const text = stringAt(record, 'text');
				if (text === undefined) { usable = false; break; }
				prompt.push({ type: 'text', text });
				parts.push(text);
			} else if (record?.['type'] === 'resource_link') {
				const uri = stringAt(record, 'uri');
				const name = stringAt(record, 'name');
				if (!uri || !name) { usable = false; break; }
				prompt.push({ type: 'resource_link', uri, name });
				parts.push(name);
			} else {
				usable = false;
				break;
			}
		}
		const text = parts.join(' ').trim();
		if (!usable || !text) { continue; }
		suggestions.push({ prompt, text });
	}
	return suggestions;
}

/**
 * Дочерние сессии, на которые ссылается вызов инструмента: у блока содержимого `type: "session"`
 * Ссылка ничего не открывает и не запускает — по ней в ленте видно, что вызов работает с ребёнком
 */
export function sessionRefsOf(update: JsonValue | undefined): readonly string[] {
	const content = asObject(update)?.['content'];
	if (!Array.isArray(content)) { return []; }
	const found: string[] = [];
	for (const entry of content) {
		const record = asObject(entry);
		if (record?.['type'] !== 'session') { continue; }
		const sessionId = stringAt(record, 'sessionId');
		if (sessionId) { found.push(sessionId); }
	}
	return [...new Set(found)];
}

/**
 * Тяжесть notice. Схема (ACP v1.26.0, `NoticeSeverity`) называет info/warning/error и оставляет
 * прочие строки «для будущих тяжестей»: неизвестное не притворяется info, но и кадр не роняется
 */
export type AcpNoticeSeverity = 'info' | 'warning' | 'error' | 'other';

export function noticeSeverityOf(raw: JsonValue | undefined): AcpNoticeSeverity {
	return raw === 'info' || raw === 'warning' || raw === 'error' ? raw : 'other';
}

/**
 * Стадия сжатия контекста. Схема (`CompactionStatus`) называет четыре значения; `unknown` — всё
 * прочее, то есть «не сказано, чем кончилось», и терминальным не считается
 */
export type AcpCompactionStatus = 'in_progress' | 'completed' | 'failed' | 'cancelled' | 'unknown';

export function compactionStatusOf(raw: JsonValue | undefined): AcpCompactionStatus {
	switch (raw) {
		case 'in_progress': return 'in_progress';
		case 'completed': return 'completed';
		case 'failed': return 'failed';
		case 'cancelled': return 'cancelled';
		default: return 'unknown';
	}
}

/** Сжатие закончилось — успехом или нет */
export function isCompactionSettled(status: AcpCompactionStatus): boolean {
	return status === 'completed' || status === 'failed' || status === 'cancelled';
}

/** Разбор уведомления `session/update`. `undefined` — кадр, который нам нечего показать. */
export function parseSessionUpdate(params: JsonValue | undefined): AcpUpdate | undefined {
	const update = objectAt(params, 'update');
	if (!update) { return undefined; }
	// Дискриминатор в спецификации в snake_case, в отличие от остальных полей.
	const kind = update['sessionUpdate'];

	if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
		const text = stringAt(objectAt(update, 'content'), 'text');
		return text ? { kind: 'text', text, thought: kind === 'agent_thought_chunk' } : undefined;
	}

	if (kind === 'tool_call' || kind === 'tool_call_update') {
		const toolCallId = stringAt(update, 'toolCallId');
		if (!toolCallId) { return undefined; }
		const facts = toolCallFacts(update);
		return {
			kind: 'tool',
			toolCallId,
			title: facts.title,
			name: facts.name,
			toolKind: facts.toolKind,
			status: toolStatusOf(update['status']),
			paths: facts.paths,
			diffs: facts.diffs,
			output: toolOutputOf(update),
			...exitCodeOf(update),
		};
	}

	if (kind === 'config_option_update') {
		const options = configOptionsOf(update);
		return options ? { kind: 'config', options } : undefined;
	}

	if (kind === 'available_commands_update') {
		return { kind: 'commands', commands: commandsOf(update['availableCommands']) };
	}

	if (kind === 'usage_update') {
		const used = numberAt(update, 'used');
		const size = numberAt(update, 'size');
		if (used === undefined || size === undefined) { return undefined; }
		const cost = objectAt(update, 'cost');
		// `amount` и `currency` неразделимы по схеме: без единицы сумма ничего не значит
		const costUsd = numberAt(cost, 'amount');
		const costCurrency = stringAt(cost, 'currency');
		const rawOrigin = objectAt(update, '_meta')?.['_claude/origin'];
		const origin = typeof rawOrigin === 'string' ? rawOrigin : stringAt(asObject(rawOrigin), 'kind');
		return {
			kind: 'usage',
			used,
			size,
			...(costUsd === undefined ? {} : { costUsd }),
			...(costCurrency === undefined ? {} : { costCurrency }),
			...(origin === undefined ? {} : { origin }),
		};
	}

	if (kind === 'notice') {
		const title = stringAt(update, 'title');
		// Оба поля обязательны по схеме (`Notice`): без заголовка или тяжести показывать нечего
		const severity = update['severity'];
		if (!title || typeof severity !== 'string' || !severity) { return undefined; }
		// В схеме description необязателен и null равен отсутствию
		const description = stringAt(update, 'description');
		return { kind: 'notice', severity: noticeSeverityOf(severity), title, ...(description ? { description } : {}) };
	}

	if (kind === 'compaction_update') {
		const compactionId = stringAt(update, 'compactionId');
		if (!compactionId) { return undefined; }
		return { kind: 'compaction', compactionId, status: compactionStatusOf(update['status']), ...compactionPatchOf(update) };
	}

	if (kind === 'compaction_summary_chunk') {
		const compactionId = stringAt(update, 'compactionId');
		const text = stringAt(objectAt(update, 'content'), 'text');
		if (!compactionId || !text) { return undefined; }
		return { kind: 'compactionChunk', compactionId, text };
	}

	if (kind === 'prompt_suggestions_update') {
		return { kind: 'suggestions', suggestions: promptSuggestionsOf(update['suggestions']) };
	}

	if (kind === 'subagent_update') {
		const sessionId = stringAt(update, 'sessionId');
		if (!sessionId) { return undefined; }
		const title = stringAt(update, 'title');
		const description = stringAt(update, 'description');
		return { kind: 'subagent', sessionId, ...(title === undefined ? {} : { title }), ...(description === undefined ? {} : { description }) };
	}

	if (kind === 'token_usage') {
		const parsed = tokenUsageOf(update);
		return parsed ? { kind: 'tokens', ...parsed } : undefined;
	}

	if (kind === 'session_rewound') {
		// Курсор и id сессии — служебные для агента; показываем только правки «было → стало»
		const diffs = [...diffsOf(update['content']), ...diffsListOf(update['diffs'])];
		return { kind: 'rewind', diffs };
	}

	return undefined;
}

/**
 * Patch-поля `compaction_update`: отсутствие поля значит «не менять», null и пустой список —
 * «очистить», конкретное значение — «заменить». `summary` — список контент-блоков; читаем
 * текстовые, остальные (картинки в сводке) пропускаем: показывать их нечем, терять текст
 * из-за них — глупо
 */
function compactionPatchOf(update: Record<string, JsonValue>): { readonly summary?: string; readonly error?: string } {
	const patch: { summary?: string; error?: string } = {};
	if ('summary' in update) {
		const raw = update['summary'];
		if (raw === null) {
			patch.summary = '';
		} else if (Array.isArray(raw)) {
			const parts: string[] = [];
			for (const entry of raw) {
				const text = stringAt(asObject(entry), 'text');
				if (text) { parts.push(text); }
			}
			patch.summary = parts.join('\n');
		}
	}
	if ('error' in update) {
		const error = update['error'];
		if (typeof error === 'string') { patch.error = error; }
	}
	return patch;
}

/**
 * An agent's own slash command, announced with `available_commands_update`
 * It runs by being the prompt's text: `/name arguments`
 */
export interface IAcpCommand {
	/** Without the slash */
	readonly name: string;
	readonly description: string;
	/** What to type after the command, when the agent says */
	readonly hint?: string;
}

/** The commands of an update; an entry without a name is skipped, not the whole list */
function commandsOf(raw: JsonValue | undefined): readonly IAcpCommand[] {
	if (!Array.isArray(raw)) { return []; }
	const commands: IAcpCommand[] = [];
	for (const entry of raw) {
		const record = asObject(entry);
		const name = stringAt(record, 'name')?.trim().replace(/^\//, '');
		if (!record || !name) { continue; }
		const hint = stringAt(objectAt(record, 'input'), 'hint');
		commands.push({ name, description: stringAt(record, 'description') ?? '', ...(hint ? { hint } : {}) });
	}
	return commands;
}

/**
 * The agent command a task runs, or `undefined` when it is not one
 * Only a whole first word counts: `/reviewed it` is a sentence, not `/review`
 */
export function agentCommandOf(text: string, commands: readonly IAcpCommand[]): IAcpCommand | undefined {
	const word = text.trim().split(/\s/, 1)[0];
	return commands.find(command => `/${command.name}` === word);
}

/** The id of the request the agent withdrew with `$/cancel_request`; `undefined` when the notification names none */
export function cancelledRequestIdOf(params: JsonValue | undefined): number | string | undefined {
	const id = asObject(params)?.['requestId'];
	return typeof id === 'number' || (typeof id === 'string' && id) ? id : undefined;
}

/** How much of a call's output is kept: more would swell the log of a session with one `cat` of a large file */
export const ACP_TOOL_OUTPUT_MAX_CHARS = 20_000;

/**
 * What a call printed or returned
 * A command's output comes in `_meta.terminal_output` (the client asked for it in `initialize`); an agent that does not
 * know the marker writes it as a text block of the call's `content` instead
 * The end of a command's output says how it ended, so a cut keeps the end; a text result keeps its beginning
 */
export function toolOutputOf(update: Record<string, JsonValue>): string {
	const terminal = stringAt(objectAt(objectAt(update, '_meta'), 'terminal_output'), 'data');
	if (terminal) {
		return terminal.length > ACP_TOOL_OUTPUT_MAX_CHARS ? `…${terminal.slice(-ACP_TOOL_OUTPUT_MAX_CHARS)}` : terminal;
	}
	const content = update['content'];
	if (!Array.isArray(content)) { return ''; }
	const parts: string[] = [];
	for (const entry of content) {
		const record = asObject(entry);
		if (record?.['type'] !== 'content') { continue; }
		const text = stringAt(objectAt(record, 'content'), 'text');
		if (text) { parts.push(text); }
	}
	const text = parts.join('\n');
	return text.length > ACP_TOOL_OUTPUT_MAX_CHARS ? `${text.slice(0, ACP_TOOL_OUTPUT_MAX_CHARS)}…` : text;
}

/** The exit code of a command, from `_meta.terminal_exit`; absent when the call was not a command or has not ended */
function exitCodeOf(update: Record<string, JsonValue>): { readonly exitCode?: number } {
	const code = numberAt(objectAt(objectAt(update, '_meta'), 'terminal_exit'), 'exit_code');
	return code === undefined ? {} : { exitCode: code };
}

function toolStatusOf(raw: JsonValue | undefined): AcpToolStatus {
	switch (typeof raw === 'string' ? raw : '') {
		case 'pending': return 'pending';
		case 'in_progress': return 'in_progress';
		case 'completed': return 'completed';
		case 'failed': return 'failed';
		case 'cancelled': return 'cancelled';
		default: return 'unknown';
	}
}

/**
 * Факты о вызове инструмента: чем занят агент и чего это касается.
 *
 * Одна и та же форма приходит дважды — уведомлением `tool_call` и внутри
 * `session/request_permission`. Разбор общий: иначе вопрос человеку и журнал правок однажды
 * разойдутся в том, какой файл меняется.
 */
export function toolCallFacts(toolCall: JsonValue | undefined): { readonly title: string; readonly name: string; readonly toolKind: string; readonly command: string; readonly paths: readonly string[]; readonly diffs: readonly IAcpDiff[] } {
	const record = asObject(toolCall) ?? {};
	return {
		title: stringAt(record, 'title') ?? '',
		// Программное имя инструмента (`read_file`): стабилизировано в ACP v1 17.09.2026, поле
		// необязательное. В обновлении вызова пусто означает «не менять», а не «стереть», поэтому
		// склейка карточки ниже пустое имя игнорирует.
		name: stringAt(record, 'name') ?? '',
		toolKind: stringAt(record, 'kind') ?? '',
		// The command line of a shell call as the agent passed it to its tool; the title is free text and may only describe it
		command: stringAt(asObject(record['rawInput']), 'command') ?? '',
		paths: pathsOf(record),
		diffs: diffsOf(record['content']),
	};
}

/**
 * Файлы, которых касается вызов.
 *
 * Берутся и из `locations`, и из путей диффов, и из аргументов инструмента: живой агент шлёт
 * кадры, где заполнено только одно из трёх, а пропущенный путь означает не снятый чекпоинт.
 */
function pathsOf(update: Record<string, JsonValue>): readonly string[] {
	const found: string[] = [];
	const locations = update['locations'];
	if (Array.isArray(locations)) {
		for (const location of locations) {
			const path = stringAt(asObject(location), 'path');
			if (path) { found.push(path); }
		}
	}
	for (const diff of diffsOf(update['content'])) {
		found.push(diff.path);
	}
	const filePath = stringAt(asObject(update['rawInput']), 'file_path');
	if (filePath) { found.push(filePath); }
	return [...new Set(found)];
}

function diffsOf(content: JsonValue | undefined): readonly IAcpDiff[] {
	if (!Array.isArray(content)) { return []; }
	const diffs: IAcpDiff[] = [];
	for (const entry of content) {
		const record = asObject(entry);
		if (!record || record['type'] !== 'diff') { continue; }
		const path = stringAt(record, 'path');
		if (!path) { continue; }
		// Пустая строка — законное содержимое: так выглядит создание файла и удаление текста.
		diffs.push({ path, oldText: textOrEmpty(record['oldText']), newText: textOrEmpty(record['newText']) });
	}
	return diffs;
}

/** Список правок из поля `diffs`: элемент без `type` тоже правка, если назван путь (сводка 23.12.2026) */
function diffsListOf(raw: JsonValue | undefined): readonly IAcpDiff[] {
	if (!Array.isArray(raw)) { return []; }
	const diffs: IAcpDiff[] = [];
	for (const entry of raw) {
		const record = asObject(entry);
		if (!record) { continue; }
		const path = stringAt(record, 'path');
		if (!path) { continue; }
		diffs.push({ path, oldText: textOrEmpty(record['oldText']), newText: textOrEmpty(record['newText']) });
	}
	return diffs;
}

const textOrEmpty = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');

const asObject = (value: JsonValue | undefined): Record<string, JsonValue> | undefined =>
	value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, JsonValue>) : undefined;

const objectAt = (source: JsonValue | undefined, key: string): Record<string, JsonValue> | undefined =>
	asObject(asObject(source)?.[key]);

const stringAt = (source: Record<string, JsonValue> | undefined, key: string): string | undefined => {
	const value = source?.[key];
	return typeof value === 'string' && value ? value : undefined;
};

const numberAt = (source: Record<string, JsonValue> | undefined, key: string): number | undefined => {
	const value = source?.[key];
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};
