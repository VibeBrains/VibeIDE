/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { resolveAttachmentMime, routeAttachmentFiles, unsupportedAttachmentsMessage } from '../../browser/attachmentFileRouting.js';

/**
 * Общий seam внешних вложений (ATTACHMENTS-1026): через routeAttachmentFiles проходят и drop
 * на композере, и change скрытого input скрепки. Регрессия: пустой/unknown MIME не должен
 * молча исчезать — файл восстанавливается по расширению либо уходит в unsupported с ошибкой
 */
suite('attachment file routing (drop и скрепка)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const f = (name: string, type: string) => new File([new Uint8Array([1, 2, 3])], name, { type });

	/** Файл с явными байтами: часть нового контракта определяется содержимым (сниффинг), а не одним расширением */
	const fbytes = (name: string, type: string, bytes: number[]) => new File([new Uint8Array(bytes)], name, { type });

	const textBytes = (text: string): number[] => Array.from(new TextEncoder().encode(text));

	/** Сигнатуры контейнеров и исполняемых файлов: такие файлы нельзя терять в unsupported */
	const MZ = [0x4D, 0x5A, 0x90, 0x00];
	const ZIP = [0x50, 0x4B, 0x03, 0x04];
	const SEVEN_ZIP = [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C];
	const RAR = [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x00];
	const TAR = (() => {
		const bytes = new Array<number>(512).fill(0);
		const magic = 'ustar';
		for (let i = 0; i < magic.length; i++) {
			bytes[257 + i] = magic.charCodeAt(i);
		}
		return bytes;
	})();

	/**
	 * Имена файлов в бакете результата. Читаем через рефлексию намеренно: следующий контракт добавляет
	 * texts/archives/binaries, и тест должен компилироваться до появления этих полей, падая на рантайме
	 * там, где поведение ещё не реализовано (а не на отсутствующем импорте)
	 */
	const namesIn = (routed: object, bucket: string): string[] => {
		const value: unknown = Reflect.get(routed, bucket);
		if (!Array.isArray(value)) {
			return [];
		}
		return value.filter((file: unknown): file is File => file instanceof File).map(file => file.name);
	};

	/** Фактическая раскладка по всем бакетам контракта — сравнивается целиком через assert.deepStrictEqual */
	const byBucket = (routed: object): Record<string, string[]> => ({
		images: namesIn(routed, 'images'),
		pdfs: namesIn(routed, 'pdfs'),
		texts: namesIn(routed, 'texts'),
		archives: namesIn(routed, 'archives'),
		binaries: namesIn(routed, 'binaries'),
		unsupported: namesIn(routed, 'unsupported'),
	});

	test('typed PNG/PDF проходят как раньше, объект не пересоздаётся', () => {
		const png = f('a.png', 'image/png');
		const pdf = f('b.pdf', 'application/pdf');
		const r = routeAttachmentFiles([png, pdf]);
		assert.strictEqual(r.images.length, 1);
		assert.strictEqual(r.pdfs.length, 1);
		assert.strictEqual(r.unsupported.length, 0);
		assert.strictEqual(r.images[0], png, 'typed-файл должен пройти тот же объект');
		assert.strictEqual(r.pdfs[0], pdf);
	});

	test('пустой MIME с расширением изображения/PDF восстанавливается и роутится', () => {
		const png = f('фото.png', '');
		const pdf = f('doc.pdf', '');
		const r = routeAttachmentFiles([png, pdf]);
		assert.strictEqual(r.unsupported.length, 0, 'пустой MIME не должен теряться молча');
		assert.strictEqual(r.images.length, 1);
		assert.strictEqual(r.pdfs.length, 1);
		assert.strictEqual(r.images[0].type, 'image/png', 'downstream validate/process должны видеть MIME');
		assert.strictEqual(r.images[0].name, 'фото.png');
		assert.strictEqual(r.images[0].size, png.size, 'данные файла сохраняются');
		assert.strictEqual(r.pdfs[0].type, 'application/pdf');
	});

	test('application/octet-stream восстанавливается по расширению', () => {
		const jpg = f('shot.jpg', 'application/octet-stream');
		const r = routeAttachmentFiles([jpg]);
		assert.strictEqual(r.images.length, 1);
		assert.strictEqual(r.images[0].type, 'image/jpeg');
	});

	test('неизвестное расширение уходит в unsupported с именем для видимой ошибки', () => {
		const exe = f('setup.exe', '');
		const doc = f('notes.docx', 'application/octet-stream');
		const r = routeAttachmentFiles([exe, doc]);
		assert.strictEqual(r.images.length, 0);
		assert.strictEqual(r.pdfs.length, 0);
		assert.strictEqual(r.unsupported.length, 2);
		assert.strictEqual(r.unsupported[0], exe);
		const msg = unsupportedAttachmentsMessage(r.unsupported);
		assert.ok(msg.startsWith('Неподдерживаемый тип файла:'), 'заголовок ошибки');
		assert.ok(msg.includes('setup.exe') && msg.includes('notes.docx'), 'сообщение называет оба файла');
		assert.ok(msg.includes('Прикреплять можно изображения (PNG, JPEG, WebP, GIF, SVG) и PDF'), 'перечень поддерживаемых типов');
	});

	test('типизированный image/* вне allow-list роутится в images — ошибку даст validate', () => {
		const tiff = f('scan.tiff', 'image/tiff');
		const r = routeAttachmentFiles([tiff]);
		assert.strictEqual(r.images.length, 1, 'image/* идёт в addImages, visible error там же как раньше');
		assert.strictEqual(r.unsupported.length, 0);
	});

	test('resolveAttachmentMime: регистр расширения не важен, без расширения — пусто', () => {
		assert.strictEqual(resolveAttachmentMime(f('A.JPEG', '')), 'image/jpeg');
		assert.strictEqual(resolveAttachmentMime(f('noext', '')), '');
		assert.strictEqual(resolveAttachmentMime(f('x.png', 'image/png')), 'image/png');
	});

	// --- Новый контракт вложений: texts/archives/binaries рядом с images/pdfs, unsupported — только для непонятного ---

	test('README.md с пустым MIME и текстовым содержимым уходит в texts, unsupported пуст', () => {
		const readme = fbytes('README.md', '', textBytes('# VibeIDE\n\nattach me\n'));
		const r = routeAttachmentFiles([readme]);
		assert.deepStrictEqual(Object.keys(r).sort(), ['archives', 'binaries', 'images', 'pdfs', 'texts', 'unsupported'], 'ровно бакеты нового контракта');
		assert.deepStrictEqual(byBucket(r), {
			images: [],
			pdfs: [],
			texts: ['README.md'],
			archives: [],
			binaries: [],
			unsupported: [],
		});
	});

	test('app.log и settings.ini с application/octet-stream уходят в texts', () => {
		const log = fbytes('app.log', 'application/octet-stream', textBytes('2026-11-29 info ready\n'));
		const ini = fbytes('settings.ini', 'application/octet-stream', textBytes('[core]\nname=vibe\n'));
		const r = routeAttachmentFiles([log, ini]);
		assert.deepStrictEqual(byBucket(r), {
			images: [],
			pdfs: [],
			texts: ['app.log', 'settings.ini'],
			archives: [],
			binaries: [],
			unsupported: [],
		});
	});

	test('файл notes без расширения уходит в texts (допустим сниффинг содержимого)', () => {
		const notes = fbytes('notes', '', textBytes('buy milk\n'));
		const r = routeAttachmentFiles([notes]);
		assert.deepStrictEqual(byBucket(r), {
			images: [],
			pdfs: [],
			texts: ['notes'],
			archives: [],
			binaries: [],
			unsupported: [],
		});
	});

	test('bundle.zip, bundle.7z, bundle.rar, bundle.tar уходят в archives, unsupported пуст', () => {
		const zip = fbytes('bundle.zip', '', ZIP);
		const sevenZip = fbytes('bundle.7z', '', SEVEN_ZIP);
		const rar = fbytes('bundle.rar', '', RAR);
		const tar = fbytes('bundle.tar', '', TAR);
		const r = routeAttachmentFiles([zip, sevenZip, rar, tar]);
		assert.deepStrictEqual(byBucket(r), {
			images: [],
			pdfs: [],
			texts: [],
			archives: ['bundle.zip', 'bundle.7z', 'bundle.rar', 'bundle.tar'],
			binaries: [],
			unsupported: [],
		});
	});

	test('setup.exe с MZ и неизвестный бинарь уходят в binaries, не в images и не в unsupported', () => {
		const exe = fbytes('setup.exe', '', MZ);
		const firmware = fbytes('firmware', '', MZ);
		const r = routeAttachmentFiles([exe, firmware]);
		assert.deepStrictEqual(byBucket(r), {
			images: [],
			pdfs: [],
			texts: [],
			archives: [],
			binaries: ['setup.exe', 'firmware'],
			unsupported: [],
		});
	});

	test('.png с MZ-содержимым уходит в binaries, а не в images: содержимое сильнее расширения', () => {
		const fakePng = fbytes('photo.png', '', MZ);
		const r = routeAttachmentFiles([fakePng]);
		assert.deepStrictEqual(byBucket(r), {
			images: [],
			pdfs: [],
			texts: [],
			archives: [],
			binaries: ['photo.png'],
			unsupported: [],
		});
	});
});
