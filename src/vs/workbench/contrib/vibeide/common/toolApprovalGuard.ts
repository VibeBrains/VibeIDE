/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Две паузы перед «Подтвердить» в карточке подтверждения — по образцу Opensky.
 *
 * Кнопка «Отмена» работает сразу: отказ ничего не запускает. «Подтвердить» — нет:
 * - клик в первые `APPROVAL_CLICK_DELAY_MS` не считается: рука жмёт по привычке, раньше чем глаз прочёл вопрос;
 * - длинный текст вопроса нужно прокрутить до конца: то, что не влезло, — часть того, что человек одобряет.
 */

/** Сколько карточка не принимает «Подтвердить» после появления. */
export const APPROVAL_CLICK_DELAY_MS = 400;

/** Допуск прокрутки до конца: браузер округляет высоты, и конец бывает на пиксель дальше. */
export const SCROLL_END_TOLERANCE_PX = 2;

/** Считается ли нажатие в момент `nowMs`: карточка показана в `shownAtMs`. */
export function approvalClickCounts(shownAtMs: number, nowMs: number): boolean {
	return Number.isFinite(shownAtMs) && Number.isFinite(nowMs) && nowMs - shownAtMs >= APPROVAL_CLICK_DELAY_MS;
}

/** Прокручен ли текст до конца. */
export function scrolledToTheEnd(scrollTop: number, clientHeight: number, scrollHeight: number): boolean {
	return scrollTop + clientHeight >= scrollHeight - SCROLL_END_TOLERANCE_PX;
}

/** Не влезло ли в отведённую высоту — и потому требует прокрутки. */
export function textOverflows(scrollHeight: number, clientHeight: number): boolean {
	return scrollHeight > clientHeight + SCROLL_END_TOLERANCE_PX;
}

/** Почему «Подтвердить» пока не работает; `undefined` — работает. */
export function approvalBlockedReason(ready: boolean, needsScroll: boolean, atEnd: boolean): string | undefined {
	if (!ready) { return 'Кнопка заработает через мгновение — вопрос только появился'; }
	if (needsScroll && !atEnd) { return 'Прокрутите текст вопроса до конца'; }
	return undefined;
}
