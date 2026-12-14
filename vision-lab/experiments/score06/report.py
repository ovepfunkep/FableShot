"""Private, network-free score review. No annotation or report is an inference input."""
import json
from math import cos, dist, pi, sin
from pathlib import Path
from statistics import median

import numpy as np

from audit import annotations, baseline, calculate, summarize
from augment import VIEWS
from capture import OUT, digest, read, reference, require, save
from score import project, scored

SRC = Path(__file__).parent
GATES = ('5', '10', '15')
VIEW_LABELS = ('Отражение', 'Поворот 180°', 'Затемнение', 'Осветление',
               'Масштаб 75%', 'Поворот −8°', 'Поворот +8°', 'Локальный контраст')
LABELS = {
    'base': ('CAM-05', 'Свежий запуск исходной сборки. Только обычные предложения с координатой.'),
    'archive': ('Глобальный выбор · архив', 'Повторная оценка сохранённых предложений. Полное время недоступно.'),
    'core': ('Печать · проверка центра', 'Нормализация яркости по кольцам, проверка видимости и контраста. Медианный центр должен оставаться тёмным при строгом пороге. Счёт требует подтверждения.'),
    'tone': ('Печать · коррекция яркости', 'Тон выровнен по тёмной и белой краске. После объединения центр не проверяется повторно.'),
    'focused': ('Печать · проверка фокуса', 'Убраны размытые участки по разбросу лапласиана. Исходная яркость снимка.'),
    'separate': ('Соседние пятна', 'При частичном перекрытии учитываются устойчивые различия цвета двух соседних пятен.'),
    'stable': ('Устойчивость и резкость', 'Одновременно требуются читаемые дуги, повторяемость и контраст края.'),
    'sharp': ('Резкость края', 'Один порог видимости и сильная локальная граница.'),
    'repeat': ('Повторяемость', 'Одно и то же место при нескольких порогах видимости. Без проверки резкости.'),
    'color': ('Цвет печати', 'Близость к типичному цвету кольца вместо относительной яркости.'),
    'strong': ('Видимость печати', 'Оцениваем непрерывно читаемую часть бумаги вокруг тёмного участка на четырёх расстояниях.'),
    'compact': ('Компактные пятна', 'Отдельные небольшие нарушения печати. Давность по одному кадру неизвестна.'),
    'small': ('Малые окрестности', 'Контекст 5–14 мм вместо 7–19 мм.'),
    'union': ('Обе окрестности', 'К основному результату добавлены удалённые от него точки меньшего масштаба.'),
    'majority': ('Большинство расчётов', 'Согласие хотя бы пяти из девяти обработок этой фотографии. Подсказка одного расчёта может получить независимую поддержку.'),
    'supported': ('Три голоса', 'Минимум три расчёта, среди них хотя бы одна обычная отметка.'),
    'hints': ('CAM-05 с подсказками', 'Контроль и предварительные отметки с координатами вместе.'),
    'pending': ('Печать с подсказками', 'Все предварительные места показаны вместе с автоматическими. Слабые предложения хранятся отдельно, их нельзя автоматически заносить в дневник.'),
}
for v, title in zip(VIEWS, VIEW_LABELS, strict=True):
    LABELS[v] = ('CAM-05 · ' + title, 'Обычные результаты одного преобразования. Координаты возвращены на исходный снимок, балл пересчитан в общей геометрии.')


def outline(h):
    inv = np.linalg.inv(np.array(h).reshape(3, 3))
    return [[project(inv, [r * cos(a*pi/90), r * sin(a*pi/90)]) for a in range(181)]
            for r in (.2, .4, .6, .8, 1.)]


def explain(t, row, matched):
    if matched:
        return 'После проверки центра есть уникальная пара.'
    near = sorted((p for p in row['layers'][0] if dist(t['xy'], p['xy']) <= 10),
                  key=lambda p: dist(t['xy'], p['xy']))
    if not near:
        return 'Нет отдельного максимума видимости в 10 мм на основном пороге.'
    m = near[0]
    if m['area'] < 120:
        return 'Рядом только небольшой изолированный дефект.'
    if m['quality'] < .60:
        value = format(m['quality'], '.2f').replace('.', ',')
        return f"Слабая поддержка печати ({value} при пороге 0,60)."
    if not any(dist(t['xy'], p['xy']) <= 10 for p in row['stable']):
        return 'Рядом есть максимум, но не подтверждены устойчивость, читаемость или резкость.'
    if not any(dist(t['xy'], p['xy']) <= 10 for p in row['focused']):
        return 'Недостаточная локальная детализация.'
    return 'После проверки центра и назначения отдельной пары нет.'


