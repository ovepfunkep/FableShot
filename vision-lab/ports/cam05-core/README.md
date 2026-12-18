# CAM‑05 Native Core

[CAM05-V1.1-REAL-01 · пакетная диагностика ridge](RIDGE-REAL-01.md) — локальный replay распакованного экспорта, сравнение сборок, проверка выбора контактов и прозрачные SVG.

Порт вычислительного ядра CAM‑05 Reference 1.0.0. Автоматическая регистрация, направленный поиск осей, контакты и ridge находятся в `src/preprocess.cpp`. Сборка и результаты replay сохраняются в каталогах задачи под `TEMP` или `XDG_CACHE_HOME`.

В снимке совпали 26 доступных записей `SHA256SUMS`. Две отсутствующие записи относятся к `.gitattributes` и `.gitignore`. SHA‑256 самого манифеста — `4ba15e7e45125c18fe98f27222b02081a6220690025f437559c42fc75707d888`. Заголовок ABI скопирован байт в байт. У `strip`, `track` и `caps` снята Windows-декорация экспорта. Их тела сохранены.

## Кандидат для повторной сверки ridge

Исходный прогон владельца описан в [PARITY-2026-12-12.md](PARITY-2026-12-12.md). После него изменились отбор равных оценок caps и точность медианы Lab в original. Итоги прежнего прогона C/G относятся к прежнему коду. Проверка нового варианта с OpenCV и NumPy 2.2.6 остаётся открытой.

Обёртка Reference `native/fast.py` передаёт расчёт оценок C-ядру. Цикл выбора в `EFFECTIVE.txt` берёт `idx = np.where(value >= 0)[0]`, затем `idx[np.argsort(value[idx])[-16:]]`. Сортируются только допустимые float32 в порядке растра. Суффикс идёт по возрастанию, включая пакеты короче 16. Общая сортировка предложений по убыванию стабильна. Порядок равных соседей решает, кто первым пройдёт подавление. `argpartition` здесь не вызывается и не гарантирует порядок внутри выбранной части.

**Предлагаемый контракт порта.** Для 0–256 допустимых значений скалярная битоническая сеть сливает серии длины 1, 2, 4 и далее. Сначала сравнивает зеркальные позиции двух серий, затем половины с убывающим шагом. Пропущенные позиции в конце эквивалентны +∞. Обмен только при строгом превышении всё же позволяет равным элементам пересекаться за счёт дальних обменов. При 256 значениях максимум 4608 сравнений без второй копии оценок. Для более длинных пакетов сохранён прежний вторичный ключ по исходному индексу. Порядок порта одинаков на разных CPU при одинаковых входах. Это ограниченная модель наблюдаемого x64-порядка. NumPy не обещает воспроизводить перестановки равных ключей между сборками, версиями и вариантами SIMD. Расхождение в полном replay, в том числе за границей 256, остаётся ошибкой сверки. Для переносимой приёмки нужно согласовать явный порядок равенств и сохранить контрольные векторы для целевого окружения.

**Проверка в изолированной копии.** MSVC 19.44, /O2 /fp:strict /W4 /WX, Python 3.12.16 и NumPy 2.3.5, AVX2 и FMA3 без AVX‑512. Оба автономных тестовых бинарника прошли. Совпали выходы трёх C-ядер, а также все 34 малых пакета `--probe-order` и дополнительная серия со всеми размерами от 0 до 256. В alternating первый индекс 12, в cutoff второй 33, входят 27 и 33 вместо 39 и 41. При 257 чередующихся значениях пересечение 8/16. В отдельных процессах отключение любой из AVX2 и FMA3 меняло 12 на 6. На обоих коротких примерах с включёнными расширениями суффикс `argpartition` случайно совпал с `argsort`, при отключении отличался. Это наблюдение о выборе реализации сортировки, вычисление оценок не требует FMA.

На отдельной полосе высотой 7 строк обе C-реализации получили одинаковые биты 1500 оценок, допустимы 126. Первое отличие прежнего порядка в `top16[0]` — индекс 523 вместо 518, точки (23, 15) и (18, 15) с оценкой 170,25. Совпали 13/16 индексов. При подавлении внутри этого пакета осталась разница 5 px.

