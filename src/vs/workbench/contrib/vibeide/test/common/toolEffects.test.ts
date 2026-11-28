/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { toolAnnotationsOf, toolApprovalTypeOf } from '../../common/prompt/toolEffects.js';
import { approvalTypeOfBuiltinToolName } from '../../common/prompt/tools/index.js';
import { suite, test } from 'mocha';

suite('toolEffects', () => {
	test('выводит прежнее согласие из эффектов реестра', () => {
		assert.strictEqual(approvalTypeOfBuiltinToolName.edit_file, 'edits');
		assert.strictEqual(approvalTypeOfBuiltinToolName.run_command, 'terminal');
		assert.strictEqual(approvalTypeOfBuiltinToolName.read_file, undefined);
		assert.strictEqual(toolApprovalTypeOf({ writes: true }), 'edits');
	});

	test('выводит MCP-аннотации из тех же эффектов', () => {
		assert.deepStrictEqual(toolAnnotationsOf(undefined), {
			readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
		});
		assert.deepStrictEqual(toolAnnotationsOf({ process: true, executesUntrustedCode: true }), {
			readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true,
		});
		assert.deepStrictEqual(toolAnnotationsOf({ network: true }), {
			readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true,
		});
	});
});
