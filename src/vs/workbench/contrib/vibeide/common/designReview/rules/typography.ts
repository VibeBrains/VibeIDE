/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Type rules: what the page set, and what it says about who set it. */

import { ElementSnapshot, RuleFinding, Rule, isBodyText, looksSerif, primaryFamily } from '../designSnapshot.js';
import { RULE } from '../ruleIds.js';

/** Below this, body copy stops being comfortable on a laptop screen. */
const MIN_BODY_FONT_PX = 12;
/** Interactive labels need more than body copy: the user aims at them. */
const MIN_INTERACTIVE_FONT_PX = 13;
/** Tighter than this and descenders start colliding on multi-line copy. */
const MIN_BODY_LINE_HEIGHT_RATIO = 1.25;
/** Text this long in all-caps stops being readable. */
const MAX_ALL_CAPS_CHARS = 40;
/** Letter-spacing outside this band is a "designed" look applied without reason. */
const MAX_TRACKING_RATIO = 0.2;
const MIN_TRACKING_RATIO = -0.06;
/** An h1 larger than this share of the viewport shouts rather than leads. */
const MAX_H1_VIEWPORT_RATIO = 0.13;
/** Headline levels closer than this in size do not read as a hierarchy. */
const MIN_HEADING_STEP_RATIO = 1.08;
/** A kicker is small, tracked, upper-case and sits directly above something much bigger. */
const KICKER_MAX_FONT_PX = 15;
const KICKER_MIN_TRACKING_RATIO = 0.04;
const KICKER_MIN_SIZE_JUMP = 1.6;
/** Vertical gap within which two elements read as one stacked unit. */
const STACK_GAP_PX = 24;
/** An icon tile is small, square-ish and rounded. */
const ICON_TILE_MAX_PX = 72;
const ICON_TILE_MIN_RADIUS_PX = 6;
/** A display headline this large should not be carrying a whole sentence. */
const DISPLAY_FONT_PX = 34;
/** Words above which a display headline is a paragraph wearing a headline's clothes. */
const MAX_DISPLAY_WORDS = 12;
/** More families than this stop reading as a typographic system. */
const MAX_FONT_FAMILIES = 3;
/** More weights than this stop reading as a hierarchy. */
const MAX_FONT_WEIGHTS = 3;
/** Капслок без запаса по строке: прописные выше строчных и упираются друг в друга. */
const CAPS_HEAD_MIN_LINE_HEIGHT_RATIO = 1.0;
/** Медиана кегля h2 ниже этого на десктопе читается как подпись, а не как раздел. */
const MIN_SECTION_HEAD_FONT_PX = 40;
/**
 * Families that arrive with the template rather than with a decision.
 *
 * Two groups, deliberately in one list because the finding is the same: the choice was made by
 * the starter. First — what generators reach for by default (they were trained on the same
 * landing pages); second — the classics so common that they carry no signal about the product.
 *
 * Not a ban: the finding is `info`, and a project that has genuinely chosen one of these declares
 * it as identity in `design.md` (see the accepted-drift mechanism). What must not happen is the
 * font arriving unnoticed.
 */
const OVERUSED_FAMILIES = [
	// Generator defaults
	'inter', 'geist', 'space grotesk', 'instrument serif', 'plus jakarta sans', 'dm sans',
	'manrope', 'outfit', 'sora', 'satoshi', 'general sans', 'cabinet grotesk', 'clash display',
	'bricolage grotesque', 'figtree', 'be vietnam pro',
	// Template classics
	'poppins', 'montserrat', 'playfair display', 'raleway',
];

const ratioTracking = (el: ElementSnapshot): number => el.fontSizePx > 0 ? el.letterSpacingPx / el.fontSizePx : 0;

/** Elements that sit directly above `el` in the same parent, close enough to read as one unit. */
const stackedBelow = (doc: { elements: readonly ElementSnapshot[] }, el: ElementSnapshot): ElementSnapshot[] =>
	doc.elements.filter(other =>
		other !== el
		&& other.parentSelector === el.parentSelector
		&& other.topPx >= el.topPx + el.heightPx - 2
		&& other.topPx - (el.topPx + el.heightPx) <= STACK_GAP_PX);

