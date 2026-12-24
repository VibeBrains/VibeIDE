/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import type { ChatJournalCategory } from '../../../../common/chatJournal.js';
import { VIBE_WORKSPACE_FORMAT_VERSION } from '../../../../common/vibeDefaultWorkspaceReadme.js';

const VV = VIBE_WORKSPACE_FORMAT_VERSION;

/** Plural helper: «N файлов с изменениями». */
export function chatFilesWithChangesLabel(n: number): string {
	if (n === 0) {
		return 'Нет файлов с изменениями';
	}
	const mod10 = n % 10;
	const mod100 = n % 100;
	if (mod10 === 1 && mod100 !== 11) {
		return `${n} файл с изменениями`;
	}
	if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) {
		return `${n} файла с изменениями`;
	}
	return `${n} файлов с изменениями`;
}

/** Diff count line under file name in command bar. */
export function chatDiffCountLabel(n: number): string {
	if (n === 0) {
		return 'Нет правок';
	}
	if (n === 1) {
		return '1 правка';
	}
	if (n >= 2 && n <= 4) {
		return `${n} правки`;
	}
	return `${n} правок`;
}

/** Russian UI strings for VibeIDE sidebar chat (React). */
export const chatS = {
	// A thread led by an external agent: what the pill's agent changes about the chat's own checks.
	agentCommandsGroup: (agentName: string) => `Команды агента «${agentName}»`,
	ideCommandsGroup: 'Команды IDE',
	agentCommandsPending: (agentName: string) => `Команды «${agentName}» появятся после первого сообщения: агент объявляет их при старте сессии.`,
	agentLeads: 'Ход ведёт внешний агент',
	agentLeadsTitle: 'Внешний агент работает по своему циклу, со своей моделью и своими инструментами. Лимиты, проверки хода и предохранители IDE к нему не применяются: ограничивают его только вопросы разрешения, которые он задаёт сам.',
	// Plan-step controls. The card is the only place a user can steer a running plan, so its
	// buttons follow the project rule like the rest of the UI.
	stepEnable: 'Включить',
	stepDisable: 'Отключить',
	stepRetry: 'Повторить',
	stepSkip: 'Пропустить',
	stepRollback: 'Откатить',
	stepEnableAria: (n: number) => `Включить шаг ${n}`,
	stepDisableAria: (n: number) => `Отключить шаг ${n}`,
	stepRetryAria: (n: number) => `Повторить шаг ${n}`,
	stepSkipAria: (n: number) => `Пропустить шаг ${n}`,
	stepRollbackAria: (n: number) => `Откатить шаг ${n}`,
	stepRollbackConfirm: 'Вернуться к состоянию до этого шага?',
	// A successful step gets its own wording. The failed-step dialog appears when the user is
	// already looking for a way back; this one sits next to work that WORKED, where a click made
	// out of habit costs exactly what the step produced.
	stepRollbackConfirmDone: 'Шаг выполнен успешно. Откат вернёт файлы к состоянию ДО него — всё, что этот шаг сделал, будет потеряно. Продолжить?',
	placeholderShort: 'План, @ для контекста',
	placeholderFull: 'План, @ для контекста, / для команд',
	contextTokens: (total: number, budget: number, pct: number) =>
		`Контекст ~${total} / ${budget} токенов (${pct}%)`,
	contextUsageAria: (pct: number) => `Использование контекста ${pct}%`,
	contextNearLimit: (total: number, budget: number) =>
		`Контекст почти исчерпан: ~${total} / ${budget} токенов. Старые сообщения могут быть суммаризированы.`,
	budgetFillSuffix: (kept: number, summarized: number) =>
		` · ${kept} целиком / ${summarized} свёрнуто`,
	contextMeterAria: (pct: number) => `Контекст заполнен на ${pct}%`,
	contextMeterTooltip: (pct: number) => `Контекст заполнен на ${pct}% — нажмите, чтобы посмотреть детали`,
	contextMeterTitle: 'Контекст и токены',
	contextMeterWindow: 'Окно контекста',
	contextMeterSession: 'Токены сессии',
	contextMeterBreakdown: 'Что занимает контекст',
	contextMeterFullReport: 'Полный отчёт',
	contextMeterUnknown: 'Пока нет данных — отправьте первый запрос',
	contextMeterLoading: 'Считаем…',
	contextMeterSessionNoLimit: 'лимит отключён',
	// Passive quota tracking: what the PROVIDER still allows, as opposed to what we spent.
	contextMeterProviderQuota: 'Лимит провайдера',
	contextMeterQuotaKind: (kind: string) => (
		kind === 'requests' ? 'запросы'
			: kind === 'tokens' ? 'токены'
				: kind === 'input-tokens' ? 'входные токены'
					: kind === 'output-tokens' ? 'выходные токены'
						: kind
	),
	contextMeterQuotaResets: (whenText: string) => `обновится ${whenText}`,
	contextMeterQuotaLow: 'Лимит провайдера почти исчерпан — следующий запрос может быть отклонён. Подождите обновления или переключите провайдера.',
	contextMeterQuotaNone: 'Провайдер не сообщает остаток лимита',
	contextMeterOverflow: (pct: number) =>
		`Переполнение (${pct}%) — старые сообщения сворачиваются, чтобы запрос поместился.`,
	contextMeterCalibration: (factor: number) =>
		`Калибровка ×${factor.toFixed(2)}: показ скорректирован под реальные токены провайдера (грубая оценка «длина/4» их занижает).`,
	contextMeterKeptSummarized: (kept: number, summarized: number) =>
		`В последнем запросе: ${kept} сообщений целиком, ${summarized} свёрнуто.`,
	contextMeterSessionWarn: (pct: number) =>
		`Сессия израсходовала ${pct}% токенов — сбросьте счётчик сессии или поднимите лимит в настройках`,
	suggestions: 'Подсказки',
	previousThreads: 'Прошлые чаты',
	chipFile: 'Файл',
	chipModel: 'Модель',
	chipAgent: 'Агент',
	quickExplain: 'Объяснить',
	quickRefactor: 'Рефакторинг',
	quickAddTests: 'Добавить тесты',
	quickFixTests: 'Починить тесты',
	quickDocstring: 'Докстринг',
	quickOptimize: 'Оптимизация',
	quickDebug: 'Отладка',
	suggestSummarize: 'Кратко опиши мой проект',
	suggestRustTypes: 'Как устроены типы в Rust?',
	suggestAgentsMd: 'Помоги написать AGENTS.md для этого репозитория',
	suggestAgentRules: 'Прикрепить правила агента (@agent)',
	quickSettingsTitle: 'Настройки чата',
	quickSettingsTooltip: (brevity: string) => `Настройки чата · ответы: ${brevity.toLowerCase()}`,
	quickSettingsAnswers: 'Ответы',
	quickSettingsAgent: 'Агент',
	brevityLabel: 'Краткость ответов',
	brevityTitle: 'Краткие ответы (vibeide.chat.brevity): технические факты остаются, уходит вода. Код, коммиты, документация и предупреждения пишутся обычной речью.',
	brevityChoice: (level: 'off' | 'lite' | 'full' | 'ultra') => ({ off: 'Выкл', lite: 'Мягко', full: 'Коротко', ultra: 'Предельно' })[level],
	responseLanguageLabel: 'Язык ответа',
	responseLanguageTitle: 'На каком языке агент отвечает (vibeide.agent.responseLanguage). «Авто» — по языку вашего сообщения.',
	responseLanguageChoice: (language: 'auto' | 'ru' | 'en') => ({ auto: 'Авто', ru: 'Русский', en: 'English' })[language],
	thinkingDisplayLabel: 'Мышление Claude',
	thinkingDisplayTitle: 'Что показывать из мышления Claude (vibeide.llm.claudeThinkingDisplay). Думает модель одинаково — меняется только то, что вы видите.',
	thinkingDisplayChoice: (display: 'summarized' | 'updates' | 'omitted') => ({ summarized: 'Сводка', updates: 'Шаги', omitted: 'Скрыто' })[display],
	minimalismLabel: 'Минимализм кода',
	minimalismTitle: 'Насколько агент экономен в коде (vibeide.global.minimalismMode): переиспользовать, а не писать заново; наименьшая правка, которая решает задачу.',
	minimalismChoice: (level: 'off' | 'lite' | 'full' | 'ultra') => ({ off: 'Выкл', lite: 'Мягко', full: 'Полный', ultra: 'Предельно' })[level],
	rulesLinksRecursiveLabel: 'Ссылки↻',
	rulesLinksRecursiveTitle:
		'Рекурсия по ссылкам в правилах проекта. Вкл — следовать по ссылкам внутри уже подтянутых файлов (с лимитами и защитой от циклов); выкл — только один уровень. Дубль настройки vibeide.projectRules.resolveLinksRecursive.',
	maxLoopIterationsLabel: 'итер.',
	maxLoopIterationsOffLabel: '∞ итер.',
	maxLoopIterationsOffHint: 'лимит снят',
	maxLoopIterationsTitle:
		'Жёсткий потолок итераций tool-use loop в одном агентском прогоне (vibeide.agent.maxLoopIterations). Дефолт 0 (потолка нет), диапазон 0–200. 0 = без лимита (до победного). ВАЖНО: отдельно работает «пауза» (soft-checkpoint, справа) — она спрашивает «продолжить?» даже при ∞.',
	iterStepperDec: 'Уменьшить',
	iterStepperInc: 'Увеличить',
	softCheckpointLabel: 'пауза',
	softCheckpointOffLabel: 'без пауз',
	softCheckpointOffHint: 'пауза снята',
	softCheckpointTitle:
		'Soft-checkpoint: после скольких шагов в ОДНОМ прогоне агент паузится и спрашивает «продолжить?» (vibeide.agent.softCheckpointIterations). Работает НЕЗАВИСИМО от лимита итераций слева — срабатывает даже при ∞ как страховка от тихого runaway. Дефолт 0 = без пауз (полная автономия); поставьте, например, 25 для контролируемого режима.',
	autoNudgesLabel: 'подпин.',
	autoNudgesOffLabel: 'без подпин.',
	autoNudgesOffHint: 'автоподпинывание выключено',
	autoNudgesTitle:
		'Автоподпинывание (vibeide.agent.autoContinueMaxNudges): сколько раз ПОДРЯД при включённом автопилоте агент подтолкнёт модель продолжить, если та завершила ход текстом без вызова инструмента (артефакт слабых tool-calling-моделей). Счётчик сбрасывается на каждом выполненном инструменте. 0 = выкл — останавливаться сразу. Дефолт 2.',
	questionNudgesLabel: 'подпин?',
	questionNudgesOffLabel: '∞ подпин?',
	questionNudgesOffHint: 'без лимита',
	questionNudgesTitle:
		'Автоподпин при вопросе (vibeide.agent.autoContinueOnQuestion): только для прогонов без человека (пайплайны, HTTP API, Telegram); в чате с человеком ход с вопросом всегда ждёт ответа. Сколько вопрос-подпинов ПОДРЯД допускается (счётчик сбрасывается на каждом выполненном инструменте). 0 = без лимита (∞). Дефолт 3.',
	subpinLabel: 'субпин.',
	subpinOffLabel: 'без субпин.',
	subpinOffHint: 'авто-резюм роли выключен',
	subpinTitle:
		'Авто-резюм субагента (vibeide.subagent.maxResumes): сколько раз VibeIDE САМ продолжит остановленную по лимиту роль (токены/шаги/время) с сохранённого места, прежде чем передать решение вам. 0 = не продолжать автоматически — сразу в ручной список «Продолжить роль». Субагентный аналог «подпин.» (авто-нудж основного агента). Дефолт 2.',
	resumeRoleLabel: (n: number) => `Продолжить роль${n > 1 ? ` (${n})` : ''}`,
	resumeRoleTitle: 'Есть остановленные роли, ожидающие продолжения с сохранённого места. Нажмите, чтобы выбрать и продолжить.',
	subagentSettingsTitle: 'Настройки субагентов: лимит шагов, токен-квота, авто-резюм, уведомления',
	sessionResetTitle: (used: string) =>
		`Сбросить счётчик токенов сессии (израсходовано ${used}). Обнуляет session-лимит безопасности — история чата не затрагивается.`,
	sessionResetAria: 'Сбросить счётчик токенов сессии',
	trainingLine: (policy: string) => `Обучение на данных: ${policy}`,
	trainingUnknown: 'неизвестно',
	trainingNone: 'не используются',
	trainingOptIn: 'только с вашего согласия',
	trainingOptOut: 'используются, можно отказаться',
	trainingMayTrain: 'могут использоваться',
	trainingAgent: 'определяет агент',
	trainingTipAgent: (agent: string) => `Тред ведёт внешний агент ${agent}: данные обрабатывает он и его провайдер, каталог моделей VibeIDE их условий не знает.`,
	trainingTipUnknown:
		'Политика обучения неизвестна — обновите каталог или проверьте документацию провайдера (VibeIDE models.json).',
	trainingTipNone: 'Каталог: провайдер указывает, что данные API по умолчанию не используются для обучения.',
	trainingTipOptIn: 'Каталог: для обучения нужно явное согласие (opt-in).',
	trainingTipOptOut:
		'Каталог: по умолчанию обучение возможно; можно отключить (opt-out).',
	trainingTipMayTrain: 'Каталог: данные могут использоваться для обучения на типовых условиях.',
	sendMessageAria: 'Отправить сообщение',
	stopGenerationAria: 'Остановить генерацию',
	themeSwitchToLightAria: 'Переключить на светлую тему',
	themeSwitchToDarkAria: 'Переключить на тёмную тему',
	themeSwitchToLightTooltip: 'Светлая тема — переключить (пара тем настраивается в «Оформлении»)',
	themeSwitchToDarkTooltip: 'Тёмная тема — переключить (пара тем настраивается в «Оформлении»)',
	uploadImagesAria: 'Загрузить изображения',
	uploadImagesTitle: 'Загрузить изображения (или вставить / перетащить)',
	uploadPdfsAria: 'Загрузить PDF',
	uploadPdfsTitle: 'Загрузить PDF (или вставить / перетащить)',
	attachAria: 'Прикрепить файл',
	attachTitle: 'Прикрепить изображение или PDF (или вставить / перетащить)',
	voiceAria: 'Голосовой ввод',
	voiceStartTitle: 'Надиктовать сообщение (распознавание локально, без сети)',
	voiceStopTitle: 'Остановить диктовку (Esc — отменить без вставки)',
	voiceDownloadTitle: 'Скачать модели распознавания речи (один раз, ~{0} МБ)',
	voiceDownloadingTitle: 'Загрузка моделей… {0}%',
	voiceTranscribingTitle: 'Расшифровываю… (Esc — отменить без вставки)',
	runRouteAria: 'Выполнить маршрут ролей',
	runRouteTitle: 'Выполнить маршрут ролей: команда субагентов (планировщик → разработчики → ревьюер → QA → security) по вашей задаче',
	thinkingLabel: 'Рассуждение',
	thinkingDisabled: 'off',
	tokensSuffix: 'токенов',
	loadingThinkingAria: 'Думает',
	preparingRequest: 'Готовлю запрос…',
	generatingResponse: 'Генерирую ответ…',
	escapeToCancel: 'Esc — отменить',
	loadingTypingAria: 'Печатает',
	loadingProcessingAria: 'Обрабатывает',
	loadingDefaultAria: 'Загрузка',
	statusNeedsApproval: 'Нужно подтверждение',
	statusPreparing: 'Подготовка',
	statusRunning: 'Выполняется',
	statusDone: 'Готово',
	providerDegradedTooltip: 'Провайдер нестабилен (серия сбоев за ~10 мин) — кликните, чтобы сменить модель.',
	rejectAllTooltip: 'Отклонить всё',
	acceptAllTooltip: 'Принять всё',
	rejectFileTooltip: 'Отклонить файл',
	acceptFileTooltip: 'Принять файл',
	historyToolbarTitle: 'История чатов',
	historyFilterPlaceholder: 'Фильтр…',
	historySearchPlaceholder: 'Поиск',
	historyEmptyFiltered: 'Нет совпадений',
	historyEmptyState: 'История чатов пуста.',
	historyNoMatches: (q: string) => `Нет совпадений для «${q}»`,
	historyError: 'Ошибка доступа к истории чатов.',
	historyShowMore: (n: number) => `Ещё ${n}…`,
	historyShowLess: 'Свернуть',
	historyScopeThisProject: 'Этот проект',
	historyScopeAllProjects: 'Все проекты',
	historyBadgeOtherProject: 'Другой проект',
	historyBadgeNoProject: 'Без проекта',
	historyMoveToProject: 'Переместить в этот проект',
	historyOtherProjectsHint: (n: number) => `Ещё ${n} в других проектах — нажмите, чтобы показать`,
	historyOtherMatches: (n: number) => `Найдено ещё ${n} в других проектах — показать`,
	historyDateToday: 'Сегодня',
	historyDateYesterday: 'Вчера',
	historyDateLast7: 'Последние 7 дней',
	historyDateLast30: 'Последние 30 дней',
	historyDateOlder: 'Ранее',
	// Label on the excerpt shown under a thread found by its CONTENT: without it the row looks
	// wrong — the title does not contain the query, and nothing says where the match came from.
	historyMatchFromUser: 'Вы:',
	historyMatchFromAssistant: 'Ответ:',
	historyMatchFromOther: 'В переписке:',
	historyMatchJumpHint: 'Открыть чат на этом сообщении',
	maximizeChatTitle: 'Развернуть чат на всю ширину (повторно — вернуть)',
	maximizeChatAria: 'Развернуть/свернуть чат',
	zenModeTitle: 'Zen-режим: скрыть всё, включая табы (повторно — выйти)',
	zenModeAria: 'Переключить Zen-режим чата',
	bottomChildrenLintErrors: 'Ошибки линтера',
	bottomChildrenError: 'Ошибка',
	toolApprovalAsk: 'Агент ждёт вашего решения:',
	reasoningHeader: 'Рассуждение',
	streamingContentAria: 'Стрим контента',
	planRejectTitle: 'Отклонить план',
	planRejectAria: 'Отклонить план',
	planRejectLabel: 'Отклонить',
	planExecuteInAgentTitle: 'Переключиться в режим Агента и выполнить план',
	planExecuteInAgentAria: 'Выполнить план в режиме Агента',
	planExecuteInAgentLabel: 'Выполнить в Агенте',
	planApproveTitle: 'Одобрить и выполнить',
	planApproveAria: 'Одобрить и выполнить план',
	planApproveLabel: 'Одобрить и выполнить',
	planPauseAria: 'Поставить выполнение плана на паузу',
	planPauseLabel: 'Пауза',
	planResumeAria: 'Возобновить выполнение плана',
	planResumeLabel: 'Возобновить',
	agentContinueLabel: 'Продолжить',
	agentContinueTitle: 'Подтолкнуть модель продолжить: она завершила ход текстом без вызова инструмента',
	// Label of the caption above a user message in the tightest chat layout, the time follows it
	userMessageLabel: 'Вы',
	chatTabNewTooltip: 'Новый чат',
	chatTabCloseTooltip: 'Закрыть вкладку (чат останется в истории)',
	chatTabUntitled: 'Новый чат',
	historyRailTitle: 'История',
	historyCollapseTooltip: 'Свернуть историю (оставить только чат)',
	historyExpandTooltip: 'Показать историю',
	// Journal: the service lines of the IDE that are not part of the conversation (button in the chat header + panel under it)
	journalTitle: 'Журнал',
	journalButtonTitle: (unread: number) => unread > 0 ? `Журнал: непрочитанных ${unread}` : 'Журнал',
	journalEmpty: 'Журнал пуст. Служебные сообщения IDE, которые не относятся к разговору, появятся здесь',
	journalEmptyFiltered: 'Нет записей по этому фильтру',
	journalOnlyWarnings: 'Только предупреждения',
	journalClear: 'Очистить',
	journalClearTitle: 'Удалить все записи журнала',
	journalClose: 'Закрыть журнал',
	journalFilterAria: 'Фильтр журнала',
	journalShowAll: 'Показать полностью',
	journalShowLess: 'Свернуть',
	journalOpenSetting: 'Открыть настройку',
	journalOpenFile: 'Открыть файл',
	journalLevelInfo: 'Информация',
	journalLevelWarning: 'Предупреждение',
	journalNew: 'Новая запись',
	journalRepeated: (n: number) => `Повторилось подряд: ${n}`,
	journalCategory: {
		providers: 'Провайдеры',
		keys: 'Ключи',
		hooks: 'Хуки',
		config: 'Конфиг',
		agents: 'Агенты',
		checks: 'Проверки',
		other: 'Прочее',
	} as Record<ChatJournalCategory, string>,
	exportChatCopyTooltip: 'Скопировать чат в Markdown (tool-результаты усечены — для полного лога используйте «Экспорт»)',
	exportChatExportTooltip: 'Экспорт чата в .md (полные tool-результаты)',
	exportChatSaveTitle: 'Экспорт чата в Markdown',
	exportChatCopied: 'Чат скопирован в Markdown',
	exportChatSaved: 'Чат экспортирован в .md',
	exportChatEmpty: 'Чат пуст — нечего экспортировать',
	exportChatFailed: 'Не удалось экспортировать чат',
	planAdvisoryReview: 'Совет ревьюера: ',
	planStepAria: (n: number, status: string, desc: string) => `Шаг ${n}, ${status}: ${desc}`,
} as const;

