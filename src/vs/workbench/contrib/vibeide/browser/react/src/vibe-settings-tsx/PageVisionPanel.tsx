/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Настройки → «Чтение сканов»: чем VibeIDE читает страницы сканов и картинок.
 *
 * Три пути, выбор человека:
 *  - «Как раньше» — Tesseract, быстро, но таблицы в сканах теряют строки;
 *  - «Подключить свой движок» — Ollama или OpenAI-совместимый сервер (llama.cpp, LM Studio) по
 *    адресу человека, с проверкой кнопкой «Проверить»;
 *  - «Установить в VibeIDE» — своя модель Granite Docling; ставится только по кнопке «Установить»,
 *    на других платформах вместо кнопки — объяснение и отсылка к внешнему движку.
 *
 * Ничего не скачивается при открытии экрана или при выборе варианта: установка начинается только
 * нажатием кнопки. Ход установки приходит событиями службы `IVibePageVisionService`.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useAccessor } from '../util/services.js';
import { VibeButtonBgDarken, VibeSimpleInputBox } from '../util/inputs.js';
import { BUILTIN_MODEL_KEY, EXTERNAL_ENDPOINT_KEY, EXTERNAL_MODEL_KEY, EXTERNAL_MODEL_KIND_KEY, PAGE_ENGINE_KEY, PageVisionExternalModelKind, readExternalModelKind } from '../../../../common/pageVision/pageVisionSettings.js';
import { BuiltinModel, PageEngine, readBuiltinModel, readExternalEndpoint, readExternalModel, readPageEngine } from '../../../../common/pageVision/engines.js';
import type { PageVisionCheckExternalResult, PageVisionInstallProgress, PageVisionStatus } from '../../../../common/pageVision/pageVisionTransport.js';
import { pageVisionS } from './vibeSettingsRu.js';

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Строка состояния выбора: цвет и текст. */
const StateLine = ({ tone, text }: { tone: 'ok' | 'warn' | 'muted'; text: string }) => (
	<div
		className='text-sm'
		style={{
			color: tone === 'ok'
				? 'var(--vscode-charts-green, var(--vscode-foreground))'
				: tone === 'warn'
					? 'var(--vscode-editorWarning-foreground, var(--vscode-foreground))'
					: 'var(--vscode-descriptionForeground, var(--vscode-foreground))',
		}}
	>
		{text}
	</div>
);

