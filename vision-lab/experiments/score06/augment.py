"""Evaluate alternate renderings of just the current image through the unmodified score API."""
from concurrent.futures import ThreadPoolExecutor
from time import perf_counter

import cv2 as cv
import numpy as np

from capture import OUT, decode, digest, read, replay, require, save

VIEWS = ('mirror', 'turn', 'dark', 'bright', 'reduce', 'cw', 'ccw', 'contrast')


def render(image, key):
    h, w = image.shape[:2]
    inv = np.eye(3)
    if key == 'mirror':
        inv[0] = (-1, 0, w - 1)
        return cv.flip(image, 1), inv
    if key == 'turn':
        inv[:2] = ((-1, 0, w - 1), (0, -1, h - 1))
        return cv.flip(image, -1), inv
    if key in ('bright', 'dark'):
        gamma = 0.75 if key == 'bright' else 1 / 0.75
        lut = np.rint(255 * (np.arange(256) / 255) ** gamma).astype(np.uint8)
        return cv.LUT(image, lut), inv
    if key == 'reduce':
        small = cv.resize(image, (round(w * .75), round(h * .75)), interpolation=cv.INTER_AREA)
        sx, sy = w / small.shape[1], h / small.shape[0]
        inv[:2] = ((sx, 0, (sx - 1) / 2), (0, sy, (sy - 1) / 2))
        return small, inv
    if key in ('cw', 'ccw'):
        matrix = cv.getRotationMatrix2D(((w - 1) / 2, (h - 1) / 2), 8 if key == 'ccw' else -8, 1)
        inv[:2] = cv.invertAffineTransform(matrix)
        return cv.warpAffine(image, matrix, (w, h), borderMode=cv.BORDER_REPLICATE), inv
    if key == 'contrast':
        lab = cv.cvtColor(image, cv.COLOR_BGR2LAB)
        lab[..., 0] = cv.createCLAHE(2, (8, 8)).apply(lab[..., 0])
        return cv.cvtColor(lab, cv.COLOR_LAB2BGR), inv
    raise KeyError(key)


def process(item):
    frame, key = item
    n = frame['frame']
    raw = (OUT / f'frames/{n}.png').read_bytes()
    require(digest(raw) == frame['png'], 'Mismatched export')
    im = decode(raw)
    t = perf_counter()
    pixels, inv = render(im, key)
    prep = (perf_counter() - t) * 1000
    run = replay(pixels)
    run.update(inverse=inv.tolist(), prepareMS=prep, source=frame['png'])
    save(OUT / f'runs/{key}/{n}.json', run)
    print(n, key, run['raw']['status'], round(run['wallMS']), flush=True)


if __name__ == '__main__':
    cv.setNumThreads(1)
    source = read(OUT / 'inputs.json')
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(process, [(f, k) for k in VIEWS for f in source['frames']]))
