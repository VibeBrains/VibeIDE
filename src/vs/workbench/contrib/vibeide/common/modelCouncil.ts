/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Council of models: one question, several independent answers, one summary.
 *
 * Why not just ask the same model twice: a model asked twice agrees with itself. The value here
 * comes from asking models that were trained differently, and from the fact that **advisers do
 * not see each other's answers** — otherwise the second one drifts toward the first and the panel
 * turns into an echo with extra cost.
 *
 * Pure module: prompts, folding and the reference text only. Sending, including the adversarial
 * breaker request, is the service's job, so both can be tested and argued about separately.
 */

import { MODEL_COUNCIL_ORIENTATIONS_JSON } from './modelCouncilData.generated.js';
import { CouncilOrientations, formatCouncilOrientations, parseCouncilOrientations } from './modelCouncilOrientations.js';

const parsedOrientations = parseCouncilOrientations(MODEL_COUNCIL_ORIENTATIONS_JSON);
if (!parsedOrientations.orientations) {
	throw new Error(`Таблица ориентиров совета моделей не разобрана: ${parsedOrientations.problems.join('; ')}`);
}
const COUNCIL_ORIENTATIONS: CouncilOrientations = parsedOrientations.orientations;

/** Shared benchmark table with sources and dates, as it goes into council prompts and the report. */
export const COUNCIL_ORIENTATIONS_TEXT = formatCouncilOrientations(COUNCIL_ORIENTATIONS);

/** How a council member is addressed and what came back. */
export interface CouncilOpinion {
	readonly providerName: string;
	readonly modelName: string;
	/** Empty when the adviser failed — `error` then says why. */
	readonly text: string;
	readonly error?: string;
	readonly durationMs: number;
	/** The adviser's id is a floating alias — its opinion may come from a different model next time. */
	readonly floating?: boolean;
}

export interface CouncilRequest {
	readonly question: string;
	/** Extra material the advisers get verbatim (code, spec, constraints). */
	readonly context?: string;
}

/** Longest adviser answer kept when handing opinions to the summariser. */
export const COUNCIL_OPINION_LIMIT = 6000;

/**
 * Prompt for one adviser.
 *
 * Asks for a position and its cost in the same breath: an answer without "чем платим" reads as
 * free, and a panel of three free answers cannot be compared.
 */
export function councilAdviserPrompt(request: CouncilRequest): string {
	const parts = [
		'Ты — независимый советник. Тебе задают вопрос, по которому спрашивают ещё нескольких советников; их ответов ты не видишь и подстраиваться не под кого.',
		'',
		'Ответь по делу и коротко:',
		'1. Позиция — что делать, одним абзацем.',
		'2. Почему именно так — главные две-три причины.',
		'3. Чем платим — цена этого решения и когда оно плохо работает.',
		'4. При каком факте ты передумаешь.',
		'',
		'Не пересказывай вопрос, не извиняйся, не предлагай «оба варианта хороши»: от тебя ждут выбор.',
		'',
		`ВОПРОС:\n${request.question}`,
	];
	if (request.context?.trim()) {
		parts.push('', `КОНТЕКСТ:\n${request.context.trim()}`);
	}
	parts.push(
		'',
		'СПРАВКА ПО ОРИЕНТИРАМ МОДЕЛЕЙ. Если вопрос о выборе модели, опирайся на таблицу с источниками и датами, а не на память; одна цифра не доказывает класс.',
		'',
		COUNCIL_ORIENTATIONS_TEXT,
	);
	return parts.join('\n');
}

function trimOpinion(text: string): string {
	const flat = text.trim();
	return flat.length > COUNCIL_OPINION_LIMIT ? `${flat.slice(0, COUNCIL_OPINION_LIMIT)}\n… ответ обрезан` : flat;
}

/**
 * Prompt for the summariser.
 *
 * It is told to keep disagreement visible. A summary that smooths three positions into one bland
 * paragraph destroys exactly the information the council was paid for — the place where competent
 * answers diverge is the place worth a human decision.
 */
export function councilSummaryPrompt(request: CouncilRequest, opinions: readonly CouncilOpinion[]): string {
	const usable = opinions.filter(o => !o.error && o.text.trim());
	const blocks = usable.map((o, index) => `### Советник ${index + 1} — ${o.providerName}/${o.modelName}\n${trimOpinion(o.text)}`);
	return [
		'Ты сводишь мнения нескольких независимых советников по одному вопросу. Ты не выбираешь «самое приятное» и не сглаживаешь расхождения.',
		'',
		'Дай ровно это:',
		'1. **В чём согласны** — только то, что сказали все.',
		'2. **В чём расходятся** — по каждому расхождению: кто что предлагает и на каком основании.',
		'3. **Что решает исход** — какой факт нужно проверить, чтобы спор закрылся.',
		'4. **Рекомендация** — одна, с ценой. Если данных не хватает, так и скажи, вместо того чтобы выбрать наугад.',
		'',
		`ВОПРОС:\n${request.question}`,
		'',
		blocks.join('\n\n'),
		'',
		'СПРАВКА ПО ОРИЕНТИРАМ МОДЕЛЕЙ. Если в рекомендации есть числа или сравнение моделей, сверяйся с таблицей; при расхождении с ней — скажи об этом.',
		'',
		COUNCIL_ORIENTATIONS_TEXT,
	].join('\n');
}

