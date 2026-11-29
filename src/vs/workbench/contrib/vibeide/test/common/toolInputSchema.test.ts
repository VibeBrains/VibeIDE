/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { toolInputSchema } from '../../common/toolInputSchema.js';

suite('toolInputSchema', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('MCP array of strings and required survive without string conversion', () => {
		const inputSchema = {
			type: 'object',
			properties: {
				title: { type: 'string', description: 'Draft title' },
				links: { type: 'array', items: { type: 'string' }, description: 'Commits and PRs' },
			},
			required: ['title', 'links'],
		};
		const schema = toolInputSchema({ name: 'vibememory_desk_create', description: '', params: {}, inputSchema });
		assert.deepStrictEqual(schema, inputSchema);
		assert.deepStrictEqual(schema.properties?.['links'], { type: 'array', items: { type: 'string' }, description: 'Commits and PRs' });
	});

	test('MCP arrays of objects keep nested properties and items', () => {
		const inputSchema = {
			type: 'object',
			properties: {
				entries: {
					type: 'array',
					items: {
						type: 'object',
						properties: { url: { type: 'string' }, labels: { type: 'array', items: { type: 'string' } } },
						required: ['url'],
					},
				},
			},
		};
		assert.deepStrictEqual(toolInputSchema({ name: 'mcp', description: '', params: {}, inputSchema }), inputSchema);
	});

	test('built-in parameters retain their legacy string schema and required heuristic', () => {
		assert.deepStrictEqual(toolInputSchema({
			name: 'builtin', description: '', params: {
				uri: { description: 'File to read' },
				offset: { description: 'Optional. First line' },
			},
		}), {
			type: 'object',
			properties: {
				uri: { description: 'File to read', type: 'string' },
				offset: { description: 'Optional. First line', type: 'string' },
			},
			required: ['uri'],
		});
	});
});
