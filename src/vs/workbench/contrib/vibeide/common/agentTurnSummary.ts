/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AuditEvent } from './auditLogService.js';

/**
 * «Что сделано / почему / что осталось» по журналу аудита одного треда и его диффу.
 *
 * Дневной дайджест рассказывает, что случилось, пока человека не было, и считает прогоны.
 * Здесь другой вопрос — по конкретному ходу: какие шаги закрыты, какие причины к этому привели
 * и что осталось на столе. Текст собирается только из записей журнала и git-статистики: журнал
 * не хранит содержимое переписки, поэтому «почему» — это причины и исходы из событий, а не
 * пересказ ответов модели.
 *
 * Чистая функция: тот же текст показывается в редакторе и годится для отчёта/теста.
 */

/** Сколько действий называем поимённо в каждом разделе, прежде чем свернуть в счёт. */
const MAX_NAMED_LINES = 12;

/** Сколько файлов перечисляем в разделе диффа. */
const MAX_DIFF_FILES = 12;

/** Потолок одной строки события в сводке. */
const LINE_TEXT_LIMIT = 140;

/** Инструменты, которые меняют файлы: именно их вызовы считаем сделанной работой. */
const WRITE_TOOLS: ReadonlySet<string> = new Set([
	'edit_file',
	'rewrite_file',
	'create_file_or_folder',
	'delete_file_or_folder',
	'write_file',
]);

export interface TurnSummaryDiffFile {
	readonly path: string;
	/** Сколько строк задето по `git diff --stat`; `undefined` для бинарного файла. */
	readonly changes?: number;
	readonly binary?: boolean;
}

export interface TurnSummaryDiff {
	readonly available: boolean;
	readonly filesChanged: number;
	readonly insertions: number;
	readonly deletions: number;
	readonly files: readonly TurnSummaryDiffFile[];
}

export interface AgentTurnSummary {
	readonly threadId: string;
	readonly events: readonly AuditEvent[];
	readonly done: readonly string[];
	readonly reasons: readonly string[];
	readonly remaining: readonly string[];
	/** Файлы, которые журнал назвал затронутыми (инструменты, apply и т. п.). */
	readonly touchedFiles: readonly string[];
	readonly diff: TurnSummaryDiff;
	readonly replies: number;
	readonly models: readonly string[];
}

export interface AgentTurnSummaryInput {
	readonly threadId: string;
	readonly events: readonly AuditEvent[];
	/** Вывод `git diff --stat`; нет — раздел диффа остаётся пустым. */
	readonly diffStatText?: string;
}

function shorten(text: string, limit: number): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

function metaText(event: AuditEvent, key: string): string | undefined {
	const value = event.meta?.[key];
	if (typeof value === 'string' && value.trim()) { return value.trim(); }
	if (typeof value === 'number' && Number.isFinite(value)) { return String(value); }
	if (typeof value === 'boolean') { return String(value); }
	return undefined;
}

/** Событие принадлежит треду: у кого-то это `traceId`, у prompt/reply — `meta.threadId`. */
export function auditEventBelongsToThread(event: AuditEvent, threadId: string): boolean {
	return event.traceId === threadId
		|| event.actorId === threadId
		|| metaText(event, 'threadId') === threadId;
}

/**
 * Разобрать вывод `git diff --stat`.
 *
 * Числа берём только из итоговой строки (`N files changed, …`): знаки `+`/`−` в строках файлов
 * git масштабирует под ширину вывода, и считать их за строки кода значило бы выдать картинку за
 * точное число. Для строки файла сохраняем колонку «всего изменено», она полезна как ориентир.
 */
