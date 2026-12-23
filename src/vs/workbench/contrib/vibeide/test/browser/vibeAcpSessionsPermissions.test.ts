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
import { AcpEvent, IAcpPermissionRequest, IAcpSession } from '../../common/acp/acpTypes.js';
import { VibeAgentEntry } from '../../common/acp/vibeAgentsFile.js';
import { AuditEvent } from '../../common/auditLogService.js';

/**
 * The gate between an external agent's question and the person: what the mode answers by itself and what it does not
 * The services around it are stand-ins; what is under test is the order of the checkpoint, the verdict and the answer
 */
suite('VibeAcpSessionsService — кто отвечает на вопрос внешнего агента', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const agent: VibeAgentEntry = { id: 'claude', name: 'Claude Agent', command: 'npx' };
	const options = [
		{ optionId: 'allow', name: 'Allow', kind: 'allow_once' },
		{ optionId: 'reject', name: 'Reject', kind: 'reject_once' },
	];

	function setup(options: { readonly launch?: Record<string, unknown>; readonly confirmed?: () => boolean } = {}) {
		const events = new Emitter<AcpEvent>();
		disposables.add(events);
		const answers: { requestId: string; optionId: string | undefined }[] = [];
		const snapshots = { created: [] as string[][], discarded: [] as string[] };
		const audit: AuditEvent[] = [];
		const dialogs: string[] = [];
		let counter = 0;
		const launch = options.launch ?? { name: 'Claude Agent', command: 'npx', args: [], cwd: '/ws/app' };
		const service = disposables.add(new VibeAcpSessionsService(
			{
				onEvent: events.event,
				startSession: async (): Promise<IAcpSession> => ({ sessionId: 's1', agentName: 'Claude Agent', promptCapabilities: { image: false, audio: false, embeddedContext: true } }),
				answerPermission: async (requestId: string, optionId: string | undefined) => { answers.push({ requestId, optionId }); },
				cancel: async () => { },
				endSession: async () => { },
			} as never,
			{ issue: async () => undefined, revoke: async () => { } } as never,
			{ launchOf: () => launch, agents: [agent] } as never,
			{
				isEnabled: () => true,
				createSnapshot: async (files: string[]) => { snapshots.created.push(files); return { id: `snap${++counter}` }; },
				discardSnapshot: async (id: string) => { snapshots.discarded.push(id); },
			} as never,
			{ logStarted: () => { }, logFinished: () => { }, logError: () => { } } as never,
			{ info: () => { }, error: () => { }, prompt: () => { } } as never,
			{ isEnabled: () => true, append: async (event: AuditEvent) => { audit.push(event); } } as never,
			new TestConfigurationService(),
			{ detectSecrets: (text: string) => ({ redactedText: text }) } as never,
			{ getWorkspace: () => ({ folders: [{ uri: URI.file('/ws/app') }] }) } as never,
			disposables.add(new InMemoryStorageService()),
			{ beginTurn: () => { }, remember: () => { }, settle: async () => { }, settleWritten: async () => { }, forget: () => { } } as never,
			{
				confirm: async (dialog: { message: string }) => {
					dialogs.push(dialog.message);
					return { confirmed: options.confirmed ? options.confirmed() : true };
				},
			} as never,
			{ run: async () => ({ blocked: false, ran: false, agentMessage: undefined, brokenHooks: [] }), readConfig: async () => ({ hooks: [], problems: [] }) } as never,
		));
		return { service, events, answers, snapshots, audit, dialogs };
	}

	const request = (overrides: Partial<IAcpPermissionRequest>): AcpEvent => ({
		kind: 'permission',
		request: {
			requestId: 'r1', sessionId: 's1', requestSessionId: 's1', toolCallId: 'c1', title: 'Edit a.ts', name: 'Edit', toolKind: 'edit', command: '',
			detail: '', paths: ['/ws/app/src/a.ts'], diffs: [], options, ...overrides,
		},
	});
	const settle = () => new Promise(resolve => setTimeout(resolve, 0));
	const pendingOf = (service: VibeAcpSessionsService) => service.sessions[0].pendingPermissions[0]?.request;
	const pendingIds = (service: VibeAcpSessionsService) => service.sessions[0].pendingPermissions.map(pending => pending.request.requestId);
	const pendingReasonOf = (service: VibeAcpSessionsService) => service.sessions[0].pendingPermissions[0]?.reason;
	const offersOf = (service: VibeAcpSessionsService) => service.sessions[0].pendingPermissions[0]?.grantOffers ?? [];

	test('вручную вопрос идёт человеку, и чекпоинт уже снят', async () => {
		const { service, events, answers, snapshots } = setup();
		await service.startSession(agent);
		events.fire(request({}));
		await settle();
		assert.deepStrictEqual([pendingOf(service)?.requestId, answers, snapshots.created], ['r1', [], [['/ws/app/src/a.ts']]]);
	});

	test('«Разрешить все» не подменяет разовое разрешение постоянным', async () => {
		const { service, events, answers } = setup();
		await service.startSession(agent);
		events.fire(request({ requestId: 'r1', toolCallId: 'c1', title: 'Read a.css', options: [{ optionId: 'always', name: 'Always', kind: 'allow_always' }] }));
		events.fire(request({ requestId: 'r2', toolCallId: 'c2', title: 'Read b.css' }));
		await settle();
		await service.allowAllPermissions('s1');
		await settle();
		assert.deepStrictEqual(
			[service.sessions[0].pendingPermissions.map(pending => pending.request.requestId), answers.map(answer => answer.requestId)],
			[['r1'], ['r2']]);
	});

	test('обрыв связи закрывает все открытые вопросы', async () => {
		const { service, events, snapshots } = setup();
		await service.startSession(agent);
		events.fire(request({ requestId: 'r1', toolCallId: 'c1', title: 'Edit a.ts', paths: ['/ws/app/src/a.ts'] }));
		events.fire(request({ requestId: 'r2', toolCallId: 'c2', title: 'Edit b.ts', paths: ['/ws/app/src/b.ts'] }));
		await settle();
		events.fire({ kind: 'failed', sessionId: 's1', error: 'процесс упал' });
		await settle();
		assert.deepStrictEqual([service.sessions[0].pendingPermissions, snapshots.discarded], [[], ['snap1', 'snap2']]);
	});

	test('в режиме «Правки» правка в проекте отвечается сама разовым «да», чекпоинт остаётся, ответ записан в аудит как ответ системы', async () => {
		const { service, events, answers, snapshots, audit } = setup();
		await service.startSession(agent);
		await service.setPermissionMode('s1', 'edits');
		events.fire(request({}));
		await settle();
		const answer = audit.find(event => event.action === 'acp_permission');
		assert.deepStrictEqual(
			[pendingOf(service), answers, snapshots.created.length, snapshots.discarded, answer?.actor, (answer?.meta as { decidedBy?: string } | undefined)?.decidedBy],
			[undefined, [{ requestId: 'r1', optionId: 'allow' }], 1, [], 'system', 'policy']);
	});

	test('необратимая команда идёт человеку даже в автопилоте — с причиной', async () => {
		const { service, events, answers } = setup();
		await service.startSession(agent);
		await service.setPermissionMode('s1', 'auto');
		events.fire(request({ title: 'rm -rf ~/work', name: 'Bash', toolKind: 'execute', command: 'rm -rf ~/work', paths: [] }));
		await settle();
		assert.deepStrictEqual([pendingOf(service)?.requestId, pendingReasonOf(service), answers], ['r1', 'irreversible', []]);
	});

	test('автопилот сам отвечает на удаление временной папки, а удаление в проекте и вне них идёт человеку', async () => {
		const { service, events, answers } = setup();
		await service.startSession(agent);
		await service.setPermissionMode('s1', 'auto');
		const run = (requestId: string, command: string) => events.fire(request({ requestId, title: command, name: 'Bash', toolKind: 'execute', command, paths: [] }));
		run('r1', 'export VIBEAGENT_HOME=$(mktemp -d /tmp/va-XXXXXX) && node run.js && rm -rf $VIBEAGENT_HOME');
		run('r2', 'rm -rf build');
		run('r3', 'rm -rf /Users/me/Documents');
		await settle();
		assert.deepStrictEqual(
			[answers.map(a => a.requestId), pendingIds(service), pendingReasonOf(service)],
			[['r1'], ['r2', 'r3'], 'irreversible']);
	});

	test('автопилот отвечает на обычную команду сам; запрос без разрешающего варианта всё равно идёт человеку', async () => {
		const { service, events, answers } = setup();
		await service.startSession(agent);
		await service.setPermissionMode('s1', 'auto');
		events.fire(request({ requestId: 'r1', title: 'npm test', name: 'Bash', toolKind: 'execute', command: 'npm test', paths: [] }));
		events.fire(request({ requestId: 'r2', title: 'npm test', name: 'Bash', toolKind: 'execute', command: 'npm test', paths: [], options: [options[1]] }));
		await settle();
		assert.deepStrictEqual([answers.map(a => a.requestId), pendingOf(service)?.requestId], [['r1'], 'r2']);
	});

	test('«на сессию»: разрешение запоминается, и такой же вопрос дальше отвечается сам; чужое разрешение не принимается', async () => {
		const { service, events, answers } = setup();
		await service.startSession(agent);
		events.fire(request({ requestId: 'r1', title: 'npm test', name: 'Bash', toolKind: 'execute', command: 'npm test', paths: [] }));
		await settle();
		const offers = offersOf(service);
		await service.answerPermission('s1', 'r1', 'allow', { kind: 'command', prefix: 'npm' });
		assert.deepStrictEqual([offers, service.sessions[0].grants, answers.length], [[{ kind: 'command', prefix: 'npm test' }], [], 1]);

		events.fire(request({ requestId: 'r2', title: 'npm test', name: 'Bash', toolKind: 'execute', command: 'npm test', paths: [] }));
		await settle();
		await service.answerPermission('s1', 'r2', 'allow', offers[0]);
		events.fire(request({ requestId: 'r3', title: 'npm test', name: 'Bash', toolKind: 'execute', command: 'npm test', paths: [] }));
		await settle();
		assert.deepStrictEqual([service.sessions[0].grants, answers.map(a => a.requestId), pendingOf(service)], [[{ kind: 'command', prefix: 'npm test' }], ['r1', 'r2', 'r3'], undefined]);
	});

	test('сброс разрешений возвращает вопросы', async () => {
		const { service, events } = setup();
		await service.startSession(agent);
		events.fire(request({ requestId: 'r1', title: 'npm test', name: 'Bash', toolKind: 'execute', command: 'npm test', paths: [] }));
		await settle();
		await service.answerPermission('s1', 'r1', 'allow', offersOf(service)[0]);
		service.clearGrants('s1');
		events.fire(request({ requestId: 'r2', title: 'npm test', name: 'Bash', toolKind: 'execute', command: 'npm test', paths: [] }));
		await settle();
		assert.deepStrictEqual([service.sessions[0].grants, pendingOf(service)?.requestId], [[], 'r2']);
	});

	test('отказ вариантом агента отбрасывает чекпоинт так же, как отмена', async () => {
		const { service, events, snapshots } = setup();
		await service.startSession(agent);
		events.fire(request({}));
		await settle();
		await service.answerPermission('s1', 'r1', 'reject');
		assert.deepStrictEqual(snapshots.discarded, ['snap1']);
	});

	test('несколько запросов хода открыты одновременно: ответ закрывает только свой, дочерняя сессия остаётся в чате', async () => {
		const { service, events, answers } = setup();
		await service.startSession(agent);
		const reads = ['components.css', 'mocksWeb.css', 'mocksMobile.css', 'mocks.css'];
		reads.forEach((name, index) => events.fire(request({
			requestId: `r${index + 1}`,
			toolCallId: `c${index + 1}`,
			title: `Read ${name}`,
			name: 'Read',
			toolKind: 'read',
			paths: [`/outside/${name}`],
			// У субагента свой sessionId, но вопрос принадлежит чату, который его позвал
			requestSessionId: index === 1 ? 'child-session' : 's1',
		})));
		await settle();
		assert.deepStrictEqual(pendingIds(service), ['r1', 'r2', 'r3', 'r4']);

		await service.answerPermission('s1', 'r2', 'allow');
		assert.deepStrictEqual([pendingIds(service), answers], [['r1', 'r3', 'r4'], [{ requestId: 'r2', optionId: 'allow' }]]);
	});

	test('«Разрешить все» отвечает на каждый открытый вопрос разовым «да», не выдавая разрешений на сессию', async () => {
		const { service, events, answers } = setup();
		await service.startSession(agent);
		for (const id of ['r1', 'r2', 'r3']) {
			events.fire(request({ requestId: id, toolCallId: `c-${id}`, title: `Read ${id}.css`, name: 'Read', toolKind: 'read', paths: [`/outside/${id}.css`] }));
		}
		await settle();
		const answered = await service.allowAllPermissions('s1');
		assert.deepStrictEqual([answered, pendingIds(service), answers.map(answer => answer.requestId), service.sessions[0].grants], [3, [], ['r1', 'r2', 'r3'], []]);
	});

	test('прерывание хода закрывает все открытые карточки и отбрасывает их чекпоинты', async () => {
		const { service, events, snapshots } = setup();
		await service.startSession(agent);
		for (const id of ['r1', 'r2', 'r3']) {
			events.fire(request({ requestId: id, toolCallId: `c-${id}`, paths: [`/ws/app/src/${id}.ts`] }));
		}
		await settle();
		for (const id of ['r1', 'r2', 'r3']) {
			events.fire({ kind: 'permissionWithdrawn', sessionId: 's1', requestId: id });
		}
		await settle();
		assert.deepStrictEqual([pendingIds(service), snapshots.discarded], [[], ['snap1', 'snap2', 'snap3']]);
	});

	test('команды, которые агент объявил, помнятся после конца сессии: меню «/» нового разговора не пустеет', async () => {
		const { service, events } = setup();
		assert.deepStrictEqual(service.commandsOf('claude'), []);
		await service.startSession(agent);
		events.fire({ kind: 'commands', sessionId: 's1', commands: [{ name: 'review', description: 'Проверить изменения' }] });
		await service.endSession('s1');
		assert.deepStrictEqual(service.commandsOf('claude'), [{ name: 'review', description: 'Проверить изменения' }]);
	});

	test('запуск агента спрашивает человека один раз; правка команды в agents.json снова требует одобрения', async () => {
		const launch = { name: 'Claude Agent', command: 'npx', args: [] as string[], cwd: '/ws/app' };
		const { service, dialogs, audit } = setup({ launch });
		await service.startSession(agent);
		await service.endSession('s1');
		assert.deepStrictEqual([dialogs.length, audit.filter(event => event.action === 'acp_trust').map(event => (event.meta as { outcome?: string } | undefined)?.outcome)], [1, ['granted']]);

		// Тот же запуск во второй сессии — одобрение уже есть
		await service.startSession(agent);
		await service.endSession('s1');
		assert.strictEqual(dialogs.length, 1);

		// Аргументы изменились — отпечаток другой, без нового вопроса запускать нельзя
		launch.args = ['-y', '@agent/client'];
		await service.startSession(agent);
		await service.endSession('s1');
		assert.strictEqual(dialogs.length, 2);
	});

	test('отказ в доверии не запускает агента и пишется в аудит', async () => {
		let asked = 0;
		const { service, audit, answers } = setup({ confirmed: () => { asked++; return false; } });
		await assert.rejects(() => service.startSession(agent), /не одобрен/);
		assert.deepStrictEqual(
			[asked, answers, service.sessions.length, audit.filter(event => event.action === 'acp_trust').map(event => [event.actor, event.ok, (event.meta as { outcome?: string } | undefined)?.outcome])],
			[1, [], 0, [['human', false, 'refused']]]);
	});

	test('расширение прав пишется в аудит: постоянное разрешение на сессию и переход к более широкому режиму', async () => {
		const { service, events, audit } = setup();
		await service.startSession(agent);
		events.fire(request({ requestId: 'r1', title: 'npm test', name: 'Bash', toolKind: 'execute', command: 'npm test', paths: [] }));
		await settle();
		await service.answerPermission('s1', 'r1', 'allow', offersOf(service)[0]);
		await service.setPermissionMode('s1', 'edits');
		await service.setPermissionMode('s1', 'auto');
		// Сужение режима — не расширение прав
		await service.setPermissionMode('s1', 'plan');
		const expansions = audit.filter(event => event.action === 'acp_permission_expansion').map(event => event.meta as { kind?: string; grantKind?: string; prefix?: string; mode?: string; previousMode?: string });
		assert.deepStrictEqual(expansions, [
			// У команды заголовок — это командная строка, в журнал она не идёт
			{ agentId: 'claude', kind: 'grant', grantKind: 'command', prefix: 'npm test', toolKind: 'execute' },
			{ agentId: 'claude', kind: 'mode', mode: 'edits', previousMode: 'manual' },
			{ agentId: 'claude', kind: 'mode', mode: 'auto', previousMode: 'edits' },
		]);
	});
});
