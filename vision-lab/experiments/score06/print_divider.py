"""Check local registration of a printed line between two same-colour rings."""
import math

import cv2 as cv
import numpy as np

from paper import HALF, SCALE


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