/** Russian UI strings for ErrorDisplay (sidebar-tsx/ErrorDisplay.tsx). */
export const errorDisplayS = {
	header: 'Ошибка',
	unknown: 'Произошла неизвестная ошибка. Подробности — в журнале.',
	hideDetails: 'Скрыть подробности',
	showDetails: 'Показать подробности',
	dismissAria: 'Закрыть ошибку',
	retryLabel: 'Повторить',
	retryAria: 'Повторить операцию',
	rollbackLabel: 'Откатить',
	rollbackAria: 'Откатить изменения',
	openLogsLabel: 'Открыть журналы',
	openLogsAria: 'Открыть журналы',
	technicalDetails: 'Технические подробности: ',
	providerReported: 'Что сообщил провайдер',
} as const;

/** Russian UI strings for VibeTooltip (vibe-tooltip/VibeTooltip.tsx). */
export const tooltipS = {
	starterModelsTitle: 'Хорошие стартовые модели',
	forChat: 'Для чата:',
	forAutocomplete: 'Для автодополнения:',
	useLargest: 'По возможности берите самую большую из этих моделей!',
} as const;

/** Russian UI strings for QuickEditChat (quick-edit-tsx/QuickEditChat.tsx). */
export const quickEditS = {
	placeholder: 'Инструкция или / для шаблона…',
	slashHintRow: 'Шаблоны:',
} as const;

const _pluralRu = (n: number, one: string, few: string, many: string): string => {
	const mod10 = n % 10;
	const mod100 = n % 100;
	if (mod10 === 1 && mod100 !== 11) { return one; }
	if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) { return few; }
	return many;
};

/** Russian UI strings for VibeCommandBar (vibe-editor-widgets-tsx/VibeCommandBar.tsx). */
export const commandBarS = {
	filesChanged: (n: number) => `${n} ${_pluralRu(n, 'файл изменён', 'файла изменено', 'файлов изменено')}`,
	nextLabel: 'Далее',
	acceptAll: 'Принять всё',
	rejectAll: 'Отклонить всё',
	acceptFile: 'Принять файл',
	rejectFile: 'Отклонить файл',
	diffOf: (idx: number, total: number) => `Правка ${idx} из ${total}`,
	noChangesYet: 'Изменений пока нет',
	noChanges: 'Нет изменений',
	fileOf: (idx: number, total: number) => `Файл ${idx} из ${total}`,
	filesCount: (n: number) => `${n} ${_pluralRu(n, 'файл', 'файла', 'файлов')}`,
} as const;

/** Russian UI strings for VibeSelectionHelper (vibe-editor-widgets-tsx/VibeSelectionHelper.tsx). */
export const selectionHelperS = {
	addToChat: 'Добавить в чат',
	editInline: 'Править inline',
	disableSuggestions: 'Отключить подсказки?',
} as const;

/** Russian UI strings for util/inputs.tsx (chat input dropdowns and shared widgets). */
export const inputsS = {
	noResultsFound: 'Ничего не найдено',
	enterTextToFilter: 'Введите текст для фильтра…',
	noChangesFound: 'Нет изменений',
	diffChangeOf: (idx: number, total: number) => `Изменение ${idx} из ${total}`,
} as const;

/** Russian UI strings for image/PDF attachments (util/ImageAttachmentChip, ImageMessageRenderer, PDFAttachmentList, PDFMessageRenderer, ImageLightbox). */
export const attachmentsS = {
	imageAttachmentAria: (filename: string, size: string, status: 'uploading' | 'failed' | 'ready') =>
		`Изображение: ${filename}, ${size}. ${status === 'uploading' ? 'Загружается' : status === 'failed' ? 'Ошибка' : 'Готово'}`,
	processing: 'Обработка…',
	cancelUpload: 'Отменить загрузку',
	cancelProcessing: 'Отменить обработку',
	cancel: 'Отмена',
	removeAttachment: (filename: string) => `Удалить ${filename}`,
	retry: 'Повторить',
	loading: 'Загрузка…',
	imageGridAria: (n: number) => `${n} ${_pluralRu(n, 'изображение', 'изображения', 'изображений')}`,
	pdfGridAria: (n: number) => `${n} PDF`,
	imageClickToZoom: (filename: string) => `Изображение: ${filename}. Клик — увеличить.`,
	imageFallbackAlt: (idx: number) => `Изображение ${idx}`,
	pdfAria: (filename: string) => `PDF: ${filename}`,
	pageOf: (filename: string) => `Страница 1 из ${filename}`,
	pagesCount: (n: number) => `${n} ${_pluralRu(n, 'страница', 'страницы', 'страниц')}`,
	morePages: (n: number) => `+${n} ещё`,
	listAria: (n: number, kind: 'image' | 'pdf') =>
		kind === 'image'
			? `${n} ${_pluralRu(n, 'вложение-изображение', 'вложения-изображения', 'вложений-изображений')}`
			: `${n} PDF-${_pluralRu(n, 'вложение', 'вложения', 'вложений')}`,
	lightboxDialogAria: (idx: number, total: number, filename: string) =>
		`Изображение ${idx} из ${total}: ${filename}`,
	lightboxClose: 'Закрыть лайтбокс',
	lightboxPrev: 'Предыдущее изображение',
	lightboxNext: 'Следующее изображение',
	lightboxGoTo: (idx: number) => `Перейти к изображению ${idx}`,
	lightboxCountSuffix: (idx: number, total: number) => `${idx} из ${total}`,
} as const;

/** Russian UI strings for markdown/ApplyBlockHoverButtons.tsx (chat code-block hover buttons). */
export const markdownApplyS = {
	copyIdle: 'Копировать',
	copyDone: 'Скопировано!',
	copyError: 'Не удалось скопировать',
	goToFile: 'Перейти к файлу',
	stop: 'Остановить',
	apply: 'Применить',
	remove: 'Убрать',
	keep: 'Принять',
	done: 'Готово',
	applying: 'Применяю',
	applyErrorNoFile: 'Ошибка VibeIDE: не удалось запустить Apply. Этот блок Apply работает с текущим файлом, но возможно ни один файл не открыт.',
	applyErrorFile: (path: string) => `Ошибка VibeIDE: не удалось запустить Apply. Этот блок Apply работает с ${path}, но файл может не существовать.`,
	applyErrorRuntime: (e: string) => `Ошибка VibeIDE: проблема при выполнении Apply: ${e}.`,
} as const;

/** Russian UI strings for markdown/ChatMarkdownRender.tsx. */
export const chatMarkdownRenderS = {
	unknownToken: 'Неизвестный токен…',
} as const;


