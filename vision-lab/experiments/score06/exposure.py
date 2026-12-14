"""One-photo tone compensation experiment, reusing only its own registration."""
from concurrent.futures import ThreadPoolExecutor
from time import perf_counter

import cv2 as cv
import numpy as np

from augment import VIEWS, render
from capture import OUT, decode, read, save
from profile_tone import normalize, verify_centres
from score import paper_mm, project
from single import load, register
from stable import analyze


def run_case(item, key, arc):
    n = item['frame']
    im = decode((OUT / f'frames/{n}.png').read_bytes())
    original = read(OUT / f'runs/base/{n}.json')['raw']['calibration']['H']
    pixels, inv = (im, np.eye(3)) if key == 'base' else render(im, key)
    t = perf_counter()
    adjusted, h, trials = register(pixels)
    if h is None:
        return dict(pred=[], core=[], retry=[], trials=trials, ms=(perf_counter()-t)*1000)
    normalized, gamma = normalize(adjusted, h)
    row = analyze(normalized, h, arc)
    ms = (perf_counter()-t)*1000
    filtered = verify_centres(normalized, h, row)

    def mapped(points):
        output = []
        for p in points:
            pt = project(inv, p['pt'])
            output.append(dict(p, pt=pt, xy=paper_mm(original, pt)))
        return output

    retry = analyze(adjusted, h, arc)['focused'] if len(trials) > 1 else []
    return dict(pred=mapped(row['focused']), core=mapped(filtered), retry=mapped(retry),
                stages=row if key == 'base' else None, trials=trials, gamma=gamma, ms=ms)


if __name__ == '__main__':
    cv.setNumThreads(1)
    arc = load(OUT / 'visibility.dll')
    cases = read(OUT / 'inputs.json')['frames']
    runs = {'base': [run_case(f, 'base', arc) for f in cases]}
    with ThreadPoolExecutor(max_workers=3) as pool:
        for key in VIEWS:
            runs[key] = list(pool.map(lambda f: run_case(f, key, arc), cases))
    save(OUT / 'exposure.json', runs)
    from metrics import evaluate, stats
    labels = read(OUT / 'baseline.json')['frames']
    summaries = {}
    for k, rows in runs.items():
        records = [evaluate(r['pred'], b['truth']) for r, b in zip(rows, labels, strict=True)]
        s = stats(records)
        core = [evaluate(r['core'], b['truth']) for r, b in zip(rows, labels, strict=True)]
        summaries[k] = dict(summary=s, frames=[stats([a]) for a in records],
                            core=stats(core), coreFrames=[stats([a]) for a in core])
        print(k, s['tp'], s['fp'], 'core',stats(core)['tp'],stats(core)['fp'])
    save(OUT / 'exposure-metrics.json', summaries)
