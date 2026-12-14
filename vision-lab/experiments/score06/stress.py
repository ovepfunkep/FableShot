"""Evaluate the frozen rules on independent perturbations. Never pool photographs."""
from concurrent.futures import ThreadPoolExecutor

import cv2 as cv

from augment import VIEWS, render
from capture import OUT, decode, digest, read, require, save
from metrics import evaluate, stats
from score import paper_mm, project
from stable import analyze

METHODS = ('stable', 'separate', 'focused')


def process(job):
    item, key = job
    n = item['frame']
    png = (OUT / f'frames/{n}.png').read_bytes()
    run = read(OUT / f'runs/{key}/{n}.json')
    require(digest(png) == run['source'] == item['png'], 'Mismatched original')
    image, inv = render(decode(png), key)
    require(inv.tolist() == run['inverse'], 'Mismatched transform')
    cal = run['raw']['calibration']
    reference_H = read(OUT / f'runs/base/{n}.json')['raw']['calibration']['H']
    if not cal['scoringEligible']:
        return {k: [] for k in METHODS}
    res = analyze(image, cal['H'])
    # Evaluate in the fixed paper coordinates of the original. Preserve actual
    # scores computed with the perturbed registration to capture grading drift.
    return {k: [dict(xy=paper_mm(reference_H, project(inv, p['pt'])), score=p['score'])
                for p in res[k]] for k in METHODS}


if __name__ == '__main__':
    cv.setNumThreads(1)
    items = read(OUT / 'inputs.json')['frames']
    with ThreadPoolExecutor(max_workers=3) as pool:
        variants = {key: list(pool.map(process, [(f, key) for f in items])) for key in VIEWS}
    original = read(OUT / 'baseline.json')['frames']
    output = {}
    for key, rows in variants.items():
        by_method = {}
        for k in METHODS:
            records = [evaluate(r[k], f['truth']) for r, f in zip(rows, original, strict=True)]
            summary = stats(records)
            by_method[k] = dict(summary=summary, frames=[stats([r]) for r in records])
            print(key, k, summary['tp'], summary['fp'], summary['within'])
        output[key] = by_method
    save(OUT / 'stress.json', output)