const ruleTinyText: Rule = doc => doc.elements
	.filter(el => el.text.length > 0 && el.fontSizePx > 0 && el.fontSizePx < MIN_BODY_FONT_PX && !el.interactive)
	.map(el => ({
		rule: RULE.tinyText,
		severity: 'warning' as const,
		message: `Текст ${el.fontSizePx.toFixed(0)}px — мельче читаемого минимума`,
		why: 'Ниже 12px текст перестают читать и начинают угадывать.',
		selector: el.selector,
		evidence: `font-size: ${el.fontSizePx}px`,
	}));

const ruleUndersizedUiText: Rule = doc => doc.elements
	.filter(el => el.interactive && el.text.length > 0 && el.fontSizePx > 0 && el.fontSizePx < MIN_INTERACTIVE_FONT_PX)
	.map(el => ({
		rule: RULE.undersizedUiText,
		severity: 'warning' as const,
		message: `Подпись интерактивного элемента ${el.fontSizePx.toFixed(0)}px`,
		why: 'В кнопку целятся — её подпись должна читаться быстрее, чем основной текст, а не медленнее.',
		selector: el.selector,
		evidence: `font-size: ${el.fontSizePx}px`,
	}));

const ruleTightLeading: Rule = doc => doc.elements
	.filter(isBodyText)
	.filter(el => el.fontSizePx > 0 && el.lineHeightPx > 0 && el.lineHeightPx / el.fontSizePx < MIN_BODY_LINE_HEIGHT_RATIO)
	.map(el => ({
		rule: RULE.tightLeading,
		severity: 'warning' as const,
		message: `Межстрочный интервал ${(el.lineHeightPx / el.fontSizePx).toFixed(2)} — строки слипаются`,
		why: 'На абзаце в несколько строк глаз теряет, куда возвращаться.',
		selector: el.selector,
		evidence: `line-height: ${el.lineHeightPx}px при font-size: ${el.fontSizePx}px`,
	}));

const ruleAllCapsBody: Rule = doc => doc.elements
	.filter(el => el.textTransform === 'uppercase' && el.text.length > MAX_ALL_CAPS_CHARS)
	.map(el => ({
		rule: RULE.allCapsBody,
		severity: 'warning' as const,
		message: `Капслок на ${el.text.length} знаках`,
		why: 'Прописные лишают слова силуэта — длинный текст в них читается по буквам.',
		selector: el.selector,
		evidence: `text-transform: uppercase, длина ${el.text.length}`,
	}));

const ruleTracking: Rule = doc => doc.elements
	.filter(el => el.text.length > 0 && el.fontSizePx > 0)
	.map(el => ({ el, ratio: ratioTracking(el) }))
	.filter(({ ratio, el }) => (ratio > MAX_TRACKING_RATIO || ratio < MIN_TRACKING_RATIO) && el.text.length >= 12)
	.map(({ el, ratio }) => ({
		rule: ratio > 0 ? RULE.wideTracking : RULE.extremeNegativeTracking,
		severity: 'info' as const,
		message: ratio > 0
			? `Разрядка ${(ratio * 100).toFixed(0)}% от кегля`
			: `Отрицательный трекинг ${(ratio * 100).toFixed(0)}% — буквы наезжают`,
		why: 'Трекинг настраивают под конкретный кегль и гарнитуру; ровное значение «для красоты» видно сразу.',
		selector: el.selector,
		evidence: `letter-spacing: ${el.letterSpacingPx}px при ${el.fontSizePx}px`,
	}));

const ruleFlatHierarchy: Rule = doc => {
	const levels = new Map<string, number>();
	for (const heading of doc.headings) {
		const current = levels.get(heading.tag);
		if (current === undefined || heading.fontSizePx > current) { levels.set(heading.tag, heading.fontSizePx); }
	}
	const findings: RuleFinding[] = [];
	const ordered = ['h1', 'h2', 'h3', 'h4'].filter(tag => levels.has(tag));
	for (let i = 0; i + 1 < ordered.length; i++) {
		const bigger = levels.get(ordered[i])!;
		const smaller = levels.get(ordered[i + 1])!;
		if (smaller > 0 && bigger / smaller < MIN_HEADING_STEP_RATIO) {
			findings.push({
				rule: RULE.flatTypeHierarchy,
				severity: 'warning',
				message: `${ordered[i]} и ${ordered[i + 1]} почти одного размера`,
				why: 'Если уровни не отличаются на глаз, структура текста существует только в разметке.',
				selector: ordered[i + 1],
				evidence: `${bigger}px против ${smaller}px`,
			});
		}
	}
	return findings;
};

