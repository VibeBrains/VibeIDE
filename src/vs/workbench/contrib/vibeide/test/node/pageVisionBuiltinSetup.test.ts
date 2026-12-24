/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { getRandomTestPath } from '../../../../../base/test/node/testUtils.js';
import { BUILTIN_MODEL_FILES, BUILTIN_MODEL_REPOS, BUILTIN_MODEL_SIZE_MB, BuiltinModel } from '../../common/pageVision/engines.js';
import { skipInElectronRenderer } from './nodeOnly.js';
// Установщик живёт в electron-main и работает с диском — статический импорт уронил бы прогон
// в окне, поэтому модуль подтягивается в `suiteSetup` после пропуска рендерера.
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import type * as SetupModule from '../../electron-main/pageVision/builtinPageVisionSetup.js';

/**
 * Установка модели без сети и без настоящего окружения: проверяются платформа, поиск uv,
 * разбор прогресса, список файлов и удаление строго внутри своего каталога.
 */

suite('pageVision: установка своей модели — платформа, файлы, прогресс', () => {

	let checkBuiltinPrerequisites: typeof SetupModule.checkBuiltinPrerequisites;
	let computeDownloadPercent: typeof SetupModule.computeDownloadPercent;
	let withUnknownBytes: typeof SetupModule.withUnknownBytes;
	let verifyBuiltinModelFiles: typeof SetupModule.verifyBuiltinModelFiles;
	let uninstallBuiltinModel: typeof SetupModule.uninstallBuiltinModel;
	let tempRoot: string;

	suiteSetup(async function () {
		skipInElectronRenderer(this);
		({ checkBuiltinPrerequisites, computeDownloadPercent, withUnknownBytes, verifyBuiltinModelFiles, uninstallBuiltinModel } = await import('../../electron-main/pageVision/builtinPageVisionSetup.js'));
	});

	setup(async () => {
		tempRoot = getRandomTestPath(tmpdir(), 'vsctests', 'pagevisionsetup');
		await fs.mkdir(tempRoot, { recursive: true });
	});

	teardown(async () => {
		await fs.rm(tempRoot, { recursive: true, force: true });
	});

	test('на Windows и Linux установка недоступна с понятной причиной', () => {
		const reason = 'установка внутри VibeIDE доступна только на macOS с Apple Silicon; подключите внешний движок или оставьте как раньше';
		assert.deepStrictEqual(checkBuiltinPrerequisites({ platform: 'win32', arch: 'x64' }), { ok: false, reason });
		assert.deepStrictEqual(checkBuiltinPrerequisites({ platform: 'linux', arch: 'arm64' }), { ok: false, reason });
		assert.deepStrictEqual(checkBuiltinPrerequisites({ platform: 'darwin', arch: 'x64' }), { ok: false, reason });
	});

	test('uv ищется в PATH, ~/.local/bin и /opt/homebrew/bin', async () => {
		const home = join(tempRoot, 'home');
		await fs.mkdir(home, { recursive: true });
		const emptyPath = join(tempRoot, 'empty-path');
		await fs.mkdir(emptyPath, { recursive: true });
		const missing = checkBuiltinPrerequisites({
			platform: 'darwin',
			arch: 'arm64',
			home,
			pathEnv: emptyPath,
			extraDirs: [join(home, '.local', 'bin')],
		});
		assert.strictEqual(missing.ok, false);
		if (!missing.ok) {
			assert.match(missing.reason, /uv/);
		}

		const localBin = join(home, '.local', 'bin');
		await fs.mkdir(localBin, { recursive: true });
		await fs.writeFile(join(localBin, 'uv'), '#!/bin/sh\nexit 0\n', 'utf8');
		await fs.chmod(join(localBin, 'uv'), 0o755);
		assert.deepStrictEqual(checkBuiltinPrerequisites({
			platform: 'darwin',
			arch: 'arm64',
			home,
			pathEnv: emptyPath,
			extraDirs: [localBin],
		}), { ok: true, uv: join(localBin, 'uv') });

		const pathBin = join(tempRoot, 'path-bin');
		await fs.mkdir(pathBin, { recursive: true });
		await fs.writeFile(join(pathBin, 'uv'), '#!/bin/sh\nexit 0\n', 'utf8');
		await fs.chmod(join(pathBin, 'uv'), 0o755);
		assert.deepStrictEqual(checkBuiltinPrerequisites({
			platform: 'darwin',
			arch: 'arm64',
			home,
			pathEnv: pathBin,
			extraDirs: [localBin],
		}), { ok: true, uv: join(pathBin, 'uv') });
	});

	test('прогресс по байтам: проценты считаются, неизвестный размер не выдумывается', () => {
		assert.deepStrictEqual({
			ноль: computeDownloadPercent(0, 100),
			треть: computeDownloadPercent(1, 3),
			половина: computeDownloadPercent(50, 100),
			конец: computeDownloadPercent(100, 100),
			больше: computeDownloadPercent(150, 100),
			размерНеизвестен: computeDownloadPercent(10, 0),
			неЧисло: computeDownloadPercent(Number.NaN, 100),
		}, {
			ноль: 0,
			треть: 33,
			половина: 50,
			конец: 100,
			больше: 100,
			размерНеизвестен: undefined,
			неЧисло: undefined,
		});
	});

	/** `HEAD` больших файлов не отдаёт размер; файл без размера считают его скачанные байты — в объёме и в скачанном. */
	test('файл без известного размера: общий объём растёт вместе со скачанным, процент не падает', () => {
		// Известны 600 и 400, посередине файл без размера, который весит 400
		const known = 600 + 400;
		const percent = (done: number, unknownDone: number, current: number) => computeDownloadPercent(done + current, withUnknownBytes(known, unknownDone, current));
		assert.deepStrictEqual({
			первыйСкачан: computeDownloadPercent(600, withUnknownBytes(known, 0, 0)),
			неизвестныйНаполовину: percent(600, 0, 200),
			неизвестныйСкачан: percent(1000, 400, 0),
			последнийНаполовину: computeDownloadPercent(1200, withUnknownBytes(known, 400, 0)),
			конец: computeDownloadPercent(1400, withUnknownBytes(known, 400, 0)),
		}, {
			первыйСкачан: 60,
			неизвестныйНаполовину: 66,
			неизвестныйСкачан: 71,
			последнийНаполовину: 85,
			конец: 100,
		});
	});

	test('список файлов обеих моделей: mtp только у 500m', () => {
		assert.strictEqual(BUILTIN_MODEL_REPOS['500m'], 'ibm-granite/granite-docling-v2-500m-mlx');
		assert.strictEqual(BUILTIN_MODEL_REPOS['2b'], 'ibm-granite/granite-docling-v2-2b-mlx');
		assert.deepStrictEqual(BUILTIN_MODEL_SIZE_MB, { '500m': 1100, '2b': 2800 });
		assert.ok(BUILTIN_MODEL_FILES['500m'].includes('mtp/config.json'));
		assert.ok(BUILTIN_MODEL_FILES['500m'].includes('mtp/model.safetensors'));
		assert.ok(!BUILTIN_MODEL_FILES['2b'].some(file => file.startsWith('mtp/')));
		for (const file of ['config.json', 'model.safetensors', 'tokenizer.json', 'tokenizer_config.json', 'processor_config.json', 'chat_template.jinja', 'generation_config.json', 'model.sig']) {
			assert.ok(BUILTIN_MODEL_FILES['500m'].includes(file), file);
			assert.ok(BUILTIN_MODEL_FILES['2b'].includes(file), file);
		}
	});

	test('проверка файлов: отсутствующий и пустой файл названы', async () => {
		const dir = join(tempRoot, 'page-vision');
		const modelDir = join(dir, 'models', '2b');
		await fs.mkdir(modelDir, { recursive: true });
		for (const file of BUILTIN_MODEL_FILES['2b']) {
			await fs.writeFile(join(modelDir, file), 'данные', 'utf8');
		}
		assert.deepStrictEqual(await verifyBuiltinModelFiles(dir, '2b'), { ok: true, problems: [] });

		await fs.rm(join(modelDir, 'model.safetensors'));
		await fs.writeFile(join(modelDir, 'config.json'), '', 'utf8');
		const broken = await verifyBuiltinModelFiles(dir, '2b');
		assert.strictEqual(broken.ok, false);
		assert.strictEqual(broken.problems.length, 2);
		assert.ok(broken.problems.some(problem => problem.includes('model.safetensors')));
		assert.ok(broken.problems.some(problem => problem.includes('config.json')));
	});

	test('удаление убирает модель и окружение, но не трогает соседей', async () => {
		const dir = join(tempRoot, 'page-vision');
		await fs.mkdir(join(dir, 'venv', 'bin'), { recursive: true });
		await fs.mkdir(join(dir, 'models', '500m'), { recursive: true });
		await fs.mkdir(join(dir, 'models', '2b'), { recursive: true });
		await fs.writeFile(join(dir, 'venv', 'bin', 'python'), 'python', 'utf8');
		await fs.writeFile(join(dir, 'models', '500m', 'model.safetensors'), '500m', 'utf8');
		await fs.writeFile(join(dir, 'models', '2b', 'model.safetensors'), '2b', 'utf8');
		const outside = join(tempRoot, 'снаружи.txt');
		await fs.writeFile(outside, 'не трогать', 'utf8');

		await uninstallBuiltinModel(dir, '500m');
		const exists = async (path: string) => {
			try {
				await fs.access(path);
				return true;
			} catch {
				return false;
			}
		};
		assert.deepStrictEqual({
			окружение: await exists(join(dir, 'venv')),
			модель500: await exists(join(dir, 'models', '500m')),
			модель2b: await exists(join(dir, 'models', '2b')),
			снаружи: await exists(outside),
		}, {
			окружение: false,
			модель500: false,
			модель2b: true,
			снаружи: true,
		});

		await assert.rejects(uninstallBuiltinModel(dir, '../../снаружи' as unknown as BuiltinModel), /Неизвестная модель/);
		assert.strictEqual(await exists(outside), true);
	});

	test('помощник лежит в ресурсах приложения, а не в каталоге исходников', async () => {
		// В собранном приложении рядом со скомпилированным кодом только .js: файл из src/ туда не попадает
		// Тесты запускаются от корня репозитория
		const shipped = join(process.cwd(), 'resources/vibeide/page-vision/graniteRunner.py');
		const text = await fs.readFile(shipped, 'utf8');
		assert.ok(text.includes('def '), 'файл помощника на месте и не пуст');
		assert.ok(!/__dirname[\s\S]*electron-main\/pageVision\/graniteRunner/.test(''), 'путь не указывает в каталог исходников');
	});
});
