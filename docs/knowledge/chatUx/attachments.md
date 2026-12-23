# Прикрепления в чат и валидация

← [Knowledge Index](../README.md)

Paste файлов, vision-capability gate (двойной), скрытый dead-code после снятия блокировки.

---

## [архитектура] Paste файлов в чат — один источник правды на focused-элементе

**Контекст:** при подключении Ctrl+V прикрепления картинок (2026-05-09) файлы привязывались дважды. На `VibeChatArea` висел `container.addEventListener('paste', ...)`, а на `<textarea>` — React `onPaste`. В React 17+ синтетика делегирована на корень React-дерева, который выше container в DOM, поэтому в bubble-фазе **container.addEventListener срабатывает РАНЬШЕ** React-handler'а. `e.nativeEvent.stopPropagation()` в onPaste не помогал — он вызывается уже после native listener'а.

**Суть:** для file-paste в чате — единственный handler `onPaste` на focused-элементе (`<textarea>` в [VibeInputBox2 — inputs.tsx:429](../../../src/vs/workbench/contrib/vibeide/browser/react/src/util/inputs.tsx#L429)). Контейнер [VibeChatArea — SidebarChat.tsx:486](../../../src/vs/workbench/contrib/vibeide/browser/react/src/sidebar-tsx/SidebarChat.tsx#L486) обрабатывает только drop (`onDragOver`/`onDrop`) — это другой event-tree.

**Применение:** при добавлении любых clipboard-handler'ов в чат не дублировать listener'ами на родителях. Если нужен paste-fallback при focus вне input — использовать capture-phase или маркер на event'е (но на практике хватает onPaste на textarea).

---

## [архитектура] Vision-capability gate в чате сидит в ДВУХ местах

**Контекст:** при попытке снять блокирующее `notify.error + return` для прикрепления картинки баг "не починился" — то же сообщение приходило из второй точки. Время на поиск второй точки: пара итераций.

**Суть:** в [SidebarChat.tsx](../../../src/vs/workbench/contrib/vibeide/browser/react/src/sidebar-tsx/SidebarChat.tsx) проверка vision-модели стоит дважды:
1. В `addImages`-обёртке — на этапе **прикрепления** (Ctrl+V, drop, кнопка upload).
2. В `onSubmit` (vision/PDF validation) — на этапе **отправки**.

Каждая может блокировать с одинаковым текстом ошибки. Образец лояльного потока — PDF: всегда warn, никогда `error + return`.

**Применение:** при правке любой блокирующей валидации в чате (vision, лимиты вложений, размеры) — `Grep` по тексту ошибки и зеркалить правки в обеих точках. Не трогать только attach-flow или только submit-flow — обязательно обе.

---

## [правило] Снятие блокировки активирует скрытый dead-code

**Контекст:** после ослабления `error + return` в submit-валидации vision выскочил `ReferenceError: notificationService is not defined`. Переменная объявлялась внутри `try {}` блока @-резолвера и в block-scope умирала, но использовалась дальше в submit-валидации. Существовал с initial import; не проявлялся, пока vision-валидация была блокирующей и до этого пути не доходило с реальным payload'ом.

**Суть:** ослабление блокирующей проверки (`return` после `notify(...)`) превращает dead-code-путь в живой и моментально обнажает скрытые баги ниже по потоку — обычно scope/lifetime-проблемы переменных.

**Применение:** при снятии любого `return` после уведомления — прочитать **весь оставшийся поток** функции до конца. Особенно опасны переменные, инициализированные внутри `try {}` / `if {}` и используемые ниже. Поднимать такие на уровень всей функции.

---

## [vendor-quirk] OpenRouter free-tier врёт про vision в `/api/v1/models`

**Контекст:** 2026-05-10 пользователь отправил картинку в чат с моделью `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` через OpenRouter. Модель ответила «На фото фрагмент `.vibe/rules.md` — правила для ИИ проекта», что не имело отношения к реальной картинке (скриншот окна Claude Code). OpenRouter `/api/v1/models` для этой модели возвращает `architecture.input_modalities: ["text","audio","image","video"]` — то есть формально advertise vision. Фактически free-tier upstream-провайдер image input молча отбрасывает и отвечает только по тексту, галлюцинируя описание из system prompt VibeIDE-агента (где есть упоминания `.vibe/rules.md`).

Это ровно тот failure mode, ради которого был добавлен hard-block в коммите `e0bb82ac fix(image-vision): hard-block image attachments on non-vision models`.

**Суть:** catalog-метаданные OpenRouter для free-tier моделей **нельзя считать авторитативными** — поставщик может декларировать модальности, которые upstream не обрабатывает. Хуже: после нашего парсера эта декларация попадает в `overridesOfModel[provider][model].supportsVision = true`, и hard-block снимается → молчаливая галлюцинация.

**Применение:**
- **Не вводить hardcoded blacklist** в коде ([рассмотрено и отвергнуто 2026-05-10](../../../src/vs/workbench/contrib/vibeide/common/remoteCatalogService.ts)): забанить модель навсегда нельзя — может быть временный глюк free-tier upstream'а, и через неделю модель починится, а blacklist в коде продолжит её отрезать. Цена кодовой записи > пользы.
- Защитный механизм для пользователя — **UI override** через Settings: `setOverridesOfModel(provider, model, { supportsVision: false })`. Запись локальна для пользователя, легко снять, не требует пересборки.
- Substring-эвристика в [modelVisionHeuristics.ts](../../../src/vs/workbench/contrib/vibeide/common/modelVisionHeuristics.ts) — **не добавлять общие токены** (`omni`, `multimodal`, etc.). Many "omni" модели advertise мультимодальность, но text-only на free-tier — общий токен сразу даёт false-positive. Только узкие per-family маркеры (`-vl`, `vision`, `claude-3/4`, `gpt-4o/4.1/5`, `gemini`, конкретные имена типа `phi-3.5-vision`).
- Console.warn `[VibeIDE] vision capability for X resolved by name heuristic` в `aggregatorVisionHeuristic` — диагностический сигнал. Если пользователь жалуется на проблемы с картинками И этот warn срабатывает — подозревать false-positive heuristic ИЛИ catalog-lying upstream, рекомендовать UI override на конкретную модель.

---

## [баг] Молчаливая фильтрация по MIME гасила внешний DnD и скрепку (ATTACHMENTS-1026)

**Контекст:** внешний файл из Finder через drag-and-drop не прикреплялся, из дерева проекта — работал; скрепка молча не работала. Воспроизведено изолированным стендом: synthetic drop с `File.type=''` и реальный файл с неизвестным расширением через input (Chromium даёт `application/octet-stream`).

**Суть:** оба входа композера (`handleDrop`, `handleAttachInputChange` в `SidebarChat.tsx`) фильтровали строго по `File.type` (`startsWith('image/')`, `=== 'application/pdf'`) без fallback на расширение и без ошибки — файл с пустым или чужим MIME исчезал молча. Это вилка маршрутизации, а не валидации: типизированный, но неподдержанный `image/tiff` доходил до `validateImageFile` и давал видимую ошибку, а empty-type умирал раньше неё. Скрепка страдала тем же фильтром в `change`-обработчике, а не нативным диалогом.

**Применение:**
- Общий seam обоих входов — `routeAttachmentFiles` (`browser/attachmentFileRouting.ts`). Контракт обновлён (ATTACHMENTS-1029): это **уже не closed allowlist** — файл раскладывается по содержимому, а не по `File.type`/расширению. Первые 8 КиБ (`ATTACHMENT_SNIFF_BYTES`) сравниваются с сигнатурами архивов (zip/7z/rar/gzip/bzip2/xz/zstd/tar) и бинарников (MZ/ELF/Mach-O/WASM/SQLite), затем PDF и картинок; текст узнаётся строгим UTF-8 или UTF-16LE с BOM без управляющих байтов; расширение — только подсказка на случай, когда содержимое ничего не сказало (`.md` с байтами `MZ` уходит в `binaries`, пустой `.ini` — в `texts`). Бакеты: `images`, `pdfs`, `texts`, `archives`, `binaries`, `unsupported`; для images/pdfs File пересоздаётся с восстановленным MIME (`new File([file], name, {type})`), чтобы цепочка ниже (validate/process/submit) видела тип. `unsupported` → видимая русская ошибка через `INotificationService` (`unsupportedAttachmentsMessage`), а не молчание.
- Не принимать пустой `File.type` за факт без прогона: реальный drag может дать и нормальный MIME — финальную проверку делает владелец на живом Finder-drag (HITL); synthetic-замер механизма не выдаём за живой жест.
- `react/**` исключён из `src/tsconfig.json`: модули, нужные юнит-раннеру (`test/browser`), кладутся в `browser/`, а не в react-слой; react-слой собирается только `npm run buildreact`, типы — `npm run react-typecheck` (baseline: 3 ошибки `process` в `vibeCustomCommandsService.ts` — чужие, не этого гейта).
- `accept` input держит и MIME, и расширения — иначе ОС-пикер отфильтрует файлы, у которых MIME пустой; повторный выбор того же файла держится на сбросе `e.target.value=''`.


---

## [архитектура] Схема доставки вложений чата к LLM

**Контекст:** Пользователь пожаловался, что прикрепил три изображения к запросу Claude Agent, но в отправленном сообщении виден только текст, а вложения отсутствуют. Нужно было понять, как вложения хранятся в чате и как уходят к модели, не внося правки.

**Суть:**
- `ChatMessage` хранит вложения в полях `images` и `pdfs` (`ChatImageAttachment[]` / `ChatPDFAttachment[]`).
- Изображения проходят через `convertToLLMMessageService`: каждое превращается в base64 content part и далее подаётся в `aiSdkAdapter`.
- PDF бинарно не передаётся модели: вместо этого используется `extractedText` (текстовая выжимка, полученная до отправки).
- Эта схема описывает внутренний путь вложений от UI чата к транспорту LLM.

**Применение:** При будущем разборе UI-бага проверять два независимых факта: (1) видимость вложений в отправленном сообщении в UI, (2) фактический payload, уходящий агенту. Чтение кода подтверждает только внутреннюю схему; оно **не доказывает доставку в конкретном внешнем Claude Agent** и **не объясняет наблюдаемый UI-симптом**. Причина пока не утверждается, автоматического воспроизведения нет.

---

## [контракт] Универсальные вложения: routing, main IPC, капы и безопасность (ATTACHMENTS-1029)

**Контекст:** прежний seam знал только `images`/`pdfs`, и всё прочее отбрасывалось — человек прикреплял `.log` или `.zip` и не видел ни вложения, ни ошибки. Закрытый allowlist ATTACHMENTS-1026 («MIME + расширение из таблицы») расширен: решение принимает **содержимое**, имя файла — только последняя подсказка.

**Routing (браузерный слой).** Три входа композера (drop, скрепка `<input type="file">`, paste) сходятся в один seam `routeAttachmentFiles` (`browser/attachmentFileRouting.ts`) — общий контракт для всех трёх, отдельного пути у скрепки больше нет. Порядок классификации детерминированный, без модели и без сети: сигнатуры архивов → сигнатуры бинарников → PDF → картинки (включая `RIFF…WEBP`, где расширению верить нельзя) → текст по содержимому → объявленный MIME → расширение. Ошибка не глотается: непонятный файл уходит в `unsupported` и показывается человеку.

**Текст.** Декодирование строгое (`common/chatFileAttachments.ts`): UTF-8 с `fatal: true` (обрезанный на границе символа хвост допускается только у капа) либо UTF-16LE по BOM; BOM снимается, переводы строк нормализуются, управляющие байты означают «не текст» — видимая ошибка (`error`), а не пустая строка. Файл без расширения, но с текстом внутри принимается; бинарник с расширением `.md` — нет.

**Капы** (числа — `common/chatFileAttachments.ts`):
- `ATTACHMENT_TEXT_READ_LIMIT_BYTES` = 512 КиБ: больше в промпт не влезет, читается начало файла.
- `ATTACHMENT_PROMPT_CHARS_PER_FILE` = 100 000 символов на файл.
- `ATTACHMENT_PROMPT_CHARS_PER_MESSAGE` = 200 000 символов на все вложения одного сообщения.
- Обрезка не молчит: флаг `truncated` плюс `warnings`/`error` в манифесте вложения.

**Архивы и main IPC.** Распаковки «в проект» нет вообще: архив остаётся архивом и осматривается только ради списка записей и текста членов. Контракт осмотра — `common/archiveInspector.ts`; исполнение — главный процесс (`zip`/`tar` открываются его кодом, `7z`/`rar` — системным `7z`/`7zz`). В промпт едет `entries` и текст текстовых членов; **сырые байты архива в промпт не попадают никогда**. Осмотр не удался (нет `7z`, контейнер битый, нет инспектора) — вложение **не отклоняется**: остаётся манифест с видимой причиной в `warnings`/`error`.

**Бинарники.** Известная сигнатура (MZ/ELF/Mach-O/WASM/SQLite…) даёт `kind: 'binary'`: манифест с именем, размером, форматом (`describeAttachmentFormat`) и причиной, почему содержимого нет. Сырых байтов в промпте нет и здесь.

**Безопасность осмотра архива:**
- **Traversal** — запись с `..` или абсолютным путём за пределы цели не разворачивается: отказ с видимой причиной, а не «пропустим тихо».
- **Symlink** — симлинк-записи не разворачиваются (через них архив пишет вне цели).
- **Bomb** — размеры ограничены капами осмотра: «маленький архив, разворачивающийся в гигабайты» упирается в кап, а не в диск.
- **PromptGuard** — текст файла и текст членов архива недоверенные: проходят `SanitizeFn` (PromptGuard) и получают рамку данных, инъекционные срабатывания видны (`isInjectionWarning`). Ничего из вложений не исполняется и не запускается.
- **Warnings видны** — нет `7z`, пропущена запись, достигнут кап: строки в манифесте вложения, а не тишина.

**Проверки.** Юнит-гейты на маршрутизацию — `test/browser/attachmentFileRouting.test.ts` (drop/скрепка/paste в один seam, текст без расширения, `.md` с MZ → `binaries`, неподдержанное → `unsupported`), плюс тесты разбора и капов рядом с `common/chatFileAttachments.ts` / `common/archiveInspector.ts`; прогон — штатным юнит-раннером репозитория (`./scripts/test.sh --grep attachment`, он же гоняет browser-тесты). **Живьём 29.11:** через скрепку `README.md` получил чип `138 B · md`, `archive.7z` — `204 B · 7z`, без тоста «неподдерживаемый тип» или «архив пуст». Реальный drag из Finder и вид вложений в отправленном сообщении остаются за человеком (ATTACHMENTS-1026 / ATTACHMENTS-1025).

---

## [грабли] Archive IPC: registration, `apply` и жизненный цикл акцессора

**Контекст:** первый живой запуск архива показал три скрытых дефекта, которых unit-контракт не ловит: `unknown service`, `Illegal state: service accessor is only valid during the invocation of its target method`, `archive empty`.

**Суть:**
- `electron-browser/archiveInspectorService.ts` обязан быть импортирован в `workbench.desktop.main.ts`: `registerSingleton` без entrypoint не выполняется, и весь React чат падает с `unknown service 'vibeArchiveInspectorService'`.
- `ILogService` захватывается при регистрации канала. `accessor.get(ILogService)` внутри IPC-обработчика уже поздно: accessor действителен только при вызове target method.
- Прямой `_channel.call('inspect', request)` теряет аргумент: `ProxyChannel.fromService` делает `target.apply(handler, args)`, поэтому вторым параметром нужен массив `[request]`. Иначе `inspect` получает `undefined`, а `bytesBase64.length` в main равен нулю.
- `await onFilesDrop(...)` обязан закончиться до `input.value = ''`: иначе очистка input обгоняет `File.arrayBuffer()`.

**Применение:** сервис IPC проверять живым сценарием, а не только `inspectArchive` напрямую: в main должен быть виден непустой `bytesBase64`, а не только `input=204` в browser. Диагностические логи `[DEBUG-archive]` после проверки удалены.

---

## [грабли] Вставка и ссылки чата: `vscode-file` рядом с картинкой и перекодирование внешнего адреса

**Контекст:** вставку в чат и клик по ссылке в ленте перевели на два чистых классификатора (`common/clipboardPasteRouting.ts`, `common/chatLinkRouting.ts`, 2026-11-29). По названиям типов буфера и по `href` поведение не угадывается — две ловушки видны только на разборе.

**Суть:**
- **Один буфер несёт и картинку, и `vscode-file` URI.** При копировании файла из дерева проекта, из другого окна или вместе со скриншотом Electron/Chromium кладёт в clipboard сразу несколько представлений: `image/png` в `types`, элемент с `kind: 'file'` и `text/uri-list` со строкой `vscode-file://vscode-app/…`. Решение «сначала посмотреть на `text/uri-list`» в этом случае превращает картинку в путь и теряет её; поэтому приоритет обратный и жёсткий: `fileCount > 0` → `attach-files`, и только буфер **без** файлов с `text/uri-list` → `attach-uri`. Решает `fileCount`, а не `types`: наличие `image/png` в списке типов ещё не значит, что пришёл `File`.
- **`URI.toString()` перекодирует `=` и `@`.** Внешний адрес, прогнанный через `URI.parse(...).toString()`, приезжает в браузер с `%3D` и `%40` в query — то есть по другому адресу, чем тот, что был в ссылке. Для внешнего URL нужен `toString` со `skipEncoding` (`URI.toString(true)`) либо исходная строка `href` как есть; перекодирование уместно только для файловых путей, где `URI.file` и нужен. `href` в `<a>` при этом не трогается: клик идёт через классификатор, а «копировать ссылку» отдаёт исходную строку.
- **`vscode-file://vscode-app/…` — это URL-форма абсолютного пути:** снять префикс, отрезать `?query`/`#fragment`, затем `decodeURIComponent` (битую последовательность отдавать как есть, а не терять путь). Абсолютный POSIX-путь, наоборот, не раскодируется: `%20` в имени файла — это буквальные символы `%20`. `//…` — сетевой путь, к рабочей папке не относится и файлом не считается.

**Применение:** правила про буфер и ссылки добавлять в `common/clipboardPasteRouting.ts` / `common/chatLinkRouting.ts`, а не в JSX-обработчики: эти модули общие для композера, поля ввода и модалки, и копия правила в компоненте с ними разойдётся. Клик по ссылке держать на классификаторе: возврат `window.open` на `file:`/`vscode-file:` — регрессия безопасности. Живой жест (копирование файла из проводника, вставка скриншота рядом с `uri-list`, ссылка с `=` в query) проверяется человеком: юнит-тест видит только переданные метаданные, а не то, что положила система.

---

## [контракт] Полный путь локального вложения

**Контекст:** модель получала `<attached_file name="desktop-dev.log">` без пути и начинала поиск по диску, хотя Electron знает исходное расположение файла.

**Суть:** `ChatFileAttachmentInput.sourcePath` переносится в `ChatFileAttachment.sourcePath`, а `buildAttachmentPromptBlocks` пишет его в экранированный XML-атрибут `path`. В `SidebarChat` путь получает существующий `getPathForFile` из `platform/dnd/browser/dnd.ts`; для `text/uri-list` используется `Map<File, string>`, потому что `File` создаётся вручную и `webUtils` уже не знает его источник.

**Применение:** путь нельзя восстанавливать по имени или рабочей папке. У скриншота и браузерного `File` его может не быть — тогда атрибут отсутствует. `File` нельзя пересоздавать после сбора `Map<File, string>`: ссылка на объект является ключом.

---

## [грабли] Отправленные универсальные вложения не рендерились

**Контекст:** файл доходил до модели и инструментов, но пользователь видел в ленте только текст вопроса.

**Суть:** `UserMessageComponent` учитывал только `images` и `pdfs`; `chatMessage.files` сохранялся, но не попадал в JSX. Признак `hasAttachments` также игнорировал универсальные файлы.

**Применение:** для отображения используется тот же `FileAttachmentList`, что в композере. Его `onRemove` опционален: в композере удаление есть, в отправленной истории карточка read-only. Проверять нужно именно отправленное сообщение: наличие чипа до отправки и работа инструментов не доказывают рендер в истории.

---

## [грабли] ANSI-журнал — текст, а не управляющий бинарник

**Контекст:** `desktop-dev.log` был корректным UTF-8, но вложение получало ошибку «в содержимом управляющие байты», а обычный `read_file` читал его успешно.

**Суть:** Cargo и другие терминальные команды пишут `ESC [ … m` для цвета и `ESC ] … BEL` для заголовка окна. Проверка `DISALLOWED_CONTROLS` видела `ESC` и отклоняла весь журнал. Теперь `stripAnsiEscapeSequences` в `common/chatFileAttachments.ts` удаляет CSI/OSC-последовательности после строгого декодирования, а затем проверка отклоняет оставшиеся управляющие байты.

**Применение:** очистка нужна в обоих местах: `looksLikeText` для маршрутизации и `readAttachmentText` для фактического содержимого. Снимать все управляющие байты нельзя: ANSI-команды известны и безопасно удаляются целиком, неизвестные управляющие символы остаются признаком бинарника.

## [архитектура] Картинки из `mcp_tool_result` в чате и превью (23.12.2026)

**Контекст:** разбор DIGEST-1201 (12-20). Типы изображений в `common/mcpServiceTypes.ts:282-286` уже были, но перенос в diff и превью не работал, а `electron-main/mcpChannel.ts` бросал на `returnValue.type === 'image'`.

**Суть:** в `common/mcpServiceTypes.ts` экспортированы `ResponseImageTypes` и `ImageData`, `ToolMessage` получил `images?: ChatImageAttachment[]`. `electron-main/mcpChannel.ts` разбирает ветку `returnValue.type === 'image'` (проверка `isError` и MIME, `callResult` сохранён). `common/mcpImageResult.ts` переводит base64 в `ChatImageAttachment` с размерами PNG, JPEG, GIF, WebP, SVG; bmp, tiff и ico дают `undefined` и остаются текстовым placeholder. `chatThreadService._runToolCall` кладёт картинку в success-сообщение, `mcpService.stringifyResult` — `[Изображение: ...]`. `GenericToolWrapper` (в `react/src` и `react/src2`) показывает `ImageMessageRenderer` (сетка и лайтбокс), сообщение открыто сразу. `mcpChannel` по-прежнему разбирает только `content[0]`, несколько картинок в результате типами не предусмотрены. Тесты: `test/common/mcpImageResult.test.ts`, `test/common/chatThreadSerialization.test.ts`.

**Применение:** новые MIME для превью добавлять в `mcpImageResult.ts` и `ChatImageAttachment`; неподдержанные типы не ломают результат, а остаются текстом.
