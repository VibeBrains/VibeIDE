/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Bearer tokens of the editor's MCP server: one session, two names
 *
 * The agent's config carries a stand-in token rather than the session token itself, so a Bash sandbox or an
 * orchestration step that echoes or forwards its environment does not hold the real session credential; both
 * tokens name the same session and stop working together when it ends. This follows the stand-in token idea of
 * Claude Code 2.1.353 `--hide-token-from-sandbox` (по сводке 19.12.2026).
 *
 * The module is pure so the token rules are checked from `test/common/`: sockets and random bytes stay in the
 * main-process service, which passes its own generator in.
 */

import { secretEquals } from '../../../../../base/common/loopbackAdmission.js';

/** Which window and which load of it a token belongs to */
export interface IIdeMcpTokenOwner {
	readonly windowId: number;
	readonly instanceId: string;
}

/** One issued session: the token kept for withdrawing it, the stand-in handed to the agent, and whose they are */
export interface IIdeMcpTokenEntry {
	readonly token: string;
	readonly standInToken: string;
	readonly owner: IIdeMcpTokenOwner;
}

/** Resolved caller of a tool call: the session token is the key pending calls are tracked under */
export interface IIdeMcpTokenCaller {
	readonly token: string;
	readonly owner: IIdeMcpTokenOwner;
}

export class IdeMcpTokenRegistry {

	/** Keyed by the session token; the stand-in is found by walking the entries */
	private readonly _entries = new Map<string, IIdeMcpTokenEntry>();

	get size(): number {
		return this._entries.size;
	}

	issue(owner: IIdeMcpTokenOwner, makeToken: () => string): IIdeMcpTokenEntry {
		const token = makeToken();
		let standInToken = makeToken();
		// A generator that repeats itself must not make the stand-in equal to the session token
		while (standInToken === token) {
			standInToken = makeToken();
		}
		const entry: IIdeMcpTokenEntry = { token, standInToken, owner };
		this._entries.set(token, entry);
		return entry;
	}

	/** The owner of the bearer token in the request; every token is compared, so timing does not tell which one was close */
	resolve(authorization: string | undefined): IIdeMcpTokenCaller | undefined {
		const prefix = 'bearer ';
		const header = authorization ?? '';
		if (header.slice(0, prefix.length).toLowerCase() !== prefix) {
			return undefined;
		}
		const given = header.slice(prefix.length).trim();
		let found: IIdeMcpTokenCaller | undefined;
		for (const entry of this._entries.values()) {
			if (secretEquals(given, entry.token) || secretEquals(given, entry.standInToken)) {
				found = { token: entry.token, owner: entry.owner };
			}
		}
		return found;
	}

	/** Withdraw by the session token or by its stand-in: the whole session goes */
	revoke(token: string): IIdeMcpTokenEntry | undefined {
		for (const [primary, entry] of this._entries) {
			if (secretEquals(token, primary) || secretEquals(token, entry.standInToken)) {
				this._entries.delete(primary);
				return entry;
			}
		}
		return undefined;
	}

	/** A closed window leaves no one to answer: withdraw every entry of that window */
	revokeWindow(windowId: number): readonly IIdeMcpTokenEntry[] {
		const gone: IIdeMcpTokenEntry[] = [];
		for (const [primary, entry] of this._entries) {
			if (entry.owner.windowId === windowId) {
				this._entries.delete(primary);
				gone.push(entry);
			}
		}
		return gone;
	}

	clear(): void {
		this._entries.clear();
	}
}
