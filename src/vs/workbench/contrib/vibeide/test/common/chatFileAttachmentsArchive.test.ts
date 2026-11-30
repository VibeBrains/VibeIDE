/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ArchiveInspection } from '../../common/archiveInspector.js';
import {
	attachmentErrorMessage,
	buildAttachmentPromptBlocks,
	createChatFileAttachment,
	createChatFileAttachments,
} from '../../common/chatFileAttachments.js';

/**
 * Архив как вложение: осмотр → записи и текст, без настоящего IPC.
 *
 * Здесь проверяется шов между готовым осмотром (`ArchiveInspection`) и тем, что видит модель:
 * число записей, текст членов архива, предупреждения, честный манифест при отсутствии инспектора
 * и — главное — что сырые байты архива в промпт не попадают.
 */

const RAW_BYTES = new TextEncoder().encode('PK\u0003\u0004RAW-ARCHIVE-BYTES-MUST-NOT-LEAK');

/** Минимальный двойник файла: вложения читают только `name`, `size` и `arrayBuffer()` */
function archiveFile(name: string, bytes: Uint8Array): File {
	return {
		name,
		size: bytes.length,
		arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
	} as unknown as File;
}

const INSPECTION: ArchiveInspection = {
	format: 'zip',
	entries: [
		{ name: 'src/index.ts', size: 42 },
		{ name: 'README.md', size: 12 },
		{ name: 'bin/logo.png', size: 2048, skipped: 'двоичное содержимое не читается' },
	],
	textBlocks: [
		{ name: 'src/index.ts', text: 'export const answer = 42;' },
		{ name: 'README.md', text: '# Проект\n\nОписание.', truncated: true },
	],
	warnings: ['bin/logo.png: двоичное содержимое не читается'],
	errors: [],
	tool: 'zip',
};

type SanitizeArg = NonNullable<Parameters<typeof buildAttachmentPromptBlocks>[1]>;

const sanitizeThatMarksBananas: SanitizeArg = ((text: string) => ({
	sanitized: text.replace(/banana/gi, '[redacted]'),
	warnings: [],
})) as unknown as SanitizeArg;

