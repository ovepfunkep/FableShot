"""Replay each distinct photograph locally and publish one offline score report."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory

import cv2 as cv

from capture import decode, read, require, save
from diary_benchmark import compare, summarize
from diary_positions import compare_positions
from metrics import evaluate, stats
from regression_inputs import LAB, MAX_REVIEW_MARKS, OUTPUT, collect, merge_import, reviewed_photos
from review_store import _lock, load_review
from score import grade, grading_radius, paper_mm
from score_expectations import compare_expectations, summarize_reviews
from single import BIN, load, recognize


MODES = ('rings', 'classic', 'shafts')
GATE_MM = 10


def local_evidence(path):
    if not path.is_file():
        return {}
    data = read(path)
    scores = data['owner_score_multiset']
    require(isinstance(scores, list) and scores and
            all(type(s) is int and 0 <= s <= 10 for s in scores), 'Некорректные оценки владельца')
    return {data['media_sha256']: scores}


def with_profile(point, diameter):
    """Apply the export's line-touch rule to the same position in both runs."""
    if diameter == 6:
        return point
    r = grading_radius(point)
    tolerance = point.get('uncertaintyMm', 5)
    bounds = [grade(r + tolerance, diameter/2), grade(max(0, r - tolerance), diameter/2)]
    return dict(point, score=grade(r, diameter/2), range=bounds, scoreAmbiguous=bounds[0] != bounds[1])


def _report_marks(raw_points, diameter, *, spot=False, target=None):
    from target_profile import grade_contact
    props = []
    for raw in raw_points:
        proposal = raw if 'code' in raw else (
            grade_contact(raw, target) if target and 'profileId' in target and 'xy' in raw else with_profile(raw, diameter))
        score = proposal['score']
        if spot and score < 6:
            # A narrower shaft may no longer touch the edge of a spot.
            # Keep it for review instead of reporting a nonexistent ring.
            continue
        bounds = proposal.get('range') if proposal.get('scoreAmbiguous', True) else None
        bounds = bounds if bounds is not None else [score, score]
        require(len(bounds) == 2 and 0 <= bounds[0] <= score <= bounds[1] <= 10,
                'Некорректный диапазон оценки')
        mark = dict(pt=proposal['pt'], score=score, range=list(bounds))
        for field in ('checkX', 'checkOutside', 'spot', 'code'):
            if field in proposal:
                mark[field] = proposal[field]
        if spot and bounds[0] < 6:
            mark['range'][0] = 6
            mark['positionUncertain'] = True
        if proposal.get('reason') in ('nearby', 'shaft'):
            mark['reason'] = proposal['reason']
        if proposal.get('positionUncertain'):
            mark['positionUncertain'] = True
        props.append(mark)
    return props


def _include_questions(result, required, optional):
    if result['matches'] >= len(required) or not any(lo != hi for lo, hi in result['ranges']):
        return
    possible = compare_expectations(result['scores'], required, optional, result['ranges'],
                                    allow_answers=True)
    if possible['matches'] > result['matches']:
        result['withQuestions'] = possible


