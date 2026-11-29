/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MCPConfigFileEntryJSON } from './mcpServiceTypes.js';

export const MCP_TOOL_TIMEOUT_SEC_SETTING = 'vibeide.mcp.toolTimeoutSec';
export const DEFAULT_MCP_TOOL_TIMEOUT_SEC = 60;
export const MAX_MCP_TOOL_TIMEOUT_SEC = 3600;

function validTimeoutMs(value: number | undefined): number | undefined {
	if (value === undefined || !Number.isFinite(value) || value < 0) {
		return undefined;
	}
	return Math.min(MAX_MCP_TOOL_TIMEOUT_SEC * 1000, Math.floor(value));
}

/** Per-tool wins over per-server, which wins over the application setting. Zero disables the bound. */
export function mcpToolTimeoutMs(
	entry: Pick<MCPConfigFileEntryJSON, 'toolTimeoutMs' | 'toolTimeoutMsByName'>,
	toolName: string,
	globalTimeoutSec: number | undefined,
): number {
	const perTool = validTimeoutMs(entry.toolTimeoutMsByName?.[toolName]);
	if (perTool !== undefined) {
		return perTool;
	}
	const perServer = validTimeoutMs(entry.toolTimeoutMs);
	if (perServer !== undefined) {
		return perServer;
	}
	const globalMs = validTimeoutMs(typeof globalTimeoutSec === 'number' ? globalTimeoutSec * 1000 : undefined);
	return globalMs ?? DEFAULT_MCP_TOOL_TIMEOUT_SEC * 1000;
}
