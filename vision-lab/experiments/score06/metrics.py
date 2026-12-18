"""One-to-one evaluation of score sheets. All coordinates and errors are in mm."""

import math
import statistics


def _assignment(cost):
    """Rectangular Hungarian algorithm, with at least as many columns as rows."""
    n, m = len(cost), len(cost[0])
    # Integer costs (including exact priority bits) stay integral. Spatial
    # assignments with floating-point distances promote these as needed.
    u, v = [0] * (n + 1), [0] * (m + 1)
    owner = [0] * (m + 1)
    for row in range(1, n + 1):
        # Column zero is the root of the augmenting path for this row.
        owner[0] = row
        col = 0
        used = [False] * (m + 1)
        slack = [math.inf] * (m + 1)
        parent = [0] * (m + 1)
        while owner[col]:
            used[col] = True
            i = owner[col]
            delta, nxt = math.inf, 0
            for j in range(1, m + 1):
                if used[j]:
                    continue
                gap = cost[i - 1][j - 1] - u[i] - v[j]
                if gap < slack[j]:
                    slack[j], parent[j] = gap, col
                if slack[j] < delta:
                    delta, nxt = slack[j], j
            for j in range(m + 1):
                if used[j]:
                    u[owner[j]] += delta
                    v[j] -= delta
                else:
                    slack[j] -= delta
            col = nxt
        while col:
            owner[col] = owner[parent[col]]
            col = parent[col]
    return [(j - 1, i - 1) for j, i in enumerate(owner[1:], 1) if i]


def _point(record):
    x, y = record["xy"]
    if not (math.isfinite(x) and math.isfinite(y)):
        raise ValueError("Non-finite score-sheet coordinates")
    return x, y


def evaluate(pred, truth, gate=10):
    """Maximize pair count within the inclusive gate, then minimize total error."""
    if not math.isfinite(gate) or gate < 0:
        raise ValueError("Expected a finite nonnegative gate in mm")
    points = [_point(p) for p in pred]
    labels = [_point(t) for t in truth]
    if not points or not labels:
        return dict(pairs=[], fp=list(range(len(points))), fn=list(range(len(labels))))
    # One unmatched label costs more than every possible accepted error combined.
    # A dummy column per label means no forbidden edge is ever needed.
    penalty = (len(labels) + 1) * max(1.0, gate)
    if not math.isfinite(penalty):
        raise ValueError("Gate is too large for assignment")
    cost = []
    for label in labels:
        errors = (math.dist(label, p) for p in points)
        cost.append([d if d <= gate else math.inf for d in errors] + [penalty] * len(labels))
    pairs = []
    fp = set(range(len(points)))
    fn = set(range(len(labels)))
    for i, j in _assignment(cost):
        if i >= len(points):
            continue
        lo, hi = truth[j]["target"]
        pairs.append(dict(pred=i, truth=j, mm=cost[j][i], ok=bool(lo <= pred[i]["score"] <= hi),
                          exactScore=bool(lo == hi), approx=truth[j]["precision"] == "approximate"))
        fp.remove(i)
        fn.remove(j)
    return dict(pairs=pairs, fp=sorted(fp), fn=sorted(fn))


def stats(records):
    """Pool pairs before computing rates or percentiles. Undefined values are null."""
    pairs = []
    fp = fn = 0
    for record in records:
        pairs.extend(record["pairs"])
        fp += len(record["fp"])
        fn += len(record["fn"])
    tp = len(pairs)
    errors = sorted(p["mm"] for p in pairs)
    p95 = None
    if errors:
        pos = (tp - 1) * 0.95
        left, right = errors[math.floor(pos)], errors[math.ceil(pos)]
        p95 = left + (right - left) * (pos - math.floor(pos))
    return dict(
        tp=tp, fp=fp, fn=fn,
        precision=tp / (tp + fp) if tp + fp else None,
        recall=tp / (tp + fn) if tp + fn else None,
        f1=2 * tp / (2 * tp + fp + fn) if tp + fp + fn else None,
        meanMM=statistics.fmean(errors) if errors else None,
        medianMM=statistics.median(errors) if errors else None,
        p95MM=p95,
        within=sum(p["ok"] for p in pairs),
        exactScores=sum(p["exactScore"] for p in pairs),
        correctExactScores=sum(p["exactScore"] and p["ok"] for p in pairs),
        approxTP=sum(p["approx"] for p in pairs),
    )
