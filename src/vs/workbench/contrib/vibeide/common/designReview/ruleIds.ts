/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The catalogue: every finding id, its class and its category, as data.
 *
 * Why a registry and not literals inside the rules: a project accepts drift by writing rule ids
 * into its `design.md`, and a typo there silently switches off nothing — the project believes a
 * finding is accepted while the detector keeps reporting it. The doctor can only catch that against
 * a list, and the list must not be a second hand-maintained copy of the ids, so the rules take
 * their ids FROM here.
 *
 * `floor` never becomes acceptable: contrast, hit targets, heading order, clipping, missing images.
 * `drift` is a style tell — true by default, and a deliberate identity when the project says so.
 */

import { RuleClass } from './designSnapshot.js';

export const RULE = {
	// typography
	tinyText: 'tiny-text',
	undersizedUiText: 'undersized-ui-text',
	tightLeading: 'tight-leading',
	allCapsBody: 'all-caps-body',
	wideTracking: 'wide-tracking',
	extremeNegativeTracking: 'extreme-negative-tracking',
	flatTypeHierarchy: 'flat-type-hierarchy',
	skippedHeading: 'skipped-heading',
	oversizedH1: 'oversized-h1',
	singleFont: 'single-font',
	kickerLabel: 'kicker-label',
	iconTileAboveHeading: 'icon-tile-above-heading',
	italicSerifHero: 'italic-serif-hero',
	oversizedHeadlineCopy: 'oversized-headline-copy',
	overusedFont: 'overused-font',
	justifiedText: 'justified-text',
	hangingPreposition: 'hanging-preposition',
	orphanWord: 'orphan-word',
	tooManyFonts: 'too-many-fonts',
	tooManyWeights: 'too-many-weights',
	threeDotEllipsis: 'three-dot-ellipsis',
	capsHeadUnder: 'caps-head-under-1.0',
	smallSectionHeads: 'small-section-heads',
	arabicLetterSpacing: 'arabic-letter-spacing',
	rtlScriptItalic: 'rtl-script-italic',

	// colour and contrast
	lowContrast: 'low-contrast',
	gradientText: 'gradient-text',
	aiColorPalette: 'ai-color-palette',
	darkGlow: 'dark-glow',
	radialHalo: 'radial-halo',
	beigeSurface: 'beige-surface',
	contrastUnmeasurable: 'contrast-unmeasurable',
	destructiveWrongIntent: 'destructive-wrong-intent',
	pureBlackText: 'pure-black-text',

	// surface decoration
	extremeRadius: 'extreme-radius',
	radiusScaleSprawl: 'radius-scale-sprawl',
	hairlineWithShadow: 'hairline-with-shadow',
	sideAccentBorder: 'side-accent-border',
	glassmorphism: 'glassmorphism',
	repeatingGradientStripes: 'repeating-gradient-stripes',
	decorativeGridBackground: 'decorative-grid-background',
	shapeAssembledArt: 'shape-assembled-art',
	invisibleBorder: 'invisible-border',
	uniformRadiusAndShadow: 'uniform-radius-and-shadow',
	pureWhiteSurface: 'pure-white-surface',

	// состояния интерактивных элементов
	focusNotVisible: 'focus-not-visible',
	disabledIndistinguishable: 'disabled-indistinguishable',
	noHoverAffordance: 'no-hover-affordance',

	// разметка: то, что читает программа чтения с экрана
	controlWithoutName: 'control-without-name',
	fieldWithoutLabel: 'field-without-label',
	imageWithoutAlt: 'image-without-alt',
	errorNotLinkedToField: 'error-not-linked-to-field',
	requiredOnlyVisual: 'required-only-visual',

	// layout and space
	lineLength: 'line-length',
	crampedTarget: 'cramped-target',
	nestedCards: 'nested-cards',
	contentOverflow: 'content-overflow',
	pageOverflow: 'page-overflow',
	clippedPositionedChild: 'clipped-positioned-child',
	occludedText: 'occluded-text',
	identicalCards: 'identical-cards',
	monotonousSpacing: 'monotonous-spacing',
	doubleGap: 'double-gap',
	heroMetrics: 'hero-metrics',
	numberedSectionLabel: 'numbered-section-label',
	columnImbalance: 'column-imbalance',
	headingCrowded: 'heading-crowded',
	flushToScrollerEdge: 'flush-to-scroller-edge',
	textSliver: 'text-sliver',

	// motion
	decorativeAnimation: 'decorative-animation',
	elasticEasing: 'elastic-easing',
	layoutPropertyAnimation: 'layout-property-animation',
	transitionAll: 'transition-all',

	// copy
	copySlop: 'copy-slop',
	emDashOveruse: 'em-dash-overuse',
	theatreFraming: 'theatre-framing',
	repeatedText: 'repeated-text',

	// imagery
	brokenImage: 'broken-image',
	placeholderImage: 'placeholder-image',
	// seo — находимость: не видно на скриншоте, но решает, найдут ли страницу
	seoMissingTitle: 'seo-missing-title',
	seoTitleLength: 'seo-title-length',
	seoMissingDescription: 'seo-missing-description',
	seoDescriptionLength: 'seo-description-length',
	seoH1Count: 'seo-h1-count',
	seoNoindex: 'seo-noindex',
	seoMissingCanonical: 'seo-missing-canonical',
	seoRelativeCanonical: 'seo-relative-canonical',
	seoMissingLang: 'seo-missing-lang',
	seoMissingViewport: 'seo-missing-viewport',
	seoMissingOpenGraph: 'seo-missing-open-graph',
	seoBrokenJsonLd: 'seo-broken-json-ld',
	seoImageWithoutAlt: 'seo-image-without-alt',

	// Компонентные проверки: то из памяток по компонентам, что вообще измеримо по снимку.
	// Остальное там остаётся памяткой — состояние отправки формы или причину пустоты
	// на снимке не увидеть, о них можно только вспомнить заранее.
	numericColumnNotRightAligned: 'numeric-column-not-right-aligned',
	tableHeaderScrollsAway: 'table-header-scrolls-away',
	dialogOverflowsViewport: 'dialog-overflows-viewport',

	// Разбор набора plugin87/ux-ui-agent-skills (MIT, 17.09.2026): проверки, которых у нас не было.
	targetBelowWcag: 'target-below-wcag',
	motionWithoutReducedMotion: 'motion-without-reduced-motion',
	emojiAsIcon: 'emoji-as-icon',
} as const;

