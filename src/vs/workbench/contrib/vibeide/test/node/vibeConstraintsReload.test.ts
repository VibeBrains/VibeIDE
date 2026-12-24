/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt
 *--------------------------------------------------------------------------------------------*/

/**
 * Чтение `.vibe/constraints.json` и `.vibe/allowed-models.json` настоящей службой — с диском.
 *
 * Чистые помощники проверены в `test/common/vibeConstraintsService.test.ts`; здесь — ветки `reload()`,
 * которые мутационная проверка оставила живыми (24.12.2026): файла нет, файл пуст, файл повреждён,
 * файл удалён после загрузки, вместо файла каталог, белый список моделей, папок в окне нет.
 * Поля `enabled` у ограничений нет — «выключено» означает «файла нет или правил ноль».
 */

import assert from 'assert';
import { promises } from 'fs';
import { tmpdir } from 'os';
import { DisposableStore, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { join } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getRandomTestPath } from '../../../../../base/test/node/testUtils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { vibeLog } from '../../common/vibeLog.js';
import { skipInElectronRenderer } from './nodeOnly.js';
// Служба регистрируется как singleton и несёт параметрические декораторы: модуль подтягивается
// в `suiteSetup` после пропуска рендерера, как и в соседних дисковых наборах.
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import type * as ConstraintsModule from '../../common/vibeConstraintsService.js';

interface WorkspaceFolder { uri: URI; name: string; index: number }

