/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Общая форма результата проверки: непроверенное нельзя принять за успех. */
export interface IVerificationResult {
	readonly passed: boolean;
	/** Что именно не удалось проверить; успех возможен только при пустом списке. */
	readonly unknowns: readonly string[];
	/** Сохранённые свидетельства проверки: логи, снимки, отчёты. */
	readonly artifacts: readonly string[];
}

export function verificationPassed(result: IVerificationResult): boolean {
	return result.passed && result.unknowns.length === 0;
}
