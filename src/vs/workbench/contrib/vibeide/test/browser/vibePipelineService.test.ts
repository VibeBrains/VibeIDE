/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileSystemProviderCapabilities } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { VibePipelineService } from '../../browser/vibePipelineService.js';
import { IVibeDynamicProvidersService } from '../../browser/vibeDynamicProvidersService.js';
import { IVibeVerifyGateService } from '../../browser/vibeVerifyGateService.js';
import { vibeLog } from '../../common/vibeLog.js';
import { IAuditLogService, AuditEvent } from '../../common/auditLogService.js';
import { IVibeHooksService } from '../../common/hooks/vibeHookTypes.js';
import { parsePipelineRunJournal } from '../../common/pipeline/pipelineRunJournal.js';
import { composePipelineBrief } from '../../common/pipeline/vibePipelineFile.js';
import { IVibeSubagentService, SubagentHandoff, SubagentResult } from '../../common/vibeSubagentService.js';
import { IVibeideSettingsService } from '../../common/vibeideSettingsService.js';
import { IVibeRunDiffService } from '../../common/vibeideSCMTypes.js';

/** Takes every step as it is handed over and answers from a script: what the next step is told is under test, not a model */
class ScriptedSubagents extends mock<IVibeSubagentService>() {
	readonly handoffs: SubagentHandoff[] = [];
	constructor(private readonly answers: Record<string, Pick<SubagentResult, 'summary' | 'artifacts'>>) { super(); }

	override async spawn(handoff: SubagentHandoff): Promise<string> {
		this.handoffs.push(handoff);
		return `agent-${this.handoffs.length}`;
	}

	override async awaitResult(subagentId: string): Promise<SubagentResult> {
		const handoff = this.handoffs[Number(subagentId.replace('agent-', '')) - 1];
		return { subagentId, status: 'success', tokensUsed: 0, ...this.answers[handoff.type] };
	}

	override async launchRefusal(): Promise<string | undefined> {
		return undefined;
	}

	override disposeSubagent(): void { }
}

/** The journal of runs is written atomically, as it is on a disk */
class AtomicInMemoryProvider extends InMemoryFileSystemProvider {
	override get capabilities(): FileSystemProviderCapabilities {
		return super.capabilities | FileSystemProviderCapabilities.FileAtomicWrite;
	}
}

class NoHooks extends mock<IVibeHooksService>() {
	override async run() {
		return { blocked: false, ran: false, agentMessage: undefined, brokenHooks: [] };
	}
}

/** A folder without git: nothing is pinned, and a judge's diff says so */
class NoGitRunDiff extends mock<IVibeRunDiffService>() {
	override async pin(): Promise<string | undefined> {
		return undefined;
	}
	override async release(): Promise<void> { }
}

