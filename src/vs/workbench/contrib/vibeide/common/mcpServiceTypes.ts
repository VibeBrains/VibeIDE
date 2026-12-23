/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MCP } from '../../mcp/common/modelContextProtocol.js';
import { MCPWorkspaceOverrideOfName } from './mcpWorkspaceOverrides.js';

/* -------------------------------------------------- */
/* Core JSON‑RPC envelope                              */
/* -------------------------------------------------- */

// export interface JsonRpcSuccess<T> {
// 	/** JSON‑RPC version – always '2.0' */
// 	jsonrpc: '2.0';
// 	/** Request identifier echoed back by the server */
// 	id: string | number | null;
// 	/** The successful result payload */
// 	result: T;
// }

/* -------------------------------------------------- */
/* Utility: pagination                                 */
/* -------------------------------------------------- */

// export interface Paginated {
// 	/** Opaque cursor for fetching the next page */
// 	nextCursor?: string;
// }

/* -------------------------------------------------- */
/* 1. tools/list                                       */
/* -------------------------------------------------- */

export interface MCPTool {
	/** Unique tool identifier */
	name: string;
	/** Human‑readable description */
	description?: string;
	/** JSON schema describing expected arguments */
	inputSchema?: Record<string, unknown>;
	/** Free‑form annotations describing behaviour, security, etc. */
	annotations?: Record<string, unknown>;
	/** Protocol metadata; MCP Apps put the UI resource and the tool visibility under `ui` (see common/mcpApps.ts). */
	_meta?: Record<string, unknown>;
}

// export interface ToolsListResult extends Paginated {
// 	tools: MCPTool[];
// }

// export type ToolsListResponse = JsonRpcSuccess<ToolsListResult>;

/* -------------------------------------------------- */
/* 2. prompts/list                                     */
/* -------------------------------------------------- */

// export interface PromptArgument {
// 	name: string;
// 	description?: string;
// 	/** Whether the argument is required */
// 	required?: boolean;
// }

// export interface Prompt {
// 	name: string;
// 	description?: string;
// 	arguments?: PromptArgument[];
// }

// export interface PromptsListResult extends Paginated {
// 	prompts: Prompt[];
// }

// export type PromptsListResponse = JsonRpcSuccess<PromptsListResult>;

/* -------------------------------------------------- */
/* 3. tools/call                                       */
/* -------------------------------------------------- */

/** Additional resource structure that can be embedded in tool results */
// export interface Resource {
// 	uri: string;
// 	mimeType: string;
// 	/** Either plain‑text or base64‑encoded binary data */
// 	text?: string;
// 	data?: string;
// }

/** Individual content items returned by a tool */
// export type ToolContent =
// 	| { type: 'text'; text: string }
// 	| { type: 'image'; data: string; mimeType: string }
// 	| { type: 'audio'; data: string; mimeType: string }
// 	| { type: 'resource'; resource: Resource };

// export interface ToolCallResult {
// 	/** List of content parts (text, images, resources, etc.) */
// 	content: ToolContent[];
// 	/** True if the tool itself encountered a domain‑level error */
// 	isError?: boolean;
// }

// export type ToolCallResponse = JsonRpcSuccess<ToolCallResult>;

// MCP SERVER CONFIG FILE TYPES -----------------------------

/**
 * Configuration entry for an MCP server in the VibeIDE mcp.json config file.
 *
 * Supports two connection modes:
 * 1. Command-based (stdio): Use `command` and `args` to run a local process
 * 2. URL-based (HTTP/SSE): Use `url` to connect to a remote server
 *
 * For URL-based servers:
 * - If `type` is 'sse', connects using Server-Sent Events (SSE) transport
 * - If `type` is 'http', connects using Streamable HTTP transport
 * - If `type` is not specified, tries HTTP first, then falls back to SSE
 * - If URL path contains '/sse', automatically uses SSE transport
 *
 * Examples:
 * ```json
 * {
 *   "my-server": {
 *     "url": "https://mcp.example.com/sse?key=****",
 *     "type": "sse"
 *   }
 * }
 * ```
 * or
 * ```json
 * {
 *   "my-server": {
 *     "url": "https://mcp.example.com/sse?key=****"
 *   }
 * }
 * ```
 * (The '/sse' in the URL path will automatically select SSE transport)
 */
