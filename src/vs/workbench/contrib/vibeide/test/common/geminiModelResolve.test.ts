/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { geminiModelOptions, getModelCapabilities, getReservedOutputTokenSpace } from '../../common/modelCapabilities.js';
import { deprecationStatus, retiredForAutoPick } from '../../common/modelDeprecation.js';
import { deprecationShortLabel } from '../../common/modelDeprecationText.js';
import { effectiveCost } from '../../common/modelPriceSchedule.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

/**
 * Regression suite for the 2026-07-25 mispricing: every `gemini-3.x` id used to fall through the
 * catch-all `includes('gemini-3')` branch onto the PRO profile, and the fallback then overwrote the
 * price with a hardcoded zero — so the estimator printed $0.00 and cost routing treated the model
 * as free. Two independent defects, both covered below.
 */
suite('Gemini — model resolution, pricing and thinking levels', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const caps = (provider: 'gemini' | 'openRouter' | 'ollama', model: string) =>
		getModelCapabilities(provider, model, undefined);

	const shape = (provider: 'gemini' | 'openRouter' | 'ollama', model: string) => {
		const c = caps(provider, model);
		const slider = c.reasoningCapabilities ? c.reasoningCapabilities.reasoningSlider : undefined;
		return {
			recognized: c.recognizedModelName,
			cost: c.cost,
			effort: slider?.type === 'effort_slider' ? { values: slider.values, default: slider.default } : slider?.type,
		};
	};

	/**
	 * Flash carries the INTRODUCTORY rate — $0.75 / $3.75 until 01.01.2027 — because that is what the
	 * vendor bills today. The profile used to hold the 2027 number alone, which doubled every estimate
	 * a user saw through all of 2026; the schedule now swaps it over on the date.
	 */
	const flashCost = { input: 0.75, output: 3.75, cache_read: 0.075 };

	const flashLiteCost = { input: 0.30, output: 2.50, cache_read: 0.03 };
	const flashLevels = { values: ['minimal', 'low', 'medium', 'high'], default: 'medium' };
	const flashLiteLevels = { values: ['minimal', 'low', 'medium', 'high'], default: 'minimal' };
	// Pro has no 'minimal' level and defaults to 'high'; above 200K of prompt the whole request is billed at the higher rate
	const proShape = { recognized: 'gemini-3.1-pro-preview', cost: { input: 2.00, output: 12.00, cache_read: 0.20, long_context: { over_input_tokens: 200_000, input: 2, cache: 2, output: 1.5 } }, effort: { values: ['low', 'medium', 'high'], default: 'high' } };

	/** The vendor's current lineup, checked against ai.google.dev (models, pricing, deprecations) on 30.09.2026 */
	test('exact 3.x profiles carry vendor pricing and their own thinking levels', () => {
		assert.deepStrictEqual(
			[
				shape('gemini', 'gemini-3.8-flash'),
				shape('gemini', 'gemini-3.7-flash'),
				shape('gemini', 'gemini-3.6-flash'),
				shape('gemini', 'gemini-3.5-flash'),
				shape('gemini', 'gemini-3.5-flash-lite'),
				shape('gemini', 'gemini-3.1-flash-lite'),
				shape('gemini', 'gemini-3.1-pro-preview'),
			],
			[
				{ recognized: 'gemini-3.8-flash', cost: flashCost, effort: flashLevels },
				{ recognized: 'gemini-3.7-flash', cost: flashCost, effort: flashLevels },
				{ recognized: 'gemini-3.6-flash', cost: flashCost, effort: flashLevels },
				{ recognized: 'gemini-3.5-flash', cost: { input: 1.50, output: 9.00, cache_read: 0.15 }, effort: flashLevels },
				{ recognized: 'gemini-3.5-flash-lite', cost: flashLiteCost, effort: flashLiteLevels },
				{ recognized: 'gemini-3.1-flash-lite', cost: { input: 0.25, output: 1.50, cache_read: 0.025 }, effort: flashLiteLevels },
				proShape,
			],
		);
	});

	/**
	 * An id without its own row resolves by family on the direct provider too: there it used to get no profile at all,
	 * priced at zero. Retired ids land on the replacement the vendor names
	 */
	test('unknown and retired ids resolve by family, not onto Pro, and keep a non-zero price', () => {
		assert.deepStrictEqual(
			[
				shape('openRouter', 'google/gemini-3.5-flash-lite'),
				shape('openRouter', 'google/gemini-3.9-flash'),      // a Flash that does not exist yet
				shape('gemini', 'gemini-3.9-flash'),
				shape('openRouter', 'gemini-3.1-pro-preview'),
				shape('gemini', 'gemini-3-pro-preview'),             // retired 09.03.2026, the vendor names 3.1 Pro
				shape('gemini', 'gemini-2.5-flash-preview-04-17'),   // a retired 2.5 preview lands on the served 2.5 Flash
				shape('gemini', 'gemini-2.0-flash'),                 // retired 01.06.2026, the vendor names 3.6 Flash
			].map(({ recognized }) => recognized),
			[
				'gemini-3.5-flash-lite',
				'gemini-3.6-flash',
				'gemini-3.6-flash',
				'gemini-3.1-pro-preview',
				'gemini-3.1-pro-preview',
				'gemini-2.5-flash',
				'gemini-3.6-flash',
			],
		);
		assert.deepStrictEqual(shape('openRouter', 'google/gemini-3.1-pro-preview'), proShape);
	});

	/**
	 * Gemini 4 Argon (ai.google.dev: models/gemini-4-argon, pricing, thinking — 21.10.2026): цена плоская, вводная до 30.11.2026
	 * включительно и вдвое выше с 01.12.2026; мышление low / medium / high по умолчанию medium, выключить нельзя
	 * До появления профиля любой `gemini-4-…` получал ветку Flash третьего поколения: чужую цену и уровень minimal, которого у Argon нет
	 */
	test('Gemini 4 Argon: своя цена, свои уровни мышления, окно 1M, а не профиль Flash третьего поколения', () => {
		const argonLevels = { values: ['low', 'medium', 'high'], default: 'medium' };
		const c = caps('gemini', 'gemini-4-argon');
		assert.deepStrictEqual(
			{
				direct: shape('gemini', 'gemini-4-argon').recognized,
				effort: shape('gemini', 'gemini-4-argon').effort,
				viaRouter: shape('openRouter', 'google/gemini-4-argon').recognized,
				futureId: shape('gemini', 'gemini-4-argon-2').recognized,
				window: c.contextWindow,
				canTurnOff: c.reasoningCapabilities ? c.reasoningCapabilities.canTurnOffReasoning : undefined,
				reserved: getReservedOutputTokenSpace('gemini', 'gemini-4-argon', { isReasoningEnabled: true, overridesOfModel: undefined }),
			},
			{
				direct: 'gemini-4-argon',
				effort: argonLevels,
				viaRouter: 'gemini-4-argon',
				futureId: 'gemini-4-argon',
				window: 1_048_576,
				canTurnOff: false,
				reserved: 65_536,
			},
		);
	});

	/**
	 * Argon снят 15.12.2026 и с 12.01.2027 получает запись кэша 1.25× входа (по сводке 12.12.2026, 15.12.2026, 23.12.2026).
	 * Время передаётся параметром: тест не зависит от того, в какой день он запущен
	 */
	test('Gemini 4 Argon: цена $4/$20, с 12.01.2027 запись кэша 1.25× входа, с 15.12.2026 снят с заменой на Carbon', () => {
		const argon = geminiModelOptions['gemini-4-argon'];
		// Литеральные типы `as const` расширены: цена до и цена после — разные литералы одного вида
		const priceAt = (instant: string) => effectiveCost<{ input: number; output: number; cache_read: number; cache_write?: number }>(argon.cost, argon.costSchedule.validUntil, argon.costSchedule.after, Date.parse(instant));
		assert.deepStrictEqual(
			[priceAt('2026-12-23T12:00:00Z'), priceAt('2027-01-11T23:59:59Z'), priceAt('2027-01-12T00:00:00Z')],
			[
				{ input: 4.00, output: 20.00, cache_read: 0.20 },
				{ input: 4.00, output: 20.00, cache_read: 0.20 },
				{ input: 4.00, output: 20.00, cache_read: 0.20, cache_write: 5.00 },
			],
		);
		assert.deepStrictEqual(
			[deprecationStatus(argon.deprecation, Date.parse('2026-12-14T00:00:00Z')), deprecationStatus(argon.deprecation, Date.parse('2026-12-16T00:00:00Z'))],
			[
				{ severity: 'soon', daysLeft: 1, replacedBy: 'gemini-4-carbon', note: 'с 15.12.2026 запросы обслуживает Gemini 4 Carbon (по сводке 15.12.2026)' },
				{ severity: 'retired', daysLeft: -1, replacedBy: 'gemini-4-carbon', note: 'с 15.12.2026 запросы обслуживает Gemini 4 Carbon (по сводке 15.12.2026)' },
			],
		);
		assert.strictEqual(retiredForAutoPick(caps('gemini', 'gemini-4-argon'), Date.parse('2026-12-23T00:00:00Z')), true);
	});

	/**
	 * Flash 3.7 и 3.5 вендор снял с выбора 08.10.2026 (ai.google.dev: deprecations, changelog, сверено 22.10.2026)
	 * Адрес не выключен, запросы сами уходят на замену, даты выключения нет — поэтому отметка «снимается» без даты и с заменой
	 * 2.5 Pro получил замену 3.8 Flash без даты, 2.5 Flash вендор объявлением не снимал, 3.6 и 3.8 — действующие
	 */
	test('Flash 3.7 и 3.5: отметка «снимается» с заменой и без даты, автовыбор их не исключает; у 2.5 Pro замена 3.8 Flash', () => {
		const statusOf = (model: string) => deprecationStatus(caps('gemini', model).deprecation, Date.parse('2026-10-22T00:00:00Z'));
		assert.deepStrictEqual(
			['gemini-3.7-flash', 'gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.5-pro'].map(statusOf),
			[
				{ severity: 'announced', replacedBy: 'gemini-3.8-flash', note: undefined },
				{ severity: 'announced', replacedBy: 'gemini-3.6-flash', note: undefined },
				undefined,
				undefined,
				undefined,
				{ severity: 'announced', replacedBy: 'gemini-3.8-flash', note: 'вендор направляет запросы 2.5 Pro на 3.8 Flash' },
			],
		);
		assert.strictEqual(retiredForAutoPick(caps('gemini', 'gemini-3.7-flash'), Date.parse('2026-10-22T00:00:00Z')), false);
		assert.strictEqual(deprecationShortLabel(statusOf('gemini-2.5-pro')!, undefined), 'снимается вендором');
	});

	test('every paid Gemini profile has a non-zero price', () => {
		// Widened to `number` on purpose: `as const` gives literal price types, and the compiler would
		// otherwise reject the comparison as "no overlap" today — leaving no guard for the profile
		// someone adds tomorrow with a price still to be filled in.
		const zeroPriced = Object.entries<{ cost: { input: number; output: number } }>(geminiModelOptions)
			.filter(([id]) => !id.includes('-exp-')) // experimental ids are free-tier only and never appear on the paid pricing page
			.filter(([, opts]) => opts.cost.input === 0 || opts.cost.output === 0)
			.map(([id]) => id);
		assert.deepStrictEqual(zeroPriced, []);
	});

	test('output space stays reserved once thinking is on', () => {
		// Thinking is always enabled on 3.x, and `getReservedOutputTokenSpace` switches to
		// `reasoningReservedOutputTokenSpace` in that state — an unset field would silently reserve
		// nothing (the caller does `|| 0`) and the context budget would think the whole window is free.
		const reserved = (model: string) =>
			getReservedOutputTokenSpace('gemini', model, { isReasoningEnabled: true, overridesOfModel: undefined });
		assert.deepStrictEqual(
			[reserved('gemini-3.8-flash'), reserved('gemini-3.6-flash'), reserved('gemini-3.5-flash-lite'), reserved('gemini-3.1-pro-preview')],
			[65_536, 65_536, 65_536, 65_536],
		);
	});

	test('GLM, Kimi and MiniMax resolve to priced profiles, not to the free-looking default', () => {
		// Each of these used to land on a zero price — GLM and Kimi had no resolver branch at all,
		// MiniMax carried `cost: {0,0}` under a comment claiming cost was unused for routing. It is
		// used: `modelRouter` scores `costPerM === 0` as a free model and prefers it.
		const priceOf = (model: string) => {
			const c = caps('openRouter', model).cost;
			return [c.input > 0, c.output > 0];
		};
		assert.deepStrictEqual(
			[priceOf('z-ai/glm-5'), priceOf('z-ai/glm-4.7'), priceOf('moonshotai/kimi-k2.5'), priceOf('minimax/minimax-m2.5')],
			[[true, true], [true, true], [true, true], [true, true]],
		);
	});

	test('local providers stay free — a recognized cloud sibling must not lend its price', () => {
		assert.deepStrictEqual(
			[caps('ollama', 'deepseek-r1').cost, caps('ollama', 'qwen2.5-coder:1.5b').cost],
			[{ input: 0, output: 0 }, { input: 0, output: 0 }],
		);
	});

	/**
	 * Helium (GA 18.12.2026) и Carbon: у обоих своя цена и запас вывода; с 12.01.2027 запись кэша 1.25× входа.
	 * Helium — пять уровней мышления с умолчанием high, Carbon — три уровня с medium.
	 */
	test('Gemini Helium и Carbon: цены, окна, уровни и будущая запись кэша', () => {
		const helium = caps('gemini', 'gemini-helium');
		const carbon = caps('gemini', 'gemini-4-carbon');
		assert.deepStrictEqual(
			[
				shape('gemini', 'gemini-helium'),
				shape('openRouter', 'google/gemini-helium'),
				shape('gemini', 'gemini-4-carbon'),
				shape('gemini', 'gemini-4-unknown'),
				helium.contextWindow,
				carbon.contextWindow,
			],
			[
				{ recognized: 'gemini-helium', cost: { input: 1.50, output: 7.50 }, effort: { values: ['minimal', 'low', 'medium', 'high', 'xhigh'], default: 'high' } },
				{ recognized: 'gemini-helium', cost: { input: 1.50, output: 7.50 }, effort: { values: ['minimal', 'low', 'medium', 'high', 'xhigh'], default: 'high' } },
				{ recognized: 'gemini-4-carbon', cost: { input: 4.00, output: 20.00 }, effort: { values: ['low', 'medium', 'high'], default: 'medium' } },
				{ recognized: 'gemini-4-carbon', cost: { input: 4.00, output: 20.00 }, effort: { values: ['low', 'medium', 'high'], default: 'medium' } },
				1_048_576,
				1_048_576,
			],
		);
		const priceAt = (id: 'gemini-helium' | 'gemini-4-carbon', instant: string) => {
			const p = geminiModelOptions[id] as { cost: { input: number; output: number; cache_write?: number }; costSchedule: { validUntil: string; after: { input: number; output: number; cache_write?: number } } };
			return effectiveCost(p.cost, p.costSchedule.validUntil, p.costSchedule.after, Date.parse(instant));
		};
		assert.deepStrictEqual(
			[
				priceAt('gemini-helium', '2027-01-11T23:59:59Z'),
				priceAt('gemini-helium', '2027-01-12T00:00:00Z'),
				priceAt('gemini-4-carbon', '2027-01-11T23:59:59Z'),
				priceAt('gemini-4-carbon', '2027-01-12T00:00:00Z'),
			],
			[
				{ input: 1.50, output: 7.50 },
				{ input: 1.50, output: 7.50, cache_write: 1.875 },
				{ input: 4.00, output: 20.00 },
				{ input: 4.00, output: 20.00, cache_write: 5.00 },
			],
		);
	});
});
