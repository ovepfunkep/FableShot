"""One registered sports sheet. Pixel centres -> paper mm. X right, Y down."""
import math
import numpy as np


def project(matrix, pt):
    x, y, z = np.asarray(matrix).reshape(3, 3) @ [*pt, 1.]
    if not np.isfinite([x, y, z]).all() or abs(z) < 1e-10:
        raise ValueError('Invalid projection')
    return [float(x / z), float(y / z)]


def paper_mm(H, pt):
    return [v * 200 for v in project(H, pt)]


def grade(radius_mm, mark_radius_mm=3):
    # A circular mark touching a line counts inwards.
    return next((11 - i for i in range(1, 11) if radius_mm <= 20 * i + mark_radius_mm + 1e-7), 0)


def grading_radius(point):
    # A warped sheet can shift the local divider. Keep the actual position
    # in the global projection for overlays and distance comparisons.
    return math.hypot(*point['xy']) - point.get('ringOffsetMm', 0)


def proposal(H, pt, note, uncertainty=5, *, ring_offset=0):
    xy = paper_mm(H, pt)
    point = dict(pt=pt, xy=xy, note=note)
    if ring_offset:
        point['ringOffsetMm'] = ring_offset
    r = grading_radius(point)
    return dict(point, score=grade(r),
                range=[grade(r + uncertainty), grade(max(0, r - uncertainty))])


def scored(raw, H, inverse=None):
    points = []
    if not raw.get('calibration', {}).get('scoringEligible'):
        return points
    for c in raw['candidates']:
        pt = c['contactPx']
        if pt is None or c['contactState'] not in ('visible', 'visible_unassigned'):
            continue
        direct = c['contactState'] == 'visible'
        if inverse is not None:
            pt = project(inverse, pt)
        item = proposal(H, pt, 'Обычная отметка' if direct else 'Только на проверку')
        if inverse is None:
            if c['score'] != item['score']:
                raise ValueError('Unexpected scoring profile')
            item['range'] = [min(c['scoreRange']), max(c['scoreRange'])]
        points.append(dict(**item, direct=direct))
    return points