def score_row(photo, labels, owner, manual, outputs, *, cached=False):
    """Apply references only after both passes have finished."""
    row = {k: v for k, v in photo.items() if k not in ('raw', 'case', 'diary', 'diaryPoints')}
    sha = photo['sha']
    diameter = photo.get('target', {}).get('shaftDiameterMm', 6)
    annotated = labels.get(sha)
    expected = None
    if photo['diary']:
        kind, expected = 'diary', photo['diary']
    elif annotated:
        kind = 'points'
        row['points'] = [{k: p[k] for k in ('pt', 'target', 'precision')} for p in annotated['hits']]
        # Both algorithms must be judged with the same scale, including on failure.
        matrix = annotated['H']
        if matrix is None:
            row['estimatedScale'] = True
            matrix = outputs.get('classic', {}).get('H') or outputs.get('rings', {}).get('H')
        require(matrix is not None, 'Не удалось определить масштаб для разметки ' + sha[:10])
        truth = [dict(hit, xy=paper_mm(matrix, hit['pt'])) for hit in row['points']]
    elif sha in owner:
        kind, expected = 'owner', owner[sha]
    else:
        kind = 'unknown'
    original = dict(kind=kind, expected=sorted(expected) if expected is not None else None)
    override = manual.get(sha)
    row.update(original=original, **original)
    if isinstance(override, dict):
        row.update(kind='manual', expected=override['required'], optional=override['optional'])
    elif override is not None:
        row.update(kind='manual', expected=sorted(override))
    for key in MODES:
        if key not in outputs:
            continue
        output = outputs[key]
        if cached:
            # Published proposals already include the export's line-touch profile.
            base = {field: output[field] for field in
                    ('status', 'registration', 'ms', 'proposals', 'positions', 'scores', 'ranges', 'pending',
                     'damageAdjusted', 'H', 'spotMatrices', 'profileMismatch') if field in output}
            props, scores, ranges = base['proposals'], base['scores'], base['ranges']
            if 'H' in base:
                base['positions'] = compare_positions(photo, base)
        else:
            spot = output.get('registration') == 'spot'
            props = _report_marks(output['proposals'], diameter, spot=spot, target=photo.get('target'))
            skipped = len(output['proposals']) - len(props)
            if skipped:
                output = dict(output, proposals=props, status='ok' if props else 'check_manually')
            # Keep the original marker order for spatial assignment. The score sheet
            # sorts scores and their questions together, including repeated scores.
            # Match fixed grades first so a disputed duplicate can be clarified.
            ordered = sorted(props, key=lambda p: (p['score'], p['range'][1] - p['range'][0]))
            scores = [p['score'] for p in ordered]
            ranges = [p['range'] for p in ordered]
            base = dict(status=output['status'], registration=output.get('registration', 'classic'),
                        ms=round(output['ms']), proposals=props,
                        positions=compare_positions(photo, output),
                        scores=scores, ranges=ranges, pending=len(output['pending']) + skipped)
            if output.get('damageAdjusted'):
                base['damageAdjusted'] = True
            base['H'] = output.get('H')
            for field in ('spotMatrices', 'profileMismatch'):
                if field in output:
                    base[field] = output[field]
        result = base.copy()
        if expected is not None:
            result.update(compare(scores, expected))
            _include_questions(result, original['expected'], [])
        elif kind == 'points':
            pred = [dict(p, xy=paper_mm(matrix, p['pt'])) for p in props]
            assignment = evaluate(pred, truth, gate=GATE_MM)
            matches = sum(p['ok'] for p in assignment['pairs'])
            result.update(assignment, matches=matches, exact=matches == len(truth) == len(props))
        original[key] = result
        if override is not None:
            optional = row.get('optional', [])
            row[key] = {**base, **compare_expectations(scores, row['expected'], optional, ranges)}
            _include_questions(row[key], row['expected'], optional)
        else:
            row[key] = result
    return row


def totals(rows):
    modes = tuple(key for key in MODES if all(key in row for row in rows))
    # Time each processed image once, including failed and unlabelled attempts.
    timing = {}
    if rows:
        for key in modes:
            times = [r[key]['ms'] for r in rows]
            successful = [r[key]['ms'] for r in rows if r[key]['status'] == 'ok' and r[key]['scores']]
            timing[key] = dict(mean=round(sum(times) / len(times), 1), min=min(times), max=max(times),
                               successMean=round(sum(successful) / len(successful), 1) if successful else None)
    final = [r for r in rows if r['kind'] == 'diary' and r['final']]
    all_diary = [r['original'] for r in rows if r['original']['kind'] == 'diary' and r['final']]
    points = [r for r in rows if r['kind'] == 'points']
    singles = [r for r in rows if r['kind'] in ('owner', 'manual')]
    manual = [r for r in rows if r['kind'] == 'manual']
    return dict(timingMs=timing, unknown=sum(r['kind'] == 'unknown' for r in rows),
                diary={k: summarize(final, k) for k in modes},
                allDiary={k: summarize(all_diary, k) for k in modes},
                manual={k: summarize_reviews(manual, k) for k in modes},
                points={k: stats([r[k] for r in points]) for k in modes},
                singles={k: summarize_reviews(singles, k) for k in modes})


def jpeg(image):
    ok, data = cv.imencode('.jpg', image, [cv.IMWRITE_JPEG_QUALITY, 92])
    require(ok, 'Не удалось подготовить фото для отчёта')
    return 'data:image/jpeg;base64,' + base64.b64encode(data).decode('ascii')


