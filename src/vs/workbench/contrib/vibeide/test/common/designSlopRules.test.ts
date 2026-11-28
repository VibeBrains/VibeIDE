/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	contrastRatio,
	DocumentSnapshot,
	ElementSnapshot,
	hueSaturation,
	mergeViewportFindings,
	reviewDesign,
	RULE_COUNT,
	summarize,
} from '../../common/designReview/designSlopRules.js';
import { ALL_RULE_IDS, RULE, RULE_META, RuleId } from '../../common/designReview/ruleIds.js';
import { SLOP_CATALOG_JSONC } from '../../common/slopCatalog.generated.js';
import { compileSlopCatalog, lexicalSlopCatalog, parseSlopCatalog } from '../../common/textSlop/slopCatalog.js';
import { analyzeTextSlop, SlopFinding } from '../../common/textSlop/textSlop.js';

/** The page copy catalogue the product uses: the shipped text-slop catalogue, list and template rules only. */
const pageSlopCatalog = lexicalSlopCatalog(compileSlopCatalog(parseSlopCatalog(SLOP_CATALOG_JSONC, () => { })!, () => { }));

/** The findings the product hands the rules — computed per text before they run, as the worker does. */
const pageSlopOf = (snapshot: DocumentSnapshot): ReadonlyMap<string, readonly SlopFinding[]> =>
	new Map(snapshot.elements.map(element => [element.text, analyzeTextSlop(element.text, pageSlopCatalog).findings]));

/** A neutral element: dark text on white, comfortable everything. Tests override one field at a time. */
const el = (over: Partial<ElementSnapshot> = {}): ElementSnapshot => ({
	selector: 'main > p',
	parentSelector: 'main',
	tag: 'p',
	text: '',
	classes: [],
	childTags: [],
	cardDepth: 0,
	fontSizePx: 16,
	lineHeightPx: 24,
	letterSpacingPx: 0,
	fontFamily: 'PT Sans, sans-serif',
	fontWeight: 400,
	fontStyle: 'normal',
	textTransform: 'none',
	textAlign: 'left',
	color: [17, 17, 17],
	backgroundColor: [255, 255, 255],
	ownBackgroundAlpha: 0,
	backgroundImage: 'none',
	backgroundClip: 'border-box',
	boxShadow: 'none',
	backdropFilter: 'none',
	borderRadiusPx: 0,
	borderWidthPx: { top: 0, right: 0, bottom: 0, left: 0 },
	borderColor: [0, 0, 0],
	borderAlpha: 0,
	animationName: 'none',
	animationTimingFunction: 'ease',
	animationDurationMs: 0,
	transitionProperty: 'none',
	transitionTimingFunction: 'ease',
	position: 'static',
	zIndex: 0,
	overflowX: 'visible',
	overflowY: 'visible',
	widthPx: 600,
	heightPx: 48,
	leftPx: 0,
	topPx: 0,
	scrollWidthPx: 600,
	clientWidthPx: 600,
	paddingPx: { top: 0, right: 0, bottom: 0, left: 0 },
	marginPx: { top: 0, right: 0, bottom: 0, left: 0 },
	imgSrc: '',
	imgNaturalWidthPx: 0,
	svgShapeCount: 0,
	textLineCount: 0,
	linesEndingWithShortWord: 0,
	lastLineWordCount: 0,
	interactive: false,
	outlineStyle: 'auto',
	outlineWidthPx: 2,
	hasFocusRule: true,
	hasHoverRule: true,
	disabled: false,
	styleRulesUnreadable: false,
	accessibleName: 'элемент',
	isFormField: false,
	inputType: '',
	hasPlaceholder: false,
	hasAltAttribute: true,
	ariaInvalid: false,
	describedByText: '',
	isRequiredField: false,
	...over,
});

const doc = (elements: ElementSnapshot[], over: Partial<DocumentSnapshot> = {}): DocumentSnapshot => ({
	url: 'https://example.com/',
	viewportWidthPx: 1280,
	viewportHeightPx: 800,
	elements,
	headings: [],
	...over,
});

const rulesFired = (snapshot: DocumentSnapshot): string[] => [...new Set(reviewDesign(snapshot, undefined, { pageSlop: pageSlopOf(snapshot) }).map(f => f.rule))].sort();

suite('компонентные правила', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const cell = (over: Partial<ElementSnapshot>) => el({ tag: 'td', parentSelector: 'table > tbody', widthPx: 90, heightPx: 24, ...over });

	test('столбец чисел, выключенный влево, — находка', () => {
		const page = doc([
			cell({ selector: 'td.sum:nth-of-type(1)', text: '1 200', leftPx: 300, topPx: 0 }),
			cell({ selector: 'td.sum:nth-of-type(2)', text: '340', leftPx: 300, topPx: 30 }),
			cell({ selector: 'td.sum:nth-of-type(3)', text: '12 000,50', leftPx: 300, topPx: 60 }),
		]);
		assert.ok(rulesFired(page).includes(RULE.numericColumnNotRightAligned), rulesFired(page).join(', '));
	});

	test('тот же столбец по правому краю молчит', () => {
		const page = doc([
			cell({ selector: 'td.sum:nth-of-type(1)', text: '1 200', leftPx: 300, topPx: 0, textAlign: 'right' }),
			cell({ selector: 'td.sum:nth-of-type(2)', text: '340', leftPx: 300, topPx: 30, textAlign: 'right' }),
			cell({ selector: 'td.sum:nth-of-type(3)', text: '12 000,50', leftPx: 300, topPx: 60, textAlign: 'right' }),
		]);
		assert.ok(!rulesFired(page).includes(RULE.numericColumnNotRightAligned), rulesFired(page).join(', '));
	});

	test('столбец слов правилу не подчиняется', () => {
		// Текст выравнивают по левому краю, и это не дефект, а норма набора.
		const page = doc([
			cell({ selector: 'td.name:nth-of-type(1)', text: 'Первый', leftPx: 40, topPx: 0 }),
			cell({ selector: 'td.name:nth-of-type(2)', text: 'Второй', leftPx: 40, topPx: 30 }),
			cell({ selector: 'td.name:nth-of-type(3)', text: 'Третий', leftPx: 40, topPx: 60 }),
		]);
		assert.ok(!rulesFired(page).includes(RULE.numericColumnNotRightAligned), rulesFired(page).join(', '));
	});

	test('длинная таблица без закреплённых заголовков — замечание', () => {
		const page = doc([
			el({ selector: 'table', tag: 'table', widthPx: 900, heightPx: 1400, text: '' }),
			el({ selector: 'table > thead > th', tag: 'th', parentSelector: 'table > thead', text: 'Дата', widthPx: 200, heightPx: 32 }),
		]);
		assert.ok(rulesFired(page).includes(RULE.tableHeaderScrollsAway), rulesFired(page).join(', '));
	});

	test('закреплённая шапка снимает вопрос, короткая таблица — тоже', () => {
		const sticky = doc([
			el({ selector: 'table', tag: 'table', widthPx: 900, heightPx: 1400, text: '' }),
			el({ selector: 'table > thead > th', tag: 'th', parentSelector: 'table > thead', text: 'Дата', widthPx: 200, heightPx: 32, position: 'sticky' }),
		]);
		const short = doc([
			el({ selector: 'table', tag: 'table', widthPx: 900, heightPx: 300, text: '' }),
			el({ selector: 'table > thead > th', tag: 'th', parentSelector: 'table > thead', text: 'Дата', widthPx: 200, heightPx: 32 }),
		]);
		assert.deepStrictEqual(
			[rulesFired(sticky).includes(RULE.tableHeaderScrollsAway), rulesFired(short).includes(RULE.tableHeaderScrollsAway)],
			[false, false]);
	});

	test('модалка выше экрана без внутренней прокрутки — ошибка', () => {
		// Окно, переросшее экран, прячет собственные кнопки: решение принять нельзя.
		const page = doc([el({ selector: 'dialog', tag: 'dialog', widthPx: 600, heightPx: 1200, text: 'Подтвердите' })]);
		assert.ok(rulesFired(page).includes(RULE.dialogOverflowsViewport), rulesFired(page).join(', '));
	});

	test('модалка с прокруткой внутри молчит', () => {
		const page = doc([el({ selector: 'dialog', tag: 'dialog', widthPx: 600, heightPx: 1200, text: 'Подтвердите', overflowY: 'auto' })]);
		assert.ok(!rulesFired(page).includes(RULE.dialogOverflowsViewport), rulesFired(page).join(', '));
	});

	test('ряд плиток метрик не считается забором из карточек', () => {
		// Три счётчика в шапке панели: одинаковая форма здесь и есть смысл — их сравнивают.
		const tile = (index: number) => el({
			selector: `div.tiles > div:nth-of-type(${index})`, parentSelector: 'div.tiles',
			childTags: ['span', 'span'], widthPx: 300, heightPx: 40, leftPx: index * 310, text: '',
		});
		const page = doc([tile(1), tile(2), tile(3)]);
		assert.ok(!rulesFired(page).includes(RULE.identicalCards), rulesFired(page).join(', '));
	});

	test('настоящие карточки-клоны по-прежнему ловятся', () => {
		const card = (index: number) => el({
			selector: `div.grid > article:nth-of-type(${index})`, parentSelector: 'div.grid', tag: 'article',
			childTags: ['svg', 'h3', 'p'], widthPx: 300, heightPx: 220, leftPx: index * 310, text: '',
		});
		const page = doc([card(1), card(2), card(3)]);
		assert.ok(rulesFired(page).includes(RULE.identicalCards), rulesFired(page).join(', '));
	});
});

