"""Audit contrast and stability across local print visibility thresholds."""
from math import dist
from statistics import median
from time import perf_counter

import cv2 as cv
import numpy as np

from paper import GRID, HALF, SCALE, surface, measure
from score import proposal


def sharpness_map(image, H):
    bgr = cv.warpPerspective(image, GRID @ np.asarray(H).reshape(3, 3), (2 * HALF + 1,) * 2)
    # Use real local contrast, not the artificial step between reference inks.
    value = bgr.max(axis=2).astype(np.float32) / 255
    v = cv.GaussianBlur(value, (5, 5), .8)
    return bgr, cv.magnitude(cv.Sobel(v, cv.CV_32F, 1, 0), cv.Sobel(v, cv.CV_32F, 0, 1)) / 8


def assess(H, layers, maps):
    bgr, gradient = maps
    results = dict(repeat=[], sharp=[], stable=[], review=[], separate=[], focused=[])
    details = []
    for mark in layers[0]:
        if mark['area'] < 120 or mark['quality'] < .55:
            continue
        x, y = np.rint(np.array(mark['xy']) * SCALE + HALF).astype(int)
        slope = float(np.percentile(gradient[y-10:y+11, x-10:x+11], 95))
        patch = bgr[y-10:y+11, x-10:x+11]
        value = patch.max(axis=2).astype(np.float32)
        edge = cv.Laplacian(cv.GaussianBlur(value, (3, 3), .65), cv.CV_32F)
        focus = float(np.std(edge[2:-2, 2:-2]))
        matches = [p for layer in layers for p in layer
                   if p['area'] >= 120 and p['quality'] >= .60 and dist(mark['xy'], p['xy']) < 5]
        clear = sum(arc > .5 for arc in mark['arcs'])
        is_sharp = slope >= .125
        repeats = len(matches) >= 2
        ok = clear >= 3 and mark['quality'] >= .60
        pt = list(map(median, zip(*(p['pt'] for p in matches)))) if repeats else mark['pt']
        note = f'Устойчивость {len(matches)}/3 · читаемые дуги {clear}/4 · резкость {slope:.2f}'
        p = proposal(H, pt, note)
        details.append(dict(**p, quality=mark['quality'], slope=slope, clear=clear,
                            repeats=len(matches), focus=focus))
        if repeats and ok:
            results['repeat'].append(p)
        if is_sharp and ok:
            results['sharp'].append(proposal(H, mark['pt'], note))
        if repeats and is_sharp and ok:
            results['stable'].append(p)
        if repeats or (is_sharp and ok):
            results['review'].append(p)
        if not (is_sharp and repeats and mark['quality'] >= .60):
            continue
        # If both inner neighbourhoods are obscured, test whether the adjoining
        # patch has a distinct colour. A uniform interruption is counted once.
        close = [q for q in results['stable'] if 0 < dist(p['xy'], q['xy']) <= 14]
        separated = False
        if clear == 2 and len(matches) == len(layers) and close:
            local = np.median(patch[7:14, 7:14], axis=(0, 1))
            different = []
            for other in close:
                u, v = np.rint(np.array(other['xy']) * SCALE + HALF).astype(int)
                neighbor = np.median(bgr[v-3:v+4, u-3:u+4], axis=(0, 1))
                different.append(float(np.sqrt(np.mean((local - neighbor)**2))) >= 32)
            separated = all(different)
        if ok or separated:
            reason = ' · рядом различимые пятна' if separated else ''
            item = dict(p, note=note + f' · фокус {focus:.1f}' + reason)
            results['separate'].append(item)
            if focus >= 10:
                results['focused'].append(item)
    return dict(**results, details=details)


def analyze(image, H, arc=None):
    t = perf_counter()
    sheet = surface(image, H)
    if sheet is None:
        return dict(repeat=[], sharp=[], stable=[], review=[], separate=[], focused=[], details=[],
                    ms=(perf_counter()-t)*1000, status='no_palette', layers=[[], [], []])
    maps = sharpness_map(image, H)
    layers = []
    for level in (.60, .50, .70):
        marks, _ = measure(sheet, H, level, arc)
        layers.append(marks)
        if len(layers) == 1:
            single = (perf_counter() - t) * 1000
    result = assess(H, layers, maps)
    return dict(**result, ms=(perf_counter() - t) * 1000, singleMS=single,
                status='ok', layers=layers)


if __name__ == '__main__':
    from capture import OUT, decode, read, save
    cv.setNumThreads(1)
    results = []
    for item in read(OUT / 'inputs.json')['frames']:
        n = item['frame']
        photo = decode((OUT / f'frames/{n}.png').read_bytes())
        abi = read(OUT / f'runs/base/{n}.json')['raw']
        h = abi['calibration']['H']
        row = analyze(photo, h)
        start = perf_counter()
        color, _ = measure(surface(photo, h, True), h)
        row['color'] = [p for p in color if p['quality'] >= .68 and p['area'] >= 120]
        row['colorMS'] = (perf_counter() - start) * 1000
        results.append(row)
    save(OUT / 'stable.json', results)
    from audit import baseline, calculate, summarize
    frames = baseline()
    for f, row in zip(frames, results, strict=True):
        for k in ('color', 'repeat', 'sharp', 'stable', 'separate', 'focused', 'review'):
            time_key = dict(color='colorMS', sharp='singleMS').get(k, 'ms')
            f['results'][k] = calculate(row[k], f['truth'], row[time_key] + f['native']['registration'])
    save(OUT / 'stable-metrics.json', dict(summary=summarize(frames), frames=frames))
