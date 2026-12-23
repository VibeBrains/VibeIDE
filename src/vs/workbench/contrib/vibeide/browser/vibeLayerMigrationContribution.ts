/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { basename, joinPath } from '../../../../base/common/resources.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { MCP_FILE_NAME, VIBE_FAMILY_DIR_NAME, describeMcpFileProblem } from '../common/mcpServersFile.js';
import { VIBE_COMMAND_CATEGORY } from '../common/vibeCommandCategory.js';
import { asVibeLayer, otherVibeLayer, planVibeLayerTransfer, planVibeMcpCopy, VIBE_LAYER_SETTING_ID, VIBE_SKILLS_DIR_NAME, VibeLayer, VibeLayerTransferItem } from '../common/vibeLayerMigration.js';
import { vibeLog } from '../common/vibeLog.js';

/** Имя команды ручного запуска мастера: из текущего слоя в противоположный */
export const VIBE_LAYER_MIGRATION_COMMAND_ID = 'vibeide.layerMigration.migrate';

/** Название слоя в окне мастера и уведомлениях */
function layerTitle(layer: VibeLayer): string {
	return layer === 'user'
		? localize('vibeide.layerMigration.userLayer', "Личный слой (~/.vibe)")
		: localize('vibeide.layerMigration.projectLayer', "Проектный слой (.vibe)");
}

interface LayerTransferPickItem extends IQuickPickItem {
	readonly item?: VibeLayerTransferItem;
}

/**
 * Мастер переноса навыков и MCP в другой слой `.vibe/`.
 *
 * Показывает список того, что перенесётся, и копирует отмеченное в целевой слой. Исходные файлы не удаляются
 * и не переименовываются: человек может вернуться к прежнему слою, а проектная копия могла уехать в репозиторий.
 * Занятые имена не перезаписываются: навык с тем же именем считается уже перенесённым, а MCP-сервер с другим
 * содержимым показывается в списке серым и не отмечается.
 */
export class VibeLayerMigrationWizard {

	constructor(
		private readonly _from: VibeLayer,
		private readonly _to: VibeLayer,
		private readonly _announceEmpty: boolean,
		@IFileService private readonly _fileService: IFileService,
		@IPathService private readonly _pathService: IPathService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@INotificationService private readonly _notificationService: INotificationService,
	) { }

	async run(): Promise<void> {
		const targetDir = await this._layerDir(this._to);
		if (!targetDir) {
			this._notificationService.notify({
				severity: Severity.Warning,
				message: localize('vibeide.layerMigration.noProject', "Проектный слой `.vibe` доступен только при открытой папке проекта."),
			});
			return;
		}
		const sourceDir = await this._layerDir(this._from);
		if (!sourceDir) {
			return;
		}
		try {
			await this._run(sourceDir, targetDir);
		} catch (error) {
			vibeLog.warn('layerMigration', 'не удалось перенести навыки и MCP между слоями .vibe', error);
			this._notificationService.notify({
				severity: Severity.Error,
				message: localize('vibeide.layerMigration.failed', "Не удалось перенести навыки и MCP в слой «{0}». Подробности — в журнале VibeIDE.", layerTitle(this._to)),
			});
		}
	}

	private async _run(sourceDir: URI, targetDir: URI): Promise<void> {
		const sourceSkillsDir = joinPath(sourceDir, VIBE_SKILLS_DIR_NAME);
		const targetSkillsDir = joinPath(targetDir, VIBE_SKILLS_DIR_NAME);
		const sourceMcpUri = joinPath(sourceDir, MCP_FILE_NAME);
		const targetMcpUri = joinPath(targetDir, MCP_FILE_NAME);

		const [sourceSkills, targetSkills, sourceMcpText, targetMcpText] = await Promise.all([
			this._listSkillNames(sourceSkillsDir),
			this._listSkillNames(targetSkillsDir),
			this._readText(sourceMcpUri),
			this._readText(targetMcpUri),
		]);
		const plan = planVibeLayerTransfer({ sourceSkills, targetSkills, sourceMcpText, targetMcpText });

		if (plan.sourceMcpProblem) {
			this._notificationService.notify({
				severity: Severity.Warning,
				message: localize('vibeide.layerMigration.sourceMcpProblem', "`mcp.json` в слое «{0}» не разобран: {1}. Серверы MCP не переносятся.", layerTitle(this._from), describeMcpFileProblem({ problem: plan.sourceMcpProblem })),
			});
		}
		if (plan.targetMcpProblem) {
			this._notificationService.notify({
				severity: Severity.Warning,
				message: localize('vibeide.layerMigration.targetMcpProblem', "`mcp.json` в слое «{0}» не разобран: {1}. Серверы MCP не переносятся.", layerTitle(this._to), describeMcpFileProblem({ problem: plan.targetMcpProblem })),
			});
		}

		if (plan.transferable.length === 0) {
			if (this._announceEmpty && plan.conflicts.length === 0) {
				this._notificationService.notify({
					severity: Severity.Info,
					message: localize('vibeide.layerMigration.empty', "Переносить нечего: в слое «{0}» нет навыков и MCP-серверов, которых нет в слое «{1}».", layerTitle(this._from), layerTitle(this._to)),
				});
			}
			return;
		}

		const items: LayerTransferPickItem[] = plan.transferable.map(item => ({
			item,
			label: item.name,
			description: this._describeItem(item),
			picked: true,
		}));
		for (const item of plan.conflicts) {
			items.push({
				item,
				label: item.name,
				description: localize('vibeide.layerMigration.conflict', "MCP-сервер · уже есть в целевом слое с другим содержимым — не переносится"),
				picked: false,
				pickable: false,
			});
		}

		const picked = await this._quickInputService.pick(items, {
			canPickMany: true,
			title: localize('vibeide.layerMigration.title', "Перенос в слой «{0}»", layerTitle(this._to)),
			placeHolder: localize('vibeide.layerMigration.placeholder', "Отметьте, что скопировать в новый слой. Исходные файлы останутся на месте."),
		});
		if (!picked || picked.length === 0) {
			return;
		}

		const selected = picked.map(entry => entry.item).filter((item): item is VibeLayerTransferItem => item !== undefined);
		const selectedSkills = selected.filter(item => item.kind === 'skill').map(item => item.name);
		const selectedServers = selected.filter(item => item.kind === 'mcpServer').map(item => item.name);

		let copiedSkills = 0;
		if (selectedSkills.length > 0) {
			await this._fileService.createFolder(targetSkillsDir);
			for (const name of selectedSkills) {
				// Копирование, не перенос: исходный навык остаётся в старом слое
				await this._fileService.copy(joinPath(sourceSkillsDir, name), joinPath(targetSkillsDir, name), false);
				copiedSkills++;
			}
		}

		let copiedServers = 0;
		if (selectedServers.length > 0 && sourceMcpText !== undefined) {
			const copy = planVibeMcpCopy(sourceMcpText, targetMcpText, selectedServers);
			if (copy.text !== undefined) {
				await this._fileService.createFolder(targetDir);
				await this._fileService.writeFile(targetMcpUri, VSBuffer.fromString(copy.text));
				copiedServers = copy.copied.length;
			}
		}

		if (copiedSkills > 0 || copiedServers > 0) {
			this._notificationService.notify({
				severity: Severity.Info,
				message: localize('vibeide.layerMigration.done', "Скопировано в слой «{0}»: навыков — {1}, MCP-серверов — {2}. Исходные файлы остались на месте.", layerTitle(this._to), copiedSkills, copiedServers),
			});
		}
	}