suite('архив как вложение — осмотр превращается во вложение и промпт', () => {

	test('осмотр заполняет записи, текст, предупреждения и усечение', async () => {
		const attachment = await createChatFileAttachment({ file: archiveFile('project.zip', RAW_BYTES), kind: 'archive' },
			async () => INSPECTION);

		assert.strictEqual(attachment.kind, 'archive');
		assert.strictEqual(attachment.format, 'zip');
		assert.strictEqual(attachment.entries, 3);
		assert.strictEqual(attachment.error, undefined);
		assert.strictEqual(attachment.truncated, true, 'усечение текстового члена архива должно быть видно');
		assert.deepStrictEqual(attachment.warnings, ['bin/logo.png: двоичное содержимое не читается']);
		assert.ok(attachment.text?.includes('--- src/index.ts ---'));
		assert.ok(attachment.text?.includes('export const answer = 42;'));
		assert.ok(attachment.text?.includes('# Проект'));
	});

	test('ошибка осмотра не выбрасывает файл: она становится error вложения', async () => {
		const attachment = await createChatFileAttachment({ file: archiveFile('broken.7z', RAW_BYTES), kind: 'archive' },
			async () => ({ format: '7z', entries: [], textBlocks: [], warnings: [], errors: ['7z не смог прочитать архив'] }));

		assert.strictEqual(attachment.error, '7z не смог прочитать архив');
		assert.strictEqual(attachment.text, undefined);
		assert.strictEqual(attachmentErrorMessage(attachment), '7z не смог прочитать архив');
	});

	test('без инспектора архив остаётся честным манифестом, без исключения и без error', async () => {
		const attachment = await createChatFileAttachment({ file: archiveFile('project.zip', RAW_BYTES), kind: 'archive' });

		assert.strictEqual(attachment.text, undefined);
		assert.strictEqual(attachment.error, undefined);
		assert.strictEqual(attachment.entries, undefined);
		assert.ok(attachment.warnings && attachment.warnings.length > 0, 'причина должна быть видна человеку');
	});

	test('осмотр без 7z: предупреждение видно, файл не отклонён', async () => {
		const attachment = await createChatFileAttachment({ file: archiveFile('legacy.rar', RAW_BYTES), kind: 'archive' },
			async () => ({
				format: 'rar',
				entries: [],
				textBlocks: [],
				warnings: ['7z/7zz не найден в системе: список записей и текст не прочитаны, архив принят без содержимого'],
				errors: [],
			}));

		assert.strictEqual(attachment.error, undefined);
		assert.match(attachmentErrorMessage(attachment) ?? '', /7z\/7zz не найден/);
	});

	test('пачка вложений прокидывает инспектор каждому архиву', async () => {
		const seen: string[] = [];
		const attachments = await createChatFileAttachments([
			{ file: archiveFile('a.zip', RAW_BYTES), kind: 'archive' },
			{ file: archiveFile('b.zip', RAW_BYTES), kind: 'archive' },
		], async filename => {
			seen.push(filename);
			return INSPECTION;
		});

		assert.deepStrictEqual(seen, ['a.zip', 'b.zip']);
		assert.deepStrictEqual(attachments.map(file => file.entries), [3, 3]);
	});

	test('промпт получает манифест, рамку данных и текст архива, но не сырые байты', async () => {
		const attachment = await createChatFileAttachment({ file: archiveFile('project.zip', RAW_BYTES), kind: 'archive' },
			async () => INSPECTION);
		const prompt = buildAttachmentPromptBlocks([attachment], sanitizeThatMarksBananas);

		assert.match(prompt, /kind="archive"/);
		assert.match(prompt, /entries: 3/);
		assert.match(prompt, /format: zip/);
		assert.match(prompt, /Warnings: bin\/logo\.png/);
		assert.match(prompt, /read in place/);
		assert.match(prompt, /export const answer = 42;/);
		assert.ok(!prompt.includes('RAW-ARCHIVE-BYTES-MUST-NOT-LEAK'), 'сырые байты архива в промпт не идут');
	});

	test('текст члена архива проходит sanitize, как текст файла', async () => {
		const attachment = await createChatFileAttachment({ file: archiveFile('notes.zip', RAW_BYTES), kind: 'archive' },
			async () => ({ format: 'zip', entries: [{ name: 'notes.txt', size: 18 }], textBlocks: [{ name: 'notes.txt', text: 'banana banana' }], warnings: [], errors: [] }));
		const prompt = buildAttachmentPromptBlocks([attachment], sanitizeThatMarksBananas);

		assert.match(prompt, /\[redacted\] \[redacted\]/);
	});

	test('осмотренный архив без предупреждений не считается ошибкой в UI', async () => {
		const attachment = await createChatFileAttachment({ file: archiveFile('clean.zip', RAW_BYTES), kind: 'archive' },
			async () => ({ format: 'zip', entries: [{ name: 'a.txt', size: 1 }], textBlocks: [{ name: 'a.txt', text: 'x' }], warnings: [], errors: [] }));

		assert.strictEqual(attachmentErrorMessage(attachment), undefined);
	});

	test('полный путь сохраняется во вложении и доезжает до промпта', async () => {
		const attachment = await createChatFileAttachment({
			file: archiveFile('project.zip', RAW_BYTES),
			kind: 'archive',
			sourcePath: '/tmp/project "quoted"/project.zip',
		}, async () => INSPECTION);
		const prompt = buildAttachmentPromptBlocks([attachment]);

		assert.strictEqual(attachment.sourcePath, '/tmp/project "quoted"/project.zip');
		assert.match(prompt, /path="\/tmp\/project _quoted_\/project\.zip"/);
	});

	test('без системного пути атрибут path не выдумывается', async () => {
		const attachment = await createChatFileAttachment({ file: archiveFile('project.zip', RAW_BYTES), kind: 'archive' }, async () => INSPECTION);

		assert.strictEqual(attachment.sourcePath, undefined);
		assert.ok(!buildAttachmentPromptBlocks([attachment]).includes(' path='));
	});
});