/** Полная справка (Markdown) для вкладки JSON в Workspace; правда о рантайме см. код `vibeConstraintsService`, `toolsService`, `vibeAgentTerritorialLockService`. */
export function workspaceRootJsonDocMarkdown(basename: string): string {
	switch (basename) {
		case 'agent-locks.json':
			return [
				'### Консультативные блокировки записи (**agent-locks**)',
				'',
				'- **Что делает.** Перед сохранением правок через инструменты **write / rewrite / edit** VibeIDE сопоставляет путь файла с вашими записями. Путь берётся **относительно корня папки воркспейса** (формат как в проводнике: `src/app.ts`, `.vibe/rules.md`; прямые слеши).',
				'- **Формат.** Корневое поле **`locks`** — массив объектов:',
				'  - **`holder`** — произвольная подпись владельца или причины (показывается в ошибке или аудите).',
				'  - **`paths`** — массив **glob-паттернов** (как в `glob` VS Code).',
				'  - **`until`** _(опционально)_ — строка времени ISO-8601. Пока `Date.now() ≤ until`, запись действует; без **`until`** — бессрочно. Невалидная дата ⇒ запись **игнорируется**.',
				'- **Жёсткость.** Если включены **не** полностью авто-режимы правок (**agent autopilot** и **авто-подтверждение правок** выключены), совпадение по паттерну **блокирует** сохранение с текстом ошибки и списком `holder`/`patterns`. Если включён автопохожий режим (**autopilot или авто-approve правок**), запись может **пройти**, но в аудит может уйти событие `advisory_territorial_lock` (консультативная фиксация).',
				'- **Подсказка.** Для конфликта «люди vs один агент» заведите **узкий holder** (`human: задача №123 — Имя`) и **ясные glob**. Для временной аренды папки — **`until`**.',
			].join('\n');

		case 'allowed-models.json':
			return [
				'### Whitelist моделей (**allowed-models**)',
				'',
				'- **`models`.** Массив строк. Если массив **пустой** или файл отсутствует ⇒ **нет ограничения**.',
				'- **Логика сопоставления** (метод сервиса): модель считается разрешённой, если **полное совпадение строки без учёта регистра** или **полный идентификатор модели содержит** одну из строк списка (тоже регистронезависимо). Короткая строка вроде «gpt» зацепит и `gpt-4o`, и `my-gpt-lite` — лучше полные суффиксы.',
				'- **Когда подхватывается.** Файл перечитывается вместе с `constraints.json` при старте и после сохранения из этой формы (`save` триггерит `reload`).',
				'- **Честно про текущий код.** Поле загружается в `IVibeConstraintsService`; публичный метод **`isModelAllowed` существует**, но на момент этой сборки **ни один путь отправки сообщения не вызывает его** ⇒ список **не отсекает** выбор модели в UI автоматически. Используйте файл как зафиксированную политику команды и задел; для реальной экономии ключей ограничивайте доступ к провайдерам во **встроенных настройках**.',
			].join('\n');

		case 'constraints.json':
			return [
				'### Жёсткие ограничения IDE (**constraints**)',
				'',
				'- **Не обходится промптами** — это вызовы на уровне инструментов до записи/части операций.',
				'- **`rules`** — массив правил:',
				'  - **`deny_write` + `pattern` + необязательный `message`** — блокирует любую запись агента: правку, перезапись, создание и удаление файла, если путь совпадает с **glob-подобным** шаблоном (`*`, `?`, `**`; совпадение по границам папок в любом месте пути внутри проекта).',
				'  - **`deny_read` + `pattern`** — блокирует чтение: файл не отдаёт ни `read_file`, ни поиск, ни другие читающие инструменты. Чтобы просто убрать шум из контекста, удобнее **`.vibe/ignore`**.',
				'  - Путь проверяется **развёрнутым**: `..` и символические ссылки правило не обходят — оно действует для каждого имени файла. Шаблон без `/` в начале ищется внутри проекта на любой глубине, но не в папках над его корнем; с `/` в начале — от корня проекта. Регистр в запрете не важен. Полная спека — `docs/manuals/agentPathRulesSpec.md`.',
				'  - Типы **`max_lines_per_function`** и **`deny_age`** заданы в типах, но **в текущей реализации `checkWriteAllowed` они не проверяются** — не рассчитывайте на них.',
				'- **Отдельно:** `.vibe/goals.md` — по умолчанию агент **может** писать через инструменты; чтобы сделать файл только для человека, добавьте **`deny_write`** для `.vibe/goals.md` в **constraints.json**.',
			].join('\n');

		case 'pinned.json':
			return [
				'### Закрепления (**pinned**)',
				'',
				'- **Что это.** Согласованный командой список «что считать ключевым контекстом» — файлы и логические символы. Создаётся `vibeConfigInitService` при первом открытии `.vibe/`.',
				'- **Структура.**',
				'  - **`files`** — пути относительно корня воркспейса (`docs/architecture.md`, `src/domain/core/types.ts`) или glob-паттерны вашей договорённости.',
				'  - **`symbols`** — строковые ключи: имена классов/функций/модулей в принятой команде нотации (например `workspace:ClassName`, `AuthFlow`, `AppService`).',
				'  - **`vibeVersion`** — ориентир для миграций (`' + VV + '`).',
				'- **Где читается в коде.** `vibeUnifiedConfigService` экспонирует поле `pinnedFiles` в snapshot для UI (`vibeUnifiedConfigService.ts` — Phase 2 stub); **автоприклеивания к промпту агента в этом релизе нет**, файл — задел и зафиксированная политика.',
				'- **Отличие от других механизмов.**',
				'  - **`@`-вложения в чате** — точечно прикрепляют конкретный файл к одному сообщению (динамический контекст).',
				'  - **`rules.md` / AGENTS.md** — текст для **GUIDELINES** (правила и стиль).',
				'  - **`pinned.json`** — namespace «важных артефактов», на которые ссылаются rules и которые команда договаривается всегда обсуждать.',
				'- **Практика.** Держите минимальный живой список (5-10 записей). Важное всё равно прикрепляйте `@`-вложением или цитируйте через `rules.md`. Не превращайте файл в bookmark всего проекта — это снизит ценность сигнала.',
			].join('\n');

		case '.window-lock.json':
			return [
				'### Координатор окон VibeIDE — runtime (**.window-lock**)',
				'',
				'- **Что это.** Runtime-арбитраж владельца workspace, когда у вас открыто **несколько окон VibeIDE на одной папке**. Один процесс держит lock + heartbeat (20с cadence / 60с TTL), остальные становятся observer\'ами для `.vibe/`.',
				'- **Редактировать руками не нужно.** Файл пишется и обновляется автоматически через `vibeMultiWindowCoordinatorContribution`. В нём только runtime-поля: `pid`, `startedAtMs`, `lastHeartbeatAtMs`, `windowId`.',
				'- **В git не коммитится** — должен быть в `.gitignore` (по дефолту весь `.vibe/` исключён, кроме `pinned.json` / `rules.md` / `goals.md`; см. wizard `vibe init`).',
				'- **«Застрял» после краша.** Если VibeIDE упал ненормально и при следующем запуске диалог предлагает takeover — нажмите **«Перехватить»**. В крайнем случае при **закрытых** окнах файл можно безопасно удалить вручную — при старте создастся новый.',
				'- **Полная справка:** см. `windowLockPolicy.ts` (`decideWindowRole`, 18 unit-тестов).',
			].join('\n');

		case 'permissions.json':
			return [
				'### Списки путей для агента (**permissions**)',
				'',
				'- **Что это.** Белые и чёрные списки путей для файловых инструментов агента: `allow_write`, `deny_write`, `allow_read`, `deny_read` — массивы glob-шаблонов (`*`, `?`, `**`).',
				'- **Как решается.** Запрет (`deny_*`) сильнее разрешения. Непустой `allow_*` — белый список: всё, что в него не входит, закрыто; пустой или отсутствующий список ничего не ограничивает. Запреты из `constraints.json` действуют отдельно, и разрешение здесь их **не отменяет**: путь должны пропустить оба файла.',
				'- **Что проверяется.** Каждое чтение и каждая запись агента, включая создание и удаление файлов, и результаты поиска. Путь проверяется развёрнутым: `..` и символические ссылки правило не обходят. Шаблоны считаются от корня проекта: `src/**` — это папки `src` внутри проекта, а не над ним. Запреты не зависят от регистра, разрешения совпадают только точно.',
				'- **Когда подхватывается.** Сразу после сохранения файла, перезапускать окно не нужно.',
				'- **Git.** По умолчанию файл **не** исключён из git. Если это ваши личные исключения, а не договорённость команды, добавьте `permissions.json` в `.vibe/.gitignore`.',
				'- **Полная спека** — `docs/manuals/agentPathRulesSpec.md`.',
			].join('\n');

		case 'persona.json':
			return [
				'### Стиль ответа агента (**persona**)',
				'',
				'- **Что это.** Tone-of-voice настройки агента на уровне workspace: краткость, готовность задавать уточняющие вопросы, формат списков, привычные обороты.',
				'- **Основные поля.**',
				'  - **`verbosity`** — `"terse" | "normal" | "verbose"`. Дефолт `normal`.',
				'  - **`ask_before_assume`** — `true` ⇒ агент явно спрашивает при неоднозначности вместо «угадываю и делаю». Дефолт `false`.',
				'  - **`tone`** _(опционально)_ — произвольная строка-описание («строгий ревьюер», «дружелюбный наставник»).',
				'  - **`language`** _(опционально)_ — `"ru" | "en" | …`; перекрывает глобальную `vibeide.agent.responseLanguage`.',
				'- **Где читается.** `vibePersonaService` читает файл и экспонирует значения в `vibeUnifiedConfigService` snapshot; используется при сборке system prompt.',
				'- **Связь с `.vibe/personas/`.** Подкаталог `personas/` хранит **именованные пресеты** (можно переключать через палитру `VibeIDE: Switch Persona`). `persona.json` в корне — **активный** профиль, дефолт workspace.',
				'- **Git-стратегия.** Обычно **коммитится** (команда договаривается об общем стиле). Если хотите личную persona — добавьте в локальный `.gitignore`.',
			].join('\n');

		case 'commands.json':
			return [
				'### Проектные команды (**commands**) — терминальные скрипты с UI-кнопкой',
				'',
				'- **Что это в одной фразе.** Список многоразовых команд проекта (терминал/скрипты), которые видны в **палитре**, в **тулбаре статус-бара** (для `pinned: true`) и могут запускаться вручную или агентом.',
				'',
				'#### Отличие от `/my:` и `/workflow:`',
				'',
				'| Механизм | Файлы | Что делает | Кто исполняет |',
				'|---|---|---|---|',
				'| **`commands.json`** | этот файл | **Запускает shell-команду** в терминале | IDE |',
				'| **`/my:имя`** | `.vibe/prompts/имя.md` | **Подставляет текст** в чат с переменными `$VAR` | LLM |',
				'| **`/workflow:имя`** | `.vibe/workflows/имя.json` | **Многошаговый сценарий** в чат для агента | LLM |',
				'',
				'#### Структура записи',
				'',
				'- **`id`** _(обязательно)_ — латиница, цифры, дефисы; ≤64 символов; уникален в файле.',
				'- **`name`** _(обязательно)_ — отображаемое имя кнопки/пункта палитры.',
				'- **`description`** _(опционально)_ — текст для тултипа и подсказки в палитре.',
				'- **`command`** _(обязательно)_ — исполняемый файл (`npm`, `docker`, `python`).',
				'- **`args[]`** _(опционально)_ — аргументы (`["run", "lint"]`).',
				'- **`cwd`** _(опционально)_ — рабочая папка относительно корня workspace.',
				'- **`env{}`** _(опционально)_ — переменные окружения (`{"DB_ENV": "dev"}`).',
				'- **`shell`** _(опционально, `false` по дефолту)_ — запуск через `/bin/sh -c` / `cmd.exe`. Включайте только если **точно** нужны pipe `|`, `&&`, glob.',
				'- **`terminal`** — `"integrated"` (встроенный VS Code терминал, по дефолту) или `"external"` (системная консоль).',
				'- **`pinned`** _(опционально, `false`)_ — показать кнопку в статус-баре.',
				'- **`order`** _(опционально, `0`)_ — порядок сортировки в тулбаре (слева направо).',
				'- **`icon`** _(опционально)_ — codicon (`zap`, `play`, `rocket`).',
				'',
				'#### Плейсхолдеры и секреты',
				'',
				'- **`$ENV_NAME`** — подставляется значение переменной окружения процесса VibeIDE.',
				'- **`${secret:NAME}`** — подставляется секрет из безопасного хранилища VibeIDE (`safeStorage`). Если значение не задано — команда **не запустится** с уведомлением «отсутствуют значения для плейсхолдеров».',
				'- **Где задать секреты:** палитра `VibeIDE: Manage Secrets` (или через `vibeide.commands.*` команды).',
				'- **Литералы вида `password=...`** в `command`/`args`/`env` — отлавливаются санитайзером (`findSuspiciousLiteralSecrets`) и блокируются с предупреждением.',
				'',
				'#### Как запустить',
				'',
				'1. **Палитра (`Ctrl+Shift+P`)** → начните набирать «Run Project Command» → выбор из Quick Pick.',
				'2. **Статус-бар** — для `pinned: true` команд появится кнопка с именем команды. Левый клик открывает Quick Pick, правый клик → контекстное меню «Run / Edit / Pin/Unpin / Copy command line / Delete».',
				'3. **Хоткей** — если назначен (см. `Ctrl+K Ctrl+S`, фильтр «vibeide.commands»). `allocateDefaultChords` раздаёт default-chord по порядку команд.',
				'4. **Из чата агента** — агент может вызвать команду через `run_project_command` tool (если включён в текущем профиле).',
				'',
				'#### Разрешение на запуск',
				'',
				'- При первом запуске команды VibeIDE **спрашивает разрешение**.',
				'- Разрешение хранится **в хранилище IDE (профиль)**, по папке проекта, а **не в репозитории**: файл внутри репозитория приехал бы с тем же пулл-реквестом, что и команда, и одобрил бы её сам.',
				'- Привязано к **отпечатку команды** — SHA-256 от `id + command + args + cwd + env + shell`.',
				'- **Любое изменение** одного из этих полей → отпечаток меняется → потребуется повторное разрешение.',
				'- В папке, которой не доверяет **Workspace Trust**, IDE спрашивает при каждом запуске и ничего не запоминает.',
				'- Прежний файл `.vibe/commands.trust.json` больше не читается: его можно удалить.',
				'',
				'#### Git-стратегия',
				'',
				'- **`commands.json`** — **коммитится** (команда команды).',
				'- Разрешения на запуск **в git не попадают вообще**: они в хранилище IDE у каждого разработчика свои.',
				'',
				'#### Безопасность',
				'',
				'- `constraints.json` и санитайзер (`projectCommandsSanitizer.checkCommandConstraints`, `checkCwdTraversal`) применяются **до** запуска.',
				'- `cwd` не может выходить за пределы workspace (anti-traversal).',
				'- `command` сверяется с deny-листами; пользователь видит причину отказа.',
				'',
				'#### Импорт из `.vscode/tasks.json`',
				'',
				'- Палитра → «Import from tasks.json» (`vibeide.commands.importTasksJson`). Diff-preview показывает добавляемые / изменённые / удаляемые команды.',
				'- Импорт-сервис фильтрует подозрительные на секреты записи.',
				'',
				'#### Пример',
				'',
				'```json',
				'{',
				`\t"vibeVersion": "${VV}",`,
				'\t"commands": [',
				'\t\t{',
				'\t\t\t"id": "lint",',
				'\t\t\t"name": "Run lint",',
				'\t\t\t"description": "Запустить ESLint на проекте",',
				'\t\t\t"command": "npm",',
				'\t\t\t"args": ["run", "lint"],',
				'\t\t\t"terminal": "integrated",',
				'\t\t\t"pinned": true,',
				'\t\t\t"order": 10',
				'\t\t},',
				'\t\t{',
				'\t\t\t"id": "deploy-dev",',
				'\t\t\t"name": "Deploy to dev",',
				'\t\t\t"command": "python",',
				'\t\t\t"args": ["scripts/deploy.py", "--env", "$DEPLOY_ENV", "--token", "${secret:DEPLOY_TOKEN}"],',
				'\t\t\t"terminal": "integrated"',
				'\t\t}',
				'\t]',
				'}',
				'```',
			].join('\n');

		case 'commands.trust.json':
			return [
				'### Прежний файл разрешений на запуск (**commands.trust**)',
				'',
				'- **Что это.** Остаток прежних версий. Разрешения на запуск проектных команд теперь хранятся в хранилище IDE (профиль), а не в репозитории.',
				'- **Не читается.** Любое содержимое этого файла ничего не разрешает: файл внутри репозитория мог бы одобрить команду теми же руками, что её написали.',
				'- **Можно удалить.** Прежние разрешения не переносились — первый запуск каждой команды спросит заново.',
				'- **Сброс разрешения:** палитра → «VibeIDE: Revoke Project Command Trust» (`vibeide.commands.revokeTrust`) — удалит запись и потребует повторное разрешение.',
				'- **Подробности:** см. справку для `commands.json` выше (раздел «Разрешение на запуск»).',
			].join('\n');

		case 'onboarding.json':
			return [
				'### Состояние онбординга — runtime (**onboarding**)',
				'',
				'- **Что это.** Локальный runtime-файл, который отслеживает, какие onboarding-toasts и welcome-шаги пользователь уже видел (чтобы не показывать дважды).',
				'- **Редактировать руками не нужно.** Записывается соответствующими сервисами при показе toast / прохождении шага.',
				'- **Сбросить onboarding:** палитра → `VibeIDE: Reset Project Commands Onboarding` (`vibeide.commands.resetOnboarding`) — заново покажет вводные подсказки про Project Commands.',
				'- **Git-стратегия.** Обычно **в `.gitignore`** (личное состояние). Не критично, если попадёт в коммит — другие просто увидят шаги пройденными.',
			].join('\n');

		default:
			return [
				'### Любой другой `.json` в корне `.vibe/`',
				'',
				`- Сохраняйте **валидный JSON** и поле **vibeVersion** по договорённости команды (сейчас ориентир **${VV}**).`,
				'- Встроенная логика VibeIDE **не импортирует произвольные** корневые JSON — они для скриптов, CI и ваших процессов, пока вы сами их не начнёте читать.',
				'- Если этот файл создан VibeIDE автоматически и непонятно, как им пользоваться — проверьте список руководств: `agent-locks`, `allowed-models`, `constraints`, `pinned`, `permissions`, `persona`, `commands`, `commands.trust`, `onboarding`, `.window-lock`.',
			].join('\n');
	}
}


