/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All Rights Reserved.
 *  Licensed under the MIT License. See the LICENSE.txt file in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Цена модели: элементу строки состояния нужно только, есть ли она */
export type TokenCostPricing = { inputPer1kTokens: number };

/**
 * Показывать ли `vibeide.tokenCost` в строке состояния.
 *
 * Элемент остаётся только там, где есть что показать. У модели без цены (локальные, всё, чего нет
 * в таблице цен) он превращался в голый значок валюты — денежный знак без цифры читается как
 * реклама цен, а не как прогноз. Тред внешнего агента — тот же случай: расход идёт по его
 * подписке, прогнозировать не по чему.
 */
export function showTokenCostEntry(pricing: TokenCostPricing | null | undefined): pricing is TokenCostPricing {
	return Boolean(pricing);
}
