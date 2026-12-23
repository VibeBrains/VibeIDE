/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Разбор настроек прокси и TLS для диагностической команды.
 *
 * Канал LLM строит свой диспетчер только по `vibeide.llm.proxy.url` и доверяет встроенному
 * набору CA плюс системному хранилищу. Переменные окружения HTTP_PROXY/HTTPS_PROXY/ALL_PROXY
 * наследуются процессом, но в этот диспетчер не передаются; `http.proxy` относится к сетевому
 * слою ядра. Диагностика честно показывает и то, что влияет, и то, что лишь унаследовано.
 */

export interface ProxyTlsInheritedEnv {
	readonly httpProxy?: string;
	readonly httpsProxy?: string;
	readonly allProxy?: string;
	readonly noProxy?: string;
	readonly nodeTlsRejectUnauthorized?: string;
	readonly nodeExtraCaCerts?: string;
	readonly sslCertFile?: string;
	readonly sslCertDir?: string;
	/** Только TLS-флаги из NODE_OPTIONS: остальные аргументы процесса диагностике не нужны */
	readonly nodeOptionsTlsFlags?: readonly string[];
}

export interface ProxyTlsSettings {
	readonly llmProxyUrl?: string;
	readonly telegramProxyUrl?: string;
	readonly httpProxy?: string;
}

export interface ProxyTlsDispatcherSnapshot {
	readonly id: number;
	readonly ageMs: number;
	readonly initialized: boolean;
	/** Активный прокси диспетчера LLM без учётных данных; undefined — напрямую */
	readonly proxy?: string;
}

export interface ProxyTlsMainSnapshot {
	readonly env: ProxyTlsInheritedEnv;
	readonly bundledCaCount: number;
	readonly systemCaCount: number;
	readonly dispatcher: ProxyTlsDispatcherSnapshot;
	readonly tlsMinVersionConfigured: boolean;
	readonly tlsRejectUnauthorizedConfigured: boolean;
	readonly nodeVersion: string;
}

export interface ProxyTlsProbeResult {
	readonly targetUrl: string;
	readonly ok: boolean;
	readonly status?: number;
	readonly error?: string;
	readonly elapsedMs: number;
}

/** Запрос проверки соединения через главный процесс */
export interface ProxyTlsProbeRequest {
	readonly targetUrl: string;
	/** Прокси из `vibeide.llm.proxy.url`; пусто — напрямую */
	readonly proxyUrl?: string;
}

export interface ProxyTlsReportInput {
	readonly settings: ProxyTlsSettings;
	readonly main: ProxyTlsMainSnapshot | undefined;
	readonly mainError?: string;
	readonly probe: ProxyTlsProbeResult | undefined;
	readonly probeError?: string;
}

const ENV_NAMES: readonly (readonly [keyof Omit<ProxyTlsInheritedEnv, 'nodeOptionsTlsFlags'>, readonly string[]])[] = [
	['httpProxy', ['HTTP_PROXY', 'http_proxy']],
	['httpsProxy', ['HTTPS_PROXY', 'https_proxy']],
	['allProxy', ['ALL_PROXY', 'all_proxy']],
	['noProxy', ['NO_PROXY', 'no_proxy']],
	['nodeTlsRejectUnauthorized', ['NODE_TLS_REJECT_UNAUTHORIZED']],
	['nodeExtraCaCerts', ['NODE_EXTRA_CA_CERTS']],
	['sslCertFile', ['SSL_CERT_FILE']],
	['sslCertDir', ['SSL_CERT_DIR']],
];

/** Флаги TLS/CA в NODE_OPTIONS, которые меняют проверку сертификата */
export function tlsFlagsInNodeOptions(nodeOptions: string | undefined): readonly string[] {
	if (!nodeOptions) {
		return [];
	}
	const flags: string[] = [];
	for (const token of nodeOptions.split(/\s+/)) {
		if (/^--tls-(min|max)-v\d+(\.\d+)?$/.test(token)
			|| token === '--use-openssl-ca'
			|| token === '--use-bundled-ca'
			|| token.startsWith('--openssl-config=')) {
			flags.push(token);
		}
	}
	return flags;
}

/** Наследованное окружение прокси/TLS. Имена переменных читаются без учёта регистра. */
export function readInheritedProxyTlsEnv(env: Readonly<Record<string, string | undefined>>): ProxyTlsInheritedEnv {
	const out: Record<string, unknown> = {};
	for (const [field, names] of ENV_NAMES) {
		for (const name of names) {
			const value = env[name];
			if (value !== undefined && value !== '') {
				out[field] = value;
				break;
			}
		}
	}
	const flags = tlsFlagsInNodeOptions(env['NODE_OPTIONS']);
	if (flags.length > 0) {
		out['nodeOptionsTlsFlags'] = flags;
	}
	return out as ProxyTlsInheritedEnv;
}