suite('перекрытый текст', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/**
	 * Непрозрачный предок — это вложенность, а не слой поверх.
	 *
	 * Случай снят с живой панели: корень приложения записан от `body`, потомок — от другого узла,
	 * общего префикса у селекторов нет. Правило, сравнивавшее строки, ругалось на каждую строку
	 * текста внутри такого контейнера.
	 */
	test('текст внутри непрозрачного предка не считается перекрытым', () => {
		const page = doc([
			el({
				selector: 'body > div.app', parentSelector: 'body', parentId: -1,
				ownBackgroundAlpha: 1, position: 'relative', zIndex: 1,
				widthPx: 1280, heightPx: 800, text: '',
			}),
			el({
				selector: 'div.pane > h1', parentSelector: 'div.pane', parentId: 0, tag: 'h1',
				text: 'Заголовок панели', fontSizePx: 24,
				widthPx: 400, heightPx: 32, leftPx: 40, topPx: 40,
			}),
		]);
		assert.ok(!rulesFired(page).includes(RULE.occludedText), rulesFired(page).join(', '));
	});

	test('настоящее перекрытие по-прежнему ловится', () => {
		// Слой-сосед, а не предок: лежит поверх текста и полностью его накрывает.
		const page = doc([
			el({
				selector: 'div.text', parentSelector: 'body > div.app', parentId: -1,
				text: 'Этот текст читатель не увидит',
				widthPx: 400, heightPx: 40, leftPx: 40, topPx: 40,
			}),
			el({
				selector: 'div.overlay', parentSelector: 'body > div.app', parentId: -1,
				ownBackgroundAlpha: 1, position: 'fixed', zIndex: 5, text: '',
				widthPx: 400, heightPx: 40, leftPx: 40, topPx: 40,
			}),
		]);
		assert.ok(rulesFired(page).includes(RULE.occludedText), rulesFired(page).join(', '));
	});

	test('снимок прежнего сборщика без parentId читается по-старому', () => {
		// Поле необязательное: снимок без него не должен ни падать, ни выдавать предка за слой.
		const page = doc([
			el({ selector: 'div.app', parentSelector: 'body', ownBackgroundAlpha: 1, position: 'relative', zIndex: 1, widthPx: 1280, heightPx: 800, text: '' }),
			el({ selector: 'div.app > h1', parentSelector: 'div.app', tag: 'h1', text: 'Заголовок панели', fontSizePx: 24, widthPx: 400, heightPx: 32, leftPx: 40, topPx: 40 }),
		]);
		assert.ok(!rulesFired(page).includes(RULE.occludedText), rulesFired(page).join(', '));
	});
});

