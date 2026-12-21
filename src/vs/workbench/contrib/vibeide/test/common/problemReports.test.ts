/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the LICENSE.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { addProblemReport, deserializeProblemReports, EMPTY_PROBLEM_REPORTS, problemReportsInWindow, PROBLEM_REPORTS_MAX, serializeProblemReports } from '../../common/problemReports.js';

const report = (n: number) => ({ atMs: n * 1000, role: 'coder', problem: `проблема ${n}`, stepsDone: n });

suite('problemReports', () => {

	test('новый отчёт добавляется в конец, старые за пределом хранилища уходят', () => {
		let reports = EMPTY_PROBLEM_REPORTS;
		for (let i = 1; i <= PROBLEM_REPORTS_MAX + 5; i++) { reports = addProblemReport(reports, report(i)); }
		assert.strictEqual(reports.length, PROBLEM_REPORTS_MAX);
		assert.strictEqual(reports[0].problem, 'проблема 6');
		assert.strictEqual(reports[reports.length - 1].problem, `проблема ${PROBLEM_REPORTS_MAX + 5}`);
	});

	test('сериализация переживает круг и отбрасывает мусор', () => {
		const reports = addProblemReport(EMPTY_PROBLEM_REPORTS, report(3));
		assert.deepStrictEqual(deserializeProblemReports(JSON.parse(serializeProblemReports(reports))), reports);
		assert.deepStrictEqual(deserializeProblemReports(undefined), EMPTY_PROBLEM_REPORTS);
		assert.deepStrictEqual(deserializeProblemReports({ reports: 'nope' }), EMPTY_PROBLEM_REPORTS);
		assert.deepStrictEqual(deserializeProblemReports({ reports: [null, { atMs: 'x' }, { problem: 5 }, { atMs: 1, problem: 'ok' }] }), [{ atMs: 1, role: '', problem: 'ok', stepsDone: 0 }]);
	});

	test('окно времени отбирает отчёты по моменту', () => {
		const reports = [report(1), report(5), report(9)];
		assert.deepStrictEqual(problemReportsInWindow(reports, 4000, 9000).map(r => r.problem), ['проблема 5', 'проблема 9']);
	});
});
