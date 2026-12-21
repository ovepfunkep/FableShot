"""Position-only diagnostic for diary entries, separate from verified pixel labels."""
import math
import statistics

import numpy as np

from metrics import _assignment
from score import paper_mm
from target_profile import FACES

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


def diary_points(shots, target=None):
    """Preserve shot indices, including missing or malformed optional coordinates."""
    points = []
    for shot in shots:
        point = shot.get('point')
        xy = _normalized([point.get('x'), point.get('y')]) if isinstance(point, dict) else None
        if xy and target and FACES[target['profileId']].vertical:
            spot = shot.get('spot')
            xy = [*xy, spot] if type(spot) is int and spot in (0, 1, 2) else None
        points.append(xy)
    return points


def compare_positions(photo, output):
    """Maximise the number of nearby pairs, then minimise total distance, ignoring scores."""
    diary = {}
    spec = photo.get('target') or {}
    scale = spec.get('diameterMm', 400) / 400
    face = FACES.get(spec.get('profileId'))
    vertical = face and face.vertical
    for index, value in enumerate(photo.get('diaryPoints') or []):
        spot = None
        if vertical:
            if not isinstance(value, list) or len(value) != 3 or type(value[2]) is not int or value[2] not in (0, 1, 2):
                continue
            spot, value = value[2], value[:2]
        xy = _normalized(value)
        if xy is not None:
            diary[index] = (spot, [v * _RADIUS_MM for v in xy])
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
                spot = proposal.get('spot')
                local = output['spotMatrices'][spot] if spot is not None else matrix
                xy = paper_mm(local, pt)
            except (ValueError, KeyError, TypeError, IndexError):
                xy = None
        distances = [scale * math.dist(xy, point) if xy and proposal.get('spot') == spot else math.inf
                     for spot, point in diary.values()]
        cost.append([d if d <= _GATE_MM else math.inf for d in distances] + [penalty] * len(proposals))

    indices = list(diary)
    pairs = [dict(pred=i, diary=indices[j], mm=cost[i][j])
             for j, i in (_assignment(cost) if cost else []) if j < len(indices)]
    return dict(gateMM=_GATE_MM, pairs=pairs,
                unmatchedPred=sorted(set(range(len(proposals))) - {p['pred'] for p in pairs}),
                unmatchedDiary=sorted(diary.keys() - {p['diary'] for p in pairs}),
                meanMM=statistics.fmean(p['mm'] for p in pairs) if pairs else None)