const ruleSkippedHeading: Rule = doc => {
	const findings: RuleFinding[] = [];
	let previous = 0;
	for (const heading of doc.headings) {
		const level = Number(heading.tag.slice(1));
		if (previous > 0 && level > previous + 1) {
			findings.push({
				rule: RULE.skippedHeading,
				severity: 'warning',
				message: `${heading.tag} идёт сразу после h${previous}`,
				why: 'Пропуск уровня ломает оглавление для скринридера — он читает структуру, а не размеры.',
				selector: heading.tag,
				evidence: `h${previous} → ${heading.tag}: «${heading.text.slice(0, 40)}»`,
			});
		}
		previous = level;
	}
	return findings;
};

const ruleOversizedH1: Rule = doc => doc.elements
	.filter(el => el.tag === 'h1' && doc.viewportWidthPx > 0)
	.filter(el => el.fontSizePx / doc.viewportWidthPx > MAX_H1_VIEWPORT_RATIO)
	.map(el => ({
		rule: RULE.oversizedH1,
		severity: 'info' as const,
		message: `Заголовок ${el.fontSizePx.toFixed(0)}px при ширине окна ${doc.viewportWidthPx}px`,
		why: 'Заголовок должен вести, а не занимать экран целиком — размер перестаёт означать важность.',
		selector: el.selector,
		evidence: `${(100 * el.fontSizePx / doc.viewportWidthPx).toFixed(1)}% ширины окна`,
	}));

const ruleSingleFont: Rule = doc => {
	const families = new Set(
		doc.elements
			.filter(el => el.text.length > 0 && el.fontFamily)
			.map(el => primaryFamily(el.fontFamily))
	);
	if (families.size !== 1) { return []; }
	const only = [...families][0];
	return [{
		rule: RULE.singleFont,
		severity: 'info',
		message: `Вся страница набрана одной гарнитурой (${only})`,
		why: 'Одна гарнитура на всё — безопасный выбор по умолчанию; контраст заголовков и текста делать нечем.',
		selector: 'body',
		evidence: only,
	}];
};

/**
 * The kicker: a small tracked upper-case label parked above a much bigger heading.
 *
 * The most recognisable tell there is — it borrows editorial authority the page has not earned.
 * Detected structurally (small + tracked + caps + a size jump right below) rather than by class
 * name, because the name differs in every template while the shape does not.
 */
const ruleKickerLabel: Rule = doc => doc.elements
	.filter(el => el.text.length > 0 && el.text.length <= 40 && el.fontSizePx > 0 && el.fontSizePx <= KICKER_MAX_FONT_PX)
	.filter(el => el.textTransform === 'uppercase' || ratioTracking(el) >= KICKER_MIN_TRACKING_RATIO)
	.filter(el => !/^h1$/.test(el.tag) && !el.interactive)
	.map(el => ({ el, below: stackedBelow(doc, el).find(other => other.fontSizePx >= el.fontSizePx * KICKER_MIN_SIZE_JUMP && other.text.length > 0) }))
	.filter((pair): pair is { el: ElementSnapshot; below: ElementSnapshot } => !!pair.below)
	.map(({ el, below }) => ({
		rule: RULE.kickerLabel,
		severity: 'info' as const,
		message: `Чип-надпись «${el.text.slice(0, 30)}» над заголовком`,
		why: 'Разряженная надпись над заголовком занимает место сути и стоит в каждом сгенерированном лендинге.',
		selector: el.selector,
		evidence: `${el.fontSizePx.toFixed(0)}px над ${below.fontSizePx.toFixed(0)}px`,
	}));