suite('VibeConstraintsService — чтение файлов с диска', () => {
	const disposables = new DisposableStore();

	let testDir: string;
	let ws: string;
	let Constraints: typeof ConstraintsModule;
	let fileService: FileService;
	// Служба ставит наблюдатель на `constraints.json`; пока файла нет, файловый сервис заводит рекурсивный
	// наблюдатель уже после того, как тест всё освободил, и его рабочий поток попадает в счётчик утечек соседнего
	// набора. Наблюдатель здесь не проверяется — чтение проверяется вызовами `reload()` вручную, поэтому наблюдатель пуст.
	let fileServiceWithoutWatch: FileService;
	let warnings: string[];
	let notifications: { severity: number; message: string }[];
	let unsubscribeLog: () => void;

	/** Служба с настоящим файловым сервисом над временным каталогом; `folders` — папки окна. */
	const createService = (folders: readonly WorkspaceFolder[]) => new Constraints.VibeConstraintsService(
		fileServiceWithoutWatch,
		{ getWorkspace: () => ({ folders }) } as unknown as IWorkspaceContextService,
		{
			notify: (n: { severity: Severity; message: unknown }) => { notifications.push({ severity: n.severity, message: String(n.message) }); return { close: () => undefined } as unknown as IDisposable; },
		} as unknown as INotificationService,
	);
	/** Дождаться чтения и прочитать заново один раз: чтение конструктора идёт без ожидания, собранное до сброса не считается. */
	const settled = async (service: { reload(): Promise<void> }): Promise<void> => {
		await service.reload();
		warnings.length = 0;
		notifications.length = 0;
		await service.reload();
	};
	const oneFolder = (): WorkspaceFolder[] => [{ uri: URI.file(ws), name: 'ws', index: 0 }];
	const write = (name: string, content: string) => promises.writeFile(join(ws, '.vibe', name), content);

	suiteSetup(async function () {
		skipInElectronRenderer(this);
		Constraints = await import('../../common/vibeConstraintsService.js');
	});

	setup(async () => {
		testDir = getRandomTestPath(tmpdir(), 'vsctests', 'constraintsreload');
		ws = join(testDir, 'ws');
		await promises.mkdir(join(ws, '.vibe'), { recursive: true });
		const logService = new NullLogService();
		fileService = disposables.add(new FileService(logService));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new DiskFileSystemProvider(logService))));
		fileServiceWithoutWatch = Object.assign(Object.create(fileService) as FileService, { watch: () => ({ dispose: () => undefined }) });
		warnings = [];
		notifications = [];
		// Предупреждения службы видны только в журнале: «файл не найден» молчит, другая ошибка чтения — пишет
		unsubscribeLog = vibeLog.addSink(entry => { if (entry.level === 'warn' && entry.category === 'Constraints') { warnings.push(entry.msg); } });
	});

	teardown(async () => {
		unsubscribeLog();
		disposables.clear();
		await promises.rm(testDir, { recursive: true, force: true });
	});

	// После собственного `teardown`: хуки выполняются по порядку объявления, и счётчик должен увидеть уже освобождённое
	ensureNoDisposablesAreLeakedInTestSuite();

	test('файла нет: правил нет, запись разрешена, ни журнала, ни уведомления', async () => {
		const service = disposables.add(createService(oneFolder()));
		await settled(service);
		assert.deepStrictEqual(service.getRules(), []);
		assert.doesNotThrow(() => service.checkWriteAllowed(join(ws, 'src', 'app.ts')));
		assert.deepStrictEqual({ warnings, notifications }, { warnings: [], notifications: [] });
	});

	/** Пустой файл — «правил ещё никто не сохранял», а не поломка: предупрежать об этом нельзя. */
	test('пустой файл: правил нет и уведомления нет', async () => {
		await write('constraints.json', '');
		const service = disposables.add(createService(oneFolder()));
		await settled(service);
		assert.deepStrictEqual(service.getRules(), []);
		assert.deepStrictEqual({ warnings, notifications }, { warnings: [], notifications: [] });
	});

	test('повреждённый файл: безопасные дефолты и одно предупреждение с именем файла', async () => {
		await write('constraints.json', '{ "rules": [');
		const service = disposables.add(createService(oneFolder()));
		await settled(service);
		assert.deepStrictEqual(service.getRules(), []);
		assert.doesNotThrow(() => service.checkWriteAllowed(join(ws, 'src', 'app.ts')));
		assert.strictEqual(notifications.length, 1);
		assert.ok(notifications[0].message.includes('.vibe/constraints.json'), notifications[0].message);
	});

	test('настоящий файл: правило читается и блокирует запись своим сообщением', async () => {
		await write('constraints.json', JSON.stringify({ rules: [{ type: 'deny_write', pattern: '**/*.env', message: 'Секреты не трогать' }] }));
		const service = disposables.add(createService(oneFolder()));
		await settled(service);
		assert.strictEqual(service.getRules().length, 1);
		assert.throws(() => service.checkWriteAllowed(join(ws, 'config', 'prod.env')), (error: unknown) => error instanceof Constraints.ConstraintViolationError && error.message === 'Секреты не трогать');
		assert.doesNotThrow(() => service.checkWriteAllowed(join(ws, 'config', 'prod.env.example')));
	});

	test('правило без сообщения: текст нарушения называет закрытый путь', async () => {
		await write('constraints.json', JSON.stringify({ rules: [{ type: 'deny_write', pattern: '**/secrets/**' }] }));
		const service = disposables.add(createService(oneFolder()));
		await settled(service);
		assert.throws(() => service.checkWriteAllowed(join(ws, 'secrets', 'k.txt')), (error: unknown) => error instanceof Constraints.ConstraintViolationError && error.message.includes('secrets') && error.message.includes('k.txt'));
	});

	test('файл удалили после загрузки: перезагрузка снимает правила и молчит', async () => {
		await write('constraints.json', JSON.stringify({ rules: [{ type: 'deny_write', pattern: '**/*.env' }] }));
		const service = disposables.add(createService(oneFolder()));
		await settled(service);
		assert.strictEqual(service.getRules().length, 1);
		await promises.rm(join(ws, '.vibe', 'constraints.json'));
		await settled(service);
		assert.deepStrictEqual(service.getRules(), []);
		assert.doesNotThrow(() => service.checkWriteAllowed(join(ws, 'prod.env')));
		assert.deepStrictEqual({ warnings, notifications }, { warnings: [], notifications: [] });
	});

	/** Файл на месте, но прочесть его нельзя — это не «не найден»: молча снимать правила нельзя, пишется в журнал. */
	test('вместо файла каталог: правил нет, ошибка чтения записана в журнал', async () => {
		await promises.rm(join(ws, '.vibe'), { recursive: true, force: true });
		await promises.mkdir(join(ws, '.vibe', 'constraints.json'), { recursive: true });
		const service = disposables.add(createService(oneFolder()));
		await settled(service);
		assert.deepStrictEqual(service.getRules(), []);
		assert.strictEqual(warnings.length, 1, warnings.join(' | '));
		assert.ok(warnings[0].includes('readFile failed'), warnings[0]);
		assert.deepStrictEqual(notifications, []);
	});

	test('белый список моделей читается; без файла разрешены все', async () => {
		await write('allowed-models.json', JSON.stringify({ models: ['claude-sonnet-5-6'] }));
		const service = disposables.add(createService(oneFolder()));
		await settled(service);
		assert.deepStrictEqual([service.isModelAllowed('claude-sonnet-5-6-20261221'), service.isModelAllowed('gpt-6')], [true, false]);

		await promises.rm(join(ws, '.vibe', 'allowed-models.json'));
		await settled(service);
		assert.strictEqual(service.isModelAllowed('gpt-6'), true);
	});

	test('в окне нет папок: перезагрузка проходит, правил нет', async () => {
		const service = disposables.add(createService([]));
		await settled(service);
		assert.deepStrictEqual(service.getRules(), []);
		assert.strictEqual(service.isModelAllowed('gpt-6'), true);
	});
});
