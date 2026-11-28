/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Строка-путь в начале огороженного блока кода
 *
 * Агент часто пишет путь первой строкой блока — блок тогда означает файл, о котором говорит
 * Разбор брал эту строку как адрес блока и выбрасывал из содержимого: путь пропадал с экрана,
 * а блок, состоявший из одного пути, не показывался вовсе (содержимое пустое — рисовать нечего)
 *
 * Адрес блока и видимый текст — разные вещи: по адресу выбирается язык подсветки и файл для «Применить»,
 * а написанное человек должен видеть целиком, независимо от того, стала ли строка ссылкой
 *
 * Модуль чистый: ни разбора markdown, ни React — только строка и её части
 */

/** Что показать в блоке и что отдать «Применить» */
export interface ICodeBlockPathPresentation {
	/** Видимый текст блока: путь остаётся на месте, код идёт следом */
	readonly displayText: string;
	/** Только код, без строки-пути: путь — название файла, а не его содержимое */
	readonly codeText: string;
	/** Строка-путь отделена от кода: блок означает файл */
	readonly pathIsSeparate: boolean;
}

/**
 * Разложить текст блока на видимую часть и код
 *
 * `firstLineIsUri` — первая строка оказалась путём к файлу (её разобрал вызывающий: у блока может быть
 * свой адрес, и тогда первая строка — обычный код, а не путь)
 * Пока путь не отделён, обе части совпадают с написанным: ничего не теряется и не переставляется
 */
export function presentCodeBlockPath(
	text: string,
	firstLine: string,
	rest: string | undefined,
	firstLineIsUri: boolean,
): ICodeBlockPathPresentation {
	if (!firstLineIsUri) {
		return { displayText: text, codeText: text, pathIsSeparate: false };
	}

	// Хвост после пути — код файла; пустой хвост оставляет блоком сам путь
	const codeText = rest?.trimStart() ?? '';
	return {
		displayText: codeText ? `${firstLine}\n${codeText}` : firstLine,
		codeText,
		pathIsSeparate: true,
	};
}