def combine():
    frames = baseline()
    notes = OUT / 'observations.json'
    comments = read(notes) if notes.exists() else [''] * len(frames)
    paper = read(OUT / 'paper.json')
    votes = read(OUT / 'consensus.json')
    stable = read(OUT / 'stable.json')
    native = read(OUT / 'benchmark.json')
    tone = read(OUT / 'exposure.json')['base']
    runs = read(OUT / 'benchmark-tone.json')
    scales = read(OUT / 'scale.json')
    for f, note, p, v, s, fast, a, series, scale in zip(
            frames, comments, paper, votes, stable, native, tone, runs, scales, strict=True):
        f['note'] = note
        f['rings'] = outline(f['H'])
        reg = f['native']['registration']
        n = f['frame']
        final = series[0]
        layer = a['stages']
        best_ms = median(row['ms'] for row in series)

        def put(name, points, ms):
            f['results'][name] = calculate(points, f['truth'], ms)

        put('core', final['proposals'], best_ms)
        put('pending', final['proposals'] + final['pending'], best_ms)
        put('tone', a['pred'], a['ms'])
        put('focused', s['focused'], median(run['ms'] for run in fast))
        for key in ('repeat', 'sharp', 'separate', 'stable', 'color'):
            timing = dict(color='colorMS', sharp='singleMS').get(key, 'ms')
            put(key, s[key], s[timing] + reg)
        for key in ('compact', 'strong'):
            put(key, p[key], p['ms'] + reg)
        for key in ('majority', 'supported'):
            put(key, v[key], v['ms'])
        put('small', scale['small'], scale['ms'])
        put('union', scale['union'], scale['ms'] + final['ms'])
        for key in VIEWS:
            run = read(OUT / f'runs/{key}/{n}.json')
            points = [q for q in scored(run['raw'], f['H'], run['inverse']) if q['direct']]
            put(key, points, run['prepareMS'] + run['wallMS'])
        require(f['results'].keys() == LABELS.keys(), 'Variant mismatch')
        f['stages'].update({
            'Все расчёты одной фотографии': v['pool'],
            'Центры групп': v['groups'],
            'Небольшие дефекты бумаги': p['compact'],
            'Печать · строгий порог 50%': layer['layers'][1],
            'Печать · рабочий порог 60%': layer['layers'][0],
            'Печать · мягкий порог 70%': layer['layers'][2],
            'Проверка локального контраста': layer['details'],
            'Устойчивые места': layer['stable'],
            'До проверки центра': layer['focused'],
            'Оставлены для просмотра': final['pending'],
        })
        match = f['results']['core']['byGate']['10']
        for j, t in enumerate(f['truth']):
            t['diagnosis'] += ' Печать, 10 мм · ' + explain(t, layer, j not in match['fn'])
    summary = summarize(frames)
    methods = {k: dict(title=t, description=d, kind='review' if k in ('hints', 'pending') else 'auto')
               for k, (t, d) in LABELS.items()}
    return dict(frames=frames, variants=methods, best='core', summary=summary)


def export():
    data = combine()
    frames = data['frames']
    stress = read(OUT / 'exposure-metrics.json')
    plain = read(OUT / 'stress.json')
    data['stress'] = [dict(title=name, before=plain[k]['focused']['summary'], after=stress[k]['core'])
                      for k, name in zip(VIEWS, VIEW_LABELS, strict=True)]
    data['stress'].extend(read(OUT / 'additional-checks.json').values())
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(',', ':')).replace('<', '\\u003c')
    template = (SRC / 'viewer.html').read_text(encoding='utf8')
    require(template.count('__DATA__') == 1, 'Expected one report placeholder')
    (OUT / 'index.html').write_text(template.replace('__DATA__', payload), encoding='utf8')
    metrics = dict(variants=data['variants'], summary=data['summary'], stress=data['stress'],
                   frames=[dict(frame=f['frame'], geometry=f['geometry'],
                                results={k: {g: r['byGate'][g]['stats'] for g in GATES}
                                         for k, r in f['results'].items()}) for f in frames])
    save(OUT / 'metrics.json', metrics)
    times = read(OUT / 'benchmark-tone.json')
    source = annotations()
    review = dict(schema='score06/1', protocol='Independent single images, one-to-one pairing in mm',
                  referenceFiles=reference(), corrected=source['override'],
                  original=read(OUT / 'inputs.json'), summary=data['summary']['core'],
                  ambiguous=sum(p['scoreAmbiguous'] for runs in times for p in runs[0]['proposals']),
                  times={k: dict(median=float(np.median(v)), p95=float(np.percentile(v, 95)))
                         for k in ('ms', 'includingDecodeMS', 'wallRegistrationMS', 'paperMS')
                         for v in [[r[k] for batch in times for r in batch]]},
                  stress=data['stress'], frames=[])
    for f, runs in zip(frames, times, strict=True):
        review['frames'].append(dict(frame=f['frame'], note=f['note'], pending=len(runs[0]['pending']),
                                      geometry=f['geometry'], diagnosis=[t['diagnosis'] for t in f['truth']],
                                      comparisons={k:f['results'][k]['byGate']['10']
                                                   for k in ('base', 'archive', 'core')}))
    save(OUT / 'report.json', review)
    print(review['summary']['10'], review['times'])


if __name__ == '__main__':
    export()