export type RuleId = typeof RULE[keyof typeof RULE];

/** Categories, in the order a report reads best: readability first, taste last. */
export type RuleCategory = 'typography' | 'color' | 'visual' | 'layout' | 'motion' | 'copy' | 'imagery' | 'states' | 'markup' | 'seo';

interface RuleMeta {
	readonly ruleClass: RuleClass;
	readonly category: RuleCategory;
}

export const RULE_META: Record<RuleId, RuleMeta> = {
	[RULE.tinyText]: { ruleClass: 'floor', category: 'typography' },
	[RULE.undersizedUiText]: { ruleClass: 'floor', category: 'typography' },
	[RULE.tightLeading]: { ruleClass: 'drift', category: 'typography' },
	[RULE.allCapsBody]: { ruleClass: 'drift', category: 'typography' },
	[RULE.wideTracking]: { ruleClass: 'drift', category: 'typography' },
	[RULE.extremeNegativeTracking]: { ruleClass: 'drift', category: 'typography' },
	[RULE.flatTypeHierarchy]: { ruleClass: 'drift', category: 'typography' },
	[RULE.skippedHeading]: { ruleClass: 'floor', category: 'typography' },
	[RULE.oversizedH1]: { ruleClass: 'drift', category: 'typography' },
	[RULE.singleFont]: { ruleClass: 'drift', category: 'typography' },
	[RULE.kickerLabel]: { ruleClass: 'drift', category: 'typography' },
	[RULE.iconTileAboveHeading]: { ruleClass: 'drift', category: 'typography' },
	[RULE.italicSerifHero]: { ruleClass: 'drift', category: 'typography' },
	[RULE.oversizedHeadlineCopy]: { ruleClass: 'drift', category: 'typography' },
	[RULE.overusedFont]: { ruleClass: 'drift', category: 'typography' },
	[RULE.justifiedText]: { ruleClass: 'drift', category: 'typography' },
	[RULE.hangingPreposition]: { ruleClass: 'drift', category: 'typography' },
	[RULE.orphanWord]: { ruleClass: 'drift', category: 'typography' },
	[RULE.tooManyFonts]: { ruleClass: 'drift', category: 'typography' },
	[RULE.tooManyWeights]: { ruleClass: 'drift', category: 'typography' },
	[RULE.threeDotEllipsis]: { ruleClass: 'drift', category: 'typography' },
	[RULE.capsHeadUnder]: { ruleClass: 'drift', category: 'typography' },
	[RULE.smallSectionHeads]: { ruleClass: 'drift', category: 'typography' },
	[RULE.arabicLetterSpacing]: { ruleClass: 'floor', category: 'typography' },
	[RULE.rtlScriptItalic]: { ruleClass: 'drift', category: 'typography' },

	[RULE.lowContrast]: { ruleClass: 'floor', category: 'color' },
	[RULE.gradientText]: { ruleClass: 'drift', category: 'color' },
	[RULE.aiColorPalette]: { ruleClass: 'drift', category: 'color' },
	[RULE.darkGlow]: { ruleClass: 'drift', category: 'color' },
	[RULE.radialHalo]: { ruleClass: 'drift', category: 'color' },
	[RULE.beigeSurface]: { ruleClass: 'drift', category: 'color' },
	// Не дефект, а «не измерено»: текст на фото с затемнением бывает читаемым. Проект, проверивший
	// глазами, принимает находку с причиной; полом она заставила бы переделывать каждый герой.
	[RULE.contrastUnmeasurable]: { ruleClass: 'drift', category: 'color' },
	// Синее «Удалить» — ошибка смысла, а не вкуса: цвет обещает безопасное действие.
	[RULE.destructiveWrongIntent]: { ruleClass: 'floor', category: 'color' },
	[RULE.pureBlackText]: { ruleClass: 'drift', category: 'color' },

	[RULE.extremeRadius]: { ruleClass: 'drift', category: 'visual' },
	[RULE.radiusScaleSprawl]: { ruleClass: 'drift', category: 'visual' },
	[RULE.hairlineWithShadow]: { ruleClass: 'drift', category: 'visual' },
	[RULE.sideAccentBorder]: { ruleClass: 'drift', category: 'visual' },
	[RULE.glassmorphism]: { ruleClass: 'drift', category: 'visual' },
	[RULE.repeatingGradientStripes]: { ruleClass: 'drift', category: 'visual' },
	[RULE.decorativeGridBackground]: { ruleClass: 'drift', category: 'visual' },
	[RULE.shapeAssembledArt]: { ruleClass: 'drift', category: 'visual' },
	[RULE.invisibleBorder]: { ruleClass: 'drift', category: 'visual' },
	[RULE.uniformRadiusAndShadow]: { ruleClass: 'drift', category: 'visual' },
	[RULE.pureWhiteSurface]: { ruleClass: 'drift', category: 'visual' },
	// Фокус и различимость выключенного — пол качества: без них интерфейс нельзя пройти с
	// клавиатуры и нельзя понять, почему кнопка не срабатывает. Отклик на наведение —
	// вопрос вкуса и устройства ввода, поэтому drift.
	[RULE.focusNotVisible]: { ruleClass: 'floor', category: 'states' },
	[RULE.disabledIndistinguishable]: { ruleClass: 'floor', category: 'states' },
	[RULE.noHoverAffordance]: { ruleClass: 'drift', category: 'states' },
	// Доступность не бывает вопросом вкуса проекта — вся категория floor.
	[RULE.controlWithoutName]: { ruleClass: 'floor', category: 'markup' },
	[RULE.fieldWithoutLabel]: { ruleClass: 'floor', category: 'markup' },
	[RULE.imageWithoutAlt]: { ruleClass: 'floor', category: 'markup' },
	[RULE.errorNotLinkedToField]: { ruleClass: 'floor', category: 'markup' },
	[RULE.requiredOnlyVisual]: { ruleClass: 'floor', category: 'markup' },

	[RULE.lineLength]: { ruleClass: 'drift', category: 'layout' },
	// 44px — рекомендация Apple и Google, а не норма: пол по размеру цели держит `targetBelowWcag`
	// (WCAG 2.5.8, 24px). Пока 44 было полом, строгий хук возвращал агента за кнопку 40×40.
	[RULE.crampedTarget]: { ruleClass: 'drift', category: 'layout' },
	[RULE.nestedCards]: { ruleClass: 'drift', category: 'layout' },
	[RULE.contentOverflow]: { ruleClass: 'floor', category: 'layout' },
	[RULE.pageOverflow]: { ruleClass: 'floor', category: 'layout' },
	[RULE.clippedPositionedChild]: { ruleClass: 'floor', category: 'layout' },
	[RULE.occludedText]: { ruleClass: 'floor', category: 'layout' },
	[RULE.identicalCards]: { ruleClass: 'drift', category: 'layout' },
	[RULE.monotonousSpacing]: { ruleClass: 'drift', category: 'layout' },
	[RULE.doubleGap]: { ruleClass: 'drift', category: 'layout' },
	[RULE.heroMetrics]: { ruleClass: 'drift', category: 'layout' },
	[RULE.numberedSectionLabel]: { ruleClass: 'drift', category: 'layout' },
	[RULE.columnImbalance]: { ruleClass: 'drift', category: 'layout' },
	[RULE.headingCrowded]: { ruleClass: 'drift', category: 'layout' },
	[RULE.flushToScrollerEdge]: { ruleClass: 'drift', category: 'layout' },
	[RULE.textSliver]: { ruleClass: 'drift', category: 'layout' },

	[RULE.decorativeAnimation]: { ruleClass: 'drift', category: 'motion' },
	[RULE.elasticEasing]: { ruleClass: 'drift', category: 'motion' },
	[RULE.layoutPropertyAnimation]: { ruleClass: 'drift', category: 'motion' },
	[RULE.transitionAll]: { ruleClass: 'drift', category: 'motion' },

	[RULE.copySlop]: { ruleClass: 'drift', category: 'copy' },
	[RULE.emDashOveruse]: { ruleClass: 'drift', category: 'copy' },
	[RULE.theatreFraming]: { ruleClass: 'drift', category: 'copy' },
	[RULE.repeatedText]: { ruleClass: 'drift', category: 'copy' },

	[RULE.brokenImage]: { ruleClass: 'floor', category: 'imagery' },
	[RULE.placeholderImage]: { ruleClass: 'drift', category: 'imagery' },
	// Полом объявлено только объективное: без заголовка, без h1 или с двумя, закрытая от
	// индексации, битая разметка данных, картинка без alt. Длины — рекомендация поисковика,
	// она меняется и зависит от языка, поэтому дрейф: проект вправе объявить свою норму.
	[RULE.seoMissingTitle]: { ruleClass: 'floor', category: 'seo' },
	[RULE.seoTitleLength]: { ruleClass: 'drift', category: 'seo' },
	[RULE.seoMissingDescription]: { ruleClass: 'drift', category: 'seo' },
	[RULE.seoDescriptionLength]: { ruleClass: 'drift', category: 'seo' },
	[RULE.seoH1Count]: { ruleClass: 'floor', category: 'seo' },
	[RULE.seoNoindex]: { ruleClass: 'floor', category: 'seo' },
	[RULE.seoMissingCanonical]: { ruleClass: 'drift', category: 'seo' },
	[RULE.seoRelativeCanonical]: { ruleClass: 'floor', category: 'seo' },
	[RULE.seoMissingLang]: { ruleClass: 'floor', category: 'seo' },
	[RULE.seoMissingViewport]: { ruleClass: 'floor', category: 'seo' },
	[RULE.seoMissingOpenGraph]: { ruleClass: 'drift', category: 'seo' },
	[RULE.seoBrokenJsonLd]: { ruleClass: 'floor', category: 'seo' },
	[RULE.seoImageWithoutAlt]: { ruleClass: 'floor', category: 'seo' },
	[RULE.numericColumnNotRightAligned]: { ruleClass: 'floor', category: 'layout' },
	[RULE.tableHeaderScrollsAway]: { ruleClass: 'drift', category: 'layout' },
	[RULE.dialogOverflowsViewport]: { ruleClass: 'floor', category: 'layout' },
	[RULE.targetBelowWcag]: { ruleClass: 'floor', category: 'layout' },
	// Вестибулярные расстройства — доступность, а не вкус.
	[RULE.motionWithoutReducedMotion]: { ruleClass: 'floor', category: 'motion' },
	[RULE.emojiAsIcon]: { ruleClass: 'drift', category: 'copy' },
};

/** Every id the catalogue can report. */
export const ALL_RULE_IDS: readonly RuleId[] = Object.keys(RULE_META) as RuleId[];

/**
 * Ids a project may still have written in its `design.md` for a rule that was renamed. `marketing-filler`
 * was a list of 23 words; `copy-slop` reads the page with the shared text-slop catalogue. `marketing-promise`
 * is VibeIDEA's old name for the same rule — the `.vibe` folder is shared between the products.
 */
const LEGACY_RULE_IDS: Readonly<Record<string, RuleId>> = {
	'marketing-filler': RULE.copySlop,
	'marketing-promise': RULE.copySlop,
};

/** The current id for an id read from a project's file. */
export function canonicalRuleId(id: string): string {
	return Object.hasOwn(LEGACY_RULE_IDS, id) ? LEGACY_RULE_IDS[id] : id;
}

/** Ids a project may declare deliberate; the floor is deliberately absent. */
export const ACCEPTABLE_RULE_IDS: readonly RuleId[] =
	ALL_RULE_IDS.filter(id => RULE_META[id].ruleClass === 'drift');

export const classOf = (rule: string): RuleClass | undefined =>
	(RULE_META as Record<string, RuleMeta | undefined>)[rule]?.ruleClass;
