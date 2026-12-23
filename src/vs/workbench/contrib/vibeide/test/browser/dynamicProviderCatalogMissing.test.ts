/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildDynamicModelRows, DynamicModelRowsInput } from '../../browser/vibeDynamicProvidersService.js';
import { DynamicKeyValidation } from '../../common/remoteCatalogService.js';
import type { VibeideStatefulModelInfo } from '../../common/vibeideSettingsTypes.js';
import type { ModelOption } from '../../common/vibeideSettingsService.js';

/**
 * Подсветка мёртвых id: модель объявлена в `static` файла провайдера, но живой каталог `/v1/models`
 * её не вернул. Проверяем на мок-каталоге, без ключей и сети.
 */
suite('dynamic provider rows — файл против живого каталога', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const catalog: DynamicKeyValidation = {
		status: 'ok',
		models: [
			{ id: 'live-overridden', name: 'Live Catalog Name' },
			{ id: 'catalog-only', name: 'Catalog Only' },
		],
	};
	const fileStatic = [
		{ id: 'live-overridden', name: 'Live Override' },
		{ id: 'dead-id', name: 'Dead Model' },
		{ id: 'off-id', name: 'Off Model', active: false },
	];
	const base: DynamicModelRowsInput = {
		providerId: 'mock-provider',
		label: 'Mock',
		offer: 'catalog',
		staticModels: fileStatic,
		catalog: catalog.models,
		ownModels: [],
		hiddenByModel: undefined,
	};
	const modelRow = (m: VibeideStatefulModelInfo) =>
		`${m.modelName} | ${m.type} | ${m.isHidden ? 'скрыта' : 'видна'} | ${m.fileNote ?? '—'} | ${m.catalogMissing ? 'нет в каталоге' : '—'}`;
	const optionRow = (o: ModelOption) =>
		`${o.selection.modelName} | ${o.name} | ${o.fileNote ?? '—'} | ${o.catalogMissing ? 'нет в каталоге' : '—'}`;

	test('id файла, которого нет в живом каталоге, помечен предупреждением', () => {
		const rows = buildDynamicModelRows(base);
		assert.deepStrictEqual(rows.models.map(modelRow), [
			'live-overridden | autodetected | видна | override | —',
			'catalog-only | autodetected | скрыта | — | —',
			'dead-id | autodetected | видна | manual | нет в каталоге',
		]);
		assert.deepStrictEqual(rows.options.map(optionRow), [
			'live-overridden | Live Override (Mock) | override | —',
			'dead-id | Dead Model (Mock) | manual | нет в каталоге',
		]);
	});

	test('без ответа каталога (static-only) предупреждения нет', () => {
		const rows = buildDynamicModelRows({ ...base, offer: 'static', catalog: undefined });
		assert.deepStrictEqual(rows.models.map(modelRow), [
			'live-overridden | autodetected | видна | manual | —',
			'dead-id | autodetected | видна | manual | —',
		]);
		assert.deepStrictEqual(rows.options.map(optionRow), [
			'live-overridden | Live Override (Mock) | manual | —',
			'dead-id | Dead Model (Mock) | manual | —',
		]);
	});

	test('пустой ответ каталога — откат к static без предупреждения', () => {
		const rows = buildDynamicModelRows({ ...base, catalog: [] });
		assert.deepStrictEqual(rows.models.map(modelRow), [
			'live-overridden | autodetected | видна | manual | —',
			'dead-id | autodetected | видна | manual | —',
		]);
	});

	test('выбор пользователя прячет мёртвый id, но пометка остаётся; каталожную можно показать', () => {
		const rows = buildDynamicModelRows({
			...base,
			hiddenByModel: { 'dead-id': true, 'catalog-only': false },
		});
		assert.deepStrictEqual(rows.models.map(modelRow), [
			'live-overridden | autodetected | видна | override | —',
			'catalog-only | autodetected | видна | — | —',
			'dead-id | autodetected | скрыта | manual | нет в каталоге',
		]);
		assert.deepStrictEqual(rows.options.map(optionRow), [
			'live-overridden | Live Override (Mock) | override | —',
			'catalog-only | Catalog Only (Mock) | — | —',
		]);
	});

	test('своя модель из карточки не получает пометку каталога', () => {
		const rows = buildDynamicModelRows({ ...base, ownModels: ['dead-id', 'my-own'] });
		assert.deepStrictEqual(rows.models.map(modelRow), [
			'live-overridden | autodetected | видна | override | —',
			'catalog-only | autodetected | скрыта | — | —',
			'dead-id | autodetected | видна | manual | нет в каталоге',
			'my-own | custom | видна | — | —',
		]);
		assert.strictEqual(rows.options.at(-1)?.selection.modelName, 'my-own');
		assert.strictEqual(rows.options.at(-1)?.catalogMissing, undefined);
	});
});
