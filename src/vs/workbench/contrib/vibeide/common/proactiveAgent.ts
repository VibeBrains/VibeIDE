/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Проактивный агент между сессиями — условия запуска, сбор задачи и текст подсказки.
 *
 * Пока окно открыто, а тред давно не трогали, фоновый прогон смотрит на открытую задачу и
 * готовит подсказку «что можно сделать дальше». Решение «запускать ли» и сборка текстов живут
 * здесь, без сервисов и таймеров: так их проверяет `test/common/`, а окно только поставляет факты
 * и будит модель.
 *
 * Задача берётся только из явного источника — файла задачи или плана треда. Одной переписки
 * мало: без плана и файла непонятно, к чему относится подсказка, и запуск не идёт.
 */

import { localize } from '../../../../nls.js';
import { parseBriefFile } from './taskBriefFile.js';

/** Минуты неактивности по умолчанию: пятнадцати хватает, чтобы человек успел отойти. */
export const PROACTIVE_AGENT_DEFAULT_IDLE_MINUTES = 15;
export const PROACTIVE_AGENT_MIN_IDLE_MINUTES = 1;
export const PROACTIVE_AGENT_MAX_IDLE_MINUTES = 240;

/** Сколько символов задачи и подсказки идёт дальше: остальное — шум в контексте и в чате. */
export const PROACTIVE_AGENT_TASK_LIMIT = 4000;
export const PROACTIVE_AGENT_HINT_LIMIT = 2000;

/** Порог неактивности в миллисекундах; значения вне диапазона зажимаются, NaN — умолчание. */
export function proactiveIdleThresholdMs(idleMinutes: number): number {
	const minutes = Number.isFinite(idleMinutes)
		? Math.max(PROACTIVE_AGENT_MIN_IDLE_MINUTES, Math.min(PROACTIVE_AGENT_MAX_IDLE_MINUTES, Math.floor(idleMinutes)))
		: PROACTIVE_AGENT_DEFAULT_IDLE_MINUTES;
	return minutes * 60_000;
}

/** Почему запуск не состоялся. */
export type ProactiveRefusalReason =
	/** Настройка `vibeide.proactiveAgent.enabled` выключена */
	| 'disabled'
	/** В треде идёт ход или агент ждёт человека */
	| 'busy'
	/** Нет задачи: ни файла задачи, ни плана треда */
	| 'no-task'
	/** Тред активен недавно */
	| 'not-idle'
	/** По этому периоду неактивности подсказка уже была */
	| 'already-ran';

/** Источник открытой задачи. */
export type ProactiveTaskSource =
	| { readonly kind: 'task-file'; readonly text: string }
	| { readonly kind: 'thread-plan'; readonly text: string };

/** Всё, что нужно для решения «запускать ли». */
export interface ProactiveLaunchInput {
	/** Настройка `vibeide.proactiveAgent.enabled` */
	readonly enabled: boolean;
	/** Настройка `vibeide.proactiveAgent.idleMinutes` */
	readonly idleMinutes: number;
	readonly nowMs: number;
	/** Когда тред последний раз подавал признаки жизни; `undefined` — ещё не наблюдали */
	readonly lastActivityAtMs?: number;
	/** Идёт ли ход в треде */
	readonly running?: boolean;
	/** Собранная задача: файл задачи или план треда */
	readonly task?: ProactiveTaskSource;
	/** Когда по этому треду уже готовили подсказку */
	readonly lastRunAtMs?: number;
}

export type ProactiveLaunchDecision =
	| { readonly allowed: true; readonly task: ProactiveTaskSource; readonly idleMs: number }
	| { readonly allowed: false; readonly reason: ProactiveRefusalReason; readonly idleMs: number };

/**
 * Решение о запуске.
 *
 * Порядок проверок выбран по цене ошибки: выключенная настройка не должна даже читать файлы,
 * идущий ход важнее задачи (модель ещё пишет ответ), отсутствие задачи важнее таймера — иначе
 * фон жёг бы запросы без всякой пользы. Один период неактивности даёт одну подсказку: пока тред
 * не ожил, повторять её незачем.
 */
export function evaluateProactiveLaunch(input: ProactiveLaunchInput): ProactiveLaunchDecision {
	const thresholdMs = proactiveIdleThresholdMs(input.idleMinutes);
	const hasActivity = input.lastActivityAtMs !== undefined && Number.isFinite(input.lastActivityAtMs);
	const idleMs = hasActivity ? Math.max(0, input.nowMs - input.lastActivityAtMs!) : 0;

	if (!input.enabled) {
		return { allowed: false, reason: 'disabled', idleMs };
	}
	if (input.running) {
		return { allowed: false, reason: 'busy', idleMs };
	}
	if (!input.task || !input.task.text.trim()) {
		return { allowed: false, reason: 'no-task', idleMs };
	}
	if (!hasActivity || idleMs < thresholdMs) {
		return { allowed: false, reason: 'not-idle', idleMs };
	}
	if (input.lastRunAtMs !== undefined && input.lastRunAtMs >= input.lastActivityAtMs!) {
		return { allowed: false, reason: 'already-ran', idleMs };
	}
	return { allowed: true, task: input.task, idleMs };
}

