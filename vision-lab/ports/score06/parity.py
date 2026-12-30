"""Local-only replay of one frozen Score06 corpus, without modifying Vision Lab."""
from pathlib import Path
import argparse
import hashlib
import sys
import json
import subprocess
import statistics

import cv2 as cv
import numpy as np

LAB = Path(__file__).resolve().parents[2]
REF = LAB / 'experiments/score06'
sys.path.insert(0, str(REF))
from capture import decode, read, save
from regression_inputs import OUTPUT, collect
from single import recognize, BIN, load

ROOT = LAB / '.cam05-local/score06-android46'
SHAFTS = False


def reference(image, arc):
    return recognize(image, arc, shafts_only=SHAFTS, inspect_shafts=SHAFTS, rings=not SHAFTS)


def probe_command(probe, width, height):
    return [probe, str(width), str(height)] + ([] if SHAFTS else ['--rings'])


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def snapshot():
    sources = sorted(p for p in REF.iterdir() if p.suffix in ('.py', '.cpp'))
    hashes = {p.name: sha(p) for p in sources + [BIN / 'visibility.dll', BIN / 'register.exe']}
    hashes['regression.json'] = sha(OUTPUT / 'regression.json')
    hashes['labels'] = sha(OUTPUT / 'FableShot-Score06-labels.json')
    return hashes


def freeze():
    ROOT.mkdir(exist_ok=True)
    hashes = snapshot()
    data = read(OUTPUT / 'regression.json')
    photos = {p['sha']: p for p in collect(Path.home() / 'Downloads')[0]}
    save(ROOT / 'hashes.json', hashes)
    save(ROOT / 'baseline.json', data)
    arc = None if SHAFTS else load(BIN / 'visibility.dll')
    for row in data['rows']:
        im = decode(photos[row['sha']]['raw'])
        n = row['ordinal']
        output = reference(im, arc)
        save(ROOT / f'{n}.json', output)
        im.tofile(ROOT / f'{n}.bgr')
        print(n, output.get('registration','classic'), len(output['proposals']), len(output['pending']), flush=True)
    assert snapshot() == hashes


def replay(probe, numbers):
    if read(ROOT / 'hashes.json') != snapshot():
        raise ValueError('Snapshot changed. Freeze a new baseline.')
    data = read(ROOT / 'baseline.json')
    for row in data['rows']:
        n = row['ordinal']
        if numbers and n not in numbers:
            continue
        with (ROOT / f'{n}.bgr').open('rb') as raw:
            reply = subprocess.run(probe_command(probe, row['width'], row['height']),
                                   stdin=raw, stdout=subprocess.PIPE, timeout=90, check=True)
        obj = json.loads(reply.stdout)
        save(ROOT / f'{n}-native.json', obj)
        print(n, obj['registration'], len(obj['proposals']), len(obj['pending']), round(obj['ms']),flush=True)


