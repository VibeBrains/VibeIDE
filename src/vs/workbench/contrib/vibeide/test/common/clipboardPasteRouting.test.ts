/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { classifyClipboardPaste, clipboardPasteDebug } from '../../common/clipboardPasteRouting.js';

/**
 * RED: вставка в чат не должна терять файлы. Если в буфере есть файлы
 * (fileCount > 0) — вложения важнее текста, даже когда рядом лежат
 * image/png и text/uri-list. Ссылка из text/uri-list вставляется как вложение-URI.
 * Диагностика печатает только метаданные буфера, без содержимого.
 */
suite('clipboardPasteRouting — маршрутизация вставки в чат', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function expectPaste(input: { types: string[]; fileCount: number }, action: string, preventDefault: boolean): void {
		assert.deepStrictEqual(classifyClipboardPaste(input), { action, preventDefault });
	}

	test('файлы в буфере вставляются вложениями и гасят стандартную вставку', () => {
		expectPaste({ types: ['Files'], fileCount: 1 }, 'attach-files', true);
		expectPaste({ types: ['Files'], fileCount: 3 }, 'attach-files', true);
	});

	test('image/png и text/uri-list рядом с файлами не перебивают вложения', () => {
		expectPaste({ types: ['image/png', 'text/uri-list', 'Files'], fileCount: 2 }, 'attach-files', true);
		expectPaste({ types: ['text/plain', 'image/png'], fileCount: 1 }, 'attach-files', true);
		expectPaste({ types: [], fileCount: 1 }, 'attach-files', true);
	});

	test('без файлов text/uri-list вставляется как вложение-URI', () => {
		expectPaste({ types: ['text/uri-list'], fileCount: 0 }, 'attach-uri', true);
		expectPaste({ types: ['text/uri-list', 'text/plain'], fileCount: 0 }, 'attach-uri', true);
	});

	test('обычный текст вставляется как текст без гашения', () => {
		expectPaste({ types: ['text/plain'], fileCount: 0 }, 'paste-text', false);
		expectPaste({ types: ['text/plain', 'text/html'], fileCount: 0 }, 'paste-text', false);
	});

	test('пустой буфер игнорируется и не гасит вставку', () => {
		expectPaste({ types: [], fileCount: 0 }, 'ignore', false);
	});

	test('неизвестные типы без файлов и без uri-list обрабатываются как пустые', () => {
		expectPaste({ types: ['application/x-unknown'], fileCount: 0 }, 'ignore', false);
	});
});

suite('clipboardPasteRouting — диагностика буфера без содержимого', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('диагностика отдаёт только типы, вид и тип элементов и число файлов', () => {
		const types = ['image/png', 'text/uri-list', 'Files'];
		const items = [
			{ kind: 'file', type: 'image/png', content: 'BASE64-СОДЕРЖИМОЕ-ПАРОЛЬ', getAsFile: () => undefined },
			{ kind: 'string', type: 'text/uri-list', content: 'file:///Users/konstantin/.vibe/AGENTS.md' },
		];

		assert.deepStrictEqual(clipboardPasteDebug({ types, items, fileCount: 1 }), {
			types: ['image/png', 'text/uri-list', 'Files'],
			items: [
				{ kind: 'file', type: 'image/png' },
				{ kind: 'string', type: 'text/uri-list' },
			],
			fileCount: 1,
		});
	});

	test('содержимое элемента не попадает в диагностику ни одним полем', () => {
		const items = [{ kind: 'string', type: 'text/plain', content: 'секретная строка' }];
		const debug = clipboardPasteDebug({ types: ['text/plain'], items, fileCount: 0 });
		const serialized = JSON.stringify(debug);

		assert.ok(!serialized.includes('секретная строка'), 'содержимое буфера не должно попадать в диагностику');
		assert.deepStrictEqual(debug, {
			types: ['text/plain'],
			items: [{ kind: 'string', type: 'text/plain' }],
			fileCount: 0,
		});
	});

	test('пустой буфер описывается пустыми списками', () => {
		assert.deepStrictEqual(clipboardPasteDebug({ types: [], items: [], fileCount: 0 }), {
			types: [],
			items: [],
			fileCount: 0,
		});
	});
});