/** Шаг плана в той части, которая нужна для описания задачи. */
export interface ProactivePlanStep {
	readonly stepNumber?: number;
	readonly description?: string;
	readonly status?: string;
	readonly disabled?: boolean;
	readonly error?: string;
}

/** Сообщение треда в той части, которая нужна для выбора плана. */
export interface ProactiveThreadMessage {
	readonly role: string;
	readonly type?: string;
	readonly summary?: string;
	readonly steps?: readonly ProactivePlanStep[];
	readonly briefId?: string;
	readonly displayContent?: string;
	readonly isSyntheticNudge?: boolean;
}

/**
 * Задача из последнего плана треда.
 *
 * Берётся именно последний план: прежний мог быть отброшен и переписан, и подсказка по нему
 * уводила бы в сторону. Выключенные и пропущенные шаги не входят в задачу — их делать не нужно.
 * План без сводки и шагов задачей не является.
 */
export function taskFromThreadPlan(messages: readonly ProactiveThreadMessage[]): ProactiveTaskSource | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role !== 'plan') {
			continue;
		}
		if (message.type !== undefined && message.type !== 'agent_plan') {
			continue;
		}
		const lines: string[] = [];
		const summary = (message.summary ?? '').trim();
		if (summary) {
			lines.push(summary);
		}
		const steps = (message.steps ?? []).filter(step => !step.disabled && step.status !== 'skipped');
		const stepLines: string[] = [];
		for (const step of steps) {
			const description = (step.description ?? '').trim();
			if (!description) {
				continue;
			}
			const number = step.stepNumber !== undefined ? `${step.stepNumber}. ` : '';
			const mark = step.status === 'succeeded' ? 'x' : step.status === 'failed' ? '!' : ' ';
			const tail = step.status === 'failed' && step.error
				? localize('vibeide.proactiveAgent.stepFailed', ' (ошибка: {0})', step.error)
				: step.status === 'running'
					? localize('vibeide.proactiveAgent.stepRunning', ' (выполняется)')
					: '';
			stepLines.push(`- [${mark}] ${number}${description}${tail}`);
		}
		if (stepLines.length > 0) {
			lines.push(localize('vibeide.proactiveAgent.planSteps', 'Шаги плана:'), ...stepLines);
		}
		const text = clip(lines.join('\n'), PROACTIVE_AGENT_TASK_LIMIT);
		return text ? { kind: 'thread-plan', text } : undefined;
	}
	return undefined;
}

/**
 * Задача из файла задачи.
 *
 * Файл брифа (`<id>.brief.md`) разбирается: в задачу идёт сам текст задачи, а не служебные
 * пометки и список требований. Обычный текстовый файл берётся как есть. Пустой файл задачей не
 * является — иначе фон запускался бы по пустому месту.
 */
export function taskFromTaskFile(content: string): ProactiveTaskSource | undefined {
	const withoutBom = content.replace(/^﻿/, '');
	const brief = parseBriefFile(withoutBom);
	const raw = (brief?.text ?? withoutBom).trim();
	const text = clip(raw, PROACTIVE_AGENT_TASK_LIMIT);
	return text ? { kind: 'task-file', text } : undefined;
}

/** Запрос к модели: по задаче и состоянию плана предложить следующие шаги. */
export function buildProactiveHintPrompt(task: ProactiveTaskSource): string {
	return [
		'Задача и её текущее состояние:',
		'',
		task.text,
		'',
		'---',
		'',
		'Что можно сделать дальше по этой задаче?',
		'Дай короткий список из 1–3 конкретных следующих шагов: что проверить, дописать или исправить.',
		'Опирайся только на текст задачи и состояние плана. Без вступлений и пересказа задачи.',
	].join('\n');
}

/** Подсказка без пустых краёв и в пределах лимита; пустой ответ — `undefined`. */
export function cleanProactiveHint(raw: string): string | undefined {
	const text = clip(raw.trim(), PROACTIVE_AGENT_HINT_LIMIT);
	return text || undefined;
}

/** Текст подсказки для чата и Telegram: заголовок и ответ. */
export function formatProactiveHint(hint: string): string {
	const clean = cleanProactiveHint(hint);
	if (!clean) {
		return '';
	}
	return `${localize('vibeide.proactiveAgent.hintTitle', '💡 Что можно сделать дальше')}\n\n${clean}`;
}

/** Обрезка без разрыва суррогатной пары: половинка символа ломает отправку в Telegram. */
function clip(text: string, limit: number): string {
	if (text.length <= limit) {
		return text;
	}
	let end = Math.max(0, limit - 1);
	const last = text.charCodeAt(end - 1);
	if (last >= 0xD800 && last <= 0xDBFF) {
		end -= 1;
	}
	return `${text.slice(0, end)}…`;
}