def compare(expected, actual, label):
    def require(ok, field):
        if not ok:
            raise AssertionError(f'{label}: mismatch {field}')

    require(actual['engine'] == 'score06-paper/1' and actual['manualReview'] is True, 'envelope')
    require(expected['status'] == actual['status'], 'status')
    require(expected.get('registration', 'classic') == actual['registration'], 'registration')
    if 'attempts' in expected:
        require(len(expected['attempts']) == actual['attempts'], 'attempts')
    for key in ('balanced', 'damageAdjusted'):
        require(expected.get(key, False) == actual[key], key)
    np.testing.assert_equal(expected['H'] is None, actual['H'] is None)
    h_error = mm_error = pixel_error = 0.
    if expected['H'] is not None:
        h = np.array(actual['H'])
        np.testing.assert_allclose(h, expected['H'], atol=1e-10, rtol=0, err_msg=label)
        h_error = float(np.max(np.abs(h - expected['H'])))
        inv = np.linalg.inv(h.reshape(3, 3))
    for group, details in [('proposals', 'details'), ('pending', 'pendingDetails')]:
        require(len(expected[group]) == len(actual[group]) == len(actual[details]), group)
        for i, (p, xy, info) in enumerate(zip(expected[group], actual[group], actual[details])):
            key = f'{group}[{i}]'
            delta = float(np.linalg.norm(np.array(p['xy']) - xy))
            require(delta <= 1e-7, f'{key}: {delta} mm')
            mm_error = max(mm_error, delta)
            uvw = inv @ [xy[0]/200, xy[1]/200, 1.]
            error = float(np.linalg.norm(uvw[:2]/uvw[2] - p['pt']))
            require(error <= 1e-5, f'{key}: {error} px')
            pixel_error = max(pixel_error, error)
            require(p['score'] == info['score'] and p['range'] == info['range'], f'{key} grade/range')
            require(p['scoreAmbiguous'] == (info['range'][0] != info['range'][1]), f'{key} question')
            require(p.get('uncertaintyMm', 5) == info['uncertaintyMm'], f'{key} tolerance')
            require(p.get('ringOffsetMm', 0) == info.get('ringOffsetMm', 0), f'{key} ring offset')
            require(p.get('positionUncertain', False) == info['positionUncertain'], f'{key} location')
            require((p.get('reason') == 'nearby') == info['nearby'], f'{key} neighbour')
    return h_error, mm_error, pixel_error


