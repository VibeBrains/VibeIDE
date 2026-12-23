/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { formatAcpCost, formatAcpQuotaStatus, formatAcpTokenSpend } from '../../common/acp/acpCost.js';

suite('acpCost', () => {

	test('доллары, другие ISO-коды и свободная единица показываются по-своему', () => {
		assert.deepStrictEqual(
			[formatAcpCost(0.1849, 'USD'), formatAcpCost(0.1849, 'usd'), formatAcpCost(1.5, 'EUR'), formatAcpCost(3, 'credits')],
			['$0.1849', '$0.1849', '1.5000 EUR', '3.0000 credits']);
	});

	test('без единицы остаётся прежняя запись в долларах', () => {
		assert.deepStrictEqual(
			[formatAcpCost(0.1849), formatAcpCost(1, '   ')],
			['$0.1849', '$1.0000']);
	});

	test('квоты и расход токенов показываются с остатком, ссылкой и итогом', () => {
		const plain = (text: string): string => text.replace(/ /g, ' ');
		assert.deepStrictEqual(
			plain(formatAcpQuotaStatus({
				pools: [
					{ label: 'Claude', remaining: 70, limit: 100, unit: 'запросов', resetsAt: '2026-12-24T00:00:00Z', url: 'https://example.com/plans' },
					{ label: 'API', used: 30, limit: 100 },
				],
			})),
			'Claude: осталось 70 из 100 запросов, сброс 2026-12-24T00:00:00Z · https://example.com/plans; API: использовано 30 из 100');
		assert.deepStrictEqual(
			plain(formatAcpTokenSpend({
				usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
				cumulative: { totalTokens: 1200 },
				costUsd: 0.1849,
				costCurrency: 'USD',
			})),
			'за сессию: всего 1 200 · за ход: вход 100, выход 20, всего 120 · $0.1849');
	});
});
