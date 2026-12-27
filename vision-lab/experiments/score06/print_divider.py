"""Check local registration of printed lines and changes of ink."""
import math

import cv2 as cv
import numpy as np

from geometry import matches_ink
from paper import HALF, SCALE


def _radial_samples(image, matrix, xy, radius, arc, offsets, *, require_inside=False):
    angles = math.atan2(xy[1], xy[0]) + arc / radius
    unit = np.stack((np.cos(angles), np.sin(angles)), axis=1)
    rays = unit[:, None] * (radius + offsets[None, :, None]) / 200
    grid = cv.perspectiveTransform(rays, np.linalg.inv(matrix))
    if require_inside:
        # A clipped scan is not evidence of dark shaft material.
        ends = grid[:, [0, -1]]
        if np.any(ends < 0) or np.any(ends >= np.array(image.shape[1::-1])-1):
            return None
    return cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR)


def _colour_boundary(image, matrix, xy, radius, *, wide=False):
    # Inspect untouched arcs on both sides, skipping the mark and its rim.
    arc = np.arange(8, 33) if wide else np.arange(8, 16.01, .5)
    offsets = np.arange(-8, 8.01, .25)
    samples = _radial_samples(image, matrix, xy, radius, np.r_[-arc, arc], offsets)
    colours = samples.reshape(-1, 3)
    light = colours.max(axis=1)

    def support(band):
        lit = light > (35 if band == 3 else 100)
        ink = matches_ink(colours, np.full(len(colours), band)) & lit
        cumulative = np.cumsum(ink.reshape(samples.shape[:2]), axis=1)
        return cumulative[:, 12:] - cumulative[:, :-12]

    # Three millimetres of the expected ink on each side of the change.
    band = radius // 40
    votes = support(band-1)[:, :-12] + support(band)[:, 12:]
    peak = votes.max(axis=1)
    best = votes == peak[:, None]
    estimates = (best @ (offsets[12:-12] + .125)) / best.sum(axis=1)
    if wide:
        # A tear can hide one or both short arcs. Fit the local slope on
        # a wider interval with independent support on either side.
        x = np.r_[-arc, arc].astype(float)
        keep = peak >= 21
        for limit in (1.5, 1., None):
            if min(np.sum(keep & (x < 0)), np.sum(keep & (x > 0))) < 8:
                return None
            a, b = x[keep], estimates[keep]
            slope = (len(a)*(a@b)-a.sum()*b.sum())/(len(a)*(a@a)-a.sum()**2)
            shift = (b.sum()-slope*a.sum())/len(a)
            if limit is not None:
                keep &= abs(estimates - slope*x - shift) <= limit
        # A displaced circle has a first-order sinusoidal radial error.
        # Prefer it only when curvature explains most of the residual.
        angle = a/radius
        design = np.column_stack((np.ones_like(a), np.sin(angle), np.cos(angle)-1))
        fit = np.linalg.lstsq(design, b, rcond=None)[0]
        linear = b - slope*a - shift
        curved = b - design@fit
        if (math.hypot(*fit[1:]) < .15*radius and
                curved@curved < .5*(linear@linear) and np.std(linear) > .2):
            shift = fit[0]
            linear = curved
        # A local correction must be larger than both the sampling step
        # and the scatter of the observed transitions around the model.
        if abs(slope) <= .1 and max(.25, 3*np.sqrt(np.mean(linear**2))) <= abs(shift) <= 4:
            return float(shift)
        return None
    sides = []
    for values, counts in zip(np.split(estimates, 2), np.split(peak, 2)):
        reliable = values[counts >= 21]
        if len(reliable) <= len(arc) // 2 or np.std(reliable) > .5:
            return None
        sides.append(float(np.median(reliable)))
    shift = sum(sides) / 2
    if abs(sides[0] - sides[1]) > .75 or abs(shift) > 4:
        return None
    return shift


