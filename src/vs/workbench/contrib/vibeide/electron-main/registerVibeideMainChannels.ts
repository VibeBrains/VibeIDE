/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { VibeSubscriptionQuotaMainService } from './vibeSubscriptionQuotaMainService.js';
import { VIBE_SUBSCRIPTION_QUOTA_CHANNEL } from '../common/vibeSubscriptionQuotaService.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { Server as ElectronIPCServer } from '../../../../base/parts/ipc/electron-main/ipc.electron.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { getResolvedShellEnv } from '../../../../platform/shell/node/shellEnv.js';
import { IEnvironmentMainService } from '../../../../platform/environment/electron-main/environmentMainService.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { IApplicationStorageMainService } from '../../../../platform/storage/electron-main/storageMainService.js';
import { IUpdateService } from '../../../../platform/update/common/update.js';

import { VibeideSCMService } from './vibeideSCMMainService.js';
import { VibeideMainUpdateService } from './vibeideUpdateMainService.js';
import { LLMMessageChannel } from './sendLLMMessageChannel.js';
import { MCPChannel } from './mcpChannel.js';
import { MetricsMainService } from './metricsMainService.js';
import { OllamaInstallerChannel } from './ollamaInstallerChannel.js';
import { EmbeddingsChannel } from './embeddingsChannel.js';
import { RemoteCatalogFetchChannel } from './remoteCatalogFetchChannel.js';
import { ModelsDevCatalogStatusMainService } from './modelsDevCatalogStatusMainService.js';
import { initModelsDevCatalogRequestService } from './llmMessage/modelsDevCatalog.js';
import { installVibeLogMainFileSink } from './vibeLogMainFileSink.js';
import { ModelQuirksStatusMainService } from './modelQuirksStatusMainService.js';
import { VibeIdleWatchdogChannelService } from './vibeIdleWatchdogChannel.js';
import { VIBE_IDLE_WATCHDOG_CHANNEL } from '../common/vibeIdleWatchdogTypes.js';
import { VibeWindowAttentionMainService } from './vibeWindowAttentionMainService.js';
import { VIBE_WINDOW_ATTENTION_CHANNEL } from '../common/vibeWindowAttentionIpc.js';
import { VibeTelegramMainService } from './telegram/vibeTelegramMainService.js';
import { VIBE_TELEGRAM_CHANNEL } from '../common/telegram/vibeTelegramTypes.js';
import { join } from '../../../../base/common/path.js';
import { VibeClaudeCodeMainService } from './claudeCode/vibeClaudeCodeMainService.js';
import { CLAUDE_SDK_DIR } from '../common/claudeCode/claudeCodeProvision.js';
import { VIBE_CLAUDE_CODE_CHANNEL } from '../common/claudeCode/vibeClaudeCodeTypes.js';
import { VibeAcpMainService } from './acp/vibeAcpMainService.js';
import { VibeAcpInstallerMainService } from './acp/vibeAcpInstallerMainService.js';
import { VibeAcpIdeMcpMainService } from './acp/vibeAcpIdeMcpMainService.js';
import { VIBE_ACP_IDE_MCP_CHANNEL } from '../common/acp/acpIdeMcpTypes.js';
import { VIBE_ACP_INSTALLER_CHANNEL } from '../common/acp/acpInstallerTypes.js';
import { VIBE_ACP_CHANNEL } from '../common/acp/acpTypes.js';
import { VibeHttpApiMainService } from './httpApi/vibeHttpApiMainService.js';
import { VIBE_HTTP_API_CHANNEL } from '../common/httpApi/vibeHttpApiTypes.js';
import { VIBE_HOOKS_CHANNEL } from '../common/hooks/vibeHookTypes.js';
import { VibeHooksMainService } from './hooks/vibeHooksMainService.js';
import { VibeServerMainService } from './vibeServer/vibeServerMainService.js';
import { VIBE_SERVER_CHANNEL } from '../common/vibeServer/vibeServerIpc.js';
import { VibeServerProcessService } from './vibeServer/vibeServerProcessService.js';
import { VIBE_SERVER_PROCESS_CHANNEL } from '../common/vibeServer/vibeServerProcessIpc.js';
import { VibeLogAdminMainService } from './vibeLogAdminMainService.js';
import { VIBE_LOG_ADMIN_CHANNEL } from '../common/vibeLogAdminIpc.js';
import { VibeVoiceMainService } from './voice/vibeVoiceMainService.js';
import { VibeVoiceChannel } from './voice/vibeVoiceChannel.js';
import { VIBE_VOICE_CHANNEL } from '../common/voice/vibeVoiceTypes.js';
import { VibeCodeModeMainService } from './codeMode/codeModeMainService.js';
import { VibeCodeModeChannel } from './codeMode/codeModeChannel.js';
import { VIBE_CODE_MODE_CHANNEL } from '../common/codeMode/codeModeIpc.js';
import { VibeVideoMainService } from './video/vibeVideoMainService.js';
import { VibeVideoChannel } from './video/vibeVideoChannel.js';
import { VIBE_VIDEO_CHANNEL } from '../common/video/vibeVideoTypes.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { VIBE_OCR_CHANNEL } from '../common/imageQA/ocrTransport.js';
import { VibeOcrChannel } from './ocrChannel.js';
import { VIBE_PAGE_VISION_CHANNEL } from '../common/pageVision/pageVisionTransport.js';
import { PageVisionChannel } from './pageVision/pageVisionChannel.js';
import { pageVisionDataDir } from './pageVision/builtinPageVisionSetup.js';
import { ArchiveInspectorMainService } from './archiveInspectorMainService.js';
import { VIBE_ARCHIVE_INSPECTOR_CHANNEL } from '../common/archiveInspector.js';
import { ILifecycleMainService } from '../../../../platform/lifecycle/electron-main/lifecycleMainService.js';
import { IWindowsMainService } from '../../../../platform/windows/electron-main/windows.js';

