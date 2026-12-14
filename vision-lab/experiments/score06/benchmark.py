"""End-to-end host benchmark with label-free checks for deterministic output."""
from time import perf_counter

import cv2 as cv
import numpy as np

from capture import OUT, decode, digest, read, require, save
from single import load, recognize


def run():
    cv.setNumThreads(1)
    arc = load(OUT / 'visibility.dll')
    cases = read(OUT / 'inputs.json')['frames']
    original = read(OUT / 'stable.json')
    result = [[] for _ in cases]
    for order in (range(len(cases)), reversed(range(len(cases))), range(len(cases))):
        for i in order:
            f = cases[i]
            n = f['frame']
            raw = (OUT / f'frames/{n}.png').read_bytes()
            require(digest(raw) == f['png'], 'Modified input')
            t = perf_counter()
            im = decode(raw)
            row = recognize(im, arc)
            row['includingDecodeMS'] = (perf_counter()-t) * 1000
            baseline = read(OUT / f'runs/base/{n}.json')['raw']['calibration']['H']
            require(np.allclose(row['H'], baseline, atol=1e-10, rtol=0), 'Registration disagreement')
            expected = original[i]['focused']
            for p, q in zip(row['proposals'], expected, strict=True):
                require(all(p[k] == q[k] for k in ('pt', 'xy', 'score', 'range')), 'Native drift')
            if result[i]:
                for k in ('proposals', 'pending'):
                    require(row[k] == result[i][0][k], 'Order sensitivity')
            result[i].append(row)
            print(n, len(row['proposals']), len(row['pending']), round(row['ms']), flush=True)
    save(OUT / 'benchmark.json', result)


if __name__ == '__main__':
    run()