/** A small rounded square holding one glyph, stacked above a heading — the AI feature-card template. */
const ruleIconTileAboveHeading: Rule = doc => doc.elements
	.filter(el => el.text.length === 0 && el.borderRadiusPx >= ICON_TILE_MIN_RADIUS_PX)
	.filter(el => el.widthPx <= ICON_TILE_MAX_PX && el.heightPx <= ICON_TILE_MAX_PX)
	.filter(el => Math.abs(el.widthPx - el.heightPx) <= el.widthPx * 0.25 && el.svgShapeCount > 0)
	.map(el => ({ el, below: stackedBelow(doc, el).find(other => /^h[1-4]$/.test(other.tag)) }))
	.filter((pair): pair is { el: ElementSnapshot; below: ElementSnapshot } => !!pair.below)
	.map(({ el, below }) => ({
		rule: RULE.iconTileAboveHeading,
		severity: 'info' as const,
		message: 'Плитка с иконкой над заголовком карточки',
		why: 'Скруглённый квадрат с иконкой над заголовком — универсальный шаблон карточки-фичи; он ничего не добавляет к смыслу.',
		selector: el.selector,
		evidence: `${el.widthPx.toFixed(0)}×${el.heightPx.toFixed(0)}px, радиус ${el.borderRadiusPx.toFixed(0)}px над ${below.tag}`,
	}));

/** Oversized italic serif as the hero headline: taste in isolation, cliché at scale. */
const ruleItalicSerifHero: Rule = doc => doc.elements
	.filter(el => /^h[1-2]$/.test(el.tag) && el.fontSizePx >= DISPLAY_FONT_PX)
	.filter(el => el.fontStyle === 'italic' && looksSerif(el.fontFamily))
	.map(el => ({
		rule: RULE.italicSerifHero,
		severity: 'info' as const,
		message: 'Крупный курсивный serif в заголовке героя',
		why: 'Курсивная антиква размером во весь экран стала подписью сгенерированных лендингов.',
		selector: el.selector,
		evidence: `${el.fontFamily.split(',')[0]} italic ${el.fontSizePx.toFixed(0)}px`,
	}));

/** A whole sentence set at display size: the headline is a paragraph in a headline's clothes. */
const ruleOversizedHeadlineCopy: Rule = doc => doc.elements
	.filter(el => /^h[1-2]$/.test(el.tag) && el.fontSizePx >= DISPLAY_FONT_PX)
	.map(el => ({ el, words: el.text.split(/\s+/).filter(Boolean).length }))
	.filter(({ words }) => words > MAX_DISPLAY_WORDS)
	.map(({ el, words }) => ({
		rule: RULE.oversizedHeadlineCopy,
		severity: 'info' as const,
		message: `Заголовок из ${words} слов кеглем ${el.fontSizePx.toFixed(0)}px`,
		why: 'Целое предложение display-размером не читается как заголовок — оно занимает первый экран и не ведёт.',
		selector: el.selector,
		evidence: `${words} слов, ${el.fontSizePx.toFixed(0)}px`,
	}));

/** The families that come with the starter rather than with a decision. */
const ruleOverusedFont: Rule = doc => {
	const used = new Map<string, string>();
	for (const el of doc.elements) {
		if (!el.text.length) { continue; }
		const family = primaryFamily(el.fontFamily);
		if (OVERUSED_FAMILIES.includes(family) && !used.has(family)) {
			used.set(family, el.selector);
		}
	}
	return [...used.entries()].map(([family, selector]) => ({
		rule: RULE.overusedFont,
		severity: 'info' as const,
		message: `Гарнитура «${family}» — выбор по умолчанию`,
		why: 'Эти гарнитуры стоят в каждом втором шаблоне: они безупречны и потому ничего не говорят о продукте.',
		selector,
		evidence: family,
	}));
};

const ruleJustifiedText: Rule = doc => doc.elements
	.filter(el => el.textAlign === 'justify' && el.text.length >= 40)
	.map(el => ({
		rule: RULE.justifiedText,
		severity: 'warning' as const,
		message: 'Выключка по ширине',
		why: 'Без переносов браузер растягивает пробелы и пробивает в абзаце «реки».',
		selector: el.selector,
		evidence: 'text-align: justify',
	}));

/**
 * A one- or two-letter word stranded at the end of a line.
 *
 * Russian typography ties prepositions and conjunctions to the word they govern with a
 * non-breaking space; leaving "в", "и", "по" at a line end is the single most common sign that
 * nobody set the text. Measured from real line boxes, never guessed from the source.
 */