def render(report, photos, destination):
    template = Path(__file__).with_suffix('.html').read_text(encoding='utf-8')
    require(template.count('__REPORT__') == 1, 'Неверный шаблон отчёта')
    images = {p['sha']: p.get('preview') or jpeg(decode(p['raw'])) for p in photos}
    report = {k: v for k, v in report.items() if k != 'sources'}
    data = json.dumps(dict(report, images=images, reviewLimit=MAX_REVIEW_MARKS),
                      ensure_ascii=False, allow_nan=False, separators=(',', ':'))
    html = template.replace('__REPORT__', data.replace('<', r'\u003c'))
    tmp = destination.with_suffix('.html.tmp')
    tmp.write_text(html, encoding='utf-8')
    tmp.replace(destination)


def frame_numbers(photos, previous):
    """Keep links from comments to frame numbers stable as new files arrive."""
    numbers = dict(previous.get('frameNumbers', {}))
    for row in previous.get('rows', []) + previous.get('trash', []):
        if 'ordinal' in row:
            numbers[row['sha']] = row['ordinal']
    require(all(type(v) is int and v > 0 for v in numbers.values())
            and len(set(numbers.values())) == len(numbers), 'Неоднозначные номера кадров в отчёте')
    last = max(numbers.values(), default=0)
    for photo in photos:
        if photo['sha'] not in numbers:
            last += 1
            numbers[photo['sha']] = last
    return numbers


def partition(photos, removed, numbers=None):
    # Keep the original frame numbers in both lists. An excluded final attempt
    # must not silently transfer its place in the diary total to an earlier one.
    active, trash = [], []
    if numbers is None:
        numbers = frame_numbers(photos, {})
    for photo in sorted(photos, key=lambda p: numbers[p['sha']]):
        ordinal = numbers[photo['sha']]
        if removed.get(photo['sha']):
            trash.append(dict(ordinal=ordinal, **{key: photo[key] for key in
                                                ('sha', 'owner', 'date', 'capture', 'source')}))
        else:
            active.append(dict(photo, ordinal=ordinal))
    return active, trash


def publish(report, photos, batch):
    """Finish decoding and rendering before accepting any new input."""
    inbox = OUTPUT / 'input'
    with TemporaryDirectory(dir=OUTPUT) as folder:
        staged = Path(folder)
        save(staged / 'regression.json', report)
        render(report, photos, staged / 'index.html')
        previous = OUTPUT / 'regression.json'
        if previous.exists():
            shutil.copyfile(previous, staged / 'previous.json')
        destination = inbox / batch.name if batch else None
        if batch:
            batch.rename(destination)
        try:
            (staged / 'regression.json').replace(previous)
            try:
                (staged / 'index.html').replace(OUTPUT / 'index.html')
            except OSError:
                if (staged / 'previous.json').exists():
                    (staged / 'previous.json').replace(previous)
                else:
                    previous.unlink()
                raise
        except OSError:
            if batch:
                destination.rename(batch)
            raise


def run(*, batch=None, reviewed=(), full=False):
    inbox = OUTPUT / 'input'
    inbox.mkdir(parents=True, exist_ok=True)
    with _lock(inbox / '.run'):
        return _run(batch, reviewed, full=full)


def _lab_shafts(image, target=None):
    return recognize(image, None, shafts_only=True, inspect_shafts=True, **({'target': target} if target else {}))


def recognize_modes(image, arc, target=None):
    return {key: _lab_shafts(image, target) if key == 'shafts' else recognize(image, arc, rings=key == 'rings')
            for key in MODES}


def _previews(path):
    if not path.is_file():
        return {}
    # Reuse only the JSON image map. Never copy scripts from an earlier report.
    raw = path.read_text(encoding='utf-8')
    data = raw.partition('<script id="data" type="application/json">')[2].partition('</script>')[0]
    if not data:
        return {}
    return json.loads(data).get('images', {})


def process_photo(photo, arc, labels, owner, manual, previous=None):
    if previous and all(key in previous for key in MODES):
        sha = photo['sha']
        require(previous['sha'] == sha, 'Результаты другого снимка')
        require(previous.get('target') == photo.get('target'),
                'Изменились условия мишени. Нужен пересчёт кадра.')
        row = score_row(photo, labels, owner, manual, previous, cached=True)
        return dict(row, width=previous['width'], height=previous['height'])
    image = decode(photo['raw'])
    outputs = recognize_modes(image, arc, **({'target': photo['target']} if photo.get('target') else {}))
    row = score_row(photo, labels, owner, manual, outputs)
    return dict(row, width=image.shape[1], height=image.shape[0])


