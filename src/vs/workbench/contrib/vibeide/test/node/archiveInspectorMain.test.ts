/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { getRandomTestPath } from '../../../../../base/test/node/testUtils.js';
import { DEFAULT_ARCHIVE_LIMITS } from '../../common/archiveInspector.js';
import { skipInElectronRenderer } from './nodeOnly.js';
// Осмотр архива живёт в electron-main, но это обычный Node: `yauzl`, `tar` и `spawn`. Статический
// импорт уронил бы весь прогон в окне, поэтому модуль подтягивается в `suiteSetup` после пропуска.
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import type * as InspectorModule from '../../electron-main/archiveInspectorMainService.js';
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import type { ArchiveToolBinary, ArchiveToolRunner, ArchiveToolRunResult } from '../../electron-main/archiveInspectorMainService.js';

/**
 * Осмотр архива на настоящих библиотеках: zip через yauzl, tar через node-tar, 7z — через
 * подставной запускатор.
 *
 * Тест не требует установленного 7-Zip: «бинаря нет», «бинарь не смог» и «бинарь завис»
 * проверяются инъекцией. Настоящий 7z/7zz в CI может быть, а может и не быть — зависеть от
 * этого нельзя.
 */

const utf8 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf8'));

interface ZipFixtureEntry {
	readonly name: string;
	readonly data: Uint8Array;
	/** POSIX-режим в старших битах внешних атрибутов: 0o120777 — символическая ссылка */
	readonly unixMode?: number;
	/** Объявленный распакованный размер — для проверки капов без «настоящей» бомбы */
	readonly declaredSize?: number;
}

function crc32(bytes: Uint8Array): number {
	let crc = 0xFFFFFFFF;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) {
			crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xEDB88320 : crc >>> 1;
		}
	}
	return (crc ^ 0xFFFFFFFF) >>> 0;
}

/** Собираем zip сами: нужны имена вида `../x`, режим ссылки и завышенный размер — yazl такого не даст */
function buildZip(entries: readonly ZipFixtureEntry[]): Uint8Array {
	const parts: Buffer[] = [];
	const centralParts: Buffer[] = [];
	let offset = 0;
	for (const entry of entries) {
		const nameBytes = Buffer.from(entry.name, 'utf8');
		const data = Buffer.from(entry.data);
		const declaredSize = entry.declaredSize ?? data.length;
		const mode = entry.unixMode ?? 0o100644;
		const flags = 0x0800; // имена в UTF-8

		const local = Buffer.alloc(30 + nameBytes.length);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(flags, 6);
		local.writeUInt16LE(0, 8); // stored: без сжатия
		local.writeUInt16LE(0, 10);
		local.writeUInt16LE(0, 12);
		local.writeUInt32LE(crc32(data), 14);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(declaredSize, 22);
		local.writeUInt16LE(nameBytes.length, 26);
		local.writeUInt16LE(0, 28);
		nameBytes.copy(local, 30);

		const central = Buffer.alloc(46 + nameBytes.length);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE((3 << 8) | 20, 4); // created by: Unix
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(flags, 8);
		central.writeUInt16LE(0, 10);
		central.writeUInt16LE(0, 12);
		central.writeUInt16LE(0, 14);
		central.writeUInt32LE(crc32(data), 16);
		central.writeUInt32LE(data.length, 20);
		central.writeUInt32LE(declaredSize, 24);
		central.writeUInt16LE(nameBytes.length, 28);
		central.writeUInt16LE(0, 30);
		central.writeUInt16LE(0, 32);
		central.writeUInt16LE(0, 34);
		central.writeUInt16LE(0, 36);
		central.writeUInt32LE((((mode & 0xFFFF) << 16) >>> 0), 38);
		central.writeUInt32LE(offset, 42);
		nameBytes.copy(central, 46);

		parts.push(local, data);
		centralParts.push(central);
		offset += local.length + data.length;
	}

	const centralBytes = Buffer.concat(centralParts);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralBytes.length, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20);

	return new Uint8Array(Buffer.concat([...parts, centralBytes, eocd]));
}

/** Байты, у которых магия 7z, но которые 7-Zip никогда не увидит: его подменяет запускатор */
const sevenZipBytes = (): Uint8Array => new Uint8Array([0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C, ...utf8('not really')]);

