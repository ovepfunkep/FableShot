# Vision Score06 Beta в Android

С версии 0.30.44 основной APK `app.fableshot.android.react` включает нативный Score06. Камера по умолчанию выключена. Прежний выбор пользователя сохраняется. В настройках тренировки её можно включить через «Камера мишени». Обычный ввод остаётся доступным.

## Границы

- Один зафиксированный ориентированный BGR-кадр и локальный PNG для проверки. Размеры, поворот, обрезка и перевод центров пикселей в координаты границ проходят через штатный Cam05Raster. ПО телефона не требует Python.
- Профиль `wa-indoor-outer-v1`, цветной лист 400 мм. При несовместимых условиях остаётся ручной ввод. Параметры работы с печатью фиксированы. Измерения эксперимента относятся к круглой отметке 6 мм. Для расчёта очков в приложении используется заданный в серии диаметр. Качество предложений при других диаметрах не проверено.
- Локальный `score06.cpp` по умолчанию выполняет `single.py --shafts`. На одном кадре проверяет печать, ищет границы древков и их концы, разделяет пересечения и уточняет положение соседних линий. При отсутствии видимых древков возвращает пустой список без перехода к пробоинам. В опубликованной 0.30.47 остаются «Кольца». Их путь в исходниках доступен через `Mode::Rings` для сравнений.
- Для частично перекрытого конца базовый допуск 5 мм, для уверенного 3,5 мм. Поправка по локальной печати может добавить до 4 мм. Во всех слоях допустимый максимум равен 9 мм.
- JNI передаёт `H`, `proposals` и `pending` в миллиметрах, X вправо и Y вниз. Java делит координаты на 200. В WebView поступает одно наблюдение `score06-paper/1` с пустыми `candidates` и `tracks`. В нём сохраняются `registration`, `balanced`, `damageAdjusted`, а также параллельные списки `details` и `pendingDetails`. Оценка `score` и границы `range` в них относятся к 6 мм. Для серии пересчитываем границы с её диаметром и локальным `uncertaintyMm`. Старые ответы без деталей сохраняют свой диапазон или допуск 5 мм.
- Однозначные точки попадают в черновик. `positionUncertain` требует проверки места даже при одном балле. Разные границы требуют выбора или правки точки. При скрытых очках остаётся правка без подсказки балла. `nearby` входит в основные отметки. Резервные точки не создают попаданий. Сохранение серии требует отдельного действия.
- `registration_failed` приходит без матрицы и точек. `check_manually` допускает правку по зарегистрированному снимку. Пустая выдача не создаёт промах. Диагностика по согласию сохраняет исходный PNG и данные анализа. Галерея по своей настройке получает JPEG при записи серии. Отмена пересъёмки сохраняет правки, завершённый новый снимок заменяет черновик.
- Отмена проверяется между стадиями и партиями измерений. Уже начатый вызов ядра регистрации или OpenCV может завершиться до следующей проверки. Поздний результат отменённого сеанса должен отбрасываться.

## Входы для полной проверки

1. Полная текущая папка `web`, включая `src/target.ts`, `conditions.ts`, `persistence.ts`, `practice.ts`, `training-time.ts`, React-компоненты, `public`, `index.html`, `tsconfig.json`, `vite.config.mjs`, `capacitor.config.json`, lockfile, скрипты offline и тестов. Нужны Node 24+, npm, локальные зависимости из lockfile и браузер Playwright.
2. Из `web/native/android` нужны также `MainActivity.java`, `VisionCameraView.java`, `DocumentExportPlugin.java`, `PracticeTimerSoundPlugin.java`, `LocalRoomProbe.java`, `LocalRoomProbePlugin.java`, `LocalRoomSeriesStore.java`, `fableshot_icon.png`, тесты `VisionFaceEngineTest.java` и `VisionCameraViewTest.java`.
3. Заголовки того же `vision-lab/ports/cam05-core` из `src` и `include`, включая `input.hpp`, `preprocess.hpp`, `cam05_core_v1.h` и их зависимости. Нужен собранный с OpenCV архив PIC `libcam05_core.a` для arm64-v8a с доступными функциями регистрации. Совместимость с внутренним C++ API нужно проверить при линковке. Одного публичного ABI 1 `libcam05_core.so` недостаточно.
4. JDK 21, Android SDK, та же ревизия NDK, CMake 3.22.1, Ninja, OpenCV Android 4.12.0 со статическими core и imgproc, локальные Gradle 8.14.3 и кэш зависимостей Capacitor 8.6.0 и CameraX 1.4.2. Настройки через `.tools/android-toolchain.json` или `ANDROID_HOME` и `GRADLE_USER_HOME`. Задать отдельные TEMP и XDG_CACHE_HOME для сборки.
5. Для основного APK используйте `-Release -Score06Beta`. Совместное использование с `-Cam05CoreLibrary` или фикстурами запрещено. В CI применяется `-UnsignedRelease` с отдельной защищённой подписью. Для локальной подписи нужны существующий ключ и переменная окружения `FABLESHOT_ANDROID_SIGNING_PASSWORD`. Значения секретов в команду не вставлять. Для Drive задайте также `VITE_FABLESHOT_GOOGLE_CLIENT_ID`. Для Release требуется локальный `.tools/android-toolchain.json`. Каталог NDK для Bridge должен находиться вне корня состояния Bridge и зарегистрированных проектов.