def _difference(row):
    # Same criterion as category() in the gallery with "Древки" selected.
    return row['kind'] != 'unknown' and not row['shafts']['exact']


def _replay(photos, saved, labels, owner, manual, *, quick):
    rows = {}
    pending = []
    differences = []
    for photo in photos:
        sha = photo['sha']
        previous = saved.get(sha, {})
        if not all(key in previous for key in MODES) or previous.get('target') != photo.get('target'):
            pending.append(photo)
            continue
        # Re-evaluate the saved detections first: the current answer may have
        # changed which photographs are in the discrepancy filter.
        row = process_photo(photo, None, labels, owner, manual, previous)
        rows[sha] = row
        if quick and _difference(row):
            differences.append(photo)

    def shafts(photo):
        row = rows[photo['sha']]
        result = _lab_shafts(decode(photo['raw']), photo.get('target'))
        reference = labels.get(photo['sha'])
        if reference and reference['H'] is None:
            scale = row['classic'].get('H') or row['rings'].get('H')
            reference = dict(reference, H=scale)
        updated = score_row(photo, {photo['sha']: reference}, owner, manual, {'shafts': result})
        row['shafts'] = updated['shafts']
        row['original']['shafts'] = updated['original']['shafts']
        return row

    def all_modes(photo):
        return process_photo(photo, arc, labels, owner, manual)

    def process(pool, fn, group):
        for i, row in enumerate(pool.map(fn, group), 1):
            rows[row['sha']] = row
            print(f"[{i:02}/{len(group)}] №{row['ordinal']} {row['shafts']['status']}", flush=True)

    print(f'Новые или без сохранённых результатов: {len(pending)} · '
          f'по расхождениям: {len(differences)} · из отчёта: {len(rows)-len(differences)}', flush=True)
    arc = load(BIN / 'visibility.dll') if pending else None
    with ThreadPoolExecutor(max_workers=2) as pool:
        process(pool, all_modes, pending)
        process(pool, shafts, differences)
        if quick:
            left = sum(map(_difference, rows.values()))
            print(f'Осталось расхождений: {left}', flush=True)
            if not left and saved:
                # The new photographs have already passed all three detectors.
                fresh = {p['sha'] for p in pending}
                remaining = [p for p in photos if p['sha'] in saved and p['sha'] not in fresh]
                print(f'Общая проверка · ещё {len(remaining)} фото', flush=True)
                if remaining and arc is None:
                    arc = load(BIN / 'visibility.dll')
                process(pool, all_modes, remaining)
                print(f'После общей проверки: {sum(map(_difference, rows.values()))} расхождений', flush=True)
    return [rows[p['sha']] for p in photos]


