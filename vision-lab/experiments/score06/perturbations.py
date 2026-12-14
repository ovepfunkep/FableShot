"""Additional perturbations on development photos, not a held-out test set."""
from time import perf_counter

import cv2 as cv
import numpy as np

from capture import OUT, decode, digest, read, require, save
from metrics import evaluate, stats
from score import paper_mm, project
from single import load, recognize

CASES = dict(tilt='Трапеция 10%', warm='Тёплый баланс', cool='Холодный баланс',
             haze='Размытие σ=1 px', shade='Плавная тень', faded='Насыщенность 70%')


def perturb(im, key):
    h, w = im.shape[:2]
    inv = np.eye(3)
    if key == 'tilt':
        corners = np.float32([[0, 0], [1, 0], [1, 1], [0, 1]]) * [w - 1, h - 1]
        new = np.float32([[.1, 0], [.90, .04], [1, .95], [0, 1]]) * [w - 1, h - 1]
        matrix = cv.getPerspectiveTransform(corners.astype(np.float32), new.astype(np.float32))
        return cv.warpPerspective(im, matrix, (w, h), borderMode=cv.BORDER_REPLICATE), np.linalg.inv(matrix)
    if key in ('warm', 'cool'):
        gains = [0.85, 1, 1.08] if key == 'warm' else [1.08, 1, 0.85]
        return np.clip(im * np.float32(gains), 0, 255).astype(np.uint8), inv
    if key == 'shade':
        return (im * np.linspace(.65, 1, w, dtype=np.float32)[None, :, None]).astype(np.uint8), inv
    if key == 'haze':
        return cv.GaussianBlur(im, (7, 7), 1), inv
    if key == 'faded':
        gray = cv.cvtColor(cv.cvtColor(im, cv.COLOR_BGR2GRAY), cv.COLOR_GRAY2BGR)
        return cv.addWeighted(im, .7, gray, .3, 0), inv
    raise KeyError(key)


if __name__ == '__main__':
    cv.setNumThreads(1)
    arc = load(OUT / 'visibility.dll')
    results = {}
    for key in CASES:
        items = []
        for f in read(OUT / 'inputs.json')['frames']:
            n = f['frame']
            raw = (OUT / f'frames/{n}.png').read_bytes()
            require(digest(raw) == f['png'], 'Modified input')
            im, inv = perturb(decode(raw), key)
            h = read(OUT / f'runs/base/{n}.json')['raw']['calibration']['H']
            start = perf_counter()
            result = recognize(im, arc)
            ms = (perf_counter()-start)*1000
            points = [dict(xy=paper_mm(h, project(inv, p['pt'])), score=p['score']) for p in result['proposals']]
            items.append(dict(pred=points, ms=ms, registered=result['H'] is not None))
        results[key] = items
    labels = read(OUT / 'baseline.json')['frames']
    summaries = {}
    for k, rows in results.items():
        rec = [evaluate(r['pred'], b['truth']) for r, b in zip(rows, labels, strict=True)]
        metrics = stats(rec)
        summaries[k] = dict(title=CASES[k], after=metrics, registered=sum(r['registered'] for r in rows),
                            frames=[dict(**stats([a]), ms=r['ms'], registered=r['registered'])
                                    for a, r in zip(rec, rows, strict=True)])
        print(k, metrics['tp'], metrics['fp'], metrics['fn'], metrics['within'], summaries[k]['registered'])
    save(OUT / 'additional-checks.json', summaries)
