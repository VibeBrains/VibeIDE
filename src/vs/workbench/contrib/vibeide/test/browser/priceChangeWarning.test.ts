/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotification, INotificationHandle, Severity } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { VibeDynamicProvidersService } from '../../browser/vibeDynamicProvidersService.js';
import { setBuiltinModelPatches, setExternalProviders } from '../../common/modelCapabilities.js';
import { DynamicKeyValidation, IRemoteCatalogService } from '../../common/remoteCatalogService.js';
import { dayKey, SpendEntry } from '../../common/spendLedger.js';
import { PRICE_CHANGE_WARNING_KEY, VIBE_CONFIG_PROVIDERS_CACHE_KEY } from '../../common/storageKeys.js';
import { IVibeideSettingsService, VibeideSettingsState } from '../../common/vibeideSettingsService.js';
import { ProviderId } from '../../common/vibeideSettingsTypes.js';
import { VibeProviderEntry } from '../../common/vibeProvidersFile.js';
import { vibeLog } from '../../common/vibeLog.js';
import { IVibeSpendLedgerService } from '../../browser/vibeSpendLedgerService.js';

class RecordingNotificationService extends TestNotificationService {
	readonly shown: { severity: Severity; message: string }[] = [];

	override notify(notification: INotification): INotificationHandle {
		this.shown.push({ severity: notification.severity, message: String(notification.message) });
		return super.notify(notification);
	}
}

const priceNotifications = (notifications: RecordingNotificationService) =>
	notifications.shown.filter(n => n.message.startsWith('Скоро меняется цена:'));

/**
 * Предупреждение о скором подорожании модели: только для тех, кто платит, и один раз на набор.
 *
 * The failure this guards against: a local-model user with no provider file got a popup about
 * `google-gemini/gemini-3.8-flash` on every window launch — a model they neither configured nor used.
 */
