/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Настройка «Слой настроек `.vibe`»: какой слой считается текущим. Сама по себе она ничего не двигает —
// на её смену отвечает мастер `vibeLayerMigrationContribution.ts`: предлагает скопировать навыки из `skills/`
// и серверы из `mcp.json` в новый слой, не удаляя исходное.

import { Registry } from '../../../../platform/registry/common/platform.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { localize } from '../../../../nls.js';
import { VIBE_LAYER_SETTING_ID } from './vibeLayerMigration.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'vibeide.layer',
	title: localize('vibeide.layer.title', 'VibeIDE — Слой настроек .vibe'),
	type: 'object',
	properties: {
		[VIBE_LAYER_SETTING_ID]: {
			type: 'string',
			enum: ['user', 'project'],
			enumDescriptions: [
				localize('vibeide.layer.user', 'Личный слой — `~/.vibe`: ваши навыки и MCP-серверы для всех проектов.'),
				localize('vibeide.layer.project', 'Проектный слой — `<проект>/.vibe`: навыки и MCP-серверы едут в репозитории вместе с проектом.'),
			],
			default: 'user',
			description: localize('vibeide.layer.current', 'Текущий слой `.vibe/`. При смене слоя VibeIDE предлагает перенести `skills/` и `mcp.json` в новый слой копированием: исходные файлы остаются на месте.'),
			scope: ConfigurationScope.APPLICATION,
		},
	},
});
