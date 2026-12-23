/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import type { PlanGoalDriftFinding } from './planGoalDrift.js';

/**
 * Service messages the agent loop sends the model as a user turn (`isSyntheticNudge`)
 *
 * They are for the model, not for the person, and the chat shows each one folded: the headline in view, the text on click
 * Every text starts with «<emoji> <ЯРЛЫК>:», and that headline is all the folded line shows — `nudgeHeadlineOf` reads it
 * One module keeps the texts, so a new one is written next to the others and the format test sees it
 */

/** How long a headline may get before it is cut */
const NUDGE_HEADLINE_MAX_CHARS = 60;

/** The folded line of a service message: its label before the first colon, or its first line cut short */
export function nudgeHeadlineOf(text: string): string {
	const firstLine = text.trimStart().split('\n', 1)[0] ?? '';
	const colon = firstLine.indexOf(':');
	const label = (colon > 0 ? firstLine.slice(0, colon) : firstLine).trim();
	return label.length > NUDGE_HEADLINE_MAX_CHARS ? `${label.slice(0, NUDGE_HEADLINE_MAX_CHARS - 1)}…` : label;
}

/** The action executed by the agent falls outside the approved task plan (see `planGoalDrift.ts`) */
export function goalDriftNudge(finding: PlanGoalDriftFinding): string {
	let why: string;
	switch (finding.kind) {
		case 'tool-outside-plan':
			why = `инструмент «${finding.toolName}» не предусмотрен планом (в плане: ${finding.plannedTools.length > 0 ? finding.plannedTools.join(', ') : 'инструменты не перечислены'})`;
			break;
		case 'file-outside-plan':
			why = `файл «${finding.target ?? '?'}» не входит в файлы плана (в плане: ${finding.plannedFiles.join(', ')})`;
			break;
		case 'mcp-outside-allowlist':
			why = `MCP-инструмент «${finding.toolName}»${finding.mcpServerName ? ` сервера «${finding.mcpServerName}»` : ''} вне разрешённых планом`;
			break;
	}
	const steps = finding.stepNumbers.length > 0 ? `шаг(и) ${finding.stepNumbers.join(', ')}` : 'план';
	return `⚠️ ДРЕЙФ ЦЕЛИ: ${why}. Действие расходится с планом задачи (${steps}). Вернись к следующему шагу плана и не расширяй работу самовольно. Если без этого действия задачу не выполнить — назови причину одной строкой и продолжи; если это шаг в сторону — остановись и вернись к плану.`;
}

/** The project's verify command failed after the agent changed files */
export function verifyGateNudge(command: string, exitCode: number | null | undefined, attempt: number, maxAttempts: number, output: string): string {
	return `⛔ VERIFY-GATE: команда «${command}» завершилась с ошибкой (exit ${exitCode ?? 'timeout'}). Задача НЕ считается выполненной — не вызывай vibe_complete, пока не станет зелёно. Исправь причину и продолжай работу инструментами (попытка ${attempt} из ${maxAttempts}).\n\nВывод команды:\n${output}`;
}

/**
 * The page broke the quality floor after the agent's edits
 * The UI-map reminder goes only to a project that has the map: advice to open a missing file teaches to skip the rest
 */
export function designHookNudge(findingLines: string, attempt: number, hasUiKit: boolean): string {
	const uiKitReminder = hasUiKit
		? '\n\nПеред тем как чинить: если правка требует элемента интерфейса, найдите его в карте UI (.vibe/design/uiKit.md) и используйте существующий, а не заводите новый.'
		: '';
	return `⛔ DESIGN-HOOK: страница после правок нарушает пол качества — это дефекты, а не вкус. Задача НЕ закрыта: исправь и продолжай инструментами (попытка ${attempt}).\n\n${findingLines}${uiKitReminder}\n\nЕсли что-то из перечисленного — намеренный выбор продукта, впиши правило в раздел «Детектор» файла .vibe/design/design.md с причиной, а не игнорируй молча.`;
}

