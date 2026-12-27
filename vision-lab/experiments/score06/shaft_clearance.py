"""Verify a proposed grade against the visible shaft and nearby print."""
import math

import numpy as np

from geometry import matches_ink
from print_divider import _radial_samples


# In polar coordinates each row runs radially outwards, one column per
# quarter millimetre. Column 32 is the nominal ring, columns 12..52 span ±5 mm.
# Five rays through the core and twenty on either side outside the shaft.
_SIDE = np.arange(4.5, 14.01, .5)
_ARCS = np.r_[-_SIDE, _SIDE, -1:1.01:.5]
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
