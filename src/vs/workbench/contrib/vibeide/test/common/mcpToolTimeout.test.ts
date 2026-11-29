/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mcpToolTimeoutMs } from '../../common/mcpToolTimeout.js';

suite('mcpToolTimeout — deadlines of ordinary MCP calls', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('per-tool wins over per-server and global; zero disables the bound', () => {
		assert.deepStrictEqual(
			[
				mcpToolTimeoutMs({ toolTimeoutMs: 2000, toolTimeoutMsByName: { slow: 5000 } }, 'slow', 30),
				mcpToolTimeoutMs({ toolTimeoutMs: 2000, toolTimeoutMsByName: { slow: 5000 } }, 'fast', 30),
				mcpToolTimeoutMs({ toolTimeoutMs: 2000 }, 'fast', 30),
				mcpToolTimeoutMs({}, 'fast', 30),
				mcpToolTimeoutMs({ toolTimeoutMsByName: { slow: 0 } }, 'slow', 30),
			],
			[5000, 2000, 2000, 30000, 0],
		);
	});

	test('invalid overrides fall through; values are floored and capped', () => {
		assert.deepStrictEqual(
			[
				mcpToolTimeoutMs({ toolTimeoutMs: -1 }, 'tool', 12),
				mcpToolTimeoutMs({ toolTimeoutMs: Number.NaN }, 'tool', undefined),
				mcpToolTimeoutMs({ toolTimeoutMs: 1234.9 }, 'tool', undefined),
				mcpToolTimeoutMs({ toolTimeoutMs: 9_999_999 }, 'tool', undefined),
			],
			[12000, 60000, 1234, 3600000],
		);
	});
});