def report(jni=False):
    from regression import _report_marks
    data = read(ROOT / 'baseline.json')
    if snapshot() != read(ROOT / 'hashes.json'):
        raise ValueError('Frozen files changed')
    records = []
    for row in data['rows']:
        n = row['ordinal']
        py = read(ROOT / f'{n}.json')
        native = read(ROOT / f'{n}-native.json')
        if (native['width'], native['height']) != (row['width'], row['height']):
            raise ValueError(f'{n}: dimensions')
        dh, mm, px = compare(py, native, str(n))
        if jni:
            reply = read(ROOT / f'{n}-jni.json')
            compare(py, reply, f'JNI {n}')
            if reply['requestId'] != str(9007199254740993 + len(records)):
                raise ValueError(f'{n}: JNI request mismatch')
        # Verify that this fresh Python replay reproduces the saved regression
        # with each photo's real equipment, including manual-only imports.
        saved = row['shafts' if SHAFTS else 'rings']
        diameter = row.get('target', {}).get('shaftDiameterMm', 6)
        props = _report_marks(py['proposals'], diameter)
        if (props != saved['proposals'] or saved['pending'] != len(py['pending']) or
                saved['registration'] != native['registration'] or saved['status'] != native['status'] or
                saved.get('damageAdjusted', False) != native['damageAdjusted']):
            raise AssertionError(f'{n}: archived regression changed')
        records.append(dict(frame=n, registration=native['registration'], shaft=diameter,
                            count=len(props), pending=len(native['pending']),
                            questions=sum(m['range'][0] != m['range'][1] for m in props),
                            locations=sum(m.get('positionUncertain', False) for m in props),
                            neighbours=sum(m.get('reason') == 'nearby' for m in props),
                            H=dh, mm=mm, px=px, pythonMs=py['ms'], nativeMs=native['ms'],
                            peakMiB=native['peakBytes']/2**20))
    totals = {k: sum(row[k] for row in records) for k in ('count','pending','questions','locations','neighbours')}
    stats = {}
    for key in ('H', 'mm', 'px', 'pythonMs', 'nativeMs', 'peakMiB'):
        values = [row[key] for row in records]
        stats[key] = dict(mean=statistics.mean(values), minimum=min(values), median=statistics.median(values),
                          p95=float(np.percentile(values, 95)), maximum=max(values))
    save(ROOT / 'parity.json', dict(frames=records, totals=totals, stats=stats))
    table = ['| № | Привязка | Основные | Резерв | Вопросы | Место | ΔH | Δ мм | Δ px | Python мс | C++ мс | Пик МиБ |',
             '|---:|:---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
    for row in records:
        table.append(('| {frame} | {registration} | {count} | {pending} | {questions} | {locations} | '
                      '{H:.2g} | {mm:.2g} | {px:.2g} | {pythonMs:.0f} | {nativeMs:.0f} | {peakMiB:.1f} |').format(**row))
    (ROOT / 'frames.md').write_text('\n'.join(table)+'\n', encoding='utf-8')
    print(len(records), totals, stats, flush=True)


def synthetic(probe):
    import runpy
    from test_shaft_marks import MIXED, SHAFTS as example_shafts, inside_frame, picture
    arc = None if SHAFTS else load(BIN / 'visibility.dll')
    cases = list(runpy.run_path(str(REF / 'compare-mobile.py'))['cases']())
    cases.extend([('torn-no-shafts', picture()), ('torn-mixed', picture(example_shafts, colours=MIXED)),
                  ('torn-internal', picture(inside_frame(8), colours=MIXED, dark_rim=True))])
    if SHAFTS:
        from test_shaft_guides import small_face
        sheet, _ = small_face()
        crossing = sheet.copy()
        cv.line(crossing, (449, 225), (278, 225), (100, 94, 83), 5, cv.LINE_AA)
        fan, highlights = sheet.copy(), sheet.copy()
        for start in [(225, 110), (337, 225), (225, 340), (110, 225)]:
            end = tuple((v+450)//3 for v in start)
            cv.line(fan, start, end, (22, 20, 20), 5, cv.LINE_AA)
            for image in (fan, highlights):
                cv.circle(image, start, 5, (255, 255, 255), -1)
        cases.extend([('across-black', crossing), ('nock-fan', fan), ('highlights-only', highlights)])
        from test_target_profile import sheet as face
        empty, occupied = face(200, arrows=False), face(200)
        padding = np.full_like(empty[:, :240], 240)
        cases.extend([('nearest-empty', np.hstack((occupied, empty, padding))),
                      ('nearest-occupied', np.hstack((empty, occupied, padding))),
                      ('equidistant', np.hstack((empty, occupied)))])
    for name, image in cases:
        expected = reference(image, arc)
        counts = {'across-black': 1, 'nock-fan': 4, 'highlights-only': 0,
                  'nearest-empty': 0, 'nearest-occupied': 1, 'equidistant': 0}
        if name == 'equidistant':
            assert expected['status'] == 'registration_failed'
        if name in counts:
            assert len(expected['proposals']) == counts[name], name
        if name in ('torn-mixed', 'torn-internal'):
            assert len(expected['proposals']) == (6 if name == 'torn-mixed' else 8)
            assert all(p.get('reason') == 'shaft' for p in expected['proposals'])
        result = subprocess.run(probe_command(probe, image.shape[1], image.shape[0]), input=image.tobytes(),
                                stdout=subprocess.PIPE, timeout=90, check=True)
        actual = json.loads(result.stdout)
        compare(expected, actual, name)
        print(name, actual['status'], len(actual['proposals']), len(actual['pending']), flush=True)


if __name__ == '__main__':
    cv.setNumThreads(1)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--freeze', action='store_true')
    parser.add_argument('--probe', type=Path)
    parser.add_argument('--report', action='store_true')
    parser.add_argument('--jni', action='store_true', help='also validate Replay.java output')
    parser.add_argument('--synthetic', type=Path)
    parser.add_argument('numbers', type=int, nargs='*')
    parser.add_argument('--shafts', action='store_true', help='Replay the independent shaft detector')
    args = parser.parse_args()
    if args.shafts:
        SHAFTS = True
        ROOT = LAB / '.cam05-local/score06-shafts'
    if args.freeze:
        freeze()
    if args.probe:
        replay(args.probe, args.numbers)
    if args.report or args.jni:
        report(args.jni)
    if args.synthetic:
        synthetic(args.synthetic.resolve(strict=True))
