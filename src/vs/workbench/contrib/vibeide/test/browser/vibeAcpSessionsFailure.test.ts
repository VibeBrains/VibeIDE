/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { VibeAcpSessionsService } from '../../browser/acp/vibeAcpSessionsService.js';
import { AcpEvent, IAcpSession } from '../../common/acp/acpTypes.js';
import { VibeAgentEntry } from '../../common/acp/vibeAgentsFile.js';
import { AuditEvent } from '../../common/auditLogService.js';

/**
 * Ход внешнего агента оборвался сбоем провайдера: что человек увидит, что уйдёт в аудит и что получит хук проекта
 * Тексты ошибок — как в кадрах провайдера; живого агента здесь нет, ход ведёт заглушка
 */
suite('VibeAcpSessionsService — сбой провайдера и восстановление гостя', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const agent: VibeAgentEntry = { id: 'claude', name: 'Claude Agent', command: 'npx' };

	function setup() {
		const events = new Emitter<AcpEvent>();
		disposables.add(events);
		const audit: AuditEvent[] = [];
		const hooks: { event: string; context: Record<string, unknown> }[] = [];
		let promptImpl: () => Promise<string> = async () => 'completed';
		const service = disposables.add(new VibeAcpSessionsService(
			{
				onEvent: events.event,
				startSession: async (): Promise<IAcpSession> => ({ sessionId: 's1', agentName: 'Claude Agent', promptCapabilities: { image: false, audio: false, embeddedContext: true } }),
				prompt: async () => promptImpl(),
				answerPermission: async () => { },
				cancel: async () => { },
				endSession: async () => { },
			} as never,
			{ issue: async () => undefined, revoke: async () => { } } as never,
			{ launchOf: () => ({ name: 'Claude Agent', command: 'npx', args: [], cwd: '/ws/app' }), agents: [agent] } as never,
			{ isEnabled: () => false } as never,
			{ logStarted: () => { }, logFinished: () => { }, logError: () => { } } as never,
			{ info: () => { }, error: () => { }, prompt: () => { } } as never,
			{ isEnabled: () => true, append: async (event: AuditEvent) => { audit.push(event); } } as never,
			new TestConfigurationService(),
			{ detectSecrets: (text: string) => ({ redactedText: text }) } as never,
			{ getWorkspace: () => ({ folders: [{ uri: URI.file('/ws/app') }] }) } as never,
			disposables.add(new InMemoryStorageService()),
			{ beginTurn: () => { }, remember: () => { }, settle: async () => { }, settleWritten: async () => { }, forget: () => { } } as never,
			{ confirm: async () => ({ confirmed: true }) } as never,
			{
				run: async (event: string, context: Record<string, unknown>) => {
					hooks.push({ event, context });
					return { blocked: false, ran: true, agentMessage: undefined, brokenHooks: [] };
				},
				readConfig: async () => ({ hooks: [], problems: [] }),
			} as never,
		));
		return { service, events, audit, hooks, setPrompt: (impl: () => Promise<string>) => { promptImpl = impl; } };
	}

	const settle = () => new Promise(resolve => setTimeout(resolve, 0));
	const turnsOf = (audit: AuditEvent[]) => audit.filter(event => event.action === 'acp_turn').map(event => ({
		actor: event.actor,
		actorId: event.actorId,
		ok: event.ok,
		outcome: event.meta?.['outcome'],
		failureClass: event.meta?.['failureClass'],
		timeoutMs: event.meta?.['timeoutMs'],
	}));
	const turnHook = (context: Record<string, unknown>) => ({
		agentId: context['agentId'],
		changedFiles: context['changedFiles'],
		failureClass: context['failureClass'],
		failureTimeoutMs: context['failureTimeoutMs'],
		recoveredAfter: context['recoveredAfter'],
	});
	const notices = (service: VibeAcpSessionsService) => service.sessions[0].log.entries.filter(entry => entry.kind === 'notice').map(entry => (entry as { text: string }).text);

	test('сбой 429: класс лимита в аудите и хуке, следующий ход сообщает «восстановился после лимита запросов»', async () => {
		const { service, events, audit, hooks, setPrompt } = setup();
		await service.startSession(agent);

		let rejectPrompt: (error: Error) => void = () => { };
		setPrompt(() => new Promise<string>((_resolve, reject) => { rejectPrompt = reject; }));
		const failedTurn = service.prompt('s1', { text: 'правь' });
		events.fire({
			kind: 'tool', sessionId: 's1', toolCallId: 'c1', title: 'Edit', name: 'Edit', toolKind: 'edit', status: 'completed',
			paths: ['/ws/app/src/a.ts'], diffs: [], output: '',
		});
		rejectPrompt(new Error('HTTP 429 Too Many Requests: rate limit exceeded'));
		await failedTurn;
		await settle();

		assert.deepStrictEqual(
			[service.sessions[0].error, notices(service), turnsOf(audit), hooks.map(hook => ({ event: hook.event, ...turnHook(hook.context) }))],
			[
				'HTTP 429 Too Many Requests: rate limit exceeded',
				[],
				[{ actor: 'guest', actorId: 'claude', ok: false, outcome: 'failed', failureClass: 'rateLimit', timeoutMs: undefined }],
				[{ event: 'turnEnd', agentId: 'claude', changedFiles: ['/ws/app/src/a.ts'], failureClass: 'rateLimit', failureTimeoutMs: undefined, recoveredAfter: undefined }],
			]);

		setPrompt(async () => 'completed');
		await service.prompt('s1', { text: 'продолжай' });
		await settle();

		assert.deepStrictEqual(
			[service.sessions[0].error, service.sessions[0].lastStopReason, notices(service), turnsOf(audit).slice(1), hooks.slice(1).map(hook => ({ event: hook.event, ...turnHook(hook.context) }))],
			[
				undefined,
				'completed',
				['Внешний агент восстановился после лимита запросов.'],
				[{ actor: 'guest', actorId: 'claude', ok: true, outcome: 'recovered', failureClass: 'rateLimit', timeoutMs: undefined }],
				[{ event: 'turnEnd', agentId: 'claude', changedFiles: [], failureClass: undefined, failureTimeoutMs: undefined, recoveredAfter: 'rateLimit' }],
			]);
	});

	test('таймаут называет ожидание человеку: «1 мин 30 с» в сообщении, миллисекунды — в аудите и хуке', async () => {
		const { service, audit, hooks, setPrompt } = setup();
		await service.startSession(agent);

		setPrompt(async () => { throw new Error('Request timed out after 1 min 30 s'); });
		await service.prompt('s1', { text: 'правь' });
		await settle();

		setPrompt(async () => 'completed');
		await service.prompt('s1', { text: 'продолжай' });
		await settle();

		assert.deepStrictEqual(
			[notices(service), turnsOf(audit), hooks.map(hook => turnHook(hook.context))],
			[
				['Внешний агент восстановился после таймаута ожидания (1 мин 30 с).'],
				[
					{ actor: 'guest', actorId: 'claude', ok: false, outcome: 'failed', failureClass: 'timeout', timeoutMs: 90_000 },
					{ actor: 'guest', actorId: 'claude', ok: true, outcome: 'recovered', failureClass: 'timeout', timeoutMs: 90_000 },
				],
				[
					{ agentId: 'claude', changedFiles: [], failureClass: 'timeout', failureTimeoutMs: 90_000, recoveredAfter: undefined },
					{ agentId: 'claude', changedFiles: [], failureClass: undefined, failureTimeoutMs: undefined, recoveredAfter: 'timeout' },
				],
			]);
	});

	test('удачный ход без сбоя не тревожит хук и не пишет «восстановился»; отказ ключа даёт класс auth', async () => {
		const { service, audit, hooks, setPrompt } = setup();
		await service.startSession(agent);

		setPrompt(async () => 'completed');
		await service.prompt('s1', { text: 'раз' });
		await settle();
		assert.deepStrictEqual([hooks, notices(service), turnsOf(audit)], [[], [], []]);

		setPrompt(async () => { throw new Error('invalid x-api-key'); });
		await service.prompt('s1', { text: 'два' });
		await settle();
		setPrompt(async () => 'completed');
		await service.prompt('s1', { text: 'три' });
		await settle();

		assert.deepStrictEqual(
			[notices(service), turnsOf(audit).map(turn => [turn.outcome, turn.failureClass]), hooks.map(hook => turnHook(hook.context))],
			[
				['Внешний агент восстановился после отказа в авторизации.'],
				[['failed', 'auth'], ['recovered', 'auth']],
				[
					{ agentId: 'claude', changedFiles: [], failureClass: 'auth', failureTimeoutMs: undefined, recoveredAfter: undefined },
					{ agentId: 'claude', changedFiles: [], failureClass: undefined, failureTimeoutMs: undefined, recoveredAfter: 'auth' },
				],
			]);
	});
});
