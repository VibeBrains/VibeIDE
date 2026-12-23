/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * What the audit log records about a guest — an external agent that speaks ACP inside the editor.
 *
 * The guest asks before an edit and reads and writes files through us, yet its work used to reach
 * only the activity feed: a view, not a record — no hash chain, no export, no actor. The audit log
 * answers «who did what to which file» after the fact, and a guest that edits the project is exactly
 * the actor that question is about.
 *
 * The rule is the one already applied to our own agent (`toolCallAudit.ts`): arguments and command
 * lines never travel. An ACP title is written by the guest itself, and for an `execute` call it
 * usually is the command line, so an `execute` title is dropped; any other title goes through the
 * line redactor and is capped. The programmatic `name` is kept as a label only: ACP declares it
 * opaque, informational metadata that grants nothing, and nothing here decides anything by it.
 */

import { AuditEvent } from '../auditLogService.js';
import type { GuestFailureClass } from '../llmErrorRetry.js';
import { redactStreamForAudit } from '../commandsAuditPrivacy.js';
import { AcpCompactionStatus, AcpNoticeSeverity, AcpReconnectMode, AcpToolStatus, IAcpDiff } from './acpProtocol.js';
import { AcpGrant, AcpPermissionMode } from './acpPermissionPolicy.js';

/** Longest guest-written text kept. Beyond this a title is a payload, not a label. */
const MAX_TEXT_LEN = 200;

/** The ACP tool kind whose title is a command line rather than a description. */
const COMMAND_TOOL_KIND = 'execute';

/** Which guest and which of its sessions an event belongs to. */
export interface IAcpAuditScope {
	/** The agent's id in `.vibe/agents.json`. */
	readonly agentId: string;
	readonly sessionId: string;
}

/** A tool call as the session log has accumulated it by the time it settled. */
export interface IAcpToolAuditInput extends IAcpAuditScope {
	readonly toolCallId: string;
	readonly title: string;
	readonly name: string;
	readonly toolKind: string;
	readonly status: AcpToolStatus;
	readonly paths: readonly string[];
	readonly diffs: readonly IAcpDiff[];
}

/**
 * How the person answered the guest.
 *
 * Read from the kind of the option picked, not from the fact that one was picked: the options are
 * the guest's own, and one of them may well mean «no». Our own «deny» button answers with a
 * cancellation, which ACP treats as a refusal of its own kind.
 */
export type AcpPermissionOutcome = 'allowed' | 'rejected' | 'cancelled' | 'selected';

export interface IAcpPermissionAuditInput extends IAcpAuditScope {
	readonly toolCallId: string;
	readonly title: string;
	readonly name: string;
	readonly toolKind: string;
	readonly paths: readonly string[];
	/** The kind of the option picked (`allow_once`, `reject_always`…); absent when refused by cancelling. */
	readonly optionKind: string | undefined;
	/**
	 * Who answered. A person by default; `policy` when the conversation's mode or a permission the person gave for the
	 * session answered by itself — the log must still say that no one looked at this one
	 */
	readonly decidedBy?: 'human' | 'policy';
	/** Why the policy answered (`grant`, `modeAuto`, `modeEdits`); only with `decidedBy: 'policy'` */
	readonly reason?: string;
}

export type AcpSessionPhase = 'started' | 'ended' | 'failed' | 'reconnected';

/**
 * Расширение прав гостя: человек выдал разрешение на сессию или расширил режим.
 * Это отдельная запись, а не повтор ответа на вопрос: по аудиту должно быть видно, когда
 * границы стали шире и кто их расширил.
 */
export type AcpPermissionExpansion =
	| {
		readonly kind: 'grant';
		readonly grant: AcpGrant;
		readonly toolCallId?: string;
		readonly title?: string;
		readonly toolKind?: string;
	}
	| {
		readonly kind: 'mode';
		readonly mode: AcpPermissionMode;
		readonly previousMode: AcpPermissionMode;
	};

export interface IAcpPermissionExpansionAuditInput extends IAcpAuditScope {
	readonly expansion: AcpPermissionExpansion;
}

export type AcpTrustOutcome = 'granted' | 'refused';

/** Доверие к запуску агента из `.vibe/agents.json`: кто одобрил и что именно запускается. */
export interface IAcpTrustAuditInput {
	readonly agentId: string;
	readonly fingerprint: string;
	readonly outcome: AcpTrustOutcome;
}

export interface IAcpSessionAuditInput extends IAcpAuditScope {
	readonly phase: AcpSessionPhase;
	readonly reconnectMode?: AcpReconnectMode;
	readonly error?: string;
}

/** Живое уведомление гостя: текст его же пера, поэтому через тот же редектор и тот же потолок */
export interface IAcpNoticeAuditInput extends IAcpAuditScope {
	readonly severity: AcpNoticeSeverity;
	readonly title: string;
	readonly description?: string;
}

