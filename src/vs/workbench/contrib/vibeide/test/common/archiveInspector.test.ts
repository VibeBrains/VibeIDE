/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import {
	ArchiveBudget,
	DEFAULT_ARCHIVE_LIMITS,
	MAX_SEVEN_ZIP_TEXT_READS,
	classifyArchiveEntryName,
	decodeArchiveText,
	detectArchiveFormat,
	isArchiveTextName,
	isSelfReadableArchive,
	limitInspectionEntries,
	needsSevenZip,
	parseSevenZipListing,
	tempFileExtensionFor,
} from '../../common/archiveInspector.js';

/**
 * Чистая логика осмотра архива: имена, форматы, листинг 7z и капы.
 *
 * Здесь проверяется то, от чего зависит безопасность вложения: имя записи не должно уметь
 * выйти за пределы каталога, «бомба» не должна проскочить по объёму или степени сжатия, а
 * разбор чужого stdout не должен падать на незнакомой строке.
 */
suite('осмотр архива — чистые правила', () => {

	test('имена записей: обычные пути проходят', () => {
		for (const name of ['a.txt', 'docs/readme.md', 'docs/', 'deep/nested/file.json', 'имя с пробелом.txt']) {
			assert.deepStrictEqual(classifyArchiveEntryName(name), { safe: true }, name);
		}
	});

	test('имена записей: выход наружу отклоняется с причиной', () => {
		const cases: [string, string][] = [
			['', 'пустое'],
			['/etc/passwd', 'абсолютный'],
			['//server/share/x', 'абсолютный'],
			['../evil.txt', '..'],
			['a/../../evil.txt', '..'],
			['docs/..', '..'],
			['C:/Windows/System32/drivers/etc/hosts', 'диск'],
			['c:evil', 'диск'],
			['a\\b.txt', 'обратный'],
			['..\\evil.txt', 'обратный'],
			['a\u0000b.txt', 'NUL'],
			['a\u0007b.txt', 'управляющие'],
			[`${'a'.repeat(5000)}.txt`, 'длинное'],
		];
		for (const [name, expected] of cases) {
			const verdict = classifyArchiveEntryName(name);
			assert.strictEqual(verdict.safe, false, `должно быть отклонено: ${JSON.stringify(name.slice(0, 40))}`);
			assert.ok(verdict.reason !== undefined && verdict.reason.includes(expected), `причина для ${JSON.stringify(name.slice(0, 40))}: ${verdict.reason}`);
		}
	});

	test('формат: магия важнее расширения', () => {
		const zipMagic = new Uint8Array([0x50, 0x4B, 0x03, 0x04, 0, 0]);
		const sevenZipMagic = new Uint8Array([0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C, 0]);
		const rarMagic = new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x01]);
		const gzipMagic = new Uint8Array([0x1F, 0x8B, 0x08]);
		const xzMagic = new Uint8Array([0xFD, 0x37, 0x7A, 0x58, 0x5A, 0x00]);
		const bzipMagic = new Uint8Array([0x42, 0x5A, 0x68, 0x39]);
		const tarHeader = new Uint8Array(512);
		tarHeader.set([0x75, 0x73, 0x74, 0x61, 0x72], 257);

		assert.strictEqual(detectArchiveFormat('arch.zip', zipMagic), 'zip');
		assert.strictEqual(detectArchiveFormat('mislabelled.7z', zipMagic), 'zip');
		assert.strictEqual(detectArchiveFormat('arch.7z', sevenZipMagic), '7z');
		assert.strictEqual(detectArchiveFormat('arch.rar', rarMagic), 'rar');
		assert.strictEqual(detectArchiveFormat('arch.gz', gzipMagic), 'gzip');
		assert.strictEqual(detectArchiveFormat('arch.xz', xzMagic), 'xz');
		assert.strictEqual(detectArchiveFormat('arch.bz2', bzipMagic), 'bzip2');
		assert.strictEqual(detectArchiveFormat('arch.tar', tarHeader), 'tar');
		// без магии решает расширение
		assert.strictEqual(detectArchiveFormat('arch.TAR'), 'tar');
		assert.strictEqual(detectArchiveFormat('arch.zip'), 'zip');
		assert.strictEqual(detectArchiveFormat('arch.rar'), 'rar');
		assert.strictEqual(detectArchiveFormat('arch.txt'), 'unknown');
		assert.strictEqual(detectArchiveFormat('arch'), 'unknown');
	});

	test('кто читает формат: свои библиотеки или системный 7z', () => {
		assert.ok(isSelfReadableArchive('zip'));
		assert.ok(isSelfReadableArchive('tar'));
		assert.ok(!isSelfReadableArchive('7z'));
		assert.ok(needsSevenZip('7z'));
		assert.ok(needsSevenZip('rar'));
		assert.ok(needsSevenZip('unknown'));
		assert.ok(!needsSevenZip('zip'));
	});

	test('расширение временного файла: известное сохраняем, незнакомое обезличиваем', () => {
		assert.strictEqual(tempFileExtensionFor('a.ZIP'), '.zip');
		assert.strictEqual(tempFileExtensionFor('a.tar'), '.tar');
		assert.strictEqual(tempFileExtensionFor('a.txt'), '.archive');
		assert.strictEqual(tempFileExtensionFor('a'), '.archive');
	});

	test('листинг 7z: ключи, каталоги, ссылки', () => {
		const stdout = [
			'Scanning the drive for archives:',
			'',
			'Path = docs',
			'Size = 0',
			'Packed Size = 0',
			'Attributes = D_ drwxr-xr-x',
			'Folder = +',
			'',
			'Path = docs/readme.md',
			'Size = 12',
			'Packed Size = 8',
			'Attributes = A_ -rw-r--r--',
			'Folder = -',
			'',
			'Path = docs/link',
			'Size = 0',
			'Packed Size = 0',
			'Attributes = A_ lrwxrwxrwx',
			'Symbolic Link = ../../etc/passwd',
			'',
			'Path = docs/data.bin',
			'Size = 4294967296',
			'Packed Size = 1024',
			'Folder = -',
			'',
		].join('\r\n');

		const parsed = parseSevenZipListing(stdout);
		assert.deepStrictEqual(parsed.map(entry => entry.name), ['docs', 'docs/readme.md', 'docs/link', 'docs/data.bin']);
		assert.deepStrictEqual(parsed[0].directory, true);
		assert.deepStrictEqual(parsed[1].directory, false);
		assert.deepStrictEqual(parsed[1].size, 12);
		assert.deepStrictEqual(parsed[1].compressedSize, 8);
		assert.deepStrictEqual(parsed[2].linkTarget, '../../etc/passwd');
		assert.deepStrictEqual(parsed[3].size, 4294967296);
	});

	test('листинг 7z: мусор и пустой ввод не роняют разбор', () => {
		assert.deepStrictEqual(parseSevenZipListing(''), []);
		assert.deepStrictEqual(parseSevenZipListing('not a listing at all\n\x00\x01'), []);
		// блок без Path игнорируется, а не превращается в запись с пустым именем
		assert.deepStrictEqual(parseSevenZipListing('Size = 12\nAttributes = A'), []);
		// нечисловой размер читается как 0, а не как NaN
		assert.deepStrictEqual(parseSevenZipListing('Path = a.txt\nSize = unknown'), [{ name: 'a.txt', size: 0, compressedSize: undefined, directory: false, linkTarget: undefined }]);
	});

	test('текст записи: строгий UTF-8, BOM, UTF-16LE, управляющие байты', () => {
		const utf8 = new TextEncoder().encode('привет\nмир\r\n');
		const decoded = decodeArchiveText(utf8);
		assert.strictEqual(decoded.text, 'привет\nмир\n');

		const withBom = new Uint8Array([0xEF, 0xBB, 0xBF, ...new TextEncoder().encode('ok')]);
		assert.strictEqual(decodeArchiveText(withBom).text, 'ok');

		// 'ok' в UTF-16LE с BOM — без Buffer: этот тест идёт и в браузерном раннере
		const utf16 = new Uint8Array([0xFF, 0xFE, 0x6F, 0x00, 0x6B, 0x00]);
		assert.strictEqual(decodeArchiveText(utf16).text, 'ok');

		// 0xFF посреди текста не бывает началом валидной UTF-8 последовательности
		assert.ok(decodeArchiveText(new Uint8Array([0x61, 0xFF, 0x62])).reason?.includes('не UTF-8') ?? false);
		assert.ok(decodeArchiveText(new Uint8Array([0x61, 0x00, 0x62])).reason?.includes('управляющие') ?? false);
		// табуляция и перевод строки — законный текст
		assert.strictEqual(decodeArchiveText(new Uint8Array([0x61, 0x09, 0x62, 0x0A])).text, 'a\tb\n');
		assert.strictEqual(decodeArchiveText(new Uint8Array(0)).text, '');
	});

	test('что считаем текстовым членом', () => {
		for (const name of ['a.txt', 'docs/README.md', 'src/main.ts', 'LICENSE', 'Makefile', 'a.json', 'b.yaml', 'c.log']) {
			assert.ok(isArchiveTextName(name), name);
		}
		for (const name of ['a.exe', 'img/photo.png', 'video.mp4', 'lib/node.dylib', 'archive.zip']) {
			assert.ok(!isArchiveTextName(name), name);
		}
		// каталог с текстовым именем всё равно остаётся каталогом: его решает бюджет
		assert.ok(isArchiveTextName('docs/readme.md'));
	});

	test('капы: число записей останавливает список', () => {
		const budget = new ArchiveBudget({ ...DEFAULT_ARCHIVE_LIMITS, maxEntries: 2 });
		assert.deepStrictEqual(budget.admit({ name: 'a.txt', size: 1 }), { kind: 'keep' });
		assert.deepStrictEqual(budget.admit({ name: 'b.txt', size: 1 }), { kind: 'keep' });
		const third = budget.admit({ name: 'c.txt', size: 1 });
		assert.strictEqual(third.kind, 'stop');
		assert.ok(budget.stopped?.includes('кап 2 записей') ?? false);
		assert.strictEqual(budget.count, 2);
		// после остановки решения не меняются
		assert.strictEqual(budget.admit({ name: 'd.txt', size: 1 }).kind, 'stop');
	});

	test('капы: одна большая запись пропускается с причиной', () => {
		const budget = new ArchiveBudget({ ...DEFAULT_ARCHIVE_LIMITS, maxEntryBytes: 100 });
		const verdict = budget.admit({ name: 'huge.bin', size: 101 });
		assert.strictEqual(verdict.kind, 'skip');
		assert.ok(verdict.kind === 'skip' && verdict.reason.includes('капа'));
		assert.strictEqual(budget.count, 0);
	});

	test('капы: подозрительная степень сжатия пропускается', () => {
		const budget = new ArchiveBudget({ ...DEFAULT_ARCHIVE_LIMITS, maxRatio: 10 });
		const verdict = budget.admit({ name: 'bomb.dat', size: 10_000, compressedSize: 10 });
		assert.strictEqual(verdict.kind, 'skip');
		assert.ok(verdict.kind === 'skip' && verdict.reason.includes('степень сжатия'));
		// ровно на капе — ещё не бомба
		assert.deepStrictEqual(budget.admit({ name: 'ok.dat', size: 100, compressedSize: 10 }), { kind: 'keep' });
	});

	test('капы: суммарный распакованный объём останавливает список', () => {
		const budget = new ArchiveBudget({ ...DEFAULT_ARCHIVE_LIMITS, maxTotalUncompressedBytes: 100 });
		assert.deepStrictEqual(budget.admit({ name: 'a.bin', size: 60 }), { kind: 'keep' });
		const second = budget.admit({ name: 'b.bin', size: 60 });
		assert.strictEqual(second.kind, 'stop');
		assert.ok(budget.stopped?.includes('распакованного объёма') ?? false);
		assert.strictEqual(budget.uncompressedBytes, 60);
	});

	test('капы: ссылки и каталоги', () => {
		const budget = new ArchiveBudget();
		assert.strictEqual(budget.admit({ name: 'link', size: 0, link: true }).kind, 'skip');
		assert.strictEqual(budget.admit({ name: 'dir/', size: 0, directory: true }).kind, 'keep');
		assert.strictEqual(budget.count, 0);
	});

	test('бюджет текста: одна запись, затем остаток', () => {
		const budget = new ArchiveBudget({ ...DEFAULT_ARCHIVE_LIMITS, maxTextBlockBytes: 1000, maxTextTotalBytes: 1200 });
		assert.deepStrictEqual(budget.admitText(5000), { include: true, cap: 1000, truncated: true });
		assert.deepStrictEqual(budget.admitText(50), { include: true, cap: 50, truncated: false });
		// бюджет израсходован: 1000 + 50, остаток 150
		assert.deepStrictEqual(budget.admitText(400), { include: true, cap: 150, truncated: true });
		const exhausted = budget.admitText(10);
		assert.strictEqual(exhausted.include, false);
		assert.ok(!exhausted.include && exhausted.reason.includes('бюджет текста'));
	});

	test('пределы, о которых договорились', () => {
		assert.strictEqual(DEFAULT_ARCHIVE_LIMITS.maxEntries, 5000);
		assert.strictEqual(DEFAULT_ARCHIVE_LIMITS.maxTotalUncompressedBytes, 64 * 1024 * 1024);
		assert.strictEqual(DEFAULT_ARCHIVE_LIMITS.maxEntryBytes, 10 * 1024 * 1024);
		assert.strictEqual(DEFAULT_ARCHIVE_LIMITS.maxRatio, 100);
		assert.strictEqual(DEFAULT_ARCHIVE_LIMITS.timeoutMs, 10_000);
		assert.ok(MAX_SEVEN_ZIP_TEXT_READS > 0);
	});

	test('список записей на выходе не превышает кап', () => {
		const entries = Array.from({ length: 5 }, (_unused, index) => ({ name: `f${index}.txt`, size: 1 }));
		assert.strictEqual(limitInspectionEntries(entries, { ...DEFAULT_ARCHIVE_LIMITS, maxEntries: 3 }).length, 3);
		assert.strictEqual(limitInspectionEntries(entries, DEFAULT_ARCHIVE_LIMITS).length, 5);
	});
});
