/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { DEFAULT_MCP_TOOL_TIMEOUT_SEC, MAX_MCP_TOOL_TIMEOUT_SEC, MCP_TOOL_TIMEOUT_SEC_SETTING } from './mcpToolTimeout.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'vibeide.mcp',
	title: localize('vibeide.mcp.title', 'VibeIDE — MCP-серверы'),
	type: 'object',
	properties: {
		[MCP_TOOL_TIMEOUT_SEC_SETTING]: {
			type: 'number',
			default: DEFAULT_MCP_TOOL_TIMEOUT_SEC,
			minimum: 0,
			maximum: MAX_MCP_TOOL_TIMEOUT_SEC,
			scope: ConfigurationScope.APPLICATION,
			description: localize('vibeide.mcp.toolTimeoutSec', 'Сколько секунд ждать ответа обычного MCP-инструмента. 0 — без ограничения. В `mcp.json` можно переопределить полем `toolTimeoutMs` для сервера или `toolTimeoutMsByName` для отдельных инструментов. Ожидание ответа пользователя на вопрос сервера в этот лимит не входит.'),
		},
	},
});
