# Динамические провайдеры — `providers.json` (глобальный + workspace)

← [Knowledge Index](../README.md)

---

## [архитектура] 2026-07-22 — волна «равные права»: конфиг-провайдеры = встроенные

**Контекст:** директива владельца — «провайдеры из конфигов не должны быть обделены правами; всё, что ложится на провайдера, идёт по смерженному массиву». До волны конфиг-провайдер был вторым сортом: не участвовал в авто-выборе модели, жил только в workspace-папке, ключ из OS-env не разблокировал его в UI, а типизация (`ProviderName` = compile-time union встроенных) заставляла каждый шов кастовать `as unknown as string`.

**Суть — пять решений:**

1. **`ProviderId = string`** ([vibeideSettingsTypes.ts](../../../src/vs/workbench/contrib/vibeide/common/vibeideSettingsTypes.ts)) — runtime-идентификатор смерженного набора; `ProviderName` остался только ключом таблиц встроенных дефолтов. Гард `isBuiltinProviderId` сужает там, где нужен typed-доступ. `SettingsOfProvider` — интерсекция мапы встроенных с `[id: ProviderId]: AnyProviderSettings`, поэтому индексация конфиг-id легальна без кастов.
2. **`autoFallbackProviderIds(settingsOfProvider)`** — единый порядок авто-выбора: конфиг-провайдеры ПЕРВЫМИ (симметрично их месту в пикере — это явная конфигурация пользователя), затем `autoModelFallbackProviderOrder`. Все 5 потребителей переведены; новые обходы провайдеров обязаны использовать его, не сырой встроенный список.
3. **Глобальный `~/.vibe/providers.json` (+ `~/.vibe/.env`)** — равноправие в области действия. Мерж — чистая `mergeProvidersLists` (workspace перекрывает по полям через `mergeProviderEntry`, модели по id, уцелевший `extends` сохраняется — [vibeProvidersFile.ts](../../../src/vs/workbench/contrib/vibeide/common/vibeProvidersFile.ts)). Глобальная папка — correlated-вотчер (вне workspace её никто не следит), `~` через `IPathService.userHome()`.
4. **Кэш + перечитывание** — смерженный набор в сторе приложения (`VIBE_CONFIG_PROVIDERS_CACHE_KEY`, MACHINE-target), восстанавливается синхронно при старте: провайдеры видны до дочитывания файлов и в окне без папки. Каждое чтение перезаписывает кэш → реконсиляция призраков; UI-ключ (`dynamicProviderApiKeys`) и тумблеры (`dynamicModelHidden`) живут отдельно и переживают удаление/возвращение id. Сломанный workspace-файл не гасит глобальных провайдеров (парсинг посторонний); «всё сломано» держит последний рабочий набор до починки.
5. **OS-env ключи для конфиг-провайдеров** — `vibeEnvApiKeysContribution` проверяет объявленную `apiKeyEnv`-переменную каждого активного конфиг-провайдера в login-shell окружении и шлёт в renderer ФАКТ наличия; сервис гейтит: ключ только в OS-env → `keyStatus 'unverified'` + статические модели доступны. Раньше транспорт работал, а UI считал провайдера мёртвым.

**Гоча split-brain, из-за которой вырезание в `_storeState` ОСТАВЛЕНО:** сиды конфиг-провайдеров в `settingsOfProvider` — derived (пересобираются из кэша+файлов на каждый старт). Персистить их ещё и в блоб настроек = два источника правды и воскрешение призраков. Всё пользовательское персистится в своих местах: определения — кэш сервиса, ключ — side-map, тумблеры — side-map. Это не поражение в правах, а разделение владения.

**Антипаттерны:**
- Новая итерация по `providerNames` там, где смысл — «все активные провайдеры». Правильно: `autoFallbackProviderIds` / ключи `settingsOfProvider` / `allProviderEntries`.
- Типизировать новый API `ProviderName`-ом «потому что так было» — так разделение отрастёт заново.
- **Локальность через `localProviderNames.includes(...)`** — узнаёт только ollama/vLLM/lmStudio и слепа к конфиг-провайдеру (и агрегатору) на localhost. Правильно: `isLocalProvider(providerName, settingsOfProvider)` — он же понимает endpoint. Вычищено тремя проходами из: modelRouter (5 мест), статус-бара (2), isFeatureNameDisabled-подсказок; исключение-ограничение — `routingCapabilityRegistry` (нет доступа к настройкам, задокументировано в коде).

**Связано:** [[providerApiKeyFromEnv]], [[apiProtocolRouting]]

---

## [правило] 2026-07-22 — три аудита равноправия: итоговый реестр и урок методики

**Контекст:** после волны владелец трижды спросил «точно ничем не обделены?» — и **каждый раз находилось ещё**. Первые два ответа «готово» были ложными, потому что проверка шла выборочными грепами по местам, которые я *ожидал* увидеть сломанными.

**Урок методики:** для вопроса «не осталось ли класса X» выборочный греп не доказывает отсутствие — только присутствие. Доказательная проверка: собрать **все** вхождения маркера класса (здесь — `: ProviderName`, `as ProviderName`, `localProviderNames.includes`, итерации `providerNames`) и классифицировать **каждое** поштучно: дефект / легитимно / косметика. Третий проход именно так и нашёл то, что пропустили первые два.

**Полный реестр закрытых дефектов (3 прохода, 9 поведенческих):**

| # | Где | Что было |
|---|---|---|
| 1 | `isFeatureNameDisabled` (подсказки пикера) | «ни один провайдер не настроен» при настроенном конфиг-провайдере |
| 2 | `modelEntryToCaps` | `fim: true` из файла терялся — модель не попадала в Автодополнение |
| 3 | `isLocalProvider` | localhost-детект только для 2 захардкоженных встроенных |
| 4 | `modelRouter` (5 мест) | конфиг-localhost классифицировался облаком; Local-First AI не видел конфиг-локалов |
| 5 | `aiSdkAdapter` | `protocol` из файла не участвовал в выборе SDK — anthropic-эндпоинт с моделью вне каталога ломался об openai-формат |
| 6 | Статус-бар (2 места) | пилюля «локальная модель»/privacy-индикатор не признавали конфиг-localhost |
| 7 | `routingCapabilityRegistry` | та же локальность (частично: явные id + документированное ограничение — нет доступа к настройкам) |
| 8 | Авто-fallback (5 потребителей) | конфиг-провайдеры не участвовали в «Auto» (закрыто волной, этап 2) |
| 9 | OS-env гейтинг | ключ только в окружении ОС = мёртвый провайдер в UI (закрыто волной, этап 5) |