export const PageVisionPanel = () => {
	const accessor = useAccessor();
	const pageVisionService = accessor.get('IVibePageVisionService');
	const configurationService = accessor.get('IConfigurationService');
	const notificationService = accessor.get('INotificationService');

	const [engine, setEngine] = useState<PageEngine>(() => readPageEngine(configurationService.getValue(PAGE_ENGINE_KEY)));
	const [builtinModel, setBuiltinModel] = useState<BuiltinModel>(() => readBuiltinModel(configurationService.getValue(BUILTIN_MODEL_KEY)));
	const [endpoint, setEndpoint] = useState<string>(() => readExternalEndpoint(configurationService.getValue(EXTERNAL_ENDPOINT_KEY)));
	const [externalModel, setExternalModel] = useState<string>(() => readExternalModel(configurationService.getValue(EXTERNAL_MODEL_KEY)));
	const [modelKind, setModelKind] = useState<PageVisionExternalModelKind>(() => readExternalModelKind(configurationService.getValue(EXTERNAL_MODEL_KIND_KEY)));

	const [status, setStatus] = useState<PageVisionStatus | undefined>(undefined);
	const [statusError, setStatusError] = useState<string | undefined>(undefined);
	const [checking, setChecking] = useState(false);
	const [checkResult, setCheckResult] = useState<PageVisionCheckExternalResult | undefined>(undefined);
	const [progress, setProgress] = useState<PageVisionInstallProgress | undefined>(undefined);
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | undefined>(undefined);

	const refreshStatus = useCallback(async () => {
		try {
			const next = await pageVisionService.status();
			setStatus(next);
			setStatusError(undefined);
		} catch (error) {
			setStatusError(messageOf(error));
		}
	}, [pageVisionService]);

	useEffect(() => {
		void refreshStatus();
	}, [refreshStatus]);

	useEffect(() => {
		const listener = configurationService.onDidChangeConfiguration(e => {
			if (!e.affectsConfiguration('vibeide.ocr')) {
				return;
			}
			setEngine(readPageEngine(configurationService.getValue(PAGE_ENGINE_KEY)));
			setBuiltinModel(readBuiltinModel(configurationService.getValue(BUILTIN_MODEL_KEY)));
			setEndpoint(readExternalEndpoint(configurationService.getValue(EXTERNAL_ENDPOINT_KEY)));
			setExternalModel(readExternalModel(configurationService.getValue(EXTERNAL_MODEL_KEY)));
			setModelKind(readExternalModelKind(configurationService.getValue(EXTERNAL_MODEL_KIND_KEY)));
			void refreshStatus();
		});
		return () => listener.dispose();
	}, [configurationService, refreshStatus]);

	useEffect(() => {
		const progressListener = pageVisionService.onInstallProgress(step => setProgress(step));
		const doneListener = pageVisionService.onInstallDone(result => {
			setProgress(undefined);
			if (result.ok) {
				setActionError(undefined);
				notificationService.info(pageVisionS.installed);
			} else {
				setActionError(result.error ?? pageVisionS.installUnknownError);
			}
			void refreshStatus();
		});
		return () => {
			progressListener.dispose();
			doneListener.dispose();
		};
	}, [pageVisionService, notificationService, refreshStatus]);

	const selectEngine = (next: PageEngine) => {
		setEngine(next);
		setCheckResult(undefined);
		void configurationService.updateValue(PAGE_ENGINE_KEY, next);
	};

	const selectBuiltinModel = (next: BuiltinModel) => {
		setBuiltinModel(next);
		setActionError(undefined);
		void configurationService.updateValue(BUILTIN_MODEL_KEY, next);
	};

	const rememberExternalFields = useCallback(async () => {
		await configurationService.updateValue(EXTERNAL_ENDPOINT_KEY, endpoint.trim());
		await configurationService.updateValue(EXTERNAL_MODEL_KEY, externalModel.trim());
		await configurationService.updateValue(EXTERNAL_MODEL_KIND_KEY, modelKind);
	}, [configurationService, endpoint, externalModel, modelKind]);

	const handleCheckExternal = async () => {
		if (checking) {
			return;
		}
		setChecking(true);
		setCheckResult(undefined);
		try {
			await rememberExternalFields();
			setCheckResult(await pageVisionService.checkExternal());
		} catch (error) {
			setCheckResult({ ok: false, detail: messageOf(error) });
		} finally {
			setChecking(false);
			void refreshStatus();
		}
	};

	const handleInstall = async () => {
		if (busy) {
			return;
		}
		setBusy(true);
		setActionError(undefined);
		setProgress(undefined);
		try {
			await configurationService.updateValue(BUILTIN_MODEL_KEY, builtinModel);
			const started = await pageVisionService.install(builtinModel);
			if (!started.ok) {
				const reason = started.error ?? pageVisionS.installUnknownError;
				setActionError(reason);
				notificationService.error(`${pageVisionS.installFailed} ${reason}`);
			}
			await refreshStatus();
		} catch (error) {
			const reason = messageOf(error);
			setActionError(reason);
			notificationService.error(`${pageVisionS.installFailed} ${reason}`);
		} finally {
			setBusy(false);
		}
	};

	const handleUninstall = async () => {
		if (busy) {
			return;
		}
		setBusy(true);
		setActionError(undefined);
		try {
			await configurationService.updateValue(BUILTIN_MODEL_KEY, builtinModel);
			const result = await pageVisionService.uninstall();
			if (result.ok) {
				notificationService.info(pageVisionS.uninstalled);
			} else {
				const reason = result.error ?? pageVisionS.installUnknownError;
				setActionError(reason);
				notificationService.error(`${pageVisionS.uninstallFailed} ${reason}`);
			}
			await refreshStatus();
		} catch (error) {
			const reason = messageOf(error);
			setActionError(reason);
			notificationService.error(`${pageVisionS.uninstallFailed} ${reason}`);
		} finally {
			setBusy(false);
		}
	};

	const builtinState = status?.builtin.state;
	const unsupported = builtinState === 'unsupported';
	const installing = builtinState === 'installing' || (busy && progress !== undefined);
	const installed = builtinState === 'installed';
	const canInstall = !busy && !installing && !installed && !unsupported && status !== undefined;
	const canUninstall = !busy && !installing && installed;

	const selectStyle: React.CSSProperties = {
		background: 'var(--vscode-dropdown-background, var(--vscode-input-background))',
		color: 'var(--vscode-dropdown-foreground, var(--vscode-foreground))',
		border: '1px solid var(--vscode-dropdown-border, var(--vscode-input-border))',
		borderRadius: 4,
		padding: '4px 6px',
		fontSize: 13,
		// Как у полей адреса и модели над ним: в узкой колонке настроек список иначе уже их
		width: '100%',
	};

	const radioLabelStyle: React.CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' };
	const subBlockStyle: React.CSSProperties = { marginLeft: 24, marginTop: 8, display: 'flex', flexDirection: 'column', gap: 10 };

	const builtinStateLine = () => {
		if (statusError) {
			return <StateLine tone='warn' text={`${pageVisionS.statusUnknown}: ${statusError}`} />;
		}
		if (!status) {
			return <StateLine tone='muted' text={pageVisionS.statusLoading} />;
		}
		if (unsupported) {
			return <StateLine tone='muted' text={pageVisionS.unsupported} />;
		}
		if (installing) {
			return (
				<div className='flex flex-col gap-1'>
					<StateLine tone='muted' text={progress?.detail ?? pageVisionS.stateInstalling} />
					<div style={{ height: 4, borderRadius: 2, background: 'var(--vscode-progressBar-background, var(--vscode-editorWidget-border))', overflow: 'hidden' }}>
						<div style={{
							height: '100%',
							width: `${progress?.percent ?? (progress?.stage === 'verify' ? 100 : 5)}%`,
							background: 'var(--vscode-focusBorder)',
							transition: 'width 0.3s ease',
						}} />
					</div>
				</div>
			);
		}
		if (installed) {
			return <StateLine tone='ok' text={pageVisionS.stateInstalled} />;
		}
		if (builtinState === 'error') {
			return <StateLine tone='warn' text={status.builtin.detail ? `${pageVisionS.stateError}: ${status.builtin.detail}` : pageVisionS.stateError} />;
		}
		return (
			<div className='flex flex-col gap-1'>
				<StateLine tone='muted' text={pageVisionS.stateNotInstalled} />
				{status.builtin.detail ? <StateLine tone='muted' text={status.builtin.detail} /> : null}
			</div>
		);
	};

	return (
		<div className='flex flex-col gap-5'>
			<p className='text-sm text-vibe-fg-3'>{pageVisionS.intro}</p>

			{/* «Как раньше» — Tesseract */}
			<div className='flex flex-col gap-2'>
				<label style={radioLabelStyle}>
					<input type='radio' name='vibe-page-engine' checked={engine === 'tesseract'} onChange={() => selectEngine('tesseract')} />
					<span className='flex flex-col gap-1'>
						<span className='font-medium'>{pageVisionS.engineTesseract}</span>
						<span className='text-sm text-vibe-fg-3'>{pageVisionS.engineTesseractHint}</span>
					</span>
				</label>
			</div>

			{/* «Подключить свой движок» — внешний сервер */}
			<div className='flex flex-col gap-2'>
				<label style={radioLabelStyle}>
					<input type='radio' name='vibe-page-engine' checked={engine === 'external'} onChange={() => selectEngine('external')} />
					<span className='flex flex-col gap-1'>
						<span className='font-medium'>{pageVisionS.engineExternal}</span>
						<span className='text-sm text-vibe-fg-3'>{pageVisionS.engineExternalHint}</span>
					</span>
				</label>
				{engine === 'external' && (
					<div style={subBlockStyle}>
						<div>
							<div className='text-sm mb-1'>{pageVisionS.endpointLabel}</div>
							<VibeSimpleInputBox
								value={endpoint}
								onChangeValue={value => { setEndpoint(value); setCheckResult(undefined); }}
								onBlur={() => { void rememberExternalFields(); }}
								placeholder={pageVisionS.endpointPlaceholder}
								compact={true}
							/>
						</div>
						<div>
							<div className='text-sm mb-1'>{pageVisionS.externalModelLabel}</div>
							<VibeSimpleInputBox
								value={externalModel}
								onChangeValue={value => { setExternalModel(value); setCheckResult(undefined); }}
								onBlur={() => { void rememberExternalFields(); }}
								placeholder={pageVisionS.externalModelPlaceholder}
								compact={true}
							/>
						</div>
						<div>
							<div className='text-sm mb-1'>{pageVisionS.modelKindLabel}</div>
							<select
								value={modelKind}
								onChange={e => {
									const next = readExternalModelKind(e.target.value);
									setModelKind(next);
									setCheckResult(undefined);
									void configurationService.updateValue(EXTERNAL_MODEL_KIND_KEY, next);
								}}
								style={selectStyle}
							>
								<option value='ollama'>{pageVisionS.kindOllama}</option>
								<option value='openai'>{pageVisionS.kindOpenai}</option>
							</select>
						</div>
						<div className='flex items-center gap-3'>
							<VibeButtonBgDarken className='px-4 py-1' disabled={checking} onClick={() => { void handleCheckExternal(); }}>
								{checking ? pageVisionS.checking : pageVisionS.checkButton}
							</VibeButtonBgDarken>
							{checkResult && (
								<StateLine tone={checkResult.ok ? 'ok' : 'warn'} text={checkResult.detail} />
							)}
						</div>
					</div>
				)}
			</div>

			{/* «Установить в VibeIDE» — своя модель */}
			<div className='flex flex-col gap-2'>
				<label style={radioLabelStyle}>
					<input type='radio' name='vibe-page-engine' checked={engine === 'builtin'} onChange={() => selectEngine('builtin')} />
					<span className='flex flex-col gap-1'>
						<span className='font-medium'>{pageVisionS.engineBuiltin}</span>
						<span className='text-sm text-vibe-fg-3'>{pageVisionS.engineBuiltinHint}</span>
					</span>
				</label>
				{engine === 'builtin' && (
					<div style={subBlockStyle}>
						<div className='flex flex-col gap-2'>
							<label style={radioLabelStyle}>
								<input type='radio' name='vibe-page-builtin-model' checked={builtinModel === '500m'} onChange={() => selectBuiltinModel('500m')} />
								<span className='text-sm'>{pageVisionS.modelSmallLabel} — {pageVisionS.modelSmallSize}</span>
							</label>
							<label style={radioLabelStyle}>
								<input type='radio' name='vibe-page-builtin-model' checked={builtinModel === '2b'} onChange={() => selectBuiltinModel('2b')} />
								<span className='text-sm'>{pageVisionS.modelBigLabel} — {pageVisionS.modelBigSize}</span>
							</label>
						</div>
						{builtinStateLine()}
						{actionError && <StateLine tone='warn' text={actionError} />}
						{!unsupported && (
							<div className='flex items-center gap-3'>
								<VibeButtonBgDarken className='px-4 py-1' disabled={!canInstall} onClick={() => { void handleInstall(); }}>
									{pageVisionS.installButton}
								</VibeButtonBgDarken>
								<VibeButtonBgDarken className='px-4 py-1' disabled={!canUninstall} onClick={() => { void handleUninstall(); }}>
									{pageVisionS.uninstallButton}
								</VibeButtonBgDarken>
							</div>
						)}
					</div>
				)}
			</div>
		</div>
	);
};