suite('designSlopRules', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a plain, well-set page produces no findings', () => {
		const page = doc(
			[
				el({ text: 'Обычный абзац, который читается без усилий и ничем не выделяется.'.repeat(2) }),
				el({ selector: 'h1', tag: 'h1', text: 'Заголовок', fontSizePx: 40, widthPx: 500 }),
				el({ selector: 'button', tag: 'button', text: 'Отправить', fontSizePx: 15, interactive: true, widthPx: 120, heightPx: 44 }),
			],
			{ headings: [{ tag: 'h1', text: 'Заголовок', fontSizePx: 40 }, { tag: 'h2', text: 'Раздел', fontSizePx: 28 }] },
		);
		// `single-font` is expected here: the fixture deliberately uses one family everywhere.
		assert.deepStrictEqual(rulesFired(page), ['single-font']);
	});

	test('typography floors: tiny text, small button label, tight leading', () => {
		const page = doc([
			el({ selector: '.fine-print', text: 'Мелкий шрифт внизу страницы', fontSizePx: 10 }),
			el({ selector: 'button', tag: 'button', text: 'Ок', fontSizePx: 11, interactive: true, widthPx: 60, heightPx: 46 }),
			el({ selector: '.dense', text: 'Абзац с плотными строками, который тянется на несколько строк подряд.', fontSizePx: 16, lineHeightPx: 18 }),
		]);
		assert.deepStrictEqual(rulesFired(page), ['single-font', 'tight-leading', 'tiny-text', 'undersized-ui-text']);
	});

	test('contrast uses the WCAG large-text exemption', () => {
		// 130 даёт ≈3.8:1 — проваливает порог для обычного текста (4.5) и проходит для крупного (3).
		const grey: [number, number, number] = [130, 130, 130];
		const page = doc([
			el({ selector: '.body', text: 'Серый мелкий текст на белом фоне, читать тяжело.', color: grey }),
			el({ selector: 'h1', tag: 'h1', text: 'Крупный заголовок', color: grey, fontSizePx: 32, widthPx: 500 }),
		]);
		const findings = reviewDesign(page).filter(f => f.rule === 'low-contrast');
		assert.deepStrictEqual(findings.map(f => f.selector), ['.body']);
	});

	test('generator tells: gradient text, violet heading, halo, glow, decorative animation', () => {
		const page = doc([
			el({ selector: 'h1 span', tag: 'span', text: 'Градиент', fontSizePx: 48, backgroundClip: 'text', backgroundImage: 'linear-gradient(120deg, rgb(252,40,168), rgb(124,92,255))', color: [124, 92, 255] }),
			el({ selector: '.hero', text: '', backgroundImage: 'radial-gradient(circle at 30% 40%, rgba(124,92,255,.3), transparent)', widthPx: 900, heightPx: 400 }),
			el({ selector: '.card', text: '', boxShadow: 'rgba(252, 40, 168, 0.35) 0px 0px 40px 10px' }),
			el({ selector: '.dot', text: '', animationName: 'pulse' }),
		]);
		assert.deepStrictEqual(rulesFired(page), ['ai-color-palette', 'dark-glow', 'decorative-animation', 'gradient-text', 'radial-halo', 'single-font']);
	});

	test('a black shadow is a shadow, not a glow', () => {
		const page = doc([el({ selector: '.card', boxShadow: 'rgba(0, 0, 0, 0.2) 0px 8px 24px' })]);
		assert.deepStrictEqual(rulesFired(page), []);
	});

	test('heading structure: flat hierarchy and a skipped level', () => {
		const page = doc([], {
			headings: [
				{ tag: 'h1', text: 'Заголовок', fontSizePx: 32 },
				{ tag: 'h2', text: 'Раздел', fontSizePx: 31 },
				{ tag: 'h4', text: 'Подпункт', fontSizePx: 20 },
			],
		});
		assert.deepStrictEqual(rulesFired(page), ['flat-type-hierarchy', 'skipped-heading']);
	});

	test('copy tells: stock copy by the shared catalogue and em-dash density', () => {
		const page = doc([
			el({ selector: '.promo', text: 'Революционный подход, который выведет вашу работу на новый уровень.' }),
			el({ selector: '.generated', text: 'Этот текст — как и любой другой — выглядит осмысленным, но тире в нём — слишком много, и это заметно с первого взгляда — правда.' }),
		]);
		assert.deepStrictEqual(rulesFired(page), ['copy-slop', 'em-dash-overuse', 'single-font']);
	});

	test('stock copy: one finding per element, for its heaviest tell; no catalogue — no finding', () => {
		const page = doc([
			el({ selector: '.hero', text: 'В современном мире наша бесшовная платформа выводит работу на новый уровень.' }),
			el({ selector: '.plain', text: 'Сервер отвечает за десять миллисекунд.' }),
		]);
		const copy = (inputs?: { pageSlop: ReadonlyMap<string, readonly SlopFinding[]> }) => reviewDesign(page, undefined, inputs).filter(f => f.rule === 'copy-slop');
		const found = copy({ pageSlop: pageSlopOf(page) });
		assert.deepStrictEqual(
			{ selectors: found.map(f => f.selector), major: found[0]?.message.startsWith('Шаблонный текст: '), withoutCatalogue: copy().length },
			{ selectors: ['.hero'], major: true, withoutCatalogue: 0 },
		);
	});

	test('touch target: small but tall enough is fine, small in both axes is not', () => {
		const page = doc([
			el({ selector: '.icon-btn', tag: 'button', text: '×', fontSizePx: 16, interactive: true, widthPx: 24, heightPx: 24 }),
			el({ selector: '.link', tag: 'a', text: 'Подробнее', fontSizePx: 14, interactive: true, widthPx: 90, heightPx: 20 }),
		]);
		assert.deepStrictEqual(reviewDesign(page).filter(f => f.rule === 'cramped-target').map(f => f.selector), ['.icon-btn']);
	});

	test('output is deterministic and sorted by severity', () => {
		const page = doc([
			el({ selector: '.a', text: 'Серый текст плохо читается на белом.', color: [180, 180, 180] }),
			el({ selector: '.b', text: 'Мелкий текст', fontSizePx: 9 }),
			el({ selector: '.c', text: 'Заголовок', fontSizePx: 30, color: [140, 90, 240] }),
		]);
		const first = reviewDesign(page);
		const second = reviewDesign(page);

		assert.deepStrictEqual(
			[first.map(f => `${f.severity}:${f.rule}`), summarize(first), first.map(f => f.rule)],
			[second.map(f => `${f.severity}:${f.rule}`), summarize(second), second.map(f => f.rule)],
		);
		assert.strictEqual(first[0].severity, 'error');
	});

	test('generator tells in type: kicker, icon tile, italic serif hero, template font', () => {
		const page = doc([
			el({ selector: '.kicker', tag: 'span', text: 'RELEASE PLANNING', fontSizePx: 12, letterSpacingPx: 1.4, textTransform: 'uppercase', topPx: 100, heightPx: 16 }),
			el({ selector: 'h2', tag: 'h2', text: 'Отгрузим план к пятнице', fontSizePx: 40, topPx: 120, heightPx: 48 }),
			el({ selector: '.tile', text: '', svgShapeCount: 2, widthPx: 40, heightPx: 40, borderRadiusPx: 10, topPx: 200, parentSelector: '.card' }),
			el({ selector: '.card h3', tag: 'h3', text: 'Быстрый старт', fontSizePx: 20, topPx: 240, parentSelector: '.card' }),
			el({ selector: 'h1', tag: 'h1', text: 'Курсив', fontSizePx: 56, fontStyle: 'italic', fontFamily: 'Instrument Serif, serif', widthPx: 400 }),
		]);
		assert.deepStrictEqual(rulesFired(page), [
			'icon-tile-above-heading', 'italic-serif-hero', 'kicker-label', 'overused-font',
		]);
	});

	test('the overused-font list covers both generator defaults and template classics', () => {
		// One finding per family, not per element: the decision was made once.
		const page = doc([
			el({ selector: '.a', text: 'Заголовок', fontFamily: '"Clash Display", sans-serif' }),
			el({ selector: '.b', text: 'Ещё текст', fontFamily: 'Clash Display, sans-serif' }),
			el({ selector: '.c', text: 'Абзац', fontFamily: 'Montserrat, sans-serif' }),
			// A family nobody ships by default is not a finding — the point is "arrived unnoticed",
			// not "unpopular".
			el({ selector: '.d', text: 'Свой выбор', fontFamily: '"PT Root UI", sans-serif' }),
		]);
		const fonts = reviewDesign(page).filter(f => f.rule === 'overused-font');
		assert.deepStrictEqual(
			{ count: fonts.length, evidence: fonts.map(f => f.evidence).sort() },
			{ count: 2, evidence: ['clash display', 'montserrat'] },
		);
	});

	test('surface decoration: glass, side accent, extreme radius, invisible border', () => {
		const page = doc([
			el({ selector: '.glass', backdropFilter: 'blur(12px)' }),
			el({ selector: '.tab', borderWidthPx: { top: 1, right: 1, bottom: 1, left: 6 }, borderColor: [124, 92, 255], borderAlpha: 1, backgroundColor: [255, 255, 255] }),
			el({ selector: '.pill', borderRadiusPx: 28, widthPx: 300, heightPx: 120 }),
			el({ selector: '.framed', borderWidthPx: { top: 1, right: 1, bottom: 1, left: 1 }, borderColor: [252, 252, 252], borderAlpha: 1, backgroundColor: [255, 255, 255] }),
		]);
		assert.deepStrictEqual(rulesFired(page), ['extreme-radius', 'glassmorphism', 'invisible-border', 'side-accent-border']);
	});

	test('real defects: clipped content, sheared child, occluded text, page wider than the window', () => {
		const page = doc(
			[
				el({ selector: '.row', overflowX: 'hidden', scrollWidthPx: 640, clientWidthPx: 600 }),
				el({ selector: '.slot', parentSelector: 'main', position: 'relative', overflowX: 'hidden', overflowY: 'hidden', leftPx: 0, topPx: 0, widthPx: 200, heightPx: 40 }),
				el({ selector: '.slot > .trash', parentSelector: '.slot', position: 'absolute', leftPx: 180, topPx: 8, widthPx: 40, heightPx: 24 }),
				el({ selector: '.under', text: 'Этот текст читатель не увидит', leftPx: 0, topPx: 300, widthPx: 200, heightPx: 40, zIndex: 1 }),
				el({ selector: '.cover', position: 'absolute', ownBackgroundAlpha: 1, leftPx: 0, topPx: 300, widthPx: 220, heightPx: 60, zIndex: 5 }),
				el({ selector: '.wide', leftPx: 0, topPx: 400, widthPx: 1400, heightPx: 100 }),
			],
			{ documentScrollWidthPx: 1400 },
		);
		// `single-font` rides along: the fixture's text is all one family, which is its own finding.
		assert.deepStrictEqual(rulesFired(page), ['clipped-positioned-child', 'content-overflow', 'occluded-text', 'page-overflow', 'single-font']);
	});

	test('russian typography: a hanging preposition and a lone last word', () => {
		const page = doc([
			el({ selector: '.lead', text: 'Локальное рабочее пространство для команды агентов и их задач.', textLineCount: 3, linesEndingWithShortWord: 1, lastLineWordCount: 4 }),
			el({ selector: 'h2', tag: 'h2', text: 'Одно рабочее пространство', fontSizePx: 28, textLineCount: 2, lastLineWordCount: 1 }),
		]);
		assert.deepStrictEqual(rulesFired(page), ['hanging-preposition', 'orphan-word', 'single-font']);
	});

	test('RTL typography: Arabic tracking and synthetic italics, without flagging Latin', () => {
		const page = doc([
			el({ selector: '.arabic-spaced', text: 'مرحبا بالعالم', letterSpacingPx: 1.2 }),
			el({ selector: '.hebrew-italic', text: 'שלום עולם', fontStyle: 'italic' }),
			el({ selector: '.latin-italic', text: 'Readable emphasis', fontStyle: 'italic' }),
			el({ selector: '.arabic-normal', text: 'نص عربي واضح' }),
		]);
		const findings = reviewDesign(page).filter(f => f.rule === RULE.arabicLetterSpacing || f.rule === RULE.rtlScriptItalic);
		assert.deepStrictEqual(
			findings.map(f => [f.rule, f.selector, f.ruleClass]),
			[
				[RULE.arabicLetterSpacing, '.arabic-spaced', 'floor'],
				[RULE.rtlScriptItalic, '.hebrew-italic', 'drift'],
			],
		);
	});

	test('motion: overshoot easing and animated layout properties', () => {
		const page = doc([
			el({ selector: '.card', animationName: 'slideIn', animationDurationMs: 300, animationTimingFunction: 'cubic-bezier(0.34, 1.56, 0.64, 1)' }),
			el({ selector: '.panel', transitionProperty: 'height, opacity' }),
		]);
		assert.deepStrictEqual(rulesFired(page), ['elastic-easing', 'layout-property-animation']);
	});

	test('imagery: a broken image and a placeholder service', () => {
		const page = doc([
			el({ selector: 'img.hero', tag: 'img', imgSrc: '/assets/hero.png', imgNaturalWidthPx: 0 }),
			el({ selector: 'img.avatar', tag: 'img', imgSrc: 'https://via.placeholder.com/64', imgNaturalWidthPx: 64 }),
		]);
		assert.deepStrictEqual(rulesFired(page), ['broken-image', 'placeholder-image']);
	});

	test('a project can accept style drift but never the quality floor', () => {
		const page = doc([
			el({ selector: '.mono', text: 'Терминальный интерфейс целиком в одной моногарнитуре.' }),
			el({ selector: '.faded', text: 'Серый текст, который не дотягивает до нормы контраста.', color: [180, 180, 180] }),
		]);
		const context = {
			design: {
				fonts: ['JetBrains Mono'],
				colors: [],
				namedRules: [],
				acceptedDrift: [
					{ rule: 'single-font', reason: 'одна моногарнитура — идентичность продукта' },
					{ rule: 'low-contrast', reason: 'попытка отключить пол качества' },
				],
				raw: '',
			},
		};
		const findings = reviewDesign(page, context);
		const summary = summarize(findings);
		assert.deepStrictEqual(
			[
				findings.filter(f => f.accepted).map(f => f.rule),
				findings.find(f => f.rule === 'low-contrast')?.accepted,
				[summary.error, summary.accepted, summary.total],
			],
			[['single-font'], undefined, [1, 1, 1]],
		);
	});

	test('a design.md written for the old copy rule still accepts the new one', () => {
		// `marketing-filler` was VibeIDE's name, `marketing-promise` VibeIDEA's: the `.vibe` folder is shared.
		const page = doc([el({ selector: '.slogan', text: 'Раскройте потенциал команды: бесшовная работа на новом уровне.' })]);
		const accepted = (rule: string) => reviewDesign(page, {
			design: { fonts: [], colors: [], namedRules: [], acceptedDrift: [{ rule, reason: 'слоган бренда' }], raw: '' },
		}, { pageSlop: pageSlopOf(page) }).find(f => f.rule === 'copy-slop')?.accepted;
		assert.deepStrictEqual(
			[accepted('marketing-filler'), accepted('marketing-promise'), accepted('copy-slop')],
			[{ reason: 'слоган бренда' }, { reason: 'слоган бренда' }, { reason: 'слоган бренда' }],
		);
	});

	test('the catalogue is wired up: every registered rule function and every id accounted for', () => {
		// Two different measures on purpose: rule functions and emitted ids do not match one to
		// one (tracking and backdrop rules each report two). A report must show ids — the doctor
		// printed function count next to an id split once, and arithmetic nobody trusts followed.
		assert.deepStrictEqual(
			[RULE_COUNT > 0, ALL_RULE_IDS.length, ALL_RULE_IDS.length >= RULE_COUNT],
			// 65 + 13 правил находимости (категория `seo`, добавлена 14.08.2026)
			// + 7 из разбора plugin87/ux-ui-agent-skills (17.09.2026)
			// + 3 компонентных + 8 правил дизайна, фаза 3 (10.11.2026)
			// + 2 скриптовые проверки из разбора OpenDesign (28.11.2026).
			[true, 98, true],
		);
	});

	test('every finding id is in the catalogue, with the catalogue class', () => {
		// The rules take their ids from `ruleIds.ts` and the facade stamps the class from it, so a
		// rule whose id drifted out of the catalogue would be silently treated as a floor.
		const page = doc(
			[
				el({ selector: '.a', text: 'Серый текст на белом почти не читается вовсе.', color: [190, 190, 190], fontSizePx: 9 }),
				el({ selector: '.b', text: 'ТЕКСТ ЦЕЛИКОМ ПРОПИСНЫМИ БУКВАМИ, ДЛИННЫЙ И НЕЧИТАЕМЫЙ СОВСЕМ', textTransform: 'uppercase' }),
				el({ selector: 'img', tag: 'img', imgSrc: '', imgNaturalWidthPx: 0 }),
			],
			{ headings: [{ tag: 'h1', text: 'А', fontSizePx: 30 }, { tag: 'h3', text: 'Б', fontSizePx: 29 }] },
		);
		const findings = reviewDesign(page);
		const stray = findings.filter(f => !(ALL_RULE_IDS as readonly string[]).includes(f.rule));
		const mismatched = findings.filter(f => RULE_META[f.rule as RuleId]?.ruleClass !== f.ruleClass);
		assert.deepStrictEqual([stray.map(f => f.rule), mismatched.map(f => f.rule), findings.length > 5], [[], [], true]);
	});

	test('two viewport passes merge: shared findings once, phone-only findings labelled', () => {
		const narrow = el({ selector: '.row', overflowX: 'hidden', scrollWidthPx: 420, clientWidthPx: 390 });
		const desktop = reviewDesign(doc([el({ selector: '.faded', text: 'Серый текст, который не дотягивает до нормы.', color: [190, 190, 190] })], { viewport: 'desktop' }));
		const mobile = reviewDesign(doc(
			[
				el({ selector: '.faded', text: 'Серый текст, который не дотягивает до нормы.', color: [190, 190, 190] }),
				narrow,
			],
			{ viewport: 'mobile', viewportWidthPx: 390 },
		));
		const merged = mergeViewportFindings([desktop, mobile]);
		assert.deepStrictEqual(
			merged.map(f => `${f.rule}:${f.viewport ?? 'оба'}`),
			['content-overflow:mobile', 'low-contrast:оба', 'single-font:оба'],
		);
	});

	test('colour helpers agree with known WCAG values', () => {
		assert.deepStrictEqual(
			[
				Math.round(contrastRatio([0, 0, 0], [255, 255, 255]) * 100) / 100,
				Math.round(contrastRatio([255, 255, 255], [255, 255, 255]) * 100) / 100,
				Math.round(hueSaturation([124, 92, 255]).hue),
			],
			[21, 1, 252],
		);
	});
	suite('состояния интерактивных элементов', () => {
		const button = (over: Partial<ElementSnapshot> = {}) =>
			el({ selector: 'button', tag: 'button', text: 'Отправить', interactive: true, widthPx: 120, heightPx: 44, ...over });

		test('снятая обводка без замены — находка', () => {
			const findings = reviewDesign(doc([button({ outlineSuppressed: true, hasFocusRule: false })]))
				.filter(f => f.rule === 'focus-not-visible');
			assert.deepStrictEqual(findings.map(f => f.selector), ['button']);
		});

		test('обводка снята, но свой стиль фокуса задан — молчим', () => {
			const findings = reviewDesign(doc([button({ outlineSuppressed: true, hasFocusRule: true })]))
				.filter(f => f.rule === 'focus-not-visible');
			assert.deepStrictEqual(findings, []);
		});

		test('обводку никто не трогал — молчим: браузер нарисует сам', () => {
			const findings = reviewDesign(doc([button({ hasFocusRule: false })]))
				.filter(f => f.rule === 'focus-not-visible');
			assert.deepStrictEqual(findings, []);
		});

		/**
		 * Тот самый случай, из-за которого правило обвиняло всех подряд (пойман фикстурой 20.09.2026).
		 *
		 * У любого элемента ВНЕ фокуса вычисленный `outline-style` равен `none`, а снимок снимается
		 * именно в покое. Синтетическая фикстура этого не показывала, потому что задавала обводку сама.
		 */
		test('покоящийся `outline: none` сам по себе не находка', () => {
			const findings = reviewDesign(doc([button({ outlineStyle: 'none', outlineWidthPx: 0, hasFocusRule: false })]))
				.filter(f => f.rule === 'focus-not-visible');
			assert.deepStrictEqual(findings, []);
		});

		test('нечитаемые таблицы стилей: «не посмотрели» — не повод обвинять', () => {
			const findings = reviewDesign(doc([
				button({ outlineStyle: 'none', outlineWidthPx: 0, hasFocusRule: false, hasHoverRule: false, styleRulesUnreadable: true }),
			])).filter(f => f.rule === 'focus-not-visible' || f.rule === 'no-hover-affordance');
			assert.deepStrictEqual(findings, []);
		});

		test('выключенный элемент, неотличимый от рабочего соседа', () => {
			const findings = reviewDesign(doc([
				button({ selector: '.ok', parentSelector: '.row' }),
				button({ selector: '.off', parentSelector: '.row', disabled: true }),
			])).filter(f => f.rule === 'disabled-indistinguishable');
			assert.deepStrictEqual(findings.map(f => f.selector), ['.off']);
		});

		test('выключенный приглушён — молчим', () => {
			const findings = reviewDesign(doc([
				button({ selector: '.ok', parentSelector: '.row', color: [20, 20, 20] }),
				button({ selector: '.off', parentSelector: '.row', disabled: true, color: [170, 170, 170] }),
			])).filter(f => f.rule === 'disabled-indistinguishable');
			assert.deepStrictEqual(findings, []);
		});

		test('выключенный в одиночку — сравнивать не с чем, молчим', () => {
			const findings = reviewDesign(doc([button({ selector: '.off', parentSelector: '.row', disabled: true })]))
				.filter(f => f.rule === 'disabled-indistinguishable');
			assert.deepStrictEqual(findings, []);
		});

		test('нет ни :hover, ни перехода — подсказка, но не дефект', () => {
			const findings = reviewDesign(doc([button({ hasHoverRule: false, transitionProperty: 'none' })]))
				.filter(f => f.rule === 'no-hover-affordance');
			assert.deepStrictEqual(findings.map(f => f.severity), ['info']);
		});

		test('переход задан — отклик, возможно, где-то есть; молчим', () => {
			const findings = reviewDesign(doc([button({ hasHoverRule: false, transitionProperty: 'background-color' })]))
				.filter(f => f.rule === 'no-hover-affordance');
			assert.deepStrictEqual(findings, []);
		});
	});
	suite('разметка: доступные имена и подписи', () => {
		test('кнопка-иконка без имени — находка', () => {
			const findings = reviewDesign(doc([
				el({ selector: '.close', tag: 'button', text: '', interactive: true, accessibleName: '' }),
			])).filter(f => f.rule === 'control-without-name');
			assert.deepStrictEqual(findings.map(f => f.selector), ['.close']);
		});

		test('кнопка с aria-label или текстом — молчим', () => {
			const findings = reviewDesign(doc([
				el({ selector: '.close', tag: 'button', text: '', interactive: true, accessibleName: 'Закрыть' }),
				el({ selector: '.send', tag: 'button', text: 'Отправить', interactive: true, accessibleName: 'Отправить' }),
			])).filter(f => f.rule === 'control-without-name');
			assert.deepStrictEqual(findings, []);
		});

		test('поле без подписи, и отдельно — поле с одним плейсхолдером', () => {
			const findings = reviewDesign(doc([
				el({ selector: '.bare', tag: 'input', interactive: true, isFormField: true, inputType: 'text', accessibleName: '' }),
				el({ selector: '.ph', tag: 'input', interactive: true, isFormField: true, inputType: 'email', accessibleName: '', hasPlaceholder: true }),
			])).filter(f => f.rule === 'field-without-label');
			assert.deepStrictEqual(
				findings.map(f => `${f.selector}: ${f.message}`),
				['.bare: У поля нет подписи', '.ph: У поля только плейсхолдер вместо подписи']);
		});

		test('поле с подписью, а также скрытое и кнопочное — молчим', () => {
			const findings = reviewDesign(doc([
				el({ selector: '.named', tag: 'input', interactive: true, isFormField: true, inputType: 'text', accessibleName: 'Почта' }),
				el({ selector: '.hidden', tag: 'input', interactive: true, isFormField: true, inputType: 'hidden', accessibleName: '' }),
				el({ selector: '.submit', tag: 'input', interactive: true, isFormField: true, inputType: 'submit', accessibleName: '' }),
			])).filter(f => f.rule === 'field-without-label');
			assert.deepStrictEqual(findings, []);
		});

		test('изображение без атрибута alt — находка; пустой alt законен', () => {
			const findings = reviewDesign(doc([
				el({ selector: '.photo', tag: 'img', imgSrc: '/img/team-photo.jpg', hasAltAttribute: false }),
				el({ selector: '.divider', tag: 'img', imgSrc: '/img/line.svg', hasAltAttribute: true, accessibleName: '' }),
			])).filter(f => f.rule === 'image-without-alt');
			assert.deepStrictEqual(findings.map(f => f.selector), ['.photo']);
		});

		test('ошибочное поле без привязанного пояснения — находка; привязанное молчит', () => {
			const findings = reviewDesign(doc([
				el({ selector: '.mail', tag: 'input', isFormField: true, inputType: 'email', accessibleName: 'Почта', ariaInvalid: true }),
				el({ selector: '.phone', tag: 'input', isFormField: true, inputType: 'tel', accessibleName: 'Телефон', ariaInvalid: true, describedByText: 'Нужен код страны' }),
				el({ selector: '.ok', tag: 'input', isFormField: true, inputType: 'text', accessibleName: 'Имя' }),
			])).filter(f => f.rule === 'error-not-linked-to-field');
			assert.deepStrictEqual(findings.map(f => f.selector), ['.mail']);
		});

		test('ссылка aria-describedby в несуществующий id читается как её отсутствие', () => {
			const findings = reviewDesign(doc([
				el({ selector: '.mail', tag: 'input', isFormField: true, inputType: 'email', ariaInvalid: true, accessibleName: 'Почта', describedByText: '   ' }),
			])).filter(f => f.rule === 'error-not-linked-to-field');
			assert.deepStrictEqual(findings.map(f => f.selector), ['.mail']);
		});

		test('звёздочка вместо required — находка; с required молчим', () => {
			const findings = reviewDesign(doc([
				el({ selector: '.star', tag: 'input', isFormField: true, inputType: 'text', accessibleName: 'Почта *' }),
				el({ selector: '.proper', tag: 'input', isFormField: true, inputType: 'text', accessibleName: 'Телефон *', isRequiredField: true }),
				el({ selector: '.plain', tag: 'input', isFormField: true, inputType: 'text', accessibleName: 'Отчество' }),
			])).filter(f => f.rule === 'required-only-visual');
			assert.deepStrictEqual(findings.map(f => f.selector), ['.star']);
		});
	});
});