export function parseGitDiffStat(text: string | undefined): TurnSummaryDiff {
	const empty: TurnSummaryDiff = { available: false, filesChanged: 0, insertions: 0, deletions: 0, files: [] };
	if (!text || !text.trim()) { return empty; }

	let filesChanged = 0;
	let insertions = 0;
	let deletions = 0;
	let sawSummary = false;
	const files: TurnSummaryDiffFile[] = [];

	for (const rawLine of text.split(/\r?\n/)) {
		const summary = /^\s*(\d+) files? changed(?:,\s*(\d+) insertions?\(\+\))?(?:,\s*(\d+) deletions?\(-\))?/.exec(rawLine);
		if (summary) {
			sawSummary = true;
			filesChanged = Number(summary[1]);
			insertions = summary[2] ? Number(summary[2]) : 0;
			deletions = summary[3] ? Number(summary[3]) : 0;
			continue;
		}
		const fileLine = /^\s*(.+?)\s+\|\s+(Bin|\d+)/.exec(rawLine);
		if (!fileLine) { continue; }
		const path = fileLine[1].trim().replace(/^"|"$/g, '');
		// Сокращённые и переименованные пути не разбираем: имя важнее красоты строки
		if (!path || path.includes('...') || path.includes('=>')) { continue; }
		files.push(fileLine[2] === 'Bin'
			? { path, binary: true }
			: { path, changes: Number(fileLine[2]) });
	}

	if (!sawSummary && files.length === 0) { return empty; }
	return {
		available: true,
		filesChanged: sawSummary ? filesChanged : files.length,
		insertions,
		deletions,
		files,
	};
}

function pushUnique(target: string[], seen: Set<string>, line: string): void {
	const key = line.trim();
	if (!key || seen.has(key)) { return; }
	seen.add(key);
	target.push(key);
}

/**
 * Собрать сводку хода из событий журнала аудита и статистики диффа.
 *
 * Каждое событие раскладывается по одному из трёх разделов: что сделано, почему так вышло,
 * что осталось. Неизвестные действия не выдумываются в строки — они просто не попадают в отчёт.
 */
