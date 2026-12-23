/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the License. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	MEMORY_TRUST_CLASSES,
	MemoryTrustRegistry,
	builtinMemoryTrustProvider,
	canGroundIrreversibleAction,
	memoryTrustClassLabel,
	vibeMemoryTrustProvider,
} from '../../common/memoryTrust.js';

/**
 * Классы достоверности памяти: два правила, которые нельзя нарушить, и переключаемый поставщик.
 */
suite('memoryTrust — классы достоверности записи памяти', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const klass = (evidence: Parameters<typeof builtinMemoryTrustProvider.classify>[0]) => builtinMemoryTrustProvider.classify(evidence).class;

	suite('встроенный поставщик', () => {
		test('решение утверждает только человек', () => {
			assert.strictEqual(klass({ humanApproved: true }), 'approved-decision');
			assert.strictEqual(klass({ humanApproved: false }), 'hypothesis');
		});

		test('проверенный факт требует и детерминированной проверки, и источника', () => {
			assert.deepStrictEqual([
				klass({ deterministicCheckPassed: true, citedSources: 1 }),
				klass({ deterministicCheckPassed: true }),
				klass({ citedSources: 5 }),
				klass({ citedSources: 5, confirmations: 10 }),
			], ['verified-fact', 'hypothesis', 'reported-fact', 'observation']);
		});

		test('сообщённый факт, наблюдение и гипотеза различаются по источнику и подтверждениям', () => {
			assert.deepStrictEqual([
				klass({ citedSources: 1 }),
				klass({ citedSources: 1, confirmations: 2 }),
				klass({ citedSources: 1, confirmations: 1, contradictions: 2 }),
				klass({}),
			], ['reported-fact', 'observation', 'hypothesis', 'hypothesis']);
		});
	});

	suite('правила, которые не нарушаются', () => {
		test('степень доверия не даёт права на действие — только класс', () => {
			assert.deepStrictEqual(
				MEMORY_TRUST_CLASSES.map(canGroundIrreversibleAction),
				[true, true, false, false, false]);
		});

		test('внешний движок не делает запись проверенной сам', () => {
			// У записи VibeMemory с максимальным доверием и десятью подтверждениями нет детерминированной проверки
			assert.strictEqual(
				vibeMemoryTrustProvider.classify({ trust: 'trusted', evidence: { citedSources: 3, confirmations: 10 } }).class,
				'observation');
			assert.strictEqual(
				vibeMemoryTrustProvider.classify({ trust: 'trusted', evidence: { deterministicCheckPassed: true, citedSources: 1 } }).class,
				'verified-fact');
		});
	});

	suite('поставщик VibeMemory', () => {
		test('поля записи VibeMemory переводятся в классы', () => {
			assert.deepStrictEqual([
				vibeMemoryTrustProvider.classify({ trust: 'trusted' }).class,
				vibeMemoryTrustProvider.classify({ trust: 'unverified' }).class,
				vibeMemoryTrustProvider.classify({ trust: 'untrusted' }).class,
				vibeMemoryTrustProvider.classify({ security: 'quarantined' }).class,
				vibeMemoryTrustProvider.classify({ trust: 'trusted', status: 'stale' }).class,
			], ['reported-fact', 'reported-fact', 'hypothesis', 'hypothesis', 'reported-fact']);
			assert.match(vibeMemoryTrustProvider.classify({ trust: 'trusted', status: 'stale' }).reason, /устаревшей/);
		});
	});

	suite('реестр поставщиков', () => {
		test('поставщик переключается, своя память подключается с тем же контрактом', () => {
			const registry = new MemoryTrustRegistry();
			assert.deepStrictEqual(registry.ids, ['builtin']);
			registry.register(vibeMemoryTrustProvider);
			assert.strictEqual(registry.use('vibememory'), true);
			assert.strictEqual(registry.active.id, 'vibememory');
			registry.register({ id: 'my-memory', classify: () => ({ class: 'hypothesis' as const, reason: 'Своя память пока не проверяет.' }) });
			assert.strictEqual(registry.use('my-memory'), true);
			assert.strictEqual(registry.active.classify({}).class, 'hypothesis');
		});

		test('незнакомый поставщик не меняет активного', () => {
			const registry = new MemoryTrustRegistry();
			assert.strictEqual(registry.use('no-such-memory'), false);
			assert.strictEqual(registry.active.id, 'builtin');
		});
	});

	test('у каждого класса есть русская подпись', () => {
		for (const clazz of MEMORY_TRUST_CLASSES) {
			assert.ok(memoryTrustClassLabel(clazz).length > 0);
			assert.doesNotMatch(memoryTrustClassLabel(clazz), /[A-Za-z]/);
		}
	});
});
