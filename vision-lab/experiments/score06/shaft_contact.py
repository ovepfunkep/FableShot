"""Recheck a resolved dark shaft near a damaged contact in camera pixels."""
import math

import cv2 as cv
import numpy as np


def _torn_end(light, along):
    # A long tear can extend a dark axis well past the end of the shaft.
    # Look for the last intact dark rim before the texture of the backing,
    # with both paper flanks disappearing and the core becoming irregular.
    core = np.median(light[:, 2:5], axis=1)
    flanks = light[:, [0, -1]]
    # Eight samples per projected radius. Test only transitions from the
    # dark rim to a brighter section, starting at the end nearest the camera.
    steps = (along[:-1] >= -8) & (along[:-1] <= -3) & (core[:-1] < 12) & (core[1:] >= 12)
    for k in np.flatnonzero(steps):
        if np.median(core[k-6:k+1]) >= 12:
            continue
        if np.median(flanks[k-32:k-16], axis=0).min() < 100:
            continue
        tear = slice(k+3, k+27)
        if (np.median(flanks[tear], axis=0).max() < 70 and
                np.median(core[tear]) > 25 and np.ptp(core[tear]) > 45 and
                np.max(core[tear]) < 140 and np.median(core[k+1:k+5]) > 18):
            return along[k]-1
    return None


def _dark_rim(light, along, across):
    # The reflection can end before the shaft. If the centre darkens into
    # a distinct rim, measure the transition to brighter paper across the
    # whole core. Correct for the circular cap on each parallel scan.
    body = light[(along >= -2) & (along <= 0), 2:5]
    if np.min(np.median(body, axis=0)) < 10 or np.max(np.std(body, axis=0)) > 6:
        return None
    samples = light[along >= 0, 1:-1]
    if np.max(samples[:7]) > 65 or np.min(np.median(samples[-7:], axis=0)) < 120:
        return None
    bright = samples > 90
    end = bright.argmax(axis=0)
    if (end.min() < 8 or end.max() > 17 or end.max()-end.min() > 4 or
            np.median(samples[6:10], axis=0).max() > 8):
        return None
    columns = np.arange(len(end))
    if np.min(samples[end+1, columns].astype(float)-samples[end-2, columns]) < 75:
        return None
    cap = np.sqrt(1-across[1:-1]**2)
    shift = np.median((end-.5)/8-cap)
    if .25 < shift < 1:
        return shift
    return None


def _partial_cap(light, across):
    """Distinguish a shadow beyond a rim from paper covering one side."""
    if np.min(light[88:113, [0, 6]]) < 125:
        return None
    tip = light[:, 1:6].astype(float)
    # A paper flap can hide the middle while one flank still continues.
    # Use only the first 2.5 radii, allowing a full radius for the end.
    if np.max(tip[88:105]) < 55:
        for side in (tip, tip[:, ::-1]):
            if (np.max(side[104:117, 0]) < 32 and np.min(side[108:117, 2:]) > 120 and
                    np.median(side[108:117, 1]) < 40):
                return 1.5
    # An axial shadow fades slowly behind a lit shaft. Locate the dark
    # rim across the shaft instead of following that shadow down the paper.
    if (np.min(np.median(tip[80:87], axis=0)) < 50 or np.min(tip[112:]) < 130 or
            np.median(tip[102:106, 2]) > 110 or
            np.max(tip[102:106, [0, 4]].mean(axis=0)) < 150):
        return None
    rim = tip[91:101]
    if np.max(rim.min(axis=0)) > 40:
        return None
    shifts = (rim.argmin(axis=0)-5)/8 - np.sqrt(1-across[1:-1]**2)
    if np.ptp(shifts) < .6 and -1.25 < np.median(shifts) < -.5:
        return np.median(shifts)
    return None


def _exposed_backing(image, trace, unit):
    """A weak fit can continue across a large tear to a distant scrap of paper."""
    length = min(90, int(math.dist(trace.origin, trace.tip)/unit))
    if length < 44:
        return None
    axis = trace.axis
    line = trace.tip - np.arange(length+1)[:, None]*unit*axis
    grid = line[:, None] + np.array([-.27, 0, .27])[:, None]*trace.width*(axis[::-1]*[1, -1])
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return None
    light = cv.remap(image, grid.astype('f'), None, cv.INTER_LINEAR).max(axis=2).astype(float)
    # Follow 24 mm of uninterrupted material up to a dark rim. Require
    # ragged texture *inside* the core, not a smooth change of ink.
    peak = light.max(axis=1)
    spread = np.ptp(light, axis=1)
    for k in range(length-25, 10, -1):
        if peak[k-2:k].max() < 80 and spread[k-2:k].max() < 35:
            continue
        if (light[k:k+6].mean() <= 18 and peak[k:k+24].max() <= 72 and
                np.sum(abs(np.diff(light[k:k+24, 1])) > 20) <= 1 and
                np.sum(spread[k-10:k] > 30) >= 4 and np.sum(peak[k-10:k] > 50) >= 5 and
                np.median(abs(np.diff(light[k-11:k], axis=0)).sum(axis=0)) > 160):
            # Centre the transition between the last smooth sample and
            # the first textured one, whichever of the two fired.
            step = .5 if peak[k-1] >= 80 or spread[k-1] >= 35 else 1.5
            return line[k]+(step*unit-trace.width)*axis
    return None


def refined_contact(image, trace, unit):
    """Return a corrected centre only when a second endpoint is visible."""
    if (not trace.support or not 2 <= trace.width/unit <= 5 or
            math.dist(trace.origin, trace.tip) < 12*trace.width):
        return None
    if trace.uncertain:
        return _exposed_backing(image, trace, unit)
    along = np.arange(-96, 25)/8
    across = np.array([-1.9, -.6, -.3, 0, .3, .6, 1.9])
    normal = trace.axis[::-1]*[1, -1]
    grid = trace.tip + trace.width*(along[:, None, None]*trace.axis + across[:, None]*normal)
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return None
    light = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR).max(axis=2)
    # A deep tear can hide the cylinder all the way to the far lip.
    # Locate where the previously lit core disappears into the opening.
    core = np.median(light[:, 2:5], axis=1)
    # A shorter tear can expose paper on both sides. A full diameter
    # of near-black material after a lit core distinguishes it from a rim.
    if (np.max(core[96:111]) <= 6 and np.median(core[72:84]) > 15 and
            np.median(core[114:]) > 100):
        k = np.flatnonzero(core[:96] > 6)[-1]+1
        if 84 < k <= 94 and np.max(light[k+3:109, 2:5]) < 12:
            return trace.tip + along[k]*trace.width*trace.axis
    if (np.max(core[84:101]) <= 6 and np.median(core[32:56]) > 15 and
            np.median(core[114:]) > 85):
        k = np.flatnonzero(core[:84] > 6)[-1]+1
        if k >= 72 and np.median(light[k:k+8, [0, 6]].min(axis=1)) < 60:
            return trace.tip + along[k]*trace.width*trace.axis
    shift = _torn_end(light, along)
    if shift is None:
        shift = _partial_cap(light, across)
    if shift is None:
        shift = _dark_rim(light, along, across)
    if shift is not None:
        return trace.tip + shift*trace.width*trace.axis
    return None
