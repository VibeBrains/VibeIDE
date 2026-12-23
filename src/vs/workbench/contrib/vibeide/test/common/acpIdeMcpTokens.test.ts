/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IdeMcpTokenRegistry } from '../../common/acp/acpIdeMcpTokens.js';

suite('IdeMcpTokenRegistry', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const owner = (windowId: number) => ({ windowId, instanceId: `load-${windowId}` });
	const generated = (...tokens: string[]) => {
		let index = 0;
		return () => tokens[index++] ?? `extra-${index}`;
	};

	test('сессия получает два разных токена: основной остаётся, агенту идёт stand-in', () => {
		const registry = new IdeMcpTokenRegistry();
		const entry = registry.issue(owner(1), generated('session-token', 'stand-in-token'));
		assert.deepStrictEqual(
			[entry.token, entry.standInToken, entry.token === entry.standInToken, registry.size],
			['session-token', 'stand-in-token', false, 1]);
	});

	test('повтор генератора не делает stand-in равным основному токену', () => {
		const registry = new IdeMcpTokenRegistry();
		const entry = registry.issue(owner(1), generated('same', 'same', 'other'));
		assert.deepStrictEqual([entry.token, entry.standInToken], ['same', 'other']);
	});

	test('сервер принимает и основной токен, и stand-in под тем же именем сессии', () => {
		const registry = new IdeMcpTokenRegistry();
		registry.issue(owner(7), generated('session-token', 'stand-in-token'));
		const byPrimary = registry.resolve('Bearer session-token');
		const byStandIn = registry.resolve('bearer stand-in-token');
		const lower = registry.resolve('BEARER   stand-in-token  ');
		assert.deepStrictEqual(
			[byPrimary?.token, byStandIn?.token, lower?.token, byStandIn?.owner.windowId],
			['session-token', 'session-token', 'session-token', 7]);
	});

	test('чужой заголовок, пустой заголовок и неизвестный токен не проходят', () => {
		const registry = new IdeMcpTokenRegistry();
		registry.issue(owner(1), generated('session-token', 'stand-in-token'));
		assert.deepStrictEqual(
			[registry.resolve(undefined), registry.resolve(''), registry.resolve('Basic abc'), registry.resolve('Bearer wrong'), registry.resolve('Bearer session-token ' + 'x')],
			[undefined, undefined, undefined, undefined, undefined]);
	});

	test('отзыв по любому из двух токенов закрывает всю сессию', () => {
		const byStandIn = new IdeMcpTokenRegistry();
		byStandIn.issue(owner(1), generated('session-token', 'stand-in-token'));
		const revoked = byStandIn.revoke('stand-in-token');
		const byPrimary = new IdeMcpTokenRegistry();
		byPrimary.issue(owner(1), generated('session-token', 'stand-in-token'));
		byPrimary.revoke('session-token');
		assert.deepStrictEqual(
			[revoked?.token, byStandIn.size, byStandIn.resolve('Bearer session-token'), byStandIn.resolve('Bearer stand-in-token'), byPrimary.size, byStandIn.revoke('nothing')],
			['session-token', 0, undefined, undefined, 0, undefined]);
	});

	test('закрытие окна отзывает его сессии с обоими токенами и не трогает соседнее', () => {
		const registry = new IdeMcpTokenRegistry();
		registry.issue(owner(1), generated('a-session', 'a-stand-in'));
		registry.issue(owner(2), generated('b-session', 'b-stand-in'));
		registry.issue(owner(2), generated('b2-session', 'b2-stand-in'));
		const gone = registry.revokeWindow(2).map(entry => entry.token);
		assert.deepStrictEqual(
			[gone, registry.size, registry.resolve('Bearer b-session'), registry.resolve('Bearer b-stand-in'), registry.resolve('Bearer a-stand-in')?.owner.windowId],
			[['b-session', 'b2-session'], 1, undefined, undefined, 1]);
	});

	test('несколько окон не путают токены между собой', () => {
		const registry = new IdeMcpTokenRegistry();
		registry.issue(owner(1), generated('s1', 'i1'));
		registry.issue(owner(2), generated('s2', 'i2'));
		assert.deepStrictEqual(
			[registry.resolve('Bearer s2')?.owner.windowId, registry.resolve('Bearer i1')?.owner.windowId, registry.size],
			[2, 1, 2]);
	});
});
