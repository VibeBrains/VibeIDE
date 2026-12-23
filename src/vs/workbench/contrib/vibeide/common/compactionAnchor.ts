/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Блок `<task_source>` для сводки старой части переписки.
 *
 * После сжатия истории исходное сообщение с задачей уходит в пересказ, и модель теряет
 * требования, по которым её проверяют. Бриф лежит на диске отдельным файлом, поэтому вернуть
 * его в промпт дешевле, чем хранить всю переписку.
 */

/** Потолок текста брифа в блоке; обёртка и путь считаются отдельно в резерве бюджета. */
export const TASK_SOURCE_MAX_CHARS = 6000;

/** Потолок заметки «что сохранить»: произвольный текст иначе раздул бы сводку. */
export const PRESERVE_NOTE_MAX_CHARS = 2000;

/** Заголовки, теги и хвост обрезки; входят в резерв бюджета рядом с лимитами текста. */
export const TASK_SOURCE_WRAPPER_MAX_CHARS = 512;

export interface CompactionTaskSource {
	readonly text: string;
	readonly path: string;
}

function truncateAtLine(text: string, maxChars: number, tail: string): string {
	if (text.length <= maxChars) { return text; }
	const head = text.slice(0, maxChars);
	const lastBreak = head.lastIndexOf('\n');
	// Режем по границе строки: обрывок строки модель прочитает как повреждённый текст
	const cut = lastBreak > 0 ? head.slice(0, lastBreak) : head;
	return `${cut}\n${tail}`;
}

/**
 * Собрать блок из брифа и необязательной заметки «что сохранить».
 *
 * Пустой ввод даёт пустую строку: блок без содержания только тратил бы бюджет.
 */
export function buildTaskSourceBlock(source: CompactionTaskSource | undefined, preserveNote?: string): string {
	const briefText = source?.text.trim() ?? '';
	const note = preserveNote?.trim() ?? '';
	if (!briefText && !note) { return ''; }

	const sections: string[] = [];
	if (briefText) {
		const path = source?.path.trim() || 'файл брифа';
		const body = truncateAtLine(briefText, TASK_SOURCE_MAX_CHARS, `бриф обрезан, полный текст — ${path}`);
		sections.push(`Бриф задачи (полный текст — ${path}):\n${body}`);
	}
	if (note) {
		const body = truncateAtLine(note, PRESERVE_NOTE_MAX_CHARS, 'заметка обрезана');
		sections.push(`Что сохранить после сжатия:\n${body}`);
	}
	return `<task_source>\n${sections.join('\n\n')}\n</task_source>`;
}

/** Потолок заранее подготовленного резюме хода: вписывается в бюджет тела `<chat_summary>`. */
export const PRE_SUMMARY_MAX_CHARS = 2400;

/** Потолок одной реплики/шага в резюме: длинный вывод инструмента не должен съесть весь блок. */
export const PRE_SUMMARY_EXCERPT_MAX_CHARS = 320;

/** Потолок исходной цели в резюме: её читают первой, поэтому она длиннее обычного шага. */
export const PRE_SUMMARY_GOAL_MAX_CHARS = 800;

/** Сколько последних шагов называем поимённо, прежде чем сказать «и ещё N». */
export const PRE_SUMMARY_MAX_STEPS = 10;

export interface CompactionThreadMessage {
	readonly role: string;
	readonly text: string;
	/** Уточнение роли — имя инструмента, статус шага. */
	readonly label?: string;
	/** Системная подсказка/нудж: не часть задачи человека и в резюме не идёт. */
	readonly synthetic?: boolean;
}

const ROLE_LABELS: Readonly<Record<string, string>> = {
	user: 'Пользователь',
	assistant: 'Ассистент',
	tool: 'Инструмент',
	plan: 'План',
	review: 'Ревью',
	checkpoint: 'Точка сохранения',
};

function flattenText(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

function excerpt(text: string, maxChars: number): string {
	const flat = flattenText(text);
	return flat.length > maxChars ? `${flat.slice(0, maxChars)}…` : flat;
}

function capSummary(text: string, maxChars: number): string {
	if (text.length <= maxChars) { return text; }
	return text.slice(0, Math.max(0, maxChars - 1)) + '…';
}

/**
 * Заранее собрать резюме шагов треда — до того, как компакция срежет старую часть истории.
 *
 * Порядок важен: цель (первое сообщение человека) стоит первой и не теряется при обрезке, а
 * шаги добавляются от свежих к старым, пока хватает бюджета. `extraBlock` (например, блок
 * пере-подхвата незавершённых целей из `vibeSubagentHandoffStore`) идёт следом и тоже входит
 * в общий потолок. Пустой ввод без цели, шагов и блока даёт пустую строку.
 */
export function buildPreCompactionSummary(messages: readonly CompactionThreadMessage[], extraBlock?: string): string {
	const extra = extraBlock?.trim() ?? '';
	const meaningful = messages
		.map(message => ({ ...message, text: flattenText(message.text ?? '') }))
		.filter(message => !message.synthetic && message.text.length > 0);
	if (meaningful.length === 0 && !extra) { return ''; }

	const goalIndex = meaningful.findIndex(message => message.role === 'user');
	const goal = goalIndex >= 0 ? meaningful[goalIndex] : undefined;
	const steps = meaningful.filter((_, index) => index !== goalIndex);

	const lines: string[] = ['Заранее подготовленная сводка хода:'];
	if (goal) {
		lines.push(`Цель: ${excerpt(goal.text, PRE_SUMMARY_GOAL_MAX_CHARS)}`);
	}

	const header = lines.join('\n');
	const extraPart = extra ? `\n\n${extra}` : '';
	const fixedLength = header.length + extraPart.length;
	const stepBudget = PRE_SUMMARY_MAX_CHARS - fixedLength - 64;
	const shownSteps: string[] = [];
	if (steps.length > 0 && stepBudget > 0) {
		const candidates = steps.slice(-PRE_SUMMARY_MAX_STEPS);
		let used = 0;
		let omitted = steps.length - candidates.length;
		for (let i = candidates.length - 1; i >= 0; i--) {
			const step = candidates[i];
			const role = ROLE_LABELS[step.role] ?? step.role;
			const who = step.label ? `${role} (${step.label})` : role;
			const line = `• ${who}: ${excerpt(step.text, PRE_SUMMARY_EXCERPT_MAX_CHARS)}`;
			if (used + line.length + 1 > stepBudget) {
				omitted += i + 1;
				break;
			}
			shownSteps.push(line);
			used += line.length + 1;
		}
		shownSteps.reverse();
		if (omitted > 0) {
			shownSteps.unshift(`…ещё ${omitted} шагов опущено`);
		}
	}
	const stepsPart = shownSteps.length > 0 ? `\nШаги хода:\n${shownSteps.join('\n')}` : '';
	return capSummary(`${header}${stepsPart}${extraPart}`.trim(), PRE_SUMMARY_MAX_CHARS);
}