**Канонический список ЛЕГИТИМНЫХ различий (проверены и оставлены осознанно):**

- **Поля, которыми владеет файл** (baseURL/headers/протокол) — правятся в файле, не в UI-карточке. Разделение владения, не прав.
- **`ollama`-list механика** (`ModelListParams: ProviderName`) — перечисление установленных моделей существует только у локальных встроенных рантаймов.
- **`supportsAnthropicReasoning: providerName === 'anthropic'`** — legacy-путь нативного `@anthropic-ai/sdk`; конфиг с `protocol: anthropic` идёт через AI-SDK со своим reasoning-реплеем.
- **Кнопка «Обновить каталог»** — у встроенных catalog-провайдеров ручная кнопка; у конфигов live-fetch на каждый reload (файл/ключ/env изменился → сам перечитал). Паритет механизма, различие UX.
- **«Починить связь» (сброс клиентов)** — AI-SDK путь конфигов клиентов не кэширует, сбрасывать нечего: паритет автоматом.
- **Онбординг-тултипы, `remoteCatalogCapableProviderNames`, дефолт-модели, миграции блоба** — семантически про встроенных.

**Применение:** новый вопрос «а не обделены ли конфиг-провайдеры в X?» — сначала свериться с этим реестром; если X не покрыт, проверять исчерпывающим проходом по маркерам, не выборочным грепом. Расширяешь список различий — фиксируй здесь с обоснованием.

---

## [архитектура] User-defined LLM-провайдеры без пересборки (WIP)

**Контекст:** 2026-06-12. Цель — пользователь добавляет/переопределяет/выключает LLM-провайдеров и модели через `.vibe/providers.json` (JSONC), без правки кода и пересборки. Препятствие: `ProviderName = keyof typeof defaultProviderSettings` — **compile-time union**, пронизывающий выбор моделей, capabilities, транспорт, каталог, UI.

**Формат (утверждён, см. `common/vibeProvidersFile.ts` — типы = канон схемы):**
- JSONC; секреты вне файла (`apiKeyEnv` / `apiKeyRef`).
- `active:true|false` на провайдере и модели.
- Совпадение `id` со встроенным → **патч** built-in; новый `id` → новый провайдер; `extends:"<id>"` → клон.
- Слияние моделей по `id`. Подробные рецепты — в корневом `README.md` («Свои провайдеры»).

### Готово (Фаза 1, закоммичено)
- `common/vibeProvidersFile.ts` — типы + JSONC-парсер + `mergeProviderEntry` (override-wins + models-by-id) + тест.
- `browser/vibeProvidersSchemaContribution.ts` — JSON Schema (IntelliSense) + `files.associations`→`jsonc` + `json.schemas` (как defaults).
- `browser/vibeDynamicProvidersService.ts` — чтение/резолв файла, watch, классификация `definition`/`override`/`extends-builtin`, логи `vibeLog 'DynProviders'`. **Eager**-singleton.
- `browser/vibeProvidersDiagnosticContribution.ts` — команда «Показать распознанные провайдеры» (дамп: что распарсилось/во что резолвнулось/warnings).
- `.vibe-defaults/providers.example.jsonc` — самодокументирующийся пример (засевается).
- **2b-1:** `vibeideSettingsService.applyProviderActiveOverrides` + фильтр в `_validatedModelState` → `active:false` у built-in **прячет** провайдера/модель из выбора. Чисто (без файла — поведение не меняется).

### 2b-2 — динамические провайдеры РЕАЛЬНО работают

- **A. Список — ГОТОВО** (typecheck exit=0). `applyProviderActiveOverrides({…, dynamicModelOptions})` инжектит модели динамиков в `_modelOptions` (`providerName` как `as any`). Overlay — module-level holder `_providerActiveOverrides`, БЕЗ `_storeState` (derived, не персистится).
- **B. Capabilities — ГОТОВО** (typecheck exit=0). `setDynamicProviderModelCaps(capsMap)` + `modelEntryToCaps()`; `getModelCapabilities` guard отдаёт caps для динамического id из holder `_dynamicProviderModelCaps`.
- **C. Транспорт — КОД ГОТОВ (typecheck exit=0, layers — без новых нарушений). ← E2E-проверка в dev ещё не прогнана.** Реализовано по чек-листу ниже: overlay `transportConfigs` едет через `applyProviderActiveOverrides` → `getDynamicTransportConfigs()` → транзиентный merge в `settingsOfProvider` на send-site → fallthrough в `newOpenAICompatibleSDK` (electron-main) маршрутизирует динамический `providerName` как openai-compatible (`apiKeyEnv` резолвится в main через `process.env`, `apiKeyRef` — в рендерере; headers через `assertHttpHeaderSafe`). `baseURL` обязателен — extends-builtin без явного baseURL пока не маршрутизируется (merge built-in baseURL — follow-up). Осталось: `npm run compile` + `run-dev.bat`, создать `.vibe/providers.json` с реальным провайдером (OpenRouter `apiKeyEnv`), проверить дропдаун + реальный ответ.

#### Чек-лист шага C (overlay едет в `settingsOfProvider` по существующему IPC-пути, новый канал НЕ нужен)

Ключевой ограничитель слоёв: `common/sendLLMMessageService.ts` (send-site) **не может** импортировать `IVibeDynamicProvidersService` (он в `browser/`). Поэтому transport-конфиг течёт через **общий settings-overlay**, который browser-сервис уже толкает в common (`applyProviderActiveOverrides`). Расширяем этот overlay.

