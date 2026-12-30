"""Verify a proposed grade against the visible shaft and nearby print."""
import math

import numpy as np

from geometry import matches_ink
from print_divider import _radial_samples
from score import paper_mm, project


# In polar coordinates each row runs radially outwards, one column per
# quarter millimetre. Column 32 is the nominal ring, columns 12..52 span ±5 mm.
# Five rays through the core and twenty on either side outside the shaft.
_SIDE = np.arange(4.5, 14.01, .5)
_ARCS = np.r_[-_SIDE, _SIDE, -1:1.01:.5]
_NEAR = np.arange(3., 4.5, .5)
_GOLD_ARCS = np.r_[_ARCS, -_NEAR, _NEAR]
_OFFSETS = np.arange(-8, 14.01, .25)


def _contrast(samples, light, radius):
    # Compare ink 1.25 mm to either side. A fine line needs a dip between
    # bright flanks. A colour change needs the expected signed transition.
    b, g, r = samples.astype(int).transpose(2, 0, 1)
    if radius == 40:
        signal, minimum = g-b, 65
    elif radius == 80:
        signal, minimum = r-b, 140
    elif radius == 120:
        signal, minimum = b-r, 80
    elif radius == 160:
        signal, minimum = -light, 90
    else:
        return np.minimum(light[:, 7:48], light[:, 17:58])-light[:, 12:53], 12
    return signal[:, 7:48]-signal[:, 17:58], minimum


def _peaks(contrast):
    # On a sharp colour step the maximum is a plateau. Its leading edge
    # would place the stripe too far inward, making a false gap possible.
    peak = contrast.max(axis=1)
    best = contrast == peak[:, None]
    middle = np.rint((best @ np.arange(contrast.shape[1]))/best.sum(axis=1)).astype(int)
    # Distinct equally strong lines cannot certify a point between them.
    good = best[np.arange(len(peak)), middle]
    return middle, np.where(good, peak, 0)


def _line(contrast, minimum, light, radius):
    # Search ±5 mm. An obscured arc can be replaced by a longer clear
    # one, but two visibly disagreeing arcs cannot certify the grade.
    peaks, strength = _peaks(contrast)
    idx = np.arange(len(peaks))
    ok = ((strength >= minimum) &
          (light[idx, peaks+7] > (12 if radius == 160 else 110)) &
          (light[idx, peaks+17] > (12 if radius == 120 else 110)))
    sides = []
    for data, valid in zip(np.split(peaks[:40], 2), np.split(ok[:40], 2)):
        values = data[valid]
        if len(values) >= 10:
            values = values[abs(values-np.median(values)) <= 3]
            if len(values) >= 10:
                sides.append((len(values), np.median(values)+12))
    if not sides or (len(sides) == 1 and sides[0][0] < 14):
        return None
    if len(sides) == 2 and abs(sides[0][1]-sides[1][1]) > 6:
        return None
    return sum(s[1] for s in sides)/len(sides), len(sides)