export function buildTurnSummary(input: AgentTurnSummaryInput): AgentTurnSummary {
	const { threadId } = input;
	const events = input.events
		.filter(event => auditEventBelongsToThread(event, threadId))
		.slice()
		.sort((a, b) => a.ts - b.ts);

	const done: string[] = [];
	const reasons: string[] = [];
	const remaining: string[] = [];
	const doneSeen = new Set<string>();
	const reasonSeen = new Set<string>();
	const remainingSeen = new Set<string>();
	const touchedFiles: string[] = [];
	const touchedSeen = new Set<string>();
	const pendingRequests = new Set<string>();
	const modelsSet = new Set<string>();
	let fallbackPrompts = 0;
	let fallbackReplies = 0;
	let replies = 0;
	let planStepsTotal: number | undefined;
	let planStepsDone = 0;

	for (const event of events) {
		const files = event.files ?? [];
		for (const file of files) {
			pushUnique(touchedFiles, touchedSeen, file);
		}

		switch (event.action) {
			case 'prompt': {
				const requestId = metaText(event, 'requestId');
				if (requestId) { pendingRequests.add(requestId); } else { fallbackPrompts++; }
				break;
			}
			case 'reply': {
				replies++;
				const requestId = metaText(event, 'requestId');
				if (requestId) { pendingRequests.delete(requestId); } else { fallbackReplies++; }
				break;
			}
			case 'llm_turn': {
				const requested = event.model;
				const answered = metaText(event, 'answeredModel');
				if (answered) { modelsSet.add(answered); }
				if (requested && answered && requested !== answered) {
					pushUnique(reasons, reasonSeen, `Ответила другая модель: просили ${requested}, ответила ${answered}`);
				}
				break;
			}
			case 'model_substituted': {
				const answered = metaText(event, 'answeredModel') ?? metaText(event, 'providerName');
				pushUnique(reasons, reasonSeen, answered
					? `Модель подменена: ${event.model ?? 'неизвестно'} → ${answered}`
					: `Модель подменена: ${event.model ?? 'неизвестно'}`);
				break;
			}
			case 'provider_failover_switch': {
				const from = metaText(event, 'from');
				const to = metaText(event, 'to');
				pushUnique(reasons, reasonSeen, from && to
					? `Переключение при отказе провайдера: ${from} → ${to}`
					: 'Переключение при отказе провайдера');
				break;
			}
			case 'circuit_breaker_opened': {
				const breaker = metaText(event, 'breaker') ?? 'предохранитель';
				const reason = metaText(event, 'reason');
				const line = reason ? `Предохранитель ${breaker}: ${shorten(reason, LINE_TEXT_LIMIT)}` : `Предохранитель ${breaker}`;
				pushUnique(reasons, reasonSeen, `Сработал ${line}`);
				pushUnique(remaining, remainingSeen, `Работа остановлена: ${line}`);
				break;
			}
			case 'circuit_breaker_recovered': {
				const breaker = metaText(event, 'breaker') ?? 'предохранитель';
				pushUnique(done, doneSeen, `Предохранитель ${breaker} восстановлен`);
				break;
			}
			case 'plan_started': {
				planStepsTotal = Number(metaText(event, 'stepsTotal') ?? 0) || undefined;
				planStepsDone = 0;
				const planId = metaText(event, 'planId');
				const total = metaText(event, 'stepsTotal');
				pushUnique(reasons, reasonSeen, `Начат план${planId ? ` ${planId}` : ''}${total ? `, шагов: ${total}` : ''}`);
				break;
			}
			case 'plan_resumed': {
				const planId = metaText(event, 'planId');
				pushUnique(reasons, reasonSeen, `План возобновлён${planId ? `: ${planId}` : ''}`);
				break;
			}
			case 'plan_failed': {
				const reason = metaText(event, 'reason') ?? 'причина не указана';
				pushUnique(reasons, reasonSeen, `План остановлен: ${shorten(reason, LINE_TEXT_LIMIT)}`);
				pushUnique(remaining, remainingSeen, `План не завершён: ${shorten(reason, LINE_TEXT_LIMIT)}`);
				break;
			}
			case 'plan_step_completed': {
				const stepId = metaText(event, 'stepId') ?? 'без номера';
				if (event.ok) {
					planStepsDone++;
					pushUnique(done, doneSeen, `Шаг плана выполнен: ${stepId}`);
				} else {
					const status = metaText(event, 'status');
					const reason = metaText(event, 'reason');
					const tail = [status, reason].filter(Boolean).join(': ');
					pushUnique(remaining, remainingSeen, `Шаг плана не выполнен: ${stepId}${tail ? ` (${shorten(tail, LINE_TEXT_LIMIT)})` : ''}`);
				}
				break;
			}
			case 'tool_call:done': {
				const tool = metaText(event, 'tool') ?? 'инструмент';
				const file = files[0];
				if (!event.ok) {
					pushUnique(remaining, remainingSeen, `Вызов ${tool} завершился ошибкой${file ? `: ${file}` : ''}`);
				} else if (WRITE_TOOLS.has(tool) && file) {
					pushUnique(done, doneSeen, `Изменён файл: ${file}`);
				}
				break;
			}
			case 'apply': {
				const stats = event.diffStats;
				const statLine = stats ? ` (+${stats.linesAdded}/−${stats.linesRemoved}, фрагментов ${stats.hunks})` : '';
				const fileLine = files.length ? `: ${files.slice(0, 3).join(', ')}${files.length > 3 ? ' и др.' : ''}` : '';
				if (event.ok) {
					pushUnique(done, doneSeen, `Правки применены${fileLine}${statLine}`);
				} else {
					pushUnique(remaining, remainingSeen, `Правки не применены${fileLine}${statLine}`);
				}
				break;
			}
			case 'undo': {
				if (event.ok) {
					pushUnique(done, doneSeen, `Правки откатаны${files.length ? `: ${files.slice(0, 3).join(', ')}` : ''}`);
				}
				break;
			}
			case 'rollback': {
				if (event.ok) { pushUnique(done, doneSeen, 'Откат к сохранённой точке выполнен'); }
				break;
			}
			case 'run_tests:complete': {
				const command = metaText(event, 'command');
				const passed = event.ok && metaText(event, 'passed') !== 'false';
				if (passed) {
					pushUnique(done, doneSeen, `Тесты прошли${command ? `: ${command}` : ''}`);
				} else {
					const tail = metaText(event, 'error') ?? metaText(event, 'exitCode');
					pushUnique(reasons, reasonSeen, `Тесты не прошли${command ? `: ${command}` : ''}${tail ? ` (${shorten(tail, LINE_TEXT_LIMIT)})` : ''}`);
					pushUnique(remaining, remainingSeen, `Тесты не прошли${command ? `: ${command}` : ''}`);
				}
				break;
			}
			case 'verify_gate:result': {
				const command = metaText(event, 'command');
				if (event.ok) {
					pushUnique(done, doneSeen, `Проверка пройдена${command ? `: ${command}` : ''}`);
				} else {
					const tail = metaText(event, 'launchFailed') === 'true'
						? 'не удалось запустить'
						: metaText(event, 'timedOut') === 'true'
							? 'таймаут'
							: metaText(event, 'exitCode') ?? metaText(event, 'error');
					pushUnique(reasons, reasonSeen, `Проверка не пройдена${command ? `: ${command}` : ''}${tail ? ` (${shorten(tail, LINE_TEXT_LIMIT)})` : ''}`);
					pushUnique(remaining, remainingSeen, `Проверка не пройдена${command ? `: ${command}` : ''}`);
				}
				break;
			}
			case 'subagent_completed': {
				const role = event.actorId ?? metaText(event, 'subagentId') ?? 'роль';
				if (event.ok) {
					pushUnique(done, doneSeen, `Роль ${role} завершена`);
				} else {
					const status = metaText(event, 'status');
					pushUnique(remaining, remainingSeen, `Роль ${role} не завершена${status ? `: ${status}` : ''}`);
				}
				break;
			}
			case 'agent_stop': {
				const how = metaText(event, 'stoppedWhile');
				pushUnique(reasons, reasonSeen, `Остановлено пользователем${how ? ` (${shorten(how, LINE_TEXT_LIMIT)})` : ''}`);
				pushUnique(remaining, remainingSeen, 'Ход остановлен пользователем');
				break;
			}
			case 'mcp_tool_refused': {
				const server = metaText(event, 'serverName');
				const tool = metaText(event, 'toolName');
				const reason = metaText(event, 'reason');
				const name = [server, tool].filter(Boolean).join('/') || 'MCP-инструмент';
				pushUnique(reasons, reasonSeen, `MCP-инструмент ${name} отклонён${reason ? `: ${shorten(reason, LINE_TEXT_LIMIT)}` : ''}`);
				break;
			}
			case 'advisory_territorial_lock': {
				const holders = metaText(event, 'holders');
				pushUnique(reasons, reasonSeen, `Территориальная блокировка${files.length ? `: ${files[0]}` : ''}${holders ? ` (держат: ${shorten(holders, LINE_TEXT_LIMIT)})` : ''}`);
				break;
			}
			case 'stream_failed': {
				const tail = metaText(event, 'error') ?? metaText(event, 'reason') ?? event.model;
				pushUnique(reasons, reasonSeen, `Сбой потока${tail ? `: ${shorten(tail, LINE_TEXT_LIMIT)}` : ''}`);
				pushUnique(remaining, remainingSeen, 'Ответ не дописан из-за сбоя потока');
				break;
			}
			case 'stream_gap_recovered': {
				pushUnique(reasons, reasonSeen, 'Разрыв потока восстановлен');
				break;
			}
			case 'task_transitioned': {
				const title = metaText(event, 'title');
				const to = metaText(event, 'to');
				const blockedReason = metaText(event, 'blockedReason');
				const name = title ? `«${shorten(title, 60)}»` : 'задача';
				if (to === 'done') {
					pushUnique(done, doneSeen, `Задача ${name} закрыта`);
				} else if (to === 'blocked' || blockedReason) {
					pushUnique(remaining, remainingSeen, `Задача ${name} заблокирована${blockedReason ? `: ${shorten(blockedReason, LINE_TEXT_LIMIT)}` : ''}`);
				} else if (to === 'cancelled') {
					pushUnique(remaining, remainingSeen, `Задача ${name} отменена`);
				}
				break;
			}
			default:
				break;
		}
	}

	if (planStepsTotal !== undefined && planStepsDone < planStepsTotal) {
		pushUnique(remaining, remainingSeen, `Шагов плана осталось: ${planStepsTotal - planStepsDone}`);
	}
	if (pendingRequests.size > 0) {
		pushUnique(remaining, remainingSeen, `Запросов без ответа: ${pendingRequests.size}`);
	} else if (fallbackPrompts > fallbackReplies) {
		pushUnique(remaining, remainingSeen, `Запросов без ответа: ${fallbackPrompts - fallbackReplies}`);
	}

	return {
		threadId,
		events,
		done,
		reasons,
		remaining,
		touchedFiles,
		diff: parseGitDiffStat(input.diffStatText),
		replies,
		models: [...modelsSet],
	};
}

