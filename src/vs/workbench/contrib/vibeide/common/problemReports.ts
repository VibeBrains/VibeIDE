/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the LICENSE.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Отчёты роли о проблеме с задачей или окружением — поле `problem` инструмента `vibe_complete`
 *
 * Роль без человека не может переспросить, поэтому она сообщает: файла нет, ключ не работает,
 * инструмент падает без ошибки. Такой отчёт — улика на дефект харнеса, а не просто остановленный
 * прогон. Без этого списка текст проблемы оставался только в журнале активности одного окна.
 *
 * Модуль чистый: хранит список записей, сериализация — одна JSON-строка
 */

export type ProblemReport = {
	readonly atMs: number;
	/** Имя роли, как она названа в реестре */
	readonly role: string;
	readonly problem: string;
	/** Сколько шагов роль успела сделать до отчёта */
	readonly stepsDone: number;
};

/** Сколько отчётов помнить: это список для чтения, а не архив — старые держит журнал активности */
export const PROBLEM_REPORTS_MAX = 200;

export const EMPTY_PROBLEM_REPORTS: readonly ProblemReport[] = [];

export function addProblemReport(reports: readonly ProblemReport[], report: ProblemReport): readonly ProblemReport[] {
	const kept = reports.slice(-(PROBLEM_REPORTS_MAX - 1));
	return [...kept, report];
}

export function serializeProblemReports(reports: readonly ProblemReport[]): string {
	return JSON.stringify({ version: 1, reports });
}

export function deserializeProblemReports(raw: unknown): readonly ProblemReport[] {
	if (!raw || typeof raw !== 'object') { return EMPTY_PROBLEM_REPORTS; }
	const list = (raw as { reports?: unknown }).reports;
	if (!Array.isArray(list)) { return EMPTY_PROBLEM_REPORTS; }
	const reports: ProblemReport[] = [];
	for (const item of list) {
		if (!item || typeof item !== 'object') { continue; }
		const r = item as Record<string, unknown>;
		if (typeof r['atMs'] !== 'number' || typeof r['problem'] !== 'string' || !r['problem']) { continue; }
		reports.push({
			atMs: r['atMs'],
			role: typeof r['role'] === 'string' ? r['role'] : '',
			problem: r['problem'],
			stepsDone: typeof r['stepsDone'] === 'number' && r['stepsDone'] >= 0 ? r['stepsDone'] : 0,
		});
	}
	return reports.slice(-PROBLEM_REPORTS_MAX);
}

/** Отчёты за окно времени — для сводок, которые считаются по периоду */
export function problemReportsInWindow(reports: readonly ProblemReport[], fromMs: number, toMs: number): readonly ProblemReport[] {
	return reports.filter(r => r.atMs >= fromMs && r.atMs <= toMs);
}
