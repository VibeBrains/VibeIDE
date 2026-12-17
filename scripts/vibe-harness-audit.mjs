#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Аудит харнеса агента: чем харнес платит за каждый запрос и что он предписывает модели.
//
// Меряет исходники и собранные модули `out/`, ничего не оценивает «на глаз» и ничего не меняет.
// Ориентиры справа — чужие замеры (HarnessTax, arXiv:2612.05657; Unhobbling, claude.dev 08.12.2026),
// не наши: своя цифра рядом с ними — повод для прогона, а не приговор. Разбор источников:
// docs/knowledge/agentCollaboration/harnessTaxAndUnhobbling.md
//
// Запуск: `npm run vibe:harness-audit` (сначала `npm run transpile-client` — вес схем берётся из `out/`).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = file => path.relative(repoRoot, file).split(path.sep).join('/');

const read = file => fs.readFileSync(path.join(repoRoot, file), 'utf8');
const exists = file => fs.existsSync(path.join(repoRoot, file));

/** `N` из строки вида `export const NAME = N` — с `_` в разделителях. */
function constOf(text, name) {
	const match = new RegExp(`(?:const|let)\\s+${name}\\s*(?::[^=]+)?=\\s*([\\d_]+)`).exec(text);
	return match ? Number(match[1].replaceAll('_', '')) : undefined;
}

/** `default:` внутри блока настройки `[SETTING]: { ... }`. */
function settingDefault(text, setting) {
	const start = text.indexOf(setting);
	if (start < 0) { return undefined; }
	const end = text.indexOf('\n\t\t},', start);
	const block = text.slice(start, end < 0 ? start + 800 : end);
	const match = /default:\s*([-\w.]+)/.exec(block);
	return match ? match[1] : undefined;
}

function linesMatching(file, regex) {
	if (!exists(file)) { return undefined; }
	const hits = [];
	read(file).split('\n').forEach((line, index) => {
		if (regex.test(line)) { hits.push({ line: `${rel(path.join(repoRoot, file))}:${index + 1}`, text: line.trim().slice(0, 150) }); }
	});
	return hits;
}

const fmt = value => value === undefined ? '—' : value.toLocaleString('ru-RU');

/** «1 строка», «2 строки», «5 строк» — только для существительных женского рода на -а. */
const lines = count => `${fmt(count)} ${count % 10 === 1 && count % 100 !== 11 ? 'строка' : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 'строки' : 'строк'}`;

const rows = [];
const say = (what, ours, reference) => rows.push({ what, ours, reference });

// ── 1. Инструменты и вес схем ───────────────────────────────────────────────────────────────────
const toolsIndex = 'src/vs/workbench/contrib/vibeide/common/prompt/tools/index.ts';
const toolCount = (read(toolsIndex).match(/^\t[a-z_]+: [A-Z_]+_TOOL,?$/gm) ?? []).length;
const coreTools = (read('src/vs/workbench/contrib/vibeide/common/prompt/toolBudget.ts').match(/CORE_TOOL_NAMES[^=]*=\s*\[([^\]]*)\]/)?.[1].match(/'([a-z_]+)'/g) ?? []).length;

let schemaChars = 'нет `out/` — сначала `npm run transpile-client`';
let schemaTotal;
let heaviest = [];
try {
	const outPrompt = path.join(repoRoot, 'out', 'vs', 'workbench', 'contrib', 'vibeide', 'common', 'prompt');
	const { builtinToolDefs } = await import(pathToFileURL(path.join(outPrompt, 'tools', 'index.js')).href);
	// Мерка та же, что у разбиения (`toolSchemaChars`): JSON имени, описания и параметров, какой уходит провайдеру.
	// `tool_search` не считается: его схема уходит только вместе с отложенными.
	const { toolSchemaChars, TOOL_SEARCH_TOOL_NAME } = await import(pathToFileURL(path.join(outPrompt, 'toolDeferral.js')).href);
	const weights = Object.values(builtinToolDefs)
		.filter(tool => tool.name !== TOOL_SEARCH_TOOL_NAME)
		.map(tool => ({ name: tool.name, chars: toolSchemaChars(tool) }));
	const total = weights.reduce((sum, tool) => sum + tool.chars, 0);
	schemaTotal = total;
	schemaChars = `≈${total.toLocaleString('ru-RU')} знаков (≈${Math.round(total / 4).toLocaleString('ru-RU')} токенов)`;
	heaviest = weights.sort((a, b) => b.chars - a.chars).slice(0, 6);
} catch {
	// остаётся подсказка собрать out/
}

