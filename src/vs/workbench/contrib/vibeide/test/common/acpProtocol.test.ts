/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import * as assert from 'assert';
import {
	ACP_TOOL_OUTPUT_MAX_CHARS,
	AcpStreamDecoder,
	agentCommandOf,
	agentSupportsAuthStatus,
	agentSupportsClose,
	agentSupportsFork,
	agentSupportsQuotaStatus,
	agentSupportsSessionOptions,
	agentSupportsSystemPrompt,
	cancelledRequestIdOf,
	configOptionsOf,
	initialConfigOptionsOf,
	initializeParams,
	isNotification,
	isRequest,
	isResponse,
	newSessionParams,
	parseMessage,
	promptParams,
	reconnectModesOf,
	returnToSessionParams,
	sessionRefsOf,
	setConfigOptionParams,
	authMethodsOf,
	authStatusOf,
	parseSessionUpdate,
	promptCapabilitiesOf,
	quotaStatusOf,
	stopReasonOf,
	tokenUsageOf,
	toolCallFacts,
	type JsonValue,
} from '../../common/acp/acpProtocol.js';
import { describeToolCall } from '../../electron-main/acp/vibeAcpMainService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

suite('acpProtocol', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('кадрирование потока', () => {
		test('сообщение, разрезанное между кусками, собирается', () => {
			const decoder = new AcpStreamDecoder();
			const first = decoder.push('{"jsonrpc":"2.0","id":1,"meth');
			const second = decoder.push('od":"initialize"}\n');
			assert.deepStrictEqual(
				[first.messages.length, second.messages.length, (second.messages[0] as { method: string }).method],
				[0, 1, 'initialize']);
		});

		test('несколько сообщений в одном куске', () => {
			const decoder = new AcpStreamDecoder();
			const { messages } = decoder.push('{"jsonrpc":"2.0","id":1,"result":{}}\n{"jsonrpc":"2.0","method":"session/update"}\n');
			assert.strictEqual(messages.length, 2);
		});

		test('чужая строка в stdout не роняет разбор, а уезжает отдельно', () => {
			// Агент печатает предупреждения рантайма в тот же поток; обрыв связи из-за чужого
			// console.log был бы худшим способом об этом узнать.
			const decoder = new AcpStreamDecoder();
			const { messages, garbage } = decoder.push('(node:1) Warning: что-то\n{"jsonrpc":"2.0","id":2,"result":1}\n');
			assert.deepStrictEqual([messages.length, garbage.length, garbage[0].startsWith('(node:1)')], [1, 1, true]);
		});

		test('пустые строки пропускаются, незавершённый хвост ждёт', () => {
			const decoder = new AcpStreamDecoder();
			const { messages } = decoder.push('\n\n{"jsonrpc":"2.0","id":3,"result":true}\n{"jsonrpc":"2.0"');
			assert.deepStrictEqual([messages.length, decoder.pending > 0], [1, true]);
		});
	});

	suite('различение сообщений', () => {
		test('запрос, уведомление и ответ не путаются', () => {
			const request = parseMessage('{"jsonrpc":"2.0","id":1,"method":"session/prompt"}')!;
			const notification = parseMessage('{"jsonrpc":"2.0","method":"session/update"}')!;
			const response = parseMessage('{"jsonrpc":"2.0","id":1,"result":{}}')!;
			assert.deepStrictEqual(
				[isRequest(request), isNotification(request), isNotification(notification), isResponse(response), isRequest(response)],
				[true, false, true, true, false]);
		});

		test('не-JSON, чужой протокол и ответ без id отвергаются', () => {
			assert.deepStrictEqual(
				[
					parseMessage('не json'),
					parseMessage('{"jsonrpc":"1.0","id":1,"method":"x"}'),
					parseMessage('{"jsonrpc":"2.0","result":{}}'),
					parseMessage('[1,2,3]'),
				],
				[undefined, undefined, undefined, undefined]);
		});
	});

	suite('кадры запросов', () => {
		test('возможности объявляются только те, что мы обслуживаем', () => {
			const fs = (initializeParams() as Record<string, JsonValue>)['clientCapabilities'] as Record<string, JsonValue>;
			assert.deepStrictEqual(fs['fs'], { readTextFile: true, writeTextFile: true });
			// The card shows an on/off setting as a checkbox, so a boolean option is welcome
			// Notices и compaction — объекты, не булевы: проверки поддержки у адаптера смотрят именно на
			// объект (`clientSupportsNotices`/`clientSupportsCompactionUpdates` в @agentclientprotocol/claude-agent-acp)
			// promptSuggestions — v1.32: подсказки шлют только тому, кто объявил их приём
			assert.deepStrictEqual(fs['session'], { configOptions: { boolean: {} }, notices: {}, compaction: {}, promptSuggestions: {} });
			// The marker is what makes a guest send a command's output and exit code in the call's `_meta`
			assert.deepStrictEqual(fs['_meta'], { terminal_output: true });
		});

		test('session/new несёт обязательный mcpServers даже пустым', () => {
			const params = newSessionParams('/Users/me/project') as Record<string, JsonValue>;
			assert.deepStrictEqual([params['cwd'], params['mcpServers']], ['/Users/me/project', []]);
		});

		test('session/new передаёт правила в режиме append, а пустые и отсутствующие — нет', () => {
			const withRules = newSessionParams('/ws', [], 'Отвечай по-русски') as Record<string, JsonValue>;
			const empty = newSessionParams('/ws', [], '   ') as Record<string, JsonValue>;
			const none = newSessionParams('/ws') as Record<string, JsonValue>;
			assert.deepStrictEqual(
				[withRules['systemPrompt'], empty['systemPrompt'], none['systemPrompt']],
				[{ mode: 'append', content: [{ type: 'text', text: 'Отвечай по-русски' }] }, undefined, undefined]);
		});

		test('начальные настройки: флажок отдельной формой, строка — просто значением; пустое не шлётся', () => {
			const options = initialConfigOptionsOf([
				{ configId: 'model', value: 'm1' },
				{ configId: 'brave', value: true },
				// Опцию без имени агенту не назвать: такая запись пропускается, а не портит весь запрос
				{ configId: '', value: 'мусор' },
			]);
			const created = newSessionParams('/ws', [], undefined, options) as Record<string, JsonValue>;
			const resumed = returnToSessionParams('s-1', '/ws', [], undefined, options) as Record<string, JsonValue>;
			const empty = newSessionParams('/ws', [], undefined, []) as Record<string, JsonValue>;
			assert.deepStrictEqual([created['configOptions'], resumed['configOptions'], empty['configOptions']], [
				[{ configId: 'model', value: 'm1' }, { configId: 'brave', type: 'boolean', value: true }],
				[{ configId: 'model', value: 'm1' }, { configId: 'brave', type: 'boolean', value: true }],
				undefined,
			]);
		});

		test('настройки сессии: объявленный объект и true — поддержка, null и отсутствие — нет', () => {
			const greeting = (sessionCapabilities: JsonValue): JsonValue => ({ agentCapabilities: { sessionCapabilities } });
			assert.deepStrictEqual(
				[
					agentSupportsSessionOptions(greeting({ options: {} })),
					agentSupportsSessionOptions(greeting({ options: true })),
					agentSupportsSessionOptions(greeting({ options: null })),
					agentSupportsSessionOptions(greeting({})),
					agentSupportsSessionOptions(undefined),
				],
				[true, true, false, false, false]);
		});

		test('системный промпт: объявленную возможность видно, отсутствие и null — нет', () => {
			const greeting = (sessionCapabilities: JsonValue): JsonValue => ({ agentCapabilities: { sessionCapabilities } });
			assert.deepStrictEqual(
				[
					agentSupportsSystemPrompt(greeting({ systemPrompt: {} })),
					agentSupportsSystemPrompt(greeting({ systemPrompt: { mode: { override: {} } } })),
					agentSupportsSystemPrompt(greeting({ systemPrompt: true })),
					agentSupportsSystemPrompt(greeting({ systemPrompt: null })),
					agentSupportsSystemPrompt(greeting({})),
					agentSupportsSystemPrompt(undefined),
				],
				[true, true, true, false, false, false]);
		});

		test('prompt передаётся блоками содержимого — текст, ссылка и встроенный файл', () => {
			const params = promptParams('s1', [
				{ type: 'text', text: 'почини сборку' },
				{ type: 'resource_link', uri: 'file:///app/a.ts', name: 'a.ts' },
				{ type: 'resource', resource: { uri: 'file:///app/b.ts#L1-2', text: 'код' } },
			]) as Record<string, JsonValue>;
			assert.deepStrictEqual(params['prompt'], [
				{ type: 'text', text: 'почини сборку' },
				{ type: 'resource_link', uri: 'file:///app/a.ts', name: 'a.ts' },
				{ type: 'resource', resource: { uri: 'file:///app/b.ts#L1-2', text: 'код' } },
			]);
		});

		test('что агент принимает в prompt: объявленное читается, отсутствующее — нет', () => {
			// Shape taken from the live greeting of the Claude Code adapter
			const declared = promptCapabilitiesOf({ agentCapabilities: { promptCapabilities: { image: true, embeddedContext: true } } });
			const silent = promptCapabilitiesOf({ agentCapabilities: {} });
			const broken = promptCapabilitiesOf({ agentCapabilities: { promptCapabilities: { image: 'yes', audio: 1 } } });
			assert.deepStrictEqual([declared, silent, broken, promptCapabilitiesOf(undefined)], [
				{ image: true, audio: false, embeddedContext: true },
				{ image: false, audio: false, embeddedContext: false },
				{ image: false, audio: false, embeddedContext: false },
				{ image: false, audio: false, embeddedContext: false },
			]);
		});
	});

	suite('причина остановки', () => {
		test('известные значения приводятся, неизвестное НЕ считается успехом', () => {
			assert.deepStrictEqual(
				['completed', 'end_turn', 'cancelled', 'refusal', 'reached_max_turns', 'max_tokens', 'нечто', ''].map(stopReasonOf),
				['completed', 'completed', 'cancelled', 'refusal', 'max_turns', 'max_tokens', 'unknown', 'unknown']);
		});
	});

	suite('разбор session/update', () => {
		test('кусок ответа и кусок размышления различаются признаком, а не текстом', () => {
			const chunk = parseSessionUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'привет' } } });
			const thought = parseSessionUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'думаю' } } });
			assert.deepStrictEqual([chunk, thought], [
				{ kind: 'text', text: 'привет', thought: false },
				{ kind: 'text', text: 'думаю', thought: true },
			]);
		});

		test('правка приезжает вызовом инструмента с диффом — кадр живого Claude Code', () => {
			// Форма снята с прогона: клиентскую ФС этот агент не вызывает, и «было → стало»
			// достаётся только отсюда.
			const update = parseSessionUpdate({
				sessionId: 's',
				update: {
					sessionUpdate: 'tool_call_update',
					toolCallId: 'toolu_01',
					title: 'Edit /app/hello.txt',
					name: 'Edit',
					kind: 'edit',
					status: 'completed',
					rawInput: { file_path: '/app/hello.txt', old_string: 'привет мир', new_string: 'привет друг' },
					content: [{ type: 'diff', path: '/app/hello.txt', oldText: 'привет мир', newText: 'привет друг' }],
					locations: [{ path: '/app/hello.txt', line: 1 }],
				},
			});
			assert.deepStrictEqual(update, {
				kind: 'tool',
				toolCallId: 'toolu_01',
				title: 'Edit /app/hello.txt',
				name: 'Edit',
				toolKind: 'edit',
				status: 'completed',
				paths: ['/app/hello.txt'],
				diffs: [{ path: '/app/hello.txt', oldText: 'привет мир', newText: 'привет друг' }],
				output: '',
			});
		});

		test('вывод команды приезжает в _meta, код выхода — отдельно; без метки — текстовым блоком', () => {
			const withMeta = parseSessionUpdate({
				sessionId: 's',
				update: {
					sessionUpdate: 'tool_call_update',
					toolCallId: 'toolu_02',
					status: 'completed',
					content: [{ type: 'terminal', terminalId: 'toolu_02' }],
					_meta: { terminal_output: { terminal_id: 'toolu_02', data: 'ok\n' }, terminal_exit: { terminal_id: 'toolu_02', exit_code: 2, signal: null } },
				},
			});
			const asText = parseSessionUpdate({
				sessionId: 's',
				update: {
					sessionUpdate: 'tool_call_update',
					toolCallId: 'toolu_03',
					status: 'completed',
					content: [{ type: 'content', content: { type: 'text', text: '```console\nok\n```' } }],
				},
			});
			assert.deepStrictEqual(
				[withMeta, asText].map(update => update?.kind === 'tool' ? [update.output, update.exitCode] : undefined),
				[['ok\n', 2], ['```console\nok\n```', undefined]]);
		});

		test('длинный вывод обрезается: у команды остаётся конец, у текста начало', () => {
			const long = 'x'.repeat(ACP_TOOL_OUTPUT_MAX_CHARS) + 'КОНЕЦ';
			const command = parseSessionUpdate({ update: { sessionUpdate: 'tool_call_update', toolCallId: 't', _meta: { terminal_output: { data: long } } } });
			const text = parseSessionUpdate({ update: { sessionUpdate: 'tool_call_update', toolCallId: 't', content: [{ type: 'content', content: { type: 'text', text: 'НАЧАЛО' + long } }] } });
			const [commandOut, textOut] = [command, text].map(update => update?.kind === 'tool' ? update.output : '');
			assert.deepStrictEqual(
				[commandOut.endsWith('КОНЕЦ'), commandOut.startsWith('…'), textOut.startsWith('НАЧАЛО'), textOut.endsWith('…'), commandOut.length, textOut.length],
				[true, true, true, true, ACP_TOOL_OUTPUT_MAX_CHARS + 1, ACP_TOOL_OUTPUT_MAX_CHARS + 1]);
		});

		test('незнакомая стадия не выдаётся за завершённую, а отмена читается отменой', () => {
			const unknown = parseSessionUpdate({ update: { sessionUpdate: 'tool_call', toolCallId: 't', status: 'нечто' } });
			// `cancelled` объявлен в схеме v2 и прислать его вправе любой агент.
			const cancelled = parseSessionUpdate({ update: { sessionUpdate: 'tool_call', toolCallId: 't', status: 'cancelled' } });
			assert.deepStrictEqual([unknown, cancelled], [
				{ kind: 'tool', toolCallId: 't', title: '', name: '', toolKind: '', status: 'unknown', paths: [], diffs: [], output: '' },
				{ kind: 'tool', toolCallId: 't', title: '', name: '', toolKind: '', status: 'cancelled', paths: [], diffs: [], output: '' },
			]);
		});

		test('расход хода: контекст, деньги и их единица', () => {
			assert.deepStrictEqual(
				[
					parseSessionUpdate({ update: { sessionUpdate: 'usage_update', used: 30244, size: 1000000, cost: { amount: 0.18, currency: 'USD' } } }),
					parseSessionUpdate({ update: { sessionUpdate: 'usage_update', used: 10, size: 20, cost: { amount: 3, currency: 'credits' } } }),
					parseSessionUpdate({ update: { sessionUpdate: 'usage_update', used: 100, size: 200 } }),
					parseSessionUpdate({ update: { sessionUpdate: 'usage_update', used: 100, size: 200, _meta: { '_claude/origin': { kind: 'task-notification' } } } }),
				],
				[
					{ kind: 'usage', used: 30244, size: 1000000, costUsd: 0.18, costCurrency: 'USD' },
					{ kind: 'usage', used: 10, size: 20, costUsd: 3, costCurrency: 'credits' },
					{ kind: 'usage', used: 100, size: 200 },
					{ kind: 'usage', used: 100, size: 200, origin: 'task-notification' },
				]);
		});

		test('команды агента: имя без косой, подсказка ввода; запись без имени пропущена, а не весь список', () => {
			assert.deepStrictEqual(parseSessionUpdate({
				update: {
					sessionUpdate: 'available_commands_update', availableCommands: [
						{ name: 'review', description: 'Ревью изменений' },
						{ name: '/plan', description: 'План', input: { hint: 'что спланировать' } },
						{ description: 'без имени' },
					],
				},
			}), {
				kind: 'commands', commands: [
					{ name: 'review', description: 'Ревью изменений' },
					{ name: 'plan', description: 'План', hint: 'что спланировать' },
				],
			});
		});

		test('команда — только целое первое слово задачи', () => {
			const commands = [{ name: 'review', description: '' }];
			assert.deepStrictEqual(
				['/review', '  /review src/a.ts', '/reviewed it', 'сделай /review', '/review\nи ещё'].map(text => agentCommandOf(text, commands)?.name),
				['review', 'review', undefined, undefined, 'review']);
		});

		test('отзыв запроса агентом: номер числом или строкой; без номера — ничего', () => {
			assert.deepStrictEqual(
				[cancelledRequestIdOf({ requestId: 7 }), cancelledRequestIdOf({ requestId: 'r-7' }), cancelledRequestIdOf({ requestId: '' }), cancelledRequestIdOf(undefined)],
				[7, 'r-7', undefined, undefined]);
		});

		test('незнакомый вид обновления и битая форма молчат, а не бросают', () => {
			assert.deepStrictEqual(
				[
					parseSessionUpdate({ update: { sessionUpdate: 'current_mode_update', mode: 'ask' } }),
					parseSessionUpdate({ sessionId: 's' }),
					parseSessionUpdate(undefined),
				],
				[undefined, undefined, undefined]);
		});

		test('подсказки промпта: текст и имя ссылки склеиваются; чужой блок отбрасывает подсказку целиком', () => {
			assert.deepStrictEqual(
				parseSessionUpdate({
					update: {
						sessionUpdate: 'prompt_suggestions_update',
						suggestions: [
							{ prompt: [{ type: 'text', text: 'Починить сборку' }] },
							{ prompt: [{ type: 'text', text: 'Посмотри' }, { type: 'resource_link', uri: 'file:///a.ts', name: 'a.ts' }] },
							// Картинку мы не объявляли: подсказка без неё значила бы другое
							{ prompt: [{ type: 'text', text: 'С картинкой' }, { type: 'image', data: '…', mimeType: 'image/png' }] },
							{ prompt: [] },
							{ prompt: [{ type: 'text', text: '   ' }] },
						],
					},
				}),
				{
					kind: 'suggestions',
					suggestions: [
						{ prompt: [{ type: 'text', text: 'Починить сборку' }], text: 'Починить сборку' },
						{ prompt: [{ type: 'text', text: 'Посмотри' }, { type: 'resource_link', uri: 'file:///a.ts', name: 'a.ts' }], text: 'Посмотри a.ts' },
					],
				});
		});

		test('дочерняя сессия: id обязателен, заголовок и описание — нет', () => {
			assert.deepStrictEqual(
				[
					parseSessionUpdate({ update: { sessionUpdate: 'subagent_update', sessionId: 'child-1', title: 'Поиск причины', description: 'Ищет в логах' } }),
					parseSessionUpdate({ update: { sessionUpdate: 'subagent_update', sessionId: 'child-2', title: null, description: null } }),
					parseSessionUpdate({ update: { sessionUpdate: 'subagent_update', title: 'Без id' } }),
				],
				[
					{ kind: 'subagent', sessionId: 'child-1', title: 'Поиск причины', description: 'Ищет в логах' },
					{ kind: 'subagent', sessionId: 'child-2' },
					undefined,
				]);
		});

		test('дочерняя сессия в контенте вызова: только type "session", повтор не дублируется', () => {
			assert.deepStrictEqual(
				[
					sessionRefsOf({
						content: [
							{ type: 'content', content: { type: 'text', text: 'готово' } },
							{ type: 'session', sessionId: 'child-1' },
							{ type: 'session', sessionId: 'child-1' },
							{ type: 'session' },
						],
					}),
					sessionRefsOf({ content: 'мусор' }),
					sessionRefsOf(undefined),
				],
				[['child-1'], [], []]);
		});

		test('notice: тяжесть, заголовок и описание; без заголовка показывать нечего', () => {
			// Форма кадра — по схеме ACP v1.26.0 (`Notice`): severity — открытое перечисление
			// info/warning/error + зарезервированные значения; title обязателен, description — нет
			assert.deepStrictEqual(
				[
					parseSessionUpdate({ update: { sessionUpdate: 'notice', severity: 'info', title: 'Задача запущена' } }),
					parseSessionUpdate({ update: { sessionUpdate: 'notice', severity: 'warning', title: 'Задача остановлена', description: 'Человек остановил фоновую задачу.' } }),
					parseSessionUpdate({ update: { sessionUpdate: 'notice', severity: 'error', title: 'Сломалось', description: null } }),
					// Значение вне известных трёх — не притворяемся info, но и не роняем кадр
					parseSessionUpdate({ update: { sessionUpdate: 'notice', severity: '_vendor', title: 'Своё' } }),
					parseSessionUpdate({ update: { sessionUpdate: 'notice', severity: 'warning' } }),
					parseSessionUpdate({ update: { sessionUpdate: 'notice', title: 'Без тяжести' } }),
				],
				[
					{ kind: 'notice', severity: 'info', title: 'Задача запущена' },
					{ kind: 'notice', severity: 'warning', title: 'Задача остановлена', description: 'Человек остановил фоновую задачу.' },
					{ kind: 'notice', severity: 'error', title: 'Сломалось' },
					{ kind: 'notice', severity: 'other', title: 'Своё' },
					undefined,
					undefined,
				]);
		});

		test('compaction_update: статус, сводка текстовыми блоками, ошибка; поля со смыслом «не менять» пропускаются', () => {
			// Форма кадра — по схеме ACP v1.26.0 (`CompactionUpdate`): compactionId и status обязательны,
			// summary — список контент-блоков (patch-семантика: отсутствие = не трогать, null/[] = очистить)
			const opened = parseSessionUpdate({ update: { sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'in_progress' } });
			const finished = parseSessionUpdate({
				update: {
					sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'completed',
					summary: [{ type: 'text', text: 'Обсудили сборку.' }, { type: 'text', text: 'Чиним тесты.' }],
				},
			});
			const failed = parseSessionUpdate({ update: { sessionUpdate: 'compaction_update', compactionId: 'cmp-2', status: 'failed', error: 'модель недоступна' } });
			const cleared = parseSessionUpdate({ update: { sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'completed', summary: null } });
			const unknownStatus = parseSessionUpdate({ update: { sessionUpdate: 'compaction_update', compactionId: 'cmp-3', status: 'зависло' } });
			assert.deepStrictEqual([opened, finished, failed, cleared, unknownStatus], [
				{ kind: 'compaction', compactionId: 'cmp-1', status: 'in_progress' },
				{ kind: 'compaction', compactionId: 'cmp-1', status: 'completed', summary: 'Обсудили сборку.\nЧиним тесты.' },
				{ kind: 'compaction', compactionId: 'cmp-2', status: 'failed', error: 'модель недоступна' },
				{ kind: 'compaction', compactionId: 'cmp-1', status: 'completed', summary: '' },
				{ kind: 'compaction', compactionId: 'cmp-3', status: 'unknown' },
			]);
			// Без compactionId кадр бессмысленен: сущность нечего ни создать, ни поправить
			assert.strictEqual(parseSessionUpdate({ update: { sessionUpdate: 'compaction_update', status: 'completed' } }), undefined);
		});

		test('compaction_summary_chunk: текст дописывается к сводке; не-текстовый блок пропускается', () => {
			assert.deepStrictEqual(
				[
					parseSessionUpdate({ update: { sessionUpdate: 'compaction_summary_chunk', compactionId: 'cmp-1', content: { type: 'text', text: 'кусок сводки' } } }),
					parseSessionUpdate({ update: { sessionUpdate: 'compaction_summary_chunk', compactionId: 'cmp-1', content: { type: 'image', data: '…', mimeType: 'image/png' } } }),
					parseSessionUpdate({ update: { sessionUpdate: 'compaction_summary_chunk', content: { type: 'text', text: 'без id' } } }),
				],
				[
					{ kind: 'compactionChunk', compactionId: 'cmp-1', text: 'кусок сводки' },
					undefined,
					undefined,
				]);
		});
	});

	suite('факты о вызове инструмента', () => {
		test('пути собираются из всех трёх мест, без повторов', () => {
			const facts = toolCallFacts({
				title: 'Edit',
				kind: 'edit',
				rawInput: { file_path: '/app/a.ts' },
				locations: [{ path: '/app/a.ts' }, { path: '/app/b.ts' }],
				content: [{ type: 'diff', path: '/app/c.ts', oldText: '', newText: 'новый' }],
			});
			assert.deepStrictEqual(facts.paths, ['/app/a.ts', '/app/b.ts', '/app/c.ts']);
		});

		test('создание файла — законный дифф с пустой левой стороной', () => {
			const facts = toolCallFacts({ content: [{ type: 'diff', path: '/app/new.ts', newText: 'содержимое' }] });
			assert.deepStrictEqual(facts.diffs, [{ path: '/app/new.ts', oldText: '', newText: 'содержимое' }]);
		});

		test('команда оболочки берётся из аргументов вызова, а не из заголовка', () => {
			const facts = toolCallFacts({ title: 'Run tests', kind: 'execute', rawInput: { command: 'npm test', description: 'Run tests' } });
			assert.deepStrictEqual([facts.title, facts.command], ['Run tests', 'npm test']);
		});

		test('вызов без файлов не выдумывает путей', () => {
			assert.deepStrictEqual(toolCallFacts({ kind: 'execute', title: 'Bash' }), { title: 'Bash', name: '', toolKind: 'execute', command: '', paths: [], diffs: [] });
		});
	});

	suite('способы входа', () => {
		test('берутся из ответа на initialize — кадр живого Claude Code', () => {
			const methods = authMethodsOf({
				protocolVersion: 1,
				authMethods: [{ id: 'claude-login', name: 'Log in with Claude Code', description: 'Run `claude /login` in the terminal' }],
			});
			assert.deepStrictEqual(methods, [{ id: 'claude-login', name: 'Log in with Claude Code', description: 'Run `claude /login` in the terminal' }]);
		});

		test('способ без идентификатора отбрасывается: ответить им нечем', () => {
			assert.deepStrictEqual(authMethodsOf({ authMethods: [{ name: 'Без id' }, 'строка'] }), []);
		});

		test('агент без авторизации не ломает знакомство', () => {
			assert.deepStrictEqual([authMethodsOf({ protocolVersion: 1 }), authMethodsOf(undefined)], [[], []]);
		});

		test('auth/status объявлен объектом, отсутствие и null — нет', () => {
			const greeting = (auth: JsonValue): JsonValue => ({ agentCapabilities: { auth } });
			assert.deepStrictEqual(
				[
					agentSupportsAuthStatus(greeting({ status: {} })),
					agentSupportsAuthStatus(greeting({ status: null })),
					agentSupportsAuthStatus(greeting({})),
					agentSupportsAuthStatus(undefined),
				],
				[true, false, false, false]);
		});

		test('состояние входа: незнакомая строка и отсутствие состояния — unknown', () => {
			const state = (raw: JsonValue | undefined) => authStatusOf(raw === undefined ? undefined : { state: raw }).state;
			assert.deepStrictEqual(
				[state('authenticated'), state('unauthenticated'), state('not_required'), state('waiting_for_user'), state(undefined)],
				['authenticated', 'unauthenticated', 'not_required', 'unknown', 'unknown']);
			assert.deepStrictEqual([authStatusOf({}).state, authStatusOf(undefined).state], ['unknown', 'unknown']);
		});

		test('аккаунты только для показа: кривое поле игнорируется, кривая запись пропускается', () => {
			const status = authStatusOf({
				state: 'authenticated',
				accounts: [
					{ label: 'Личный', active: true, name: 'Анна', email: 'a@example.com', organization: 'ООО «Пример»' },
					{ label: 'Без флага', active: 'да', name: 42 },
					{ name: 'Без метки' },
					'строка',
				],
			});
			assert.deepStrictEqual(status, {
				state: 'authenticated',
				accounts: [
					{ label: 'Личный', active: true, name: 'Анна', email: 'a@example.com', organization: 'ООО «Пример»' },
					{ label: 'Без флага' },
				],
			});
		});
	});

	suite('квоты, токены, откат и ветка (сводки 08, 10, 12, 17 и 23.12.2026)', () => {
		test('quota/status: возможность объявлена объектом или true; снимок пулов с URL и сбросом', () => {
			const greeting = (quota: JsonValue): JsonValue => ({ agentCapabilities: { quota } });
			assert.deepStrictEqual(
				[
					agentSupportsQuotaStatus(greeting({ status: {} })),
					agentSupportsQuotaStatus(greeting({ status: true })),
					agentSupportsQuotaStatus(greeting({ status: null })),
					agentSupportsQuotaStatus(greeting({})),
					agentSupportsQuotaStatus(undefined),
				],
				[true, true, false, false, false]);
			const status = quotaStatusOf({
				pools: [
					{ label: 'Claude', remaining: 70, limit: 100, unit: 'запросов', resetsAt: '2026-12-24T00:00:00Z', url: 'https://example.com/plans' },
					{ name: 'API', used: 30, total: 100 },
					// Кривая запись пропускается, а не роняет снимок
					{ label: 'Без чисел' },
					{ remaining: 5 },
					'строка',
				],
			});
			assert.deepStrictEqual(status, {
				pools: [
					{ label: 'Claude', remaining: 70, limit: 100, unit: 'запросов', resetsAt: '2026-12-24T00:00:00Z', url: 'https://example.com/plans' },
					{ label: 'API', used: 30, limit: 100 },
				],
			});
			assert.deepStrictEqual([quotaStatusOf({ pools: [] }), quotaStatusOf({}), quotaStatusOf(undefined)], [undefined, undefined, undefined]);
		});

		test('token_usage: расход за ход и накопленный, деньги; пустой кадр и чужие поля отбрасываются', () => {
			assert.deepStrictEqual(
				parseSessionUpdate({
					update: {
						sessionUpdate: 'token_usage',
						usage: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 50, totalTokens: 1550 },
						cumulativeUsage: { inputTokens: 9000, outputTokens: 1200, totalTokens: 10200 },
						cost: { amount: 0.42, currency: 'USD' },
					},
				}),
				{
					kind: 'tokens',
					usage: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 50, totalTokens: 1550 },
					cumulative: { inputTokens: 9000, outputTokens: 1200, totalTokens: 10200 },
					costUsd: 0.42,
					costCurrency: 'USD',
				});
			assert.deepStrictEqual(
				tokenUsageOf({ cumulativeUsage: 42 }),
				{ cumulative: { totalTokens: 42 } });
			assert.deepStrictEqual(
				[tokenUsageOf({}), tokenUsageOf({ usage: { inputTokens: 'много' } }), parseSessionUpdate({ update: { sessionUpdate: 'token_usage', usage: {} } })],
				[undefined, undefined, undefined]);
		});

		test('session_rewound: правки из content и diffs; кадр без правок остаётся строкой отката', () => {
			const diff = { path: 'src/a.ts', oldText: 'было', newText: 'стало' };
			assert.deepStrictEqual(
				parseSessionUpdate({ update: { sessionUpdate: 'session_rewound', content: [{ type: 'diff', path: 'src/a.ts', oldText: 'было', newText: 'стало' }] } }),
				{ kind: 'rewind', diffs: [diff] });
			assert.deepStrictEqual(
				parseSessionUpdate({ update: { sessionUpdate: 'session_rewound', diffs: [{ path: 'src/b.ts', oldText: '', newText: 'новое' }] } }),
				{ kind: 'rewind', diffs: [{ path: 'src/b.ts', oldText: '', newText: 'новое' }] });
			assert.deepStrictEqual(
				parseSessionUpdate({ update: { sessionUpdate: 'session_rewound' } }),
				{ kind: 'rewind', diffs: [] });
		});

		test('session/fork: возможность из sessionCapabilities.fork; неизвестный кадр по-прежнему молчит', () => {
			const greeting = (fork: JsonValue): JsonValue => ({ agentCapabilities: { sessionCapabilities: { fork } } });
			assert.deepStrictEqual(
				[agentSupportsFork(greeting({})), agentSupportsFork(greeting(true)), agentSupportsFork(greeting(null)), agentSupportsFork(undefined)],
				[true, true, false, false]);
			assert.strictEqual(parseSessionUpdate({ update: { sessionUpdate: 'session_forked' } }), undefined);
		});
	});

	suite('описание действия для человека', () => {
		test('вид, название и затронутые файлы', () => {
			const text = describeToolCall({ kind: 'edit', title: 'Правка конфигурации', locations: [{ path: '/app/.env' }] });
			assert.deepStrictEqual([text.includes('edit'), text.includes('Правка конфигурации'), text.includes('/app/.env')], [true, true, true]);
		});

		test('незнакомая форма сворачивается в дамп, а не теряется', () => {
			const text = describeToolCall({ somethingNew: 'значение' });
			assert.ok(text.includes('somethingNew'), text);
		});

		test('пустое описание не роняет показ', () => {
			assert.strictEqual(typeof describeToolCall(undefined), 'string');
		});
	});

	test('способы вернуть сессию — только объявленные агентом, от сильного к слабому, новая сессия всегда последней', () => {
		const greet = (agentCapabilities: JsonValue): JsonValue => ({ protocolVersion: 1, agentCapabilities });
		assert.deepStrictEqual({
			ничего: reconnectModesOf(greet({})),
			загрузка: reconnectModesOf(greet({ loadSession: true })),
			продолжение: reconnectModesOf(greet({ sessionCapabilities: { resume: {} } })),
			оба: reconnectModesOf(greet({ loadSession: true, sessionCapabilities: { resume: {} } })),
			// The schema says object; `true` declares it just the same.
			булево: reconnectModesOf(greet({ sessionCapabilities: { resume: true } })),
			// Calling what was not declared is forbidden by the spec.
			необъявлено: reconnectModesOf(greet({ loadSession: 'yes', sessionCapabilities: { resume: false } })),
			безЗнакомства: reconnectModesOf(undefined),
			параметры: returnToSessionParams('s-1', '/ws', []),
		}, {
			ничего: ['new'],
			загрузка: ['load', 'new'],
			продолжение: ['resume', 'new'],
			оба: ['resume', 'load', 'new'],
			булево: ['resume', 'new'],
			необъявлено: ['new'],
			безЗнакомства: ['new'],
			параметры: { sessionId: 's-1', cwd: '/ws', mcpServers: [] },
		});
	});

	test('настройки сессии гостя: выбор плоский и по группам, флажок, битые пропущены; смена и обновление от агента', () => {
		const created: JsonValue = {
			sessionId: 's-1',
			configOptions: [
				{ id: 'mode', name: 'Режим', category: 'mode', type: 'select', currentValue: 'ask', options: [{ value: 'ask', name: 'Спрашивать', description: 'До правок' }, { value: 'code' }] },
				{ id: 'model', name: 'Модель', category: 'model', type: 'select', currentValue: 'm1', options: [{ group: 'rec', name: 'Рекомендуемые', options: [{ value: 'm1', name: 'Модель 1' }] }, { value: 'm2', name: 'Модель 2' }] },
				{ id: 'brave', name: 'Смелый режим', type: 'boolean', currentValue: true },
				// A current value that does not match the type, and a type we do not know: a control would show a false state
				{ id: 'broken', name: 'x', type: 'select', currentValue: 3, options: [] },
				{ id: 'slider', name: 'y', type: 'range', currentValue: 1 },
			],
		};
		assert.deepStrictEqual({
			опции: configOptionsOf(created),
			безПоля: configOptionsOf({ sessionId: 's-1' }),
			обновление: parseSessionUpdate({ sessionId: 's-1', update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'brave', name: 'Смелый режим', type: 'boolean', currentValue: false }] } }),
			выбор: setConfigOptionParams('s-1', 'mode', 'code'),
			флажок: setConfigOptionParams('s-1', 'brave', false),
			закрытие: [agentSupportsClose({ agentCapabilities: { sessionCapabilities: { close: {} } } }), agentSupportsClose({ agentCapabilities: {} }), agentSupportsClose(undefined)],
		}, {
			опции: [
				{ id: 'mode', name: 'Режим', category: 'mode', type: 'select', currentValue: 'ask', choices: [{ value: 'ask', name: 'Спрашивать', description: 'До правок' }, { value: 'code', name: 'code' }] },
				{ id: 'model', name: 'Модель', category: 'model', type: 'select', currentValue: 'm1', choices: [{ value: 'm1', name: 'Модель 1', group: 'Рекомендуемые' }, { value: 'm2', name: 'Модель 2' }] },
				{ id: 'brave', name: 'Смелый режим', type: 'boolean', currentValue: true },
			],
			безПоля: undefined,
			обновление: { kind: 'config', options: [{ id: 'brave', name: 'Смелый режим', type: 'boolean', currentValue: false }] },
			выбор: { sessionId: 's-1', configId: 'mode', value: 'code' },
			флажок: { sessionId: 's-1', configId: 'brave', type: 'boolean', value: false },
			закрытие: [true, false, false],
		});
	});
});
