/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the LICENSE.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { buildSpendReport, hasPricedEntries, SpendReportData } from '../../common/spendReport.js';
import { SpendEntry, SpendTotals, totalsOf } from '../../common/spendLedger.js';
import { ProblemReport } from '../../common/problemReports.js';

const entry = (over: Partial<SpendEntry>): SpendEntry => ({
	day: '2026-12-20', providerId: 'ollama', modelId: 'qwen3:8b', requests: 3, inputTokens: 1000, outputTokens: 200, cachedInputTokens: 0, costUsd: undefined, ...over,
});

const priced = entry({ providerId: 'anthropic', modelId: 'claude-sonnet-4-6', costUsd: 0.0123 });

const totals = (entries: SpendEntry[]): SpendTotals => totalsOf(entries);

/** Разделитель тысяч в русском формате — неразрывный пробел; для сравнения все пробелы одинаковые */
const report = (over: Partial<SpendReportData> = {}): string => buildSpendReport({
	ledgerWindow: [], windowTotals: [totals([]), totals([]), totals([])], dayWindow: [],
	keys: [{ title: 'Ollama', providerId: 'ollama', totals: totals([entry({})]) }],
	perKey: [], anomalies: [], perModel: [], toolTokensProduced: 0, toolTokensCarried: 0, topTools: [],
	feedbackTallies: [], problemReports: [], harnessMetricsLines: ['вывод: 0'],
	...over,
}).replace(/\s/g, ' ');

suite('spendReport', () => {

	test('hasPricedEntries: без цены — false, с ценой — true', () => {
		assert.strictEqual(hasPricedEntries([entry({})]), false);
		assert.strictEqual(hasPricedEntries([]), false);
		assert.strictEqual(hasPricedEntries([entry({}), priced]), true);
	});

	test('только локальные модели: денег в отчёте нет, токены остались', () => {
		const local = entry({});
		const text = report({ ledgerWindow: [local], perModel: [{ providerId: 'ollama', modelId: 'qwen3:8b', totals: totals([local]) }], dayWindow: [local] });
		assert.ok(!text.includes('$'), 'ни одной суммы');
		assert.ok(!text.includes('неизвестно'), 'ни одного «неизвестно»');
		assert.ok(!text.includes('Стоимость'), 'ни одной колонки стоимости');
		assert.ok(!text.includes('Расход за 30 дней'));
		assert.ok(text.includes('| Ollama | `ollama` | 3 |'), 'ключи с числом запросов');
		assert.ok(text.includes('| ollama | qwen3:8b | 3 | 1 000 | 200 |'), 'по моделям: запросы и токены');
		assert.ok(text.includes('## Замеры харнеса'), 'замеры на месте');
		assert.ok(text.includes('стоимость в отчёте не показывается'), 'сказано, почему');
	});

	test('есть хоть одна платная модель: отчёт полный, у бесценной — «неизвестно»', () => {
		const local = entry({});
		const both = [local, priced];
		const text = report({ ledgerWindow: both, windowTotals: [totals(both), totals(both), totals(both)], dayWindow: both, keys: [{ title: 'Ollama', providerId: 'ollama', totals: totals(both) }], perModel: [{ providerId: 'ollama', modelId: 'qwen3:8b', totals: totals([local]) }] });
		assert.ok(text.includes('| Период | Стоимость | Запросов'));
		assert.ok(text.includes('| Ollama | `ollama` | $0.01 + неизвестно | 6 |'));
		assert.ok(text.includes('| Провайдер | Модель | Стоимость | Запросов'));
		assert.ok(text.includes('Там, где цена модели неизвестна'));
	});

	test('сообщения о проблемах: пусто — заглушка, есть — таблица, новые сверху, прямая черта экранирована', () => {
		const empty = report();
		assert.ok(empty.includes('## Сообщения о проблемах'));
		assert.ok(empty.includes('Пока пусто'));
		const reports: ProblemReport[] = [
			{ atMs: Date.UTC(2026, 11, 20, 10, 0, 0), role: 'explorer', problem: 'Нет файла src/keys.json', stepsDone: 3 },
			{ atMs: Date.UTC(2026, 11, 21, 9, 30, 0), role: 'coder', problem: 'Ключ не работает | 401', stepsDone: 7 },
		];
		const text = report({ problemReports: reports });
		assert.ok(text.includes('| Когда | Роль | Шагов | Проблема |'));
		assert.ok(text.includes('| coder | 7 | Ключ не работает \\| 401 |'));
		// The newer report comes first
		assert.ok(text.indexOf('Ключ не работает') < text.indexOf('Нет файла'));
	});

	test('пустой журнал: отчёт не рассыпается', () => {
		const text = report({ keys: [{ title: 'Ollama', providerId: 'ollama', totals: undefined }] });
		assert.ok(text.includes('| Провайдер | id | Запросов |'));
		assert.ok(text.includes('| Ollama | `ollama` | 0 |'));
		assert.ok(text.includes('Пока нет ни одного запроса'));
	});

	test('ключ на несколько провайдеров: без цены колонка расхода уходит', () => {
		const text = report({ perKey: [{ keyRef: 'shared', providerIds: ['a', 'b'], totals: totals([entry({})]) }] });
		assert.ok(text.includes('| Ключ | Провайдеры | Запросов |'));
		assert.ok(text.includes('| `shared` | `a`, `b` | 3 |'));
	});
});