В дополнительном опыте `inspect` из EFFECTIVE получил готовые серый растр и карты для этой полосы, одну горизонтальную ось шириной 12 px. На тех же входах `kernel caps` и `kernel cap-order` совпали с расчётом Python и Reference C во всех 18 вызовах. С прежним порядком сначала расходится `caps#1.top16[0]` при совпадении состава 16/16, а первый принятый вариант меняется в пакете №2 с (62, 17) на (56, 17). Для исходного кадра с 897 и 902 px нужна отдельная проверка от изображения до ABI.

В `shafts03.native_contact_options` медиана норм Lab округляется в float32 до преобразования в Python float. Для векторов (32, 0, 0) и (32, 1, 0) это 32,0078125 против 32,00781059265137 при усреднении в double. После деления на 9 добавка к rank равна 2,11927626·10⁻⁷. Она согласуется с отчётом G. Фактические входы этой альтернативы здесь недоступны.

### Повтор у владельца

В x64 Developer PowerShell из корня проекта задайте `$py` для окружения Reference, `$cvHost` для имеющегося OpenCV 4.12.0 с DLL в PATH и пути `$captureTrace`, `$groupTrace` к проверенным трассам. Создайте `$work` и `$src` командами ниже, затем выполните блок [Повтор проверки MSVC](#повтор-проверки-msvc) для автономного replay и трёх DLL.

```powershell
$work = Join-Path $env:TEMP ('cam05-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$src = (Resolve-Path 'vision-lab/ports/cam05-core').Path
```

После блока MSVC выполните в той же сессии

```powershell
& $py -B "$src/tests/compare_c_kernels.py" $msvc --cap-order
& $py -B "$src/tests/compare_c_kernels.py" $msvc --probe-order
$b = Join-Path $work 'opencv-host'
cmake -S $src -B $b -G Ninja "-DOpenCV_DIR=$cvHost" -DCMAKE_BUILD_TYPE=Release -DCAM05_WITH_OPENCV=ON
cmake --build $b
ctest --test-dir $b -C Release --output-on-failure
$replay = Join-Path $b 'cam05_replay.exe'
$common = @('contacts','--reference',$ref,'--replay',$replay,'--reference-strip',"$msvc/strips.dll")
$synthetic = @('--reference-track',"$msvc/track_kernel.dll",'--reference-caps',"$msvc/contact_kernel.dll")
& $py -B "$src/tools/compare_replay.py" @common @synthetic --audit-caps --scratch "$work/audit"
& $py -B "$src/tools/compare_replay.py" @common @synthetic --scratch "$work/synthetic"
& $py -B "$src/tools/compare_replay.py" @common --trace $captureTrace --scratch "$work/capture"
& $py -B "$src/tools/compare_replay.py" @common --trace $groupTrace --scratch "$work/group"
```

`--audit-caps` запускает только синтетический ridge. Сначала на одних выходах Reference сравнивает текущий и прежний порядок, проверяет реконструкцию подавления по настоящему `inspect` и вызывает `reconcile` для обоих вариантов. Затем для packed и stride +29 без хвостового padding читает из `--cap-stages` серый растр, карту dark и `caps.bin`. Направление и flank проверяются с прежним порогом непрерывных полей, растры, точки, оценки и индексы побитово. Первое расхождение этапов и ABI выводится отдельно для обоих шагов строки. Любая такая ошибка даёт ненулевой код. В обычном ABI записи пакетов нет.

Для подтверждения нужны совпадение входов и оценок, воспроизведение прежнего 902 при замене только порядка и восстановление 897 с верхней границей 4 в новом replay. Контрольные C/G должны сохранить конечные поля из отчёта. Для проверки влияния CPU можно отдельно запустить `--probe-order` в новых процессах с `NPY_DISABLE_CPU_FEATURES=AVX2` и с `NPY_DISABLE_CPU_FEATURES=FMA3`. Этот режим разрешает другую версию NumPy и сообщает о несовпадениях. Приёмочный `--cap-order` требует 2.2.6.

## Результат ревью r7 до повторной сверки

1. **Контакт и очки.** Сохранено восстановление двух крайних точек ridge перед вызовом `core.score`. На синтетической границе кольца оно даёт `[9, 10]` вместо `[10, 10]` при счёте по одному радиусу. Уточнено вычисление расстояния до центра. На 18 000 пограничных векторах исходная сборка MSVC расходилась с `core.score` в 1 067 диапазонах, итоговая совпала во всех. Это проверка формулы с CPython 3.12.16 и доступным NumPy 2.3.5. В точном центре порт выдаёт конечный радиальный диапазон. В этой точке нормализация в Reference делит на нулевую норму. В ABI неопределённость ridge складывается из калибровки и смещения в плоскости бумаги на половину ширины по X кадра. Replay сверяет её с матрицей и неопределённостью Reference и сообщает о неоднозначной ширине трека.
2. **Парные кромки.** Сохранён расчёт смещения фланга во float32 до сложения с координатой float64. Синтетический пример меняет выбор строки 57 на 56. Умножение ширины на 0,65 перед округлением в проверке конца также выполняется во float32. Контрольная ширина 6,923077 px даёт 4 вместо 5.
3. **Caps.** Частичный отбор Astra снят. Порт сохраняет резервное упорядочивание по индексу при равенстве оценок, а пакет `cap-order` проверяет отбор после C-ядра. В 2.3.5 первая разница на синтетической чередующейся последовательности возникает в `inspect.alternating.top16[0]` (порт 8, NumPy 12). Отключение AVX2 меняет индекс на 6. На синтетической полосе шириной 16 px C-ядро выдало 288 допустимых оценок, и два отбора по 16 не пересеклись. Эти результаты показывают чувствительность состава и порядка, а проверка Reference требует NumPy 2.2.6. До неё паритет `inspect` на равных оценках открыт.

MSVC x64 19.44.35229, `cam05_tests`, `cam05_lifetime_tests`, три побитовых сравнения C-ядер, оба шага строки ABI и пять пакетов резервного порядка caps прошли. Сверка ABI на синтетических DTO проверила пять состояний ridge и два состояния original. Проверка `--cap-order` остановилась на версии NumPy. Без зарегистрированного SDK OpenCV 4.12.0 ветка OpenCV ожидает сборки. Попытка `registration` остановилась до `work#1` из-за отсутствия Python `cv2`. Первое расхождение полного конвейера ещё не установлено. Локальные прогоны `capture` и `group` остаются в процедуре приёмки.

## Граница готовности

- `cam05::core` — статическая библиотека C/C++17 с PIC. Строгий FP, без fast-math и FP contraction. C++ проверяет формы и смещения, выделяет `len` индексов, `len` merits и `4*len` scratch для track, ограничивает пакеты caps/strip и восстанавливает округление потока после C-вызовов.
- ABI 1 принимает packed и strided BGR8. Вход удерживает вызывающая сторона до возврата, UTF‑8 ответ принадлежит ядру до `cam05_release_reply`. Один активный запрос на handle, отмена адресная, время монотонное. Отказ автоматической регистрации возвращает `unregistered` с причиной из Reference. Принятая регистрация запускает `original` при наличии направленных осей, иначе `ridge`. В автономной сборке действует `checkpoint_opencv_disabled`.
- Регистрация полного upright BGR crop включает `seed_models`, `gather`, семипараметрический `fit`, `inspect` и выбор гипотезы. Внутренний результат содержит переходы work→paper, paper→work и original→paper. Для original→paper учтено соглашение о центрах пикселей. `fit` использует SVD OpenCV с явным порогом ранга `rcond=1e-5`. NumPy использует LAPACK, поэтому битовые различия в вещественных результатах проверяются отдельно от дискретных решений.
- `--directed-stages` после принятой регистрации запускает `tail_seeds`, `compact_collar`, `tail_spine`, `collar_seeds`, выбор направлений и `fit_seed_ray`. Сборка осей включает отсев печатных колец, бонус за видимый конец, подавление конкурирующих гипотез и распределение наблюдавшихся фрагментов. Последняя запись содержит выбранные оси до локализации контакта. Четыре blur-масштаба вычисляются последовательно в порядке выдачи effective Reference. Lab семплируется через remap байтового растра с `BORDER_REFLECT_101`. Отдельный fallback полос принимает вектор индексов с NumPy-адресацией.
- В `original` рабочий `object_contact` использует конечные отрезки исключительно принадлежащих соседним осям фрагментов. Далее `localize_native_contacts` проверяет окончания в исходных пикселях. `last_strip_break` уточняет ось по двум конечным кромкам и оценивает положение обрыва. Replay сохраняет причины отказа, рабочие коридоры, конкурирующие варианты и измеренные кромки. ABI выдаёт контакт в состоянии `hypothesis` после проверки коридора на плоскости мишени. Одно число очков выдаётся при одноэлементном диапазоне. Ось без подтверждённой гипотезы получает `unresolved` и пустые поля контакта и очков.
- В `ridge` пары LSD формируют исходные оси, soft-карты бумаги и C-ядра дают варианты треков и концов. Reconcile сохраняет `visible`, `visible_unassigned`, `crossing`, `bundle` и `uncertain`. Для `crossing` координата означает место скрытия, а `scoreBasis` равен `occlusion_location`. Неопределённость включает калибровку и измеренную полуширину в плоскости бумаги. У `bundle` и `uncertain` остаётся ось.

## OpenCV SDK для Windows x64

На компьютере с доступом к GitHub скачайте официальный SDK в каталог задачи. У самораспаковывающегося архива проверьте SHA‑256 по опубликованному digest релиза, если он доступен.

```powershell
$work = Join-Path $env:TEMP ('cam05-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$release = 'https://github.com/opencv/opencv/releases/download/4.12.0'
$sdkExe = Join-Path $work 'opencv-4.12.0-windows.exe'
Invoke-WebRequest "$release/opencv-4.12.0-windows.exe" -OutFile $sdkExe
Get-FileHash -Algorithm SHA256 $sdkExe
Start-Process -FilePath $sdkExe -ArgumentList "-y", ('-o"{0}"' -f $work) -WindowStyle Hidden -Wait
$cvHost = Join-Path $work 'opencv/build'
$dll = Get-ChildItem (Join-Path $cvHost 'x64') -Recurse -Filter 'opencv_world4120.dll' | Select-Object -First 1
$env:PATH = "$($dll.DirectoryName);$env:PATH"
```

## Host build

В PowerShell укажите пути к этому каталогу и уже установленным CMake, компилятору и OpenCV 4.12.0. `$cvHost` указывает на каталог с `OpenCVConfig.cmake`, `$py` на Python 3.12 со средой из `requirements.txt` Reference. Если сборка OpenCV динамическая, её каталог DLL должен быть доступен через PATH.

```powershell
$src = (Resolve-Path 'vision-lab/ports/cam05-core').Path
$b = Join-Path $work 'host'
cmake -S $src -B $b -A x64 "-DOpenCV_DIR=$cvHost" -DCAM05_WITH_OPENCV=ON -DCMAKE_BUILD_TYPE=Release
cmake --build $b --config Release
ctest --test-dir $b -C Release --output-on-failure
$replay = (Get-ChildItem $b -Recurse -Filter cam05_replay.exe | Select-Object -First 1).FullName
$ref = (Resolve-Path 'vision-lab/reference/cam05/1.0.0').Path
& $py -B "$src/tools/compare_replay.py" registration --reference $ref --replay $replay --scratch "$work/synthetic-registration"
```

Если SDK уже распакован, используйте его `build/OpenCVConfig.cmake` и создайте отдельный `$work` под `TEMP` для сборки. Для автономных тестов и сверки sample-пакетов при отсутствии OpenCV задайте `-DCAM05_WITH_OPENCV=OFF` в новом каталоге сборки и выполните команды до синтетической сверки регистрации. Аргумент `-A x64` предназначен для генератора Visual Studio. На Linux бинарник называется `cam05_replay`.

### Повтор проверки MSVC

Команды выполняются в x64 Developer PowerShell с `cl.exe` и `lib.exe`. `$py` — уже доступный Python 3 с ctypes. `$ref` — полный путь к Reference 1.0.0. Все выходы команд сохраняются в `$work`.

```powershell
$ref = (Resolve-Path 'vision-lab/reference/cam05/1.0.0').Path
$msvc = Join-Path $work 'msvc'
New-Item -ItemType Directory -Path $msvc | Out-Null
Push-Location $msvc
try {
    $flags = @('/nologo','/std:c++17','/W4','/WX','/EHsc','/fp:strict','/O2',"/I$src/include","/I$src/src")
    $objects = @('abi.obj','kernels.obj','numeric.obj','contact_kernel.obj','strips.obj','track_kernel.obj')
    $sources = @("$src/src/abi.cpp","$src/src/kernels.cpp","$src/src/numeric.cpp",
                 "$src/kernels/contact_kernel.c","$src/kernels/strips.c","$src/kernels/track_kernel.c")
    & cl @flags /c @sources
    if ($LASTEXITCODE) { throw 'CAM-05 compile' }
    & lib /nologo /OUT:cam05_core.lib @objects
    if ($LASTEXITCODE) { throw 'CAM-05 archive' }
    & cl @flags "$src/tests/tests.cpp" cam05_core.lib /Fe:cam05_tests.exe
    if ($LASTEXITCODE) { throw 'CAM-05 test link' }
    & .\cam05_tests.exe
    if ($LASTEXITCODE) { throw 'CAM-05 synthetic vectors' }
    & cl @flags "$src/tools/replay.cpp" cam05_core.lib /Fe:cam05_replay.exe
    if ($LASTEXITCODE) { throw 'CAM-05 replay link' }
    & cl @flags /DCAM05_WITH_OPENCV=1 "$src/src/abi.cpp" "$src/tests/lifetime.cpp" /Fe:cam05_lifetime_tests.exe
    if ($LASTEXITCODE) { throw 'CAM-05 lifetime test link' }
    & .\cam05_lifetime_tests.exe
    if ($LASTEXITCODE) { throw 'CAM-05 ABI lifetime' }
    foreach ($name in 'strips','track_kernel','contact_kernel') {
        & cl /nologo /W4 /WX /O2 /fp:strict /LD "$ref/native/$name.c" "/Fo:baseline-$name.obj" "/Fe:$name.dll"
        if ($LASTEXITCODE) { throw "Reference $name compile" }
    }
    & $py -B "$src/tests/compare_c_kernels.py" $msvc
    if ($LASTEXITCODE) { throw 'CAM-05 differential kernels' }
} finally {
    Pop-Location
}
```

## Сверка directed до контактов

После успешной сверки регистрации укажите DLL `$msvc/strips.dll`, собранную из неизменённого `Reference/native/strips.c` командой MSVC выше. Команда загружает её по указанному пути и сохраняет все артефакты под `$work`.

```powershell
$referenceStrip = Join-Path $msvc 'strips.dll'
& $py -B "$src/tools/compare_replay.py" directed --reference $ref --reference-strip $referenceStrip --replay $replay --scratch "$work/synthetic-directed"
& $py -B "$src/tools/compare_replay.py" directed --reference $ref --reference-strip $referenceStrip --replay $replay --scratch "$work/capture-directed" --trace $captureTrace
& $py -B "$src/tools/compare_replay.py" directed --reference $ref --reference-strip $referenceStrip --replay $replay --scratch "$work/group-directed" --trace $groupTrace
```

`directed` сначала сравнивает предобработку, регистрацию и статус ABI. Затем сверяет `directed.jsonl` по паре стадия/номер вызова и пути первого изменившегося поля. Сравнение проверяет порядок семян, лучей, осей и индексы принадлежности фрагментов. Координаты центров пиков и compact-семян проверяются точно. Непрерывные поля directed сообщают о первом побитовом различии и останавливают проверку при превышении `1e-8 + 1e-7 * abs(reference)`. Последняя стадия `directed_axes` сверяется с порядком и распределением фрагментов, полученными из `assign_fragments` Reference до расчёта контактов. Для локальных trace предыдущие стадии берутся из записанного `index.json`. Вывод показывает фактическое число вызовов `fit_seed_ray` и выбранных осей.

## Сверка контактов и ridge

Соберите DLL из исходников Reference командами MSVC выше и выполните synthetic replay. После него запустите тот же режим с локальными трассами владельца. Трассы и промежуточные растры хранятся под `$work`.

```powershell
$referenceStrip = Join-Path $msvc 'strips.dll'
$referenceCaps = Join-Path $msvc 'contact_kernel.dll'
$referenceTrack = Join-Path $msvc 'track_kernel.dll'
& $py -B "$src/tools/compare_replay.py" contacts --reference $ref --replay $replay --reference-strip $referenceStrip `
    --reference-caps $referenceCaps --reference-track $referenceTrack --scratch "$work/synthetic-contacts"
& $py -B "$src/tools/compare_replay.py" contacts --reference $ref --replay $replay --reference-strip $referenceStrip `
    --trace $captureTrace --scratch "$work/capture-contacts"
& $py -B "$src/tools/compare_replay.py" contacts --reference $ref --replay $replay --reference-strip $referenceStrip `
    --trace $groupTrace --scratch "$work/group-contacts"
```

`--contact-stages` расширяет `directed.jsonl` вызовами `object_contact`, `working_contacts`, `last_strip_break`, `localize_native_contacts` и, при переходе в ridge, `paired_axes`, `tracks`, `inspect`, `reconcile`. В ridge файлы `ridge-*.f64` и `ridge-*.f32` содержат карты для C-ядер. Режим `contacts` сверяет эти этапы и ответ ABI, включая порядок, статусы, коридоры, баллы и диапазоны.

## Owner-local replay

Используйте Python 3.12 со средой из `requirements.txt` и уже созданные verified trace каталоги `$captureTrace` и `$groupTrace`. Проверка файлов нужна по полному пакету Reference владельца.

```powershell
& $py -B "$ref/verify.py" --case capture --output $captureTrace
& $py -B "$ref/verify.py" --case group --output $groupTrace
& $py -B "$src/tools/compare_replay.py" kernels --replay $replay --scratch "$work/kernel-samples" $captureTrace $groupTrace
& $py -B "$src/tools/compare_replay.py" registration --reference $ref --replay $replay --scratch "$work/capture-registration" --trace $captureTrace
& $py -B "$src/tools/compare_replay.py" registration --reference $ref --replay $replay --scratch "$work/group-registration" --trace $groupTrace
```

`kernels` ищет каждый `*_sample` сначала в первом trace, затем во втором. Скрипт проверяет точные байты, длины и номер первого различающегося элемента. Команды `preprocess` и `registration` сравнивают `work#1`, `color_masks#1`, `transitions#1` и `boundary_samples#1` побитово для packed и strided BGR8, включая буфер без padding после последней строки.

`registration` читает `registration.jsonl` и сверяет порядок вызовов `seed_models`, `gather`, `fit`, `inspect`, `calibrate`, а затем ABI. Сравнение строгое для дискретных решений и выборки пикселей. Для непрерывных полей сверка сообщает о первом побитовом расхождении и останавливается при превышении `1e-9 + 1e-8 * abs(reference)`. С `--trace` скрипт использует записанные Reference стадии и получает `gather` и `inspect` повторным вызовом на том же BGR. Синтетическая команда проверяет одиночную мишень, пустой кадр и две конкурирующие мишени.

При прямой передаче BGR используйте `cam05_replay frame WIDTH HEIGHT STRIDE BGR_FILE --stages NEW_DIR`. Файл должен заканчиваться сразу после пикселей последней строки. CLI ограничен 64 МБ на файл. Все BGR и выходы `--stages` должны оставаться локально у владельца.

## Android arm64-v8a

Путь `$ndk` указывает на существующий NDK. Официальный [OpenCV 4.12.0 Android SDK](https://github.com/opencv/opencv/releases/download/4.12.0/opencv-4.12.0-android-sdk.zip) распаковывается под `$work`. Задайте `$cvAndroid = Join-Path $work 'OpenCV-android-sdk/sdk/native/jni'`, где лежит `OpenCVConfig.cmake`. Используйте уровень API и libc++ потребителя JNI. Ниже сборка для API 24 и `c++_shared`.

```powershell
$arm = Join-Path $work 'arm64'
cmake -S $src -B $arm -G Ninja "-DCMAKE_TOOLCHAIN_FILE=$ndk/build/cmake/android.toolchain.cmake" `
    -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-24 -DANDROID_STL=c++_shared `
    "-DOpenCV_DIR=$cvAndroid" -DCMAKE_BUILD_TYPE=Release
cmake --build $arm
```

В CMake JNI-потребителя библиотека подключается через `add_subdirectory` и `target_link_libraries(<jni-target> PRIVATE cam05::core)`. При динамической сборке OpenCV нужна его arm64 библиотека в составе приложения. Опубликовать только заголовок и архив ядра недостаточно для проверки полной цепочки OpenCV/NDK/JNI. Для пилота следует сохранить тестовый backend до получения функционального статуса ядра.

## Продолжение по HANDOFF

1. Выполнить сборку OpenCV 4.12.0 x64 и локальную сверку предобработки и регистрации. При расхождении записать первое поле, стадию и номер вызова.
2. В эталонной среде с NumPy 2.2.6 запустить `compare_c_kernels.py $msvc --cap-order`. При расхождении сравнить первые индексы и состав top‑16 до подавления, зафиксировав CPU dispatch. Затем сверить directed, original и ridge по командам выше. Проверить пороги, порядок, статусы, баллы, диапазоны и отсутствие лишних точек при перекрытиях.
3. Применять 0,25 px только для диагностики конечных координат после совпадения дискретных решений. Повторить на arm64 с тем же BGR. Скорость измерять после приёмки.
