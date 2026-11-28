/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { separateOutFirstLine } from '../../common/helpers/util.js';
import { presentCodeBlockPath } from '../../common/codeBlockPathPresentation.js';

/** The renderer's own split: everything after the first line, with its leading blanks trimmed */
function present(text: string, firstLineIsUri: boolean) {
	const [firstLine, rest] = separateOutFirstLine(text);
	return presentCodeBlockPath(text, firstLine, rest, firstLineIsUri);
}

/**
 * Regression: a fenced block that opens with a path kept no path at all — the line was taken as
 * the block's address and cut from the contents, and a block holding only a path rendered nothing.
 */
suite('code block path presentation', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('короткий путь остаётся видимым, даже если в блоке больше ничего нет', () => {
		const shown = present('/etc/hosts', true);
		assert.deepStrictEqual(
			{ displayText: shown.displayText, codeText: shown.codeText, pathIsSeparate: shown.pathIsSeparate },
			{ displayText: '/etc/hosts', codeText: '', pathIsSeparate: true },
		);
	});

	test('длинный путь с дефисами и вложенными папками виден целиком', () => {
		const path = '/Volumes/Storage/Caches/brigadier/worktrees/kimi-20261128-114512-67988/docs/knowledge/chatUx/builtinToolCards.md';
		const shown = present(path, true);
		assert.strictEqual(shown.displayText, path);
		assert.notStrictEqual(shown.displayText, '');
	});

	test('путь к каталогу с косой чертой на конце не исчезает', () => {
		const path = '/Volumes/ExVint/Caches/standard-ul-3.0/DRULSD-250-export/';
		assert.strictEqual(present(path, true).displayText, path);
	});

	test('путь и код под ним: путь остаётся первой строкой, «Применить» получает только код', () => {
		const text = '/tmp/a/b/file.txt\nconst a = 1;\nconst b = 2;';
		const shown = present(text, true);
		assert.deepStrictEqual(
			{ displayText: shown.displayText, codeText: shown.codeText },
			{ displayText: '/tmp/a/b/file.txt\nconst a = 1;\nconst b = 2;', codeText: 'const a = 1;\nconst b = 2;' },
		);
	});

	test('блок без пути не меняется: видимый текст и код совпадают с написанным', () => {
		const text = 'const a = 1;\nconst b = 2;';
		const shown = present(text, false);
		assert.deepStrictEqual(
			{ displayText: shown.displayText, codeText: shown.codeText, pathIsSeparate: shown.pathIsSeparate },
			{ displayText: text, codeText: text, pathIsSeparate: false },
		);
	});

	test('первая строка-путь при своём адресе блока — обычный код, а не адрес', () => {
		// `firstLineIsUri` false is what the renderer passes when the block already has a URI
		const text = '/tmp/a/b/file.txt\nmore';
		const shown = present(text, false);
		assert.deepStrictEqual(
			{ displayText: shown.displayText, codeText: shown.codeText },
			{ displayText: '/tmp/a/b/file.txt\nmore', codeText: '/tmp/a/b/file.txt\nmore' },
		);
	});

	test('пустая первая строка не превращается в путь', () => {
		const shown = present('\ncode', false);
		assert.strictEqual(shown.displayText, '\ncode');
		assert.strictEqual(shown.pathIsSeparate, false);
	});
});
