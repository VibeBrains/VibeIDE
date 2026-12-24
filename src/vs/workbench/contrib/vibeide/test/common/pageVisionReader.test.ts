/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isModelPageEngine, choosePageRead, pageReadFailureNotice, ModelPageReadOutcome } from '../../common/pageVision/pageReader.js';
import { isPageVisionEngineSelected, readPageForOcr, setPageVisionReader } from '../../common/pageVision/pageVisionReader.js';
import { PageEngine } from '../../common/pageVision/engines.js';

/**
 * Выбор «чем читать страницу и что делать при ошибке» — чистый модуль и мост к нему.
 * Ни сети, ни движка: исход чтения подставляется, поэтому проверяется само правило.
 */

suite('pageVision: чем читать страницу и что делать при ошибке', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => setPageVisionReader(undefined));

	test('tesseract — как раньше: исход модели не смотрится, уведомлений нет', () => {
		assert.strictEqual(isModelPageEngine('tesseract'), false);
		assert.strictEqual(isModelPageEngine('builtin'), true);
		assert.strictEqual(isModelPageEngine('external'), true);
		assert.deepStrictEqual({
			успех: choosePageRead('tesseract', { ok: true, markdown: '# Текст' }, false),
			ошибка: choosePageRead('tesseract', { ok: false, error: 'нет связи' }, false),
			безИсхода: choosePageRead('tesseract', undefined, false),
		}, {
			успех: { source: 'tesseract' },
			ошибка: { source: 'tesseract' },
			безИсхода: { source: 'tesseract' },
		});
	});

	test('модель прочитала — её Markdown заменяет текст, уведомления нет', () => {
		for (const engine of ['builtin', 'external'] as const) {
			assert.deepStrictEqual(choosePageRead(engine, { ok: true, markdown: '| a | b |\n| --- | --- |\n| 1 | 2 |' }, false), {
				source: 'model',
				markdown: '| a | b |\n| --- | --- |\n| 1 | 2 |',
			});
		}
	});

	test('модель не ответила — откат на Tesseract и одно уведомление с причиной', () => {
		const error = 'Движок не запущен по адресу http://127.0.0.1:11434';
		const notice = 'Модель чтения страниц не ответила: Движок не запущен по адресу http://127.0.0.1:11434 — страницы прочитаны как раньше';
		assert.strictEqual(pageReadFailureNotice(error), notice);
		assert.deepStrictEqual(choosePageRead('external', { ok: false, error }, false), { source: 'tesseract', notification: notice });
		assert.deepStrictEqual(choosePageRead('builtin', { ok: false, error }, true), { source: 'tesseract' });
		// Пустая причина не оставляет уведомление без причины.
		assert.deepStrictEqual(choosePageRead('external', { ok: false, error: '  ' }, false), {
			source: 'tesseract',
			notification: 'Модель чтения страниц не ответила: движок не ответил — страницы прочитаны как раньше',
		});
	});

	test('мост: tesseract не зовёт модель вовсе', async () => {
		let calls = 0;
		setPageVisionReader({
			engine: () => 'tesseract',
			read: async () => { calls++; return { ok: true, markdown: 'не должен прийти' }; },
			notify: () => { /* не должен зваться */ },
		});
		assert.strictEqual(isPageVisionEngineSelected(), false);
		assert.strictEqual(await readPageForOcr(new Uint8Array([1, 2, 3])), undefined);
		assert.strictEqual(calls, 0);
	});

	test('мост: движок выбран — текст страницы приходит из модели', async () => {
		setPageVisionReader({
			engine: () => 'builtin',
			read: async () => ({ ok: true, markdown: '# Заголовок\n\n| a | b |\n| --- | --- |\n| 1 | 2 |' }),
			notify: () => { /* успех не уведомляет */ },
		});
		assert.strictEqual(isPageVisionEngineSelected(), true);
		assert.strictEqual(await readPageForOcr(new Uint8Array([1])), '# Заголовок\n\n| a | b |\n| --- | --- |\n| 1 | 2 |');
	});

	test('мост: первая ошибка уведомляет один раз, следующие страницы — молча, читает Tesseract', async () => {
		const notifications: string[] = [];
		let engine: PageEngine = 'external';
		setPageVisionReader({
			engine: () => engine,
			read: async (): Promise<ModelPageReadOutcome> => ({ ok: false, error: 'Движок не запущен по адресу http://127.0.0.1:11434' }),
			notify: message => notifications.push(message),
		});
		assert.strictEqual(await readPageForOcr(new Uint8Array([1])), undefined);
		assert.strictEqual(await readPageForOcr(new Uint8Array([2])), undefined);
		assert.strictEqual(await readPageForOcr(new Uint8Array([3])), undefined);
		assert.deepStrictEqual(notifications, [
			'Модель чтения страниц не ответила: Движок не запущен по адресу http://127.0.0.1:11434 — страницы прочитаны как раньше',
		]);
		// Переключение на прежний движок убирает модель из пути распознавания.
		engine = 'tesseract';
		assert.strictEqual(isPageVisionEngineSelected(), false);
		assert.strictEqual(await readPageForOcr(new Uint8Array([4])), undefined);
	});

	test('мост: исключение чтения — та же ошибка с откатом, не падение', async () => {
		const notifications: string[] = [];
		setPageVisionReader({
			engine: () => 'builtin',
			read: async () => { throw new Error('помощник завершился'); },
			notify: message => notifications.push(message),
		});
		assert.strictEqual(await readPageForOcr(new Uint8Array([1])), undefined);
		assert.deepStrictEqual(notifications, ['Модель чтения страниц не ответила: помощник завершился — страницы прочитаны как раньше']);
	});
});
