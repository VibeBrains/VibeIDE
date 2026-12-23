# Совет моделей: таблица ориентиров

← [Knowledge Index](../README.md)

Таблица ориентиров совета моделей: общий сид набора, генератор и встроенный файл сборки.

---

## [архитектура] Сид `testVectors/modelCouncil.json` → `gen:model-council` → встроенный файл (23.12.2026)

**Контекст:** разбор DIGEST-1201 (12-13…12-17). До этого `common/modelCouncil.ts` (128 строк) держал только промпты и фолдинг, ни чисел, ни Vals и tbench в коде и наборе не было.

**Суть:**
- Источник таблицы — `.vibe-defaults/testVectors/modelCouncil.json` (рядом с `testVectors/modelRoutes.json`). В `products.json` у него `"products": []`, поэтому в проекты он не засевается. В сборку таблица встраивается генератором `scripts/gen-model-council.ts` в `common/modelCouncilData.generated.ts`; команда — `npm run gen:model-council` (`package.json`), свежесть сверяет `scripts/vibe-generated-fresh.ts`, сид со сборкой — тест `test/node/modelCouncilFromSet.test.ts`. Генератор добавлен в git (6d09cdb8ffa).
- Почему встроен, а не засевается: это общий ориентир для промптов, а не пользовательский конфиг; встроенный файл не зависит от того, применял ли пользователь набор `.vibe-defaults`.
- Таблица подключена к промптам советника, сводящей модели и шага-ломателя, а также к отчёту `formatCouncilResult` (`common/modelCouncil.ts`, `common/modelCouncilOrientations.ts`, `common/prompt/tools/model_council.ts`, `browser/vibeModelCouncilService.ts`, `common/vibeAgentBehaviorConfiguration.ts`, `common/toolsServiceTypes.ts`).
- В тексте таблицы есть предупреждение «Не верить одному бенчу» и разброс M4 58.54 против подтверждённых 44.95. Ориентиры: tbench.ai TB 4.1 — Astra 68.2 ± 2.1 (#2), DeepSeek 1214 57.0 ± 3.6 (#14); Vals TB 4.0 — Astra 68.69 (#1), M4 44.95 (#36); Vals TB 4.1 — Astra 71.72 (#1), Fable 5.2 66.16 (#2), Kimi K3.1 Pro 64.14 (#5), Claude Opus 5.5 62.12 (#8), M4 44.95 (#30), DeepSeek 1017 30.30 (#27→#28); M4 58.54 — страница модели Vals от 03.12, не подтверждена 15.12; DeepSeek 1214 у вендора 61.1 (+4.1 п.п. к 57.0). Вывод сводки 17.12 — пересмотреть класс дешёвого исполнителя.
- Правило-ломатель — `.vibe-defaults/rules/adversarial-verification.mdc` (схема «предложение → ломатель → механический верификатор», Lean 4, Proof Finder). Отдельный шаг совета — `councilChallengePrompt`, поле `challenge` в `CouncilResult`, настройка `vibeide.council.breaker`; тесты `test/common/modelCouncil.test.ts`, `test/node/modelCouncilFromSet.test.ts`.

**Применение:** менять цифры — в `.vibe-defaults/testVectors/modelCouncil.json`, затем `npm run gen:model-council`; генератор держать в git, иначе сборка разойдётся с сидом.
