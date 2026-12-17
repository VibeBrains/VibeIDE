/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the License.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { cacheMissPenalty, deserializeHarnessMetrics, EMPTY_HARNESS_METRICS, noteCappedOutput, noteToolSearchLoad, noteTurn, serializeHarnessMetrics } from '../../common/harnessMetrics.js';

suite('harnessMetrics', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('обрезанный вывод: число, сумма и максимум длины до обрезки', () => {
		const m = noteCappedOutput(noteCappedOutput(EMPTY_HARNESS_METRICS, 180_000), 120_000);
		assert.deepStrictEqual(m.cappedOutputs, { count: 2, charsBeforeSum: 300_000, charsBeforeMax: 180_000 });
		assert.strictEqual(noteCappedOutput(m, Number.NaN).cappedOutputs.charsBeforeSum, 300_000);
	});

	test('ответ относится к «после подгрузки», если с прошлого ответа в треде была подгрузка; штраф кеша считается только при достаточном числе ответов', () => {
		let m = noteTurn(EMPTY_HARNESS_METRICS, true, 0);
		assert.strictEqual(cacheMissPenalty(m), undefined);
		for (let i = 0; i < 10; i++) { m = noteTurn(m, false, 0); }
		m = noteToolSearchLoad(m);
		for (let i = 0; i < 10; i++) {
			m = noteTurn(m, i < 6, 1);
			m = noteTurn(m, false, 0);
		}
		assert.deepStrictEqual(cacheMissPenalty(m), { afterLoad: 60, baseline: 5 });
		assert.deepStrictEqual(m.turnsAfterLoad, { count: 10, cacheMiss: 6 });
	});

	test('сериализация переживает перезапуск и отбрасывает испорченное', () => {
		const m = noteTurn(noteToolSearchLoad(noteCappedOutput(EMPTY_HARNESS_METRICS, 5)), true, 1);
		assert.deepStrictEqual(deserializeHarnessMetrics(JSON.parse(serializeHarnessMetrics(m))), m);
		assert.deepStrictEqual(deserializeHarnessMetrics({ toolSearchLoads: 'x' }), EMPTY_HARNESS_METRICS);
		assert.deepStrictEqual(deserializeHarnessMetrics(null), EMPTY_HARNESS_METRICS);
	});
});
