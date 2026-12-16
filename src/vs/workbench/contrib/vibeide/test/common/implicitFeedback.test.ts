/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the License.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { deserializeImplicitFeedback, EMPTY_IMPLICIT_FEEDBACK, implicitFeedbackLabel, noteImplicitFeedback, serializeImplicitFeedback } from '../../common/implicitFeedback.js';

suite('implicitFeedback', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('одно действие — один счётчик; повтор того же рода суммирует случаи и шаги', () => {
		const first = noteImplicitFeedback(EMPTY_IMPLICIT_FEEDBACK, 'step-retry', 12);
		assert.deepStrictEqual(first.tallies, [{ kind: 'step-retry', count: 1, toolSteps: 12 }]);
		const second = noteImplicitFeedback(first, 'step-retry', 2);
		assert.deepStrictEqual(second.tallies, [{ kind: 'step-retry', count: 2, toolSteps: 14 }]);
		assert.strictEqual(EMPTY_IMPLICIT_FEEDBACK.tallies.length, 0);
	});

	test('сериализация переживает перезапуск и отбрасывает испорченные записи', () => {
		const noted = noteImplicitFeedback(noteImplicitFeedback(EMPTY_IMPLICIT_FEEDBACK, 'emergency-stop', 0), 'model-switch-on-stall', 5);
		assert.deepStrictEqual(deserializeImplicitFeedback(JSON.parse(serializeImplicitFeedback(noted))), noted);
		assert.deepStrictEqual(deserializeImplicitFeedback({ tallies: [{ kind: 'unknown', count: 3, toolSteps: 3 }, { kind: 'step-retry', count: 2, toolSteps: 8 }] }).tallies, [{ kind: 'step-retry', count: 2, toolSteps: 8 }]);
		assert.deepStrictEqual(deserializeImplicitFeedback('not an object'), EMPTY_IMPLICIT_FEEDBACK);
	});

	test('у каждого рода есть русский заголовок', () => {
		assert.deepStrictEqual((['step-retry', 'model-switch-on-stall', 'emergency-stop'] as const).map(implicitFeedbackLabel), ['Перезапуск шага', 'Смена модели на зависшем ходе', 'Экстренная остановка']);
	});
});
