"""Spatial pooling of score proposals from deterministic transforms of one photograph."""
import math
from statistics import median
from time import perf_counter

from augment import VIEWS
from capture import OUT, read, require, save
from score import proposal, scored


def modes(items, H, radius=9):
    # Fit a local median with one vote per rendering. No expected output count.
    pending = list(items)
    groups = []
    while pending:
        options = []
        for seed in pending:
            center = seed['xy']
            for _ in range(2):
                neighbors = {}
                for p in sorted(pending, key=lambda a: math.dist(a['xy'], center)):
                    if math.dist(p['xy'], center) <= radius:
                        neighbors.setdefault(p['view'], p)
                xy = list(zip(*(p['xy'] for p in neighbors.values())))
                if not xy:
                    break
                center = list(map(median, xy))
            if not neighbors:
                continue
            votes = list(neighbors.values())
            direct = sum(p['direct'] for p in votes)
            error = sum(math.dist(p['xy'], center) for p in votes)
            options.append(((len(votes), direct, -error), votes))
        (count, direct, _), votes = max(options, key=lambda item: item[0])
        pt = list(map(median, zip(*(p['pt'] for p in votes))))
        spread = median(math.dist(p['xy'], votes[0]['xy']) for p in votes)
        spot = proposal(H, pt, f'Повторов {count}, из них обычных {direct}', 5 + spread)
        groups.append(dict(**spot, votes=count, directVotes=direct))
        pending = [p for p in pending if p not in votes and math.dist(spot['xy'], p['xy']) > radius]
    return groups


def fuse(runs):
    H = runs['base']['raw']['calibration']['H']
    start = perf_counter()
    pool = [dict(p, view=key) for key, run in runs.items()
            for p in scored(run['raw'], H, run.get('inverse'))]
    all_modes = modes(pool, H)
    majority = [p for p in all_modes if p['votes'] > len(runs) / 2]
    supported = [p for p in all_modes if p['votes'] >= 3 and p['directVotes']]
    total = sum(v['wallMS'] + v.get('prepareMS', 0) for v in runs.values())
    total += (perf_counter() - start) * 1000
    return dict(pool=pool, groups=all_modes, majority=majority, supported=supported, ms=total)


def collect(f):
    runs = {v: read(OUT / 'runs' / v / f"{f['frame']}.json") for v in ('base', *VIEWS)}
    require(all(runs[v]['source'] == f['png'] for v in VIEWS), 'Wrong source rendering')
    return fuse(runs)


if __name__ == '__main__':
    data = [collect(f) for f in read(OUT / 'inputs.json')['frames']]
    save(OUT / 'consensus.json', data)
    from audit import baseline, calculate, summarize
    frames = baseline()
    for f, row in zip(frames, data, strict=True):
        for k in ('majority', 'supported'):
            f['results'][k] = calculate(row[k], f['truth'], row['ms'])
    save(OUT / 'consensus-metrics.json', dict(summary=summarize(frames), frames=frames))
