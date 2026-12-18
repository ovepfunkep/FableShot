"""Synthetic paper cutouts. Coordinates are (x, y) raster pixels, not millimetres."""
import math

import cv2 as cv
import numpy as np


SCALE = 2
HALF = 450
_SHAPE = (2 * HALF + 1,) * 2
_SPOT = 3 * SCALE

# Signed offsets in pixels along a radius of the cutout. Negative values
# put the spot centre inside the missing paper. An empty tuple means no ink.
_SCENES = (
    ('blank', ()),
    ('covered', (-16,)),
    ('crescent', (-3,)),
    ('half', (0,)),
    ('mostly', (3,)),
    ('clear', (10,)),
    ('pair', (0, 3)),
)


def _rim(angle, style):
    radius = 23 * SCALE
    if style == 'round':
        return np.full_like(angle, radius, dtype=float)
    return radius + 4 * np.sin(5 * angle) + 2.5 * np.cos(13 * angle) + 1.5 * np.sin(31 * angle)


def _case(style, dim, scene, offsets, index):
    origin = np.array([HALF + (index * 47) % 161 - 80, HALF + (index * 29) % 121 - 60])
    angles = np.linspace(0, 2 * math.pi, 360, endpoint=False)
    rim = _rim(angles, style)
    directions = np.column_stack((np.cos(angles), np.sin(angles)))
    contour = np.rint(origin + directions * rim[:, None]).astype(np.int32)
    void = np.zeros(_SHAPE, np.uint8)
    cv.fillPoly(void, [contour], 1)

    light = np.full(_SHAPE, .96, np.float32)
    direction = (index * 137 + 17) % len(angles)
    if style == 'printed':
        # A curved boundary between solid inks crosses the cutout at the
        # nominal first spot. Its location does not depend on the spot offset.
        centre = contour[direction] + np.array([64, -48])
        cv.circle(light, tuple(centre), 107, .72, -1)
        cv.circle(light, tuple(centre), 80, .48, -1)

    centres = []
    for i, offset in enumerate(offsets):
        j = (direction + 53 * i) % len(angles)
        xy = np.rint(origin + (rim[j] + offset) * directions[j]).astype(int)
        point = tuple(map(int, xy))
        cv.circle(light, point, _SPOT, .16 if dim else .055, -1)
        if scene != 'covered':
            centres.append(point)
    light[void != 0] = .045
    if dim:
        light *= .73
        light = cv.GaussianBlur(light, (5, 5), .7)
    tone = 'dim' if dim else 'bright'
    return dict(name=f'{style}-{tone}-{scene}', light=light, void=void, centres=centres)


def cases():
    """Yield independent rasters, with void=1 for missing paper and no hidden labels."""
    for i, style in enumerate(('round', 'rough', 'printed')):
        for dim in (False, True):
            for j, (scene, offsets) in enumerate(_SCENES):
                index = (2 * i + int(dim)) * len(_SCENES) + j
                yield _case(style, dim, scene, offsets, index)
