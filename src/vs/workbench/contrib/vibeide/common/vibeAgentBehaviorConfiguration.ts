/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


// Standalone configuration registration for the `vibeide.agent.*` behaviour
// knobs that previously lived only via `?? false` fallbacks in three separate
// services (convertToLLMMessageService.ts / vibeTerminalOutputService.ts /
// vibeThinkingOutLoudService.ts). Surfacing them here makes the keys visible
// in Settings UI and gives the user a single «Агент» group to discover them.
//
// Mirrors the pattern of `vibeAgentResponseLanguageConfiguration.ts` — pure
// registration; service files keep their existing `getValue` calls untouched.

import { Registry } from '../../../../platform/registry/common/platform.js';
import { IConfigurationRegistry, Extensions as ConfigurationExtensions, ConfigurationScope } from '../../../../platform/configuration/common/configurationRegistry.js';
import { localize } from '../../../../nls.js';
import { QUESTION_AUTO_CONTINUE_DEFAULT } from './agentLoopHeuristics.js';
import { CODE_MODE_TIMEOUT_SEC_DEFAULT, CODE_MODE_TIMEOUT_SEC_MAX, CODE_MODE_TIMEOUT_SEC_MIN } from './codeMode/codeMode.js';
import { DEFAULT_TOOL_SEARCH_THRESHOLD_CHARS } from './prompt/toolDeferral.js';
import { TOOL_SEARCH_SETTING, TOOL_SEARCH_THRESHOLD_CHARS_SETTING } from './toolSearchConfiguration.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'vibeide.agent',
	title: localize('vibeide.agent.title', 'Агент'),
	type: 'object',
	properties: {
		'vibeide.agent.preferJsonToolArguments': {
			type: 'boolean',
			default: false,
			description: localize('vibeide.agent.preferJsonToolArguments', 'Использовать JSON-форму аргументов tool-call вместо XML по умолчанию. Off-by-default: XML-форма даёт более читаемый transcript и стабильнее на моделях с inconsistent tool-calling.'),
		},
		'vibeide.agent.terminalOutputAwareness': {
			type: 'boolean',
			default: false,
			description: localize('vibeide.agent.terminalOutputAwareness', 'Подмешивать stdout/stderr недавних агентских терминальных команд в LLM context, чтобы агент видел реальный вывод вместо догадок. Увеличивает потребление контекста; off-by-default.'),
		},
		'vibeide.agent.thinkingOutLoud': {
			type: 'boolean',
			default: false,
			description: localize('vibeide.agent.thinkingOutLoud', 'Показывать промежуточные progress-сообщения агента между tool-call`ами в чате (`думаю над …`, `проверяю …`). Увеличивает «шум» в transcript`е, но даёт ощутимое чувство прогресса в долгих многошаговых задачах.'),
		},
		'vibeide.agent.codeMode': {
			type: 'boolean',
			default: false,
			description: localize('vibeide.agent.codeMode', 'Code Mode: агент пишет один JavaScript-скрипт, который сам вызывает инструменты, вместо серии отдельных вызовов. Песочница — отдельный процесс без доступа к файлам, сети и `process`; каждый вложенный вызов идёт обычным путём с теми же подтверждениями. Off-by-default — экспериментальная возможность.'),
		},
		'vibeide.agent.codeModeTimeoutSec': {
			type: 'number',
			default: CODE_MODE_TIMEOUT_SEC_DEFAULT,
			minimum: CODE_MODE_TIMEOUT_SEC_MIN,
			maximum: CODE_MODE_TIMEOUT_SEC_MAX,
			description: localize('vibeide.agent.codeModeTimeoutSec', 'Сколько секунд даётся скрипту Code Mode. При превышении процесс-песочница снимается, а агенту возвращается ошибка.'),
		},
		[TOOL_SEARCH_SETTING]: {
			type: 'string',
			enum: ['auto', 'always', 'off'],
			enumDescriptions: [
				localize('vibeide.agent.toolSearch.auto', 'Авто (по умолчанию) — схемы откладываются, когда их общий размер больше порога.'),
				localize('vibeide.agent.toolSearch.always', 'Всегда — всё, кроме ядра, откладывается, даже если инструментов немного.'),
				localize('vibeide.agent.toolSearch.off', 'Никогда — все схемы уходят в каждом запросе, как раньше.'),
			],
			default: 'auto',
			description: localize('vibeide.agent.toolSearch', 'Отложенная загрузка схем инструментов: сверх порога в запрос уходят только нужные схемы и инструмент `tool_search`, а остальные перечислены блоком `<deferred_tools>` — модель достаёт их, когда они понадобятся. Экономит десятки-сотни килобайт тела запроса на MCP-серверах с большим набором инструментов.'),
		},
		[TOOL_SEARCH_THRESHOLD_CHARS_SETTING]: {
			type: 'number',
			default: DEFAULT_TOOL_SEARCH_THRESHOLD_CHARS,
			minimum: 0,
			description: localize('vibeide.agent.toolSearchThresholdChars', 'Порог отложенной загрузки в символах схем: когда суммарный размер схем больше него, режим `auto` начинает откладывать. Встроенные схемы в режиме агента весят около 53 тыс., поэтому без MCP откладывать нечего.'),
		},
		'vibeide.agent.maxRequestBytes': {
			type: 'number',
			default: 0,
			minimum: 0,
			description: localize('vibeide.agent.maxRequestBytes', 'Предел веса запроса к модели в байтах: тяжелее — запрос не отправляется, а агент сразу получает отказ с размером запроса и долей вложений. 0 — не проверять (по умолчанию). Ориентир: 33554432 (32 МБ).'),
		},
		'vibeide.agent.runTestsAfterApply.enabled': {
			type: 'boolean',
			default: false,
			description: localize('vibeide.agent.runTestsAfterApply.enabled', 'Автоматически запускать тестовую команду после агентского apply (catch regression сразу после правок). Off-by-default — добавляет latency на каждый apply; включать когда тесты быстрые (≤30s).'),
		},
		'vibeide.agent.runTestsAfterApply.command': {
			type: 'string',
			default: 'npm test',
			description: localize('vibeide.agent.runTestsAfterApply.command', 'Shell-команда для прогона тестов (используется только когда `runTestsAfterApply.enabled = true`). Должна быть быстрой (≤30s), иначе блокирует следующий agent step. Пример: `npm test -- --bail` для остановки на первой ошибке.'),
		},
		'vibeide.design.hook.mode': {
			type: 'string',
			enum: ['off', 'notify', 'enforceFloor'],
			enumDescriptions: [
				localize('vibeide.design.hook.mode.off', 'Выкл — страница после правок интерфейса не измеряется; детектор работает только когда его позовут инструментом `design_review`.'),
				localize('vibeide.design.hook.mode.notify', 'Сообщать (дефолт) — после хода, менявшего файлы интерфейса, страница измеряется, и сводка находок добавляется в чат. Ход завершается в любом случае.'),
				localize('vibeide.design.hook.mode.enforceFloor', 'Держать пол качества — то же измерение, но находки класса «пол» (контраст ниже нормы, зона нажатия меньше 44px, обрезанный контент, битая картинка) НЕ закрывают задачу: агент получает их и обязан исправить. Стилевые находки при этом никогда не блокируют — вкус не повод остановить работу.'),
			],
			default: 'notify',
			description: localize('vibeide.design.hook.mode', 'DESIGN-HOOK: автоматический замер страницы в превью при завершении хода, если ход менял файлы интерфейса (`.css`, `.tsx`, `.html`, …; тесты не считаются). Нужно открытое превью — без него хук молчит, а не рапортует «чисто». Находки, объявленные идентичностью проекта в `.vibe/design/design.md`, не показываются и не блокируют.'),
		},
		'vibeide.design.hook.maxAttempts': {
			type: 'number',
			default: 2,
			minimum: 1,
			maximum: 5,
			description: localize('vibeide.design.hook.maxAttempts', 'Сколько раз DESIGN-HOOK в режиме `enforceFloor` вернёт агента на доработку при находках класса «пол», прежде чем просто добавить заметку и закрыть ход (защита от цикла на неустранимом дефекте). Диапазон 1–5, дефолт 2.'),
		},
		'vibeide.agent.slop.mode': {
			type: 'string',
			enum: ['off', 'notify', 'enforce'],
			enumDescriptions: [
				localize('vibeide.agent.slop.mode.off', 'Выкл — проза, написанная агентом, не проверяется; детектор работает только когда его позовут инструментом `vibe_text_slop_check` или действием редактора «Нейрослоп в тексте».'),
				localize('vibeide.agent.slop.mode.notify', 'Сообщать (дефолт) — после хода, записавшего прозу (`.md`, `.mdx`, `.markdown`, `.txt`, `.rst`, `.adoc`), эти файлы проверяются, и не прошедшие называются в чате с баллом и правилами. Ход завершается в любом случае.'),
				localize('vibeide.agent.slop.mode.enforce', 'Возвращать на правку — не прошедший текст возвращается агенту с находками: переписать, не добавляя фактов, чисел и имён, которых не было, и не меняя смысла. После исчерпания попыток — заметка, дальше решаете вы. Каждая попытка — оплачиваемый ход.'),
			],
			default: 'notify',
			description: localize('vibeide.agent.slop.mode', 'Гейт хода по тексту: детектор нейрослопа после хода, записавшего прозу. Правила — встроенный каталог и `.vibe/slop.json` проекта; проход — балл от 90 (или `passScore` проекта) и ни одной находки тяжелее `minor`. Так же работает VibeIDEA.'),
		},
		'vibeide.agent.slop.maxAttempts': {
			type: 'number',
			default: 2,
			minimum: 1,
			maximum: 5,
			description: localize('vibeide.agent.slop.maxAttempts', 'Сколько раз гейт хода по тексту в режиме `enforce` вернёт агента переписать текст, прежде чем оставить заметку и закрыть ход. Диапазон 1–5, дефолт 2.'),
		},
		'vibeide.agent.verifyGate.mode': {
			type: 'string',
			enum: ['off', 'warn', 'enforce'],
			enumDescriptions: [
				localize('vibeide.agent.verifyGate.mode.off', 'Выкл (дефолт) — завершение хода `vibe_complete` ничем не проверяется; сборку/тесты гоняет только модель по инструкции промпта.'),
				localize('vibeide.agent.verifyGate.mode.warn', 'Предупреждать — при завершении прогнать verify-команду; при красном результате добавить заметку в чат, но ХОД ВСЁ РАВНО завершается. Мягкий контроль без блокировки.'),
				localize('vibeide.agent.verifyGate.mode.enforce', 'Принуждать — при завершении прогнать verify-команду; красный результат НЕ закрывает задачу: агент получает вывод ошибки и обязан исправить (до `verifyGate.maxAttempts` возвратов, затем прогон останавливается и отдаётся тебе).'),
			],
			default: 'off',
			description: localize('vibeide.agent.verifyGate.mode', 'VERIFY-GATE: реальная проверка сборки/тестов при завершении агентского хода (вызов `vibe_complete`), а не только инструкция в промпте. Гейт активен только при непустом `verifyGate.command` И если ход реально менял файлы (чистое чтение/вопрос не гоняет сборку). Дефолт `off`, чтобы не тормозить быстрые правки — включайте `enforce` для строгой дисциплины «не done, пока не зелёно».'),
		},
		'vibeide.agent.verifyGate.command': {
			type: 'string',
			default: '',
			description: localize('vibeide.agent.verifyGate.command', 'Shell-команда верификации для VERIFY-GATE (тесты + сборка + линт), запускается в корне рабочей области при завершении хода. Пусто = гейт инертен (проверять нечем). Exit-код 0 = зелёно, иначе красно. Отличается от `runTestsAfterApply.command` (быстрый фидбэк после каждого apply) — здесь полная проверка перед закрытием задачи. Пример: `npm run verify`.'),
		},
		'vibeide.agent.verifyGate.maxAttempts': {
			type: 'number',
			default: 3,
			minimum: 1,
			maximum: 10,
			description: localize('vibeide.agent.verifyGate.maxAttempts', 'Сколько раз VERIFY-GATE в режиме `enforce` вернёт агента на доработку при красной verify-команде, прежде чем ОСТАНОВИТЬ прогон и отдать управление пользователю (защита от бесконечного цикла на неустранимой ошибке). Диапазон 1–10, дефолт 3.'),
		},
		'vibeide.agent.verifyGate.timeoutMs': {
			type: 'number',
			default: 300000,
			minimum: 5000,
			maximum: 1800000,
			description: localize('vibeide.agent.verifyGate.timeoutMs', 'Таймаут verify-команды VERIFY-GATE в миллисекундах. Verify обычно тяжелее быстрых post-apply тестов (сборка + полный прогон), поэтому лимит выше. По истечении команда прерывается и трактуется как непройденная. Диапазон 5000–1800000, дефолт 300000 (5 мин).'),
		},
		// Оптимизация по метрике: цикл «правка → замер → оставить или откатить». В отличие от
		// VERIFY-GATE, отвечающего одним битом «зелено/красно», здесь метрика непрерывная и
		// вопрос другой — стало ли ЛУЧШЕ, чем было.
		'vibeide.agent.optimize.command': {
			type: 'string',
			default: '',
			description: localize('vibeide.agent.optimize.command', 'Команда замера для задач вида «ускорь», «урежь», «подними покрытие»: запускается в корне рабочей области и должна напечатать одно число. Пусто = инструмент `measure_metric` сообщит агенту, что мерить нечем, и попросит задать команду (вместо того чтобы выдумать бенчмарк). Пример: `npm run bench`.'),
		},
		'vibeide.agent.optimize.metric': {
			type: 'string',
			default: '',
			description: localize('vibeide.agent.optimize.metric', 'Как достать число из вывода команды замера. Пусто = число печатается последней строкой (допускаются единицы: `12.4ms`). Иначе — путь к полю JSON, например `results.mean`. Догадок по произвольному тексту нет намеренно: неверно прочитанная метрика хуже отсутствующей.'),
		},
		'vibeide.agent.optimize.direction': {
			type: 'string',
			enum: ['lower', 'higher'],
			enumDescriptions: [
				localize('vibeide.agent.optimize.direction.lower', 'Меньше — лучше: время, размер, число ошибок.'),
				localize('vibeide.agent.optimize.direction.higher', 'Больше — лучше: покрытие, пропускная способность.'),
			],
			default: 'lower',
			description: localize('vibeide.agent.optimize.direction', 'Куда двигать метрику.'),
		},
		'vibeide.agent.optimize.noiseThreshold': {
			type: 'number',
			default: 0.02,
			minimum: 0,
			maximum: 0.5,
			description: localize('vibeide.agent.optimize.noiseThreshold', 'Порог значимости долей от базы: изменения меньше него считаются дрожанием замера, и правка откатывается. Без порога агент «улучшал» бы метрику случайными правками. Дефолт 0.02 (2%); для стабильного замера можно снизить.'),
		},
		'vibeide.agent.optimize.timeoutMs': {
			type: 'number',
			default: 300000,
			minimum: 5000,
			maximum: 1800000,
			description: localize('vibeide.agent.optimize.timeoutMs', 'Бюджет времени на один замер. Одинаковый для всех попыток намеренно: без фиксированного бюджета выигрыш приходит от более долгого прогона, а не от лучшего решения, и попытки перестают быть сравнимыми. По истечении замер прерывается и считается несостоявшимся.'),
		},
		'vibeide.claudeCode.permissionMode': {
			type: 'string',
			enum: ['default', 'plan', 'acceptEdits'],
			default: 'default',
			enumDescriptions: [
				localize('vibeide.claudeCode.mode.default', 'Спрашивать про каждое действие, кроме разрешённых списком.'),
				localize('vibeide.claudeCode.mode.plan', 'Только изучать и предлагать план; правки не выполняются без подтверждения.'),
				localize('vibeide.claudeCode.mode.acceptEdits', 'Правки файлов в рабочей папке без вопроса; команды по-прежнему спрашиваются.'),
			],
			description: localize('vibeide.claudeCode.permissionMode', 'Мост Claude Code: режим разрешений для задач, запущенных с телефона. Режим `bypassPermissions` намеренно недоступен — он снимает подтверждения целиком, а ради них мост и сделан.'),
		},
		'vibeide.claudeCode.allowedTools': {
			type: 'array',
			items: { type: 'string' },
			default: [],
			description: localize('vibeide.claudeCode.allowedTools', 'Мост Claude Code: инструменты, разрешённые без подтверждения (например `Read`, `Grep`). Имя без уточнения разрешает ВСЕ вызовы инструмента — подтверждение по нему больше не придёт никогда.'),
		},
		'vibeide.claudeCode.disallowedTools': {
			type: 'array',
			items: { type: 'string' },
			default: [],
			description: localize('vibeide.claudeCode.disallowedTools', 'Мост Claude Code: инструменты, запрещённые полностью. Запись вида `Bash(rm *)` запрещает только совпадающие вызовы, оставляя остальные.'),
		},
		'vibeide.claudeCode.mirrorReadOnly': {
			type: 'boolean',
			default: false,
			description: localize('vibeide.claudeCode.mirrorReadOnly', 'Мост Claude Code: присылать подтверждения и на читающие инструменты (`Read`, `Grep`, `Glob`). По умолчанию выключено: поток подтверждений на чтение приучает нажимать «Разрешить» не глядя, и это опаснее, чем не спрашивать вовсе.'),
		},
		'vibeide.coupling.historyDays': {
			type: 'number',
			default: 365,
			minimum: 7,
			maximum: 3650,
			description: localize('vibeide.coupling.historyDays', 'Связанность правок: за сколько дней истории искать файлы, которые обычно меняются вместе. Слишком широкое окно тянет в выводы связи давно переписанных модулей, слишком узкое не наберёт статистики.'),
		},
		'vibeide.coupling.maxCommits': {
			type: 'number',
			default: 2000,
			minimum: 50,
			maximum: 20000,
			description: localize('vibeide.coupling.maxCommits', 'Связанность правок: жёсткий потолок числа читаемых коммитов. Защищает от долгой паузы на репозитории с длинной историей.'),
		},
		'vibeide.coupling.maxFilesPerCommit': {
			type: 'number',
			default: 20,
			minimum: 2,
			maximum: 500,
			description: localize('vibeide.coupling.maxFilesPerCommit', 'Связанность правок: коммит, тронувший больше файлов, в подсчёте пар не участвует. Именно массовые коммиты (переименование, автоформат, обновление зависимостей) связывают всё со всем и потому не связывают ничего.'),
		},
		'vibeide.coupling.minPairCommits': {
			type: 'number',
			default: 3,
			minimum: 2,
			maximum: 50,
			description: localize('vibeide.coupling.minPairCommits', 'Связанность правок: сколько раз файлы должны измениться в одном коммите, чтобы считаться парой. Ниже трёх в список попадают случайные совпадения.'),
		},
		'vibeide.coupling.minPairRatio': {
			type: 'number',
			default: 0.3,
			minimum: 0.05,
			maximum: 1,
			description: localize('vibeide.coupling.minPairRatio', 'Связанность правок: какая доля правок файла должна быть совместной. Отсекает «сосед по частому коммиту» — файл, который меняется вместе со всеми просто потому, что его трогают постоянно.'),
		},
		'vibeide.coupling.bugWindowDays': {
			type: 'number',
			default: 180,
			minimum: 7,
			maximum: 1825,
			description: localize('vibeide.coupling.bugWindowDays', 'История починок: за какой период считать исправления багов по файлу. Починкой считается коммит, который и назван починкой, и правит код, — правка одних доков или одних тестов в счёт не идёт.'),
		},
		'vibeide.learning.stuckRepeatsForEasier': {
			type: 'number',
			default: 2,
			minimum: 1,
			maximum: 10,
			description: localize('vibeide.learning.stuckRepeatsForEasier', 'Учебный workspace: сколько раз одна и та же трудность должна повториться в следах уроков, чтобы следующий урок вернулся к ней вместо движения дальше. Дефолт 2 — единичная запинка бывает и от усталости, повтор уже означает пробел. Единица делает возврат мгновенным, но топчется на месте.'),
		},
		'vibeide.learning.cleanRunForHarder': {
			type: 'number',
			default: 2,
			minimum: 1,
			maximum: 10,
			description: localize('vibeide.learning.cleanRunForHarder', 'Учебный workspace: сколько уроков подряд должны пройти без застреваний, чтобы поднять сложность. Дефолт 2. Слишком большое значение оставляет ученика в зоне, где он всё уже умеет, — это иллюзия прогресса, а не обучение.'),
		},
		'vibeide.agent.allowReadOutsideWorkspace': {
			type: 'boolean',
			default: true,
			description: localize('vibeide.agent.allowReadOutsideWorkspace', 'Разрешить read-only инструментам агента (read_file, ls_dir, grep, поиск и т.д.) читать файлы вне открытой рабочей области. On-by-default: запрет всё равно тривиально обходился через run_command + Get-Content, поэтому давал не безопасность, а трение. Выключите, чтобы жёстко ограничить чтение рамками workspace.'),
		},
		'vibeide.agent.allowWriteOutsideWorkspace': {
			type: 'boolean',
			default: false,
			description: localize('vibeide.agent.allowWriteOutsideWorkspace', 'Разрешить изменяющим инструментам агента (edit_file, rewrite_file, create/delete, rename_symbol, extract_function, generate_tests) писать файлы вне открытой рабочей области. Off-by-default — защита от случайной записи в системные файлы и соседние проекты. Включайте осознанно.'),
		},
		'vibeide.agent.externalAccessAllowlist': {
			type: 'array',
			items: { type: 'string' },
			default: [],
			scope: ConfigurationScope.RESOURCE,
			description: localize('vibeide.agent.externalAccessAllowlist', 'Список папок ВНЕ рабочей области, к которым агенту разрешён доступ (гранулярная альтернатива глобальному тогглу). Доступ распространяется на папку и её содержимое. Управляется командами «VibeIDE: Разрешить папку для доступа агента» / «Отозвать». Сессионные разрешения сюда не пишутся (живут до перезагрузки окна).'),
		},
		'vibeide.agent.externalAccessTtlMinutes': {
			type: 'number',
			default: 0,
			minimum: 0,
			scope: ConfigurationScope.RESOURCE,
			markdownDescription: localize('vibeide.agent.externalAccessTtlMinutes', 'Сколько минут живёт разрешение, выданное **на сессию**. `0` — до перезакрытия окна, как раньше.\n\nЗачем ограничивать: разрешение, выданное ради одного файла, иначе остаётся открытым весь рабочий день. Разрешение **на задачу** сроку не подчиняется — оно и так кончается вместе с ходом агента, а разрешение **для проекта** живёт в настройке и снимается только отзывом.'),
		},
		'vibeide.extract.model': {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('vibeide.extract.model', 'Модель для инструмента агента «извлечь по схеме» (`extract_structured`), в форме `провайдер/модель` — например `openRouter/inference-net/schematron-v2-turbo`.\n\nИнструмент берёт страницу и JSON-схему и возвращает данные строго по схеме. Модели извлечения вроде Schematron не принимают инструкций вовсе — поэтому запрос уходит одним сообщением со страницей, без системного промпта, со схемой в `response_format`.\n\nМодель, скрытая из выбора в чате (`"active": false`), здесь подходит: инструмент берёт её прямо из этой настройки.\n\nПусто — инструмент выключен и честно об этом говорит.'),
		},
		'vibeide.council.advisers': {
			type: 'array',
			items: { type: 'string' },
			default: [],
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('vibeide.council.advisers', 'Модели-советники для инструмента «совет моделей», в формате `провайдер/модель` — например `anthropic/claude-sonnet-5`, `minimax/MiniMax-M3`, `deepseek/deepseek-chat`.\n\nВопрос уходит каждому советнику **независимо** (они не видят ответов друг друга), после чего отдельная модель сводит мнения: в чём согласны, в чём расходятся и какой факт закрывает спор, а затем отдельный шаг-ломатель пытается сводку разбить и назвать механическую проверку, которая закрывает спор. Смысл — в разных моделях: одна и та же, спрошенная дважды, соглашается сама с собой.\n\nПусто — инструмент выключен и честно об этом говорит. Стоит N+2 запросов вместо одного, поэтому включается осознанно.'),
		},
		'vibeide.council.summariser': {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('vibeide.council.summariser', 'Модель, которая сводит мнения советников, в формате `провайдер/модель`. Пусто — берётся модель чата.\n\nЛучше выбирать ту, что не входит в список советников: советник, подводящий итог собственной панели, — судья и сторона одновременно.'),
		},
		'vibeide.council.breaker': {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('vibeide.council.breaker', 'Модель-ломатель для отдельного адверсариального шага «совета моделей», в формате `провайдер/модель`. Пусто — берётся сводящая модель.\n\nПосле сводки ломатель получает вопрос, ответы советников и сводку и ищет конкретный сценарий отказа, контрпример или скрытое допущение, а также механическую проверку, которая закроет спор. Лучше ставить модель, не входящую в список советников.'),
		},
		'vibeide.hooks.enabled': {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.RESOURCE,
			markdownDescription: localize('vibeide.hooks.enabled', 'Разрешить проекту выполнять **хуки** из файла `.vibe/hooks.json` вокруг работы агента: перед вызовом инструмента, после него и в конце хода.\n\nХук — обычная команда проекта (линтер, тесты, свой скрипт). Код выхода `2` останавливает действие и передаёт агенту причину; `0` — разрешает, а всё напечатанное уходит агенту заметкой; любой другой код считается **поломкой самого хука** и работу не блокирует.\n\nВыключено по умолчанию: клонирование чужого репозитория не должно означать выполнение его кода. Дополнительно требуется доверие к папке (Workspace Trust). Формат файла — `docs/manuals/hooksSpec.md`.'),
		},
		'vibeide.hooks.geminiDecision.enabled': {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.RESOURCE,
			markdownDescription: localize('vibeide.hooks.geminiDecision.enabled', 'Разрешить хукам вида `gemini-decision` спрашивать модель «опасно? да/нет» через Decisions API провайдера с протоколом `gemini`.\n\nМодель-классификатор (`gemini-decision-2`, Gemini Decision 2 на Decisions API v1beta; по сводке 17.12.2026) отвечает одним словом «да» или «нет»: «да» — отказ, «нет» — разрешено. Если модель недоступна, адрес Decisions API не задан или ответ не разобран, хук **не блокирует** работу — как будто его нет.\n\nВыключено по умолчанию: вопрос уходит во внешний сервис. Адрес запроса и модель провайдер объявляет полем `decisions` (`url` и `model`); без `url` хук считается недоступным.'),
		},
		'vibeide.providers.priceChangeWarningDays': {
			type: 'number',
			default: 14,
			minimum: 0,
			maximum: 365,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('vibeide.providers.priceChangeWarningDays', 'За сколько дней предупреждать о подорожании модели, объявленном в файле провайдера (`costValidUntil` + `costAfter`).\n\nПредупреждение приходит один раз на набор моделей и называет коэффициент — «дороже в 10 раз» видно сразу. `0` отключает предупреждение; цена всё равно пересчитается в момент истечения, а отчёт о расходе останется верным.'),
		},
		'vibeide.hooks.trailLength': {
			type: 'number',
			default: 20,
			minimum: 0,
			maximum: 100,
			scope: ConfigurationScope.RESOURCE,
			markdownDescription: localize('vibeide.hooks.trailLength', 'Сколько недавних вызовов инструментов видит хук в поле `recent`.\n\nСлед нужен для правил на **последовательность**: «прочитать `.env`» и «запустить команду» порознь безобидны, а подряд — это эксфильтрация. Длиннее след — длиннее цепочка, которую можно описать правилом; `0` выключает поле совсем.\n\nЕдут только имена инструментов, пути-цели и сервер: аргументы и командные строки не передаются никогда.'),
		},
		'vibeide.hooks.trailMinutes': {
			type: 'number',
			default: 30,
			minimum: 1,
			maximum: 1440,
			scope: ConfigurationScope.RESOURCE,
			markdownDescription: localize('vibeide.hooks.trailMinutes', 'Сколько минут вызов остаётся в следе `recent` для хуков.\n\nБез срока вчерашнее чтение становится сегодняшней уликой, и правила срабатывают на совпадение. По умолчанию — заметно больше любого одного хода агента.'),
		},
		'vibeide.hooks.sequenceWindowSeconds': {
			type: 'number',
			default: 120,
			minimum: 0,
			maximum: 3600,
			scope: ConfigurationScope.RESOURCE,
			markdownDescription: localize('vibeide.hooks.sequenceWindowSeconds', 'За сколько секунд после чтения секрета сетевой вызов считается связанным с ним.\n\nIDE замечает пару «прочитал `.env` — обратился в сеть»: порознь и то и другое — норма, опасна пара и промежуток. Шире окно — больше ложных пар (сессия, однажды прочитавшая конфиг, помечается надолго); уже — модель, задумавшаяся между вызовами, проходит мимо.\n\nЭто **предупреждение, а не остановка**: агент, честно открывший документацию после конфига, выглядит так же. `0` выключает проверку.\n\nЧисло наше: в отчётах, описывающих такие атаки, порогов не публикуют.'),
		},
		'vibeide.agent.referenceFolders': {
			type: 'array',
			items: { type: 'string' },
			default: [],
			scope: ConfigurationScope.RESOURCE,
			markdownDescription: localize('vibeide.agent.referenceFolders', 'Папки-справочники ВНЕ рабочей области: агент может их **читать, но не изменять** — материалы, заметки, чужие репозитории, на которые вы ссылаетесь.\n\nОтличие от `vibeide.agent.externalAccessAllowlist`: тот список даёт и чтение, и запись. Здесь запись отклоняется всегда, поэтому «не трогай эту папку» перестаёт быть пожеланием в промте и становится настройкой. Доступ распространяется на папку и её содержимое.'),
		},
		'vibeide.agent.sourceFolders': {
			type: 'array',
			items: { type: 'string' },
			default: [],
			scope: ConfigurationScope.RESOURCE,
			markdownDescription: localize('vibeide.agent.sourceFolders', 'Папки-источники ВНУТРИ проекта: агент **читает их, но не изменяет**. Пути указываются относительно корня рабочей папки (`raw`, `docs/sources`) — в проекте с несколькими корнями относительный путь раскрывается в каждом.\n\nДля чего: держать материалы отдельно от выводов. Статьи, стенограммы, выгрузки, чужие тексты лежат неизменными, а знания из них агент пишет в обычные файлы проекта и связывает ссылками. Без такой настройки самое уязвимое место — исходник, который агент как раз читает: перезаписать его нечем помешать, а «не трогай эту папку» в промте остаётся пожеланием.\n\nОтличие от `vibeide.agent.referenceFolders`: тот список про папки ВНЕ рабочей области. Здесь — внутри неё, где агент иначе пишет свободно.'),
		},
		'vibeide.agent.maxLoopIterations': {
			type: 'number',
			default: 0,
			minimum: 0,
			maximum: 200,
			description: localize('vibeide.agent.maxLoopIterations', 'Жёсткий потолок итераций tool-use loop в одном агентском прогоне: при достижении прогон ОБРЫВАЕТСЯ без вопроса. `0` = выкл (дефолт) — управление длиной прогона отдано мягкому `softCheckpointIterations`, который ПАУЗИТСЯ и спрашивает, а не рубит. Диапазон 0–200. Оставьте `0`, если не нужен именно жёсткий аварийный обрыв.'),
		},
		'vibeide.agent.softCheckpointIterations': {
			type: 'number',
			default: 0,
			minimum: 0,
			maximum: 500,
			description: localize('vibeide.agent.softCheckpointIterations', 'Мягкий чекпоинт: после стольких итераций tool-use loop в одном агентском прогоне агент ПАУЗИТСЯ и спросит, продолжать ли (в отличие от жёсткого `maxLoopIterations`, который просто обрывает прогон). Защита от тихого «молочения» десятков шагов. `0` = выкл (дефолт) — прогон без пауз, под стать включённому по умолчанию автопилоту; токеновый чекпоинт при этом тоже спит. Поставьте, например, 25 для контролируемого режима. После подтверждения порог сдвигается на следующий интервал.'),
		},
		'vibeide.agent.softCheckpointTokens': {
			type: 'number',
			default: 1000000,
			minimum: 0,
			maximum: 100000000,
			description: localize('vibeide.agent.softCheckpointTokens', 'Мягкий чекпоинт по токенам: когда расход за ОДИН агентский прогон превышает это число input+output токенов, агент паузится и спрашивает, продолжать ли. Работает вместе с `softCheckpointIterations` (что сработает раньше). `0` = выкл. ВАЖНО: при `softCheckpointIterations = 0` («полная автономия» / счётчик в тулбаре на ∞) токеновый чекпоинт тоже отключается — единый счётчик на `0` означает прогон без пауз. Дефолт 1 000 000.'),
		},
		'vibeide.agent.circuitBreakers.blockRun': {
			type: 'boolean',
			default: true,
			description: localize('vibeide.agent.circuitBreakers.blockRun', 'Не запускать агента, пока сработавший защитный предохранитель («утечка секрета», «запись в закрытый путь») не снят вручную командой «VibeIDE: Предохранители агента». Проверка делается ОДИН раз, на старте прогона: эти предохранители взводятся проверками результата хода, то есть в конце прогона, — внутри уже начатой работы новый не появится, а обрыв на середине оставил бы правки применёнными наполовину. `false` = предохранитель только фиксируется в панели и журнале и ничего не останавливает.'),
		},
		'vibeide.agent.autoDowngradeThreshold': {
			type: 'number',
			default: 6,
			minimum: 0,
			maximum: 50,
			description: localize('vibeide.agent.autoDowngradeThreshold', 'Сколько подряд tool-ошибок (типа `numeric-tool-name`) на одной модели допускается, прежде чем агент принудительно переключит её на XML-fallback формат тулов. `0` = НИКОГДА не переключать — модель всегда остаётся на native function-calling (как в opencode CLI; рекомендуется для способных моделей вроде deepseek/claude/gpt). Дефолт 6. Circuit-breaker (15 подряд ошибок → стоп) не отключается этим ключом.'),
		},
		'vibeide.agent.reprobeAfterSuccesses': {
			type: 'number',
			default: 5,
			minimum: 1,
			maximum: 100,
			description: localize('vibeide.agent.reprobeAfterSuccesses', 'Через сколько успешных XML-tool-call`ов модель, переключённую в XML-fallback, повторно пробуют вернуть на native function-calling (одноразовый probe). Меньше = быстрее восстановление, больше = меньше «дёрганья». Дефолт 5, диапазон 1–100.'),
		},
		'vibeide.plans.toolDriftPause': {
			type: 'string',
			enum: ['always', 'manual-only', 'never'],
			default: 'manual-only',
			enumDescriptions: [
				localize('vibeide.plans.toolDriftPause.always', 'Паузить план при любом межклассовом расхождении инструмента с запланированными для шага.'),
				localize('vibeide.plans.toolDriftPause.manualOnly', 'Паузить только когда автопилот ВЫКЛЮЧЕН; под автопилотом — продолжать с инфо-уведомлением (иначе каждый шаг требует ручного «Возобновить»).'),
				localize('vibeide.plans.toolDriftPause.never', 'Никогда не паузить — только записывать расхождение в журнал активности.'),
			],
			description: localize('vibeide.plans.toolDriftPause', 'Когда паузить персистентный план, если агент вызывает инструмент вне списка `tools` текущего шага. Синонимы одного класса (edit_file ↔ rewrite_file, run_terminal_command ↔ run_command) расхождением НЕ считаются. Дефолт `manual-only`.'),
		},
		'vibeide.specs.driftPause': {
			type: 'string',
			enum: ['always', 'manual-only', 'never'],
			default: 'manual-only',
			enumDescriptions: [
				localize('vibeide.specs.driftPause.always', 'Паузить при любой правке файла вне области `scope` привязанной спеки.'),
				localize('vibeide.specs.driftPause.manualOnly', 'Паузить в режимах «Вручную» и «Принимать правки»; в «Авто» и «Обход» — продолжать с инфо-уведомлением.'),
				localize('vibeide.specs.driftPause.never', 'Никогда не паузить — только показывать инфо-уведомление о выходе за область.'),
			],
			description: localize('vibeide.specs.driftPause', 'Когда паузить реализацию, если тред привязан к утверждённой (`status: approved`) спеке (`boundThreadId` в её PRODUCT.md), а агент правит файл вне объявленной области `scope`. Срабатывает ТОЛЬКО при явной привязке через «Реализовать спеку» и только для edit-инструментов — обычную неспецифицированную работу не трогает. Спека без `scope` границ не задаёт (дрейфа нет). Дефолт `manual-only`.'),
		},
		'vibeide.agent.autoContinueMaxNudges': {
			type: 'number',
			default: 2,
			minimum: 0,
			maximum: 10,
			description: localize('vibeide.agent.autoContinueMaxNudges', 'Сколько раз ПОДРЯД в режимах «Авто» и «Обход» агент автоматически подтолкнёт модель продолжить, если та завершила ход обычным текстом БЕЗ вызова инструмента (частый артефакт слабых tool-calling-моделей через aggregator: проговаривают ход вместо вызова). Счётчик сбрасывается на каждом реально выполненном tool-call (прогресс), поэтому ограничивает только подряд идущие «пустые» текстовые ходы. `0` = выкл (останавливаться сразу). В режимах «Вручную» и «Принимать правки» авто-подталкивания нет — агент останавливается и предлагает кнопку «Продолжить». Дефолт 2.'),
		},
		'vibeide.agent.autoContinueOnQuestion': {
			type: 'number',
			default: QUESTION_AUTO_CONTINUE_DEFAULT,
			minimum: 0,
			maximum: 10,
			description: localize('vibeide.agent.autoContinueOnQuestion', 'Только для прогонов без человека (пайплайны, HTTP API, Telegram): сколько раз подряд отвечать модели на её вопрос; 0 — без лимита. В чате с человеком ход с вопросом всегда ждёт ответа'),
		},
		'vibeide.agent.scanTimeoutMs': {
			type: 'number',
			default: 10000,
			minimum: 1000,
			maximum: 120000,
			description: localize('vibeide.agent.scanTimeoutMs', 'Бюджет по времени (мс) для широких файловых сканов агента — `glob`, `search_pathnames_only`, `get_dir_tree`. Защищает Extension Host от зависания на огромном/корневом дереве: по истечении бюджета поиск возвращает частичный результат с пометкой «обрезано». Дефолт 10000 (10с), диапазон 1000–120000.'),
		},
	},
});