1. **`common/vibeideSettingsService.ts`**
   - Добавить `export interface DynProviderTransportConfig { baseURL: string; headers?: Record<string,string>; apiKey?: string; apiKeyEnv?: string }`.
   - Расширить `VibeProviderActiveOverrides` полем `transportConfigs?: Record<string, DynProviderTransportConfig>`.
   - В интерфейс `IVibeideSettingsService` + impl: `getDynamicTransportConfigs(): Record<string, DynProviderTransportConfig>` → `return _providerActiveOverrides?.transportConfigs ?? {}`. (Чистый геттер holder'а, не трогает persisted state.)

2. **`browser/vibeDynamicProvidersService.ts`** → `_applyOverridesToSettings` (строки ~211–242, ветка definition/extends-builtin)
   - Собрать `transportConfigs: Record<string, DynProviderTransportConfig>` для активных definition/extends-builtin:
     - `baseURL = p.entry.baseURL` → **если нет — skip** (extends-builtin без явного baseURL = пока не маршрутизируем; merge built-in baseURL — follow-up).
     - `apiKey` из `apiKeyRef`: `this._settingsService.state.settingsOfProvider[p.entry.apiKeyRef]?.apiKey` (резолв ref — в рендерере).
     - `apiKeyEnv: p.entry.apiKeyEnv` — **имя** прокидываем как есть (env читается в electron-main).
     - `headers: p.entry.headers`.
   - Добавить `transportConfigs` в объект `overrides` (и в условие «overrides не undefined» учесть непустой transportConfigs).

3. **`common/sendLLMMessageService.ts`** (send-site — стр. 223 читает, стр. 291 `this.channel.call('sendLLMMessage', {…, settingsOfProvider, …})`)
   - Транзиентный merge: `const settingsOfProvider = { ...state.settingsOfProvider, ...this.vibeideSettingsService.getDynamicTransportConfigs() } as <тип SettingsOfProvider или as any>`. Передать этот merged в `channel.call`. **Не персистится** — локальная копия на отправку. (FIM-путь — позже, по аналогии при необходимости.)

4. **`electron-main/llmMessage/sendLLMMessage.impl.ts`** — фабрика `newOpenAICompatibleSDK`, **стр. 364** `else throw new Error(\`VibeIDE providerName was invalid: ${providerName}.\`)`
   - Заменить на fallthrough:
     ```ts
     else {
         const cfg = settingsOfProvider[providerName] as unknown as { baseURL?: string; headers?: Record<string,string>; apiKey?: string; apiKeyEnv?: string }
         if (cfg && typeof cfg.baseURL === 'string' && cfg.baseURL) {
             const apiKey = cfg.apiKey || (cfg.apiKeyEnv ? (process.env[cfg.apiKeyEnv] ?? '') : '') || 'noop'
             const headers = (cfg.headers && typeof cfg.headers === 'object') ? cfg.headers : undefined
             if (headers) {
                 for (const [hName, hValue] of Object.entries(headers)) {
                     assertHttpHeaderSafe(`Dynamic provider "${providerName}" header name "${hName}"`, hName)
                     if (typeof hValue === 'string') { assertHttpHeaderSafe(`Dynamic provider "${providerName}" header "${hName}" value`, hValue) }
                 }
             }
             return new OpenAI({ baseURL: cfg.baseURL, apiKey, defaultHeaders: headers, ...commonPayloadOpts })
         }
         throw new Error(`VibeIDE providerName was invalid: ${providerName}.`)
     }
     ```
   - `assertHttpHeaderSafe` уже в файле (исп. на стр. 338). `process.env` в electron-main доступен. `apiKeyEnv` резолвится ИМЕННО здесь.

5. **После правок:** `npm run compile-check-ts-native` (ждём exit=0) → затем `npm run compile` (~4.5 мин) + `run-dev.bat` для e2e: создать `.vibe/providers.json` с реальным провайдером (напр. OpenRouter с `apiKeyEnv`), проверить что модель появляется в дропдауне И реально отвечает.

**Маршрут ключа (важно):** `apiKeyRef` → резолв в рендерере (есть `settingsOfProvider[ref].apiKey`); `apiKeyEnv` → резолв в electron-main (`process.env`, надёжно). В файле `.vibe/providers.json` секрета НЕТ никогда.

**⚠ Риск (учтён):** `settingsOfProvider` персистится (`_storeState`), динамику персистить нельзя. Поэтому overlay — отдельный holder, merge в `settingsOfProvider` делается **только** транзиентно на send-site (п.3), в persisted state не попадает.

## [архитектура] Единый реестр провайдеров — CANONICAL (заменил overlay-caps путь выше)

**Контекст:** 2026-06-14 (v1.2.0). Динамики сперва шли ОТДЕЛЬНОЙ обеднённой веткой (overlay `dynamicModelOptions` + `_dynamicProviderModelCaps` + ветка в `getModelCapabilities` + `remoteModelToCaps`). Итог — whack-a-mole: каждую капу (tool-format, vision, reasoning) переоткрывали руками и ловили по одной (MiniMax-M3: нет тулов → не видит `vibe_complete`; нет vision → тост; утечка сырых `<think>`). Переписано на ЕДИНЫЙ путь.

**Суть (текущая правда):**
- `common/modelCapabilities.ts` — рантайм-реестр: `resolveProvider(id) → { info, source }`, `setExternalProviders(descriptors)`, `allProviderEntries()`. Built-in сидируются из `modelSettingsOfProvider`; динамики **регистрируются** как openai-compatible (`info.modelOptionsFallback = aggregatorOpenAIFallback`).
- `getModelCapabilities` / `getProviderCapabilities` резолвят ЛЮБОГО провайдера через `resolveProvider` — **без ветки для динамиков**. Капы динамика приходят из той же базы знаний по ИМЕНИ модели (`extensiveModelOptionsFallback`: claude/gpt/gemini/qwen/deepseek/llama/grok/**minimax**…) → vision/reasoning/tool-format/context «бесплатно».
- Файловый `static` → `modelCapOverrides` (per-model partial caps поверх распознанного baseline), строит `vibeDynamicProvidersService` через `modelEntryToCaps`.
- УДАЛЕНО: `_dynamicProviderModelCaps`/`setDynamicProviderModelCaps`, `remoteModelToCaps`, ветка в `getModelCapabilities`, fallback-хак `getProviderCapabilities`. (Разделы «2b-2 A/B» выше — историческое описание снятого подхода.)

**⚠ GOTCHA (корень «тулы/vision не доезжали до модели»):** `getModelCapabilities` зовётся в ДВУХ процессах — рендерер (UI/пикер) И electron-main (send-path, `aiSdkAdapter`). Реестр — module-state, заполняется в РЕНДЕРЕРЕ и границу процесса НЕ пересекает → в main реестр пустой → у динамика нет `specialToolFormat` → тулы не шлются. Фикс: `modelCapOverrides` едет в `settingsOfProvider` (он и так пересекает границу per-request), а `sendLLMMessage` (main) зовёт `setExternalProviders` из него ДО любого `getModelCapabilities`. **Поправка 2026-09-24:** ехать им надо в ТРАНСПОРТЕ (`DynProviderTransportConfig`), а не на сиде: при отправке транспорт ложится в `settingsOfProvider` поверх сида под тем же id и заменяет его целиком, так что поле сида до main не доходило никогда — см. раздел про диалект ниже.

**Урок:** для динамиков НЕ плодить параллельный путь — гнать через общий реестр+распознавание. Добавить семейство в `extensiveModelOptionsFallback` — польза ВСЕМ openai-compat (и openRouter, и динамику). Любой capability-гейт (vision: `visionModelHelper`/`imageQAIntegration`; tool-format в `aiSdkAdapter`) обязан спрашивать `getModelCapabilities`, а не свою эвристику-набор провайдеров (именно отдельная vision-эвристика и держала тост у динамика).

**Применение:** провайдер распознаваемого семейства работает из коробки; неизвестная модель → openai-style дефолт + per-model override (тоггл vision в «Модели» / `static` в файле). Каталог `/v1/models` отдаёт только id (не капы) — vision/reasoning из базы знаний или override.

## [convention] JSONC-комментарии в `.vibe/*`-примерах — один пробел, без выравнивания

**Контекст:** 2026-06-13, обратная связь автора по `providers.json`.
**Суть:** Трейлинг-комментарий отбивается от значения **одним пробелом**: `"order": 10, // …`. НЕ выравнивать столбцом пробелами (`"order": 10,            // …`) — выравнивание ломается при любой правке и даёт шумные диффы. Касается всех наших JSONC (`providers.json`, `commands.json`, …). Исключение — намеренные таблицы внутри блочных комментариев (шпаргалка id), там колоночное выравнивание оставляем.
**Применение:** так писать во всех генерируемых/примерных JSONC; существующие приводить к стилю при касании.

## [operational] После правки `.vibe/providers.json` — перезапустить VibeIDE

**Контекст:** 2026-06-13. Неочевидно для пользователя.
**Суть:** Изменения провайдеров надёжно подхватываются только после рестарта; ключи из `apiKeyEnv` читаются в electron-main из `process.env` **только при старте процесса** — новая переменная окружения без перезапуска не видна.
**Применение:** написано в шапке `providers.example.jsonc`; упоминать при выдаче готового файла пользователю.

## [архитектура] `.vibe/.env` — локальный источник ключа для `apiKeyEnv`

**Контекст:** 2026-06-13. OS-переменные требуют рестарта и неудобны; `apiKeyRef` для нового динамического id некуда сохранить (нет UI-слота).
**Суть:** `apiKeyEnv` теперь резолвится так (приоритет ↓): `apiKeyRef` (secure settings) → **`.vibe/.env`** (строка `ИМЯ=значение`) → `process.env` (фолбэк в electron-main). `.vibe/.env` парсится в `browser/vibeDynamicProvidersService` (`common/vibeEnvFile.ts`, pure+тест), значение кладётся в транзиентный `transportConfigs.apiKey` — тем же путём, что `apiKeyRef` (в persisted state и в файл не попадает). Сервис вотчит `.vibe/.env` → смена ключа подхватывается **без рестарта** (в отличие от OS-переменных).
**Применение:** для своих провайдеров рекомендовать `.vibe/.env`. Парсер — минимальный dotenv-сабсет (`KEY=VALUE`, `#`-комменты, `export`, кавычки; без интерполяции).

## [reference] Два ignore-файла в `.vibe/` — разное назначение

**Контекст:** легко спутать.
**Суть:** `.vibe/.gitignore` — для **git** (что не коммитить: рантайм-артефакты + `.env` с секретами; сеется `vibeConfigInitService`). `.vibe/ignore` — для **агента** (что не читать/индексировать/подмешивать в контекст: `.env`, `.env.*`, `secrets/`, `node_modules/`, …). Секрету нужны ОБА: `ignore` прячет его от модели, `.gitignore` — от коммита.
**Применение:** добавляя новый секретный артефакт в `.vibe/` — занести и туда, и туда.

## [recipe] Как заставить динамическую модель «думать» (reasoning/thinking)

**Контекст:** 2026-06-13, фича `dynamic-providers-transport` (фаза B). Неочевидно, что нужны ДВА поля.
**Суть:** в `.vibe/providers.json` у модели:
- `"reasoning": { "canTurnOff": true, "effort": ["low","medium","high"] }` → маппится в `reasoningCapabilities` (effort_slider) в `modelEntryToCaps`; openai-compat reasoning-хук шлёт `reasoning_effort` и парсит `reasoning_content`. Дефолт усилия — высший (`high`, если есть).
- `"extraBody": { "thinking": { "type": "enabled" } }` → `additionalOpenAIPayload`, уходит в тело **дословно** (Moonshot-специфичный тумблер). `extraBody` — общий канал для любых провайдеро-специфичных полей.

Инъекция в запрос — в `sendViaAISdk` (`aiSdkAdapter.ts:770-780`, спред `openAICompatExtraBody` через `transformRequestBody`); ядро для этого не правили. Поле `reasoning.field` в формате есть, но Фазой B НЕ потребляется (effort_slider сам шлёт `reasoning_effort`; провайдеро-специфичное — через `extraBody`). Пользовательский рецепт — блок 5 в `providers.example.jsonc`.

**Применение:** для thinking-моделей (Kimi K2.x, и т.п.) — оба поля; только `reasoning` без `extraBody` даёт effort, но не включит Moonshot-`thinking`.

**Связано:** [[vibeDefaults]] (пример засевается тем же механизмом), [[commandsPaletteModal]], [[settingsNamespaces]].

---

## [смоук 06.08.2026] Оба конфиг-провайдера «не работали» — причины разные и обе не в коде провайдеров

Живой прогон на ключах владельца (проект VibeShot, `zai` и `minimax-anthropic`). Механика конфига оказалась исправной: файл прочитан, оба провайдера подняты (`providers loaded: 2 provider(s), 0 warning(s)`), модели попали в список, запросы ушли с ключами. Обе поломки — в адресах.

### 1. Z.AI: подписочный ключ на пер-токенном эндпоинте

Запрос уходил на `https://api.z.ai/api/paas/v4/chat/completions` и получал `HTTP 429, code 1113: Insufficient balance or no resource package. Please recharge.`

Ключ был из раздела **«Model & Personal Coding Plan»** — то есть подписка GLM Coding Plan, которая живёт на другом адресе: `https://api.z.ai/api/coding/paas/v4`. После смены `baseURL` (и `models.fetch`) модель ответила с первой попытки.

**Ловушка в диагностике:** симптом выглядит как проблема с деньгами, а не с конфигом. «Пополните счёт» — правда про пер-токенный счёт, которым владелец не пользуется; подписка при этом оплачена. Поэтому в пресете `zai.jsonc` дефолтом теперь стоит coding-эндпоинт, а пер-токенный — комментарием рядом, и оба адреса подписаны тарифами.

### 2. MiniMax по Anthropic-протоколу: 404 из-за отсутствующего `/v1`

Запрос уходил на `https://api.minimax.io/anthropic/messages` → **404 Not Found**. Причина: `@ai-sdk/anthropic` (3.0.78) строит путь как `` `${baseURL}/messages` `` — ровно имя метода, без версии. Значит версия обязана быть в `baseURL`: `https://api.minimax.io/anthropic/v1`.

**Наш собственный комментарий в пресете утверждал обратное** («SDK допишет к baseURL путь /v1/messages») и стоил разбирательства на живом ключе. Исправлены и `baseURL`, и комментарий; правило вынесено в спеку формата (`manuals/providersSpec.md`, врезка про `baseURL`).

**Урок:** комментарий, описывающий поведение чужой библиотеки, устаревает молча — он не участвует ни в компиляции, ни в тестах. Такие утверждения проверяются грепом по `node_modules` за десять секунд (`${this.config.baseURL}/messages` находится сразу) и должны проверяться при каждом касании соседнего кода.

### Открытый дефект, найденный этим же прогоном

На `1113` мы сделали **шесть повторов** с нарастающей паузой (7 запросов за 60 с) и показали текст «Rate limit exceeded: Insufficient balance…». Код `1113` — это не превышение частоты: повтор не пройдёт никогда, пока не пополнен счёт или не исправлен адрес. Нужна отдельная классификация «нет средств / не тот тариф» без ретраев и с подсказкой про эндпоинт. Заведено в roadmap.

## [дефект] 2026-09-24 — сервер без ключа (`"auth": "none"`) не показывал ни одной модели

Найдено живым смоуком: пример «Локальный vLLM» из спеки и засеянный `muse-glimmer-local.jsonc` — пустой список моделей,
пока не подложить фиктивный ключ через `apiKeyEnv` и `.vibe/.env`.

**Причин было четыре, и каждая сама по себе давала тот же симптом:**

- `normalizeAuth` знал только bearer/header/query и молча превращал `"none"` в bearer
- Гейт моделей требовал ключ: без ключа статус `none`, а проба каталога (`_enrichWithCatalog`) даже не запускалась
- JSON-схема не знала `"none"` — засеянный файл в редакторе подсвечен ошибкой, и это выглядело как опечатка в файле
- Поле `auth` до главного процесса не доходило вовсе: без ключа уходил `Authorization: Bearer noop`

**Грабля AI SDK: «не передать ключ» нельзя.** `loadApiKey` в `@ai-sdk/provider-utils` берёт строку как есть, даже пустую,
а при `undefined` читает `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` или `GOOGLE_GENERATIVE_AI_API_KEY` из окружения. Для сервера
без ключа это значит одно из двух:

- пустой заголовок `Bearer `
- настоящий ключ пользователя, отправленный на чужой локальный сервер

Только `@ai-sdk/openai-compatible` опускает заголовок при пустом ключе, остальные три SDK — нет. Поэтому в SDK уходит метка
`KEYLESS_KEY_MARKER`, а `makeCustomFetch` снимает перед отправкой каждый заголовок, в значении которого она есть. Снимать
по значению, а не по имени: SDK называют заголовок ключа по-разному (`Authorization`, `x-api-key`, `x-goog-api-key`), а
заголовки из `headers` файла метки не несут и уходят как есть. Гейт — тест провода в `test/node/aiSdkAdapter.test.ts`: четыре
протокола, в окружении ключи-приманки. На старом коде он падал на всех четырёх.

**Гейт моделей вынесен в `dynamicKeyGate`** (чистая функция, тест в `test/browser/dynamicProviderKeyGate.test.ts`). Сервер без
ключа стоит там, где стоял бы ключ: его пробуют, и ответ решает так же — ответил (модели), не отвечает (нет моделей),
401/403 (сервер всё-таки требует ключ). Ключ из окружения ОС при `none` ничего не меняет.

**Повторная проба.** Встроенные локальные провайдеры опрашиваются каждые 5 с, а файловый пробовался только при перечитывании
набора: локальный сервер, поднятый после IDE, оставался без моделей. Теперь провайдер со статусом `error` переспрашивается
каждые 10 с (`UNREACHABLE_REPROBE_MS`); 401/403 не повторяется — его меняет только правка ключа или файла, а она и так
перечитывает набор.

**VibeIDEA** (`origin/next` @ `1d96c8f7d8`) при `none` ключ тоже не шлёт, но пускает провайдера без ключа по адресу хоста
(localhost, 127.0.0.1, ::1), а не по `none`. У нас допуск — по объявлению: сервер без ключа бывает и в локальной сети.
Расхождения (допуск, `geminiChat` шлёт ключ при `none`, явный `"bearer"` не перекрывает базовый `none` при слиянии) переданы
ей хендоффом `keyless-auth-0924-from-vibeide`.

**Живой смоук** (стенд + заглушка без ключа, 24.09): карточка «Сервер не отвечает» → заглушку подняли → через 4 с «Ключ не нужен —
сервер ответил»; модель выбрана в чате, ответ дошёл; из пяти запросов ни один не нёс ключ, ключ из `.vibe/.env` соседнего
провайдера с `apiKeyEnv` не ушёл, `headers` файла дошли до чата.

**Сделано 25.09** (запись ниже): `auth` `header`/`query`, `query`, `timeoutMs` и `headers` в пробе доходят до провода, localhost
пускается без `none`.

## [дефект→решение] 2026-09-24 — диалект рассуждения OpenRouter и возможности модели, не доезжавшие до отправки

**Диалект.** VibeIDEA завела в общем наборе поле провайдера `"reasoningDialect": "openrouter"`: OpenRouter не называет поле
OpenAI `reasoning_effort` и принимает один объект `reasoning` для всех моделей (openrouter.ai/docs/use-cases/reasoning-tokens,
сверено 24.09). Сверка двух продуктов:

- уровень — `reasoning.effort` у обоих
- бюджет токенов — `reasoning.max_tokens` только у нас: у VibeIDEA на этом проводе ползунок только уровнями; оставлено
- «выключено» — `reasoning.effort: "none"` только у VibeIDEA; взято к нам (`providerReasoningIOSettings.input.offPayload`),
  теперь и встроенный OpenRouter выключает рассуждение, а не молчит; `reasoning.off` самой модели сильнее

Провайдер из файла с диалектом регистрируется с настройками рассуждения встроенного `openRouter`
(`buildExternalProviderInfo`). Как у VibeIDEA, диалект действует только на OpenAI-совместимом проводе: тело рассуждения
доливается только туда (`openAICompatExtraBody`).

**Дефект, найденный по дороге.** Возможности моделей из `static` (`extraBody`, `reasoning.off`, `toolFormat`, сэмплинг)
ехали в главный процесс на сиде настроек. Но при отправке `sendLLMMessageService` кладёт транспорт провайдера в
`settingsOfProvider` поверхностным слиянием `{ ...settingsOfProvider, ...dynamicTransport }` — транспорт заменяет сид под
тем же id целиком. Главный процесс регистрировал провайдера из файла без возможностей моделей. Тест MiMo этого не ловил:
он кладёт возможности в реестр напрямую, мимо границы процессов. Теперь всё, что читает путь отправки, собирает чистая
`dynamicTransportConfigOf`, и новый тест идёт через `sendLLMMessage` главного процесса с транспортом той формы, какую
шлёт окно.

**Правило:** поле, которое нужно главному процессу, кладётся в транспорт. Сид — для интерфейса настроек, до отправки он
не доживает.

**Утверждение соседа, не подтвердившееся:** VibeIDEA написала, что гейта на поля сидов у VibeIDE нет. Есть —
`scripts/vibe-seed-fields.ts`; он краснел на `reasoningDialect`, пока поле не дошло до типа и спеки.

## [решение] 2026-09-25 — куда уходит ключ, локальный адрес и каталог: одно правило с VibeIDEA

**Договорённость (вариант 1).** Написанное в `auth` уходит как написано: `bearer` — `Authorization: Bearer` на любом протоколе.
Если `auth` не написан ни в одном слое, ключ уходит родным заголовком протокола ЗАПРОСА: anthropic — `x-api-key`,
gemini — `x-goog-api-key`, OpenAI — Bearer. Решает протокол запроса, а не провайдера: модель со своим `protocol` идёт своим проводом.
Одна чистая функция `keyPlacement` (`common/vibeProvidersFile.ts`) — для провода и для каталога; у VibeIDEA — `ProviderAuth.placement`.
Правило записано в наборе (`providers/README.md`) и проверяется общими векторами `testVectors/providerAuth.json` — оба продукта
гоняют один файл (`test/node/providerAuthVectors.test.ts`).

**Почему не «bearer по умолчанию».** Шлюз OpenCode читает ключ только из родного заголовка каждого протокола: на
`/chat/completions` с `x-api-key` — «Missing API key», на `/v1/messages` с Bearer — тоже (проверено запросами без ключа 25.09;
«Missing» против «Invalid» различает, увидел ли шлюз ключ). Сид `opencode-go` явно писал `"bearer"`, и восемь его моделей на
протоколе anthropic у VibeIDEA не работали. Лечит сид, а не код: `auth` у OpenCode убран (VibeBrains `ac9f729`).

**Провод.** SDK провайдера из файла получает метку `FILE_KEY_MARKER`, а не ключ: каждый SDK кладёт ключ в свой заголовок, а без ключа
читает `OPENAI_API_KEY` и родню из окружения. `makeCustomFetch` снимает заголовки с меткой и ставит ключ по `keyPlacement` —
протокол запроса известен только там (`wireOfSdkNpm`). Туда же доливаются `query` файла. Ключа нет — не уходит ничего:
`Authorization: Bearer noop` у провайдера из файла больше нет. `timeoutMs` файла — предел молчания до начала ответа, сильнее
`vibeide.llm.timeoutMs.*`. Файл, патчащий встроенного, ходит транспортом встроенного — `auth` патча там ничего не меняет.

**Локальный адрес.** `isLocalAddress` (`common/isLocalProvider.ts`) — `localhost`, `127.0.0.1`, `::1`, `0.0.0.0`. Проверка `::1` не
срабатывала ни у нас, ни у VibeIDEA: и `URL.hostname` в JavaScript, и `URI.getHost()` в Java возвращают IPv6-хост в скобках
(`[::1]`) — проверено в Node и JDK 25. Java ещё и не приводит регистр (`LOCALHOST`). Правило было записано в пяти местах
(`isLocalProvider`, три копии в `sendLLMMessage.impl.ts`, подсказка к ошибке соединения) — теперь одно.

**Localhost без `none`.** Серверу на этой машине ключ необязателен, как у VibeIDEA: задан — уходит, не задан — каталог спрашивается
без него (`dynamicKeyGate`, `localAddress`). Довод «localhost бывает прокси к облаку» снимает сама проба: прокси ответит 401, и
карточка скажет «Локальный сервер требует ключ — задайте его»; поле ключа у такого провайдера остаётся, в отличие от `none`.

**Каталог.** Адрес — `<baseURL>/models`, путь дописывается как есть, как у чата. Прежняя догадка `<baseURL>/v1/models` для базы без
`/v1` давала 404 у Gemini (`/v1beta/v1/models`; проверено запросом). Запрос каталога строит `catalogRequestOf` — те же `headers`,
`query` и ключ, у anthropic ещё `anthropic-version`; понимаются ответы `data[]` и гугловский `models[]`. Одна функция на три места:
гейт ключа, «Проверку провайдеров» и обновление каталога. 404 — «каталога нет»: модели из `static`, ключ «не проверен»; раньше 404
считался «сервер не отвечает», моделей не было вовсе, и проба повторялась каждые 10 с.

**Слияние слоёв.** `headers` и `query` сливаются по именам, как у VibeIDEA: раньше патч с одним заголовком стирал остальные.

**Живой смоук** (стенд, две заглушки на 127.0.0.1 и localhost, 25.09): карточки «Ключ не задан — локальный сервер ответил без
него» и «Локальный сервер требует ключ — задайте его»; проба и чат ушли с `?tag=smoke` и `x-team` из файла и без
`Authorization`; ответ заглушки пришёл в тред. Засеянный `zai` взял ключ владельца из глобального `~/.vibe/.env` и получил
«Ключ действителен» по `<baseURL>/models` — новый адрес каталога подтверждён и на настоящем Z.AI. Грабля стенда:
`location.reload()` из CDP окно не перезагружает — правку `providers.json` под `/Volumes` читать перезапуском копии.

**Не решено и записано в roadmap:** локальный адрес — не то же, что локальная модель. Для оптимизаций (таймауты, роутинг, промпты)
localhost-прокси к облаку «локальным» быть не должен, а сейчас окно считает его локальным, а главный процесс провайдера из файла
локальным не видит вовсе (транспорт несёт `baseURL`, а проверка читает `endpoint`).

## [решение] 2026-09-25 — локальный адрес и локальная модель разведены: `runsLocally`

Два вопроса, которые код путал: «сервер на этой машине» (ключ необязателен — `isLocalAddress`) и «модель на этой машине»
(таймауты, урезанный промпт, роутер, индикатор приватности — `isLocalProvider`). LiteLLM на localhost перед облачным Opus —
первое без второго. Поле провайдера `runsLocally` отвечает на второй вопрос, без поля — по адресу (`runsLocallyOf`).

- Решение принимается в окне, где есть запись: признак едет и на сиде настроек, и в транспорте — в главном процессе сида нет
- Патч встроенного вливается в его настройки производным полем; `_storeState` его вырезает, иначе значение засохло бы в
  блобе после удаления из файла (та же грабля split-brain, что у сидов)
- Отдельные копии «локальный» в конвертере и в повторе запроса сведены к `isLocalProvider`

## [дефект→решение] 2026-09-25 — цены и срок кэша из патча встроенного не доходили; вторая цена записи в кэш

**Дыра.** Файл с `id` встроенного провайдера (`anthropic.jsonc`, `openai.jsonc`) патчил у встроенного только выключение
моделей и подсказки провода. Цены моделей из `static` и `cacheTtl` до встроенного не доходили: сид Anthropic с
`"cacheTtl": "1h"` не включал часовой кэш, а отчёт о расходе считал по встроенной таблице.

**Правило.** Патч встроенного меняет у его моделей данные прайса — цену и срок кэша (`BuiltinModelPatch`). Поведение
(инструменты, контекст, рассуждение) остаётся встроенного, как ключ и адрес. Реестр `setBuiltinModelPatches` ставится
в окне сервисом провайдеров и в главном процессе из подсказок провода (`BuiltinWireHints.modelPatches`).

**Часовая запись.** `cache_write_1h` — отдельная цена; `getModelCapabilities` у модели с часом сам кладёт её в
`cache_write` (без объявления — 2× входа), поэтому ни один потребитель денег не знает о сроках кэша.


---

## [дефект→решение] 2026-12-24 — запись таблицы по исходному написанию имени: `minimax-m4` без цены

**Дыра.** В `resolveModelCapabilities` (`common/modelCapabilities.ts`) таблица `modelOptions` ищется без учёта
регистра, а запись из неё бралась по исходному написанию: `modelOptions[modelName]`. Для имени не в том регистре
запись выходила `undefined`, растяжка пустого объекта ничего не добавляла — модель получала признак
«распознана», своё имя в `recognizedModelName` и ни цены, ни окна. У провайдеров с `modelOptionsFallback`
заполнял запасной профиль, у прочих модель оставалась без данных. Нашёл мониторинг цен.

**Правило.** Искать и брать — одним ключом: сравнение без регистра, запись — по ключу таблицы
(`modelOptions[modelName_]`), `recognizedModelName` — тоже ключ таблицы, а не написание пользователя.
Проверка: `minimax-m4` и `MiniMax-M4` дают одну запись (`test/common/digest1201ModelProfiles.test.ts`).

**Грабли.** Ключ таблицы нельзя приводить к нижнему регистру при выборке: таблица хранит `MiniMax-M4`, и
`modelOptions[нижний регистр]` пусто у всех моделей, чей ключ не совпал случайно. Соседние тесты маршрутизатора
это ловят — цепочки «Авто» схлопывались в одну модель.

---

## [грабли] `extends` встроенного родителя: VibeIDE не сливает `static`, VibeIDEA сливает (2026-10-14)

**Контекст:** в общем сиде `providers/minimax.jsonc` провайдер `minimax-anthropic` клонирует `minimax` через `extends`. Добавляя
модель только на OpenAI-маршрут, нужно знать, дойдёт ли она до клона.

**Расхождение (по чтению кода обоих репозиториев; в запущенной VibeIDE список клона не снимался):**
- VibeIDE: `minimax` — встроенный id, и `resolveFileExtends` (`vibeDynamicProvidersService.ts`) такой `extends` не раскрывает,
  возвращая запись как есть. Клон показывает только свой `models.static`. Слияние списков по id (`mergeProviderEntry`) работает
  между слоями файла и для `extends` на провайдера из файла, но не на встроенного
- VibeIDEA: `ProvidersFile.resolveExtends` раскрывает любой `extends` по полностью слитому реестру, и `overlay` сливает
  `models` по id, так что клон наследует всё из списка родителя

**Правило:** запись модели в `static` родителя в общем сиде доходит до клона в VibeIDEA и не доходит в VibeIDE. Если модель
клону не нужна (протокол её не принимает), в клон кладётся запись `{ "id": …, "active": false }`: в VibeIDEA она гасит
унаследованную, в VibeIDE безвредна. Образец — `MiniMax-Text-01` в `providers/minimax.jsonc`; страж в
`seededDefaultsInert.test.ts` читает отгружаемые байты.

---

## [инсайт] Модели файла у встроенного провайдера: один список для настроек и выбора (2026-10-15)

**Симптом:** в выборе модели у MiniMax стояли `MiniMax-M3.1-Flash-Preview` и `MiniMax-Text-01` с ✎, а карточка «MiniMax (8)» в «Моделях»
показывала только восемь моделей каталога. Выключить эти две было нечем.

**Причина:** у встроенного провайдера два источника. Настройки читают `settingsOfProvider[p].models` (каталог `/v1/models` и добавленные
вручную), а `models.static` из файла, правящего встроенного, попадало только в `builtinProviderModelOptions` отдельным циклом после
каталога — в список настроек не шло и тумблера не имело. У конфиг-провайдеров такого расхождения нет: их `static` засевается в тот же
`models` (`pushModel` в `vibeDynamicProvidersService`).

**Решение:** `_validatedModelState` строит список встроенного как `withBuiltinFileModels(models, builtinStaticModels[p], dynamicModelHidden[p])`.
- Модели файла идут после каталога с `fileNote: 'manual'`, `type: 'autodetected'` (кнопки «удалить» нет — удалить производное нельзя)
- Тот же id в каталоге и в файле — одна строка, каталожная, без пометки
- Показана ли модель, решает карта `dynamicModelHidden[providerId][modelId]`, по умолчанию показана — как у `static` конфиг-провайдера
- В блоб настроек производные не пишутся (`withoutFileModels` в `_storeState`): убранная из файла модель исчезает, а не остаётся призраком
- Выбор модели (`builtinProviderModelOptions`) читает тот же список, имя берёт из `name` записи файла

**Побочно:** `convertToLLMMessageService`, `chatThreadService`, `modelRouter` и `visionModelHelper` идут по тому же `models`, поэтому
видят модели файла так же, как выбор модели. До правки они о них не знали.

**Клон `minimax-anthropic`:** это конфиг-провайдер (`extends` встроенного не раскрывается, см. запись выше), у него своя карточка и свой
`static`; `fetch: false` — карточка появляется, когда ключ найден (общий `apiKeyRef: minimax` или `MINIMAX_API_KEY`), каталога не ждёт.

**Что не покрыто:** `active: false` у модели каталога встроенного (`disabledModels`) по-прежнему убирает её из выбора, а в «Моделях»
строка остаётся с включённым тумблером — отдельное расхождение, из этой правки не вытекает.

### Продолжение: «Авто» берёт модели файла, как любые доступные (2026-10-15)

Роутер «Авто» идёт по тому же `models`, поэтому после правки выше он увидел `MiniMax-Text-01` и `MiniMax-M3.1-Flash-Preview` и на простом вопросе поставил первыми
Исключать их по списку профиля нельзя (решение владельца): доступная модель участвует, недоступность определяет ошибка, слабость для задачи — оценка роутера
Что сделано и что измерено — `architecture/autoPickPlaces.md` раздел 6; поведение при ошибке региона, квоты и тарифа — `chatUx/llmErrorRetry.md`
Подписочная `Flash Preview` с ключом поштучной оплаты в худшем случае стоит одной ошибки на сеанс: модель запоминается закрытой и «Авто» идёт дальше
---

## [дефект] «Автовыбор» игнорирует `active: false` динамических провайдеров (21.11.2026, не исправлен)

**Контекст:** живой стенд: в `.vibe/providers.json` провайдер `minimax` выключен override-записью `active: false` (журнал: `DynProviders … minimax [override] active=false` — мерж override сработал), в UI модели MiniMax не показывались.

**Суть:** роутер всё равно выбрал `MiniMax-M3` для отправки. В `modelRouter.ts` фильтры `getAvailableModels()`/`isAutoPickable()` смотрят retired/unavailable/interactiveOnly, но флага `active` в них нет вообще (grep подтверждает). Два источника правды: выпадающий список моделей выключенный провайдер не показывает, роутер — показывает (выбирает).

**Цена:** первая отправка стенда ушла в платный MiniMax (~29 итераций хода агента до осознания), вместо бесплатной заглушки.

**Применение:** добавить `active !== false` в фильтры роутера (или единый `isProviderSelectable`), тест на выключенного провайдера в «Автовыборе»; при смене `active` сбрасывать кэш роутинга.
