/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { InternalToolInfo } from './prompt/prompts.js';
import { TextToolCallSchema } from './textToolCallFormats.js';

/**
 * Built-in tools historically describe every argument as a string. MCP tools
 * instead carry the server's original JSON Schema: arrays, objects, booleans,
 * nested items and required must reach both native and textual tool calling.
 */
export function toolInputSchema(tool: InternalToolInfo): TextToolCallSchema {
	if (tool.inputSchema) {
		return tool.inputSchema as TextToolCallSchema;
	}

	const properties: Record<string, { description: string; type: 'string' }> = {};
	const required: string[] = [];
	for (const name of Object.keys(tool.params)) {
		const description = tool.params[name].description;
		properties[name] = { description, type: 'string' };
		if (!description.trimStart().toLowerCase().startsWith('optional')) {
			required.push(name);
		}
	}
	return { type: 'object', properties, ...(required.length > 0 ? { required } : {}) };
}
