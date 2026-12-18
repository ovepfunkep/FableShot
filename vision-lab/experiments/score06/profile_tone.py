"""An experimental tone prior for the five-colour, 400 mm paper profile only."""
import cv2 as cv
import numpy as np

from paper import GRID, HALF, RADIUS, SCALE, SIDE, surface


def power(image, exponent):
    return cv.LUT(image, np.rint(255 * (np.arange(256) / 255) ** exponent).astype(np.uint8))


def balance_paper(image):
    """Estimate a strong colour cast from bright pixels with all three channels lit."""
    sample = image[::4, ::4]
    minimum = sample.min(axis=2)
    white = sample[(minimum >= np.percentile(minimum, 90)) & (minimum > 100)]
    if len(white) < 100:
        return image
    levels = np.median(white, axis=0)
    if levels.max() / levels.min() < 1.12:
        return image
    gains = np.clip(np.median(levels) / levels, .8, 1.25)
    table = np.rint(np.clip(np.arange(256)[:, None] * gains, 0, 255)).astype(np.uint8)
    return cv.LUT(image, table[:, None, :])


def normalize(im, H):
    # The dark ink in this print profile is approximately half as bright as
    # white stock. This optional prior is unsafe on an unknown paper profile.
    bgr = cv.warpPerspective(im, GRID @ np.asarray(H).reshape((3, 3)), (SIDE, SIDE))
    value = bgr.max(axis=2)
    bands = [value[(RADIUS > r + 4) & (RADIUS < r + 36) & (value > 0)] for r in (120, 160)]
    if min(map(len, bands)) < 100:
        return im, 1.
    dark, white = [np.percentile(band, 65) for band in bands]
    if not 0 < dark < white:
        return im, 1.
    gamma = float(np.clip(np.log(.5) / np.log(dark / white), .75, 4/3))
    return power(im, gamma), gamma


def verify_centres(im, H, row):
    # A median position may lie outside the actual dark patch after pooling.
    # Require at least half the central 3 mm to pass the strictest mask.
    if not row['focused']:
        return []
    light = surface(im, H)[0]
    accepted = []
    for p in row['focused']:
        x, y = np.rint(np.array(p['xy']) * SCALE + HALF).astype(int)
        value = float(np.median(light[y-3:y+4, x-3:x+4]))
        if value < .50:
            accepted.append(dict(p, core=value, note=p['note'] + f' · светлота центра {value:.0%}'))
    return accepted