/** Подробные примеры JSON для кнопки «Подставить пример». */
export const VIBE_CONSTRAINTS_JSON_EXAMPLE = `${JSON.stringify(
	{
		vibeVersion: VV,
		_comment_file:
			'Жёсткие запреты для агента: deny_write — любая запись, deny_read — чтение и поиск. См. справку в форме.',
		rules: [
			{
				_comment_rule: 'Пример 1 — запрет перезаписи секретов и prod-конфигов под glob.',
				type: 'deny_write',
				pattern: '**/.env*',
				message: 'Секреты и .env только вручную, без инструментов агента',
			},
			{
				_comment_rule: 'Пример 2 — любой файл с суффиксом .pem в дереве.',
				type: 'deny_write',
				pattern: '**/*.pem',
				message: 'Ключи не трогаем из чата',
			},
			{
				type: 'deny_read',
				pattern: '**/internal-audit/**',
				message: 'Внутренний аудит агенту не читать — ни чтением, ни поиском',
			},
		],
	},
	null,
	'\t',
)}\n`;

export const VIBE_PERMISSIONS_JSON_EXAMPLE = `${JSON.stringify(
	{
		vibeVersion: VV,
		_comment_file:
			'Списки путей для агента. deny_* сильнее allow_*; непустой allow_* — белый список, всё остальное закрыто. Запреты constraints.json отсюда не отменяются.',
		allow_write: ['src/**', 'docs/**', 'tests/**'],
		deny_write: ['src/generated/**', '**/*.lock'],
		deny_read: ['**/fixtures/private/**'],
	},
	null,
	'\t',
)}\n`;

export const VIBE_ALLOWED_MODELS_JSON_EXAMPLE = `${JSON.stringify(
	{
		vibeVersion: VV,
		_comment_file:
			'Пустой models = любая модель. Непустой = whitelist; см. справку: сопоставление по равенству или substring (регистр игнорируется). На текущую сборку — без автоблокировки выбора в UI.',
		models: [
			'claude-opus',
			'gpt-5',
			'qwen2.5-coder',
		],
	},
	null,
	'\t',
)}\n`;

export const VIBE_PINNED_JSON_EXAMPLE = `${JSON.stringify(
	{
		vibeVersion: VV,
		_comment_files:
			'Пути от корня репозитория или понятная вам кодировка; автоподтяжка в промпт может быть не включена — см. справку.',
		_comment_symbols:
			'Строковые ключи символов/модулей по договорённости команды (точный формат на ваш стандарт).',
		files: [
			'docs/architecture.md',
			'src/domain/core/types.ts',
		],
		symbols: [
			'AppService',
			'AuthFlow',
		],
	},
	null,
	'\t',
)}\n`;

export const VIBE_AGENT_LOCKS_JSON_EXAMPLE = `${JSON.stringify(
	{
		vibeVersion: VV,
		_comment_file:
			'Массив locks: holder + glob paths относительно корня воркспейса; until опционально (ISO UTC). Один объект с until, второй без срока.',
		locks: [
			{
				_comment: 'Человек ведёт крупный рефакторинг — до указанной даты агенту лучше не трогать эти файлы.',
				holder: 'human: платёжный модуль — Алекс до ревью',
				paths: [
					'src/features/billing/**/*',
					'package.json',
				],
				until: '2026-06-01T09:00:00.000Z',
			},
			{
				holder: 'no-agent-touch: кодоген без ручной проверки',
				paths: [
					'generated/**/*',
				],
			},
		],
	},
	null,
	'\t',
)}\n`;

/** Default example for arbitrary `.json` in `.vibe/` root. */
export const VIBE_GENERIC_ROOT_JSON_EXAMPLE = `{\n\t"vibeVersion": "${VV}",\n\t"_comment": "Пример произвольного корневого JSON под ваш пайплайн"\n}\n`;

/** Tool approval type labels (shown next to auto-approve switches). */
export const toolApprovalLabel = (t: string): string => {
	switch (t) {
		case 'terminal': return 'Всегда разрешать команды терминала';
		case 'MCP tools': return 'Всегда разрешать инструменты MCP';
		default: return `Всегда разрешать ${t}`;
	}
};

/** Подсказка под постоянными разрешениями: где вообще выбирают режим агента */
export const toolApprovalModeHint = 'Режим агента выбирается в списке «Режим» под полем ввода';


export const appearanceS = {
	themesTitle: 'Тема оформления',
	themesHint: 'Темы, которые поставляются с VibeIDE, и базовые из VS Code. Установленные из маркетплейса — по кнопке ниже.',
	ourThemeTag: 'наша',
	themesEmpty: 'Список тем пока не загружен.',
	allThemesButton: 'Все темы…',
	dayNightTitle: 'День и ночь',
	dayNightHint: 'Кнопка в панели чата переключает между этими двумя темами. Здесь выбирается, какие именно.',
	dayThemeLabel: 'Днём:',
	nightThemeLabel: 'Ночью:',
	switchNowButton: 'Переключить сейчас',
} as const;

export const nav = {
	workspace: 'Рабочая область',
	models: 'Модели',
	localProviders: 'Локальные провайдеры',
	providers: 'Облачные провайдеры',
	featureOptions: 'Функции',
	pageVision: 'Чтение сканов',
	general: 'Общие',
	appearance: 'Оформление',
	notifications: 'Уведомления',
	safety: 'Безопасность',
	mcp: 'MCP',
	agents: 'Агенты',
	all: 'Все настройки',
} as const;

/** Settings → «Агенты»: реестр внешних агентов по протоколу ACP */
export const agentsS = {
	intro: 'Внешние агенты работают по протоколу ACP: у каждого свои модель, цикл и инструменты, а IDE даёт им контекст редактора и спрашивает у вас разрешения. Звать агента нужно в чате: он стоит в списке моделей, в группе «Внешние агенты». Здесь он описывается и ставится.',
	addFromRegistry: 'Добавить из реестра ACP',
	addFromRegistryHint: 'Пакет ставится ровно той версии, что в реестре; бинарь — только со сверкой sha256.',
	problems: 'Есть замечания:',
	empty: 'Агентов нет ни в .vibe/agents.json проекта, ни в ~/.vibe/agents.json этой машины, ни в ~/.jetbrains/acp.json — звать некого. Добавьте агента из реестра ACP кнопкой выше или опишите его сами: формат — в docs/manuals/agentsSpec.md, его можно отдать модели.',
	layerTitle: {
		project: 'Проект',
		machine: 'Эта машина',
		jetbrains: 'JetBrains',
	} as const,
	layerHint: {
		project: '.vibe/agents.json едет в репозитории: набор агентов у команды общий. Самый сильный слой.',
		machine: '~/.vibe/agents.json: агенты этой машины, туда ложатся скачанные из реестра бинарники. Слабее проекта.',
		jetbrains: '~/.jetbrains/acp.json: агенты, которых поставили VibeIDEA и IDE JetBrains. Файл только читается, самый слабый слой.',
	} as const,
	layerEmpty: 'Пусто',
	openFile: (file: string) => `Открыть ${file}`,
	fromRegistry: (version: string) => `из реестра ACP, версия ${version}`,
	update: (name: string, from: string, to: string) => `Обновить ${name}: ${from} → ${to}`,
	updateTitle: 'Новая версия в реестре ACP: подтвердите, что именно будет запускаться или скачиваться',
	mcpTitle: 'MCP-серверы проекта для этого агента',
	mcpNone: 'В mcp.json серверов нет. Агент получит только MCP-сервер редактора (открытый файл, выделение, ошибки).',
	mcpReadOnly: 'Этот файл IDE не правит: агент получает все серверы из mcp.json, которые можно передать. Чтобы ограничить список, опишите агента в .vibe/agents.json с полем "mcpServers": проектная запись сильнее.',
	mcpAll: 'Список не задан: агент получает все серверы из mcp.json, которые можно передать, вместе с их ключами из env и заголовков. Снимите отметку, чтобы ограничить список.',
	mcpListed: 'Агент получает только отмеченные серверы.',
	mcpReset: 'Передавать все',
	mcpResetTitle: 'Убрать список из agents.json: агент снова получит все серверы из mcp.json',
	mcpSkipped: (name: string, reason: string) => `Сервер «${name}» агенту не передан: ${reason}.`,
	moreSettings: 'Передача файлов агенту, доступ к редактору и реестр ACP настраиваются в параметрах',
	openAcpSettings: 'vibeide.acp',
} as const;