export interface MCPConfigFileEntryJSON {
	// Command-based server properties
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	/**
	 * Working directory of a command-based server. Absent keeps the old behaviour: the process inherits
	 * the IDE's own working directory. It matters for servers that decide something by where they were
	 * started — the VibeMemory server picks its project that way, and one process here serves every
	 * window, so the IDE's directory would name a project no window asked for.
	 */
	cwd?: string;

	// URL-based server properties
	url?: string | URL; // String from JSON, or URL object if converted
	/**
	 * Optional transport type: 'http' for Streamable HTTP, 'sse' for Server-Sent Events.
	 * If not specified, tries HTTP first, then falls back to SSE.
	 * If URL path contains '/sse', automatically uses SSE transport.
	 */
	type?: 'http' | 'sse';
	headers?: Record<string, string>;
	/**
	 * A program that prints the request headers as a JSON object of strings, run each time the client connects.
	 *
	 * A token written into `headers` lies in `mcp.json` in plain text, and that file goes to backups and sync.
	 * The helper's answer lives only in the memory of the running client: it reaches no file, no log and no guest
	 * agent. Its headers go over the literal ones. The command is an absolute path, run without a shell
	 */
	headersHelper?: {
		command: string;
		args?: string[];
		/** Variables of the helper's process, over the IDE's own; the critical names never apply, as for a server's `env` */
		env?: Record<string, string>;
		/**
		 * Changes whenever the credential behind the helper is re-issued. The helper is run on connect only, so a new
		 * value is what makes a running client reconnect and ask again
		 */
		revision?: string;
	};

	/**
	 * Tools of this server the agent may see and call, by their names on the server. Absent — all of them.
	 *
	 * Enforced here, before the call, not by trusting the server: tool annotations such as `readOnlyHint`
	 * are untrusted by the MCP spec, so a read-only profile is a list the user wrote, not a claim the server made.
	 */
	tools?: string[];

	/** Ordinary call deadline for this server; 0 disables it. Does not include waiting for a human's answer. */
	toolTimeoutMs?: number;
	/** Per-tool deadlines, stronger than `toolTimeoutMs`; 0 disables the bound for that tool. */
	toolTimeoutMsByName?: Record<string, number>;

	/**
	 * The entry stays in the file but the server is not started, in VibeIDE and in VibeIDEA alike.
	 * It switches the server off for good; the switch in the settings is VibeIDE's own and cannot override it.
	 */
	disabled?: boolean;
}

export interface MCPConfigFileJSON {
	mcpServers: Record<string, MCPConfigFileEntryJSON>;
}

/**
 * Names this window wants but cannot have: another window runs a server under the same name with a different launch.
 * Sent to that window alone. Servers live in the main process and are shared, so a name is one server for every window.
 */
export interface MCPNameConflicts {
	readonly names: readonly string[];
}

/**
 * A window's whole picture of the MCP servers it wants, sent to the main process. The window does not
 * say what changed — a reloaded window cannot know — and the main process compares the picture with
 * what actually runs (common/mcpReconcile.ts).
 */
export interface MCPSyncParams {
	/** Entries after Config Guard, the discovered memory server included. */
	readonly entries: Record<string, MCPConfigFileEntryJSON>;
	/** Whether each server should run, as the app-wide switch says: the same value in every window */
	readonly enabledOfName: Record<string, boolean>;
	/**
	 * Серверы, включённость которых этот проект переопределил. Отдельно от `enabledOfName`: глобальный
	 * переключатель общий, а проектное решение принадлежит окну и не должно гасить сервер у соседей
	 */
	readonly workspaceOverrideOfName: MCPWorkspaceOverrideOfName;
	/** This window's MCP Apps setting; clients announce MCP Apps while any window has it on. */
	readonly appsEnabled: boolean;
}


// SERVER EVENT TYPES ------------------------------------------

