/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the LICENSE.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { showTokenCostEntry } from '../../common/tokenCostVisibility.js';

suite('tokenCostVisibility', () => {
	test('модель с ценой — элемент показан', () => {
		assert.strictEqual(showTokenCostEntry({ inputPer1kTokens: 0.003 }), true);
	});

	test('модель без цены — элемент скрыт', () => {
		assert.strictEqual(showTokenCostEntry(undefined), false);
		assert.strictEqual(showTokenCostEntry(null), false);
	});
});