export const safetyS = {
	sectionTitle: 'Безопасность и диагностика',
	sectionDesc: 'Параметры авто-стэша, маршрутизации моделей по путям и дашборд Performance Guardrails.',

	autostashTitle: 'Auto-stash перед агентским edit',
	autostashDesc: 'Стэш незакоммиченных изменений перед массовыми правками агента. agent-protected target в `vibeide.constraints` всегда выигрывает над `never`.',
	autostashAlways: 'Всегда стэшить',
	autostashAlwaysHint: 'Стэшит даже на «чистом» дереве; гарантирует точку отката, но создаёт лишние stash entries.',
	autostashDirtyOnly: 'Только при «грязном» дереве',
	autostashDirtyOnlyHint: 'Стэш только если есть незакоммиченные изменения. Рекомендуемый default.',
	autostashNever: 'Никогда',
	autostashNeverHint: 'Отключает auto-stash. agent-protected target в constraints обходит этот выбор (защита от потери критических файлов).',

	modelRoutingTitle: 'Per-file маршрутизация моделей',
	modelRoutingDesc: 'Pure helper `modelRoutingByPath` уже принимает правила match→model. Live-редактор правил пока в backlog; используйте `.vibe/model-routing.json` напрямую.',
	modelRoutingEditFile: 'Открыть .vibe/model-routing.json',

	perfGuardrailsTitle: 'Performance Guardrails dashboard',
	perfGuardrailsDesc: 'Сводка trip count / max / avg / threshold по каждому защитному правилу за текущую сессию. Live-агрегатор `perfGuardrailsAggregator` собирает данные; UI-просмотр откроется в Output channel.',
	perfGuardrailsOpen: 'Открыть `vibe doctor --perf`',
	perfGuardrailsBacklog: 'Live dashboard в Settings — backlog (нужны streaming hooks из Performance Guardrails service).',

	// L991-992 — PerfGuardrailsPanel.tsx
	perfPanelTitle: 'Performance Guardrails',
	perfPanelIntro: 'Защитные правила (P95 latency, max memory, max FIM context) фиксируют срабатывания в `vibe doctor --perf` и в Output channel «VibeIDE Perf».',
	perfPanelRefresh: 'Обновить снимок',
	perfPanelOpenOutput: 'Открыть Output channel',
	perfPanelEmpty: 'За текущую сессию ни одно правило не срабатывало.',
	perfPanelColRule: 'Правило',
	perfPanelColTrips: 'Срабатываний',
	perfPanelColAvg: 'Среднее',
	perfPanelColMax: 'Макс.',
	perfPanelColThreshold: 'Порог',

	// L991-992 — MemoryPanel.tsx
	memoryPanelTitle: 'Память сессии',
	memoryPanelIntro: 'Записи, накопленные `VibeSessionMemoryService` за текущую сессию. Они подмешиваются в системный промпт, влияют на edit-risk-vs-confidence и хранятся в `.vibe/session-memory.jsonl`.',
	memoryPanelReload: 'Перечитать с диска',
	memoryPanelClear: 'Очистить (только текущая сессия)',
	memoryPanelClearConfirm: 'Очистить in-memory snapshot? Файл .vibe/session-memory.jsonl останется на диске.',
	memoryPanelEmpty: 'Записей нет — память пустая.',
	memoryPanelColKind: 'Тип',
	memoryPanelColAge: 'Возраст',
	memoryPanelColPreview: 'Содержимое',
	memoryPanelDocsLink: 'Документация: docs/v1/session-memory.md',

	// R.4.1 — Project rules panel
	rulesPanelTitle: 'Правила проекта',
	rulesPanelIntro: 'Найденные правила: личные `~/.vibe/AGENTS.md` и `~/.vibe/rules/**`, проектные `.vibe/rules.md`, `AGENTS.md`, `AGENTS.local.md`, `.vibe/rules/**` (`.md`/`.mdc`). Включённые подмешиваются в системный промпт с метками источника: личные идут первыми, при конфликте сильнее правило проекта. Условные (`alwaysApply:false` / `globs` / `triggers`) активируются по контексту или через `@rule:<имя>`.',
	rulesPanelReload: 'Перечитать',
	rulesPanelEmpty: 'Правил проекта не найдено.',
	rulesPanelColEnabled: 'Статус',
	rulesPanelColSource: 'Источник',
	rulesPanelColSize: 'Размер',
	rulesPanelOn: 'Вкл',
	rulesPanelOff: 'Выкл',
	rulesPanelRedacted: '(секреты вычищены)',
	rulesPanelPersonal: 'личное',
	rulesPanelDocsLink: 'Клик по источнику — превью содержимого. Тоггл выключает правило только в этом workspace.',
	rulesModeAlways: 'всегда',
	rulesModeTrigger: 'триггер',
	rulesModeGlob: 'glob',
	rulesModeAgent: 'по запросу',
	rulesPanelSummary: (n: number, kb: number, off: number) => `${n} правил · ~${kb} КБ · ${off} выкл`,

	// Settings.tsx — extra (L481 long-tail)
	perfPanelRunDoctorMsg: 'Запустите `npx vibe doctor --perf` в терминале для текстового отчёта.',
	ageLessThanMin: '<1 мин',
	ageMinutes: (n: number) => `${n} мин`,
	ageHours: (n: number) => `${n} ч`,
	ageDays: (n: number) => `${n} дн`,
	modelsCountTotal: (n: number) => `${n} всего`,

	// O.10 — AutoDowngradeOverridesPanel (Tool-call resilience)
	autoDowngradeTitle: 'Auto-detected tool-call overrides',
	autoDowngradeIntro: 'Модели, автоматически переведённые на XML-формат тулов из-за повторных quirk-ошибок (например, эмиссия численных имён тулов "0"/"1"/"5" или пропуск обязательных полей). Действует TTL 7 дней — после этого override снимется и модели снова дадут native function-calling.',
	autoDowngradeEmpty: 'Сейчас все модели работают на дефолтном формате tool-call. Если модель начнёт повторно ломаться на quirks, она автоматически появится здесь.',
	autoDowngradeColProvider: 'Провайдер',
	autoDowngradeColModel: 'Модель',
	autoDowngradeColReason: 'Причина',
	autoDowngradeColAge: 'Обнаружено',
	autoDowngradeColTTL: 'TTL осталось',
	autoDowngradeColActions: 'Действия',
	autoDowngradeRevert: 'Снять',
	autoDowngradePin: 'Закрепить',
	autoDowngradeRevertHint: 'Удалить override полностью — модель попробует native FC на следующем запросе. Если quirk остался, override автоматически вернётся.',
	autoDowngradePinHint: 'Конвертировать auto-detected в manual override — он не истечёт по TTL. Используйте если знаете, что модель навсегда сломана на native FC.',
	autoDowngradeTTLExpired: 'истекло',
	autoDowngradeReasonNumeric: 'Численные имена тулов (minimax/qwen quirk)',
	autoDowngradeReasonMissingField: 'Пропущенные обязательные параметры',
	autoDowngradeReasonWrongName: 'Несуществующие имена тулов',
	autoDowngradeReasonOther: 'Прочие повторные ошибки tool-call',

	// Tool-call normalization counters panel (Observability)
	normalizeTitle: 'Нормализация tool-call: какой слой несёт нагрузку',
	normalizeIntro: 'Живые счётчики слоёв парсера, чинящих «нестандартные» вызовы инструментов от моделей. Счёт — с запуска IDE (или с последнего сброса), по всем моделям вместе. Если у слоя растёт счётчик — текущая модель эмитит именно эту форму, и её тащит соответствующая защита.',
	normalizeEmpty: 'Все счётчики по нулям — модели шлют канонические tool-call, слои защиты не задействованы.',
	normalizeColLayer: 'Слой',
	normalizeColHits: 'Срабатываний',
	normalizeRefresh: 'Обновить',
	normalizeReset: 'Сбросить счётчики',
	normalizeResetHint: 'Обнулить и посмотреть, какой слой тащит конкретную модель: сбросьте, поработайте на ней, обновите.',
	normalizeLoadError: 'Не удалось получить счётчики',
	normalizeLayerFullPath: 'Полные пути имён — тул назван путём/неймспейсом (functions.read_file), имя приведено к каноничному',
	normalizeLayerDsml: 'DSML-разметка (deepseek) — конвертирована в канонический XML',
	normalizeLayerWrapper: 'Vendor-обёртки вокруг вызова (например <minimax:tool_call>) — сняты',
	normalizeLayerInvoke: 'Форма <invoke name=\u2026> — конвертирована в канон',
	normalizeLayerPairedAttr: 'Парный тег с аргументами в атрибутах — развёрнут в канон',
	normalizeLayerSelfClosing: 'Self-closing тег (<read_file path=\u2026 />) — развёрнут в канон',
	normalizeLayerJsonArray: 'JSON-массив вызовов в тексте — конвертирован в канон',
	normalizeLayerSafetyNetPaired: 'Safety-net: непризнанный парный тул-тег срезан из ответа (плейсхолдер)',
	normalizeLayerSafetyNetSelfClosing: 'Safety-net: непризнанный self-closing тул-тег срезан из ответа',
	normalizeLayerSafetyNetVendor: 'Safety-net: vendor-мусор вокруг вызова вычищен',
} as const;

export const modelsS = {
	refreshUpToDate: (providerTitle: string) => `${providerTitle}: модели актуальны!`,
	refreshNotFound: (providerTitle: string) => `${providerTitle}: не найден!`,
	refreshManual: (providerTitle: string) => `Обновить список моделей ${providerTitle} вручную.`,
	catalogRefreshed: (providerTitle: string) => `Каталог ${providerTitle} обновлён!`,
	catalogFailed: (providerTitle: string) => `Не удалось обновить каталог ${providerTitle}`,
	catalogRefresh: (providerTitle: string) => `Обновить каталог моделей ${providerTitle}`,
	add: 'Добавить',
	confirmReset: 'Подтвердить сброс',
	invalidJson: 'Неверный JSON',
	changeDefaultsTitle: (modelName: string, providerTitle: string) =>
		`Изменить значения по умолчанию для ${modelName} (${providerTitle})`,
	modelPackaged: (modelName: string) =>
		`${modelName} входит в поставку VibeIDE — обычно менять эти параметры не нужно.`,
	modelUnknown: 'Модель не распознана VibeIDE.',
	modelRecognized: (modelName: string, recognizedModelName: string) =>
		`VibeIDE распознаёт ${modelName} («${recognizedModelName}»).`,
	overrideDefaults: 'Переопределить параметры модели',
	sourcecodeRef: (link: string) =>
		`См. [исходники](${link}) как справку по JSON (для продвинутых).`,
	cancel: 'Отмена',
	save: 'Сохранить',
	tooltipShowInDropdown: 'Показать в списке',
	tooltipHideFromDropdown: 'Скрыть из списка',
	tooltipDetectedLocally: 'Обнаружено локально',
	tooltipCustomModel: 'Пользовательская модель',
	tooltipAdvanced: 'Расширенные параметры',
	tooltipDelete: 'Удалить',
	tooltipVisionAuto: 'Изображения: режим авто — vision определяется по эвристике и каталогу. Кликните, чтобы включить принудительно (полезно для новой vision-модели, которую эвристика ещё не знает).',
	tooltipVisionForcedOn: 'Изображения включены принудительно для этой модели. Кликните, чтобы выключить.',
	tooltipVisionForcedOff: 'Изображения выключены принудительно для этой модели — полезно, если провайдер заявляет vision, но молча игнорирует картинку. Кликните, чтобы вернуть режим авто.',
	selectProvider: 'Выберите провайдера.',
	enterModelName: 'Введите имя модели.',
	modelExists: 'Такая модель уже есть.',
	noProviders: 'Провайдеры ещё не настроены. Списки моделей появятся после сохранения ключей API или конечных точек на вкладке ',
	providersTabStrong: 'Облачные провайдеры',
	noProviders2: ' (и обновления там, где доступно).',
	showEmptyLocal: 'Показывать пустые локальные провайдеры',
	showEmptyLocalTitle: 'Ollama, vLLM и LM Studio считаются настроенными по одному только адресу по умолчанию, поэтому их карточки видны даже там, где локальный сервер никогда не ставили. Выключено — карточка появляется, как только у провайдера есть хотя бы одна модель; добавить первую можно через «Добавить модель» ниже, там доступны все провайдеры.',
	defaultsHidden: 'Значения по умолчанию скрыты, пока не подключён провайдер — список короче.',
	added: 'Добавлено',
	providerNamePh: 'Имя провайдера',
	modelNamePh: 'Имя модели',
	addModel: 'Добавить модель',
	noConfiguredProviders: 'Пока нет настроенных провайдеров.',
	/** Placeholder for substring filter in the model list (matches model id, case-insensitive). */
	modelSearchPlaceholder: 'Поиск по имени модели…',
	/** Filter toggle: show only models whose per-row switch is on (visible in dropdowns). */
	modelsOnlyActiveLabel: 'активные',
	modelsOnlyActiveTitle:
		'Показывать в списке только модели, включённые переключателем (видимые в списках выбора модели).',
	/** Inline pill rendered next to free models (Pollinations + `:free`-suffixed ids). */
	freeBadgeLabel: 'free',
	freeBadgeTooltip: 'Бесплатная модель',
	/** Vendor grouping: catalogues like OpenRouter ship hundreds of models under `vendor/name` ids. */
	modelsGroupOther: 'Прочие',
	modelsGroupHint: 'Модели сгруппированы по вендору — так их видно целиком, а не сплошным списком.',
	modelsGroupExpandAll: 'Развернуть все',
	modelsGroupCollapseAll: 'Свернуть все',
} as const;

export const providersS = {
	/** Блок провайдеров из файлов `.vibe/providers/` (Anthropic, OpenAI, Gemini… из набора и заведённые самим человеком) */
	dynamicProvidersTitle: 'Свои провайдеры',
	dynamicProvidersHint: 'Провайдеры из файлов .vibe/providers/ проекта и ~/.vibe/providers/: Anthropic, OpenAI, Gemini и другие из набора, а также ваши. Значение ключа и поля карточки хранятся в IDE, а не в файле.',
	dynamicProvidersCollapse: 'Свернуть блок «Свои провайдеры»',
	dynamicProvidersExpand: 'Развернуть блок «Свои провайдеры»',
	addProvider: 'Добавить провайдера',
	addProviderTooltip: 'Копия образца набора в .vibe/providers/: впишите адрес и модели, ключ вводится в карточке',
	addProviderNamePh: 'Название, например: Мой прокси',
	addProviderCreate: 'Создать',
	addProviderCancel: 'Отмена',
	/** Подпись под полем, когда у провайдера есть обязательные поля без значения. */
	paramsMissing: (names: string) => `Заполните поля: ${names} — без них адрес провайдера неизвестен, моделей в списках нет.`,
	/** `"auth": "google-adc"`: ключа нет, запросы подписывает токен Google. Статус — ответ сервера на запрос с токеном. */
	dynGoogleAdc: {
		valid: 'Вход Google выполнен — сервер ответил',
		invalid: 'Нет входа Google: выполните gcloud auth application-default login или задайте GOOGLE_APPLICATION_CREDENTIALS',
		error: 'Не удалось проверить доступ (сеть или сервер)',
		pending: 'Проверка доступа Google…',
		unverified: 'Вход Google не проверен — модели из списка файла',
		none: 'Заполните поля — затем проверим вход Google',
	} satisfies Record<string, string>,
	// Dynamic-provider key validation status (shown under the key field in the provider card).
	dynKeyValid: 'Ключ действителен',
	dynKeyInvalid: 'Ключ недействителен (ошибка авторизации)',
	dynKeyError: 'Не удалось проверить ключ (сеть или сервер)',
	dynKeyPending: 'Проверка ключа…',
	dynKeyUnverified: 'Ключ не проверен — модели из списка файла',
	dynKeyNone: 'Ключ не задан',
	dynKeySrcPrefix: 'источник',
	dynKeySrc: { gui: 'введён в IDE', env: '.vibe/.env', ref: 'apiKeyRef', none: '—' } satisfies Record<string, string>,
	// `"auth": "none"`: there is no key to judge, so the status is the server's answer to a probe sent without one.
	dynKeyless: {
		valid: 'Ключ не нужен — сервер ответил',
		invalid: 'Сервер требует ключ, а в файле "auth": "none"',
		error: 'Сервер не отвечает — запущен ли он? Проверка повторяется сама',
		pending: 'Ключ не нужен — проверка сервера…',
		unverified: 'Ключ не нужен — модели из списка файла',
		none: 'Ключ не нужен',
	} satisfies Record<string, string>,
	// A server on this machine with no key given: it is asked without one, and its answer is the status.
	dynLocalWithoutKey: {
		valid: 'Ключ не задан — локальный сервер ответил без него',
		invalid: 'Локальный сервер требует ключ — задайте его',
		error: 'Локальный сервер не отвечает — запущен ли он? Проверка повторяется сама',
		pending: 'Ключ не задан — проверка локального сервера…',
		unverified: 'Ключ не задан — модели из списка файла',
		none: 'Ключ не задан',
	} satisfies Record<string, string>,
	warnOllama: 'Установите модель Ollama — мы её подхватим автоматически.',
	warnAddModel: (providerTitle: string) =>
		`Добавьте модель для ${providerTitle} (раздел «Модели»).`,
	openRouterPublicCatalog:
		'Загружать полный список моделей с OpenRouter без ключа (для запросов к API ключ по-прежнему нужен, если не используете только бесплатные эндпоинты).',
	/** Shown under "add model" warning on Providers tab when catalog can be refetched */
	catalogRetryHint:
		'Список не появился — обновите каталог. Переключатели моделей сохраняются в настройках VibeIDE и не сбрасываются при обновлении.',
} as const;

