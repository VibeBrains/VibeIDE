/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SUBAGENT_REASONING_EFFORTS, subagentReasoningOptions } from '../../common/subagentReasoning.js';

suite('subagentReasoning — reasoning options per role', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('absent override inherits a copy of the complete Chat options', () => {
		const chat = { reasoningEnabled: true, reasoningEffort: 'high', reasoningBudget: 8000 };
		const resolved = subagentReasoningOptions(chat, undefined);
		assert.deepStrictEqual(resolved, { options: chat, source: 'chat' });
		assert.notStrictEqual(resolved.options, chat);
		assert.deepStrictEqual(subagentReasoningOptions(undefined, null), { options: undefined, source: 'default' });
	});

	test('explicit effort enables reasoning and drops the inherited budget; off drops both controls', () => {
		const chat = { reasoningEnabled: false, reasoningEffort: 'high', reasoningBudget: 8000 };
		assert.deepStrictEqual(
			[subagentReasoningOptions(chat, 'low'), subagentReasoningOptions(chat, 'off')],
			[
				{ options: { reasoningEnabled: true, reasoningEffort: 'low', reasoningBudget: undefined }, source: 'role' },
				{ options: { reasoningEnabled: false, reasoningEffort: undefined, reasoningBudget: undefined }, source: 'role' },
			],
		);
		assert.deepStrictEqual(chat, { reasoningEnabled: false, reasoningEffort: 'high', reasoningBudget: 8000 });
	});

	test('an inherited budget is clamped to the role model slider', () => {
		const slider = { type: 'budget_slider', min: 1000, max: 4000, default: 2000 } as const;
		assert.deepStrictEqual(
			[
				subagentReasoningOptions({ reasoningBudget: 8000 }, null, slider).options,
				subagentReasoningOptions({ reasoningBudget: 10 }, null, slider).options,
			],
			[{ reasoningBudget: 4000 }, { reasoningBudget: 1000 }],
		);
	});

	test('every declared effort passes through verbatim', () => {
		assert.deepStrictEqual(
			SUBAGENT_REASONING_EFFORTS.filter(effort => effort !== 'off').map(effort => subagentReasoningOptions(undefined, effort).options),
			['low', 'medium', 'high', 'max', 'xhigh'].map(reasoningEffort => ({ reasoningEnabled: true, reasoningEffort, reasoningBudget: undefined })),
		);
	});
});
