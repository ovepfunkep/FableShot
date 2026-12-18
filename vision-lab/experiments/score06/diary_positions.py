"""Position-only diagnostic for diary entries, separate from verified pixel labels."""
import math
import statistics

import numpy as np

from metrics import _assignment
from score import paper_mm

_GATE_MM = 10
_RADIUS_MM = 200


def _pair(value):
    if isinstance(value, np.ndarray):
        value = value.tolist()
    if not isinstance(value, (tuple, list)) or len(value) != 2:
        return None
    try:
        if all(isinstance(v, (int, float, np.integer, np.floating)) and not isinstance(v, bool) and math.isfinite(v)
               for v in value):
            return [float(v) for v in value]
    except OverflowError:
        return None
    return None


def _normalized(pair):
    xy = _pair(pair)
    # Allow line contact slightly outside the rim for all supported profiles.
    return xy if xy and math.hypot(*xy) <= 1.05 + 1e-9 else None


def diary_points(shots):
    """Preserve shot indices, including missing or malformed optional coordinates."""
    points = []
    for shot in shots:
        point = shot.get('point')
        points.append(_normalized([point.get('x'), point.get('y')]) if isinstance(point, dict) else None)
    return points


def compare_positions(photo, output):
    """Maximise the number of nearby pairs, then minimise total distance, ignoring scores."""
    diary = {}
    for index, value in enumerate(photo.get('diaryPoints') or []):
        xy = _normalized(value)
        if xy is not None:
            diary[index] = [v * _RADIUS_MM for v in xy]
    if not diary or output.get('H') is None or output.get('status') == 'registration_failed':
        return None
    try:
        matrix = np.asarray(output['H'], dtype=float).reshape(3, 3)
        if not np.isfinite(matrix).all() or np.linalg.matrix_rank(matrix) != 3:
            return None
    except (ValueError, TypeError, OverflowError, np.linalg.LinAlgError):
        return None

    proposals = output.get('proposals') or []
    cost = []
    # Keep the smaller, bounded proposal set on the row axis. A dummy match
    # costs more than every accepted distance combined.
    penalty = (len(proposals) + 1) * _GATE_MM
    for proposal in proposals:
        xy = _pair(proposal.get('xy'))
        if xy is None and (pt := _pair(proposal.get('pt'))) is not None:
            try:
                xy = paper_mm(matrix, pt)
            except ValueError:
                xy = None
        distances = [math.dist(xy, point) if xy else math.inf for point in diary.values()]
        cost.append([d if d <= _GATE_MM else math.inf for d in distances] + [penalty] * len(proposals))

    indices = list(diary)
    pairs = [dict(pred=i, diary=indices[j], mm=cost[i][j])
             for j, i in (_assignment(cost) if cost else []) if j < len(indices)]
    return dict(gateMM=_GATE_MM, pairs=pairs,
                unmatchedPred=sorted(set(range(len(proposals))) - {p['pred'] for p in pairs}),
                unmatchedDiary=sorted(diary.keys() - {p['diary'] for p in pairs}),
                meanMM=statistics.fmean(p['mm'] for p in pairs) if pairs else None)
