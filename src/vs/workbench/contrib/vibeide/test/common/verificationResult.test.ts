/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { suite, test } from 'mocha';
import { verificationPassed } from '../../common/verificationResult.js';
import { verifyGateNudge } from '../../common/agentNudges.js';

suite('verificationResult', () => {
	test('unknown не даёт считать проверку успешной', () => {
		assert.strictEqual(verificationPassed({ passed: true, unknowns: [], artifacts: [] }), true);
		assert.strictEqual(verificationPassed({ passed: true, unknowns: ['Скриншот не получен'], artifacts: [] }), false);
	});

	test('агент получает непроверенное и артефакты отдельными полями текста', () => {
		const text = verifyGateNudge('npm test', null, 1, 3, 'лог', ['Таймаут'], ['/tmp/verify.log']);
		assert.ok(text.includes('- Таймаут'));
		assert.ok(text.includes('- /tmp/verify.log'));
	});
});
