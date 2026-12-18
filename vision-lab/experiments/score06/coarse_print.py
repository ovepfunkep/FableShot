"""Confirm local print on a low-resolution sheet with an indirect calibration."""
import math

import cv2 as cv
import numpy as np

from geometry import matches_ink
from paper import BAND, HALF, RADIUS, SCALE
from score import project, proposal


_EXTENT = 15 * SCALE
_RADIUS = RADIUS[HALF-_EXTENT:HALF+_EXTENT+1, HALF-_EXTENT:HALF+_EXTENT+1]
_AROUND = (_RADIUS > 5) & (_RADIUS <= 15)


def _window(x, y):
    return np.s_[y-_EXTENT:y+_EXTENT+1, x-_EXTENT:x+_EXTENT+1]


def supported_print(raster, border, x, y, *, coarse=False, black_value=None):
    # Background can be light or dark too. Require the predicted ink across
    # the neighbourhood, with a stricter check on neutral paper.
    region = _window(x, y)
    valid = (border[region] > 0) & _AROUND
    if np.count_nonzero(valid) < .9 * np.count_nonzero(_AROUND):
        return False
    samples = raster[region][valid]
    bands = BAND[region][valid]
    ink = matches_ink(samples, bands)
    if black_value is not None and BAND[y, x] == 3:
        # A bright exposure may lift neutral ink above the fixed dark cutoff.
        # Check it against the rest of the same printed band.
        high = samples.max(axis=1)
        neutral = samples.min(axis=1) >= .55 * high
        ink |= (bands == 3) & neutral & (high > .5 * black_value) & (high < 1.5 * black_value)
    return ink.mean() >= (.85 if coarse and BAND[y, x] >= 3 else .80)


def _local_peaks(points, field, light, contrast):
    # The broad visibility map can have a plateau. Within 5 mm of its peak
    # use the contrast of a disk against the adjacent 2 mm of print.
    offset = _EXTENT - contrast.shape[0] // 2
    search = _RADIUS[_EXTENT-offset:_EXTENT+offset+1, _EXTENT-offset:_EXTENT+offset+1]
    for point in points:
        x, y = np.rint(HALF + SCALE * np.asarray(point['xy'])).astype(int)
        region = _window(x, y)
        if field[region][_RADIUS <= 2].max() < .75:
            continue
        response = cv.matchTemplate(np.minimum(light[region] / .75, 1), contrast, cv.TM_CCORR)
        response[search > 5] = 0
        _, peak, _, (dx, dy) = cv.minMaxLoc(response)
        x, y = x + dx - offset, y + dy - offset
        if peak >= .25 and field[y, x] >= .6 and RADIUS[y, x] <= 203:
            yield peak, x, y


def _black_peaks(light, border, dark):
    # Small changes against black ink may never reach the full-sheet contrast
    # threshold. Confirm both a dark core and a surrounding band of black ink.
    mask = ((light < .25 * dark) & (border > 0)).astype(np.uint8)
    depth = cv.distanceTransform(mask, cv.DIST_L2, 5) / SCALE
    peaks = depth == cv.dilate(depth, np.ones((10*SCALE+1,) * 2, np.uint8))
    ys, xs = np.where(peaks & (depth >= 2.5) & (depth <= 5) & (BAND == 3) & (border > 15))
    for y, x in zip(ys, xs):
        region = _window(x, y)
        ink = light[region][(BAND[region] == 3) & _AROUND]
        if np.mean((ink > .5 * dark) & (ink < 1.5 * dark)) >= .7:
            yield float(depth[y, x]), x, y


def verified_peaks(points, field, raster, light, border, dark, matrix, inverse, contrast, same_patch,
                   *, black_value):
    """Reconsider even unranked peaks since background can occupy the first slots."""
    # Do not let a single continuous loss of print count multiple times.
    # A one-pixel erosion leaves close patches separated by a thin line distinct.
    # Black ink itself must not connect independent dark cores across a band.
    visible = ((light >= np.sqrt(dark)) | ((BAND == 3) & (light >= .5 * dark)) | (border <= 0))
    visible = cv.dilate(visible.astype(np.uint8), cv.getStructuringElement(cv.MORPH_ELLIPSE, (3, 3)))
    accepted, pending = [], []
    for candidates in (_local_peaks(points, field, light, contrast),
                       _black_peaks(light, border, dark)):
        for _, x, y in sorted(candidates, reverse=True):
            if not supported_print(raster, border, x, y, coarse=True, black_value=black_value):
                continue
            xy = ((x-HALF)/SCALE, (y-HALF)/SCALE)
            if any(math.dist(p['xy'], xy) < 10 for p in accepted):
                continue
            point = proposal(matrix, project(inverse, (x, y)),
                             'Локальный контраст и цвет окружающей печати', uncertainty=3.5)
            point.update(uncertaintyMm=3.5, scoreAmbiguous=point['range'][0] != point['range'][1])
            if len(accepted) >= 6 or any(same_patch(visible, xy, p['xy'], .5)
                                         for p in accepted if math.dist(xy, p['xy']) <= 60):
                pending.append(point)
            else:
                accepted.append(point)
    return accepted, pending
