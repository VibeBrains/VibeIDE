/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the License. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Что делать, когда карточка подтверждения в режиме «под присмотром» простояла без ответа.
 *
 * WHY настройка, а не смена поведения: одобрение по тайм-ауту — сегодняшнее поведение, и менять его
 * всем по чужой статье нельзя. Отказ включает себе тот, кто хочет, чтобы без него ничего не выполнялось.
 * Чтение без I/O: сервис передаёт сюда значение настройки в момент тайм-аута.
 */

export type SupervisedApprovalTimeoutBehaviour = 'approve' | 'reject';

/** Сколько карточка ждёт ответа в режиме «под присмотром». */
export const SUPERVISED_APPROVAL_TIMEOUT_MS = 30_000;

/** Значение настройки → поведение: всё, кроме явного `reject`, читается как умолчание. */
export function readSupervisedApprovalTimeout(value: unknown): SupervisedApprovalTimeoutBehaviour {
	return typeof value === 'string' && value.trim().toLowerCase() === 'reject' ? 'reject' : 'approve';
}

/** Решение, которое сервис принимает по тайм-ауту. */
export function decideOnSupervisedTimeout(behaviour: SupervisedApprovalTimeoutBehaviour): 'approved' | 'rejected' {
	return behaviour === 'reject' ? 'rejected' : 'approved';
}
