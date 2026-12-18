"""Occlusion-aware scoring of local print visibility on a single registered sheet.

The input is one BGR photo, plus the pixel-to-paper homography of that photo.
No identities, annotations, example counts or other images.
"""
import math
from time import perf_counter

import cv2 as cv
import numpy as np

from score import project, proposal

SCALE = 2  # samples/mm
HALF = 225 * SCALE
SIDE = 2 * HALF + 1
GRID = np.array([[200 * SCALE, 0, HALF], [0, 200 * SCALE, HALF], [0, 0, 1.]])
Y, X = np.ogrid[-HALF:HALF + 1, -HALF:HALF + 1]
RADIUS = (np.hypot(X, Y) / SCALE).astype(np.float32)
BAND = np.minimum((RADIUS / 40).astype(np.uint8), 4)


def surface(bgr, H, chroma=False):
    warp = GRID @ np.asarray(H).reshape(3, 3)
    img = cv.warpPerspective(bgr, warp, (SIDE, SIDE))
    valid = cv.warpPerspective(np.ones(bgr.shape[:2], np.uint8), warp, (SIDE, SIDE),
                               flags=cv.INTER_NEAREST) > 0
    value = img.max(axis=2)
    palette = []
    inks = []
    # Within-sheet colour zones estimate illumination even if much of a ring is hidden.
    for band in range(5):
        zone = (BAND == band) & valid & (RADIUS <= 200)
        region = value[zone]
        if len(region) < 100:
            return None
        palette.append(np.percentile(region, 65))
        if chroma:
            inks.append(np.median(img[zone], axis=0))
    levels = np.array(palette, np.float32)
    if min(levels) < 30:
        return None
    if chroma:
        # A patch can have normal brightness but the wrong colour. Allow either
        # adjacent ink within registration uncertainty around a printed step.
        score = np.zeros_like(value, np.float32)
        for i, ink in enumerate(inks):
            zone = (RADIUS >= i * 40 - 4) & ((i == 4) | (RADIUS < (i + 1) * 40 + 4))
            delta = img[zone].astype(np.float32) - ink.astype(np.float32)
            similarity = 1 - np.linalg.norm(delta, axis=1) / max(np.linalg.norm(ink), 30)
            score[zone] = np.maximum(score[zone], similarity)
        return score, valid, np.linalg.inv(warp)
    # Avoid mistaking a printed step in brightness for damaged paper.
    ref = cv.erode(levels[BAND], cv.getStructuringElement(cv.MORPH_ELLIPSE, (13, 13)))
    return value / ref, valid, np.linalg.inv(warp)


def arc_measure(mask, xs, ys, *, radii=(7, 10, 14, 19)):
    # How much paper is continuously legible around each candidate? No direction
    # or foreground instance is estimated. A closed gap has no context outside.
    angles = np.arange(64) * (2 * np.pi / 64)
    rings = []
    for r in radii:
        x = xs[:, None] + np.rint(SCALE * r * np.cos(angles)).astype(np.int32)
        y = ys[:, None] + np.rint(SCALE * r * np.sin(angles)).astype(np.int32)
        gaps = mask[y, x]
        # Length of the largest uninterrupted run of legible paper, on a circle.
        idx = np.arange(1, 129, dtype=np.int16)
        last = np.maximum.accumulate(np.tile(gaps, 2) * idx, axis=1)
        arc = np.minimum(64, (idx - last).max(axis=1))
        rings.append(np.where(gaps.sum(axis=1) >= 2, arc / 64., 0))
    return np.array(rings)


def measure(sheet, H, threshold=.60, arc=None):
    light, valid, inverse = sheet
    mask = ((light < threshold) & valid).astype(np.uint8)
    mask = cv.morphologyEx(mask, cv.MORPH_OPEN, cv.getStructuringElement(cv.MORPH_ELLIPSE, (5, 5)))
    depth = cv.distanceTransform(mask, cv.DIST_L2, 5) / SCALE
    border = cv.distanceTransform(valid.astype(np.uint8), cv.DIST_L2, 3) / SCALE
    ys, xs = np.where((depth >= 1.75) & (depth <= 7) & (RADIUS < 203) & (border > 20))
    if not len(xs):
        return [], []
    _, labels, sizes, _ = cv.connectedComponentsWithStats(mask, connectivity=8)
    areas = sizes[labels[ys, xs], cv.CC_STAT_AREA] / SCALE**2
    if arc is None:
        rings = np.concatenate([arc_measure(mask, xs[i:i+2048], ys[i:i+2048])
                                for i in range(0, len(xs), 2048)], axis=1)
    else:
        rings = arc(mask, xs, ys)
    clarity = rings.mean(axis=0)
    # Centre preference is broad relative to the nominal 3 mm mark radius.
    quality = clarity - .045 * np.abs(depth[ys, xs] - 3.25)
    marks = []
    compact = []
    for i in np.argsort(-quality, kind='stable'):
        if quality[i] < .45:
            break
        pt = project(inverse, [xs[i], ys[i]])
        xy = [(int(xs[i]) - HALF) / SCALE, (int(ys[i]) - HALF) / SCALE]
        if any(math.dist(q['xy'], xy) < 10 for q in marks):
            continue
        note = f'Видимость печати {clarity[i]:.0%}, локальная оценка {quality[i]:.2f}'
        marks.append(dict(**proposal(H, pt, note), quality=float(quality[i]), area=float(areas[i]),
                          arcs=rings[:, i].tolist()))
    for label in np.flatnonzero((sizes[:, cv.CC_STAT_AREA] >= 12 * SCALE**2) &
                                (sizes[:, cv.CC_STAT_AREA] < 120 * SCALE**2)):
        x, y, w, h, area = sizes[label]
        if max(w, h) > 2 * min(w, h):
            continue
        cx, cy = x + w / 2, y + h / 2
        if math.hypot(cx - HALF, cy - HALF) < 203 * SCALE:
            compact.append(proposal(H, project(inverse, [cx, cy]), f'Дефект печати {area / SCALE**2:.1f} мм²'))
    return marks, compact


def analyze(image, H):
    start = perf_counter()
    sheet = surface(image, H)
    marks, compact = measure(sheet, H) if sheet is not None else ([], [])
    strong = [m for m in marks if m['quality'] >= .68 and m['area'] >= 120]
    return dict(marks=marks, compact=compact, strong=strong, ms=(perf_counter() - start) * 1000)


if __name__ == '__main__':
    from capture import OUT, decode, read, save
    cv.setNumThreads(1)
    results = []
    for item in read(OUT / 'inputs.json')['frames']:
        n = item['frame']
        photo = decode((OUT / f'frames/{n}.png').read_bytes())
        abi = read(OUT / f'runs/base/{n}.json')['raw']
        results.append(analyze(photo, abi['calibration']['H']))
    save(OUT / 'paper.json', results)
    from audit import baseline, calculate, summarize
    frames = baseline()
    for f, row in zip(frames, results, strict=True):
        print(f['frame'], round(row['ms']), len(row['marks']))
        for k in ('compact', 'strong'):
            f['results'][k] = calculate(row[k], f['truth'], row['ms'] + f['native']['registration'])
    save(OUT / 'paper-metrics.json', dict(summary=summarize(frames), frames=frames))
