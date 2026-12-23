/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Доверие к внешнему агенту из `.vibe/agents.json`.
 *
 * Агент — это процесс, который запускает команду из файла проекта. Файл приезжает с репозиторием,
 * поэтому согласие человека относится не к id агента, а к тому, что именно запускается: команда,
 * аргументы, окружение, рабочая папка и набор MCP-серверов. Изменилась хотя бы одна часть —
 * одобрение больше не действует, и агент снова спрашивает.
 *
 * Отпечаток не хранит сами значения: в хранилище остаётся только SHA-256 от их формы. Секреты из
 * `env` и заголовков MCP-серверов в запись не попадают.
 */

import { IAcpAgentLaunch } from './acpTypes.js';

/** Ключ согласий в хранилище рабочей папки. */
export const AGENT_TRUST_STORAGE_KEY = 'vibeide.acp.trustedAgents';

/** Сколько hex-символов SHA-256 оставляем: этого с запасом хватает отпечатку запуска. */
const FINGERPRINT_HEX_CHARS = 32;

const FIELD_SEPARATOR = '\x1f';
const RECORD_SEPARATOR = '\x1e';

export interface IAcpAgentTrustEntry {
	/** Id агента в `.vibe/agents.json`. */
	readonly agentId: string;
	/** Отпечаток того, что запускается; меняется вместе с командой и её окружением. */
	readonly fingerprint: string;
	/** Когда человек одобрил запуск, мс эпохи. */
	readonly approvedAt: number;
}

export type AcpAgentTrustStore = Readonly<Record<string, IAcpAgentTrustEntry>>;

const EMPTY_TRUST: AcpAgentTrustStore = Object.freeze({});

/** Объект с отсортированными ключами: порядок полей в mcp.json не должен менять отпечаток. */
function canonical(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(canonical);
	}
	if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(record).sort()) {
			out[key] = canonical(record[key]);
		}
		return out;
	}
	return value;
}

/**
 * Что именно одобряет человек. Имя для показа и выбранные им настройки сессии в форму не входят:
 * переименование агента или смена модели не меняют процесс, который запускается.
 */
export function agentLaunchShape(launch: IAcpAgentLaunch): string {
	const env = Object.entries(launch.env ?? {})
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([key, value]) => `${key}=${value}`)
		.join(FIELD_SEPARATOR);
	const servers = (launch.mcpServers ?? [])
		.map(server => JSON.stringify(canonical(server)))
		.sort()
		.join(FIELD_SEPARATOR);
	return [
		launch.command,
		(launch.args ?? []).join(FIELD_SEPARATOR),
		launch.cwd,
		env,
		servers,
	].join(RECORD_SEPARATOR);
}

/** SHA-256 от формы запуска, обрезанный до 128 бит. */
export async function agentLaunchFingerprint(launch: IAcpAgentLaunch): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(agentLaunchShape(launch)));
	return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('').slice(0, FINGERPRINT_HEX_CHARS);
}

/** Хранилище читается терпимо: чужая форма записи отбрасывается, а не ломает запуск всех агентов. */
export function decodeAgentTrustStore(raw: string | undefined): AcpAgentTrustStore {
	if (!raw) { return EMPTY_TRUST; }
	try {
		const value: unknown = JSON.parse(raw);
		if (!value || typeof value !== 'object' || Array.isArray(value)) { return EMPTY_TRUST; }
		const result: Record<string, IAcpAgentTrustEntry> = {};
		for (const [agentId, entry] of Object.entries(value as Record<string, unknown>)) {
			if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { continue; }
			const record = entry as Record<string, unknown>;
			const fingerprint = record['fingerprint'];
			const approvedAt = record['approvedAt'];
			if (typeof fingerprint !== 'string' || !fingerprint || typeof approvedAt !== 'number' || !Number.isFinite(approvedAt)) { continue; }
			const storedId = record['agentId'];
			if (storedId !== undefined && typeof storedId !== 'string') { continue; }
			result[agentId] = { agentId, fingerprint, approvedAt };
		}
		return result;
	} catch {
		return EMPTY_TRUST;
	}
}

export function encodeAgentTrustStore(store: AcpAgentTrustStore): string {
	return JSON.stringify(store);
}

export function isAgentLaunchTrusted(store: AcpAgentTrustStore, agentId: string, fingerprint: string): boolean {
	const entry = store[agentId];
	return !!entry && entry.fingerprint === fingerprint;
}

export function withTrustedAgent(store: AcpAgentTrustStore, agentId: string, fingerprint: string, approvedAt: number): AcpAgentTrustStore {
	return { ...store, [agentId]: { agentId, fingerprint, approvedAt } };
}

export function withoutTrustedAgent(store: AcpAgentTrustStore, agentId: string): AcpAgentTrustStore {
	if (!store[agentId]) { return store; }
	const next = { ...store };
	delete next[agentId];
	return next;
}