const deferral = read('src/vs/workbench/contrib/vibeide/common/prompt/toolDeferral.ts');
const threshold = constOf(deferral, 'DEFAULT_TOOL_SEARCH_THRESHOLD_CHARS');
const behavior = read('src/vs/workbench/contrib/vibeide/common/vibeAgentBehaviorConfiguration.ts');
say('Встроенных инструментов в реестре', String(toolCount), 'Pi решает те же задачи четырьмя; курс — меньше 30 в наборе');
say('Никогда не откладываются (ядро)', String(coreTools), '—');
say('Вес описаний встроенных схем', schemaChars, 'незванные схемы = 9–31% цены на коротких задачах');
say('Порог отложенной загрузки (`vibeide.agent.toolSearchThresholdChars`)', threshold ? threshold.toLocaleString('ru-RU') : '—', '—');
const toolSearchDefault = /TOOL_SEARCH_SETTING\]:\s*\{[\s\S]*?default:\s*'(\w+)'/.exec(behavior)?.[1];
say('Режим по умолчанию (`vibeide.agent.toolSearch`)', toolSearchDefault ?? '—', '—');

// ── 2. Вывод инструментов ──────────────────────────────────────────────────────────────────────
const prompts = read('src/vs/workbench/contrib/vibeide/common/prompt/prompts.ts');
const runner = read('src/vs/workbench/contrib/vibeide/browser/vibeSubagentRunnerService.ts');
const terminalCap = constOf(prompts, 'MAX_TERMINAL_CHARS');
say('Кап вывода команды (`MAX_TERMINAL_CHARS`)', terminalCap ? `≈${terminalCap.toLocaleString('ru-RU')} знаков (≈${Math.round(terminalCap / 4).toLocaleString('ru-RU')} токенов)` : '—', 'кап 2 000 токенов: −14…−26% цены, успех не меняется');
say('Кап вывода инструмента субагенту', fmt(constOf(runner, 'SUBAGENT_TOOL_RESULT_MAX_CHARS')), 'тот же ориентир');
say('Строк на чтение файла по умолчанию', fmt(constOf(prompts, 'READ_FILE_DEFAULT_LINE_LIMIT')), '—');
say('Окно большого файла (`READ_FILE_LARGE_FILE_WINDOW_CHARS`)', fmt(constOf(prompts, 'READ_FILE_LARGE_FILE_WINDOW_CHARS')), '—');

// ── 3. Компакция ────────────────────────────────────────────────────────────────────────────────
const settings = read('src/vs/workbench/contrib/vibeide/common/vibeideGlobalSettingsConfiguration.ts');
const filter = read('src/vs/workbench/contrib/vibeide/common/vibeContextFilterService.ts');
const convert = read('src/vs/workbench/contrib/vibeide/browser/convertToLLMMessageService.ts');
const multiplier = /budgetMultiplier = [^;?]+\? ([\d.]+) : ([\d.]+)/.exec(convert);
say('Сводка истории с доли окна (`budgetMultiplier`)', multiplier ? `${multiplier[2]} (локальная модель ${multiplier[1]})` : '—', 'ранняя компакция: +1.47–1.70× цены, время ×1.6; окно 1M без компакции — без разницы');
say('Заглушки старых результатов с токенов (`vibeide.chat.compactToolResultsAtTokens`)', fmt(Number(settingDefault(settings, "'vibeide.chat.compactToolResultsAtTokens'"))), 'тот же ориентир');
say('Фильтр контекста с доли окна (`vibeide.context.filterThresholdPct`)', `${fmt(Number(settingDefault(filter, "'vibeide.context.filterThresholdPct'")))}%`, 'тот же ориентир');

// ── 4. Исполнение ───────────────────────────────────────────────────────────────────────────────
const constants = read('src/vs/workbench/contrib/vibeide/common/prompt/tools/_constants.ts');
say('Таймаут команды бездействия, с (`MAX_TERMINAL_INACTIVE_TIME`)', String(constOf(constants, 'MAX_TERMINAL_INACTIVE_TIME') ?? '—'), 'зависшая команда без таймаута стоила Pi 7.5 часа');
const adapter = read('src/vs/workbench/contrib/vibeide/electron-main/llmMessage/aiSdkAdapter.ts');
const requestLimitDefault = settingDefault(behavior, "'vibeide.agent.maxRequestBytes'");
say('Проверка байтов запроса ДО отправки', /requestSizeExceeded\(/.test(adapter) ? `до отправки, предел \`vibeide.agent.maxRequestBytes\` = ${requestLimitDefault ?? '—'} (0 — выключено)` : 'после ответа (413 разбирается постфактум)', 'лимит 30 MB запроса: 4 из 70 прогонов Pi упёрлись в него');

// ── 5. Предписания модели ───────────────────────────────────────────────────────────────────────
// Бустер — это выделение: латиница капсом, кириллица капсом или капсом с «ь». Строчные `must` и
// `always` в связном тексте — обычные слова, не усиление, и не считаются.
const BOOSTER = /\b(IMPORTANT|MUST|CRITICAL|NEVER|ALWAYS)\b|ВАЖНО|ОБЯЗАТЕЛЬНО|НИКОГДА|ВСЕГДА|КРИТИЧНО|ЗАПРЕЩЕНО|ОБЯЗАН/;
const RITUAL = /double[- ]check|re-?verify|re-?read|перепровер|убедись|проверь (?:ещё|снова)|сверяйся/i;
const DELEGATE = /делегир|субагент|subagent|delegat/i;
const promptFiles = [
	'src/vs/workbench/contrib/vibeide/common/prompt/prompts.ts',
	'src/vs/workbench/contrib/vibeide/common/prompt/tools/vibe_complete.ts',
	'src/vs/workbench/contrib/vibeide/common/agentNudges.ts',
	'src/vs/workbench/contrib/vibeide/common/autopilotNudge.ts',
];
// Ритуалы ищутся там, куда смотрит модель: `autopilotNudge.ts` исключён — его единственное
// совпадение лежит в комментарии о повторной проверке задачи, а не в тексте подсказки.
const ritualFiles = promptFiles.slice(0, 3);
const boosters = promptFiles.flatMap(file => linesMatching(file, BOOSTER) ?? []);
const rituals = ritualFiles.flatMap(file => linesMatching(file, RITUAL) ?? []);
const delegates = ritualFiles.flatMap(file => linesMatching(file, DELEGATE) ?? []);
say('Бустеры капсом (IMPORTANT/MUST/КРИТИЧНО…) в промптах', `${lines(boosters.length)} в ${promptFiles.length} файлах`, 'бустер = +11% цены без gains');
say('Ритуалы «перепроверь» в промптах', lines(rituals.length), 'ритуал = +23% цены без gains');
say('Обязательная делегация в промптах', `${lines(delegates.length)} с упоминанием делегирования (без проверки, предписание ли это)`, 'обязательная делегация = +55% цены');
say('Журнал неявной обратной связи', /_logImplicitFeedback\('step-retry'/.test(read('src/vs/workbench/contrib/vibeide/browser/chatThreadService.ts')) ? 'да (перезапуск шага, смена модели на зависшем ходе, экстренная остановка)' : 'нет', 'повтор и переспрос — сигнал сбоя, который никто не записывал');
say('Токены схем отдельно в журнале расхода', /schemaTokens: usage\.schemaTokensEst/.test(runner) ? 'да (`schemaTokens` в дневных корзинах и итогах)' : 'нет', '—');
say('Субагенту видны его лимиты', /subagentBudgetNote\(/.test(runner) ? 'да (в хвосте после результата инструмента)' : 'нет', 'лимит, о котором модель не знает, обрывает работу: 41% против 100%');

// ── Вывод ────────────────────────────────────────────────────────────────────────────────────────
const width = Math.max(...rows.map(row => row.what.length)) + 2;
const line = '─'.repeat(width + 46);
console.log('Аудит харнеса агента VibeIDE (замер по исходникам; ориентиры — чужие замеры)\n');
console.log(line);
for (const row of rows) {
	console.log(`${row.what.padEnd(width)}│ ${row.ours}`);
	console.log(`${''.padEnd(width)}│   ориентир: ${row.reference}`);
}
console.log(line);
if (heaviest.length) {
	console.log('Тяжелейшие схемы:');
	for (const tool of heaviest) { console.log(`  ${tool.name.padEnd(28)} ${tool.chars.toLocaleString('ru-RU')} знаков`); }
}
if (schemaTotal !== undefined && threshold) {
	console.log(`\nВстроенные схемы (${schemaTotal.toLocaleString('ru-RU')}) ${schemaTotal > threshold ? 'ВЫШЕ' : 'НИЖЕ'} порога (${threshold.toLocaleString('ru-RU')}): без MCP в режиме «авто» ${schemaTotal > threshold ? 'часть схем откладывается' : 'не откладывается ни одна — все уходят каждым запросом'}.`);
}
if (rituals.length) {
	console.log('\nРитуалы:');
	for (const hit of rituals) { console.log(`  ${hit.line}\n    ${hit.text}`); }
}