suite('designSlopRules — двойной отступ между полосами', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	/** Две вертикально смежные полосы: верхняя высотой 400 от 0, нижняя сразу под ней. */
	const bands = (over: { upperBottom: number; lowerTop: number; sameBg: boolean }) => [
		el({
			selector: 'section.a', parentSelector: 'body', tag: 'section',
			widthPx: 1200, heightPx: 400, topPx: 0, leftPx: 0,
			paddingPx: { top: 80, right: 0, bottom: over.upperBottom, left: 0 },
			backgroundColor: [250, 250, 250],
		}),
		el({
			selector: 'section.b', parentSelector: 'body', tag: 'section',
			widthPx: 1200, heightPx: 400, topPx: 400, leftPx: 0,
			paddingPx: { top: over.lowerTop, right: 0, bottom: 80, left: 0 },
			backgroundColor: over.sameBg ? [250, 250, 250] : [20, 20, 20],
		}),
	];

	const gaps = (elements: ElementSnapshot[]) =>
		reviewDesign(doc(elements)).filter(f => f.rule === 'double-gap');

	test('одинаковый фон и щедрые поля с обеих сторон — находка с суммой', () => {
		const found = gaps(bands({ upperBottom: 80, lowerTop: 80, sameBg: true }));
		assert.deepStrictEqual(
			found.map(f => ({ selector: f.selector, severity: f.severity, evidence: f.evidence })),
			[{
				selector: 'section.b',
				severity: 'warning',
				evidence: 'section.a padding-bottom 80px + section.b padding-top 80px = 160px',
			}],
		);
	});

	test('разный фон — это два поля двух плоскостей, не находка', () => {
		// Граница видна, значит воздух читается как принадлежащий каждой полосе отдельно.
		assert.strictEqual(gaps(bands({ upperBottom: 80, lowerTop: 80, sameBg: false })).length, 0);
	});

	test('поле только с одной стороны — так и задумано', () => {
		assert.strictEqual(gaps(bands({ upperBottom: 160, lowerTop: 0, sameBg: true })).length, 0);
	});

	test('маленькие поля не считаются полосой воздуха', () => {
		// 16+16 — это внутренний отступ соседних блоков, а не провал между секциями.
		assert.strictEqual(gaps(bands({ upperBottom: 16, lowerTop: 16, sameBg: true })).length, 0);
	});

	test('элементы, стоящие рядом по горизонтали, правилу не подчиняются', () => {
		const columns = [
			el({ selector: '.left', parentSelector: '.row', widthPx: 600, heightPx: 400, topPx: 0, leftPx: 0, paddingPx: { top: 80, right: 0, bottom: 80, left: 0 }, backgroundColor: [250, 250, 250] }),
			el({ selector: '.right', parentSelector: '.row', widthPx: 600, heightPx: 400, topPx: 0, leftPx: 600, paddingPx: { top: 80, right: 0, bottom: 80, left: 0 }, backgroundColor: [250, 250, 250] }),
		];
		assert.strictEqual(gaps(columns).length, 0);
	});
});

