/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { classifyChatLink, describeMissingFileRu } from '../../common/chatLinkRouting.js';

/**
 * RED: клик по ссылке в чате не должен терять путь и не должен открывать
 * произвольные схемы. Внутренний файл — только абсолютный POSIX путь,
 * file:// и vscode-file://vscode-app/<absolute>; внешние — только http/https/mailto;
 * всё остальное (javascript:, data:, относительные пути, неизвестные схемы) — текст.
 */
suite('chatLinkRouting — маршрутизация ссылок чата', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function expectInternalFile(href: string, path: string): void {
		const link = classifyChatLink(href);
		assert.strictEqual(link.kind, 'internal-file', `ожидался внутренний файл для ${href}`);
		if (link.kind === 'internal-file') {
			assert.strictEqual(link.path, path);
			assert.strictEqual(link.uri.toString(), URI.file(path).toString());
		}
	}

	function expectExternalUrl(href: string): void {
		const link = classifyChatLink(href);
		assert.strictEqual(link.kind, 'external-url', `ожидался внешний адрес для ${href}`);
		if (link.kind === 'external-url') {
			assert.strictEqual(link.uri.toString(), href);
		}
	}

	function expectText(href: string): void {
		assert.strictEqual(classifyChatLink(href).kind, 'text', `ожидался текст для ${href}`);
	}

	test('абсолютный POSIX путь открывается как файл, путь не теряется', () => {
		expectInternalFile('/Users/konstantin/.vibe/AGENTS.md', '/Users/konstantin/.vibe/AGENTS.md');
		expectInternalFile('/Volumes/ExVint/work/projects/isimplelab/portal/skills-lock.json', '/Volumes/ExVint/work/projects/isimplelab/portal/skills-lock.json');
	});

	test('пробелы внутри пути сохраняются, пробелы вокруг ссылки отбрасываются', () => {
		expectInternalFile('/Users/konstantin/my projects/vibe notes.md', '/Users/konstantin/my projects/vibe notes.md');
		expectInternalFile('  /Users/konstantin/.vibe/AGENTS.md  ', '/Users/konstantin/.vibe/AGENTS.md');
	});

	test('кириллица в пути не ломает маршрутизацию', () => {
		expectInternalFile('/Users/konstantin/Проекты/заметки.md', '/Users/konstantin/Проекты/заметки.md');
		expectInternalFile('/Users/konstantin/Проекты с пробелом/файл.md', '/Users/konstantin/Проекты с пробелом/файл.md');
	});

	test('file:// ссылка распаковывается в тот же путь', () => {
		expectInternalFile('file:///Users/konstantin/.vibe/AGENTS.md', '/Users/konstantin/.vibe/AGENTS.md');
		expectInternalFile('file:///Users/konstantin/my%20projects/vibe%20notes.md', '/Users/konstantin/my projects/vibe notes.md');
		expectInternalFile('file:///Users/konstantin/%D0%9F%D1%80%D0%BE%D0%B5%D0%BA%D1%82%D1%8B/%D0%B7%D0%B0%D0%BC%D0%B5%D1%82%D0%BA%D0%B8.md', '/Users/konstantin/Проекты/заметки.md');
	});

	test('vscode-file://vscode-app/<absolute> даёт файл с исходным путём', () => {
		expectInternalFile('vscode-file://vscode-app/Users/konstantin/.vibe/AGENTS.md', '/Users/konstantin/.vibe/AGENTS.md');
		expectInternalFile('vscode-file://vscode-app/Users/konstantin/%D0%9F%D1%80%D0%BE%D0%B5%D0%BA%D1%82%D1%8B/a%20b.md', '/Users/konstantin/Проекты/a b.md');
	});

	test('http и https остаются внешними адресами', () => {
		expectExternalUrl('https://github.com/vibe/vibeide/blob/main/README.md');
		expectExternalUrl('http://localhost:3000/preview?tab=chat');
	});

	test('mailto остаётся внешним адресом', () => {
		expectExternalUrl('mailto:team@vibe.dev');
	});

	test('javascript: и data: не становятся ни файлом, ни внешним адресом', () => {
		expectText('javascript:alert(1)');
		expectText('JavaScript:alert(1)');
		expectText('data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==');
	});

	test('относительные пути не открываются как файлы', () => {
		expectText('AGENTS.md');
		expectText('./AGENTS.md');
		expectText('../README.md');
		expectText('src/vs/workbench/contrib/vibeide/common/chatLinkRouting.ts');
		expectText('~/.vibe/AGENTS.md');
	});

	test('неизвестная схема и пустая ссылка остаются текстом', () => {
		expectText('ftp://example.com/file.txt');
		expectText('about:blank');
		expectText('not a link at all');
		expectText('');
	});
});

suite('chatLinkRouting — сообщение об отсутствующем файле', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('сообщение по-русски содержит полный путь', () => {
		assert.strictEqual(describeMissingFileRu('/Users/konstantin/.vibe/AGENTS.md'), 'Файл не найден: /Users/konstantin/.vibe/AGENTS.md');
	});

	test('путь с пробелами и кириллицей попадает в сообщение целиком', () => {
		assert.strictEqual(describeMissingFileRu('/Users/konstantin/Проекты/заметки.md'), 'Файл не найден: /Users/konstantin/Проекты/заметки.md');
		assert.strictEqual(describeMissingFileRu('/Users/konstantin/my projects/vibe notes.md'), 'Файл не найден: /Users/konstantin/my projects/vibe notes.md');
	});
});
