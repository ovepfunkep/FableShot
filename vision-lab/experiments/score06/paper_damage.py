"""Reconsider uncertain positions on a torn, registered sports sheet."""
import math

import cv2 as cv
import numpy as np

from paper import BAND, GRID, HALF, RADIUS, SCALE
from print_split import stable_splits
from score import project, proposal


def missing_print(light, border, dark):
    """Only broad, very dark, fully visible voids inside the coloured inks."""
    extent = 120 * SCALE
    roi = np.s_[HALF-extent:HALF+extent+1, HALF-extent:HALF+extent+1]
    shade, edge, radius = light[roi], border[roi], RADIUS[roi]
    ink = np.uint8((edge > 0) & (radius <= 120) & (shade < dark**1.5))
    depth = cv.distanceTransform(ink, cv.DIST_L2, 5)
    result = np.zeros_like(light, np.uint8)
    core = depth >= 4.5 * SCALE
    if not core.any():
        return result
    count, labels = cv.connectedComponents(ink)
    excluded = np.zeros(count, bool)
    excluded[labels[(radius >= 119) | (edge < 2)]] = True
    keep = np.zeros(count, bool)
    for i in np.unique(labels[core]):
        if not excluded[i]:
            median, high = np.percentile(shade[labels == i], [50, 90])
            keep[i] = median < .25 * dark and high < .5 * dark
    result[roi] = keep[labels]
    return result


_ANGLES = np.linspace(0, 2*np.pi, 48, endpoint=False)
_UNIT = np.float32(np.column_stack((np.cos(_ANGLES), np.sin(_ANGLES))))


def _profiles(light, region, radii):
    """Bound the remap size even when many paper edges are adjacent."""
    ys, xs = np.where(region)
    for i in range(0, len(xs), 4096):
        x, y = xs[i:i+4096], ys[i:i+4096]
        centres = np.float32(np.column_stack((x, y)))[:, None, :]
        samples = [cv.remap(light, centres + _UNIT * np.float32(r*SCALE), None, cv.INTER_LINEAR)
                   for r in radii]
        yield x, y, samples


def _maxima(field, threshold):
    maximum = cv.dilate(field, np.ones((13, 13), np.uint8))
    ys, xs = np.where((field >= threshold) & (maximum == field))
    for k in np.argsort(-field[ys, xs]):
        yield int(xs[k]), int(ys[k])


def _partial_rim(light, mask, distance, dark, valid):
    # A partial round dark print can retain a sharp edge facing intact paper.
    depth = cv.distanceTransform(mask, cv.DIST_L2, 5) / SCALE
    search = valid & (distance <= 6) & (depth <= 4)
    q1, q3 = np.percentile(light[mask != 0], [25, 75])
    uneven = q3 - q1 > .10 * dark
    if uneven:
        ink = np.uint8(cv.GaussianBlur(light, (3, 3), .65) < dark * .5)
        _, labels, stats, _ = cv.connectedComponentsWithStats(ink)
        large = stats[:, cv.CC_STAT_AREA] > 2 * np.pi * (3*SCALE)**2
        large[0] = False
    field = np.zeros_like(light)
    for x, y, (lo, inner, outer, hi) in _profiles(light, search, (1.75, 2.5, 3.5, 4.25)):
        step = outer - inner
        arc = ((hi-lo > .18) & (lo < dark) & (hi > dark*.9)
               & (step > .58*(hi-lo)) & (step > .15))
        strength = arc.mean(axis=1)
        if uneven:
            # Suppress incidental bends on an irregular expanse of missing print.
            strength[large[labels[y, x]] & (np.std(lo, axis=1) > .075*dark)] = 0
        field[y, x] = strength
    return _maxima(cv.GaussianBlur(field, (3, 3), .45), .38)


def _light_patch(light, distance, valid):
    # Opposite polarity: light paper survives inside a thin dark border.
    search = valid & (distance >= 3) & (distance <= 12) & (light > .45)
    field = np.zeros_like(light)
    for x, y, samples in _profiles(light, search, np.arange(1.5, 6, .5)):
        edge = np.minimum.reduce(samples[2:6])
        inside = np.mean(samples[:2], axis=0)
        outside = np.mean(samples[6:], axis=0)
        contrast = np.minimum(inside, outside) - edge
        field[y, x] = np.clip(contrast - .10, 0, .50).mean(axis=1)
    return _maxima(field, .20)