def _run(batch, reviewed, *, full=False):
    downloads = Path.home() / 'Downloads'
    incremental = batch is not None
    prior_path = OUTPUT / 'regression.json'
    prior = read(prior_path) if prior_path.exists() else {}
    quick = not incremental and not full and bool(prior.get('rows'))
    saved = {r['sha']: r for r in prior.get('rows', [])} if incremental or quick else {}
    previews = _previews(OUTPUT / 'index.html') if saved else {}
    incoming, repeats = [], 0
    if batch:
        unused = batch / '.unused'
        incoming, added_archives, repeats = collect(unused, unused, unused, extra=(batch,))
        # A retry after a broken connection should not retain another copy.
        if (OUTPUT / 'input' / batch.name).exists():
            batch = None
    review, revision = load_review()
    manual, removed, comments = review['scores'], review['removed'], review['comments']
    if incremental:
        allowed = set(saved) | {r['sha'] for r in prior.get('trash', [])} | {p['sha'] for p in incoming}
        sources = prior.get('sources', [])
        # Older reports lack source metadata. Restoring a discarded frame may
        # also need its original bytes. Neither case invalidates saved results.
        need_raw = {h for h in allowed if not removed.get(h) and
                    (h not in previews or not all(k in saved.get(h, {}) for k in MODES))}
        if ({p['sha'] for p in sources} | {p['sha'] for p in incoming} == allowed
                and need_raw <= {p['sha'] for p in incoming}):
            photos = merge_import(sources, incoming)
            archives = prior.get('archives', 0) + (added_archives if batch else 0)
            duplicates = prior.get('duplicates', 0)
            if batch:
                duplicates += repeats + len(incoming) + len(sources) - len(photos)
        else:
            photos, archives, duplicates = collect(downloads, extra=(batch,) if batch else (), allowed=allowed)
        require(allowed <= {p['sha'] for p in photos},
                'Не найдены исходники части прежних кадров. Предыдущий отчёт сохранён.')
    else:
        photos, archives, duplicates = collect(downloads)
    sources = [{k: v for k, v in p.items() if k != 'raw'} for p in photos]
    require({p['sha'] for p in incoming} <= {p['sha'] for p in photos},
            'Часть добавленной подборки отсутствует. Проверьте папку импорта.')
    numbers = frame_numbers(photos, prior)
    photos, trash = partition(photos, removed, numbers)
    by_number = {p['ordinal']: p['sha'] for p in photos}
    require(all(comments.get(by_number.get(n)) for n in reviewed),
            'Для проверки нужен действующий номер кадра с комментарием')
    review_ids = [by_number[n] for n in reviewed]
    print(f'{len(photos)} фото · {archives} ZIP · пропущено копий {duplicates} · в корзине {len(trash)}', flush=True)
    labels = reviewed_photos(downloads)
    owner = local_evidence(LAB / '.cam07-local/raw-evidence.json')
    cv.setNumThreads(1)
    rows = _replay(photos, saved, labels, owner, manual, quick=quick)

    statuses = {**review.get('statuses', {}), **dict.fromkeys(review_ids, 'review')}
    report = dict(generated=datetime.now().astimezone().isoformat(timespec='seconds'), statuses=statuses,
                  trash=trash, removed=removed, edits=manual, comments=comments, frameNumbers=numbers,
                  archives=archives, duplicates=duplicates, gate=GATE_MM, rows=rows, totals=totals(rows))
    report['sources'] = sources
    if saved:
        for photo in photos:
            if photo['sha'] in saved:
                photo['preview'] = previews.get(photo['sha'])
    publish(report, photos, batch)
    if review_ids:
        from review_store import mark_for_review
        mark_for_review(review_ids, revision)
    for key in MODES:
        timing = report['totals']['timingMs'].get(key)
        if timing:
            success = '—' if timing['successMean'] is None else f"{timing['successMean']:.1f} мс"
            print(key, f"Время на фото в отчёте ({len(rows)} фото) · среднее {timing['mean']:.1f} мс · "
                       f"среднее успешных {success} · мин. {timing['min']} мс · макс. {timing['max']} мс", flush=True)
        exact = report['totals']['diary'][key]
        coord = report['totals']['points'][key]
        marked = report['totals']['manual'][key]
        possible = marked['withQuestions']
        print(key, f"По фото {marked['matches']}/{marked['expected']} "
                   f"(целиком {marked['exact']}/{marked['series']}, лишних {marked['extra']}, "
                   f"ошибок уточнения {marked['rangeIssues']}), "
                   f"необязательных {marked['optionalMatches']}/{marked['optionalExpected']}, "
                   f"после уточнения баллов {possible['matches']}/{marked['expected']}, "
                   f"дневник {exact['matches']}/{exact['expected']}, "
                   f"разметка {coord['within']}/{coord['tp'] + coord['fn']}", flush=True)
    known = {row['sha'] for group in ('rows', 'trash') for row in prior.get(group, [])}
    active = {p['sha'] for p in photos}
    uploaded = {p['sha'] for p in incoming}
    added = sorted(numbers[h] for h in (uploaded & active) - known)
    existing = sorted(numbers[h] for h in uploaded & active & known)
    return dict(added=len(added), ordinals=added + existing,
                duplicates=len(uploaded) - len(added) + repeats)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reviewed', type=int, nargs='+', default=[],
                        help='Номера кадров, замечания по которым отправлены на проверку')
    parser.add_argument('--full', action='store_true', help='Сразу пересчитать все активные фото')
    args = parser.parse_args()
    run(reviewed=args.reviewed, full=args.full)
