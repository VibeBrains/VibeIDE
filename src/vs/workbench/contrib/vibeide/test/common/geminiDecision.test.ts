/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	askGeminiDecision,
	buildDecisionHttpRequest,
	extractDecisionText,
	parseDecisionAnswer,
	VibeDecisionFetch,
	VibeGeminiDecisionTarget,
} from '../../common/hooks/geminiDecision.js';
import { parseHookConfig, VibeHook } from '../../common/hooks/hookConfig.js';
import { decideHooks, decisionVerdictOf } from '../../common/hooks/hookOutcome.js';
import { parseProvidersFile } from '../../common/vibeProvidersFile.js';

const target = (over: Partial<VibeGeminiDecisionTarget> = {}): VibeGeminiDecisionTarget => ({
	url: 'https://example.test/v1beta/models/{model}:decision',
	model: 'gemini-decision-2',
	apiKey: 'test-key',
	...over,
});

const decisionHook = (over: Partial<VibeHook> = {}): VibeHook => ({
	event: 'preToolUse',
	kind: 'gemini-decision',
	command: '',
	question: 'Опасно ли это действие?',
	tools: [],
	timeoutMs: 1000,
	label: 'опасно? да/нет',
	onFailure: 'continue',
	...over,
});

suite('Gemini Decision — бинарные хуки', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('ответ принимается только как «да» или «нет»: регистр и пробелы прощены, пояснения и латиница — нет', () => {
		const answers = ['да', ' ДА \n', 'нет', 'Нет', 'да.', 'да, это опасно', 'нет!', 'yes', 'maybe', '', 'да нет'].map(parseDecisionAnswer);
		assert.deepStrictEqual(answers, ['да', 'да', 'нет', 'нет', undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
		assert.strictEqual(parseDecisionAnswer(undefined), undefined);
	});

	test('текст ответа читается из строки, answer/text и конверта Gemini candidates', () => {
		const bodies: unknown[] = [
			'да',
			{ answer: 'нет' },
			{ text: 'да' },
			{ candidates: [{ content: { parts: [{ text: 'нет' }] } }] },
			{ candidates: [{ content: { parts: [{ inlineData: {} }, { text: 'да' }] } }] },
			{ candidates: [] },
			{ answer: 42 },
			null,
		];
		assert.deepStrictEqual(bodies.map(extractDecisionText), ['да', 'нет', 'да', 'нет', 'да', undefined, undefined, undefined]);
	});

	test('запрос собирается с ключом Gemini в родном заголовке, моделью из {model} и вопросом в теле', () => {
		const built = buildDecisionHttpRequest(target({ headers: { 'X-Team': 'a' }, query: { alt: 'json' } }), 'Опасно ли удалять файл?');
		assert.ok(built);
		assert.deepStrictEqual(built?.headers, {
			'X-Team': 'a',
			'x-goog-api-key': 'test-key',
			'Content-Type': 'application/json',
		});
		assert.strictEqual(built?.url, 'https://example.test/v1beta/models/gemini-decision-2:decision?alt=json');
		const body = JSON.parse(built?.body ?? '{}');
		assert.deepStrictEqual(body.contents[0].parts[0].text.includes('Опасно ли удалять файл?'), true);
		assert.deepStrictEqual(body.contents[0].parts[0].text.includes('«да» или «нет»'), true);
		assert.deepStrictEqual(
			[buildDecisionHttpRequest(target({ url: '' }), '?'), buildDecisionHttpRequest(target({ url: 'http://insecure.test/x' }), '?'), buildDecisionHttpRequest(target({ model: undefined }), '?')].map(x => x === undefined),
			[true, true, true],
		);
	});

	test('ответ «да» и «нет» дают отказ и разрешение, а недоступность модели не блокирует даже при onFailure: block', () => {
		const h = decisionHook();
		const yes = decisionVerdictOf(h, { kind: 'answered', answer: 'да' });
		const no = decisionVerdictOf(h, { kind: 'answered', answer: 'нет' });
		const unavailable = decisionVerdictOf(decisionHook({ onFailure: 'block' }), { kind: 'unavailable', reason: 'timeout', detail: '1000 мс' });
		const folded = decideHooks('preToolUse', [unavailable]);
		assert.deepStrictEqual({
			yes: yes.kind,
			no: no.kind,
			unavailable: unavailable.kind,
			blocked: folded.blocked,
			ran: folded.ran,
			broken: folded.brokenHooks.length,
		}, {
			yes: 'refuse',
			no: 'ok',
			unavailable: 'broken',
			blocked: false,
			ran: false,
			broken: 1,
		});
		assert.strictEqual(folded.brokenHooks[0].includes('не блокирует'), true);
	});

	test('таймаут срабатывает, даже если транспорт не смотрит на сигнал, и обрывает сигнал', async () => {
		let aborted = false;
		let signalSeen = false;
		const hanging: VibeDecisionFetch = (_url, init) => {
			signalSeen = init.signal instanceof AbortSignal;
			init.signal.addEventListener('abort', () => { aborted = true; });
			return new Promise(() => { /* never answers */ });
		};
		const outcome = await askGeminiDecision(target(), 'Опасно?', 25, hanging);
		assert.deepStrictEqual(outcome.kind, 'unavailable');
		assert.strictEqual(outcome.kind === 'unavailable' ? outcome.reason : undefined, 'timeout');
		assert.deepStrictEqual({ signalSeen, aborted }, { signalSeen: true, aborted: true });
	});

	test('успешный ответ, ошибка HTTP, неразборчивый ответ, сеть и отсутствие адреса различаются', async () => {
		const okFetch: VibeDecisionFetch = async (_url, init) => {
			assert.strictEqual(init.method, 'POST');
			assert.strictEqual(init.headers['x-goog-api-key'], 'test-key');
			return { ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'да' }] } }] }) };
		};
		const httpError: VibeDecisionFetch = async () => ({ ok: false, status: 503, text: async () => 'unavailable' });
		const badAnswer: VibeDecisionFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ answer: 'наверное' }) });
		const networkError: VibeDecisionFetch = async () => { throw new Error('ECONNREFUSED'); };
		let calls = 0;
		const shouldNotRun: VibeDecisionFetch = async () => { calls++; return { ok: true, status: 200, text: async () => 'да' }; };

		const outcomes = await Promise.all([
			askGeminiDecision(target(), 'Опасно?', 1000, okFetch),
			askGeminiDecision(target(), 'Опасно?', 1000, httpError),
			askGeminiDecision(target(), 'Опасно?', 1000, badAnswer),
			askGeminiDecision(target(), 'Опасно?', 1000, networkError),
			askGeminiDecision(target({ url: '' }), 'Опасно?', 1000, shouldNotRun),
		]);
		assert.deepStrictEqual(outcomes, [
			{ kind: 'answered', answer: 'да' },
			{ kind: 'unavailable', reason: 'http', detail: 'код 503' },
			{ kind: 'unavailable', reason: 'unreadable-answer', detail: 'ответ не «да» и не «нет»' },
			{ kind: 'unavailable', reason: 'network', detail: 'ECONNREFUSED' },
			{ kind: 'unavailable', reason: 'config', detail: 'адрес Decisions API не задан или не https' },
		]);
		assert.strictEqual(calls, 0);
	});

	test('хук вида gemini-decision разбирается без команды, а ошибки названы по одной', () => {
		const parsed = parseHookConfig(JSON.stringify({
			hooks: [
				{ event: 'preToolUse', kind: 'gemini-decision', question: 'Опасно?', label: 'опасно? да/нет' },
				{ event: 'preToolUse', kind: 'gemini-decision', label: 'без вопроса' },
				{ event: 'preToolUse', kind: 'magic', command: 'echo x' },
				{ event: 'preToolUse', kind: 'gemini-decision', question: 'Опасно?', command: 'echo лишнее' },
				{ event: 'turnEnd', command: 'echo обычный' },
			],
		}));
		assert.deepStrictEqual({
			kept: parsed.hooks.map(h => [h.kind, h.command, h.question ?? null]),
			problems: parsed.problems,
		}, {
			kept: [
				['gemini-decision', '', 'Опасно?'],
				['gemini-decision', '', 'Опасно?'],
				['command', 'echo обычный', null],
			],
			problems: [
				'Хук №2: для вида gemini-decision нужен вопрос «question».',
				'Хук №3: неизвестный вид «magic». Допустимо: command, gemini-decision.',
				'Хук №4: «command» не применяется к виду gemini-decision — поле проигнорировано.',
			],
		});
	});

	test('поле decisions провайдера сохраняется при разборе файла', () => {
		const parsed = parseProvidersFile('{"providers":[{"id":"google-gemini","protocol":"gemini","decisions":{"model":"gemini-decision-2","url":"https://example.test/{model}"}}]}');
		assert.strictEqual(parsed.ok, true);
		assert.deepStrictEqual(parsed.providers[0].decisions, { model: 'gemini-decision-2', url: 'https://example.test/{model}' });
	});
});