suite('designSlopRules — разнобой шкалы радиусов', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const boxes = (radii: number[]) => radii.map((r, i) =>
		el({ selector: `.box-${i}`, widthPx: 200, heightPx: 100, borderRadiusPx: r }));

	const sprawl = (elements: ElementSnapshot[]) =>
		reviewDesign(doc(elements)).filter(f => f.rule === 'radius-scale-sprawl');

	test('шесть разных радиусов — находка со списком значений', () => {
		const found = sprawl(boxes([4, 6, 8, 12, 16, 24, 4, 8]));
		assert.deepStrictEqual(
			found.map(f => f.evidence),
			['6 значений на 8 элементах: 4, 6, 8, 12, 16, 24px'],
		);
	});

	test('три ступени — это шкала, а не разнобой', () => {
		assert.strictEqual(sprawl(boxes([4, 4, 8, 8, 8, 16, 16, 4])).length, 0);
	});

	test('прямые углы не считаются ступенью шкалы', () => {
		// Ноль — осознанное решение, а не ещё одно значение радиуса.
		assert.strictEqual(sprawl(boxes([0, 0, 0, 0, 8, 8, 12, 12])).length, 0);
	});

	test('дробные значения одной ступени не размножают её', () => {
		// 11.98 и 12.02 приходят от вычисленной ширины, а не от чьего-то выбора.
		assert.strictEqual(sprawl(boxes([11.98, 12.02, 12, 11.99, 12.01, 12, 12, 12])).length, 0);
	});

	test('на странице из пары элементов правило молчит', () => {
		// Выводить «шкалы нет» по трём коробкам — гадание, а не измерение.
		assert.strictEqual(sprawl(boxes([4, 8, 16])).length, 0);
	});
});