suite('VibePipelineService — что шаг узнаёт о прогоне', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const PLANNER_SAYS = 'ВСЕ ТРЕБОВАНИЯ ВЫПОЛНЕНЫ, ОШИБОК НЕТ';

	async function runPipeline(criticFields: object) {
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new AtomicInMemoryProvider())));
		const pipeline = {
			id: 'check', name: 'Экран по брифу', description: 'Собрать и проверить', steps: [
				{ role: 'planner', task: 'Разбери задачу на требования' },
				{ role: 'critic', task: 'Сверь результат с задачей', ...criticFields },
			],
		};
		await fileService.writeFile(URI.file('/ws/.vibe/pipelines.json'), VSBuffer.fromString(JSON.stringify({ version: 1, pipelines: [pipeline] })));
		const subagents = new ScriptedSubagents({
			planner: { summary: PLANNER_SAYS, artifacts: ['docs/plan.md'] },
			critic: { summary: 'ВЕРДИКТ: принято', artifacts: [] },
		});
		const service = disposables.add(new VibePipelineService(
			fileService,
			new TestContextService(testWorkspace(URI.file('/ws'))),
			subagents,
			new NoHooks(),
			new TestConfigurationService(),
			new class extends mock<IVibeideSettingsService>() { },
			new class extends mock<INotificationService>() { },
			new NoGitRunDiff(),
			new class extends mock<IVibeVerifyGateService>() { },
			new class extends mock<IVibeDynamicProvidersService>() { },
			new class extends mock<IAuditLogService>() { },
		));
		const result = await service.run('check', 'thread-1');
		const runs = (await fileService.resolve(URI.file('/ws/.vibe/local/runs'))).children ?? [];
		const briefFile = runs.length === 1 ? await fileService.readFile(URI.joinPath(runs[0].resource, 'brief.md')).then(f => f.value.toString(), () => undefined) : undefined;
		return { result, critic: subagents.handoffs[1], planner: subagents.handoffs[0], runFolders: runs.length, briefFile, pipeline };
	}

	// The seed's `screen-from-brief` was loaded for a long time by a parser that did not know the field: the
	// step judged by the story of the step before it, and nothing anywhere said so
	test('судья по брифу получает задачу прогона, а не рассказ планировщика, его файлы и дифф', async () => {
		const { result, critic, planner, runFolders, briefFile, pipeline } = await runPipeline({ againstBrief: true });
		const brief = composePipelineBrief(pipeline as never);
		assert.deepStrictEqual({
			completed: result.completed,
			plannerGoal: planner.goal,
			criticSeesBrief: critic.goal.endsWith(`\n${brief}`),
			criticHearsPlanner: critic.goal.includes(PLANNER_SAYS) || critic.goal.includes('Предыдущий шаг'),
			criticFiles: critic.contextItems,
			criticDiff: critic.diff,
			runFolders,
			briefFile,
		}, {
			completed: true,
			plannerGoal: 'Разбери задачу на требования',
			criticSeesBrief: true,
			criticHearsPlanner: false,
			criticFiles: undefined,
			criticDiff: undefined,
			runFolders: 1,
			briefFile: brief,
		});
	});

	test('без againstBrief тот же судья слышит планировщика, получает его файлы и дифф', async () => {
		const { critic } = await runPipeline({});
		assert.deepStrictEqual({
			hearsPlanner: critic.goal.includes(`Предыдущий шаг (planner) сообщил: ${PLANNER_SAYS}`),
			files: critic.contextItems,
			diff: critic.diff?.startsWith('Дифф прогона'),
		}, { hearsPlanner: true, files: ['docs/plan.md'], diff: true });
	});
});

type ScriptedAnswer = Pick<SubagentResult, 'summary' | 'artifacts'> & { status?: SubagentResult['status'] };

/** Answers each handoff type from its own queue and remembers every handoff — step agents and transition judges alike */
class QueuedSubagents extends mock<IVibeSubagentService>() {
	readonly handoffs: SubagentHandoff[] = [];
	constructor(private readonly answers: Record<string, ScriptedAnswer[]>) { super(); }

	override async spawn(handoff: SubagentHandoff): Promise<string> {
		this.handoffs.push(handoff);
		return `agent-${this.handoffs.length}`;
	}

	override async awaitResult(subagentId: string): Promise<SubagentResult> {
		const handoff = this.handoffs[Number(subagentId.replace('agent-', '')) - 1];
		const next = (this.answers[handoff.type] ?? []).shift();
		if (!next) {
			throw new Error(`нет сценария для ${handoff.type}: ${handoff.goal}`);
		}
		return { subagentId, status: next.status ?? 'success', tokensUsed: 0, summary: next.summary, artifacts: next.artifacts };
	}

	override async launchRefusal(): Promise<string | undefined> {
		return undefined;
	}

	override disposeSubagent(): void { }
}

