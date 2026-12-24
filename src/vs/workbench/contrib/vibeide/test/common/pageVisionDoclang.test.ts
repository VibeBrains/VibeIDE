/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { DOCLANG_MAX_CHARS, doclangToMarkdown } from '../../common/pageVision/doclang.js';

/**
 * Обрезки настоящих ответов модели (страницы p01, p03, p07, p19 из замера 24.12.2026):
 * таблица с пустой ячейкой, код в CDATA, координаты, заголовки и списки.
 */

suite('DocLang → Markdown — страница читается структурой', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const p03Table = '<doclang><page_header><layer value="furniture"/><location value="39"/><location value="8"/><location value="203"/><location value="13"/>АВАРИЙНЫЙ ПРИЕМ: ДАННЫЕ, ВАЛИДАЦИЯ, БЕЗОПАСНОСТЬ</page_header><table><location value="39"/><location value="31"/><location value="472"/><location value="109"/><ecel/><ched/>Без сертифицированного СКЗИ<ched/>С сертифицированным СКЗИ<nl/><fcel/>Подпись билета и манифеста<fcel/>ECDSA<fcel/>ГОСТ &amp; КриптоПро<nl/><fcel/><fcel/><fcel/><nl/><fcel/>Чем<fcel/>Встроенная криптография Node.js<fcel/>КриптоПро CSP — обычно уже стоит на АРМ для подписи ЭП<nl/></table></doclang>';

	test('таблица с пустой ячейкой: колонки не съезжают, пустые строки не выводятся, координаты убраны', () => {
		const result = doclangToMarkdown(p03Table);
		assert.strictEqual(result.tables, 1);
		assert.strictEqual(result.truncated, false);
		assert.strictEqual(result.markdown, [
			'АВАРИЙНЫЙ ПРИЕМ: ДАННЫЕ, ВАЛИДАЦИЯ, БЕЗОПАСНОСТЬ',
			'',
			'|  | Без сертифицированного СКЗИ | С сертифицированным СКЗИ |',
			'| --- | --- | --- |',
			'| Подпись билета и манифеста | ECDSA | ГОСТ & КриптоПро |',
			'| Чем | Встроенная криптография Node.js | КриптоПро CSP — обычно уже стоит на АРМ для подписи ЭП |',
		].join('\n'));
		assert.ok(!result.markdown.includes('<location'));
		assert.ok(!result.markdown.includes('<layer'));
	});

	test('код в CDATA не теряется, сущности раскрываются, служебные теги не остаются', () => {
		const p03Code = '<doclang>'
			+ '<text><location value="48"/><location value="171"/><location value="52"/><location value="179"/>{</text>'
			+ '<text><location value="58"/><location value="181"/><location value="311"/><location value="188"/><![CDATA["uuid": "6f1c2a90-3b7e-4d2a-9c41-0e8b5d7f1a22",]]></text>'
			+ '<text><location value="58"/><location value="200"/><location value="278"/><location value="208"/><![CDATA["createdAt": "2026-11-26T09:14:00+03:00",]]></text>'
			+ '<text><location value="58"/><location value="286"/><location value="198"/><location value="294"/><![CDATA["confirmedByDoctor": true,]]></text>'
			+ '<text><location value="58"/><location value="296"/><location value="107"/><location value="304"/><![CDATA["log": []]]></text>'
			+ '<text><![CDATA[код с <тегом> и &amp; остаётся как есть]]></text>'
			+ '<text>Вне CDATA: &lt;текст&gt; &quot;в кавычках&quot; &apos;так&apos; &#171;ёлка&#187; &#x41;</text>'
			+ '</doclang>';
		const result = doclangToMarkdown(p03Code);
		assert.ok(result.markdown.includes('"uuid": "6f1c2a90-3b7e-4d2a-9c41-0e8b5d7f1a22",'));
		assert.ok(result.markdown.includes('"createdAt": "2026-11-26T09:14:00+03:00",'));
		assert.ok(result.markdown.includes('"confirmedByDoctor": true,'));
		assert.ok(result.markdown.includes('"log": []'));
		assert.ok(result.markdown.includes('код с <тегом> и &amp; остаётся как есть'));
		assert.ok(result.markdown.includes('Вне CDATA: <текст> "в кавычках" \'так\' «ёлка» A'));
		assert.ok(!result.markdown.includes('<![CDATA['));
		assert.ok(!result.markdown.includes(']]>'));
		assert.ok(!result.markdown.includes('<location'));
	});

	test('заголовки по уровню, списки, формула и подпись картинки', () => {
		const p01 = '<doclang><list><ldiv><marker>•</marker></ldiv><location value="46"/><location value="247"/><location value="467"/><location value="278"/>Серверная валидация не пишется завново &lt;b&gt;<ldiv><marker>•</marker></ldiv><location value="46"/><location value="281"/><location value="453"/><location value="312"/>Пробная отправка ничего не оставляет &quot;на сервере&quot; и &apos;так&apos;</list><section_header_level_1><location value="1"/>Заголовок первого уровня</section_header_level_1><heading level="2"><location value="39"/><location value="376"/><location value="279"/><location value="388"/>4. Формат данных и шифрование</heading><text><location value="1"/>Шифруется &#171;всё&#187; &amp; даже больше</text><formula><![CDATA[E = mc^2]]></formula><picture><location value="1"/></picture><picture><caption>Рис. 1. Схема</caption></picture><page_footer><layer value="furniture"/><location value="441"/><location value="498"/><location value="473"/><location value="503"/>Page 4 of 12</page_footer></doclang>';
		const result = doclangToMarkdown(p01);
		assert.strictEqual(result.markdown, [
			'- Серверная валидация не пишется завново <b>',
			'- Пробная отправка ничего не оставляет "на сервере" и \'так\'',
			'',
			'# Заголовок первого уровня',
			'',
			'## 4. Формат данных и шифрование',
			'',
			'Шифруется «всё» & даже больше',
			'',
			'$$',
			'E = mc^2',
			'$$',
			'',
			'Рис. 1. Схема',
			'',
			'Page 4 of 12',
		].join('\n'));
	});

	test('лимит текста: пометка в конце и признак обрезания', () => {
		const big = '<doclang>' + Array.from({ length: 300 }, () => `<text>${'я'.repeat(1000)}</text>`).join('') + '</doclang>';
		const result = doclangToMarkdown(big);
		assert.strictEqual(result.truncated, true);
		assert.ok(result.markdown.length <= DOCLANG_MAX_CHARS);
		assert.ok(result.markdown.includes('вывод обрезан по лимиту'));
		assert.strictEqual(doclangToMarkdown('<doclang><text>коротко</text></doclang>').truncated, false);
	});

	const line = (x0: number, y0: number, x1: number, y1: number, text: string): string =>
		`<text><location value="${x0}"/><location value="${y0}"/><location value="${x1}"/><location value="${y1}"/>${text}</text>`;

	test('код без тега <code>: плотный ряд коротких строк, выровненных слева, становится блоком кода', () => {
		const code = '<doclang>'
			// вводный абзац отстоит от кода на высоту строки — в ряд он не попадает
			+ line(48, 150, 300, 158, 'Формат отправки на сервер')
			+ line(48, 171, 52, 179, '{')
			+ line(58, 181, 311, 188, '"uuid": "6f1c2a90",')
			+ line(58, 191, 198, 199, '"promedVersion": "12.x.y",')
			+ line(58, 201, 120, 209, '"author": { "id": 0 }')
			+ line(48, 230, 300, 238, 'Один пакет на приём')
			+ '</doclang>';
		const markdown = doclangToMarkdown(code).markdown;
		assert.ok(markdown.includes('```\n{\n"uuid": "6f1c2a90",\n"promedVersion": "12.x.y",\n"author": { "id": 0 }\n```'), markdown);
		assert.ok(markdown.startsWith('Формат отправки на сервер'), 'абзац до кода остался абзацем');
		assert.ok(markdown.endsWith('Один пакет на приём'), 'абзац после кода остался абзацем');
	});

	test('код без тега <code>: абзацы с просветом и ряд короче трёх строк блоком не становятся', () => {
		const gaps = '<doclang>'
			+ line(48, 160, 300, 168, 'Первый абзац страницы')
			+ line(48, 190, 300, 198, 'Второй абзац через просвет')
			+ line(48, 220, 300, 228, 'Третий абзац через просвет')
			+ line(10, 240, 30, 246, 'Короткий')
			+ line(200, 241, 240, 247, 'ряд')
			+ '</doclang>';
		const markdown = doclangToMarkdown(gaps).markdown;
		assert.ok(!markdown.includes('```'), markdown);
		assert.strictEqual(markdown.split('\n\n').length, 5, 'пять отдельных абзацев');
	});

	test('несколько таблиц считаются, пустая таблица не выводится', () => {
		const two = '<doclang><table><ched/>A<nl/><fcel/>1<nl/></table><table><ched/>B<nl/><fcel/>2<nl/></table><table><fcel/><fcel/><nl/></table></doclang>';
		const result = doclangToMarkdown(two);
		assert.strictEqual(result.tables, 2);
		assert.ok(result.markdown.includes('| A |'));
		assert.ok(result.markdown.includes('| B |'));
	});
});