const ruleHangingPreposition: Rule = doc => doc.elements
	.filter(el => el.textLineCount >= 2 && el.linesEndingWithShortWord > 0)
	.map(el => ({
		rule: RULE.hangingPreposition,
		severity: 'warning' as const,
		message: `Висячий предлог в конце строки (${el.linesEndingWithShortWord} из ${el.textLineCount})`,
		why: 'Короткое слово, оторванное от своего, читается как обрыв: предлоги и союзы привязывают неразрывным пробелом.',
		selector: el.selector,
		evidence: `строк ${el.textLineCount}, из них с висячим словом ${el.linesEndingWithShortWord}`,
	}));

/** A single word left alone on the last line — the tell the polish pass fixes by hand. */
const ruleOrphanWord: Rule = doc => doc.elements
	.filter(el => el.textLineCount >= 2 && el.lastLineWordCount === 1)
	.map(el => ({
		rule: RULE.orphanWord,
		severity: /^h[1-3]$/.test(el.tag) ? 'warning' as const : 'info' as const,
		message: `Одно слово на последней строке ${/^h[1-3]$/.test(el.tag) ? 'заголовка' : 'абзаца'}`,
		why: 'Одинокое слово под текстом выглядит как случайность вёрстки; его переносят вместе с предыдущим.',
		selector: el.selector,
		evidence: `${el.textLineCount} строк, на последней 1 слово`,
	}));

/** Больше трёх семейств — уже не система, а случайный набор: у каждого свой характер. */
const ruleTooManyFonts: Rule = doc => {
	const families = new Set(
		doc.elements
			.filter(el => el.text.length > 0 && el.fontFamily)
			.map(el => primaryFamily(el.fontFamily))
	);
	if (families.size <= MAX_FONT_FAMILIES) { return []; }
	return [{
		rule: RULE.tooManyFonts,
		severity: 'info',
		message: `На странице ${families.size} разных гарнитур`,
		why: 'Каждая гарнитура несёт свой характер; больше трёх на одном экране читаются как отсутствие выбора.',
		selector: 'body',
		evidence: [...families].join(', '),
	}];
};

/** Больше трёх начертаний — шкала перестаёт различаться на глаз. */
const ruleTooManyWeights: Rule = doc => {
	const weights = new Set(
		doc.elements
			.filter(el => el.text.length > 0)
			.map(el => el.fontWeight)
	);
	if (weights.size <= MAX_FONT_WEIGHTS) { return []; }
	return [{
		rule: RULE.tooManyWeights,
		severity: 'info',
		message: `На странице ${weights.size} разных начертаний`,
		why: 'Разница между соседними весами на глаз почти не видна, поэтому hierarchy держат размером и цветом, а не пятой насыщенностью.',
		selector: 'body',
		evidence: [...weights].sort((a, b) => a - b).join(', '),
	}];
};

/** Три точки вместо типографского многоточия — след машинного набора. */
const ruleThreeDotEllipsis: Rule = doc => doc.elements
	.filter(el => el.text.includes('...') && el.tag !== 'code' && el.tag !== 'pre')
	.map(el => ({
		rule: RULE.threeDotEllipsis,
		severity: 'info' as const,
		message: 'Многоточие набрано тремя точками',
		why: 'Три точки стоят на равном расстоянии и не переносятся как один знак; в русском наборе ставят одно многоточие «…».',
		selector: el.selector,
		evidence: `«${el.text.slice(0, 40)}»`,
	}));

/** Капслок с межстрочным меньше кегля: прописные буквы упираются друг в друга. */
const ruleCapsHeadUnder: Rule = doc => doc.elements
	.filter(el => /^h[1-2]$/.test(el.tag) && el.textTransform === 'uppercase')
	.filter(el => el.fontSizePx > 0 && el.lineHeightPx > 0 && el.lineHeightPx / el.fontSizePx < CAPS_HEAD_MIN_LINE_HEIGHT_RATIO)
	.map(el => ({
		rule: RULE.capsHeadUnder,
		severity: 'warning' as const,
		message: `${el.tag} капслоком с межстрочным ${(el.lineHeightPx / el.fontSizePx).toFixed(2)}`,
		why: 'Прописные выше строчных и занимают всю строку, поэтому им нужен запас по высоте; иначе строки слипаются.',
		selector: el.selector,
		evidence: `line-height: ${el.lineHeightPx}px при font-size: ${el.fontSizePx}px`,
	}));