export type MCPServer = {
	// Command-based server properties
	tools: MCPTool[];
	status: 'loading' | 'success' | 'offline';
	command?: string;
	error?: string;
} | {
	tools?: undefined;
	status: 'error';
	command?: string;
	error: string;
};

export interface MCPServerOfName {
	[serverName: string]: MCPServer;
}

export type MCPServerEvent = {
	name: string;
	prevServer?: MCPServer;
	newServer?: MCPServer;
};
export type MCPServerEventResponse = { response: MCPServerEvent };

export interface MCPConfigFileParseErrorResponse {
	response: {
		type: 'config-file-error';
		error: string | null;
	};
}


// export type MCPServerResponse = MCPAddResponse | MCPUpdateResponse | MCPDeleteResponse | MCPLoadingResponse;

// Event parameter types
// export type MCPServerEventAddParam = { response: MCPAddResponse };
// export type MCPServerEventUpdateParam = { response: MCPUpdateResponse };
// export type MCPServerEventDeleteParam = { response: MCPDeleteResponse };
// export type MCPServerEventLoadingParam = { response: MCPLoadingResponse };

// Event Param union type
// export type MCPServerEventParam = MCPServerEventAddParam | MCPServerEventUpdateParam | MCPServerEventDeleteParam | MCPServerEventLoadingParam;

// TOOL CALL EVENT TYPES ------------------------------------------

type MCPToolResponseType = 'text' | 'image' | 'audio' | 'resource' | 'error';

export type ResponseImageTypes = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/svg+xml' | 'image/bmp' | 'image/tiff' | 'image/vnd.microsoft.icon';

export interface ImageData {
	data: string;
	mimeType: ResponseImageTypes;
}

interface MCPToolResponseBase {
	toolName: string;
	serverName?: string;
	event: MCPToolResponseType;
	text?: string;
	image?: ImageData;
	/** The whole `tools/call` result, kept for an MCP App that renders it (`ui/notifications/tool-result`). */
	callResult?: MCP.CallToolResult;
}

type MCPToolResponseConstraints = {
	'text': {
		image?: never;
		text: string;
	};
	'error': {
		image?: never;
		text: string;
	};
	'image': {
		text?: never;
		image: ImageData;
	};
	'audio': {
		text?: never;
		image?: never;
	};
	'resource': {
		text?: never;
		image?: never;
	};
};

type MCPToolEventResponse<T extends MCPToolResponseType> = Omit<MCPToolResponseBase, 'event' | keyof MCPToolResponseConstraints> & MCPToolResponseConstraints[T] & { event: T };

// Response types
export type MCPToolTextResponse = MCPToolEventResponse<'text'>;
export type MCPToolErrorResponse = MCPToolEventResponse<'error'>;
export type MCPToolImageResponse = MCPToolEventResponse<'image'>;
export type MCPToolAudioResponse = MCPToolEventResponse<'audio'>;
export type MCPToolResourceResponse = MCPToolEventResponse<'resource'>;
export type RawMCPToolCall = MCPToolTextResponse | MCPToolErrorResponse | MCPToolImageResponse | MCPToolAudioResponse | MCPToolResourceResponse;

export interface MCPToolCallParams {
	serverName: string;
	toolName: string;
	params: Record<string, unknown>;
}

/** `resources/read` on behalf of an MCP App of that server. */
export interface MCPReadResourceParams {
	serverName: string;
	uri: string;
}

/** Outcome of a request an MCP App makes through the host: the server's answer or the reason it failed. */
export type MCPAppRequestOutcome<T> = { ok: true; value: T } | { ok: false; error: string };



/**
 * Strip the `<server>_` prefix from a model-facing MCP tool name to obtain a
 * shorter label for UI display. The model-facing format is `<server>_<tool>`
 * (mcpService.getMCPTools builds it via sanitize), so dropping the first
 * `_`-separated segment yields the bare tool name. Returns the original name
 * unchanged if it contains no underscore (i.e. nothing to strip).
 */
export const removeMCPToolNamePrefix = (name: string) => {
	const stripped = name.split('_').slice(1).join('_');
	return stripped || name;
};