## Проверки до использования

- Из корня выполнить `node --test vision-lab/experiments/score06/mobile.test.mjs` со штатным модулем мишени. Проверить Web typecheck, unit, сборку, Playwright, режим скрытых очков и сохранение правок после пересъёмки.
- Для сверки реальных и синтетических кадров используйте [стенд паритета](../../ports/score06/PARITY.md). Прежний `compare-mobile.py` сравнивает обычный режим без `--rings`.
- Проверить APK, JNI и `Cam05MobileTest`, поворот и crop, отмену при обработке и уходе в фон, освобождение PNG, время и пиковую память на ARM64. Сверка на реальных фотографиях остаётся отдельной локальной проверкой владельца. Синтетические проверки не подтверждают её результаты.

## Сборка ARM64 на Windows

Для статического архива использованы NDK 30.0.16248370, CMake 3.31.8 и Ninja. Для JNI нужен также SDK CMake 3.22.1. При кириллице в пути создайте свежую короткую рабочую папку ASCII под TEMP. Перенесите туда CMakeLists.txt, include, src и kernels из cam05-core одной ревизии. Задайте переменные PowerShell $core (каталог копии), $arm (свежий каталог сборки), $ndk (корень установленной ревизии SDK NDK), $cvAndroid (sdk/native/jni), $cmake и $ninja (пути к программам). Укажите XDG_CACHE_HOME на короткий путь ASCII вне очищаемых временных папок.

```powershell
& $cmake -G Ninja -S $core -B $arm "-DCMAKE_MAKE_PROGRAM=$ninja" `
  "-DCMAKE_TOOLCHAIN_FILE=$ndk/build/cmake/android.toolchain.cmake" `
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-24 -DANDROID_STL=c++_shared `
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DCAM05_WITH_OPENCV=ON "-DOpenCV_DIR=$cvAndroid"
if ($LASTEXITCODE) { throw 'CMake configure failed' }
& $cmake --build $arm --parallel 4
if ($LASTEXITCODE) { throw 'Core build failed' }
./web/scripts/build-android.ps1 -Release -Score06Beta -Cam05NdkVersion 30.0.16248370 `
  -Score06RegistrationLibrary "$arm/libcam05_core.a" -Score06OpenCvDir $cvAndroid `
  -GoogleDriveBackup -FirebaseConfig $firebaseConfig -Keystore $keystore
```

PIC включён в CMake ядра. При неполном общем кэше можно добавить `-Score06MavenRepo <локальный-каталог-Maven>`. В использованном репозитории есть CameraX 1.4.2 с зависимостями и полный androidx.lifecycle:lifecycle-livedata:2.6.2 (pom, module, aar). Берите файлы из проверенных кэшей Gradle, сохраняя структуру group/path/artifact/version/filename. Не смешивайте индексы metadata разных кэшей. Для Bridge держите отдельный экземпляр NDK. Gradle может создавать жёсткие ссылки на libc++_shared.so, которые проверка комплекта отклоняет.

Скрипт сохраняет подписанный APK в `artifacts/FableShot-android-<versionCode>.apk`. Проверить пакет, совпадение сертификата с прошлым выпуском, выравнивание на 16 КБ, ARM64 JNI и libc++_shared.so, отсутствие отдельных библиотек CAM-05 и OpenCV. Параметр `-VisionPilot` оставлен только для изолированных debug-тестов.

На ARM64 без сети выполнить Cam05MobileTest. Убедиться, что score06BlankUsesThreeAttemptsAndRequiresManualEntry выполнен без пропуска. Проверить пересъёмку, сохранность правок и ручной ввод для остальных профилей. До подтверждения подсказки не дают очков, пустой ответ не создаёт промах. Проверить отмену, фон, очистку PNG и ресурсы по списку выше. Фото остаются локально.