export const generalS = {
	autoDetectLocal: (list: string) =>
		`Автоматически обнаруживать локальные провайдеры и модели (${list}).`,
	aiInstructionsPlaceholder:
		'Не меняйте мои отступы и не удаляйте комментарии. В TS/JS не добавляйте точки с запятой. По возможности пишите новый код на Rust.',
	fastApply: 'Быстрый Apply',
	slowApply: 'Медленный Apply',
	fastApplyDetail: 'Блоки поиска/замены',
	slowApplyDetail: 'Перезапись целых файлов',
} as const;

export const notifyS = {
	sectionTitle: 'Звуковые уведомления',
	sectionDesc: 'Короткий звук, когда агент завершил ход, встал или ждёт вашего ответа. По умолчанию звучит, только когда окно IDE не в фокусе.',
	enabledLabel: 'Проигрывать звук уведомления',
	soundTitle: 'Звук',
	soundHint: 'Нажмите на вариант, чтобы выбрать и прослушать.',
	previewTooltip: 'Прослушать',
	customLabel: 'Свой файл',
	customNotSet: 'Файл не выбран',
	browseBtn: 'Обзор…',
	browseDialogTitle: 'Выберите звуковой файл уведомления',
	customRules: 'Форматы: mp3, ogg, wav. Лимиты: до 1 МБ, до 5 секунд.',
	customRejected: (reason: string) => `Файл не принят: ${reason}`,
	customAccepted: 'Свой звук установлен.',
	volumeTitle: 'Громкость',
	muteWhenFocusedLabel: 'Молчать, когда окно IDE в фокусе',
	eventsTitle: 'Когда звучать',
	onCompleteLabel: 'Ход завершён',
	onStalledLabel: 'Прогон встал («Продолжить»)',
	onAwaitingUserLabel: 'Агент ждёт ответа или подтверждения',
	// Default-sound display names — mirror the config enumDescriptions.
	soundNames: {
		taskCompleted: 'Завершение задачи',
		success: 'Успех',
		chatUserActionRequired: 'Требуется действие',
		terminalBell: 'Звонок терминала',
		break: 'Короткий сигнал',
	} satisfies Record<string, string>,
	// «VibeIDE Звуки» modal (brain menu)
	modalTitle: 'VibeIDE Звуки',
	deleteTooltip: 'Удалить',
	customBadge: 'свой',
	noCustoms: 'Своих звуков пока нет — загрузите трек ниже и вырежьте фрагмент.',
	customDeletedReset: 'Выбранный свой звук удалён — включён стандартный.',
	editorTitle: 'Загрузить и обрезать свой трек',
	editorHint: (maxSec: number, maxMb: string) => `Тащите бегунок над дорожкой или кликните по дорожке, чтобы навести окно (до ${maxSec} с); края окна меняют длину. Входной файл — до ${maxMb} МБ; сохранится моно-WAV в папку sounds.`,
	editorScrubTip: 'Перетащите диапазон по треку',
	editorLoad: 'Загрузить трек',
	editorTooBig: (maxMb: string) => `Файл слишком большой (лимит ${maxMb} МБ). Возьмите трек покороче.`,
	editorDecodeFail: 'Не удалось декодировать аудио. Поддерживаются mp3, ogg, wav.',
	editorSelection: (start: string, end: string, len: string) => `Выделено: ${start}–${end} с (${len} с)`,
	editorPreview: 'Прослушать фрагмент',
	editorStop: 'Остановить',
	editorSave: 'Сохранить',
	editorSaved: 'Фрагмент сохранён и выбран.',
	editorSaveFail: 'Не удалось сохранить фрагмент.',
} as const;

export const ollamaS = {
	statusStarting: 'Запуск установки Ollama и открытие терминала…',
	statusRunningInstaller: 'Установщик в терминале…',
	statusLaunched: 'Установщик запущен. Ожидание моделей…',
	statusRunning: 'Ollama работает. Модели скоро появятся.',
	failStart: 'Не удалось начать установку. Повторите или установите вручную.',
	failStartShort: 'Ошибка запуска. См. терминал или установите вручную.',
	notifStarted: 'Установка Ollama начата во встроенном терминале. Модели появятся, когда будут готовы.',
	notifFail: 'Не удалось запустить установку Ollama. Повторите или установите вручную.',
	header: 'Установка Ollama (rev 2025-10-30-1)',
	installMethodTitle: 'Способ установки',
	optAuto: 'Авто',
	optBrew: 'Homebrew (macOS)',
	optCurl: 'Скрипт curl (macOS/Linux)',
	optWinget: 'Winget (Windows)',
	optChoco: 'Chocolatey (Windows)',
	btnInstall: 'Установить Ollama',
	btnInstalling: 'Установка…',
	btnRetry: 'Повтор',
	healthy: 'ОК',
	waiting: 'Ожидание',
	autoTune: 'Автонастройка после pull',
	repoIndexer: 'Включить индексатор репозитория',
	headlessBrowse: 'Фоновый браузер',
	headlessTitle:
		'Headless BrowserWindow для лучшего извлечения со сложных страниц. Отключите — будет прямой HTTP.',
	btnCopyLog: 'Копировать журнал',
	btnClear: 'Очистить',
	pullModel: 'Скачать модель:',
	// «Потянет ли машина» — расчёт по реальному размеру файла и реальной архитектуре модели.
	fitTitle: 'Скачанные модели и память машины',
	fitHint: (total: string) => `На машине ${total}. Оценка — по фактическому размеру модели и её устройству; на компьютере с отдельной видеокартой решает её память, а не общая.`,
	fitEmpty: 'Скачанных моделей нет — или Ollama сейчас не запущена.',
	fitLoading: 'Считаем…',
	fitAtContext: (ctx: number) => `при контексте ${ctx.toLocaleString('ru-RU')} токенов`,
	fitFullContext: (ctx: number, verdict: string) => `На полном контексте (${ctx.toLocaleString('ru-RU')}) — ${verdict}.`,
	fitVerdictFits: 'свободно',
	fitVerdictTight: 'впритык',
	fitVerdictTooLarge: 'не поместится',
	fitVerdictUnknown: 'неизвестно',
	fitPullWarning: (tag: string, need: string, total: string) =>
		`Модели ${tag} нужно около ${need}, а на машине ${total}. Скорее всего она не запустится или будет работать очень медленно. Всё равно скачать?`,
	btnPull: 'Скачать',
	btnDelete: 'Удалить',
	groupCode: 'Кодовые модели',
	groupVision: 'Модели зрения (анализ изображений)',
	groupGeneral: 'Универсальные',
	optgroupHint: (label: string) => label,
	warnSelectPull: 'Выберите модель для скачивания.',
	warnSelectDelete: 'Выберите модель для удаления.',
	confirmDelete: (tag: string) => `Удалить модель «${tag}» из Ollama?`,
	step1: '1. Если установка не стартует, скачайте Ollama вручную с [ollama.com/download](https://ollama.com/download).',
	step2: '2. По желанию выполните `ollama pull llama3.1` для стартовой модели.',
	autoDetectNote: 'VibeIDE автоматически находит локально запущенные модели и включает их.',
	pullFailed: (tag: string) => `Не удалось скачать ${tag}. Подробности — в терминале.`,
	pullFailedNotif: (tag: string) => `Не удалось скачать модель «${tag}». См. терминал.`,
	pullOk: (tag: string) => `Модель ${tag} успешно скачана.`,
	pullOkNotif: (tag: string) => `Модель «${tag}» скачана.`,
	pulling: (tag: string) => `Скачивание ${tag}…`,
	deleting: (tag: string) => `Удаление ${tag}…`,
	pullLong: (tag: string) => `Скачивание ${tag}… (большие модели могут идти долго)`,
	pullStartedNotif: (tag: string) => `Начато скачивание «${tag}». Прогресс — в терминале.`,
	deleteOk: (tag: string) => `${tag} удалена.`,
	deleteOkNotif: (tag: string) => `Модель «${tag}» удалена.`,
	deleteFailed: (tag: string, code: number) =>
		`Не удалось удалить ${tag} (код выхода ${code}). См. терминал.`,
	deleteFailedNotif: (tag: string, text: string) =>
		`Не удалось удалить «${tag}»: ${text}. См. терминал.`,
	deleteTimeout: (tag: string) =>
		`Тайм-аут удаления ${tag}. Смотрите терминал, возможно команда ещё выполняется.`,
	deleteTimeoutNotif: (tag: string) =>
		`Тайм-аут удаления «${tag}». Проверьте терминал.`,
	deleteErr: (tag: string, msg: string) => `Ошибка удаления ${tag}: ${msg}`,
	deleteErrNotif: (tag: string, msg: string) => `Не удалось удалить «${tag}»: ${msg}`,
	deleteStartErr: (tag: string, msg: string) => `Не удалось начать удаление: ${msg}`,
	deleteStartErrNotif: (tag: string, msg: string) => `Не удалось начать удаление «${tag}»: ${msg}`,
	pullExitErr: (tag: string, code: number) =>
		`Не удалось скачать ${tag} (код ${code}). См. терминал.`,
	pullExitNotif: (tag: string, text: string) =>
		`Не удалось скачать «${tag}»: ${text}. См. терминал.`,
	pullErr: (tag: string, msg: string) => `Ошибка скачивания ${tag}: ${msg}`,
	pullErrNotif: (tag: string, msg: string) => `Не удалось скачать «${tag}»: ${msg}`,
	pullStartErr: (tag: string, msg: string) => `Не удалось начать скачивание: ${msg}`,
	pullStartErrNotif: (tag: string, msg: string) => `Не удалось начать скачивание «${tag}»: ${msg}`,
	warmIndex: 'Прогрев индекса проекта…',
	warmIndexDone: 'Индекс проекта прогрет.',
} as const;

export const miscS = {
	redoOnboarding: 'Показать экран знакомства?',
	transferFrom: (editor: string) => `Перенести из ${editor}`,
	transferring: 'Перенос…',
	settingsTransferred: 'Настройки перенесены',
	mcpNoTools: 'Нет доступных инструментов',
	mcpDriftPending: (tools: string) => `Инструменты изменились после одобрения: ${tools}. Агент их не видит, пока вы не посмотрите изменения.`,
	mcpDriftShow: 'Показать изменения',
	mcpDriftAccept: 'Принять',
	mcpToolWithheld: 'Изменился после одобрения — скрыт от агента до просмотра',
	mcpCommand: 'Команда:',
	mcpNoServers: 'Серверы не найдены',
	mcpProjectScope: 'В этом проекте',
	mcpScopeInherit: 'Как везде',
	mcpScopeOn: 'Включён',
	mcpScopeOff: 'Выключен',
	mcpOffInProject: 'выключен в этом проекте',
	fimExperimental: 'Экспериментально.',
	fimTooltip: 'Рекомендуем самый большой qwen2.5-coder в Ollama (например qwen2.5-coder:3b).',
	fimOnly: 'Только модели с FIM.*',
	enabled: 'Включено',
	disabled: 'Выключено',
	applyDesc: 'Параметры кнопки Apply.',
	sameAsChat: 'Как модель чата',
	differentModel: 'Другая модель',
	toolsTitle: 'Инструменты',
	toolsDesc: 'Инструменты — это функции, которые может вызывать LLM. Некоторые требуют подтверждения.',
	fixLint: 'Учитывать ошибки линтера',
	autoAcceptLlm: 'Авто-принятие правок LLM',
	editorTitle: 'Редактор',
	editorDesc: 'Отображение подсказок VibeIDE в редакторе кода.',
	showSuggestions: 'Показывать подсказки при выделении',
	chatDisplayTitle: 'Чат',
	chatDisplayDesc: 'Отображение элементов в окне чата.',
	showChatTimestamps: 'Показывать дату и время сообщений',
	scmDesc: 'Параметры генератора сообщений коммита.',
	importExportTitle: 'Импорт / экспорт',
	oneClickTitle: 'Перенос одним кликом',
	transferEditorIn: 'Перенесите настройки редактора в VibeIDE.',
	transferVibe: 'Импорт и экспорт настроек и чатов VibeIDE.',
	importSettings: 'Импорт настроек',
	exportSettings: 'Экспорт настроек',
	resetSettings: 'Сбросить настройки',
	importChats: 'Импорт чатов',
	exportChats: 'Экспорт чатов',
	resetChats: 'Сбросить чаты',
	builtinTitle: 'Встроенные параметры',
	builtinDesc: 'Параметры IDE, клавиши и тема.',
	generalSettings: 'Общие параметры',
	keyboardSettings: 'Сочетания клавиш',
	themeSettings: 'Тема',
	openLogs: 'Открыть журналы',
	metricsTitle: 'Метрики',
	metricsDesc:
		'Простая анонимная статистика помогает поддерживать VibeIDE. Можно отказаться ниже. Код, сообщения и ключи API мы не видим.',
	metricsOptOut: 'Отказаться (нужен перезапуск)',
	aiInstrTitle: 'Инструкции для ИИ',
	aiInstrMd: `
Системные инструкции ко всем запросам ИИ.
Правила репозитория — **AGENTS.md** (корень) и **.vibe/rules.md**; откройте **Настройки VibeIDE → Рабочая область**, чтобы править без поиска файлов.
`,
	disableSysMsg: 'Отключить системное сообщение',
	disableSysMsgHint:
		'Если отключено, VibeIDE не добавит в системное сообщение ничего, кроме текста в поле выше.',
	pageTitle: 'Настройки VibeIDE',
	workspaceFold: 'Рабочая область',
	workspaceIntro:
		'Пакет ИИ проекта: `rules.md`, `AGENTS.md`, JSON в корне `.vibe/`, промпты, workflows и навыки.',
	modelsH2: 'Модели',
	projectAiBtn: 'ИИ проекта и рабочая область .vibe…',
	localProvH2: 'Локальные провайдеры',
	localProvBlurb:
		'Любые модели на вашей машине. Локальные модели по умолчанию обнаруживаются автоматически.',
	mainProvH2: 'Облачные провайдеры',
	mainProvBlurb: 'Встроенные провайдеры и блок «Свои провайдеры» — Anthropic, OpenAI, Gemini и другие из набора, а также ваши.',
	featureOptH2: 'Функции',
	generalH2: 'Общие',
	mcpBlurb: 'Model Context Protocol — дополнительные инструменты для режима агента.',
	addMcp: 'Добавить сервер MCP',
	featureOptionsFold: 'Функции',
	importedOk: (t: string) => `${t} успешно импортированы!`,
	importFail: (t: string) => `Не удалось импортировать ${t}`,
	chats: 'Чаты',
	settings: 'Настройки',
} as const;