/**
 * Prompt for the breaker — a separate adversarial step after the summary.
 *
 * It is a fresh request that sees the question, the advisers' answers and the summary, and is paid to
 * break the recommendation rather than defend it. A model checking its own summary repeats its own
 * assumptions; the breaker looks for a concrete failure, a counterexample and the mechanical check
 * that settles the dispute without another vote (for formal claims — the Lean 4 kernel).
 */
export function councilChallengePrompt(request: CouncilRequest, opinions: readonly CouncilOpinion[], summary: string): string {
	const usable = opinions.filter(o => !o.error && o.text.trim());
	const blocks = usable.map((o, index) => `### Советник ${index + 1} — ${o.providerName}/${o.modelName}\n${trimOpinion(o.text)}`);
	return [
		'Ты — ломатель решения совета моделей. Ты не автор сводки и не обязан её защищать: твоя работа — попробовать её разбить.',
		'',
		'Найди по делу и коротко:',
		'1. **Конкретный сценарий отказа** — при каком входе или условии рекомендация приведёт к плохому исходу.',
		'2. **Контрпример или скрытое допущение** — что сводка приняла на веру, чего нет в мнениях или в фактах.',
		'3. **Числа без источника или против таблицы** — если рекомендация опирается на бенчмарк, сверь его с таблицей; скажи, если цифра не сходится или вендорский прогон выдан за независимый.',
		'4. **Чем спор закрывается механически** — назови проверку, тест или факт, который скажет «да» или «нет» без голосования моделей; для формальных утверждений это ядро Lean 4, а не пересказ доказательства.',
		'',
		'Если разбить не получилось — скажи прямо и перечисли, что именно проверил. Не спорь о стиле, не пересказывай сводку и не предлагай «оба варианта хороши».',
		'',
		`ВОПРОС:\n${request.question}`,
		'',
		`СВОДКА:\n${summary.trim()}`,
		'',
		blocks.join('\n\n'),
		'',
		'СПРАВКА ПО ОРИЕНТИРАМ МОДЕЛЕЙ:',
		COUNCIL_ORIENTATIONS_TEXT,
	].join('\n');
}

export interface CouncilResult {
	readonly opinions: readonly CouncilOpinion[];
	/** `undefined` when there was nothing to summarise (no adviser answered). */
	readonly summary: string | undefined;
	readonly summaryError?: string;
	/** Result of the separate adversarial step; absent when there was no summary to attack. */
	readonly challenge?: CouncilOpinion;
}

/**
 * The council as text for the chat.
 *
 * Failed advisers are listed rather than hidden: a panel of five that silently became a panel of
 * two is a different answer, and the reader must be able to see that before trusting the summary.
 */
export function formatCouncilResult(request: CouncilRequest, result: CouncilResult): string {
	const answered = result.opinions.filter(o => !o.error && o.text.trim());
	const failed = result.opinions.filter(o => o.error || !o.text.trim());

	const lines: string[] = [`## Совет моделей: ${request.question.split('\n')[0]}`, ''];
	lines.push(`Ответили ${answered.length} из ${result.opinions.length}.`);

	if (result.summary) {
		lines.push('', result.summary.trim());
	} else if (result.summaryError) {
		lines.push('', `Свести мнения не удалось: ${result.summaryError}. Ниже — ответы советников как есть.`);
	}

	if (result.challenge) {
		const breaker = result.challenge;
		const who = `${breaker.providerName}/${breaker.modelName}${breaker.floating ? ' (плавающий алиас)' : ''}`;
		lines.push('', '### Ломатель (адверсариальная проверка)');
		if (breaker.error || !breaker.text.trim()) {
			lines.push('', `Ломатель не ответил (${who}): ${breaker.error ?? 'пустой ответ'}. Спор механической проверкой не закрыт.`);
		} else {
			lines.push('', `${who} — ${(breaker.durationMs / 1000).toFixed(1)} с`, '', trimOpinion(breaker.text));
		}
	}

	lines.push('', '### Ориентиры моделей (общий набор)', '', COUNCIL_ORIENTATIONS_TEXT);

	for (const opinion of answered) {
		lines.push('', `<details><summary>${opinion.providerName}/${opinion.modelName}${opinion.floating ? ' (плавающий алиас)' : ''} — ${(opinion.durationMs / 1000).toFixed(1)} с</summary>`, '', trimOpinion(opinion.text), '', '</details>');
	}
	if (failed.length) {
		lines.push('', '**Не ответили:**', ...failed.map(o => `• ${o.providerName}/${o.modelName} — ${o.error ?? 'пустой ответ'}`));
	}
	return lines.join('\n');
}
