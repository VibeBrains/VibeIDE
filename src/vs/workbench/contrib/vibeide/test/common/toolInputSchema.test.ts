/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InternalToolInfo } from '../../common/prompt/prompts.js';
import { toolCallArgumentsOf, toolInputSchemaOf, toolParamDeclarationOfProperty } from '../../common/prompt/toolInputSchema.js';

/** An MCP tool as `getMCPTools` builds it: declared params come from the server's `inputSchema` */
function mcpTool(inputSchema: { properties?: Record<string, unknown> }): InternalToolInfo {
	const params: InternalToolInfo['params'] = {};
	for (const paramName of Object.keys(inputSchema.properties ?? {})) {
		params[paramName] = toolParamDeclarationOfProperty(inputSchema.properties?.[paramName]);
	}
	return { name: 'desk_create', description: 'Create a desk', params, mcpServerName: 'desk' };
}

/** `desk_create` of the bug report: `links` is an array of objects */
const DESK_CREATE = mcpTool({
	properties: {
		title: { type: 'string', description: 'Desk title' },
		links: {
			type: 'array',
			description: 'Links to attach',
			items: { type: 'object', properties: { url: { type: 'string' }, label: { type: 'string' } } },
		},
	},
});

suite('toolInputSchema', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('параметр-строка остаётся без поля type: схема запроса объявит его строкой, как раньше', () => {
		assert.deepStrictEqual(toolParamDeclarationOfProperty({ type: 'string', description: 'Desk title' }), {
			description: '"Desk title"',
		});
	});

	test('массив примитивов сохраняет свой тип и тип элементов', () => {
		assert.deepStrictEqual(toolParamDeclarationOfProperty({ type: 'array', description: 'Tags', items: { type: 'string' } }), {
			description: '"Tags"',
			type: 'array',
			items: 'string',
		});
	});

	test('массив объектов сохраняет тип элементов: ссылки desk_create', () => {
		assert.deepStrictEqual(toolParamDeclarationOfProperty({
			type: 'array',
			description: 'Links to attach',
			items: { type: 'object', properties: { url: { type: 'string' } } },
		}), {
			description: '"Links to attach"',
			type: 'array',
			items: 'object',
		});
	});

	test('массив без объявленных элементов считается массивом строк', () => {
		assert.deepStrictEqual(toolParamDeclarationOfProperty({ type: 'array', description: 'Any' }), {
			description: '"Any"',
			type: 'array',
			items: 'string',
		});
	});

	test('свойство не-объект не роняет разбор', () => {
		assert.deepStrictEqual(toolParamDeclarationOfProperty('not a schema'), { description: '' });
	});

	test('схема запроса: массив уезжает модели массивом, а не строкой', () => {
		assert.deepStrictEqual(toolInputSchemaOf(DESK_CREATE), {
			type: 'object',
			properties: {
				title: { description: '"Desk title"', type: 'string' },
				links: { description: '"Links to attach"', type: 'array', items: { type: 'object' } },
			},
			required: ['title', 'links'],
		});
	});

	test('схема запроса: пометка «Optional» в описании снимает обязательность (встроенный инструмент)', () => {
		const tool: InternalToolInfo = {
			name: 'ls_dir',
			description: 'List a directory',
			params: {
				uri: { description: 'The FULL path to the folder.' },
				page_number: { description: 'Optional. The page number of the result. Default is 1.' },
			},
		};
		assert.deepStrictEqual(toolInputSchemaOf(tool).required, ['uri']);
	});

	test('аргументы вызова: массив остаётся массивом', () => {
		const links = [{ url: 'https://example.com', label: 'Example' }];
		assert.deepStrictEqual(toolCallArgumentsOf(DESK_CREATE, { title: 'Desk', links }), { title: 'Desk', links });
	});

	test('аргументы вызова: пустой массив не превращается в строку и не теряется', () => {
		assert.deepStrictEqual(toolCallArgumentsOf(DESK_CREATE, { links: [] }), { links: [] });
	});

	test('аргументы вызова: массив с одной ссылкой доезжает как массив', () => {
		const one = [{ url: 'https://example.com/one' }];
		assert.deepStrictEqual(toolCallArgumentsOf(DESK_CREATE, { links: one }), { links: one });
	});

	test('аргументы вызова: массив, приехавший строкой, разворачивается обратно', () => {
		const links = [{ url: 'https://example.com/one' }];
		assert.deepStrictEqual(toolCallArgumentsOf(DESK_CREATE, { links: JSON.stringify(links) }), { links });
	});

	test('аргументы вызова: пустой массив строкой разворачивается в пустой массив', () => {
		assert.deepStrictEqual(toolCallArgumentsOf(DESK_CREATE, { links: '[]' }), { links: [] });
	});

	test('аргументы вызова: строка, которая не разбирается в массив, остаётся как есть', () => {
		assert.deepStrictEqual(toolCallArgumentsOf(DESK_CREATE, { links: 'https://example.com' }), { links: 'https://example.com' });
		assert.deepStrictEqual(toolCallArgumentsOf(DESK_CREATE, { links: '[not json' }), { links: '[not json' });
	});

	test('аргументы вызова: строковый параметр не разворачивается, даже если похож на JSON', () => {
		assert.deepStrictEqual(toolCallArgumentsOf(DESK_CREATE, { title: '["a"]' }), { title: '["a"]' });
	});

	test('аргументы вызова: неизвестный схеме параметр доезжает нетронутым', () => {
		assert.deepStrictEqual(toolCallArgumentsOf(DESK_CREATE, { extra: ['a'] }), { extra: ['a'] });
	});

	test('аргументы вызова: отсутствующие аргументы — пустой объект', () => {
		assert.deepStrictEqual(toolCallArgumentsOf(DESK_CREATE, undefined), {});
	});
});