def _gap(samples, light, contrast, minimum, line, radius, edge, centre):
    # A number printed near the ten ring may be stronger than the line.
    # Follow the same arc through the gap instead of taking any dark peak.
    first, end = max(12, math.ceil(line-4)), min(53, math.floor(line+4)+1)
    section = contrast[:, first-12:end-12]
    peaks, strength = _peaks(section)
    visible = first+peaks[strength >= minimum]
    if len(visible) < 4 or np.ptp(visible) > 4:
        return False
    mid = round(float(np.median(visible)))
    if edge-_OFFSETS[mid] < .5:
        return False
    strip = samples[:, mid+4:mid+7].reshape(-1, 3)
    core = np.median(light[:, centre-2:centre+3])
    return (strip.max(axis=1).min() >= max(125, core+55) and
            matches_ink(strip, np.full(len(strip), radius//40)).all())


def _overlap(samples, light, line, sides, radius, centre, margin, paper_level):
    # Trace the dark core outwards from the contact, never a loose fibre.
    # All five rays must already be dark 1.5 mm inside the visible line.
    # Check darkness relative to exposed print, allowing for shaft reflections.
    # At the radius the off-axis rays can already graze bright paper.
    rim = centre+round(4*margin)
    core = light[:, centre-8:rim]
    if (centre-line > 4*(margin-.5) or core.max() > min(105, paper_level/2)
            or 3*np.median(core) > paper_level or np.median(light[:, rim]) > 105):
        return False
    near = np.where(light[:, :centre+1] > 105, np.arange(centre+1), -1).max(axis=1)
    if near.max()+.5 > min(line-6, centre-3*margin):
        return False
    if near.min() >= 4 and centre-near.min()-.5 <= 8*margin and np.ptp(near) <= 5:
        rows = np.arange(5)
        contrast = light[rows, near-3]-light[rows, near+3]
        # The exposed paper before the lip must be uniform. A shadow,
        # ragged hole or detached white fibres can otherwise look like a cap.
        paper = samples[rows, near-4]
        if contrast.min() < (100 if sides == 1 else 80) or np.ptp(paper, axis=0).max() > 50:
            return False
        if radius == 120:  # Dark ink outside blue cannot expose a bright lip.
            return sides == 2
        outer = light[:, centre+12:centre+round(12*margin)+1]
        return np.median(outer.max(axis=1)) >= 130
    # A shaft pointing towards the bull can hide the inner lip. For a fine
    # line require a compact, sharply closed cap on the opposite side.
    if radius % 40 == 0 or near.max() >= line-16:
        return False
    far = np.argmax(light[:, centre:] >= 115, axis=1)
    return far.min() >= 4*margin and far.max() <= 4*(margin+2) and np.ptp(far) <= 3


def _outer_ink(light, line):
    """Measure the outside half of a thin printed line, up to 0.5 mm."""
    j = round(line)
    rows = light[:40]
    middle = rows[:, j]
    good = np.minimum(rows[:, j-5], rows[:, j+5])-middle > 12
    if good.sum() < 12:
        return None
    # A full threshold step brackets the half-depth crossing.
    half = (middle+rows[:, j+5])/2
    width = np.where(rows[:, j+1] >= half, .125,
                     np.where(rows[:, j+2] >= half, .375, .5))
    return (j-32)*.25 + float(np.median(width[good]))


def _gold_edge(samples, light, peaks):
    """Follow a bent gold/red divider up to the nearest intact print."""
    # Add the three rays just outside the nominal core to each side.
    order = np.r_[45:48, 0:20, 48:51, 20:40]
    best, strength = _peaks(peaks)
    col = best + 12
    valid = ((strength >= 65) & (light[np.arange(len(col)), col-5] >= 100) &
             (light[np.arange(len(col)), col+5] >= 100))
    for band, step in enumerate((-5, 5)):
        valid &= matches_ink(samples[np.arange(len(col)), col+step], np.full(len(col), band))
    halves = np.split(order, 2)
    sides = [idx[valid[idx]] for idx in halves]
    arcs = []
    for side, idx in enumerate(sides):
        x = np.flatnonzero(valid[halves[side]])*.5+3
        if len(x) < 7 or x[0] > 6:
            continue
        # Use the first 4 mm of clean ink. More distant arcs can lie
        # on a different fold, even when the global projection fits.
        close = idx[x <= x[0]+4]
        y = (col[close]-32)*.25
        if len(y) >= 7 and np.ptp(y) <= 1:
            arcs.append((side, np.median(y), x[:len(y)], y, close))
    if len(arcs) == 2:
        a, b = arcs[0][1], arcs[1][1]
        return (a+b)/2 if abs(a-b) <= 2 else None
    if not arcs:
        return None
    side, level, x, y, idx = arcs[0]
    slope = ((x-x.mean()) @ (y-y.mean())) / np.sum((x-x.mean())**2)
    if abs(slope) > .15 or np.std(y-slope*x) > .2:
        return None
    # Extrapolate a single arc only with corroborating ink on the other side.
    if abs(level) >= 1 and np.any(abs((col[sides[1-side]]-32)*.25-level) <= 1):
        return float(np.clip(y.mean()-slope*x.mean(), -4, 4))
    if level > 0 and len(idx) == 9 and np.ptp(y) <= .5 and x[0] <= 4:
        profile = np.median(light[idx[:, None], col[idx, None]+[1, 2, 5]], axis=0)
        if profile[2]-profile[0] > 55 and profile[2]-profile[1] >= 25:
            return level+.5
    return None


def measured_boundary(image, matrix, unit, mark, trace, margin):
    """Recheck a disputed primary grade, keeping both choices available."""
    xy = np.asarray(mark['xy'])
    d = math.hypot(*xy)
    offset = mark.get('ringOffsetMm', 0)
    tolerance = mark.get('uncertaintyMm', 5)
    radius = 20*round((d-margin-offset)/20)
    edge = d-radius-margin
    delta = edge-offset
    if (not 2.5 <= margin <= 4 or unit*margin < 4 or not 20 <= radius <= 120 or
            abs(delta) >= tolerance or tolerance < 2 or abs(edge) > 5):
        return None
    arcs = _GOLD_ARCS if radius == 40 else _ARCS
    samples = _radial_samples(image, matrix, xy, radius, arcs, _OFFSETS, require_inside=True)
    if samples is None:
        return None
    light = samples.max(axis=2).astype(int)
    centre = round(32+4*(d-radius))
    core = light[40:45]
    contrast, minimum = _contrast(samples, light, radius)
    if radius == 40:
        gold = _gold_edge(samples, light, contrast)
        if (gold is not None and abs(gold) <= 4 and abs(edge-gold) < tolerance and
                (edge <= gold) != (delta <= 0)):
            return mark['pt'], gold
    if trace is None or math.dist(mark['pt'], trace.tip) > .5:
        return None
    if np.median(core[:, centre-4:centre+5]) > 75:
        return None
    line, sides = _line(contrast, minimum, light, radius) or (32, 0)
    lip = np.where(core[:, :centre+1] > 105, np.arange(centre+1), -1).max(axis=1)
    gap = (lip+.5-line)/4
    rows = np.arange(5)
    sharp = (core[rows, np.maximum(0, lip-3)]-core[rows, lip+3]).min()
    fine = radius % 40 != 0
    # The outer edge belongs to the higher grade. A shaft covering the
    # inside lip needs the same line on both sides to use this estimate.
    if (fine and delta > 0 and sides and line >= 34 and
            ((sharp > 60 and gap.max() <= .5 and np.ptp(gap) <= 1.25)
             or (sides == 2 and np.median(gap) < -1))):
        ink = _outer_ink(light, line)
        if ink is not None and edge <= ink <= min(4, edge+tolerance):
            return mark['pt'], ink
    if np.ptp(gap) > 1 or sharp <= 70:
        return None
    # When the shaft crosses the radius almost at right angles, its edge
    # is visible in the radial scan. An axial silhouette can hide the lip.
    direction = paper_mm(matrix, trace.tip+unit*trace.axis)-xy
    cosine = direction @ xy / max(1e-8, d*np.linalg.norm(direction))
    width = (centre-lip-.5)/4
    limit = 2.
    if delta > 0:
        # A slanted end can cover the line at its leading corner while
        # the initial centre falls a radius behind. Require a sharp,
        # continuous edge reaching the printed line to within one sample.
        if (fine and sides and -.7 <= cosine <= -.25 and sharp > 85 and
                gap.max() <= .25 and np.median(gap) <= -.25):
            limit = margin+.5
        elif (abs(cosine) > .5 or not (sides or (fine and abs(edge) < 1)) or
                not margin-.5 <= np.median(width) <= margin+2 or
                np.median(gap) > -.375 or gap.max() > 0):
            return None
    elif sides != 2 or gap.min() < .375 or width.min() < 1.25 or sharp <= 90:
        return None
    # Locate the centre one physical radius beyond the observed edge.
    boundary = (line-32)/4
    shift = float(np.median(gap))+boundary-edge
    if abs(shift) > limit or abs(boundary) > 4 or abs(np.median(gap)) >= tolerance:
        return None
    return project(np.linalg.inv(matrix), xy*(1+shift/d)/200), boundary


def verified_tolerance(image, matrix, unit, xy, margin, offset, tolerance, uncertain, outer):
    """Reduce only the grading tolerance, never move a point or change its score."""
    distance = math.hypot(*xy)
    edge = distance-margin
    radius = 20*round((edge-offset)/20)
    delta = edge-offset-radius
    if (not 2.5 <= margin <= 4 or unit*margin < 3.5 or not 20 <= radius < outer or
            radius == 140 or abs(delta) > tolerance or abs(delta) >= 5 or tolerance > 5):
        return tolerance
    if delta > 0:
        if radius == 120 or delta <= .25 or (uncertain and unit < 3):
            return tolerance
    elif uncertain or radius == 160 or delta > -1:
        return tolerance
    centre = round(32+4*(distance-radius))
    if not 8 <= centre < len(_OFFSETS)-round(4*margin):
        return tolerance
    samples = _radial_samples(image, matrix, xy, radius, _ARCS, _OFFSETS, require_inside=True)
    if samples is None:
        return tolerance
    light = samples.max(axis=2).astype(int)
    contrast, minimum = _contrast(samples, light, radius)
    result = _line(contrast, minimum, light, radius)
    if result is None:
        return tolerance
    line, sides = result
    if delta > 0:
        if _gap(samples[-5:], light[-5:], contrast[-5:], minimum, line, radius, edge-radius, centre):
            return .25
    elif _overlap(samples[-5:], light[-5:], line, sides, radius, centre, margin,
                  np.median(light[:40, 12:53].max(axis=1))):
        return 1.
    return tolerance