suite('Предупреждение о скором подорожании модели', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => vibeLog.configure({ enabled: false }));
	teardown(() => {
		vibeLog.configure({ enabled: true });
		setExternalProviders([]);
		setBuiltinModelPatches({});
	});

	const provider = (id: string, models: { id: string; factor: number }[]): VibeProviderEntry => ({
		id,
		baseURL: 'https://example.invalid/v1',
		models: {
			fetch: false,
			static: models.map(m => ({
				id: m.id,
				cost: { input: 1, output: 2 },
				costValidUntil: new Date(Date.now() + 3 * 86_400_000).toISOString(),
				costAfter: { input: m.factor, output: m.factor * 2 },
			})),
		},
	});

	const spend = (providerId: string, modelId: string): SpendEntry => ({
		day: dayKey(Date.now()),
		providerId,
		modelId,
		requests: 1,
		inputTokens: 10,
		outputTokens: 10,
		cachedInputTokens: 0,
		costUsd: 1,
	});

	function startService(options: {
		storage: InMemoryStorageService;
		notifications: RecordingNotificationService;
		entries: VibeProviderEntry[];
		keys: Record<string, string>;
		ledger: SpendEntry[];
		days?: number;
	}): VibeDynamicProvidersService {
		options.storage.store(VIBE_CONFIG_PROVIDERS_CACHE_KEY, JSON.stringify(options.entries), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const settingsState = {
			dynamicProviderApiKeys: options.keys,
			settingsOfProvider: {},
			dynamicModelHidden: {},
			dynamicProviderParams: {},
			dynamicCustomModels: {},
		} as unknown as VibeideSettingsState;
		const settings = new class extends mock<IVibeideSettingsService>() {
			override readonly state = settingsState;
			override onDidChangeState = Event.None;
			override getEnvApiKeyProviderIds(): ReadonlySet<ProviderId> { return new Set<ProviderId>(); }
			override applyProviderActiveOverrides(): void { }
		}();
		const ledger = new class extends mock<IVibeSpendLedgerService>() {
			override window(days: number): SpendEntry[] { return days === 30 ? options.ledger : []; }
		}();
		const fileService = disposables.add(new FileService(new NullLogService()));
		const configuration = new TestConfigurationService({
			'vibeide.providers.priceChangeWarningDays': options.days ?? 14,
			'vibeide.configGuard.enabled': false,
		});
		return disposables.add(new VibeDynamicProvidersService(
			fileService,
			new TestContextService(testWorkspace(URI.file('/ws'))),
			settings,
			new class extends mock<ILifecycleService>() {
				override when(): Promise<void> { return new Promise<void>(() => { }); }
			}(),
			new class extends mock<IRemoteCatalogService>() {
				override fetchDynamicWithStatus(): Promise<DynamicKeyValidation> { return new Promise<DynamicKeyValidation>(() => { }); }
				override getGoogleAccessToken(): Promise<string | undefined> { return new Promise<string | undefined>(() => { }); }
			}(),
			configuration,
			options.notifications,
			options.storage,
			new class extends mock<IPathService>() {
				override userHome(options: { preferLocal: true }): URI;
				override userHome(options?: { preferLocal: boolean }): Promise<URI>;
				override userHome(options?: { preferLocal: boolean }): Promise<URI> | URI { return new Promise<URI>(() => { }); }
			}(),
			ledger,
		));
	}

	test('провайдер без ключа и без использования — уведомления нет', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const notifications = new RecordingNotificationService();

		startService({
			storage,
			notifications,
			entries: [provider('unused-cloud', [{ id: 'expensive', factor: 2 }])],
			keys: {},
			ledger: [],
		});

		assert.deepStrictEqual(priceNotifications(notifications), []);
	});

	test('провайдер без ключа, но модель использовалась — уведомление вышло', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const notifications = new RecordingNotificationService();
		const entries = [provider('used-cloud', [{ id: 'used-model', factor: 2 }])];

		startService({ storage, notifications, entries, keys: {}, ledger: [spend('used-cloud', 'other-model')] });
		const afterOtherModel = priceNotifications(notifications).length;
		startService({ storage, notifications, entries, keys: {}, ledger: [spend('used-cloud', 'used-model')] });

		assert.deepStrictEqual(
			{ afterOtherModel, afterUsedModel: priceNotifications(notifications).length },
			{ afterOtherModel: 0, afterUsedModel: 1 },
		);
	});

	test('провайдер с ключом — уведомление вышло один раз', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const notifications = new RecordingNotificationService();

		startService({
			storage,
			notifications,
			entries: [provider('paid-cloud', [{ id: 'model-a', factor: 2 }, { id: 'model-b', factor: 10 }])],
			keys: { 'paid-cloud': 'sk-test' },
			ledger: [],
		});

		const shown = priceNotifications(notifications);
		assert.strictEqual(shown.length, 1);
		assert.strictEqual(shown[0].severity, Severity.Info);
		assert.match(shown[0].message, /^Скоро меняется цена: paid-cloud\/model-a — через \d+ дн\. \(дороже в 2 раза\); paid-cloud\/model-b — через \d+ дн\. \(дороже в 10 раза\)\.$/);
		assert.ok(!shown[0].message.includes('Проверьте файлы .vibe/providers/'));
	});

	test('тот же набор после перезапуска сервиса — уведомления нет', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const notifications = new RecordingNotificationService();
		const entries = [provider('paid-cloud', [{ id: 'model-a', factor: 2 }])];
		const options = { storage, notifications, entries, keys: { 'paid-cloud': 'sk-test' }, ledger: [] as SpendEntry[] };

		startService(options);
		const afterFirstStart = priceNotifications(notifications).length;
		startService(options);

		assert.deepStrictEqual(
			{ afterFirstStart, afterRestart: priceNotifications(notifications).length, remembered: !!storage.get(PRICE_CHANGE_WARNING_KEY, StorageScope.PROFILE) },
			{ afterFirstStart: 1, afterRestart: 1, remembered: true },
		);
	});

	test('набор изменился — уведомление вышло снова', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const notifications = new RecordingNotificationService();
		const options = {
			storage,
			notifications,
			entries: [provider('paid-cloud', [{ id: 'model-a', factor: 2 }])],
			keys: { 'paid-cloud': 'sk-test' },
			ledger: [] as SpendEntry[],
		};

		startService(options);
		const afterFirstSet = priceNotifications(notifications).length;
		startService({ ...options, entries: [provider('paid-cloud', [{ id: 'model-a', factor: 3 }])] });
		const afterCoefficientChange = priceNotifications(notifications).length;
		startService({ ...options, entries: [provider('paid-cloud', [{ id: 'model-b', factor: 3 }])] });

		assert.deepStrictEqual(
			{ afterFirstSet, afterCoefficientChange, afterModelChange: priceNotifications(notifications).length },
			{ afterFirstSet: 1, afterCoefficientChange: 2, afterModelChange: 3 },
		);
	});

	test('значение 0 — уведомления нет', () => {
		const storage = disposables.add(new InMemoryStorageService());
		const notifications = new RecordingNotificationService();

		startService({
			storage,
			notifications,
			entries: [provider('paid-cloud', [{ id: 'model-a', factor: 2 }])],
			keys: { 'paid-cloud': 'sk-test' },
			ledger: [],
			days: 0,
		});

		assert.deepStrictEqual(priceNotifications(notifications), []);
	});
});
