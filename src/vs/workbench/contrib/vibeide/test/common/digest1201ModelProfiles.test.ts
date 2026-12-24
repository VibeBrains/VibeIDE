/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { getModelCapabilities } from '../../common/modelCapabilities.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

/**
 * DIGEST-1201, часть B: профили и цены моделей из сводок 07–23.12.2026.
 * Числа взяты из сводок (вендорские страницы не открывались); живьём не проверялось.
 */
suite('DIGEST-1201 model profiles — новые модели, цены и локальные профили', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const caps = (provider: string, model: string) => getModelCapabilities(provider, model, undefined);
	const effort = (provider: string, model: string) => {
		const rc = caps(provider, model).reasoningCapabilities;
		return rc ? rc.reasoningSlider : undefined;
	};

	test('Muse Ember 1.1: $0.07/$0.35 и кэш $0.002 с 15.12.2026, окно 1M и зрение', () => {
		const card = (provider: string, model: string) => {
			const c = caps(provider, model);
			return { recognized: c.recognizedModelName, cost: c.cost, window: c.contextWindow, vision: c.supportsVision, reasoning: c.reasoningCapabilities };
		};
		const expected = { recognized: 'museEmber', cost: { input: 0.07, output: 0.35, cache_read: 0.002 }, window: 1_000_000, vision: true, reasoning: false };
		assert.deepStrictEqual(
			[card('openRouter', 'meta/muse-ember-1.1'), card('openAICompatible', 'muse-ember-1.0')],
			[expected, expected],
		);
	});

	/**
	 * Claude Opus 5.6 и Sonnet 5.6 (21.12.2026): цены прежние, данные о кэше сводка не называет — полей кэша нет.
	 * Уровни Medium/High/Max; окна и запас вывода — как у 5.5, потому что сводка их не пересматривает.
	 */
	/** Таблица ищется без учёта регистра, а запись из неё бралась по исходному написанию — `minimax-m4` оставался без цены. */
	test('MiniMax-M4 в другом регистре: та же запись таблицы и та же цена', () => {
		const lower = caps('minimax', 'minimax-m4');
		const exact = caps('minimax', 'MiniMax-M4');
		assert.deepStrictEqual(
			[lower.cost, lower.recognizedModelName, lower.contextWindow, lower.isUnrecognizedModel],
			[exact.cost, 'MiniMax-M4', exact.contextWindow, false],
		);
	});

	test('Claude Opus 5.6 и Sonnet 5.6: id, цена, уровни Medium/High/Max, окно 1M, без выдуманного кэша', () => {
		const card = (provider: string, model: string) => {
			const c = caps(provider, model);
			const rc = c.reasoningCapabilities;
			return {
				recognized: c.recognizedModelName,
				cost: c.cost,
				window: c.contextWindow,
				reserve: c.reservedOutputTokenSpace,
				tools: c.specialToolFormat,
				levels: rc ? rc.reasoningSlider : undefined,
				canTurnOff: rc ? rc.canTurnOffReasoning : undefined,
			};
		};
		assert.deepStrictEqual(
			[card('anthropic', 'claude-opus-5-6'), card('openRouter', 'claude-opus-5-6-20261221'), card('anthropic', 'claude-sonnet-5-6'), card('openRouter', 'anthropic/claude-sonnet-5-6')],
			[
				{ recognized: 'claude-opus-5-6', cost: { input: 4, output: 20 }, window: 1_000_000, reserve: 64_000, tools: 'anthropic-style', levels: { type: 'effort_slider', values: ['medium', 'high', 'max'], default: 'high' }, canTurnOff: false },
				{ recognized: 'claude-opus-5-6', cost: { input: 4, output: 20 }, window: 1_000_000, reserve: 64_000, tools: 'anthropic-style', levels: { type: 'effort_slider', values: ['medium', 'high', 'max'], default: 'high' }, canTurnOff: false },
				{ recognized: 'claude-sonnet-5-6', cost: { input: 2, output: 10 }, window: 1_000_000, reserve: 128_000, tools: 'anthropic-style', levels: { type: 'effort_slider', values: ['medium', 'high', 'max'], default: 'high' }, canTurnOff: true },
				{ recognized: 'claude-sonnet-5-6', cost: { input: 2, output: 10 }, window: 1_000_000, reserve: 128_000, tools: 'anthropic-style', levels: { type: 'effort_slider', values: ['medium', 'high', 'max'], default: 'high' }, canTurnOff: true },
			],
		);
	});

	/**
	 * Kimi K3.2 Flash: своя ветка до kimi-k3, иначе id получал цену K3.
	 * Уровни low/high без max (переусердствование на max), окно 1M, image+video, границы каталога сужены.
	 */
	test('Kimi K3.2 Flash: $0.30/$1.20, кэш $0.006, запись $0.30/$0.60, low/high без max, окно 1M', () => {
		const card = (provider: string, model: string) => {
			const c = caps(provider, model);
			return {
				recognized: c.recognizedModelName,
				cost: c.cost,
				window: c.contextWindow,
				vision: c.supportsVision,
				levels: effort(provider, model),
				directoryChars: c.maxPromptDirectoryChars,
			};
		};
		const expected = {
			recognized: 'kimiK3.2Flash',
			cost: { input: 0.30, output: 1.20, cache_read: 0.006, cache_write: 0.30, cache_write_1h: 0.60 },
			window: 1_048_576,
			vision: true,
			levels: { type: 'effort_slider', values: ['low', 'high'], default: 'high' },
			directoryChars: 4_000,
		};
		assert.deepStrictEqual(
			[card('openAICompatible', 'k3.2-flash'), card('openAICompatible', 'kimi-k3.2-flash'), card('openRouter', 'moonshotai/k3.2-flash')],
			[expected, expected, expected],
		);
	});

	test('Mistral 5 Flash и Nano: окна 1M, цены, зрение, уровни Nano; в локальный профиль не попали', () => {
		const flash = caps('mistral', 'mistral-5-flash');
		const flashAlias = caps('mistral', 'mistral-5-flash-2412');
		const nano = caps('mistral', 'mistral-5-nano');
		assert.deepStrictEqual(
			[
				[flash.recognizedModelName, flash.contextWindow, flash.reservedOutputTokenSpace, flash.supportsVision, flash.cost, flash.reasoningCapabilities],
				[flashAlias.recognizedModelName, flashAlias.cost],
				[nano.recognizedModelName, nano.contextWindow, nano.supportsVision, nano.cost, effort('mistral', 'mistral-5-nano')],
			],
			[
				['mistral-5-flash', 1_000_000, 256_000, true, { input: 0.21, output: 0.60, cache_read: 0.025 }, false],
				['mistral-5-flash', { input: 0.21, output: 0.60, cache_read: 0.025 }],
				['mistral-5-nano', 1_000_000, true, { input: 0.105, output: 0.30, cache_read: 0.0125 }, { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'high' }],
			],
		);
		// В Ollama идентификатор Mistral 5 не получает облачный профиль: локально его не рекомендуют (одна H100/H200)
		assert.notStrictEqual(caps('ollama', 'mistral-5-nano').recognizedModelName, 'mistral-5-nano');
	});

	/**
	 * Qwen4-35B-A3B и MiniCPM5-15B-A2.5B локально: нулевая цена, своё окно и зрение, а не облачный qwen4Max.
	 */
	test('Qwen4-35B-A3B и MiniCPM5-15B-A2.5B: локальные профили Ollama/vLLM/LM Studio, не облачная цена', () => {
		const qwen = (provider: string, model: string) => {
			const c = caps(provider, model);
			return { recognized: c.recognizedModelName, cost: c.cost, window: c.contextWindow, vision: c.supportsVision, tools: c.specialToolFormat, reasoning: !!c.reasoningCapabilities };
		};
		const mini = (provider: string, model: string) => {
			const c = caps(provider, model);
			return { recognized: c.recognizedModelName, cost: c.cost, window: c.contextWindow, vision: c.supportsVision, tools: c.specialToolFormat, reasoning: c.reasoningCapabilities };
		};
		const qwenExpected = { recognized: 'qwen4-35b-a3b', cost: { input: 0, output: 0 }, window: 1_048_576, vision: true, tools: 'openai-style', reasoning: true };
		const miniExpected = { recognized: 'minicpm5-15b-a2.5b', cost: { input: 0, output: 0 }, window: 524_288, vision: undefined, tools: 'openai-style', reasoning: false };
		assert.deepStrictEqual(
			[
				qwen('ollama', 'qwen4-35b-a3b'),
				qwen('vLLM', 'Qwen/Qwen4-35B-A3B'),
				qwen('lmStudio', 'hf.co/Qwen/Qwen4-35B-A3B-GGUF:Q4_K_M'),
				mini('ollama', 'minicpm5-15b-a2.5b'),
				mini('vLLM', 'openbmb/MiniCPM5-15B-A2.5B'),
				mini('lmStudio', 'hf.co/openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M'),
			],
			[qwenExpected, qwenExpected, qwenExpected, miniExpected, miniExpected, miniExpected],
		);
		// Облачный Qwen4 остаётся qwen4Max со своей ценой
		const cloud = caps('openAICompatible', 'qwen4-max');
		assert.deepStrictEqual([cloud.recognizedModelName, cloud.cost.input, cloud.cost.output], ['qwen4Max', 1.5, 4.5]);
	});
});