/** Медиана h2 ниже 40px на десктопе: разделы читаются как подписи под содержимым. */
const ruleSmallSectionHeads: Rule = doc => {
	// Ширина не названа — молчим: 40px — норма именно для десктопа, а не для любого снимка
	if (doc.viewport !== 'desktop') { return []; }
	const sizes = doc.elements
		.filter(el => el.tag === 'h2' && el.fontSizePx > 0)
		.map(el => el.fontSizePx)
		.sort((a, b) => a - b);
	if (sizes.length === 0) { return []; }
	const middle = Math.floor(sizes.length / 2);
	const median = sizes.length % 2 ? sizes[middle] : (sizes[middle - 1] + sizes[middle]) / 2;
	if (median >= MIN_SECTION_HEAD_FONT_PX) { return []; }
	return [{
		rule: RULE.smallSectionHeads,
		severity: 'info',
		message: `Медиана кегля h2 — ${median.toFixed(0)}px`,
		why: 'Раздел должен быть заметно крупнее текста под ним; мелкие одинаковые h2 превращают страницу в список абзацев.',
		selector: 'h2',
		evidence: `медиана ${median.toFixed(0)}px на ${sizes.length} заголовках`,
	}];
};

/** Арабский и иврит определяются по самим буквам, а не по языку документа: внутри LTR-страницы тоже бывают RTL-фрагменты. */
const ARABIC_LETTER = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]/;
const RTL_CURSIVE_LETTER = /[\u0590-\u05ff\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

/** Разрядка арабского текста нарушает связное письмо независимо от знака значения. */
const ruleArabicLetterSpacing: Rule = doc => doc.elements
	.filter(el => ARABIC_LETTER.test(el.text) && Math.abs(el.letterSpacingPx) > 0.01)
	.map(el => ({
		rule: RULE.arabicLetterSpacing,
		severity: 'warning' as const,
		message: `Разрядка ${el.letterSpacingPx}px на арабском тексте`,
		why: 'Арабское письмо связное: межбуквенный интервал разрывает его визуальную непрерывность. Убрать letter-spacing у арабского фрагмента.',
		selector: el.selector,
		evidence: `letter-spacing: ${el.letterSpacingPx}px; текст «${el.text.slice(0, 40)}»`,
	}));

/** Синтетический наклон не заменяет отсутствующую курсивную традицию арабского письма и иврита. */
const ruleRtlScriptItalic: Rule = doc => doc.elements
	.filter(el => RTL_CURSIVE_LETTER.test(el.text) && /^(?:italic|oblique)/.test(el.fontStyle))
	.map(el => ({
		rule: RULE.rtlScriptItalic,
		severity: 'info' as const,
		message: 'Курсив на арабском тексте или иврите',
		why: 'У этих письменностей нет курсивной традиции: браузер механически наклоняет буквы и ухудшает их форму. Выделить текст начертанием, цветом или весом.',
		selector: el.selector,
		evidence: `font-style: ${el.fontStyle}; текст «${el.text.slice(0, 40)}»`,
	}));

export const TYPOGRAPHY_RULES: readonly Rule[] = [
	ruleTinyText,
	ruleUndersizedUiText,
	ruleTightLeading,
	ruleAllCapsBody,
	ruleTracking,
	ruleFlatHierarchy,
	ruleSkippedHeading,
	ruleOversizedH1,
	ruleSingleFont,
	ruleKickerLabel,
	ruleIconTileAboveHeading,
	ruleItalicSerifHero,
	ruleOversizedHeadlineCopy,
	ruleOverusedFont,
	ruleJustifiedText,
	ruleHangingPreposition,
	ruleOrphanWord,
	ruleTooManyFonts,
	ruleTooManyWeights,
	ruleThreeDotEllipsis,
	ruleCapsHeadUnder,
	ruleSmallSectionHeads,
	ruleArabicLetterSpacing,
	ruleRtlScriptItalic,
];
