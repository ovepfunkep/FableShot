"""Check local registration of printed lines and changes of ink."""
import math

import cv2 as cv
import numpy as np

from geometry import matches_ink
from paper import HALF, SCALE


def colour_offset(image, matrix, xy):
    """Signed displacement in mm of a reliable nearby colour boundary."""
    distance = math.hypot(*xy)
    radius = 40 * round(distance / 40)
    if radius not in (40, 80) or abs(distance - radius - 3) > 5:
        return 0.
    # Inspect untouched arcs on both sides, skipping the mark and its rim.
    arc = np.arange(8, 16.01, .5)
    angles = math.atan2(xy[1], xy[0]) + np.r_[-arc, arc] / radius
    unit = np.stack((np.cos(angles), np.sin(angles)), axis=1)
    offsets = np.arange(-8, 8.01, .25)
    rays = unit[:, None] * (radius + offsets[None, :, None]) / 200
    grid = cv.perspectiveTransform(rays, np.linalg.inv(matrix))
    samples = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR)
    colours = samples.reshape(-1, 3)
    lit = colours.max(axis=1) > 100

    def support(band):
        ink = matches_ink(colours, np.full(len(colours), band)) & lit
        cumulative = np.cumsum(ink.reshape(samples.shape[:2]), axis=1)
        return cumulative[:, 12:] - cumulative[:, :-12]

    # Three millimetres of the expected ink on each side of the change.
    band = radius // 40
    votes = support(band-1)[:, :-12] + support(band)[:, 12:]
    peak = votes.max(axis=1)
    best = votes == peak[:, None]
    estimates = (best @ (offsets[12:-12] + .125)) / best.sum(axis=1)
    sides = []
    for values, counts in zip(np.split(estimates, 2), np.split(peak, 2)):
        reliable = values[counts >= 21]
        if len(reliable) <= len(arc) // 2 or np.std(reliable) > .5:
            return 0.
        sides.append(float(np.median(reliable)))
    shift = sum(sides) / 2
    if abs(sides[0] - sides[1]) > .75 or not 1 <= abs(shift) <= 4:
        return 0.
    return shift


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
