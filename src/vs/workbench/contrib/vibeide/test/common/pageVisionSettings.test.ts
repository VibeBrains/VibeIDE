/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { readBuiltinModel, readExternalEndpoint, readExternalModel, readPageEngine } from '../../common/pageVision/engines.js';
import { BUILTIN_MODEL_KEY, EXTERNAL_ENDPOINT_KEY, EXTERNAL_MODEL_KEY, EXTERNAL_MODEL_KIND_KEY, PAGE_ENGINE_KEY, PAGE_VISION_SETTING_DEFAULTS, readExternalModelKind } from '../../common/pageVision/pageVisionSettings.js';
import '../../common/pageVision/pageVisionConfiguration.js';

/**
 * Схема настроек «Чтение сканов»: умолчания должны быть прежними (Tesseract и малая модель),
 * иначе после обновления сканы внезапно начнут читаться иначе, а в фоне потянется 2,8 ГБ.
 */

suite('pageVision: настройки чтения сканов — умолчания и подписи', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const properties = () => Registry.as<IConfigurationRegistry>(Extensions.Configuration).getConfigurationProperties();

	test('умолчания: как раньше, малая модель 500M, Ollama на localhost', () => {
		const props = properties();
		assert.deepStrictEqual({
			engine: props[PAGE_ENGINE_KEY]?.default,
			builtinModel: props[BUILTIN_MODEL_KEY]?.default,
			endpoint: props[EXTERNAL_ENDPOINT_KEY]?.default,
			externalModel: props[EXTERNAL_MODEL_KEY]?.default,
			modelKind: props[EXTERNAL_MODEL_KIND_KEY]?.default,
		}, {
			engine: 'tesseract',
			builtinModel: '500m',
			endpoint: 'http://127.0.0.1:11434',
			externalModel: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp',
			modelKind: 'ollama',
		});
		assert.deepStrictEqual(PAGE_VISION_SETTING_DEFAULTS, {
			pageEngine: 'tesseract',
			builtinModel: '500m',
			externalEndpoint: 'http://127.0.0.1:11434',
			externalModel: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp',
			externalModelKind: 'ollama',
		});
		// Читатели тех же значений дают то же самое: окно, канал и настройки не расходятся.
		assert.strictEqual(readPageEngine(undefined), 'tesseract');
		assert.strictEqual(readBuiltinModel(undefined), '500m');
		assert.strictEqual(readBuiltinModel('2b'), '2b');
		assert.strictEqual(readExternalEndpoint(undefined), 'http://127.0.0.1:11434');
		assert.strictEqual(readExternalModel(undefined), 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp');
		assert.strictEqual(readExternalModelKind(undefined), 'ollama');
		assert.strictEqual(readExternalModelKind('openai'), 'openai');
		assert.strictEqual(readExternalModelKind('чужое'), 'ollama');
	});

	test('перечисления и подписи на русском: что выбирает человек, вес, быстрее или медленнее', () => {
		const props = properties();
		const engine = props[PAGE_ENGINE_KEY];
		const model = props[BUILTIN_MODEL_KEY];
		const kind = props[EXTERNAL_MODEL_KIND_KEY];
		assert.deepStrictEqual(engine?.enum, ['tesseract', 'builtin', 'external']);
		assert.deepStrictEqual(model?.enum, ['500m', '2b']);
		assert.deepStrictEqual(kind?.enum, ['ollama', 'openai']);
		const descriptions = [
			engine?.description,
			...(engine?.enumDescriptions ?? []),
			model?.description,
			...(model?.enumDescriptions ?? []),
			props[EXTERNAL_ENDPOINT_KEY]?.description,
			props[EXTERNAL_MODEL_KEY]?.description,
			kind?.description,
			...(kind?.enumDescriptions ?? []),
		];
		for (const text of descriptions) {
			assert.strictEqual(typeof text, 'string');
			assert.ok(/[а-яё]/i.test(text as string), `подпись должна быть на русском: ${String(text)}`);
		}
		const modelDescriptions = (model?.enumDescriptions ?? []).join('\n');
		assert.ok(modelDescriptions.includes('1,1 ГБ'), 'малая модель называет свой вес');
		assert.ok(modelDescriptions.includes('2,8 ГБ'), 'большая модель называет свой вес');
		assert.ok(/быстрее/i.test(modelDescriptions), 'малая модель помечена как более быстрая');
		assert.ok(/медленнее/i.test(modelDescriptions), 'большая модель помечена как более медленная');
	});
});