/**
 * Registers IPC channels expected by workbench contrib/vibeide (renderer).
 * Must stay in sync with channel names in common/*Channel*.ts and *Service.ts proxies.
 */
export function registerVibeideMainProcessChannels(
	accessor: ServicesAccessor,
	mainProcessElectronServer: ElectronIPCServer,
	disposables: DisposableStore,
): void {
	// Persist main-process vibeLog to `<logsHome>/vibeide-main.log`. Wired first so the file
	// captures as much of the early-startup backlog as possible. The renderer's file sink
	// (vibeLogOutputChannel.ts) only sees renderer-side lines — this covers the main instance.
	disposables.add(installVibeLogMainFileSink(accessor.get(IEnvironmentMainService).logsHome.fsPath));

	// Token is typed as IStorageMainService; runtime is ApplicationStorageMainService (IApplicationStorageMainService).
	const applicationStorage = accessor.get(IApplicationStorageMainService) as unknown as IApplicationStorageMainService;
	const metricsMainService = disposables.add(new MetricsMainService(
		accessor.get(IProductService),
		accessor.get(IEnvironmentMainService),
		applicationStorage,
	));

	mainProcessElectronServer.registerChannel('vibe-channel-metrics', ProxyChannel.fromService(metricsMainService, disposables));

	const llmChannel = new LLMMessageChannel(metricsMainService);
	mainProcessElectronServer.registerChannel('vibeide-channel-llmMessage', llmChannel);

	// Logging-config push: renderer mirrors `vibeide.logging.*` + secret-detection snapshot
	// into main's vibeLog (see vibeLogConfigContribution.ts / vibeLogAdminMainService.ts).
	mainProcessElectronServer.registerChannel(VIBE_LOG_ADMIN_CHANNEL, ProxyChannel.fromService(new VibeLogAdminMainService(), disposables));

	const requestServiceMain = accessor.get(IRequestService);
	mainProcessElectronServer.registerChannel(
		'vibeide-channel-remoteCatalogFetch',
		new RemoteCatalogFetchChannel(requestServiceMain),
	);

	// Fetch the models.dev catalog through IRequestService (Electron `net` → system
	// proxy + system-trusted CAs), not raw undici, so it works on corporate networks.
	initModelsDevCatalogRequestService(requestServiceMain);

	// Every window shares these MCP clients: the channel hears windows come and go, and closes the clients with the app.
	const mcpChannel = disposables.add(new MCPChannel(mainProcessElectronServer, accessor.get(ILifecycleMainService), accessor.get(IConfigurationService)));
	mainProcessElectronServer.registerChannel('vibe-channel-mcp', mcpChannel);

	// Распознавание текста живёт здесь, а не в окне: там `new Worker(<строка>)` запрещён
	// Trusted Types, и распознаватель не поднимался вовсе (см. common/imageQA/ocrTransport.ts).
	// Языковые данные кладутся рядом с настройками пользователя — один раз на машину.
	mainProcessElectronServer.registerChannel(VIBE_OCR_CHANNEL, new VibeOcrChannel(
		join(accessor.get(IEnvironmentMainService).userDataPath, 'ocr-langdata'),
		accessor.get(ILogService),
	));
	// Чтение страниц моделью живёт здесь по той же причине: помощник MLX — это процесс Python с
	// моделью в памяти, он переживает перерисовку окна; сеть к внешнему движку и скачивание
	// модели тоже отсюда. Каталог — `<данные приложения>/page-vision` (venv/, models/).
	// Службы берутся здесь, при регистрации: accessor действителен только во время этого вызова,
	// а канал пишет в лог позже — ленивый `accessor.get` ронял установку модели («Illegal state»).
	const pageVisionLogService = accessor.get(ILogService);
	const pageVisionConfiguration = accessor.get(IConfigurationService);
	mainProcessElectronServer.registerChannel(VIBE_PAGE_VISION_CHANNEL, disposables.add(new PageVisionChannel({
		dir: pageVisionDataDir(accessor.get(IEnvironmentMainService).userDataPath),
		configuration: pageVisionConfiguration,
		log: message => pageVisionLogService.warn(message),
	})));
	mainProcessElectronServer.registerChannel(VIBE_SUBSCRIPTION_QUOTA_CHANNEL, ProxyChannel.fromService(new VibeSubscriptionQuotaMainService(), disposables));

	// Архивы читаются здесь: yauzl/tar и системный 7z/7zz живут в Node, окно их не имеет. Содержимое
	// остаётся в памяти (капы в common/archiveInspector.ts), дерево на диск пользователя не пишется —
	// временный файл лежит в собственном каталоге os.tmpdir() и удаляется в finally.
	const logService = accessor.get(ILogService);
	mainProcessElectronServer.registerChannel(
		VIBE_ARCHIVE_INSPECTOR_CHANNEL,
		ProxyChannel.fromService(new ArchiveInspectorMainService({
			log: message => logService.warn(message),
		}), disposables),
	);

	const scmService = disposables.add(new VibeideSCMService());
	mainProcessElectronServer.registerChannel('vibeide-channel-scm', ProxyChannel.fromService(scmService, disposables));

	const vibeideUpdateService = disposables.add(new VibeideMainUpdateService(
		accessor.get(IProductService),
		accessor.get(IEnvironmentMainService),
		accessor.get(IUpdateService),
		accessor.get(IConfigurationService),
		accessor.get(IRequestService),
	));
	mainProcessElectronServer.registerChannel('vibeide-channel-update', ProxyChannel.fromService(vibeideUpdateService, disposables));

	mainProcessElectronServer.registerChannel(VIBE_HOOKS_CHANNEL, ProxyChannel.fromService(new VibeHooksMainService(), disposables));

	const ollamaInstallerChannel = new OllamaInstallerChannel();
	mainProcessElectronServer.registerChannel('vibe-channel-ollamaInstaller', ollamaInstallerChannel);
	// Vectors for meaning search: Ollama locally, or a configured provider's /embeddings when the person chose it
	mainProcessElectronServer.registerChannel('vibe-channel-embeddings', new EmbeddingsChannel());

	const modelsDevCatalogStatusService = new ModelsDevCatalogStatusMainService();
	mainProcessElectronServer.registerChannel(
		'vibeide-channel-modelsDevCatalogStatus',
		ProxyChannel.fromService(modelsDevCatalogStatusService, disposables),
	);

	const modelQuirksStatusService = new ModelQuirksStatusMainService();
	mainProcessElectronServer.registerChannel(
		'vibeide-channel-modelQuirksStatus',
		ProxyChannel.fromService(modelQuirksStatusService, disposables),
	);

	// Idle Watchdog — IPC channel for renderer / ext-host samples (roadmap W.1/W.2).
	// The channel service is a thin shim; actual writes go through the main-process
	// singleton instance started in `src/main.ts` via `startVibeIdleWatchdog()`.
	// Also bridges main-side slope-detector to a renderer-listenable Event (W.5).
	const idleWatchdogChannelService = disposables.add(new VibeIdleWatchdogChannelService());
	mainProcessElectronServer.registerChannel(
		VIBE_IDLE_WATCHDOG_CHANNEL,
		ProxyChannel.fromService(idleWatchdogChannelService, disposables),
	);

	const windowAttentionService = disposables.add(new VibeWindowAttentionMainService(
		accessor.get(IWindowsMainService),
		accessor.get(ILogService),
	));
	mainProcessElectronServer.registerChannel(
		VIBE_WINDOW_ATTENTION_CHANNEL,
		ProxyChannel.fromService(windowAttentionService, disposables),
	);

	// Vibe Server — static document server + live reload (roadmap VS.2). Node http/ws lives
	// in main; the renderer drives lifecycle and pushes file-change signals over this channel.
	const vibeServerMainService = disposables.add(new VibeServerMainService(accessor.get(ILogService)));
	mainProcessElectronServer.registerChannel(
		VIBE_SERVER_CHANNEL,
		ProxyChannel.fromService(vibeServerMainService, disposables),
	);

	// Vibe Server process runner — dev-servers (VS.4) and `docker compose` (VS.5).
	const vibeServerProcessService = disposables.add(new VibeServerProcessService(
		accessor.get(ILogService),
		accessor.get(IEnvironmentMainService),
		accessor.get(IConfigurationService),
	));
	mainProcessElectronServer.registerChannel(
		VIBE_SERVER_PROCESS_CHANNEL,
		ProxyChannel.fromService(vibeServerProcessService, disposables),
	);

	// Voice input — local STT: model store + utility-process lifecycle in main,
	// mic capture and ISpeechService provider in the renderer (electron-browser/voice/).
	const vibeVoiceMainService = disposables.add(new VibeVoiceMainService(
		accessor.get(ILogService),
		accessor.get(IEnvironmentMainService),
		accessor.get(IConfigurationService),
		accessor.get(ILifecycleMainService),
	));
	mainProcessElectronServer.registerChannel(VIBE_VOICE_CHANNEL, new VibeVoiceChannel(vibeVoiceMainService));

	// Code Mode — песочница скриптов: процесс поднимается здесь, потому что окно не имеет
	// права запускать произвольный Node-код, а главный процесс — имеет
	mainProcessElectronServer.registerChannel(VIBE_CODE_MODE_CHANNEL, new VibeCodeModeChannel(
		disposables.add(new VibeCodeModeMainService(accessor.get(ILogService), accessor.get(ILifecycleMainService))),
	));

	// Video analysis (/watch) — tools store + yt-dlp/ffmpeg pipeline in main; the renderer
	// facade (electron-browser/video/) drives it and feeds frames to the chat vision request.
	// Reuses the voice service for the no-subtitles STT transcript fallback.
	const vibeVideoMainService = disposables.add(new VibeVideoMainService(
		accessor.get(ILogService),
		accessor.get(IEnvironmentMainService),
		accessor.get(IConfigurationService),
		vibeVoiceMainService,
	));
	mainProcessElectronServer.registerChannel(VIBE_VIDEO_CHANNEL, new VibeVideoChannel(vibeVideoMainService));

	// Telegram bridge: the poller belongs to the main process because there is exactly one per
	// application — two windows polling the same bot would collide on 409 Conflict. Created after
	// voice and video because transcription of voice messages reuses both (ffmpeg + offline STT)
	// instead of shipping a second decoder.
	const telegramService = disposables.add(new VibeTelegramMainService(
		accessor.get(ILogService),
		vibeVoiceMainService,
		vibeVideoMainService,
	));
	mainProcessElectronServer.registerChannel(
		VIBE_TELEGRAM_CHANNEL,
		ProxyChannel.fromService(telegramService, disposables),
	);

	// Claude Code bridge: one per application, like the poller above. The SDK is not bundled — it
	// carries its own copy of Claude Code, so it is installed once into user data on first use.
	const claudeCodeService = disposables.add(new VibeClaudeCodeMainService(
		join(accessor.get(IEnvironmentMainService).userDataPath, CLAUDE_SDK_DIR),
	));
	mainProcessElectronServer.registerChannel(
		VIBE_CLAUDE_CODE_CHANNEL,
		ProxyChannel.fromService(claudeCodeService, disposables),
	);

	// ACP host: external agents run as processes and ask US for files and permissions, so the
	// editor sees their work — unlike an agent that edits the folder on its own.
	// The login shell's environment for the agents' processes: without it `npx` and `uvx` do not
	// resolve in an app opened from the Dock. Resolved once and cached, like for VS Code's terminals.
	const shellEnvConfiguration = accessor.get(IConfigurationService);
	const shellEnvLog = accessor.get(ILogService);
	const shellEnvArgs = accessor.get(IEnvironmentMainService).args;
	const acpService = disposables.add(new VibeAcpMainService(async () => {
		try {
			return await getResolvedShellEnv(shellEnvConfiguration, shellEnvLog, shellEnvArgs, process.env);
		} catch (error) {
			shellEnvLog.warn(`[ACP] окружение оболочки не получено — агенты стартуют с окружением IDE: ${error instanceof Error ? error.message : String(error)}`);
			return {};
		}
	}, shellEnvLog, shellEnvConfiguration));
	mainProcessElectronServer.registerChannel(
		VIBE_ACP_CHANNEL,
		ProxyChannel.fromService(acpService, disposables),
	);

	// The editor's own MCP server for those agents: the open file, the selection, the markers. The socket sits here
	// next to the processes; the answers come from the window that started the session, so the window service
	// tells it when a window closes.
	const acpIdeMcpService = disposables.add(new VibeAcpIdeMcpMainService(accessor.get(IWindowsMainService)));
	mainProcessElectronServer.registerChannel(
		VIBE_ACP_IDE_MCP_CHANNEL,
		ProxyChannel.fromService(acpIdeMcpService, disposables),
	);

	// Agents added from the ACP Registry: the download and the unpacking need the network and the disk,
	// so they happen here; binaries land in the profile, never in a folder the repository could bring.
	mainProcessElectronServer.registerChannel(
		VIBE_ACP_INSTALLER_CHANNEL,
		ProxyChannel.fromService(new VibeAcpInstallerMainService(join(accessor.get(IEnvironmentMainService).userDataPath, 'acp-agents')), disposables),
	);

	// Incoming HTTP API: the listener belongs to the main process for the same reason as the
	// Telegram poller — one process per application, so two windows cannot fight over the port and
	// leave the second one broken with EADDRINUSE.
	// The window service tells it when a window reloads or closes:
	// That window's runs are gone, and the next window in line takes over serving the API
	const httpApiService = disposables.add(new VibeHttpApiMainService(accessor.get(IWindowsMainService)));
	mainProcessElectronServer.registerChannel(
		VIBE_HTTP_API_CHANNEL,
		ProxyChannel.fromService(httpApiService, disposables),
	);
}

// Re-exported for `app.ts#configureSession()`: keeps the vs/code → vibeide bridge to the
// ONE import line this module already provides (code-import-patterns exemption surface).
export { maybeRewritePreviewCookies } from './vibeServer/vibeCookieCompatMain.js';
