/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import {
	APPROVAL_CLICK_DELAY_MS,
	approvalBlockedReason,
	approvalClickCounts,
	scrolledToTheEnd,
	textOverflows,
} from '../../common/toolApprovalGuard.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

/**
 * Карточка подтверждения по образцу Opensky: клик в первые 400 мс не считается, длинный текст
 * нужно прокрутить до конца. Отказ не задерживается — его проверяет сама карточка.
 */
suite('Карточка подтверждения — две паузы перед «Подтвердить»', () => {
	ensureNoDisposablesAreLeakedInTestSuite();


	test('клик раньше 400 мс не считается, в 400 мс и позже — считается', () => {
		assert.deepStrictEqual(
			[0, 1, 399, 400, 401, 5000].map(delta => approvalClickCounts(1_000, 1_000 + delta)),
			[false, false, false, true, true, true],
		);
		assert.strictEqual(APPROVAL_CLICK_DELAY_MS, 400);
	});

	test('время показа неизвестно — клик не считается', () => {
		assert.deepStrictEqual(
			[approvalClickCounts(Number.NaN, 500), approvalClickCounts(0, Number.NaN), approvalClickCounts(Number.POSITIVE_INFINITY, 5), approvalClickCounts(5, Number.NaN)],
			[false, false, false, false],
		);
	});

	test('конец прокрутки — с допуском в два пикселя', () => {
		assert.deepStrictEqual({
			вНачале: scrolledToTheEnd(0, 100, 250),
			неДоехалТриПикселя: scrolledToTheEnd(147, 100, 250),
			вДопускеДваПикселя: scrolledToTheEnd(148, 100, 250),
			вКонце: scrolledToTheEnd(150, 100, 250),
			чутьДальше: scrolledToTheEnd(151, 100, 250),
			всёВлезло: scrolledToTheEnd(0, 80, 80),
		}, {
			вНачале: false,
			неДоехалТриПикселя: false,
			вДопускеДваПикселя: true,
			вКонце: true,
			чутьДальше: true,
			всёВлезло: true,
		});
	});

	test('прокрутка нужна только у текста, который не влез', () => {
		assert.deepStrictEqual([textOverflows(80, 80), textOverflows(81, 80), textOverflows(83, 80), textOverflows(300, 80)], [false, false, true, true]);
	});

	test('причина запрета: сначала пауза, потом прокрутка, затем кнопка работает', () => {
		assert.deepStrictEqual({
			толькоПоказалась: typeof approvalBlockedReason(false, true, false),
			паузаКончиласьТекстДлинный: approvalBlockedReason(true, true, false),
			паузаКончиласьТекстПрокручен: approvalBlockedReason(true, true, true),
			паузаКончиласьТекстКороткий: approvalBlockedReason(true, false, false),
		}, {
			толькоПоказалась: 'string',
			паузаКончиласьТекстДлинный: 'Прокрутите текст вопроса до конца',
			паузаКончиласьТекстПрокручен: undefined,
			паузаКончиласьТекстКороткий: undefined,
		});
	});
});
