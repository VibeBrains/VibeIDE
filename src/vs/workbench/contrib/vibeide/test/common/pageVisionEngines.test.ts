/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	BUILTIN_MODEL_FILES,
	BUILTIN_MODEL_REPOS,
	BUILTIN_MODEL_SIZE_MB,
	PAGE_VISION_MAX_TOKENS,
	PAGE_VISION_PROMPT,
	readBuiltinModel,
	readExternalEndpoint,
	readExternalModel,
	readPageEngine,
} from '../../common/pageVision/engines.js';

suite('pageVision/engines — кто читает страницу и с какими умолчаниями', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('незнакомые значения читаются как прежние умолчания', () => {
		assert.deepStrictEqual({
			пусто: readPageEngine(undefined),
			число: readPageEngine(42),
			чужое: readPageEngine('magic'),
			прежний: readPageEngine('tesseract'),
			своя: readPageEngine('builtin'),
			внешний: readPageEngine('external'),
		}, {
			пусто: 'tesseract',
			число: 'tesseract',
			чужое: 'tesseract',
			прежний: 'tesseract',
			своя: 'builtin',
			внешний: 'external',
		});
	});

	test('модель по умолчанию маленькая, большая — только явным выбором', () => {
		assert.deepStrictEqual({
			пусто: readBuiltinModel(undefined),
			чужое: readBuiltinModel('3b'),
			маленькая: readBuiltinModel('500m'),
			большая: readBuiltinModel('2b'),
		}, {
			пусто: '500m',
			чужое: '500m',
			маленькая: '500m',
			большая: '2b',
		});
	});

	test('адрес и модель внешнего движка: умолчания и хвостовой слэш', () => {
		assert.deepStrictEqual({
			адресПоУмолчанию: readExternalEndpoint(undefined),
			пустой: readExternalEndpoint('   '),
			соСлэшами: readExternalEndpoint(' http://127.0.0.1:1234/// '),
			неСтрока: readExternalEndpoint(7),
			модельПоУмолчанию: readExternalModel(undefined),
			пустаяМодель: readExternalModel(''),
			свояМодель: readExternalModel(' hf.co/mohammadamindhm/granite-docling-v2-2b-llama.cpp '),
		}, {
			адресПоУмолчанию: 'http://127.0.0.1:11434',
			пустой: 'http://127.0.0.1:11434',
			соСлэшами: 'http://127.0.0.1:1234',
			неСтрока: 'http://127.0.0.1:11434',
			модельПоУмолчанию: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp',
			пустаяМодель: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp',
			свояМодель: 'hf.co/mohammadamindhm/granite-docling-v2-2b-llama.cpp',
		});
	});

	test('таблицы констант: репозитории, файлы обеих моделей, объём, промпт', () => {
		assert.deepStrictEqual({
			репозитории: BUILTIN_MODEL_REPOS,
			размеры: BUILTIN_MODEL_SIZE_MB,
			промпт: PAGE_VISION_PROMPT,
			токенов: PAGE_VISION_MAX_TOKENS,
			файлы500: BUILTIN_MODEL_FILES['500m'],
			файлы2b: BUILTIN_MODEL_FILES['2b'],
		}, {
			репозитории: {
				'500m': 'ibm-granite/granite-docling-v2-500m-mlx',
				'2b': 'ibm-granite/granite-docling-v2-2b-mlx',
			},
			размеры: { '500m': 1100, '2b': 2800 },
			промпт: '<doclang>',
			токенов: 16384,
			файлы500: [
				'config.json',
				'model.safetensors',
				'tokenizer.json',
				'tokenizer_config.json',
				'processor_config.json',
				'chat_template.jinja',
				'generation_config.json',
				'model.sig',
				'mtp/config.json',
				'mtp/model.safetensors',
			],
			файлы2b: [
				'config.json',
				'model.safetensors',
				'tokenizer.json',
				'tokenizer_config.json',
				'processor_config.json',
				'chat_template.jinja',
				'generation_config.json',
				'model.sig',
			],
		});
	});
});
