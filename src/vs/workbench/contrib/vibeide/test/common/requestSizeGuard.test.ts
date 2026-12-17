/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the License.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { describeRequestSize, parseRequestTooLarge, requestSizeBreakdown, requestSizeExceeded, requestTooLargeMessage, utf8BytesOf } from '../../common/requestSizeGuard.js';

suite('requestSizeGuard', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('utf8BytesOf: короткая строка считается по верхней границе, длинная — точно', () => {
		assert.strictEqual(utf8BytesOf('abc'), 3);
		const long = `${'a'.repeat(4_000)}й`;
		assert.strictEqual(utf8BytesOf(long), 4_002);
	});

	test('requestSizeExceeded: без предела и в пределах — undefined; свыше — разбор с вложениями', () => {
		const body = JSON.stringify({ messages: [{ content: [{ type: 'image', data: 'A'.repeat(150_000) }, { type: 'text', text: 'привет' }] }] });
		assert.strictEqual(requestSizeExceeded(body, undefined), undefined);
		assert.strictEqual(requestSizeExceeded(body, 0), undefined);
		assert.strictEqual(requestSizeExceeded(body, 1_000_000), undefined);

		const over = requestSizeExceeded(body, 100_000);
		assert.ok(over);
		assert.ok(over.bytes > 100_000 && over.bytes < body.length * 3);
		assert.deepStrictEqual(over.blobs, { count: 1, bytes: 150_000 });
		// Многобайточный текст: символов меньше предела, байтов ровно в пределах — не превышение; чуть меньше предела — превышение
		assert.strictEqual(requestSizeExceeded('й'.repeat(60_000), 120_000), undefined);
		assert.ok(requestSizeExceeded('й'.repeat(60_000), 119_999));
	});

	test('describeRequestSize: называет вес, предел и долю вложений; без вложений — только вес', () => {
		const text = describeRequestSize({ bytes: 40 * 1024 * 1024, blobs: { count: 3, bytes: 36 * 1024 * 1024 } }, 32 * 1024 * 1024);
		assert.match(text, /40\.0 MB/);
		assert.match(text, /32\.0 MB/);
		assert.match(text, /3 large attachment\(s\) take 36\.0 MB/);
		const bare = describeRequestSize({ bytes: 1024 * 1024, blobs: { count: 0, bytes: 0 } }, 1024);
		assert.ok(!bare.includes('attachment'));
	});

	test('requestTooLargeMessage разбирается обратно; чужое сообщение не читается как отказ', () => {
		const message = requestTooLargeMessage({ bytes: 40 * 1024 * 1024, blobs: { count: 3, bytes: 36 * 1024 * 1024 } }, 32 * 1024 * 1024);
		assert.deepStrictEqual(parseRequestTooLarge(message), { bytes: 40 * 1024 * 1024, limit: 32 * 1024 * 1024, blobs: { count: 3, bytes: 36 * 1024 * 1024 } });
		assert.strictEqual(parseRequestTooLarge('context_length_exceeded'), undefined);
		assert.strictEqual(parseRequestTooLarge(undefined), undefined);
	});

	test('requestSizeBreakdown: не-JSON тело даёт общий вес без вложений', () => {
		assert.deepStrictEqual(requestSizeBreakdown('not json', 8), { bytes: 8, blobs: { count: 0, bytes: 0 } });
	});
});
