# Спецификации FableShot

Начни с нужного раздела. [Концепция](product.md) объясняет цель и сценарии лучника. [Рабочая очередь](work-queue.md) фиксирует состояние и проверки. [Дорожная карта](../PRODUCT_ROADMAP.md) хранит согласованные направления. [Правила работы с проектом](../AGENTS.md) помогают выбрать, что читать для конкретной задачи.

- **UX/UI:** [предпочтения Ивана](design/ivan-ux-ui.md), [дизайн-система](design/design-system.md), [темы](design/theme-system.md), [движение значений](design/value-updates.md).
- **Настройки:** [общие и локальные настройки, калибровка и совместимость](settings.md).
- **Тренировка:** [ввод](training.md), [экран тренировки](design/active-training.md), [раунды и серии](rounds.md), [избранные условия](training-presets.md), [номерные стрелы](numbered-arrows.md).
- **Статистика:** [аналитика](analytics.md), [показатели и отчёты](metrics-and-reports.md), [CG3/PG1](scoring-and-progress.md), [нормативы](sport-ranks.md), [постер тренировки](training-share-poster.md).
- **Профиль и техника:** [достижения](achievements.md), [каталог наград](brainstorm/11-achievements-and-rarities.md), [рекорды](personal-records.md), [памятки](technique.md), [таймер](practice-timer.md).
- **Данные:** [импорт](data-and-import.md), [MyTargets](architecture/mytargets-pipeline.md), [контракт хранения](architecture/data-contract.md), [исторические схемы Room](architecture/migrations.md), [архив](architecture/archive-format.md), [сброс](account-reset.md).
- **React, PWA и APK:** [сборка текущего клиента](../web/README.md), [история переноса Android](architecture/web-migration-plan.md), [архитектура и проверка на телефонах](architecture/iphone-pwa.md).
- **Группы и обучение:** [локальная комната](local-room.md), [групповой режим](group-session.md), [онбординг](onboarding.md), [экраны](screens.md).
- **Решения и исследования:** [принятые договорённости](decisions.md), [открытые вопросы](questions-for-ivan.md), [гипотезы и отложенные идеи](ideas-later/README.md).

Исторический Kotlin-клиент удалён из рабочей копии; его исходники, схемы Room и скрипты сохранены в локальном Git-архиве. Для актуального приложения используй `web/` и его тесты. [Архив документации](archive/README.md) и протоколы `verification/` исключены из обычного поиска через `.rgignore`. Они доступны по прямому пути для проверки конкретного выпуска. Принятые правила в `resolved/` и действующие каталоги идей остаются на своих местах.