/** Жизненная граница сжатия контекста: пишется один раз — на терминальном кадре сущности */
export interface IAcpCompactionAuditInput extends IAcpAuditScope {
	readonly compactionId: string;
	readonly status: AcpCompactionStatus;
	readonly summary?: string;
	readonly error?: string;
}

/** A guest-written title fit for the log, or nothing when the title is a command line. */
export function auditableTitle(title: string, toolKind: string): string | undefined {
	if (!title || toolKind === COMMAND_TOOL_KIND) {
		return undefined;
	}
	return capText(title);
}

/** A settled tool call of a guest. Only `completed` and `failed` settle a call. */
export function buildAcpToolCallAudit(input: IAcpToolAuditInput, ts: number): AuditEvent {
	const title = auditableTitle(input.title, input.toolKind);
	return {
		ts,
		actor: 'guest',
		actorId: input.agentId,
		action: 'acp_tool_call',
		traceId: input.sessionId,
		toolCallId: input.toolCallId,
		ok: input.status === 'completed',
		...(input.paths.length > 0 ? { files: [...input.paths] } : {}),
		...(input.diffs.length > 0 ? { diffStats: diffStatsOf(input.diffs) } : {}),
		meta: {
			...(input.name ? { name: input.name } : {}),
			...(title ? { title } : {}),
			...(input.toolKind ? { toolKind: input.toolKind } : {}),
			status: input.status,
		},
	};
}

/** The answer to a guest's request: usually the person's, so the guest travels in `meta`; an automatic one is the system's. */
export function buildAcpPermissionAudit(input: IAcpPermissionAuditInput, ts: number): AuditEvent {
	const title = auditableTitle(input.title, input.toolKind);
	const outcome = permissionOutcomeOf(input.optionKind);
	const byPolicy = input.decidedBy === 'policy';
	return {
		ts,
		actor: byPolicy ? 'system' : 'human',
		action: 'acp_permission',
		traceId: input.sessionId,
		...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
		ok: outcome === 'allowed',
		...(input.paths.length > 0 ? { files: [...input.paths] } : {}),
		meta: {
			agentId: input.agentId,
			outcome,
			...(byPolicy ? { decidedBy: 'policy', ...(input.reason ? { reason: input.reason } : {}) } : {}),
			...(input.optionKind ? { optionKind: input.optionKind } : {}),
			...(input.name ? { name: input.name } : {}),
			...(title ? { title } : {}),
			...(input.toolKind ? { toolKind: input.toolKind } : {}),
		},
	};
}

const PERMISSION_MODE_RANK: Readonly<Record<AcpPermissionMode, number>> = {
	// План и ручной режим ничего не разрешают сами; правки шире, автопилот — самый широкий.
	plan: 0,
	manual: 0,
	edits: 1,
	auto: 2,
};

/** Расширяет ли новый режим права гостя по сравнению с прежним. Сужение в аудит расширений не пишется. */
export function isPermissionModeExpansion(previousMode: AcpPermissionMode, mode: AcpPermissionMode): boolean {
	return PERMISSION_MODE_RANK[mode] > PERMISSION_MODE_RANK[previousMode];
}

/**
 * Расширение прав: выданное на сессию разрешение или более широкий режим.
 * Человек — автор расширения, поэтому запись идёт от его имени; команда и заголовок проходят
 * те же правила, что и в ответе на вопрос (заголовок `execute` — это командная строка, его нет).
 */
export function buildAcpPermissionExpansionAudit(input: IAcpPermissionExpansionAuditInput, ts: number): AuditEvent {
	const expansion = input.expansion;
	if (expansion.kind === 'mode') {
		return {
			ts,
			actor: 'human',
			action: 'acp_permission_expansion',
			traceId: input.sessionId,
			ok: true,
			meta: {
				agentId: input.agentId,
				kind: 'mode',
				mode: expansion.mode,
				previousMode: expansion.previousMode,
			},
		};
	}
	const title = expansion.title ? auditableTitle(expansion.title, expansion.toolKind ?? '') : undefined;
	const grant = expansion.grant;
	return {
		ts,
		actor: 'human',
		action: 'acp_permission_expansion',
		traceId: input.sessionId,
		...(expansion.toolCallId ? { toolCallId: expansion.toolCallId } : {}),
		ok: true,
		meta: {
			agentId: input.agentId,
			kind: 'grant',
			grantKind: grant.kind,
			...(grant.kind === 'tool' ? { tool: grant.tool } : {}),
			...(grant.kind === 'command' ? { prefix: grant.prefix } : {}),
			...(grant.kind === 'folder' ? { folder: grant.folder } : {}),
			...(title ? { title } : {}),
			...(expansion.toolKind ? { toolKind: expansion.toolKind } : {}),
		},
	};
}