	private _describeItem(item: VibeLayerTransferItem): string {
		return item.kind === 'skill'
			? localize('vibeide.layerMigration.skillItem', "навык · {0}/{1}", VIBE_SKILLS_DIR_NAME, item.name)
			: localize('vibeide.layerMigration.mcpItem', "MCP-сервер · {0}", MCP_FILE_NAME);
	}

	private async _layerDir(layer: VibeLayer): Promise<URI | undefined> {
		if (layer === 'user') {
			return joinPath(await this._pathService.userHome(), VIBE_FAMILY_DIR_NAME);
		}
		const folder = this._workspaceContextService.getWorkspace().folders[0];
		return folder ? joinPath(folder.uri, VIBE_FAMILY_DIR_NAME) : undefined;
	}

	/** Навыки слоя: папки `skills/` и файлы `*.skill.md`, как их видит библиотека навыков */
	private async _listSkillNames(directory: URI): Promise<string[]> {
		try {
			if (!await this._fileService.exists(directory)) {
				return [];
			}
			const stat = await this._fileService.resolve(directory);
			const names: string[] = [];
			for (const child of stat.children ?? []) {
				const name = basename(child.resource);
				if (child.isDirectory || name.endsWith('.skill.md')) {
					names.push(name);
				}
			}
			return names;
		} catch {
			return [];
		}
	}

	private async _readText(resource: URI): Promise<string | undefined> {
		try {
			if (!await this._fileService.exists(resource)) {
				return undefined;
			}
			return (await this._fileService.readFile(resource)).value.toString();
		} catch {
			return undefined;
		}
	}
}

/**
 * Смена слоя настроек — повод предложить перенос: старый слой становится источником, новый — целью.
 * Мастер открывается сам после смены настройки; «Перенести навыки и MCP в другой слой…» в палитре делает то же вручную.
 */
export class VibeLayerMigrationContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.vibeLayerMigration';

	private _current: VibeLayer | undefined;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
		this._current = asVibeLayer(this._configurationService.getValue(VIBE_LAYER_SETTING_ID));
		this._register(this._configurationService.onDidChangeConfiguration(event => {
			if (!event.affectsConfiguration(VIBE_LAYER_SETTING_ID)) {
				return;
			}
			const next = asVibeLayer(this._configurationService.getValue(VIBE_LAYER_SETTING_ID));
			const previous = this._current;
			this._current = next;
			if (!previous || !next || previous === next) {
				return;
			}
			void this._instantiationService.createInstance(VibeLayerMigrationWizard, previous, next, false).run();
		}));
	}
}

registerAction2(class VibeMigrateLayerAction extends Action2 {
	constructor() {
		super({
			id: VIBE_LAYER_MIGRATION_COMMAND_ID,
			title: localize2('vibeide.layerMigration.command', 'Перенести навыки и MCP в другой слой…'),
			category: VIBE_COMMAND_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		const from = asVibeLayer(configurationService.getValue(VIBE_LAYER_SETTING_ID)) ?? 'user';
		await accessor.get(IInstantiationService).createInstance(VibeLayerMigrationWizard, from, otherVibeLayer(from), true).run();
	}
});

// AfterRestored: настройка меняется уже в собранном окне, и мастеру нужны уведомления и выбор
registerWorkbenchContribution2(VibeLayerMigrationContribution.ID, VibeLayerMigrationContribution, WorkbenchPhase.AfterRestored);