/** URL прокси без логина и пароля. Неразобранная строка целиком скрывается: в ней могут быть секреты. */
export function redactProxyForDisplay(raw: string | undefined): string | undefined {
	const trimmed = raw?.trim();
	if (!trimmed) {
		return undefined;
	}
	try {
		const url = new URL(trimmed);
		if (url.username || url.password) {
			url.username = '';
			url.password = '';
		}
		const href = url.href;
		// URL для http/https дописывает «/» к адресу без пути — в отчёте сохраняем исходный вид
		const bareAuthority = /^[^:]+:\/\/[^/?#]+$/.test(trimmed);
		return bareAuthority && href.endsWith('/') ? href.slice(0, -1) : href;
	} catch {
		return '(некорректный URL)';
	}
}

function shown(value: string | undefined): string {
	return value && value.trim() ? `\`${value}\`` : 'не задано';
}

function shownProxy(value: string | undefined): string {
	return shown(redactProxyForDisplay(value));
}

function renderInheritedEnv(env: ProxyTlsInheritedEnv): string[] {
	const lines = [
		'## Наследованное окружение процесса',
		'',
		`- \`HTTP_PROXY\`: ${shownProxy(env.httpProxy)}`,
		`- \`HTTPS_PROXY\`: ${shownProxy(env.httpsProxy)}`,
		`- \`ALL_PROXY\`: ${shownProxy(env.allProxy)}`,
		`- \`NO_PROXY\`: ${shown(env.noProxy)}`,
		`- \`NODE_TLS_REJECT_UNAUTHORIZED\`: ${shown(env.nodeTlsRejectUnauthorized)}`,
		`- \`NODE_EXTRA_CA_CERTS\`: ${shown(env.nodeExtraCaCerts)}`,
		`- \`SSL_CERT_FILE\`: ${shown(env.sslCertFile)}`,
		`- \`SSL_CERT_DIR\`: ${shown(env.sslCertDir)}`,
		`- TLS-флаги в \`NODE_OPTIONS\`: ${env.nodeOptionsTlsFlags && env.nodeOptionsTlsFlags.length > 0 ? env.nodeOptionsTlsFlags.map(flag => `\`${flag}\``).join(', ') : 'нет'}`,
	];
	if (env.nodeTlsRejectUnauthorized === '0') {
		lines.push('');
		lines.push('> ⚠ `NODE_TLS_REJECT_UNAUTHORIZED=0` отключает проверку сертификата TLS для всего процесса — это небезопасно, уберите переменную.');
	}
	if (env.httpProxy || env.httpsProxy || env.allProxy) {
		lines.push('');
		lines.push('Переменные `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` наследуются процессом, но диспетчер LLM берёт прокси только из `vibeide.llm.proxy.url` и эти переменные не использует.');
	}
	return lines;
}

export function renderProxyTlsDiagnostics(input: ProxyTlsReportInput): string {
	const lines: string[] = [
		'# VibeIDE — прокси и TLS',
		'',
		'## Настройки VibeIDE',
		'',
		`- \`vibeide.llm.proxy.url\`: ${shownProxy(input.settings.llmProxyUrl)} (прокси всего трафика LLM; пусто — напрямую)`,
		`- \`vibeide.telegram.proxy.url\`: ${shownProxy(input.settings.telegramProxyUrl)} (только Telegram-мост)`,
		`- \`http.proxy\`: ${shownProxy(input.settings.httpProxy)} (сетевой слой ядра VS Code; на канал LLM не влияет)`,
		'',
	];
	if (input.main) {
		const main = input.main;
		lines.push(
			'## Главный процесс',
			'',
			`- Node: \`${main.nodeVersion}\``,
			`- Встроенный набор CA: **${main.bundledCaCount}**, системное хранилище CA: **${main.systemCaCount}**`,
			`- Диспетчер LLM: пул #${main.dispatcher.id}, возраст ${Math.round(main.dispatcher.ageMs / 1000)} с, инициализирован: ${main.dispatcher.initialized ? 'да' : 'нет'}`,
			`- Активный прокси диспетчера: ${main.dispatcher.proxy ? `\`${main.dispatcher.proxy}\`` : 'напрямую'}`,
			`- TLS \`minVersion\` задаётся явно: ${main.tlsMinVersionConfigured ? 'да' : 'нет (действует умолчание Node)'}`,
			`- TLS \`rejectUnauthorized\` задаётся явно: ${main.tlsRejectUnauthorizedConfigured ? 'да' : 'нет (сертификат проверяется)'}`,
			'',
			...renderInheritedEnv(main.env),
			'',
		);
	} else {
		lines.push('## Главный процесс', '', `Снимок настроек получить не удалось: ${input.mainError ?? 'нет ответа'}`, '');
	}
	if (input.probe) {
		const probe = input.probe;
		lines.push(
			'## Проверка соединения',
			'',
			`- Цель: \`${probe.targetUrl}\``,
			probe.ok
				? `- Итог: ✅ соединение прошло${probe.status !== undefined ? ` (HTTP ${probe.status})` : ''} за ${probe.elapsedMs} мс`
				: `- Итог: ❌ соединение не прошло за ${probe.elapsedMs} мс: ${probe.error ?? 'ошибка без текста'}`,
			'',
		);
	} else {
		lines.push('## Проверка соединения', '', `Проверка не выполнялась${input.probeError ? `: ${input.probeError}` : ''}`, '');
	}
	lines.push(
		'## Что эта проверка не показывает',
		'',
		'- Версия согласованного TLS и кривая сертификата (например, P-384) не выводятся: виден только итог соединения.',
		'- Для anthropic-совместимых схем при миграции TLS (по сводке 20.12.2026) прокси на TLS 1.2 без P-384 должен перейти на TLS 1.3 или P-384 — тогда соединение через прокси проходит.',
		'- Проверяется только указанная цель; остальные провайдеры и Telegram-мост могут идти другим путём.',
	);
	return lines.join('\n');
}