/** Доверие к запуску: кто-то человек подтвердил или отказал, отпечаток launch-формы — коротко. */
export function buildAcpTrustAudit(input: IAcpTrustAuditInput, ts: number): AuditEvent {
	return {
		ts,
		actor: 'human',
		action: 'acp_trust',
		ok: input.outcome === 'granted',
		meta: {
			agentId: input.agentId,
			outcome: input.outcome,
			fingerprint: input.fingerprint.slice(0, 8),
		},
	};
}

/**
 * A session boundary. The person opens, closes and reconnects a session; a broken connection is
 * the guest's own event, and its error text is ours but may quote the guest, so it is redacted too.
 */
export function buildAcpSessionAudit(input: IAcpSessionAuditInput, ts: number): AuditEvent {
	const byGuest = input.phase === 'failed';
	return {
		ts,
		actor: byGuest ? 'guest' : 'human',
		...(byGuest ? { actorId: input.agentId } : {}),
		action: 'acp_session',
		traceId: input.sessionId,
		ok: !byGuest,
		meta: {
			phase: input.phase,
			...(byGuest ? {} : { agentId: input.agentId }),
			...(input.reconnectMode ? { reconnectMode: input.reconnectMode } : {}),
			...(input.error ? { error: capText(input.error) } : {}),
		},
	};
}

export function permissionOutcomeOf(optionKind: string | undefined): AcpPermissionOutcome {
	if (!optionKind) {
		return 'cancelled';
	}
	if (optionKind.startsWith('allow')) {
		return 'allowed';
	}
	if (optionKind.startsWith('reject')) {
		return 'rejected';
	}
	return 'selected';
}

/** Сбой хода гостя у провайдера и восстановление после него: класс причины важнее сырой строки ошибки */
export type AcpTurnOutcome = 'failed' | 'recovered';

export interface IAcpTurnAuditInput extends IAcpAuditScope {
	readonly outcome: AcpTurnOutcome;
	readonly failureClass?: GuestFailureClass;
	readonly timeoutMs?: number;
	readonly error?: string;
}

export function buildAcpTurnAudit(input: IAcpTurnAuditInput, ts: number): AuditEvent {
	return {
		ts,
		actor: 'guest',
		actorId: input.agentId,
		action: 'acp_turn',
		traceId: input.sessionId,
		ok: input.outcome === 'recovered',
		meta: {
			outcome: input.outcome,
			...(input.failureClass ? { failureClass: input.failureClass } : {}),
			...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
			...(input.error ? { error: capText(input.error) } : {}),
		},
	};
}

/** Живое уведомление гостя: fire-and-forget по протоколу, поэтому записывается как факт, без ok/not-ok */
export function buildAcpNoticeAudit(input: IAcpNoticeAuditInput, ts: number): AuditEvent {
	return {
		ts,
		actor: 'guest',
		actorId: input.agentId,
		action: 'acp_notice',
		traceId: input.sessionId,
		ok: true,
		meta: {
			severity: input.severity,
			title: capText(input.title),
			...(input.description ? { description: capText(input.description) } : {}),
		},
	};
}

/**
 * Терминальная граница сжатия контекста. Сам факт сжатия — `ok`; неудача видна по `status` и
 * `error`. Сводка в журнал не кладётся: это содержимое разговора, а аудит — кто и что сделал
 */
export function buildAcpCompactionAudit(input: IAcpCompactionAuditInput, ts: number): AuditEvent {
	return {
		ts,
		actor: 'guest',
		actorId: input.agentId,
		action: 'acp_compaction',
		traceId: input.sessionId,
		toolCallId: input.compactionId,
		ok: input.status !== 'failed',
		meta: {
			status: input.status,
			...(input.error ? { error: capText(input.error) } : {}),
		},
	};
}

/** Lines removed and added per file, as the editor journal already counts them. */
function diffStatsOf(diffs: readonly IAcpDiff[]): { linesAdded: number; linesRemoved: number; hunks: number } {
	let linesAdded = 0;
	let linesRemoved = 0;
	for (const diff of diffs) {
		linesRemoved += countLines(diff.oldText);
		linesAdded += countLines(diff.newText);
	}
	return { linesAdded, linesRemoved, hunks: diffs.length };
}

/** An empty text is zero lines: that is how creating a file and clearing one look. */
const countLines = (text: string): number => (text ? text.split('\n').length : 0);

function capText(text: string): string {
	const redacted = redactStreamForAudit(text.replace(/\s*\n\s*/g, ' ').trim());
	return redacted.length > MAX_TEXT_LEN ? `${redacted.slice(0, MAX_TEXT_LEN)}…` : redacted;
}
