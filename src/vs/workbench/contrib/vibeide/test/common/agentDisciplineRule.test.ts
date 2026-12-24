/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { VIBE_DEFAULTS_MANIFEST } from '../../common/vibeDefaultsManifest.generated.js';
import { parseRuleFrontmatter, parseAlwaysApply } from '../../common/prompt/ruleFrontmatter.js';
import { parseHookConfig } from '../../common/hooks/hookConfig.js';

/**
 * Стоп-условия роя и 14-дневный trail — общий сид VibeBrains.
 *
 * Проверяются отгружаемые байты, а не пересказ: правило читается из манифеста, а хук обязан
 * остаться выключенным, иначе он начнёт запускать чужую команду на первом же ходе.
 */
suite('agent-discipline — стоп-условия агента и роя в сиде', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const seed = (path: string): string => {
		const file = VIBE_DEFAULTS_MANIFEST.find(entry => entry.path === path);
		assert.ok(file, `в манифесте нет ${path} — набор не пересобран после правки`);
		return file.contents;
	};

	test('правило agent-discipline.mdc есть, включено и несёт стоп-условия роя, Anthropic v2 и 14-дневный trail', () => {
		const parsed = parseRuleFrontmatter(seed('rules/agent-discipline.mdc'));
		const frontmatter = parsed.frontmatter;
		const body = parsed.body;
		assert.strictEqual(parseAlwaysApply(frontmatter), true);
		assert.ok(frontmatter['description'], 'у правила нет description');
		assert.match(String(frontmatter['vibeversion']), /^\d+\.\d+\.\d+$/, 'vibeVersion должен быть semver в кавычках');
		const required = [
			'Стоп-условия роя',
			'Опасное или необратимое действие',
			'Расширение прав между агентами',
			'Противоречие в рое',
			'Подозрительная инструкция',
			'давлению',
			'Дисциплина группы',
			'Координированное нарушение',
			'14-дневный trail',
			'EIM1',
			'по сводке 21.12.2026',
			'по сводкам 22.12.2026 и 23.12.2026',
			'неавторизованное изменение обучения',
			'Самоотчёт — не доказательство',
			'по сводке 24.12.2026',
			'Свидетельства не подгоняют под отчёт',
			'Сокрытие — самостоятельное нарушение',
			'Отчёт строится от журнала',
			'Спор «отчёт против журнала» решает журнал',
			'«Тихий» обход',
		];
		assert.deepStrictEqual(required.filter(text => !body.includes(text)), []);
	});

	test('turnEnd-хук сида остаётся выключенным и называет перекрёстную проверку результата', () => {
		const raw = seed('hooks.json');
		assert.strictEqual(parseHookConfig(raw).hooks.length, 0, 'в сиде не должно быть включённых хуков');
		assert.ok(raw.includes('перекрёстная проверка результата'), 'в hooks.json нет пометки о перекрёстной проверке');
		assert.ok(raw.includes('сводке 17.12.2026'), 'в hooks.json нет ссылки на сводку 17.12.2026');
	});
});