suite('VibePipelineService — переходы шагов', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	// Переходы пишут в журнал пайплайна, а консоль в тестах должна молчать
	setup(() => vibeLog.configure({ enabled: false }));
	teardown(() => vibeLog.configure({ enabled: true }));

	async function runFlow(pipeline: object, answers: Record<string, ScriptedAnswer[]>) {
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new AtomicInMemoryProvider())));
		await fileService.writeFile(URI.file('/ws/.vibe/pipelines.json'), VSBuffer.fromString(JSON.stringify({ version: 1, pipelines: [pipeline] })));
		const subagents = new QueuedSubagents(answers);
		const audit: AuditEvent[] = [];
		const service = disposables.add(new VibePipelineService(
			fileService,
			new TestContextService(testWorkspace(URI.file('/ws'))),
			subagents,
			new NoHooks(),
			new TestConfigurationService(),
			new class extends mock<IVibeideSettingsService>() { },
			new class extends mock<INotificationService>() { },
			new NoGitRunDiff(),
			new class extends mock<IVibeVerifyGateService>() { },
			new class extends mock<IVibeDynamicProvidersService>() { },
			new class extends mock<IAuditLogService>() {
				override async append(event: AuditEvent): Promise<void> { audit.push(event); }
			},
		));
		const result = await service.run('loop', 'thread-1');
		const journalText = await fileService.readFile(URI.file('/ws/.vibe/local/pipeline-runs.jsonl')).then(f => f.value.toString(), () => '');
		const record = parsePipelineRunJournal(journalText).at(-1);
		return { result, subagents, audit, record };
	}

	test('цикл ревью → фикс → ревью: переходы ведут обратно, счётчики пишутся в журнал, аудит помнит каждый переход', async () => {
		const pipeline = {
			id: 'loop', steps: [
				{ role: 'code-reviewer', id: 'review', task: 'Проверь', to: [{ step: 'fix', when: 'есть замечания' }] },
				{ role: 'implement-step', id: 'fix', task: 'Исправь', to: [{ step: 'review', when: 'нужна повторная проверка', max: 2 }] },
				{ role: 'qa', id: 'qa', task: 'Запусти тесты' },
			],
		};
		const { result, subagents, audit, record } = await runFlow(pipeline, {
			'code-reviewer': [{ summary: 'есть замечания', artifacts: ['src/a.ts'] }, { summary: 'замечаний нет', artifacts: [] }],
			'implement-step': [{ summary: 'исправил', artifacts: ['src/a.ts'] }, { summary: 'исправил ещё', artifacts: ['src/a.ts'] }],
			qa: [{ summary: 'тесты зелёные', artifacts: [] }],
			critic: [
				{ summary: 'ВЕРДИКТ 1: да', artifacts: [] },
				{ summary: 'ВЕРДИКТ 1: да', artifacts: [] },
				{ summary: 'ВЕРДИКТ 1: да', artifacts: [] },
				{ summary: 'ВЕРДИКТ 1: нет', artifacts: [] },
			],
		});
		const judges = subagents.handoffs.filter(handoff => handoff.type === 'critic');
		const steps = subagents.handoffs.filter(handoff => handoff.type !== 'critic');
		assert.deepStrictEqual({
			completed: result.completed,
			order: steps.map(handoff => handoff.type),
			visits: record?.visits,
			transitions: record?.transitions,
			audit: audit.map(event => event.action === 'pipeline_transition' ? event.meta : event.action),
			judges: judges.length,
			judgeSeesConditions: judges[0]?.goal.includes('Условия перехода:') && judges[0]?.goal.includes('1. есть замечания'),
			judgeDiff: judges[0]?.diff?.startsWith('Дифф прогона'),
			outcomes: result.outcomes.length,
		}, {
			completed: true,
			order: ['code-reviewer', 'implement-step', 'code-reviewer', 'implement-step', 'qa'],
			visits: [2, 2, 1],
			transitions: 2,
			audit: [
				{ event: 'pipelineTransition', pipeline: 'loop', from: 1, to: 2, when: 'есть замечания', ordinal: 1 },
				{ event: 'pipelineTransition', pipeline: 'loop', from: 2, to: 1, when: 'нужна повторная проверка', ordinal: 1 },
			],
			judges: 4,
			judgeSeesConditions: true,
			judgeDiff: true,
			outcomes: 5,
		});
	});

	test('переход вперёд пропускает промежуточные шаги: статус «пропущен» с причиной «переход», следующий шаг идёт к цели', async () => {
		const pipeline = {
			id: 'loop', steps: [
				{ role: 'planner', id: 'plan', task: 'Спланируй', to: [{ step: 3, when: 'нужно сразу к qa' }] },
				{ role: 'implement-step', task: 'Напиши код' },
				{ role: 'qa', task: 'Запусти тесты' },
			],
		};
		const { result, subagents, audit, record } = await runFlow(pipeline, {
			planner: [{ summary: 'план готов', artifacts: ['docs/plan.md'] }],
			critic: [{ summary: 'ВЕРДИКТ 1: да', artifacts: [] }],
			qa: [{ summary: 'тесты зелёные', artifacts: [] }],
		});
		const qa = subagents.handoffs.find(handoff => handoff.type === 'qa');
		const skipped = result.outcomes.find(outcome => outcome.step === 2);
		assert.deepStrictEqual({
			completed: result.completed,
			steps: subagents.handoffs.filter(handoff => handoff.type !== 'critic').map(handoff => handoff.type),
			skipped,
			qaHearsSkipped: qa?.goal.includes('Пропущен'),
			qaFiles: qa?.contextItems,
			visits: record?.visits,
			transitions: record?.transitions,
			audit: audit.filter(event => event.action === 'pipeline_transition').map(event => event.meta),
		}, {
			completed: true,
			steps: ['planner', 'qa'],
			skipped: { role: 'implement-step', step: 2, status: 'skipped', summary: 'Пропущен: переход шага 1 к шагу 3', artifacts: [], skippedByTransition: true },
			qaHearsSkipped: false,
			qaFiles: ['docs/plan.md'],
			visits: [1, 0, 1],
			transitions: 1,
			audit: [{ event: 'pipelineTransition', pipeline: 'loop', from: 1, to: 3, when: 'нужно сразу к qa', ordinal: 1 }],
		});
	});

	test('судья переходов упал: переходов нет, шаги идут линейно, запись журнала прежняя', async () => {
		const pipeline = {
			id: 'loop', steps: [
				{ role: 'planner', task: 'Спланируй', to: [{ step: 2, when: 'пора к ревью' }] },
				{ role: 'code-reviewer', task: 'Проверь' },
			],
		};
		const { result, subagents, audit, record } = await runFlow(pipeline, {
			planner: [{ summary: 'план готов', artifacts: ['docs/plan.md'] }],
			critic: [{ summary: '', artifacts: [], status: 'failed' }],
			'code-reviewer': [{ summary: 'замечаний нет', artifacts: [] }],
		});
		const judge = subagents.handoffs.find(handoff => handoff.type === 'critic');
		assert.deepStrictEqual({
			completed: result.completed,
			roles: result.outcomes.map(outcome => `${outcome.role}:${outcome.status}`),
			steps: subagents.handoffs.filter(handoff => handoff.type !== 'critic').map(handoff => handoff.type),
			judgeAsked: judge?.goal.includes('1. пора к ревью') ?? false,
			audit: audit.length,
			hasTransitions: record !== undefined && 'transitions' in record,
			hasVisits: record !== undefined && 'visits' in record,
		}, {
			completed: true,
			roles: ['planner:success', 'code-reviewer:success'],
			steps: ['planner', 'code-reviewer'],
			judgeAsked: true,
			audit: 0,
			hasTransitions: false,
			hasVisits: false,
		});
	});
});