function renderSection(title: string, lines: readonly string[]): string[] {
	if (lines.length === 0) { return []; }
	const shown = lines.slice(0, MAX_NAMED_LINES).map(line => `• ${line}`);
	if (lines.length > MAX_NAMED_LINES) {
		shown.push(`…и ещё ${lines.length - MAX_NAMED_LINES}`);
	}
	return ['', `**${title}:**`, ...shown];
}

function renderDiff(diff: TurnSummaryDiff, touchedFiles: readonly string[]): string[] {
	if (!diff.available) {
		if (touchedFiles.length === 0) { return []; }
		const shown = touchedFiles.slice(0, MAX_DIFF_FILES).map(file => `• ${file}`);
		if (touchedFiles.length > MAX_DIFF_FILES) {
			shown.push(`…и ещё ${touchedFiles.length - MAX_DIFF_FILES}`);
		}
		return ['', '**Файлы (по журналу):**', ...shown];
	}
	const totals = [`файлов ${diff.filesChanged}`];
	if (diff.insertions || diff.deletions) {
		totals.push(`+${diff.insertions}/−${diff.deletions}`);
	}
	const lines = ['', `**Дифф (${totals.join(', ')}):**`];
	const shown = diff.files.slice(0, MAX_DIFF_FILES).map(file =>
		file.binary
			? `• ${file.path} — бинарный`
			: `• ${file.path}${file.changes !== undefined ? ` — изменено строк: ${file.changes}` : ''}`);
	if (diff.files.length > MAX_DIFF_FILES) {
		lines.push(`…и ещё ${diff.files.length - MAX_DIFF_FILES}`);
	}
	lines.push(...shown);
	return lines;
}

/**
 * Текст сводки для экрана. Пустого шаблона не бывает: если по треду ничего нет, так и сказано.
 */
export function formatTurnSummary(summary: AgentTurnSummary): string {
	const header = summary.events.length > 0
		? `Сводка хода: событий в журнале ${summary.events.length}.`
		: 'Сводка хода: по этому треду в журнале аудита пока ничего нет.';

	const sections: string[] = [header];
	sections.push(...renderSection('Что сделано', summary.done));
	sections.push(...renderSection('Почему (по журналу)', summary.reasons));
	sections.push(...renderSection('Что осталось', summary.remaining));
	sections.push(...renderDiff(summary.diff, summary.touchedFiles));

	if (summary.events.length > 0) {
		const tail: string[] = [];
		if (summary.replies) { tail.push(`ответов ${summary.replies}`); }
		if (summary.models.length) { tail.push(`модели: ${summary.models.join(', ')}`); }
		if (tail.length) { sections.push('', tail.join(', ') + '.'); }
	}
	return sections.join('\n');
}