def _colour_patch(raster, light, distance, dark, valid):
    # Weakest evidence. Compare a compact patch with its immediate annulus
    # only if both are in the same colour band and outside the missing area.
    if np.array_equal(raster[:, :, 0], raster[:, :, 1]) and np.array_equal(raster[:, :, 1], raster[:, :, 2]):
        return ()
    data = raster.astype(np.float32)
    colours = data / np.maximum(40, data.max(axis=2, keepdims=True))
    drift = np.zeros_like(light)
    for b in (0, 1, 2):
        band = (BAND == b) & valid
        if not band.any():
            continue
        reference = band & (light >= np.percentile(light[band], 55))
        typical = np.median(colours[reference], axis=0)
        drift[band] = np.linalg.norm(colours[band] - typical, axis=1)
    radius = 5 * SCALE
    r = RADIUS[HALF-radius:HALF+radius+1, HALF-radius:HALF+radius+1]
    disk, ring = np.float32(r <= 3), np.float32((r > 3) & (r <= 5))
    disk /= disk.sum()
    ring /= ring.sum()
    mean = cv.filter2D(light, -1, disk)
    var = cv.filter2D(light**2, -1, disk) - mean**2
    contrast = cv.filter2D(np.minimum(drift, .6), -1, disk - ring)
    inside_ink = np.abs((RADIUS+20) % 40 - 20) > 5
    ok = (valid & inside_ink & (mean > dark) & (mean < np.sqrt(dark))
          & (distance < 30) & (distance > 5) & (var < .15**2))
    return _maxima(np.where(ok, contrast, 0), .14)


def _split(light, dark, u, v):
    candidates = stable_splits(light, dark, u, v, np.linspace(.6, 1.3, 15),
                               tolerance=2, minimum=7)
    options = [(votes, -saddle, x, y) for x, y, saddle, votes in candidates
               if saddle <= .80 and 4.5*SCALE <= math.hypot(x-u, y-v) < 10*SCALE]
    if options:
        yield max(options)[2:]


def damage_review(raster, light, border, dark, matrix, accepted):
    """Return a revised list, possibly empty, or None to keep the original."""
    mask = missing_print(light, border, dark)
    if not mask.any():
        return None
    marks, surviving = [], []
    for point in accepted:
        x, y = np.rint(HALF + SCALE * np.asarray(point['xy'])).astype(int)
        if not mask[y, x]:
            marks.append(dict(point, positionUncertain=True))
            surviving.append((x, y))
    # This is a second reading of a failed or obscured result. A tear alone
    # is no reason to extend a nonempty list of unobscured marks.
    if accepted and len(marks) == len(accepted):
        return None
    distance = cv.distanceTransform(1-mask, cv.DIST_L2, 5) / SCALE
    inverse = np.linalg.inv(GRID @ matrix)
    valid = (RADIUS < 120) & (border > 6)

    def include(centres, note):
        for centre in centres:
            if len(marks) >= 6:
                break
            xy = (np.asarray(centre) - HALF) / SCALE
            if any(math.dist(q['xy'], xy) < 4 for q in marks):
                continue
            p = proposal(matrix, project(inverse, centre), note)
            marks.append(dict(p, positionUncertain=True, uncertaintyMm=5,
                              scoreAmbiguous=p['range'][0] != p['range'][1]))

    for u, v in surviving:
        if valid[v, u] and distance[v, u] <= 30:
            include(_split(light, dark, u, v), 'Две соседние области на нескольких уровнях яркости')
    if len(marks) < 6:
        include(_partial_rim(light, mask, distance, dark, valid), 'Сохранившаяся часть тёмной дуги')
    if len(marks) < 6:
        include(_light_patch(light, distance, valid), 'Светлый участок с тёмным ободком')
    if len(marks) < 6:
        include(_colour_patch(raster, light, distance, dark, valid), 'Слабое отличие цвета печати')
    return marks
