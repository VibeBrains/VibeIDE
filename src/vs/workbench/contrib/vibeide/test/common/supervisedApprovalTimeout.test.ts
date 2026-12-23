/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the License. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { decideOnSupervisedTimeout, readSupervisedApprovalTimeout } from '../../common/supervisedApprovalTimeout.js';

/**
 * Поведение подтверждения по тайм-ауту в режиме «под присмотром».
 *
 * По умолчанию — как было (одобрение): настройка меняет поведение только того, кто её включил.
 * Любое незнакомое значение — тоже умолчание: опечатка в настройках не должна молча гасить ход.
 */
suite('supervisedApprovalTimeout — подтверждение по тайм-ауту под присмотром', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('умолчание и незнакомые значения читаются как «одобрить»', () => {
		assert.deepStrictEqual(
			[undefined, null, '', 'approve', 'APPROVE', 'denyy', 0, true, {}].map(readSupervisedApprovalTimeout),
			['approve', 'approve', 'approve', 'approve', 'approve', 'approve', 'approve', 'approve', 'approve']);
	});

	test('только явное «reject» читается как «отказать»', () => {
		assert.deepStrictEqual(
			['reject', 'Reject', 'REJECT'].map(readSupervisedApprovalTimeout),
			['reject', 'reject', 'reject']);
	});

	test('по тайм-ауту решение следует настройке', () => {
		assert.deepStrictEqual(
			[decideOnSupervisedTimeout('approve'), decideOnSupervisedTimeout('reject')],
			['approved', 'rejected']);
	});
});
