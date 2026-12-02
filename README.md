# FableShot

Дневник лучника. Быстрый ввод на рубеже и разбор прогресса после тренировки.

- [Веб-версия](https://ovepfunkep.github.io/FableShot/) и [Android APK](https://github.com/ovepfunkep/FableShot/releases/latest) выпускаются из общего клиента React и TypeScript в [web/](web/README.md). Android использует Capacitor.
- [Концепция продукта](docs/product.md), [статус и очередь](docs/work-queue.md), [дорожная карта](PRODUCT_ROADMAP.md) и [оглавление спецификаций](docs/README.md).
- [Инструкции для работы в репозитории](AGENTS.md).

## Локальная разработка

Нужны Node.js 24 и npm. Выполни команды из каталога `web/`.

```powershell
npm ci
npm run dev
```

Для проверок используются `npm test`, `npm run build` и `npm run test:ui`. Инструкции для сборки основного APK находятся в [документации веб-клиента](web/README.md). Исторический Kotlin-клиент и его скрипты вынесены из рабочей копии в архив. Импорт прежних архивов поддерживает текущий TypeScript-клиент.

Личные дневники, резервные копии, экспорты и ключи хранятся вне Git. [Проверочные данные](docs/fixtures/README.md) синтетические.
