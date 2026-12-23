/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { OFFICE_TEXT_LIMIT_CHARS, OfficeDocumentTextResult, extractOfficeDocumentText, isOfficeZip } from '../../common/officeDocumentText.js';

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? (0xEDB88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let crc = 0xFFFFFFFF;
	for (const byte of bytes) {
		crc = CRC_TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
	}
	return (crc ^ 0xFFFFFFFF) >>> 0;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
	const source = new Blob([new Uint8Array(bytes)]).stream();
	const compressed = source.pipeThrough(new CompressionStream('deflate-raw'));
	return new Uint8Array(await new Response(compressed).arrayBuffer());
}

interface ZipInput {
	readonly name: string;
	readonly data: Uint8Array;
	readonly deflate?: boolean;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const result = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

/** Минимальный zip: STORE или DEFLATE, локальные заголовки + центральный каталог + EOCD */
async function makeZip(entries: readonly ZipInput[]): Promise<Uint8Array> {
	const body: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const entry of entries) {
		const nameBytes = utf8(entry.name);
		const method = entry.deflate ? 8 : 0;
		const payload = entry.deflate ? await deflateRaw(entry.data) : entry.data;
		const crc = crc32(entry.data);

		const local = new Uint8Array(30 + nameBytes.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(4, 20, true);
		lv.setUint16(6, 0, true);
		lv.setUint16(8, method, true);
		lv.setUint16(10, 0, true);
		lv.setUint16(12, 0, true);
		lv.setUint32(14, crc, true);
		lv.setUint32(18, payload.length, true);
		lv.setUint32(22, entry.data.length, true);
		lv.setUint16(26, nameBytes.length, true);
		lv.setUint16(28, 0, true);
		local.set(nameBytes, 30);

		const record = new Uint8Array(46 + nameBytes.length);
		const cv = new DataView(record.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(4, 20, true);
		cv.setUint16(6, 20, true);
		cv.setUint16(8, 0, true);
		cv.setUint16(10, method, true);
		cv.setUint16(12, 0, true);
		cv.setUint16(14, 0, true);
		cv.setUint32(16, crc, true);
		cv.setUint32(20, payload.length, true);
		cv.setUint32(24, entry.data.length, true);
		cv.setUint16(28, nameBytes.length, true);
		cv.setUint16(30, 0, true);
		cv.setUint16(32, 0, true);
		cv.setUint16(34, 0, true);
		cv.setUint16(36, 0, true);
		cv.setUint32(38, 0, true);
		cv.setUint32(42, offset, true);
		record.set(nameBytes, 46);

		body.push(local, payload);
		central.push(record);
		offset += local.length + payload.length;
	}
	const cdOffset = offset;
	const cdSize = central.reduce((sum, part) => sum + part.length, 0);
	const eocd = new Uint8Array(22);
	const ev = new DataView(eocd.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, cdSize, true);
	ev.setUint32(16, cdOffset, true);
	return concatBytes([...body, ...central, eocd]);
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?>'
	+ '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
	+ '<Default Extension="xml" ContentType="application/xml"/>'
	+ '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
	+ '</Types>';

function expectOk(result: OfficeDocumentTextResult): { text: string; truncated: boolean; sheets?: string[]; slides?: number } {
	if ('error' in result) {
		throw new Error(`неожиданная ошибка: ${result.error}`);
	}
	return result;
}

async function makeDocx(documentXml: string, deflate = false): Promise<Uint8Array> {
	return makeZip([
		{ name: '[Content_Types].xml', data: utf8(CONTENT_TYPES) },
		{ name: 'word/document.xml', data: utf8(documentXml), deflate },
	]);
}

const DOCX_DOCUMENT = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
	+ '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
	+ '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Заголовок</w:t></w:r></w:p>'
	+ '<w:p><w:r><w:t>Первый абзац</w:t></w:r></w:p>'
	+ '<w:p><w:r><w:t>Второй абзац</w:t></w:r></w:p>'
	+ '<w:tbl>'
	+ '<w:tr><w:tc><w:p><w:r><w:t>Имя</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Возраст</w:t></w:r></w:p></w:tc></w:tr>'
	+ '<w:tr><w:tc><w:p><w:r><w:t>Иван</w:t></w:r></w:p></w:tc><w:tc><w:p></w:p></w:tc></w:tr>'
	+ '</w:tbl>'
	+ '<w:p><w:r><w:t>После таблицы</w:t></w:r></w:p>'
	+ '<w:sectPr/>'
	+ '</w:body></w:document>';

suite('officeDocumentText: docx/xlsx/pptx своим разбором', () => {

	test('docx: абзацы и заголовок идут в порядке документа, таблица с пустой ячейкой', async () => {
		const result = expectOk(await extractOfficeDocumentText(await makeDocx(DOCX_DOCUMENT), 'notes.docx'));
		assert.strictEqual(result.truncated, false);
		assert.ok(result.text.includes('Заголовок'), 'заголовок не потерян');
		assert.ok(result.text.indexOf('Заголовок') < result.text.indexOf('Первый абзац'), 'порядок абзацев');
		assert.ok(result.text.indexOf('Первый абзац') < result.text.indexOf('Второй абзац'));
		assert.ok(result.text.indexOf('Второй абзац') < result.text.indexOf('| Имя | Возраст |'), 'таблица на своём месте');
		assert.ok(result.text.includes('| Имя | Возраст |'), 'шапка таблицы');
		assert.ok(result.text.includes('| Иван |  |'), 'пустая ячейка сохраняется, колонки не съезжают');
		assert.ok(result.text.indexOf('После таблицы') > result.text.indexOf('| Иван |  |'));
	});

	test('docx: запись DEFLATE распаковывается через DecompressionStream', async () => {
		const result = expectOk(await extractOfficeDocumentText(await makeDocx(DOCX_DOCUMENT, true), 'deflate.docx'));
		assert.ok(result.text.includes('Первый абзац'));
		assert.ok(result.text.includes('| Имя | Возраст |'), 'таблица из сжатой части тоже прочитана');
	});

	test('xlsx: общие строки, inline-строка, пустая ячейка в середине, формула без значения, порядок листов из workbook', async () => {
		const workbook = '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
			+ '<sheets>'
			+ '<sheet name="Итоги" sheetId="2" r:id="rId1"/>'
			+ '<sheet name="Данные" sheetId="1" r:id="rId2"/>'
			+ '</sheets></workbook>';
		const rels = '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
			+ '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>'
			+ '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
			+ '</Relationships>';
		const shared = '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">'
			+ '<si><t>Привет</t></si><si><r><t>Мир</t></r></si></sst>';
		const sheet1 = '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
			+ '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Inline</t></is></c></row>'
			+ '<row r="2"><c r="A2"><v>10</v></c><c r="B2"><f>SUM(A1:C1)</f></c><c r="C2" t="str"><v>строка</v></c></row>'
			+ '</sheetData></worksheet>';
		const sheet2 = '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
			+ '<row r="1"><c r="A1" t="s"><v>1</v></c></row>'
			+ '</sheetData></worksheet>';
		const bytes = await makeZip([
			{ name: '[Content_Types].xml', data: utf8(CONTENT_TYPES) },
			{ name: 'xl/workbook.xml', data: utf8(workbook) },
			{ name: 'xl/_rels/workbook.xml.rels', data: utf8(rels) },
			{ name: 'xl/sharedStrings.xml', data: utf8(shared) },
			{ name: 'xl/worksheets/sheet1.xml', data: utf8(sheet1) },
			{ name: 'xl/worksheets/sheet2.xml', data: utf8(sheet2) },
		]);
		const result = expectOk(await extractOfficeDocumentText(bytes, 'book.xlsx'));
		assert.deepStrictEqual(result.sheets, ['Итоги', 'Данные'], 'листы в порядке workbook.xml');
		assert.ok(result.text.includes('## Итоги') && result.text.includes('## Данные'));
		assert.ok(result.text.indexOf('## Итоги') < result.text.indexOf('## Данные'), 'порядок листов не по номеру файла');
		assert.ok(result.text.includes('| Привет |  | Inline |'), 'общая строка, пустая ячейка и inline-строка');
		assert.ok(result.text.includes('| 10 | (SUM(A1:C1)) | строка |'), 'формула без значения показана в скобках');
		assert.ok(result.text.includes('| Мир |'), 'вторая общая строка');
	});

	test('xlsx: целиком пустые строки листа не попадают в таблицу — объединённые ячейки не дают мусора', async () => {
		const workbook = '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
			+ '<sheets><sheet name="Канвас" sheetId="1" r:id="rId1"/></sheets></workbook>';
		const rels = '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
			+ '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
			+ '</Relationships>';
		const sheet = '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
			+ '<row r="1"/>'
			+ '<row r="2"><c r="A2" t="inlineStr"><is><t>Сегмент</t></is></c><c r="B2" t="inlineStr"><is><t>Боли</t></is></c></row>'
			+ '<row r="3"><c r="C3"/></row>'
			+ '<row r="4"><c r="A4" t="inlineStr"><is><t>Школьники</t></is></c><c r="B4" t="inlineStr"><is><t>Скука</t></is></c></row>'
			+ '</sheetData></worksheet>';
		const bytes = await makeZip([
			{ name: '[Content_Types].xml', data: utf8(CONTENT_TYPES) },
			{ name: 'xl/workbook.xml', data: utf8(workbook) },
			{ name: 'xl/_rels/workbook.xml.rels', data: utf8(rels) },
			{ name: 'xl/worksheets/sheet1.xml', data: utf8(sheet) },
		]);
		const result = expectOk(await extractOfficeDocumentText(bytes, 'canvas.xlsx'));
		const tableLines = result.text.split('\n').filter(line => line.startsWith('|') && !line.startsWith('| ---'));
		// Ширина таблицы — по самому широкому месту листа (здесь три колонки из-за C3), пустые строки уходят
		assert.deepStrictEqual(tableLines, ['| Сегмент | Боли |  |', '| Школьники | Скука |  |'], 'пустые строки листа пропущены, первая непустая — заголовок');
	});

	const slideXml = (title: string, body: string[], table?: string[][]): string => {
		const paragraphs = body.map(text => `<a:p><a:r><a:t>${text}</a:t></a:r></a:p>`).join('');
		const tableXml = table
			? `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Таблица"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>`
				+ `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid/>`
				+ table.map(row => `<a:tr h="1">${row.map(cell => `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>${cell}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`).join('')}</a:tr>`).join('')
				+ `</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
			: '';
		return '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
			// тело раньше заголовка: заголовок всё равно должен выводиться первым
			+ `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Текст"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paragraphs}</p:txBody></p:sp>`
			+ `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Заголовок 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>`
			+ tableXml
			+ '</p:spTree></p:cSld></p:sld>';
	};

	test('pptx: заголовок первым, таблица, порядок слайдов из presentation.xml, а не по номеру файла', async () => {
		const presentation = '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
			+ '<p:sldIdLst>'
			+ '<p:sldId id="257" r:id="rId2"/>'
			+ '<p:sldId id="256" r:id="rId1"/>'
			+ '</p:sldIdLst></p:presentation>';
		const rels = '<?xml version="1.0" encoding="UTF-8"?>'
			+ '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
			+ '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>'
			+ '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>'
			+ '</Relationships>';
		const bytes = await makeZip([
			{ name: '[Content_Types].xml', data: utf8(CONTENT_TYPES) },
			{ name: 'ppt/presentation.xml', data: utf8(presentation) },
			{ name: 'ppt/_rels/presentation.xml.rels', data: utf8(rels) },
			{ name: 'ppt/slides/slide1.xml', data: utf8(slideXml('Первый слайд', ['Текст первого'])) },
			{ name: 'ppt/slides/slide2.xml', data: utf8(slideXml('Второй слайд', ['Текст второго'], [['Колонка', 'Значение'], ['x', 'y']])) },
		]);
		const result = expectOk(await extractOfficeDocumentText(bytes, 'deck.pptx'));
		assert.strictEqual(result.slides, 2);
		const slide1 = result.text.indexOf('## Слайд 1');
		const slide2 = result.text.indexOf('## Слайд 2');
		assert.ok(slide1 >= 0 && slide2 > slide1, 'оба слайда на месте в порядке презентации');
		const firstSlideText = result.text.slice(slide1, slide2);
		const secondSlideText = result.text.slice(slide2);
		assert.ok(firstSlideText.includes('### Второй слайд'), 'первым идёт слайд из slide2.xml по r:id');
		assert.ok(!firstSlideText.includes('Первый слайд'), 'slide1.xml не попал в первый слайд');
		assert.ok(secondSlideText.includes('### Первый слайд'), 'вторым идёт slide1.xml');
		assert.ok(firstSlideText.indexOf('### Второй слайд') < firstSlideText.indexOf('Текст второго'), 'заголовок первым');
		assert.ok(firstSlideText.includes('| Колонка | Значение |') && firstSlideText.includes('| x | y |'), 'таблица слайда');
	});

	test('битый или обрезанный файл даёт честную ошибку по-русски', async () => {
		const brokenZip = await extractOfficeDocumentText(new Uint8Array([0x50, 0x4B, 0x03, 0x04, 0x00, 0x01, 0x02]), 'broken.docx');
		assert.ok('error' in brokenZip && brokenZip.error.length > 0, 'битый zip — ошибка');
		assert.match(('error' in brokenZip ? brokenZip.error : ''), /[а-яА-Я]/, 'ошибка по-русски');

		const badXml = await makeDocx('<w:document><w:body><w:p><w:t>не закрыто');
		const badXmlResult = await extractOfficeDocumentText(badXml, 'bad.docx');
		assert.ok('error' in badXmlResult, 'повреждённый XML — ошибка');
		assert.match(('error' in badXmlResult ? badXmlResult.error : ''), /XML/, 'ошибка называет XML');
	});

	test('превышение лимита текста: truncated и пометка «Документ обрезан» в конце', async () => {
		const paragraph = `<w:p><w:r><w:t>${'а'.repeat(1000)}</w:t></w:r></w:p>`;
		const documentXml = '<?xml version="1.0" encoding="UTF-8"?>'
			+ `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph.repeat(400)}</w:body></w:document>`;
		const result = expectOk(await extractOfficeDocumentText(await makeDocx(documentXml), 'big.docx'));
		assert.strictEqual(result.truncated, true);
		assert.ok(result.text.includes('Документ обрезан:'), 'пометка обрезки в тексте');
		assert.ok(result.text.startsWith('а'.repeat(100)), 'начало документа сохранилось');
		assert.ok(result.text.length <= OFFICE_TEXT_LIMIT_CHARS + 200, 'текст ограничен лимитом');
	});

	test('isOfficeZip распознаёт офисный zip и не путает с обычным архивом', async () => {
		const docx = await makeDocx(DOCX_DOCUMENT);
		assert.strictEqual(isOfficeZip(docx), true, 'каталог с [Content_Types].xml — офисный документ');
		const plain = await makeZip([{ name: 'readme.txt', data: utf8('просто архив') }]);
		assert.strictEqual(isOfficeZip(plain), false, 'обычный zip остаётся архивом');
	});
});
