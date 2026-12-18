"""Re-score single photographs against saved diary scores, retaining duplicate values."""
import argparse
from collections import Counter
import math
from pathlib import Path

import cv2 as cv

from capture import LOCAL, save
from diary_archive import load_cases
from perturbations import perturb
from profile_tone import power
from score import grade
from single import BIN, load, recognize


def compare(scores, expected):
    observed, reference = Counter(scores), Counter(expected)
    return dict(scores=sorted(scores), matches=sum((observed & reference).values()),
                missing=sorted((reference - observed).elements()),
                extra=sorted((observed - reference).elements()),
                exact=observed == reference, delta=sum(scores) - sum(expected))


def summarize(rows, key):
    results = [row[key] for row in rows]
    matches = sum(r['matches'] for r in results)
    predicted = sum(len(r['scores']) for r in results)
    expected = sum(len(row['expected']) for row in rows)
    return dict(series=len(rows), exact=sum(r['exact'] for r in results),
                matches=matches, expected=expected, predicted=predicted,
                missing=expected - matches, extra=predicted - matches,
                precision=matches / predicted if predicted else None,
                recall=matches / expected if expected else None,
                f1=2 * matches / (predicted + expected) if expected else None,
                registered=sum(r['status'] != 'registration_failed' for r in results),
                meanAbsoluteTotalError=sum(abs(r['delta']) for r in results) / len(rows) if rows else None)


def benchmark(cases, infer):
    rows = []
    for case in cases:
        for index, frame in enumerate(case['frames']):
            result = infer(frame['image'])
            scores = [p['score'] for p in result['proposals']]
            archived = [grade(200 * math.hypot(p['x'], p['y'])) for p in frame['proposals']]
            expected = case['scores']
            rows.append(dict(frame=frame['id'], last=index == len(case['frames']) - 1,
                             reviewStatus=case['reviewStatus'], expected=sorted(expected),
                             requested=frame['expectedCount'],
                             archive=dict(status=frame['status'], **compare(archived, expected)),
                             experiment=dict(status=result['status'], registration=result.get('registration', 'classic'),
                                             **compare(scores, expected))))
    # Never choose the best retry by reference scores. Each series has one vote.
    final = [row for row in rows if row['last']]
    abandoned = [row for row in final if row['reviewStatus'] == 'abandoned']
    return dict(attempts=rows, **{
        name: {key: summarize(subset, key) for key in ('archive', 'experiment')}
        for name, subset in [('lastPerSeries', final), ('abandonedOnly', abandoned)]
    })


def stress_checks(cases, infer):
    variants = {
        'gamma1.1': lambda image: power(image, 1.1),
        'resize80': lambda image: cv.resize(image, None, fx=.8, fy=.8, interpolation=cv.INTER_AREA),
        'blur1px': lambda image: perturb(image, 'haze')[0],
        'warm': lambda image: perturb(image, 'warm')[0],
        'cool': lambda image: perturb(image, 'cool')[0],
    }
    results = {}
    for name, transform in variants.items():
        report = benchmark(cases, lambda image: infer(transform(image)))
        results[name] = report['lastPerSeries']['experiment']
        print(name, results[name], flush=True)
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('parts', type=Path, nargs='+', help='All ZIP parts of one local Score06 export')
    parser.add_argument('--stress', action='store_true', help='Repeat on five variations of each photo')
    options = parser.parse_args()
    cv.setNumThreads(1)
    arc = load(BIN / 'visibility.dll')
    cases = load_cases(options.parts)

    def run(image):
        return recognize(image, arc, rings=True)

    report = benchmark(cases, run)
    for row in report['attempts']:
        print(row['frame'], 'last' if row['last'] else 'earlier', row['expected'],
              row['archive']['scores'], '->', row['experiment']['scores'])
    for key, summary in report['lastPerSeries'].items():
        print(key, summary, flush=True)
    if options.stress:
        report['stress'] = stress_checks(cases, run)
    save(LOCAL / 'diary-score06/benchmark.json', report)