def colour_offset(image, matrix, xy):
    """Signed displacement in mm of a reliable nearby colour boundary."""
    distance = math.hypot(*xy)
    radius = 40 * round(distance / 40)
    if radius not in (40, 80) or abs(distance - radius - 3) > 5:
        return 0.
    shift = _colour_boundary(image, matrix, xy, radius)
    return shift if shift is not None and abs(shift) >= 1 else 0.


def _clear_ink(image, matrix, xy, radius, shift):
    # Even well registered rings can be torn immediately next to the shaft.
    # For an apparent touch, check the two short arcs beside the contact.
    # For an apparent miss, require an intact strip directly in the gap.
    near = math.hypot(*xy) <= radius + shift + 1
    arc = np.arange(4.5, 8.01, .5)
    along = np.r_[-arc, arc] if near else np.arange(-1, 1.01, .5)
    colours = _radial_samples(image, matrix, xy, radius, along, shift + np.array([-1.5, -1., 1., 1.5]))
    bands = np.tile(radius//40 + np.array([-1, -1, 0, 0]), len(along))
    samples = colours.reshape(-1, 3)
    ok = matches_ink(samples, bands) & (samples.max(axis=1) > np.where(bands == 3, 35, 100))
    if near:
        return np.min(ok.reshape(2, -1).mean(axis=1)) >= .75
    return ok.all()


def _line_samples(image, matrix, xy, radius, arc):
    offsets = np.arange(-6, 6.01, .25)
    samples = _radial_samples(image, matrix, xy, radius, arc, offsets)
    light = samples.max(axis=2).astype(float)
    if radius == 140:  # white line on the black band
        light = 255 - light
    flanks = np.minimum(light[:, 8:], light[:, :-8])
    contrast = flanks - light[:, 4:-4]
    best = np.argmax(contrast, axis=1)
    index = np.arange(len(best)), best
    valid = (contrast[index] > 28) & (flanks[index] > 100)
    return offsets[4:-4][best], valid


def _inner_divider(image, matrix, xy):
    """Estimate a small displacement of the ten ring even if one arc is hidden."""
    angle = np.arange(-120, 120)*math.pi/120
    offsets, valid = _line_samples(image, matrix, xy, 20, 20*angle)
    # A translated circle shifts each radius by the projection of the
    # centre displacement on its ray. Angle zero points towards the shaft.
    rays = np.column_stack((np.ones_like(angle), np.cos(angle), np.sin(angle)))
    good = valid
    for limit in (1.25, .75, .5):
        if good.sum() < len(angle)//4:
            return 0.
        model = np.linalg.lstsq(rays[good], offsets[good], rcond=None)[0]
        error = rays @ model - offsets
        good = valid & (abs(error) <= limit)
    shift = model[0] + model[1]
    # A single short arc can give a good fit to a displaced circle.
    # Require at least a quarter of the line, spanning both halves, and
    # a shift larger than two raster steps and three times the RMS error.
    seen = np.flatnonzero(good)
    # Near the limit of our ±5 mm scan an arc can be truncated. Accept
    # that displacement only if most of the circumference was measured.
    displacement = math.hypot(*model[1:])
    if (len(seen) < max(len(angle)//4, .8*valid.sum()) or
            np.diff(np.r_[seen, seen[0]+len(angle)]).max() >= len(angle)//2 or
            abs(model[0]) > 1 or displacement > 5 or
            (max(displacement, abs(shift)) > 4 and len(seen) < 2*len(angle)//3) or
            np.mean(error[good]**2) > min(.3**2, shift**2/9) or not .5 <= abs(shift) <= 5):
        return 0.
    return float(np.clip(shift, -4, 4))


def sloping_divider(image, matrix, xy):
    """Interpolate a partially obscured printed line across a warped patch."""
    distance = math.hypot(*xy)
    radius = 20 * round(distance / 20)
    if radius == 20 and abs(distance-23) <= 6:
        return _inner_divider(image, matrix, xy)
    if radius not in (60, 100, 140, 180) or abs(distance-radius-3) > 4:
        return 0.
    # In polar coordinates a circle is flat. A locally tilted sheet gives
    # a smooth slope, so the two visible pieces may have different offsets.
    arc = np.arange(4.5, 30.5, .5)
    arc = np.r_[-arc, arc]
    offsets, valid = _line_samples(image, matrix, xy, radius, arc)
    x, y = arc[valid], offsets[valid]
    if len(x) < 24:
        return 0.
    good = np.ones(len(x), bool)
    for limit in (1., .75, .5):
        if min(np.sum(good & (x < 0)), np.sum(good & (x > 0))) < 6:
            return 0.
        slope, shift = np.polyfit(x[good], y[good], 1)
        error = abs(y-x*slope-shift)
        good = error <= limit
    if (good.mean() < .7 or good.sum() < 24 or
            min(np.sum(good & (x < 0)), np.sum(good & (x > 0))) < 6 or
            abs(slope) > .1 or not 1 <= abs(shift) <= 4 or
            np.std((y-x*slope)[good]) > .3):
        return 0.
    return float(shift)


def _blue_edge(image, matrix, xy):
    """Interpolate the blue-to-black transition from the colour drop on both flanks."""
    arc = np.arange(4, 14, .5)
    samples = _radial_samples(image, matrix, xy, 120, np.r_[-arc, arc], np.arange(-6, 6.01, .25))
    blue = samples[:, :, 0].astype(float) - samples[:, :, 2]
    inner, outer = np.median(blue[:, :8], axis=1), np.median(blue[:, -8:], axis=1)
    # The midpoint of the two measured colours is invariant to a common
    # change of exposure. Reject holes and multiple crossings of the edge.
    mask = blue > ((inner+outer)/2)[:, None]
    # Black ink must still be visible. A clipped blue disk borders the
    # black padding of remap, which cannot establish a scoring boundary.
    ink = np.median(samples[:, -8:].max(axis=2), axis=1)
    good = ((inner > 80) & (abs(outer) < 35) & (ink > 35) & (ink < 140)
            & (np.count_nonzero(np.diff(mask, axis=1), axis=1) == 1))
    shifts = (mask.sum(axis=1)-.5)*.25-6
    sides = []
    for data, keep in zip(np.split(shifts, 2), np.split(good, 2)):
        if keep.sum() < 15 or np.std(data[keep]) > .5:
            return 0.
        sides.append(np.median(data[keep]))
    shift = sum(sides)/2
    return float(shift) if abs(sides[0]-sides[1]) <= 1 and 1 <= abs(shift) <= 4 else 0.


def shaft_divider(image, matrix, xy, tolerance):
    """Local shift and uncertainty in mm, for the shaft-only experiment."""
    distance = math.hypot(*xy)
    radius = 20 * round(distance / 20)
    # Clear print reduces registration uncertainty, not the uncertainty
    # of a hidden shaft. Preserve the wider range for occluded contacts.
    clear = 2. if tolerance <= 3.5 else tolerance
    if radius in (40, 80, 120, 160) and abs(distance - radius - 3) <= 5:
        if radius == 120 and tolerance <= 3.5:
            blue = _blue_edge(image, matrix, xy)
            if blue:
                return blue, tolerance
        shift = _colour_boundary(image, matrix, xy, radius)
        if shift is None:
            if radius in (40, 80):
                return _colour_boundary(image, matrix, xy, radius, wide=True) or 0., tolerance
            return 0., tolerance
        # Only the two chromatic transitions are used to move the divider.
        if radius >= 120 and abs(shift) >= 1:
            return 0., tolerance
        offset = shift if abs(shift) >= 1 else 0.
        if clear < tolerance and _clear_ink(image, matrix, xy, radius, shift):
            return offset, clear
        return offset, tolerance
    if radius not in (20, 60, 100, 140, 180) or abs(distance - radius - 3) > 6:
        return 0., tolerance

    # Follow the same circle on either side of the contact. At each angle
    # the line must contrast with *both* neighbouring strips 1 mm away.
    arc = np.arange(6, 22.01, .5)
    estimates, valid = _line_samples(image, matrix, xy, radius, np.r_[-arc, arc])
    sides = []
    for values, mask in zip(np.split(estimates, 2), np.split(valid, 2)):
        observed = values[mask]
        if len(observed) < 3:
            return 0., tolerance
        inliers = observed[abs(observed - np.median(observed)) <= .75]
        if len(inliers) < max(3, .6 * len(observed)):
            return 0., tolerance
        sides.append((float(np.median(inliers)), len(inliers)))
    (left, a), (right, b) = sides
    shift = (left + right) / 2
    if abs(left - right) > 1.5 or abs(shift) > 4:
        return 0., tolerance
    if abs(left - right) > .75 and (min(a, b) < 12 or left * right <= 0):
        return 0., tolerance
    if min(a, b) >= 12:
        # Six millimetres of support per side.
        # A sub-mm correction needs the same quarter-mm bin on both
        # flanks and no contradictory readings on either visible arc.
        precise = min(a, b) >= 24 and left == right and a+b == valid.sum()
        return (shift if abs(shift) >= (.5 if precise else 1) else 0.), clear
    if max(a, b) >= 16 and abs(shift) >= 1 and (radius + 3 - distance)*shift < 0:
        # A short second arc can corroborate a possible question, but
        # does not justify changing the primary grade.
        return 0., tolerance + abs(shift)
    return 0., tolerance


def white_divider(image, matrix, xy):
    """Measure a faint dark line on the white band of a small full face."""
    arc = np.arange(8, 24.5, .5)
    offsets = np.arange(-7, 7.25, .25)
    samples = _radial_samples(image, matrix, xy, 180, np.r_[-arc, arc], offsets)
    sides = []
    for light in np.split(samples.mean(axis=2), 2):
        # Stack profiles along each arc. At low resolution JPEG and blur
        # can flatten the line over several pixels. Compare against strips
        # 2.5 mm away and require a dip on most individual radial samples.
        profile = np.median(light, axis=0)
        i = np.argmin(profile[10:-10]) + 10
        depth = np.minimum(light[:, i-10], light[:, i+10]) - light[:, i]
        if (np.median(depth) < 15 or np.mean(depth > 9) < .7
                or np.mean(abs(light.argmin(axis=1)-i) <= 3) < .7
                or max(profile[i-10], profile[i+10]) < 150):
            return 0.
        sides.append(offsets[i])
    shift = float(np.mean(sides))
    return shift if abs(sides[0]-sides[1]) <= 1 and 1 <= abs(shift) <= 4 else 0.


def visible_divider(light, point):
    """Return whether a clear neighbouring arc supports a 1 mm score tolerance."""
    score = point['score']
    if point.get('positionUncertain') or score not in (2, 4, 6, 8, 10):
        return False
    if point['range'] != [score - 1, score]:
        return False
    radius = 20 * (11 - score)
    x, y = point['xy']
    # The laboratory proposal uses a 3 mm mark radius. A narrower tolerance
    # cannot resolve a question within 1 mm of the line-touch threshold.
    if radius + 3 - math.hypot(x, y) <= 1:
        return False

    # Follow the printed circle itself. One flank may be unreadable, but
    # check a 6 mm arc on the other, starting 4 mm from the mark.
    distances = np.arange(4 * SCALE, 10 * SCALE + 1) / SCALE
    angles = math.atan2(y, x) + np.r_[-distances, distances] / radius
    offsets = np.array([0, -1, 1, -.5, .5, -1.5, 1.5])
    unit = np.stack((np.cos(angles), np.sin(angles)), axis=-1)
    grid = HALF + SCALE * (radius + offsets[:, None, None]) * unit
    samples = cv.remap(light, grid.astype(np.float32), None, cv.INTER_LINEAR)
    # Require a narrow local minimum and a 10% dip relative to both sides
    # at 1 mm. Flat shadows and small brightness fluctuations are inconclusive.
    line = samples[0]
    sides = np.minimum(samples[1], samples[2])
    visible = ((sides > .5) & (line > 0) & (line < .9 * sides)
               & (line < samples[1:].min(axis=0)))
    # Allow one bad raster sample across the entire arc.
    return bool((visible.reshape(2, -1).sum(axis=1) >= distances.size - 1).any())
