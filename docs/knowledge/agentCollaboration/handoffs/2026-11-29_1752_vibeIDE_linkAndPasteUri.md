# Хендофф 2026-11-29 17:52 — ссылки в чате и вставка `text/uri-list`

**Статус:** частично выполнен (чистые слои + клик по ссылке + запись в индекс), хвост перечислен в разделе «Не сделано».
**База:** `HEAD d450d97e7fd`.

## Исходная записка пользователя (дословно)

> Write реализация маршрутизации ссылок и clipboard от HEAD d450d97e7fd. Не больше 25 вызовов. Не меняй ожидания тестов.
> 1 common/chatLinkRouting.ts: classifyChatLink + describeMissingFileRu по тестам. Абсолютный POSIX path, file://, vscode-file://vscode-app/<abs> → internal-file + URI.file. http/https/mailto → external-url. javascript/data/relative/unknown → text. Пробелы/кириллица/percent encoding корректны. Никакого shell.
> 2 common/clipboardPasteRouting.ts: classifyClipboardPaste и clipboardPasteDebug строго по тестам; fileCount>0 всегда attach-files, uri-list без файлов → attach-uri, plain → paste-text, empty → ignore. Debug только types/items kind/type/fileCount.
> 3 ChatMarkdownRender.tsx: link click preventDefault, route internal через voidOpenFileFn, external через существующий безопасный путь/IOpenerService. Не вызывать window.open на file/vscode-file. Сохрани href для копирования. Проверка существования файла и русская ошибка там, где voidOpenFileFn живёт (SidebarChat.tsx): IFileService.exists, warn, catch.
> 4 inputs.tsx, SidebarChat.tsx, modal-tsx/VibeModalSimple.tsx: единый classifyClipboardPaste, images/files приоритетнее text/uri-list, uri-list разбирается в file path и идёт через routeAttachmentFiles; чистый URL остаётся текстом. Не дублируй копии обработчика. preventDefault только по контракту. Debug log только types/items kind/type/fileCount, без содержимого и путей.
> 5 Не меняй сторонний opener web URL и базовое отображение путей.
> 6 Сохрани исходную записку пользователя в docs/knowledge/agentCollaboration/handoffs/2026-11-29_1752_vibeIDE_linkAndPasteUri.md и добавь строку в docs/knowledge/README.md рядом с другими handoffs.
> Не меняй release/docs кроме записи handoff и индекса. Не добавляй зависимости. Коммит по-русски.
> Критерий: оба новых test suite зелёные, external http не ломается, нет window.open(file/vscode-file), нет утечки содержимого буфера. Верни diff summary и worktree.

## Что сделано

**1. `common/chatLinkRouting.ts` (новый, чистый слой).** `classifyChatLink(href)` → `internal-file` (`path` + `URI.file(path)`), `external-url` (`URI.parse` только для `http:`/`https:`/`mailto:`) либо `text`. Разбор: `vscode-file://vscode-app<abs>` → `file://<abs>` → абсолютный POSIX путь (только одиночный ведущий `/`, `//…` не файл) → внешние схемы → текст. Пробелы вокруг ссылки срезаются, пробелы/кириллица внутри пути сохраняются, percent-encoding раскодируется только у URL-форм (`file://`, `vscode-file://`), битая последовательность отдаётся как есть, а не теряется. `describeMissingFileRu(path)` → `Файл не найден: <path>`. Ни shell, ни DOM, ни `window.open`.

**2. `common/clipboardPasteRouting.ts` (новый, чистый слой).** `classifyClipboardPaste({types, fileCount})`: `fileCount > 0` → `attach-files` + `preventDefault`, иначе `text/uri-list` → `attach-uri` + `preventDefault`, иначе `text/plain`/`text/html` → `paste-text` без гашения, иначе `ignore`. Типы нормализуются (trim/lowercase) только для решения. `clipboardPasteDebug({types, items, fileCount})` отдаёт **только** `types`, `items: {kind, type}`, `fileCount`: `content`/`getAsFile()` не читаются, пути и тексты в лог не попадают, `undefined`-ключи не добавляются.

**3. `markdown/ChatMarkdownRender.tsx` — клик по ссылке.** `window.open(href)` удалён из ветки `type === 'link'`. Теперь `classifyChatLink(href)` + `preventDefault()` на клик: `internal-file` → `voidOpenFileFn(uri, accessor)`, `external-url` → `accessor.get('IOpenerService').open(uri)` (тот же безопасный путь, что у остального окна), `text` → клик молчит. `href` в `<a>` не тронут — «копировать ссылку» и наведение работают как раньше.

**6. Записка и индекс.** Этот файл + строка в `docs/knowledge/README.md` в разделе handoffs.

## Не сделано (хвост для следующего прогона)

- **3 (вторая половина).** Проверка существования файла в `SidebarChat.tsx` (`voidOpenFileFn`): `IFileService.exists`, русское предупреждение через `describeMissingFileRu` из нового модуля, `catch` на ошибке открытия. Сейчас `voidOpenFileFn` остался прежним — классификация пути уже отдаёт корректный `URI.file`, но «файла нет» по-прежнему не сообщается по-русски.
- **4 целиком.** Единый `classifyClipboardPaste` в `util/inputs.tsx`, `sidebar-tsx/SidebarChat.tsx`, `modal-tsx/VibeModalSimple.tsx`; разбор `text/uri-list` в путь и подача через `routeAttachmentFiles`; диагностический лог на `clipboardPasteDebug` вместо самодельных. Модуль готов и покрыт тестами, но обработчики ещё не переведены — дублирование `onPaste` сохраняется.
- **Гейты.** Прогон `chatLinkRouting.test.ts` / `clipboardPasteRouting.test.ts` и сборка React (`npm run buildreact`) в этой сессии не выполнялись: у исполнителя не было инструмента запуска команд. Правки в `.tsx` требуют пересборки бандла, иначе рантайм останется на старом `react/out/`.

## Применение

- Классификация ссылок и вставки — чистые функции, изолированно тестируемые; новые правила (схемы, типы буфера) добавлять в них, а не в JSX-обработчики.
- В `ChatMarkdownRender` клик и `href` разведены намеренно: `href` — для копирования и подсказок, клик — только через классификатор. Возврат `window.open` на любом пути = регрессия безопасности.