suite('designSlopRules — проверки из разбора ux-ui-agent-skills', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const findingsOf = (rule: string, snapshot: DocumentSnapshot) => reviewDesign(snapshot).filter(f => f.rule === rule);

	test('текст на картинке: контраст не мерится против белого, а называется неизмеримым', () => {
		// Тёмный текст на тёмном фото: против подставленного белого он «проходит» — это и была ошибка.
		const page = doc([el({ selector: '.hero h1', text: 'Заголовок', color: [30, 30, 30], backgroundColor: [255, 255, 255], backgroundUnmeasurable: true })]);
		assert.deepStrictEqual(
			[findingsOf('low-contrast', page).length, findingsOf('contrast-unmeasurable', page).map(f => f.selector)],
			[0, ['.hero h1']],
		);
	});

	test('текстура на всей странице — одна находка, а не по строке на каждый текст', () => {
		const texts = [1, 2, 3, 4, 5, 6, 7].map(n => el({ selector: `p:nth-of-type(${n})`, text: 'Абзац', backgroundUnmeasurable: true }));
		assert.deepStrictEqual(findingsOf('contrast-unmeasurable', doc(texts)).map(f => f.message), ['Контраст не измерить у 7 текстов: под ними картинка или градиент']);
	});

	const button = (over: Partial<ElementSnapshot>) => el({ tag: 'button', interactive: true, widthPx: 120, heightPx: 40, ownBackgroundAlpha: 1, color: [255, 255, 255], ...over });

	test('«Удалить» в синем — находка; в красном, в сером и «Сохранить» в синем — нет', () => {
		const page = doc([
			button({ selector: '.del-blue', text: 'Удалить аккаунт', accessibleName: 'Удалить аккаунт', backgroundColor: [37, 99, 235] }),
			button({ selector: '.cancel-sub', text: 'Cancel subscription', accessibleName: 'Cancel subscription', backgroundColor: [79, 70, 229] }),
			button({ selector: '.del-red', text: 'Удалить', accessibleName: 'Удалить', backgroundColor: [220, 38, 38] }),
			button({ selector: '.del-grey', text: 'Удалить', accessibleName: 'Удалить', backgroundColor: [230, 230, 230], color: [40, 40, 40] }),
			button({ selector: '.save', text: 'Сохранить', accessibleName: 'Сохранить', backgroundColor: [37, 99, 235] }),
			// Голое «Отмена» — кнопка закрытия диалога, а не разрушающее действие.
			button({ selector: '.dismiss', text: 'Отменить', accessibleName: 'Отменить', backgroundColor: [37, 99, 235] }),
		]);
		assert.deepStrictEqual(findingsOf('destructive-wrong-intent', page).map(f => f.selector).sort(), ['.cancel-sub', '.del-blue']);
	});

	const target = (selector: string, leftPx: number, over: Partial<ElementSnapshot> = {}) =>
		el({ selector, tag: 'button', interactive: true, widthPx: 16, heightPx: 16, leftPx, topPx: 100, ...over });

	test('цели 16×16 вплотную — нарушение WCAG; одиночная мелкая — исключение по интервалу', () => {
		const crowded = doc([target('.a', 0), target('.b', 18)]);
		const alone = doc([target('.solo', 0), target('.far', 200)]);
		assert.deepStrictEqual(
			[findingsOf('target-below-wcag', crowded).map(f => f.selector), findingsOf('target-below-wcag', alone).length],
			[['.a', '.b'], 0],
		);
	});

	test('ссылка внутри предложения — исключение WCAG; нарушение пола не дублируется советом про 44px', () => {
		const inline = doc([
			el({ selector: 'p', text: 'Длинный абзац, внутри которого стоит ссылка на условия использования сервиса.' }),
			el({ selector: 'p > a', tag: 'a', parentId: 0, interactive: true, widthPx: 60, heightPx: 18, leftPx: 10, topPx: 0 }),
			el({ selector: 'p > a + a', tag: 'a', parentId: 0, interactive: true, widthPx: 60, heightPx: 18, leftPx: 30, topPx: 0 }),
		]);
		const crowded = doc([target('.a', 0), target('.b', 18)]);
		assert.deepStrictEqual(
			[findingsOf('target-below-wcag', inline).length, findingsOf('cramped-target', crowded).length],
			[0, 0],
		);
	});

	test('анимация без prefers-reduced-motion — одна находка на страницу; с правилом или без чтения стилей — молчим', () => {
		const animated = [el({ selector: '.spin', animationName: 'spin', animationDurationMs: 800 }), el({ selector: '.fade', animationName: 'fade', animationDurationMs: 300 })];
		assert.deepStrictEqual([
			findingsOf('motion-without-reduced-motion', doc(animated, { motion: { reducedMotionQuery: false, rulesUnreadable: false } })).length,
			findingsOf('motion-without-reduced-motion', doc(animated, { motion: { reducedMotionQuery: true, rulesUnreadable: false } })).length,
			findingsOf('motion-without-reduced-motion', doc(animated, { motion: { reducedMotionQuery: false, rulesUnreadable: true } })).length,
			findingsOf('motion-without-reduced-motion', doc(animated)).length,
		], [1, 0, 0, 0]);
	});

	test('один радиус и одна тень на всём — находка; одна тень при двух радиусах — нет', () => {
		const surface = (radius: number, n: number) => el({ selector: `.card:nth-of-type(${n})`, borderRadiusPx: radius, widthPx: 200, heightPx: 120, boxShadow: '0 1px 3px rgba(0,0,0,0.1)' });
		const uniform = [1, 2, 3, 4, 5, 6].map(n => surface(8, n));
		const layered = [1, 2, 3, 4, 5, 6].map(n => surface(n === 1 ? 16 : 8, n));
		assert.deepStrictEqual(
			[findingsOf('uniform-radius-and-shadow', doc(uniform)).length, findingsOf('uniform-radius-and-shadow', doc(layered)).length],
			[1, 0],
		);
	});

	test('чисто чёрный основной текст на белом — одна находка на страницу', () => {
		const prose = 'Основной текст страницы, достаточно длинный, чтобы считаться абзацем.';
		const page = doc([el({ selector: 'p.a', text: prose, color: [0, 0, 0] }), el({ selector: 'p.b', text: prose, color: [0, 0, 0] }), el({ selector: 'p.c', text: prose })]);
		assert.deepStrictEqual(findingsOf('pure-black-text', page).map(f => f.message), ['Основной текст чисто чёрный (#000) на светлом фоне — 2 блок(ов)']);
	});

	test('эмодзи на кнопке и в заголовке — находка; © в подписи и эмодзи в абзаце — нет', () => {
		const page = doc([
			el({ selector: 'button.stats', tag: 'button', interactive: true, text: '📊 Отчёт' }),
			el({ selector: 'h1', tag: 'h1', text: 'Аналитика 🚀' }),
			el({ selector: 'a.copy', tag: 'a', interactive: true, text: '© 2026 Компания' }),
			el({ selector: 'p', text: 'Мы рады вас видеть 🙂 и ждём отзывов о новой версии продукта.' }),
		]);
		assert.deepStrictEqual(findingsOf('emoji-as-icon', page).map(f => f.selector).sort(), ['button.stats', 'h1']);
	});
});

