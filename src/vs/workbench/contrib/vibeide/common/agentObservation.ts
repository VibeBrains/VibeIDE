/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import type { SubagentStatus } from './vibeSubagentService.js';

/**
 * Что показывает окно наблюдения за агентами: строки запущенных ролей и гостей ACP с состоянием.
 *
 * Данные окно не заводит и не меняет — оно только переводит записи уже существующих сервисов
 * (роли — `IVibeSubagentService`, гости ACP — `IVibeAcpSessionsService`) в строки для показа.
 * Поэтому перевод состояния в русскую подпись и сборка подробностей живут здесь, без окна и без DOM:
 * их можно проверить тестом, а окно (`vibeAgentsWindowService.ts`) только рисует готовые строки.
 */

export type AgentObservationGroup = 'role' | 'guest';

export interface AgentObservationRoleInput {
	readonly id: string;
	/** Имя роли из реестра пресетов (например, «Разведчик») */
	readonly roleName: string;
	readonly status: SubagentStatus;
	readonly goal: string;
	readonly liveStepsDone?: number;
	readonly maxSteps?: number;
	readonly liveTokensUsed?: number;
	readonly tokenQuota?: number;
}

export interface AgentObservationGuestInput {
	readonly sessionId: string;
	readonly agentName: string;
	readonly busy: boolean;
	readonly disconnected: boolean;
	readonly reconnecting: boolean;
	readonly pendingPermissions: number;
	readonly configuring: boolean;
	readonly error?: string;
}

export interface AgentObservationRow {
	readonly id: string;
	readonly group: AgentObservationGroup;
	readonly title: string;
	readonly state: string;
	readonly detail: string;
	/** Идёт ли работа прямо сейчас: такие строки окно выделяет */
	readonly active: boolean;
	/** Состояние — ошибка: окно красит его цветом ошибки */
	readonly isError: boolean;
}

export interface AgentObservationInput {
	readonly roles: readonly AgentObservationRoleInput[];
	readonly guests: readonly AgentObservationGuestInput[];
}

/** Состояние роли словами: статусы те же, что у `SubagentStatus` */
export function describeRoleObservationState(status: SubagentStatus): string {
	switch (status) {
		case 'pending': return localize('vibeide.agentWindow.state.pending', "ожидает");
		case 'running': return localize('vibeide.agentWindow.state.running', "работает");
		case 'completed': return localize('vibeide.agentWindow.state.completed', "завершена");
		case 'failed': return localize('vibeide.agentWindow.state.failed', "ошибка");
		case 'stopped': return localize('vibeide.agentWindow.state.stopped', "остановлена");
		case 'skipped': return localize('vibeide.agentWindow.state.skipped', "пропущена");
		case 'disposed': return localize('vibeide.agentWindow.state.disposed', "снята");
	}
}

/**
 * Состояние гостя ACP словами. Порядок проверок — порядок важности для человека:
 * потеря связи важнее вопроса о разрешении, вопрос важнее того, что гость просто занят.
 */
export function describeGuestObservationState(guest: AgentObservationGuestInput): string {
	if (guest.reconnecting) {
		return localize('vibeide.agentWindow.guest.reconnecting', "переподключение");
	}
	if (guest.disconnected) {
		return localize('vibeide.agentWindow.guest.disconnected', "соединение потеряно");
	}
	if (guest.pendingPermissions > 0) {
		return localize('vibeide.agentWindow.guest.waiting', "ждёт разрешения");
	}
	if (guest.busy) {
		return localize('vibeide.agentWindow.guest.busy', "работает");
	}
	if (guest.configuring) {
		return localize('vibeide.agentWindow.guest.configuring', "применяет настройки");
	}
	if (guest.error) {
		return localize('vibeide.agentWindow.guest.error', "ошибка");
	}
	return localize('vibeide.agentWindow.guest.idle', "готова");
}

function describeRoleDetail(role: AgentObservationRoleInput): string {
	const parts: string[] = [];
	const goal = role.goal.trim();
	if (goal) {
		parts.push(goal);
	}
	if (role.liveStepsDone !== undefined && role.maxSteps !== undefined) {
		parts.push(localize('vibeide.agentWindow.role.steps', "шаги: {0} из {1}", role.liveStepsDone, role.maxSteps));
	}
	if (role.liveTokensUsed !== undefined && role.tokenQuota !== undefined) {
		parts.push(localize('vibeide.agentWindow.role.tokens', "токены: {0} из {1}", role.liveTokensUsed, role.tokenQuota));
	}
	return parts.join(' · ');
}

function describeGuestDetail(guest: AgentObservationGuestInput): string {
	const parts: string[] = [];
	if (guest.pendingPermissions > 0) {
		parts.push(localize('vibeide.agentWindow.guest.pending', "вопросов к человеку: {0}", guest.pendingPermissions));
	}
	if (guest.error) {
		parts.push(guest.error);
	}
	return parts.join(' · ');
}

/** Строки ролей в порядке реестра: окно не сортирует их по-своему, чтобы строки не перескакивали */
export function buildRoleObservationRows(roles: readonly AgentObservationRoleInput[]): AgentObservationRow[] {
	return roles.map(role => ({
		id: role.id,
		group: 'role',
		title: role.roleName,
		state: describeRoleObservationState(role.status),
		detail: describeRoleDetail(role),
		active: role.status === 'pending' || role.status === 'running',
		isError: role.status === 'failed',
	}));
}

/** Строки гостей ACP в порядке открытия сессий */
export function buildGuestObservationRows(guests: readonly AgentObservationGuestInput[]): AgentObservationRow[] {
	return guests.map(guest => ({
		id: guest.sessionId,
		group: 'guest',
		title: guest.agentName,
		state: describeGuestObservationState(guest),
		detail: describeGuestDetail(guest),
		active: guest.busy || guest.reconnecting || guest.pendingPermissions > 0,
		isError: !!guest.error && !guest.reconnecting && !guest.disconnected && guest.pendingPermissions === 0 && !guest.busy && !guest.configuring,
	}));
}

/** Все строки окна: сначала роли, потом гости ACP */
export function buildAgentObservationRows(input: AgentObservationInput): AgentObservationRow[] {
	return [...buildRoleObservationRows(input.roles), ...buildGuestObservationRows(input.guests)];
}

/** Сколько строк сейчас в работе — для заголовка окна */
export function countActiveAgentObservationRows(rows: readonly AgentObservationRow[]): number {
	return rows.filter(row => row.active).length;
}
