/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { readInheritedProxyTlsEnv, redactProxyForDisplay, renderProxyTlsDiagnostics, tlsFlagsInNodeOptions } from '../../common/proxyTlsDiagnostics.js';

suite('proxyTlsDiagnostics — разбор настроек прокси и TLS', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('переменные окружения читаются без учёта регистра; пустые пропускаются', () => {
		const env = readInheritedProxyTlsEnv({
			HTTP_PROXY: 'http://user:secret@proxy.local:8080',
			https_proxy: 'http://lower.local:3128',
			ALL_PROXY: '',
			all_proxy: 'socks5://127.0.0.1:1080',
			NO_PROXY: 'localhost,127.0.0.1',
			NODE_TLS_REJECT_UNAUTHORIZED: '0',
			NODE_EXTRA_CA_CERTS: '/etc/ssl/corp.pem',
			SSL_CERT_FILE: '/etc/ssl/cert.pem',
			SSL_CERT_DIR: '/etc/ssl/certs',
			NODE_OPTIONS: '--max-old-space-size=4096 --tls-min-v1.3 --use-openssl-ca --openssl-config=/etc/openssl.cnf',
		});
		assert.deepStrictEqual(env, {
			httpProxy: 'http://user:secret@proxy.local:8080',
			httpsProxy: 'http://lower.local:3128',
			allProxy: 'socks5://127.0.0.1:1080',
			noProxy: 'localhost,127.0.0.1',
			nodeTlsRejectUnauthorized: '0',
			nodeExtraCaCerts: '/etc/ssl/corp.pem',
			sslCertFile: '/etc/ssl/cert.pem',
			sslCertDir: '/etc/ssl/certs',
			nodeOptionsTlsFlags: ['--tls-min-v1.3', '--use-openssl-ca', '--openssl-config=/etc/openssl.cnf'],
		});
	});

	test('в NODE_OPTIONS остаются только TLS-флаги; посторонние аргументы отбрасываются', () => {
		assert.deepStrictEqual(
			tlsFlagsInNodeOptions('--inspect=9229 --tls-max-v1.3 --use-bundled-ca --require ./hook.js'),
			['--tls-max-v1.3', '--use-bundled-ca']);
		assert.deepStrictEqual([tlsFlagsInNodeOptions(undefined), tlsFlagsInNodeOptions('--max-old-space-size=4096')], [[], []]);
	});

	test('учётные данные прокси не попадают в отчёт, неразобранный URL скрывается целиком', () => {
		assert.deepStrictEqual([
			redactProxyForDisplay('http://user:secret@proxy.local:8080/path'),
			redactProxyForDisplay('socks5://proxy.local:1080'),
			redactProxyForDisplay('http://user:secret@bad host'),
			redactProxyForDisplay('   '),
		], ['http://proxy.local:8080/path', 'socks5://proxy.local:1080', '(некорректный URL)', undefined]);
	});

	test('отчёт показывает настройки, наследство, предупреждение о проверке сертификата и итог проверки', () => {
		const report = renderProxyTlsDiagnostics({
			settings: {
				llmProxyUrl: 'http://llm-user:llm-secret@llm-proxy.local:8080',
				telegramProxyUrl: '',
				httpProxy: 'http://core-user:core-secret@core-proxy.local:3128',
			},
			main: {
				env: readInheritedProxyTlsEnv({ HTTPS_PROXY: 'http://env-user:env-secret@env-proxy.local:8888', NODE_TLS_REJECT_UNAUTHORIZED: '0' }),
				bundledCaCount: 140,
				systemCaCount: 12,
				dispatcher: { id: 3, ageMs: 4200, initialized: true, proxy: 'http://llm-proxy.local:8080' },
				tlsMinVersionConfigured: false,
				tlsRejectUnauthorizedConfigured: false,
				nodeVersion: '22.13.0',
			},
			probe: { targetUrl: 'https://api.anthropic.com/', ok: true, status: 404, elapsedMs: 125 },
		});
		assert.ok(report.includes('`vibeide.llm.proxy.url`: `http://llm-proxy.local:8080`'), 'прокси LLM без пароля');
		assert.ok(report.includes('`http.proxy`: `http://core-proxy.local:3128`'), 'http.proxy показан без пароля');
		assert.ok(report.includes('`HTTPS_PROXY`: `http://env-proxy.local:8888`'), 'наследованный прокси без пароля');
		assert.ok(!report.includes('secret'), 'пароли не должны попадать в отчёт');
		assert.ok(report.includes('NODE_TLS_REJECT_UNAUTHORIZED=0'), 'предупреждение о снятой проверке');
		assert.ok(report.includes('эти переменные не использует'), 'оговорка про переменные окружения');
		assert.ok(report.includes('системное хранилище CA: **12**'), 'счётчики CA');
		assert.ok(report.includes('✅ соединение прошло (HTTP 404) за 125 мс'), 'итог проверки');
		assert.ok(report.includes('по сводке 20.12.2026'), 'источник требования TLS 1.3/P-384');
	});

	test('без снимка главного процесса и без проверки отчёт не выдумывает результат', () => {
		const report = renderProxyTlsDiagnostics({
			settings: {},
			main: undefined,
			mainError: 'канал не отвечает',
			probe: undefined,
		});
		assert.ok(report.includes('Снимок настроек получить не удалось: канал не отвечает'));
		assert.ok(report.includes('Проверка не выполнялась'));
		assert.ok(report.includes('`vibeide.llm.proxy.url`: не задано'));
	});
});