export const modelDdS = {
	// Не «Авто»: так называется режим разрешений в соседнем списке, и две одинаковые плашки рядом путают
	auto: 'Автовыбор',
	autoDetail: 'Модель подбирается под каждую задачу',
	searchModels: 'Быстрый поиск…',
	noModelSearchMatches: 'Нет совпадений',
	agentsGroup: 'Внешние агенты',
	modelsGroup: 'Модели',
	agentDetail: 'внешний агент (ACP)',
	leaderLocked: 'Исполнителя нельзя сменить посреди разговора: у внешнего агента своя память, у модели её нет. Начните новый чат и выберите другого.',
	noModels: 'Нет доступных моделей',
	enableModel: 'Включите модель в списке',
	addModel: 'Добавьте модель',
	needProvider: 'Нужен провайдер',
	// Provenance tooltips for dynamic-provider models (.vibe/providers.json), shown on the "✎" badge.
	fileNoteOverride: 'Параметры модели заданы в файле провайдера (.vibe/providers/)',
	fileNoteManual: 'Модель добавлена в файле провайдера или вручную (нет в каталоге провайдера)',
	fileNoteMissing: 'Модель объявлена в файле провайдера, но её нет в живом каталоге /v1/models — возможно, id устарел или удалён вендором',
} as const;

/** Default skeleton for Workspace → «Цели» — insert button copies this verbatim. */
export const VIBE_GOALS_FORM_EXAMPLE = `# Цели сессии

<!-- vibeVersion: 1.0.0 -->

**Период:** …  

## Сейчас в фокусе

1. …
2. …

## Явные non-goals

- …

## Критерии «готово»

- [ ] …

## Заметки

…

`;

export const workspaceS = {
	reloadDisk: 'Файл изменился на диске. Перезагрузить форму с диска? (Отмена — оставить ваши правки.)',
	overwriteDisk: 'Перезаписать версию на диске вашими правками?',
	fileExceedsBytes: (n: number) => `Файл больше ${n} байт — откройте в редакторе.`,
	savedRules: 'Сохранено .vibe/rules.md',
	savedAgents: 'Сохранено AGENTS.md',
	invalidPromptName: 'Неверное имя промпта — только буквы, цифры, ._-',
	promptExists: (name: string) => `Промпт «${name}» уже существует.`,
	renamePrompt: (a: string, b: string) => `Переименовать /my:${a} → /my:${b}? Старый вызов нужно будет обновить.`,
	renameFailed: (r: string) => `Не удалось переименовать (${r}). Перезагрузите форму, если файл менялся на диске.`,
	savedPromptAs: (name: string) => `Промпт сохранён как ${name}`,
	overwrite: 'Перезаписать на диске?',
	templateExceedsBytes: (n: number) => `Шаблон больше ${n} байт.`,
	savedPrompt: (name: string) => `Промпт сохранён: ${name}`,
	createPromptFailed: (r: string) => `Не удалось создать промпт (${r}).`,
	dupFailed: (d: string) => `Дублирование не удалось (${d}).`,
	deletePrompt: (name: string) => `Удалить промпт «${name}»?`,
	skillTooLarge: 'Файл навыка слишком большой.',
	savedSkill: 'Сохранено SKILL.md',
	invalidFolderId: 'Неверный id папки.',
	folderExists: 'Папка уже существует или не удалось создать.',
	deleteSkillFolder: (id: string) => `Удалить всю папку навыка «${id}»?`,
	discardDirty: 'Отменить несохранённые правки в форме?',
	unsavedReadme: 'Есть несохранённые правки. Перейти к README?',
	noFolder: 'Откройте папку в рабочей области, чтобы править файлы ИИ проекта (.vibe).',
	openFolderHint: 'Файл → Открыть папку, затем вернитесь сюда.',
	editingFolder: 'Папка:',
	switchFolder: 'Сменить папку? Несохранённые правки на этой вкладке могут пропасть.',
	readmeBtn: '.vibe/README…',
	readmeTitle: 'Читать .vibe/README.md (карта папки агента)',
	rulesHint: (maxKb: number) => `Правила проекта в контекст ИИ (файл на диске). Максимум ${maxKb} КБ в этой форме.`,
	rulesTooLarge: 'Файл слишком большой — откройте .vibe/rules.md в редакторе.',
	save: 'Сохранить',
	revert: 'Отменить',
	openEditor: 'Открыть в редакторе',
	agentsHint: 'AGENTS.md в корне рабочей области — не глобальные «Инструкции для ИИ» в разделе «Общие».',
	agentsTooLarge: 'Файл слишком большой — откройте AGENTS.md в редакторе.',
	goalsHint:
		'Файл .vibe/goals.md — цели периода (спринт, неделя, сессия): фокус, non-goals, критерии готовности. Не заменяет детальный план в .vibe/plans/. Контент в чат автоматически не подставляется — процитируйте или попросите агента открыть файл. По умолчанию агент может обновлять файл по вашей просьбе; запрет — deny_write для .vibe/goals.md в constraints.json.',
	goalsTooLarge: 'Файл слишком большой — откройте .vibe/goals.md в редакторе.',
	insertGoalsExample: 'Подставить пример ниже в поле',
	insertGoalsExampleConfirm:
		'Заменить текущее содержимое поля текстом-примером ниже?',
	savedGoals: 'Сохранено .vibe/goals.md',
	promptsHint: 'Шаблоны для `/my:name`. Переменные: `$UPPER_SNAKE` в тексте.',
	addPrompt: 'Добавить промпт',
	duplicate: 'Дублировать',
	delete: 'Удалить',
	noPrompts: 'Нет промптов',
	templateName: 'Имя шаблона (имя файла)',
	promptTooLarge: 'Слишком большой для этой формы.',
	selectPrompt: 'Выберите или создайте промпт',
	workflowsHint:
		'Файлы `.vibe/workflows/*.json` — многошаговые сценарии для чата. Вызов: `/workflow:имя`, где имя — имя файла без `.json`. Обязателен массив `steps` с объектами `name` и `description`; у шага можно задать `prompt` — инструкцию агенту — и `requiresApproval: true`, чтобы агент спросил разрешения перед шагом. `name` файла — заголовок, `description` — описание в меню команд. Ограничения шагов по роли, инструментам и модели — в пайплайнах `.vibe/pipelines.json`.',
	addWorkflow: 'Добавить workflow',
	noWorkflows: 'Нет workflow',
	workflowFileId: 'Идентификатор (имя файла без .json)',
	selectWorkflow: 'Выберите или создайте workflow',
	deleteWorkflowConfirm: (name: string) => `Удалить workflow «${name}»?`,
	savedWorkflow: (name: string) => `Сохранён workflow: ${name}`,
	createWorkflowFailed: (r: string) => `Не удалось создать workflow (${r}).`,
	workflowExists: (name: string) => `Workflow «${name}» уже существует.`,
	renameWorkflowConfirm: (a: string, b: string) =>
		`Переименовать ${a}.json → ${b}.json? При необходимости поправьте поле «name» внутри JSON.`,
	invalidWorkflowJson: 'Невалидный JSON — исправьте перед сохранением.',
	workflowStepCount: (n: number) => `${n} ш.`,
	skillsHint: 'Каталог под `.vibe/skills/` с файлом `SKILL.md`. Поле `name` в YAML — id для `/skill:` (может отличаться от папки).',
	newFolderId: 'Id новой папки',
	createSkill: 'Создать навык',
	noSkills: 'Нет навыков',
	folderFixed: 'Папка (фикс.)',
	skillName: 'Имя навыка (YAML → /skill:)',
	description: 'Описание',
	bodyMd: 'Текст (markdown)',
	skillTooLargeEditor: 'Слишком большой — правьте SKILL.md в редакторе.',
	deleteSkillFolderBtn: 'Удалить папку навыка…',
	selectOrCreateSkill: 'Выберите или создайте навык',
	vibeStructureTab: 'Структура .vibe',
	vibeStructureHint:
		'Быстрое сырое редактирование любого файла под `.vibe/`: дерево слева, промпты и workflows уже на отдельных вкладках. JSON в корне — отдельные кнопки ниже README.',
	noVibeTree: 'Нет содержимого `.vibe/` или папка недоступна.',
	refreshFileList: 'Обновить список файлов',
	selectStructureFile: 'Выберите файл в дереве',
	savedVibeRelative: (rel: string) => `Сохранено .vibe/${rel}`,
	rootJsonHint: (name: string) =>
		`Файл .vibe/${name}. Ниже — подробная справка по рантайму VibeIDE и пример JSON для копирования.`,
	rootJsonDocFold: 'Справка: как это работает',
	runtimeJsonGroupLabel: 'Runtime (read-only)',
	runtimeJsonTooltip: 'Служебный файл VibeIDE: пишется автоматически, редактирование вручную не рекомендуется',
	pcJsonActionsLabel: 'Действия:',
	pcJsonOpenForm: '+ Новая команда (форма)',
	pcJsonOpenFormTip: 'Открыть подкатегорию Project Commands и развернуть inline-форму добавления',
	pcJsonOpenTable: 'Открыть таблицу',
	pcJsonOpenTableTip: 'Перейти к подкатегории Project Commands с таблицей всех команд',
	pcJsonOpenPalette: 'Запустить из палитры',
	pcJsonOpenPaletteTip: 'Открыть Quick Pick: VibeIDE: Run Project Command',
	pcJsonReload: 'Перечитать',
	pcJsonReloadTip: 'Перечитать .vibe/commands.json с диска (vibeide.commands.reload)',
	insertRootJsonExample: 'Подставить пример в поле',
	insertRootJsonExampleConfirm:
		'Заменить текущее содержимое поля текстом-примером ниже?',
	backToForms: '← Назад к формам рабочей области',
	readmeH: 'Workspace .vibe/README.md',
	readmeIntro: 'Карта папки `.vibe` в рабочей области. Предпросмотр — при необходимости правьте файл в редакторе.',
	readmeTooLarge: (maxKb: number) =>
		`Файл слишком большой для предпросмотра (> ${maxKb} КБ) — откройте в редакторе.`,
	refreshPreview: 'Обновить предпросмотр',
	editInEditor: 'Править в редакторе',
	// L480 long-tail — sub-tab pill labels for workspace forms
	pillRules: 'Правила (.vibe/rules.md)',
	pillAgents: 'Агенты (AGENTS.md)',
	pillGoals: 'Цели (.vibe/goals.md)',
	pillPrompts: 'Промпты (.vibe/prompts)',
	pillWorkflows: 'Workflows (.vibe/workflows)',
	pillSkills: 'Навыки (.vibe/skills)',
	pillProjectCommands: 'Project Commands (.vibe/commands.json)',
	// Project Commands surface (roadmap §"Project Commands" — Settings group)
	pcGroupTitle: 'Project Commands',
	pcGroupIntro: 'Workspace-first shell-команды из `.vibe/commands.json`. Видны в палитре `VibeIDE: Run Project Command` и (при `pinned: true`) в верхнем баре.',
	pcCountLabel: (n: number) => `Загружено команд: ${n} · закреплено: `,
	pcPinnedCount: (n: number) => `${n}`,
	pcToolbarPositionLabel: 'Где показывать закреплённые команды',
	pcToolbarPositionTitlebar: 'В title-bar (слева)',
	pcToolbarPositionStatusbar: 'В статус-баре (справа)',
	pcToolbarPositionHidden: 'Скрыто (только палитра/шорткаты)',
	pcMaxPinnedLabel: 'Макс. кнопок в баре:',
	pcMaxPinnedHint: 'диапазон 1–20; остальные команды доступны из палитры',
	// Form (standalone Add/Edit modal) — labels and messages
	pcFormAddTitle: 'Новая команда .vibe/commands.json',
	pcFormEditTitle: (id: string) => `Редактирование команды «${id}»`,
	pcFormIntro: 'Заполните поля и нажмите «Сохранить». Изменения пишутся в .vibe/commands.json и сразу подхватываются в палитре, статус-баре и menubar.',
	pcFormCancel: 'Отмена',
	pcFormSaveAdd: 'Сохранить и добавить',
	pcFormSaveEdit: 'Сохранить изменения',
	pcFormSaveBusy: 'Сохраняю…',
	pcFormHasErrors: 'есть ошибки валидации',
	pcFormPreviewToggle: 'Предпросмотр JSON',
	pcFieldId: 'id',
	pcFieldIdHint: 'латиница в нижнем регистре, цифры, дефисы; до 64 символов; уникален в файле',
	pcFieldName: 'Имя',
	pcFieldDescription: 'Описание',
	pcFieldDescriptionPlaceholder: 'Опционально (для тултипа в палитре и menubar)',
	pcFieldCommand: 'Команда',
	pcFieldArgs: 'Аргументы',
	pcFieldArgsHint: 'по одному в строке (пустые строки игнорируются)',
	pcFieldCwd: 'cwd',
	pcFieldCwdPlaceholder: 'относительный путь от корня workspace',
	pcFieldCwdHint: 'абсолютные пути и «..» запрещены',
	pcFieldTerminal: 'Где запускать',
	pcFieldPinned: 'Закрепить в статус-баре (pinned)',
	pcFieldOrder: 'Порядок',
	pcFieldOrderHint: 'целое число; меньше — левее в баре',
	pcTerminalDefault: '— по умолчанию (встроенный) —',
	pcTerminalIntegrated: 'Встроенный терминал',
	pcTerminalExternal: 'Внешняя консоль',
	pcTerminalBackground: 'Фоновый процесс (без UI)',
	pcEditMissing: 'Не найдено: возможно, команда удалена внешним инструментом.',
	pcAddDone: (name: string) => `Команда «${name}» добавлена в .vibe/commands.json.`,
	pcEditDone: (name: string) => `Команда «${name}» обновлена в .vibe/commands.json.`,
	pcSaveFailed: (reason: string) => `Не удалось сохранить: ${reason}`,
	pcDeleteConfirmTitle: (name: string) => `Удалить команду «${name}»?`,
	pcDeleteConfirmDetail: 'Запись будет удалена из .vibe/commands.json. Откатить можно только через git.',
	pcDeleteOk: 'Удалить',
	pcDeleteCancel: 'Отмена',
	pcDeleteMissing: 'Команда не найдена в workspace .vibe/commands.json (возможно, она из global-источника).',
	pcDeleteDone: (name: string) => `Команда «${name}» удалена.`,
	pcOpenJson: 'Открыть .vibe/commands.json',
	pcImportTasks: 'Импорт из .vscode/tasks.json',
	pcImportUrl: 'Импорт из URL',
	pcReload: 'Перечитать с диска',
	pcAddNew: '+ Новая команда',
	pcOpenPalette: 'Открыть палитру',
	pcOpenEditor: 'Полный редактор',
	// Project Commands — table (Прогон 3)
	pcTableTitle: 'Команды',
	pcTableFilterPlaceholder: 'Фильтр по id / name / command…',
	pcTableEmpty: 'Команды не загружены. Нажмите «+ Новая команда» или импортируйте из tasks.json.',
	pcTableEmptyFiltered: 'Под фильтр ничего не подходит.',
	pcTableColId: 'id',
	pcTableColName: 'Имя',
	pcTableColCommand: 'Команда',
	pcTableColPinned: 'Pin',
	pcTableColOrder: 'Порядок',
	pcTableColActions: 'Действия',
	pcRowRun: 'Запустить',
	pcRowRunTip: 'Выполнить команду в терминале',
	pcRowCopy: 'Копировать',
	pcRowCopyTip: 'Копировать shell-строку в буфер',
	pcRowPin: 'Закрепить',
	pcRowPinTip: 'Закрепить в верхнем баре',
	pcRowUnpin: 'Открепить',
	pcRowUnpinTip: 'Открепить из верхнего бара',
	pcRowEdit: 'Редактировать',
	pcRowEditTip: 'Открыть форму редактирования команды',
	pcRowDelete: 'Удалить',
	pcRowDeleteConfirm: (name: string) => `Удалить команду «${name}» из .vibe/commands.json? Действие нельзя отменить из UI (но файл в git).`,
	pcRowGlobalOnly: 'Команда из global-источника — изменять можно только в исходном файле.',
	pcRowCopyDone: 'Скопировано в буфер.',
	pcRowRunRefused: (reason: string) => `Запуск отклонён: ${reason}`,
	pcRowRunFailure: (reason: string) => `Команда упала: ${reason}`,
	// Project Commands — Add form (Прогон 3)
	pcAddFormToggleOpen: 'Скрыть форму',
	pcAddFormToggleClosed: '+ Новая команда (форма)',
	pcAddFormTitle: 'Добавить команду в .vibe/commands.json',
	pcAddFieldId: 'id',
	pcAddFieldIdHint: 'Латиница / цифры / дефис; ≤64; должен быть уникален.',
	pcAddFieldName: 'Имя',
	pcAddFieldNameHint: 'Отображается в палитре и на кнопке.',
	pcAddFieldDescription: 'Описание (опционально)',
	pcAddFieldCommand: 'Исполняемый файл',
	pcAddFieldCommandHint: 'Например: npm, docker, python.',
	pcAddFieldArgs: 'Аргументы (по одному на строку)',
	pcAddFieldArgsHint: 'Пустые строки игнорируются. Плейсхолдеры $ENV / ${secret:KEY}.',
	pcAddFieldCwd: 'Рабочая папка (cwd, относительная)',
	pcAddFieldCwdHint: 'Относительно корня workspace. Абсолютные пути и `..` запрещены.',
	pcAddFieldTerminal: 'Терминал',
	pcAddTerminalDefault: '— по умолчанию (integrated) —',
	pcAddTerminalIntegrated: 'integrated (встроенный)',
	pcAddTerminalExternal: 'external (системная консоль)',
	pcAddTerminalBackground: 'background (без UI)',
	pcAddFieldPinned: 'Закреплено в верхнем баре (pinned)',
	pcAddFieldOrder: 'Порядок (опционально, целое)',
	pcAddFieldOrderHint: 'Меньше — левее. Пусто ⇒ команда уходит в конец.',
	pcAddPreviewTitle: 'Предпросмотр JSON-записи',
	pcAddSave: 'Сохранить в commands.json',
	pcAddCancel: 'Отмена',
	pcAddSaveSuccess: (id: string) => `Команда «${id}» добавлена. Файл .vibe/commands.json обновлён.`,
	pcAddSaveError: (reason: string) => `Не удалось сохранить: ${reason}`,
	pcAddNoWorkspace: 'Откройте папку workspace, чтобы добавить команду.',
	// Field error messages (mapped from AddCommandErrorCode)
	pcErrIdMissing: 'Укажите id.',
	pcErrIdPattern: 'Только латиница / цифры / дефис; ≤64 символов; не начинается с дефиса.',
	pcErrIdDuplicate: 'Такой id уже используется.',
	pcErrNameMissing: 'Укажите имя.',
	pcErrCommandMissing: 'Укажите исполняемый файл.',
	pcErrCwdAbsolute: 'cwd должен быть относительным (без `/`, диска).',
	pcErrCwdTraversal: 'cwd не может содержать `..` (выход за пределы workspace).',
	pcErrOrderNotNumber: 'Порядок — целое число (или пусто).',
	exampleSkeletonMarkup: 'Пример разметки (скелет для копирования)',
	exampleSkeleton: 'Пример (скелет для копирования)',
	skillsHintLine1Prefix: 'Каталог под ',
	skillsHintLine1Mid: ' с файлом ',
	skillsHintLine1Suffix: '.',
	skillsHintLine2Prefix: 'Поле ',
	skillsHintLine2Mid: ' в YAML — id для ',
	skillsHintLine2Suffix: ' (может отличаться от папки).',
	// New workflow template literals (insert when creating a new workflow file)
	workflowTplDescription: 'Опишите многошаговый сценарий для агента.',
	workflowTplStepName: 'Шаг 1',
	workflowTplStepDescription: 'Что сделать на этом шаге.',
} as const;