/** Бинаря нет — именно это и должны увидеть тесты «7z/7zz не найден» */
const noToolRunner = (): ArchiveToolRunner => ({
	async locate(): Promise<ArchiveToolBinary | undefined> {
		return undefined;
	},
	async run(): Promise<ArchiveToolRunResult> {
		throw new Error('запускатор не должен вызываться: бинаря нет');
	},
});

suite('осмотр архива в главном процессе', () => {

	let inspectArchive: typeof InspectorModule.inspectArchive;
	let ArchiveInspectorMainService: typeof InspectorModule.ArchiveInspectorMainService;
	let tempRoot: string;

	suiteSetup(async function () {
		skipInElectronRenderer(this);
		({ inspectArchive, ArchiveInspectorMainService } = await import('../../electron-main/archiveInspectorMainService.js'));
	});

	setup(async () => {
		tempRoot = getRandomTestPath(tmpdir(), 'vsctests', 'archiveinspector');
		await fs.mkdir(tempRoot, { recursive: true });
	});

	teardown(async () => {
		await fs.rm(tempRoot, { recursive: true, force: true });
	});

	test('zip: список записей и текст, временный каталог убран', async () => {
		const zip = buildZip([
			{ name: 'docs/', data: new Uint8Array(0) },
			{ name: 'docs/readme.md', data: utf8('привет, архив\n') },
			{ name: 'logo.png', data: new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x00, 0x01]) },
		]);
		const result = await inspectArchive({ filename: 'bundle.zip', bytes: zip }, { tempRoot, runner: noToolRunner() });

		assert.strictEqual(result.format, 'zip');
		assert.strictEqual(result.tool, 'zip');
		assert.deepStrictEqual(result.errors, []);
		assert.deepStrictEqual(result.entries.map(entry => entry.name), ['docs/', 'docs/readme.md', 'logo.png']);
		assert.deepStrictEqual(result.entries.find(entry => entry.name === 'docs/readme.md')?.size, Buffer.from('привет, архив\n', 'utf8').length);
		assert.deepStrictEqual(result.textBlocks.map(block => block.name), ['docs/readme.md']);
		assert.strictEqual(result.textBlocks[0].text, 'привет, архив\n');
		// дерево не распаковывается: свой временный каталог удалён в finally
		assert.deepStrictEqual(await fs.readdir(tempRoot), []);
	});

	test('zip: выход из каталога пропускается с причиной, остальное читается', async () => {
		const zip = buildZip([
			{ name: '../evil.txt', data: utf8('pwned') },
			{ name: 'nested/../../evil2.txt', data: utf8('pwned') },
			{ name: '/etc/passwd', data: utf8('root:x:0:0') },
			{ name: 'ok.txt', data: utf8('ok') },
		]);
		const result = await inspectArchive({ filename: 'evil.zip', bytes: zip }, { tempRoot, runner: noToolRunner() });

		assert.deepStrictEqual(result.textBlocks.map(block => block.name), ['ok.txt']);
		for (const name of ['../evil.txt', 'nested/../../evil2.txt', '/etc/passwd']) {
			const entry = result.entries.find(candidate => candidate.name === name);
			assert.ok(entry !== undefined, `${name} должен быть в списке как пропущенный`);
			assert.ok(entry.skipped !== undefined && entry.skipped.length > 0, `${name}: причина пропуска`);
		}
		assert.ok(result.warnings.length >= 3);
		assert.deepStrictEqual(result.errors, []);
	});

	test('zip: символическая ссылка не читается как текст', async () => {
		const zip = buildZip([
			{ name: 'link.txt', data: utf8('/etc/passwd'), unixMode: 0o120777 },
			{ name: 'real.txt', data: utf8('real') },
		]);
		const result = await inspectArchive({ filename: 'links.zip', bytes: zip }, { tempRoot, runner: noToolRunner() });

		const link = result.entries.find(entry => entry.name === 'link.txt');
		assert.ok(link?.skipped?.includes('ссылк') ?? false, `причина ссылки: ${link?.skipped}`);
		assert.deepStrictEqual(result.textBlocks.map(block => block.name), ['real.txt']);
	});

	test('zip: большая запись пропускается, степени сжатия проверяются', async () => {
		const zip = buildZip([
			{ name: 'huge.txt', data: utf8('x'), declaredSize: 50 * 1024 * 1024 },
			{ name: 'bomb.txt', data: utf8('0123456789'), declaredSize: 5 * 1024 * 1024 },
			{ name: 'fine.txt', data: utf8('fine') },
		]);
		const result = await inspectArchive({ filename: 'bomb.zip', bytes: zip }, { tempRoot, runner: noToolRunner() });

		const huge = result.entries.find(entry => entry.name === 'huge.txt');
		assert.ok(huge?.skipped?.includes('капа') ?? false, `причина: ${huge?.skipped}`);
		const bomb = result.entries.find(entry => entry.name === 'bomb.txt');
		assert.ok(bomb?.skipped?.includes('степень сжатия') ?? false, `причина: ${bomb?.skipped}`);
		assert.deepStrictEqual(result.textBlocks.map(block => block.name), ['fine.txt']);
	});

	test('zip: кап числа записей обрезает список, а не роняет вложение', async () => {
		const zip = buildZip(Array.from({ length: 5 }, (_unused, index) => ({ name: `f${index}.txt`, data: utf8(`t${index}`) })));
		const result = await inspectArchive(
			{ filename: 'many.zip', bytes: zip },
			{ tempRoot, runner: noToolRunner(), limits: { ...DEFAULT_ARCHIVE_LIMITS, maxEntries: 3 } },
		);

		assert.strictEqual(result.entries.length, 3);
		assert.strictEqual(result.truncated, true);
		assert.ok(result.warnings.some(warning => warning.includes('кап 3 записей')));
		assert.deepStrictEqual(result.errors, []);
	});

	test('zip: битый контейнер — ошибка, а не исключение', async () => {
		const result = await inspectArchive(
			{ filename: 'broken.zip', bytes: new Uint8Array([0x50, 0x4B, 0x03, 0x04, 0x55, 0x55, 0x55, 0x55]) },
			{ tempRoot, runner: noToolRunner() },
		);

		assert.ok(result.errors.length > 0);
		assert.ok(result.warnings.some(warning => warning.includes('7z/7zz не найден')));
		assert.deepStrictEqual(result.entries, []);
	});

	test('tar: список и текст читаются существующей библиотекой', async () => {
		const source = join(tempRoot, 'src');
		await fs.mkdir(join(source, 'docs'), { recursive: true });
		await fs.writeFile(join(source, 'docs', 'notes.txt'), 'заметки\n', 'utf8');
		const tarPath = join(tempRoot, 'bundle.tar');
		const tarModule = await import('tar');
		await tarModule.c({ file: tarPath, cwd: source, portable: true }, ['docs']);

		const result = await inspectArchive(
			{ filename: 'bundle.tar', bytes: new Uint8Array(await fs.readFile(tarPath)) },
			{ tempRoot, runner: noToolRunner() },
		);

		assert.strictEqual(result.format, 'tar');
		assert.strictEqual(result.tool, 'tar');
		assert.deepStrictEqual(result.errors, []);
		assert.ok(result.entries.some(entry => entry.name.includes('docs/notes.txt')), `записи: ${result.entries.map(entry => entry.name).join(', ')}`);
		const notes = result.textBlocks.find(block => block.name.includes('docs/notes.txt'));
		assert.strictEqual(notes?.text, 'заметки\n');
	});

	test('7z: листинг и текст через подставной запускатор', async () => {
		const listing = [
			'Path = docs/',
			'Size = 0',
			'Packed Size = 0',
			'Attributes = D_ drwxr-xr-x',
			'Folder = +',
			'',
			'Path = docs/notes.txt',
			'Size = 15',
			'Packed Size = 12',
			'Attributes = A_ -rw-r--r--',
			'Folder = -',
			'',
			'Path = binary.dat',
			'Size = 4',
			'Packed Size = 4',
			'Folder = -',
			'',
		].join('\n');

		const calls: string[][] = [];
		const runner: ArchiveToolRunner = {
			async locate(): Promise<ArchiveToolBinary | undefined> {
				return { binary: '/fake/7zz', name: '7zz' };
			},
			async run(_binary: string, args: readonly string[]): Promise<ArchiveToolRunResult> {
				calls.push([...args]);
				if (args[0] === 'l') {
					return { code: 0, stdout: utf8(listing), stderr: '' };
				}
				const name = args[args.length - 1];
				return { code: 0, stdout: name === 'docs/notes.txt' ? utf8('заметки\n') : new Uint8Array(0), stderr: '' };
			},
		};

		const result = await inspectArchive({ filename: 'bundle.7z', bytes: sevenZipBytes() }, { tempRoot, runner });

		assert.strictEqual(result.format, '7z');
		assert.strictEqual(result.tool, '7zz');
		assert.deepStrictEqual(result.errors, []);
		assert.deepStrictEqual(result.entries.map(entry => entry.name), ['docs/', 'docs/notes.txt', 'binary.dat']);
		assert.deepStrictEqual(result.textBlocks.map(block => block.name), ['docs/notes.txt']);
		assert.strictEqual(result.textBlocks[0].text, 'заметки\n');
		// листинг — `l -slt -ba`, чтение записи — `x -so`; дерево не распаковывается
		assert.deepStrictEqual(calls[0].slice(0, 4), ['l', '-slt', '-ba', '--']);
		assert.deepStrictEqual(calls[1].slice(0, 4), ['x', '-so', '-y', '--']);
		assert.strictEqual(calls[1][calls[1].length - 1], 'docs/notes.txt');
	});

	test('7z: бинаря нет — честное предупреждение, архив остаётся принятым', async () => {
		const result = await inspectArchive(
			{ filename: 'bundle.7z', bytes: sevenZipBytes() },
			{ tempRoot, runner: noToolRunner() },
		);

		assert.strictEqual(result.format, '7z');
		assert.deepStrictEqual(result.errors, []);
		assert.deepStrictEqual(result.entries, []);
		assert.deepStrictEqual(result.textBlocks, []);
		assert.ok(result.warnings.some(warning => warning.includes('7z/7zz не найден')));
	});

	test('7z: бинарь ответил ошибкой — ошибка в отчёте, архив не роняет вложение', async () => {
		const runner: ArchiveToolRunner = {
			async locate(): Promise<ArchiveToolBinary | undefined> {
				return { binary: '/fake/7z', name: '7z' };
			},
			async run(): Promise<ArchiveToolRunResult> {
				return { code: 2, stdout: new Uint8Array(0), stderr: 'cannot open archive' };
			},
		};
		const result = await inspectArchive({ filename: 'bundle.rar', bytes: new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x00, ...utf8('x')]) }, { tempRoot, runner });

		assert.strictEqual(result.format, 'rar');
		assert.ok(result.errors.some(error => error.includes('код 2') && error.includes('cannot open archive')));
		assert.deepStrictEqual(result.entries, []);
	});

	test('7z: зависший бинарь обрывается по таймауту', async () => {
		const runner: ArchiveToolRunner = {
			async locate(): Promise<ArchiveToolBinary | undefined> {
				return { binary: '/fake/7z', name: '7z' };
			},
			run(): Promise<ArchiveToolRunResult> {
				return new Promise<ArchiveToolRunResult>(() => { /* никогда не отвечает */ });
			},
		};
		const result = await inspectArchive(
			{ filename: 'slow.7z', bytes: sevenZipBytes() },
			{ tempRoot, runner, limits: { ...DEFAULT_ARCHIVE_LIMITS, timeoutMs: 60 } },
		);

		assert.strictEqual(result.truncated, true);
		assert.ok(result.warnings.some(warning => warning.includes('таймауту')));
	});

	test('пустой файл и превышение капа входных байт — ошибки без падения', async () => {
		const empty = await inspectArchive({ filename: 'empty.zip', bytes: new Uint8Array(0) }, { tempRoot, runner: noToolRunner() });
		assert.ok(empty.errors.some(error => error.includes('пуст')));

		const oversized = await inspectArchive(
			{ filename: 'big.zip', bytes: buildZip([{ name: 'a.txt', data: utf8('a') }]) },
			{ tempRoot, runner: noToolRunner(), limits: { ...DEFAULT_ARCHIVE_LIMITS, maxArchiveBytes: 4 } },
		);
		assert.ok(oversized.errors.some(error => error.includes('капа')));
	});

	test('IPC: байты приходят base64, сервис собирает Uint8Array', async () => {
		const service = new ArchiveInspectorMainService({ tempRoot, runner: noToolRunner() });
		const zip = buildZip([{ name: 'a.txt', data: utf8('hello') }]);
		const result = await service.inspect({ filename: 'a.zip', bytesBase64: Buffer.from(zip).toString('base64') });

		assert.strictEqual(result.format, 'zip');
		assert.deepStrictEqual(result.textBlocks.map(block => block.name), ['a.txt']);
		assert.strictEqual(result.textBlocks[0].text, 'hello');
	});
});