suite('VibePipelineService — находки ревью в журнале', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function runReviewPipeline(steps: object[], answers: Record<string, ScriptedAnswer[]>) {
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new AtomicInMemoryProvider())));
		await fileService.writeFile(URI.file('/ws/.vibe/pipelines.json'), VSBuffer.fromString(JSON.stringify({ version: 1, pipelines: [{ id: 'review', steps }] })));
		const subagents = new QueuedSubagents(answers);
		const service = disposables.add(new VibePipelineService(
			fileService,
			new TestContextService(testWorkspace(URI.file('/ws'))),
			subagents,
			new NoHooks(),
			new TestConfigurationService(),
			new class extends mock<IVibeideSettingsService>() { },
			new class extends mock<INotificationService>() { },
			new NoGitRunDiff(),
			new class extends mock<IVibeVerifyGateService>() { },
			new class extends mock<IVibeDynamicProvidersService>() { },
			new class extends mock<IAuditLogService>() { },
		));
		await service.run('review', 'thread-1');
		const journalText = await fileService.readFile(URI.file('/ws/.vibe/local/pipeline-runs.jsonl')).then(f => f.value.toString(), () => '');
		return parsePipelineRunJournal(journalText).at(-1);
	}

	test('журнал пишет находки каждой роли ревью в запись её шага', async () => {
		const record = await runReviewPipeline([
			{ role: 'code-reviewer', task: 'Найди дефекты' },
			{ role: 'critic', task: 'Сверь с задачей' },
		], {
			'code-reviewer': [{ summary: 'Найдено: деление на ноль в src/a.ts', artifacts: [] }],
			critic: [{ summary: 'Всё сходится, замечаний нет', artifacts: [] }],
		});
		const findingsOf = (role: string) => record?.outcomes.find(outcome => outcome.role === role)?.findings;
		assert.deepStrictEqual({
			reviewer: findingsOf('code-reviewer'),
			critic: findingsOf('critic'),
		}, {
			reviewer: { role: 'code-reviewer', text: 'Найдено: деление на ноль в src/a.ts' },
			critic: { role: 'critic', text: 'Всё сходится, замечаний нет' },
		});
	});

	test('шаг не ревью-роли поля находок в записи не получает', async () => {
		const record = await runReviewPipeline([{ role: 'qa', task: 'Прогони тесты' }], {
			qa: [{ summary: 'тесты зелёные', artifacts: [] }],
		});
		const outcome = record?.outcomes.find(item => item.role === 'qa');
		assert.ok(outcome);
		assert.strictEqual('findings' in outcome, false);
	});
});
