/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	AgentObservationGuestInput, AgentObservationRoleInput, buildAgentObservationRows, buildGuestObservationRows, buildRoleObservationRows,
	countActiveAgentObservationRows, describeGuestObservationState, describeRoleObservationState,
} from '../../common/agentObservation.js';

/**
 * Окно наблюдения за агентами только показывает то, что уже знают сервисы ролей и гостей ACP.
 * Здесь проверяется перевод состояния в подпись и порядок строк — то, что видит человек.
 */
suite('agentObservation — окно наблюдения за агентами', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const role = (over: Partial<AgentObservationRoleInput>): AgentObservationRoleInput => ({
		id: 'r1',
		roleName: 'Разведчик',
		status: 'running',
		goal: 'Найти точку входа',
		...over,
	});

	const guest = (over: Partial<AgentObservationGuestInput>): AgentObservationGuestInput => ({
		sessionId: 's1',
		agentName: 'Claude Agent',
		busy: false,
		disconnected: false,
		reconnecting: false,
		pendingPermissions: 0,
		configuring: false,
		...over,
	});

	test('состояния роли переведены словами', () => {
		assert.strictEqual(describeRoleObservationState('pending'), 'ожидает');
		assert.strictEqual(describeRoleObservationState('running'), 'работает');
		assert.strictEqual(describeRoleObservationState('completed'), 'завершена');
		assert.strictEqual(describeRoleObservationState('failed'), 'ошибка');
		assert.strictEqual(describeRoleObservationState('stopped'), 'остановлена');
		assert.strictEqual(describeRoleObservationState('skipped'), 'пропущена');
		assert.strictEqual(describeRoleObservationState('disposed'), 'снята');
	});

	test('строка роли: имя из пресета, состояние, цель и ход работы', () => {
		const rows = buildRoleObservationRows([
			role({ liveStepsDone: 2, maxSteps: 5, liveTokensUsed: 1200, tokenQuota: 8000 }),
			role({ id: 'r2', roleName: 'Ревьюер', status: 'completed', goal: 'Проверить diff' }),
		]);
		assert.deepStrictEqual(rows[0], {
			id: 'r1',
			group: 'role',
			title: 'Разведчик',
			state: 'работает',
			detail: 'Найти точку входа · шаги: 2 из 5 · токены: 1200 из 8000',
			active: true,
			isError: false,
		});
		assert.strictEqual(rows[1].state, 'завершена');
		assert.strictEqual(rows[1].detail, 'Проверить diff');
		assert.strictEqual(rows[1].active, false);
		assert.strictEqual(rows[1].isError, false);
	});

	test('ожидающая роль считается активной, лишних подробностей без счётчиков нет', () => {
		const rows = buildRoleObservationRows([role({ status: 'pending', goal: '  ' })]);
		assert.strictEqual(rows[0].active, true);
		assert.strictEqual(rows[0].detail, '');

		const failed = buildRoleObservationRows([role({ status: 'failed' })]);
		assert.strictEqual(failed[0].state, 'ошибка');
		assert.strictEqual(failed[0].isError, true);
		assert.strictEqual(failed[0].active, false);
	});

	test('состояние гостя ACP: важность потери связи, вопроса и работы', () => {
		const base = guest({});
		assert.strictEqual(describeGuestObservationState(base), 'готова');
		assert.strictEqual(describeGuestObservationState(guest({ configuring: true })), 'применяет настройки');
		assert.strictEqual(describeGuestObservationState(guest({ error: 'сбой' })), 'ошибка');
		assert.strictEqual(describeGuestObservationState(guest({ busy: true })), 'работает');
		assert.strictEqual(describeGuestObservationState(guest({ busy: true, pendingPermissions: 2 })), 'ждёт разрешения');
		assert.strictEqual(describeGuestObservationState(guest({ busy: true, pendingPermissions: 2, disconnected: true })), 'соединение потеряно');
		assert.strictEqual(describeGuestObservationState(guest({ disconnected: true, reconnecting: true })), 'переподключение');
	});

	test('строка гостя: имя агента, состояние, вопросы и ошибка', () => {
		const rows = buildGuestObservationRows([
			guest({ pendingPermissions: 2, error: 'таймаут' }),
			guest({ sessionId: 's2', agentName: 'Codex', busy: true }),
			guest({ sessionId: 's3', agentName: 'Junie', disconnected: true }),
		]);
		assert.deepStrictEqual(rows[0], {
			id: 's1',
			group: 'guest',
			title: 'Claude Agent',
			state: 'ждёт разрешения',
			detail: 'вопросов к человеку: 2 · таймаут',
			active: true,
			isError: false,
		});
		assert.strictEqual(rows[1].active, true);
		assert.strictEqual(rows[1].state, 'работает');
		assert.strictEqual(rows[2].active, false, 'потеря связи без переподключения — не работа');

		const err = buildGuestObservationRows([guest({ error: 'сбой' })])[0];
		assert.strictEqual(err.state, 'ошибка');
		assert.strictEqual(err.isError, true);
		assert.strictEqual(err.detail, 'сбой');
	});

	test('общий список: сначала роли, потом гости; считается число строк в работе', () => {
		const rows = buildAgentObservationRows({
			roles: [role({ id: 'r1', status: 'running' }), role({ id: 'r2', status: 'failed' })],
			guests: [guest({ sessionId: 's1', busy: true }), guest({ sessionId: 's2' })],
		});
		assert.deepStrictEqual(rows.map(row => `${row.group}:${row.id}`), ['role:r1', 'role:r2', 'guest:s1', 'guest:s2']);
		assert.strictEqual(countActiveAgentObservationRows(rows), 2);
	});
});
