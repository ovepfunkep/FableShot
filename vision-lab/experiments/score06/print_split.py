"""Separation of two neighbouring dark patches across exposure levels."""
import math

import cv2 as cv
import numpy as np

from paper import SCALE


def _neighbour_at_level(patch, level, origin):
    """Look for a second local depth maximum inside the usual exclusion zone."""
    depth = cv.distanceTransform((patch < level).astype(np.uint8), cv.DIST_L2, 5) / SCALE
    depth = cv.GaussianBlur(depth, (3, 3), .65)
    maximum = cv.dilate(depth, np.ones((5, 5), np.uint8))
    ys, xs = np.where((maximum == depth) & (depth > 1.3) & (depth < 4.5))
    peaks = list(zip(xs.tolist(), ys.tolist()))
    primary = [xy for xy in peaks if math.dist(xy, origin) <= 4 * SCALE]
    if not primary:
        return []
    first = max(primary, key=lambda xy: depth[xy[1], xy[0]])
    result = []
    for second in peaks:
        distance = math.dist(first, second) / SCALE
        if not 5 <= distance < 10:
            continue
        # A continuous plateau is one region. A completely separate dark
        # speck is not evidence that the region split into two, either.
        segment = np.linspace(first, second, 30, dtype=np.float32)[None, :, :]
        profile = cv.remap(depth, segment, None, cv.INTER_LINEAR)[0]
        saddle = profile.min() / min(profile[0], profile[-1])
        if .20 <= saddle <= .95:
            result.append((second, saddle))
    return result


def stable_splits(light, dark, u, v, ratios, *, tolerance=1.5, minimum=5):
    """Vote at most once per threshold for a peak near the same location."""
    extent = 17 * SCALE
    patch = light[v-extent:v+extent+1, u-extent:u+extent+1]
    levels = [_neighbour_at_level(patch, dark * ratio, (extent, extent))
              for ratio in ratios]
    for samples in levels:
        for candidate, _ in samples:
            # At most one vote per level, even on a flat-topped maximum.
            votes = []
            for others in levels:
                nearest = min(others, key=lambda item: math.dist(item[0], candidate), default=None)
                if nearest and math.dist(nearest[0], candidate) <= tolerance * SCALE:
                    votes.append(nearest)
            if len(votes) < minimum:
                continue
            saddle = float(np.median([s for _, s in votes]))
            x, y = np.median([xy for xy, _ in votes], axis=0) + [u-extent, v-extent]
            yield x, y, saddle, len(votes)