suite('designSlopRules — правила дизайна, фаза 3', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const findingsOf = (rule: string, snapshot: DocumentSnapshot) => reviewDesign(snapshot).filter(f => f.rule === rule);

	test('переход всех свойств — находка, перечисленные свойства и раскладка — нет', () => {
		const all = findingsOf('transition-all', doc([el({ selector: '.card', transitionProperty: 'all' })]));
		const listed = findingsOf('transition-all', doc([el({ selector: '.card', transitionProperty: 'opacity, transform' })]));
		const layout = findingsOf('layout-property-animation', doc([el({ selector: '.card', transitionProperty: 'all' })]));
		assert.deepStrictEqual([all.map(f => f.selector), listed.length, layout.length], [['.card'], 0, 0]);
	});

	test('больше трёх гарнитур — находка, три — система', () => {
		const styled = (families: string[]) => doc(families.map((fontFamily, index) =>
			el({ selector: `.t${index}`, text: 'Текст', fontFamily })));
		const many = styled(['A, sans-serif', 'B, serif', 'C, monospace', 'D, cursive']);
		const three = styled(['A, sans-serif', 'B, serif', 'C, monospace']);
		assert.deepStrictEqual([findingsOf('too-many-fonts', many).length, findingsOf('too-many-fonts', three).length], [1, 0]);
	});

	test('больше трёх начертаний — находка, три — шкала', () => {
		const weighted = (weights: number[]) => doc(weights.map((fontWeight, index) =>
			el({ selector: `.w${index}`, text: 'Текст', fontWeight })));
		const many = weighted([400, 500, 600, 700]);
		const three = weighted([400, 500, 700]);
		assert.deepStrictEqual([findingsOf('too-many-weights', many).length, findingsOf('too-many-weights', three).length], [1, 0]);
	});

	test('многоточие тремя точками — находка; типографское и код — нет', () => {
		const threeDots = findingsOf('three-dot-ellipsis', doc([el({ selector: '.more', text: 'Подробнее...' })]));
		const typographic = findingsOf('three-dot-ellipsis', doc([el({ selector: '.more', text: 'Подробнее…' })]));
		const code = findingsOf('three-dot-ellipsis', doc([el({ selector: 'code', tag: 'code', text: 'wait...' })]));
		assert.deepStrictEqual([threeDots.length, typographic.length, code.length], [1, 0, 0]);
	});

	test('чисто белая поверхность от 600×400 — находка; оттенок и блок меньше — нет', () => {
		const white = (over: Partial<ElementSnapshot>) => el({
			selector: '.hero', text: '', widthPx: 600, heightPx: 400, ownBackgroundAlpha: 1,
			backgroundColor: [255, 255, 255], ...over,
		});
		const pure = findingsOf('pure-white-surface', doc([white({})]));
		const offWhite = findingsOf('pure-white-surface', doc([white({ backgroundColor: [254, 254, 254] })]));
		const small = findingsOf('pure-white-surface', doc([white({ widthPx: 599, heightPx: 399 })]));
		assert.deepStrictEqual([pure.map(f => f.selector), offWhite.length, small.length], [['.hero'], 0, 0]);
	});

	test('текст в узкой колонке на четырёх строках — находка; шире и короче — нет', () => {
		const sliver = (over: Partial<ElementSnapshot>) => el({
			selector: '.col', text: 'Текст, который в узкой колонке рвётся по слову.', fontSizePx: 16,
			widthPx: 192, textLineCount: 4, ...over,
		});
		const narrow = findingsOf('text-sliver', doc([sliver({})]));
		const wide = findingsOf('text-sliver', doc([sliver({ widthPx: 400 })]));
		const short = findingsOf('text-sliver', doc([sliver({ textLineCount: 3 })]));
		assert.deepStrictEqual([narrow.map(f => f.selector), wide.length, short.length], [['.col'], 0, 0]);
	});

	test('капслок h1 с межстрочным меньше кегля — находка; с запасом и строчный — нет', () => {
		const heading = (over: Partial<ElementSnapshot>) => el({
			selector: 'h1', tag: 'h1', text: 'ЗАГОЛОВОК', textTransform: 'uppercase',
			fontSizePx: 40, lineHeightPx: 36, ...over,
		});
		const caps = findingsOf('caps-head-under-1.0', doc([heading({})]));
		const loose = findingsOf('caps-head-under-1.0', doc([heading({ lineHeightPx: 48 })]));
		const lower = findingsOf('caps-head-under-1.0', doc([heading({ textTransform: 'none' })]));
		assert.deepStrictEqual([caps.map(f => f.selector), loose.length, lower.length], [['h1'], 0, 0]);
	});

	test('мелкие h2 на десктопе — находка; крупные и неизвестный вьюпорт — нет', () => {
		const heads = (sizes: number[]) => sizes.map((fontSizePx, index) =>
			el({ selector: `h2:nth-of-type(${index + 1})`, tag: 'h2', text: 'Раздел', fontSizePx }));
		const small = findingsOf('small-section-heads', doc(heads([28, 32, 36]), { viewport: 'desktop' }));
		const large = findingsOf('small-section-heads', doc(heads([40, 44, 48]), { viewport: 'desktop' }));
		const unknown = findingsOf('small-section-heads', doc(heads([28, 32, 36])));
		assert.deepStrictEqual([small.length, large.length, unknown.length], [1, 0, 0]);
	});
});