/** Russian UI strings for CommandsEditorPanel.tsx (L316). */
export const commandsEditorS = {
	title: 'Project Commands — редактор',
	toggleToJson: 'Переключить на JSON',
	toggleToForm: 'Переключить на формы',
	reload: 'Перечитать с диска',
	save: 'Сохранить',
	addCommand: '+ Добавить команду',
	deleteCommand: 'Удалить команду',
	selectOrAdd: 'Выберите команду слева или добавьте новую.',
	unnamed: '(без имени)',
	noWorkspace: 'Откройте рабочую папку — `.vibe/commands.json` создаётся в корне.',
	loadParseFailed: 'Ошибка парсинга `.vibe/commands.json`',
	loadDecodeFailed: 'Ошибка валидации `.vibe/commands.json`',
	saveDecodeFailed: 'Не сохранено: ошибка валидации схемы',
	jsonParseFailed: 'JSON: ошибка парсинга',
	toggleParseFailed: 'Переключение не выполнено: текущий JSON не парсится',
	toggleDecodeFailed: 'Переключение не выполнено: схема не валидна',
	saveDone: '`.vibe/commands.json` сохранён.',
	fixErrors: 'Исправьте ошибки в полях перед сохранением.',
	duplicateId: (id: string) => `Дублирующийся id «${id}». Идентификаторы команд должны быть уникальными.`,
	secretSuspect: (name: string, where: string) =>
		`«${name}»: подозрение на plaintext-секрет в ${where}. Используйте \${secret:KEY} вместо инлайнового значения.`,
	fieldId: 'id (slug, [a-z0-9-])',
	fieldName: 'Имя (видно в палитре)',
	fieldCommand: 'Команда (исполняемый файл)',
	fieldDescription: 'Описание',
	fieldArgs: 'Аргументы (по одному в строке)',
	fieldCwd: 'cwd (относительно корня workspace)',
	fieldEnv: 'env (KEY=VALUE по строкам)',
	fieldPinned: 'pinned',
	fieldSingleton: 'singleton',
	fieldConfirm: 'confirm',
} as const;

/** Мост в Telegram — управление агентом с телефона. */
export const telegramS = {
	title: 'Мост в Telegram',
	subtitle: 'Ставить задачи агенту с телефона: обычный текст — задача, /projects — список окон, /stop — остановить прогон.',
	enable: 'Включить мост',
	tokenLabel: 'Токен бота',
	tokenPlaceholder: '123456789:AA…',
	tokenHint: 'Бот у вас свой: @BotFather → /newbot → токен сюда. Хранится в системном хранилище секретов, а не в файле настроек.',
	tokenSaved: 'Токен сохранён',
	tokenCleared: 'Токен удалён',
	proxyLabel: 'Прокси для api.telegram.org',
	proxyPlaceholder: 'socks5://127.0.0.1:1080',
	proxyHint: 'Нужен там, где Telegram заблокирован. Отдельный от прокси провайдеров моделей: адреса блокируются в разных местах.',
	statusOff: 'Мост выключен',
	statusConnecting: 'Подключаюсь…',
	statusListening: 'На связи',
	statusError: 'Ошибка',
	needToken: 'Мост включён, но токен не задан.',
	bindHint: 'Отправьте боту «/start <код>» из строки выше — IDE спросит разрешение на привязку. Сообщение без кода игнорируется молча: имя бота публично, и без кода незнакомец мог бы дёргать вас окном подтверждения.',
	pairingCode: 'Код привязки',
	pairingCodeHint: 'Отправьте боту «/start <код>», чтобы привязать свой чат. Код секретный — не публикуйте вместе с именем бота.',
	newCode: 'Новый код',
	copyCode: 'Скопировать код',
	codeCopied: 'Код скопирован',
	allowedChats: 'Разрешённые чаты',
	noAllowedChats: 'пока ни одного',
	revoke: 'Отозвать',
	voiceTitle: 'Голосовые сообщения',
	voiceReady: 'Готово — голосовые распознаются локально, на этом компьютере.',
	voiceNeedsDownload: (mb: number) => `Нужно скачать ~${mb} МБ: ffmpeg и офлайн-модель распознавания. Скачается автоматически при первом голосовом — можно ничего не нажимать.`,
	voiceDownloading: 'Компоненты распознавания скачиваются…',
	voiceUnsupported: 'На этой платформе распознавание речи недоступно.',
	voiceDownloadNow: 'Скачать сейчас',
	voiceShared: 'Те же компоненты использует разбор видео (/watch) и диктовка в чате — второй раз не качаются.',
} as const;

/** Settings → «Чтение сканов»: чем читать страницы сканов и картинок. */
export const pageVisionS = {
	intro: 'Чем читать страницы сканов и картинок (PDF без текстового слоя, фото документов). По умолчанию — как раньше, Tesseract: быстро и ничего скачивать не нужно.',
	engineTesseract: 'Как раньше',
	engineTesseractHint: 'Быстро, но таблицы в сканах теряют строки.',
	engineExternal: 'Подключить свой движок',
	engineExternalHint: 'Ollama, llama.cpp или LM Studio по вашему адресу: VibeIDE только подключается к движку и ничего не скачивает. Для Ollama модели в библиотеке нет — подтяните сборку с Hugging Face командой ollama pull hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp; LM Studio и llama.cpp берут GGUF напрямую.',
	endpointLabel: 'Адрес',
	endpointPlaceholder: 'http://127.0.0.1:11434',
	externalModelLabel: 'Модель',
	externalModelPlaceholder: 'hf.co/mohammadamindhm/granite-docling-v2-500m-llama.cpp',
	modelKindLabel: 'Движок',
	kindOllama: 'Ollama',
	kindOpenai: 'OpenAI-совместимый (llama.cpp, LM Studio)',
	checkButton: 'Проверить',
	checking: 'Проверяю…',
	engineBuiltin: 'Установить в VibeIDE',
	engineBuiltinHint: 'VibeIDE сама поставит окружение и модель Granite Docling (только macOS с Apple Silicon). Таблицы сохраняются, но первая страница ждёт загрузки модели.',
	modelSmallLabel: 'Малая модель (500M)',
	modelSmallSize: '1,1 ГБ',
	modelBigLabel: 'Большая модель (2B)',
	modelBigSize: '2,8 ГБ — ещё медленнее',
	installButton: 'Установить',
	uninstallButton: 'Удалить',
	stateNotInstalled: 'Модель не установлена',
	stateInstalled: 'Модель установлена',
	stateInstalling: 'Установка идёт…',
	stateError: 'Установка не удалась',
	unsupported: 'Установка внутри VibeIDE доступна только на macOS с Apple Silicon. Выберите «Подключить свой движок» или «Как раньше».',
	statusLoading: 'Проверяю состояние модели…',
	statusUnknown: 'Состояние модели неизвестно',
	installed: 'Модель чтения страниц установлена',
	uninstalled: 'Модель чтения страниц удалена',
	installFailed: 'Не удалось установить модель чтения страниц:',
	uninstallFailed: 'Не удалось удалить модель чтения страниц:',
	installUnknownError: 'неизвестная ошибка',
} as const;
