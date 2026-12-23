/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * «VibeIDE: Прокси и TLS — диагностика» — показывает, какие настройки прокси и TLS наследуются
 * (настройки VibeIDE, переменные окружения главного процесса, CA в доверии, состояние диспетчера)
 * и проходит ли соединение с выбранной целью тем же путём, что и трафик LLM.
 * Разбор настроек проверяется тестом; живой результат даёт только сама команда при запуске.
 */

import { localize2 } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ILLMMessageService } from '../common/sendLLMMessageService.js';
import { ProxyTlsMainSnapshot, ProxyTlsProbeResult, renderProxyTlsDiagnostics } from '../common/proxyTlsDiagnostics.js';
import { VIBE_COMMAND_CATEGORY } from '../common/vibeCommandCategory.js';

const DEFAULT_PROBE_TARGET = 'https://api.anthropic.com/';

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'vibeide.network.proxyTlsDiagnostics',
			title: localize2('vibeide.network.proxyTlsDiagnostics', 'Прокси и TLS — диагностика'),
			category: VIBE_COMMAND_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor, targetUrl?: string): Promise<void> {
		// Capture services synchronously before any await (ServicesAccessor lifetime rule).
		const configurationService = accessor.get(IConfigurationService);
		const llmService = accessor.get(ILLMMessageService);
		const modelSvc = accessor.get(ITextModelService);
		const editorService = accessor.get(IEditorService);

		const settings = {
			llmProxyUrl: configurationService.getValue<string>('vibeide.llm.proxy.url'),
			telegramProxyUrl: configurationService.getValue<string>('vibeide.telegram.proxy.url'),
			httpProxy: configurationService.getValue<string>('http.proxy'),
		};

		let main: ProxyTlsMainSnapshot | undefined;
		let mainError: string | undefined;
		try {
			main = await llmService.getProxyTlsDiagnostics();
			if (!main) {
				mainError = 'канал не вернул снимок';
			}
		} catch (error) {
			mainError = errorText(error);
		}

		const rawTarget = typeof targetUrl === 'string' && targetUrl.trim() ? targetUrl.trim() : DEFAULT_PROBE_TARGET;
		let probe: ProxyTlsProbeResult | undefined;
		let probeError: string | undefined;
		let validTarget = false;
		try {
			validTarget = new URL(rawTarget).protocol === 'https:';
		} catch {
			validTarget = false;
		}
		if (!validTarget) {
			probeError = 'цель должна быть https:// URL';
		} else {
			try {
				probe = await llmService.probeProxyTls({ targetUrl: rawTarget, proxyUrl: settings.llmProxyUrl });
				if (!probe) {
					probeError = 'канал не вернул результат проверки';
				}
			} catch (error) {
				probeError = errorText(error);
			}
		}

		const report = renderProxyTlsDiagnostics({ settings, main, mainError, probe, probeError });
		const uri = URI.parse(`untitled://vibeide-proxy-tls-diagnostics-${Date.now()}.md`);
		const ref = await modelSvc.createModelReference(uri);
		ref.object.textEditorModel?.setValue(report);
		ref.dispose();
		await editorService.openEditor({ resource: uri });
	}
});