/** The text written in this turn failed the slop check */
export function slopGateNudge(attempt: number, maxAttempts: number, details: string): string {
	return localize('vibeide.slopGate.corrective', "⛔ НЕЙРОСЛОП: текст, записанный в этом ходе, не прошёл проверку — попытка {0} из {1}. Перепиши найденное и продолжай инструментами.\n\n{2}\n\nНе добавляй фактов, чисел, имён и источников, которых нет в исходном тексте, и не меняй смысл. Порядок правки — в навыке anti-slop.", attempt, maxAttempts, details);
}

/** A tool tag in XML the parser could not extract */
export const XML_REPAIR_NUDGE = '⚙️ Авто-исправление: твой предыдущий tool-call был в некорректном/обрезанном XML и не распознан. Переотправь РОВНО ОДИН валидный tool-call в каноническом формате. Если инструмент не нужен — ответь обычным текстом.';

/** A tool call written as text in markup the IDE did not recognise */
export function unparsedToolCallNudge(): string {
	return localize('vibeide.agent.retryUnparsedToolCall', '⚙️ Вызов инструмента не выполнен: он пришёл текстом, в разметке, которую IDE не разобрала. Повтори этот же вызов через механизм вызова инструментов, в формате из системных инструкций, — не текстом ответа.');
}

/** Тред без человека: модель закончила ход вопросом, отвечать некому */
export const QUESTION_NUDGE = '⚙️ Авто-продолжение: ты завершил ход вопросом, но в этом треде нет человека, который ответит. Прими решение самостоятельно (выбери разумный вариант по умолчанию, зафиксируй его одной строкой) и продолжай работу инструментами. Не жди подтверждения.';

/** Автономный режим: ход пришёл пустым, скорее всего сбой доставки ответа */
export const EMPTY_TURN_NUDGE = '⚙️ Авто-продолжение: твой предыдущий ход пришёл ПУСТЫМ (ни текста, ни вызова инструмента) — вероятно, сбой доставки ответа. Продолжай выполнение задачи с того места, где остановился: вызови следующий нужный инструмент или дай финальный ответ.';

/**
 * Автономный режим: ход кончился текстом вместо вызова инструмента
 *
 * The completion branch goes first and is the default reading: a weak caller takes the first imperative as the instruction
 * And loses the condition attached to it
 * The old wording opened with «НЕ закончена — продолжай» and closed with «прими разумное решение сам и продолжай»,
 * The freshest line in context, read as a licence to invent: MiniMax answered a finished task with fabricated files
 * See docs/knowledge/chatUx/chatInterruptAndInject.md
 */
export const TEXT_TURN_NUDGE = '⚙️ Авто-продолжение: ход не закрывается текстом — только вызовом инструмента.\n\n'
	+ 'Задача выполнена → вызови `vibe_complete`. Это единственный способ закончить; выполненной считается задача, у которой правки применены, сборка и тесты проходят и шагов не осталось.\n\n'
	+ 'Задача НЕ выполнена → продолжай ровно её: вызови нужный инструмент.\n\n'
	+ 'ЗАПРЕЩЕНО: придумывать новую работу, о которой не просили; создавать файлы «на всякий случай»; выдумывать данные, которых нет в проекте. Если не знаешь, что делать дальше, — значит работа закончена: вызывай `vibe_complete`. Если для ПОСТАВЛЕННОЙ задачи не хватает данных — выбери разумный вариант из тех, что уже известны из проекта, назови его одной строкой и продолжай.';

/** Подсказка тегов завершения для модели в XML-режиме: tool_choice её не заставит */
export const XML_COMPLETE_HINT = '\n\nТы в XML-режиме инструментов: чтобы ЗАВЕРШИТЬ ход, выведи РОВНО это и больше ничего —\n<vibe_complete>\n<summary>что сделано, 1–3 предложения</summary>\n</vibe_complete>';
