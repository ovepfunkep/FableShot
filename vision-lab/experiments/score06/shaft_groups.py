"""Resolve dark neighbours of already measured shafts in one camera image."""
import math

import cv2 as cv
import numpy as np


def duplicate_fit(weak, strong):
    """The weaker centre line must lie inside the stronger taper throughout."""
    if (weak.support <= 0 or 2*weak.support >= strong.support or weak.axis @ strong.axis < .995
            or math.dist(weak.tip, strong.tip) >= strong.width or weak.base < 3*weak.width):
        return False
    points = np.array([weak.tip, weak.origin])-strong.tip
    length = math.dist(strong.tip, strong.origin)
    along = -points @ strong.axis
    if not length or along[1] > length+strong.base:
        return False
    radii = strong.width+(strong.base-strong.width)*along/length
    # Both sides of the fitted taper are straight, so checking both ends
    # also covers the intermediate points. Close but diverging shafts stay.
    return np.all(abs(points @ (strong.axis[::-1]*[1, -1])) < radii)


def _light(image, grid):
    return cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR,
                    borderMode=cv.BORDER_CONSTANT, borderValue=(255, 255, 255)).max(axis=2)


def joined_tips(image, unit, trace, other):
    """Two distinct shafts can end in a single dark patch with no visible separation."""
    if (trace.axis @ other.axis < .99 or
            math.dist(trace.tip, other.tip) > 1.5*(trace.width + other.width)):
        return False
    along = np.arange(16)[:, None]*unit
    left = trace.tip - along*trace.axis
    right = other.tip - along*other.axis
    grid = left[:, None] + np.linspace(.25, .75, 9)[:, None]*(right-left)[:, None]
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return False
    light = _light(image, grid).max(axis=1)
    return light[:4].max() < 55 and light[10:].min() > 100


def is_vane(image, unit, short, long):
    """A short taper next to a bright nock may be one side of the fletching."""
    if (not short.uncertain or 2*short.support >= long.support or
            short.axis @ long.axis < .97 or math.dist(long.tip, long.origin) < 110*unit or
            math.dist(short.origin, long.origin) > 16*unit):
        return False
    normal = long.axis[::-1]*[1, -1]
    along = (short.tip-long.origin) @ long.axis/unit
    across = abs((short.tip-long.origin) @ normal)/unit
    if not (25 < along < 70 and 4 < across < 13):
        return False
    # Look on both sides of the better-supported axis. The wide dark vanes
    # flank a bright ridge, then narrow together to expose paper on both sides.
    path = long.origin+np.arange(85)[:, None]*unit*long.axis
    grid = path[:, None]+np.array([-9, -6, 0, 6, 9])[:, None]*unit*normal
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return False
    light = _light(image, grid)
    wings = light[:, [0, 1, 3, 4]].max(axis=1)
    return (np.median(light[:12, 2]) > 150 and
            np.count_nonzero((wings < 60) & (light[:, 2] > 110)) >= 12 and
            np.median(light[70:, [0, 4]], axis=0).min() > 130)


def _same_path(points, traces, radius):
    # A shorter section of another known shaft can produce a very convincing
    # edge and end. Compare the body as well as the tip, in camera pixels.
    for t in traces:
        length = math.dist(t.tip, t.origin)
        along = ((points-t.origin) @ t.axis).clip(0, length)
        delta = points - t.origin - along[:, None]*t.axis
        if np.median(np.linalg.norm(delta, axis=1)) < radius:
            return True
    return False


def _between(image, unit, a, b, radius):
    """Both measured neighbours leave a channel about one shaft wide."""
    if a.axis @ b.axis < .975 or math.dist(a.tip, b.tip) > 6*radius*unit:
        return None
    normal = a.axis[::-1]*[1, -1]
    if (b.tip-a.tip) @ normal < 0:
        normal = -normal
    y = np.arange(-25, 66)
    first = a.tip - y[:, None]*unit*a.axis
    along = (b.tip-first) @ b.axis
    gap = (b.tip-first-along[:, None]*b.axis) @ normal
    left = a.width + (a.base-a.width)*y*unit/math.dist(a.tip, a.origin)
    right = b.width + (b.base-b.width)*along/math.dist(b.tip, b.origin)
    space = (gap-left-right)/unit
    if (abs(along[25]) > 4*radius*unit or not 1.3*radius < space[25] < 2.7*radius
            or not 0 < space[75]-space[25] < radius*1.5):
        return None
    path = first + ((gap+left-right)/2)[:, None]*normal
    strip = _light(image, path[:, None] + np.linspace(-.6, .6, 7)[:, None]*normal*radius*unit)
    if np.mean(strip[29:79] < 80) < .93:
        return None
    # The middle shaft must end separately on the paper. Its cylinder
    # projects farther than its contact by about one radius.
    core = np.median(strip, axis=1)
    j = np.arange(11, 37)
    response = core[j-2] - core[j+2]
    k = j[response.argmax()]
    if np.median(core[k-10:k-2]) < 140 or np.median(core[k+2:k+15]) > 55 or response.max() < 80:
        return None
    return path[k+round(radius)], path[70]


def _edge(band, y):
    """Fit the far side of the neighbouring cylinder in a half-mm grid."""
    j, k = np.nonzero((band[:, 1:] >= 95) & (band[:, :-1] < 95))
    inner = (k >= 13) & (k < band.shape[1]-5)
    j, k = j[inner], k[inner]
    keep = ((y[j] >= 6) & (y[j] <= 94) & (band[j, k-3] < 75) & (band[j, k+4] > 125))
    z, x = y[j[keep]], k[keep]*.5+.25
    if len(z) < 32:
        return None
    # Vote for slope and intercept before the least-squares fit so a few
    # holes, folds or crossing shafts cannot drag the edge across the strip.
    slopes = np.arange(-.23, .131, .01)
    intercepts = np.rint((x[:, None]-z[:, None]*slopes)*2).astype(int).clip(0, 60)
    votes = np.zeros((len(slopes), 61))
    np.add.at(votes, (np.arange(len(slopes)), intercepts), 1)
    votes = cv.boxFilter(votes, -1, (5, 1), normalize=False, borderType=cv.BORDER_CONSTANT)
    votes[:, :16] = votes[:, 46:] = 0
    if votes.max() < 30:
        return None
    h, k = np.unravel_index(votes.argmax(), votes.shape)
    m, b = slopes[h], k/2
    for tolerance in (1.5, 1.1):
        good = abs(x-z*m-b) < tolerance
        if len(np.unique(z[good])) < 28:
            return None
        m, b = np.polyfit(z[good], x[good], 1)
    if np.ptp(z[good]) < 38 or not 7 < b < 24:
        return None
    return m, b


def _alongside(image, matrix, unit, trace, normal, radius, slope):
    # y increases towards the camera from the known tip, in nominal mm.
    y = np.arange(-35, 101)
    line = trace.tip - y[:, None]*unit*trace.axis
    grid = line[:, None] + np.arange(0, 30, .5)[:, None]*unit*normal
    band = _light(image, grid)
    edge = _edge(band, y)
    if edge is None:
        return None
    m, b = edge
    outer = line + (m*y+b)[:, None]*unit*normal
    xy = cv.perspectiveTransform(outer[None, 45:125:4], matrix)[0]
    if np.mean(abs(np.linalg.norm(xy, axis=1)*200-160) < 3) > .6:
        return None
    width = radius+slope*y
    path = outer - width[:, None]*unit*normal
    offsets = np.array([-.4, 0, .4, 1.6])
    values = _light(image, path[:, None]+width[:, None, None]*unit*offsets[:, None]*normal)
    core = np.median(values[:, :3], axis=1)
    # Choose the last uninterrupted dark run ending on paper. An isolated
    # dark spot on the far side of the contact must not extend the shaft.
    # A crossing can hide a contact well behind the forward shaft.
    # Use the entire measured strip that leaves 55 mm to verify the body.
    j = np.arange(13, len(core)-55)
    before = np.median(core[j[:, None]+np.arange(-10, -2)], axis=1)
    after = np.median(core[j[:, None]+np.arange(2, 14)], axis=1)
    step = core[j-2]-core[j+2]
    score = before-after + .3*step - .8*abs(y[j])
    ok = (before > 95) & (after < 65) & (step > 28)
    # Torn paper can leave just a narrow bright lip. Verify that it spans
    # the core and is followed by uninterrupted dark material on this axis.
    lip = np.min(values[j-2, :3], axis=1)
    ok |= ((lip > 75) & (step > 60) & (after < 30) & (core[j-1] > 45))
    windows = j[:, None]+np.arange(6, 56)
    ok &= np.std(core[windows], axis=1) < 26
    flank = values[:, 3].astype(float)-values[:, 2]
    ok &= np.mean(flank[windows] > 60, axis=1) >= .65
    ok &= np.mean(values[windows, :3] < 75, axis=(1, 2)) >= .85
    if not ok.any():
        return None
    k = j[np.argmax(np.where(ok, score, -np.inf))]
    end = k+round(radius)
    body = slice(k+6, k+56)
    # Check the seam between the two cores. Without it this could be
    # the far edge of one broad, slightly misaligned shaft.
    offsets = np.linspace(.25, .75, 11)
    seam = _light(image, line[body, None]+(path[body]-line[body])[:, None]*offsets[:, None])
    contrast = seam.max(axis=1)-np.maximum(core[body], band[body, 0])
    if np.count_nonzero(contrast > 10) < 10:
        return None
    return path[end], path[end+40]


def _overlaid_neighbour(image, unit, trace, normal, radius):
    """A second shaft can emerge halfway along an apparently wide taper."""
    length = min(400, int(math.dist(trace.tip, trace.origin)/unit))
    if length < 140 or trace.base < 3*trace.width:
        return None
    line = trace.tip - np.arange(length)[:, None]*unit*trace.axis
    # Measure the silhouette in quarter radii. One cylinder widens
    # gradually. Two overlapping cylinders can produce a sustained step.
    grid = line[:, None] + np.arange(21)[:, None]*radius*unit*.25*normal
    strip = _light(image, grid).astype(float)
    edge = (strip > 105).argmax(axis=1)
    steps = np.flatnonzero((edge[:-1] >= 3) & (edge[:-1] <= 6) &
                           (edge[1:] >= edge[:-1]+4) & (edge[1:] <= 13))+1
    for k in steps:
        if k < 30 or k+110 > length:
            continue
        if np.any(grid[k-30:k+110] < 0) or np.any(grid[k-30:k+110] >= image.shape[1::-1]):
            continue
        width = round(np.median(edge[k:k+12]))
        if (width < 9 or width > 13 or np.sum(abs(edge[k-30:k]-(width-5)) <= 2) < 24 or
                np.sum(abs(edge[k:k+50]-width) <= 2) < 45):
            continue
        # A hole or dark print can also extend the silhouette. Require
        # a seam separating two dark cores farther towards the camera.
        body = strip[k+30:k+110]
        ridge = body[:, 2:6].max(axis=1) - body[:, [0, 7]].max(axis=1)
        if np.sum((ridge > 10) & (body[:, [0, 7]].max(axis=1) < 70)) < 20:
            continue
        return grid[k+round(radius), width-4], grid[k+60, width-4]
    return None


def _clipped_neighbour(image, unit, trace, normal, radius):
    """Look beside a shaft entering at the frame edge for a shorter parallel one."""
    if np.minimum(trace.origin, image.shape[1::-1]-trace.origin).min() > unit:
        return None
    # At the border the two cylinders nearly touch. Check the narrow seam,
    # the outer edge, and the exposed paper beyond the shorter cylinder.
    line = trace.origin + np.arange(78)[:, None]*unit*trace.axis
    gap = trace.base + radius*unit
    offsets = np.array([0, .45, .55, .65, .85, 1, 1.15, 1.65])
    grid = line[:, None] + offsets[:, None]*gap*normal
    strip = _light(image, grid).astype(float)
    core = strip[:, 4:7]
    bright = np.flatnonzero(core[8:].min(axis=1) > 135)
    if not len(bright):
        return None
    end = bright[0]+8
    if not 34 <= end <= 65 or math.dist(trace.origin, trace.tip) < (end+15)*unit:
        return None
    if (np.any(grid[8:end+11] < 0) or np.any(grid[8:end+11] >= image.shape[1::-1]) or
            core[8:end-2].max() > 70 or core[end+1:end+11].min() < 115):
        return None
    body = strip[8:end-2]
    seam = body[:, 1:4].max(axis=1) - body[:, [0, 5]].max(axis=1)
    if np.mean(seam > 12) < .6 or np.mean(body[:, 7]-body[:, 5] > 15) < .6:
        return None
    return grid[end-round(radius), 5], grid[8, 5]


def neighbours(image, matrix, unit, traces):
    # Estimate the projected radius and taper from other shafts in the
    # same frame. There is no assumed number of impacts.
    long = [t for t in traces if math.dist(t.tip, t.origin) >= 65*unit]
    if len(long) < 2 or unit < 1.5:
        return
    radius = np.clip(np.median([t.width for t in long])/unit, 2.7, 4.2)
    slope = np.median([(t.base-t.width)/math.dist(t.tip, t.origin) for t in long])
    def measured(pair):
        if pair is None:
            return False
        # White padding outside the sensor must never look like exposed paper.
        tip, body = pair
        axis = (tip-body)/math.dist(tip, body)
        ends = np.array([tip+axis*(10+radius)*unit, body])
        if np.any(ends < 0) or np.any(ends >= image.shape[1::-1]):
            return False
        return not _same_path(np.linspace(tip, body, 5), traces, radius*unit)

    for i, t in enumerate(long):
        for other in long[:i]:
            pair = _between(image, unit, t, other, radius)
            if measured(pair):
                yield pair[0]
        for sign in (-1, 1):
            normal = t.axis[::-1]*[sign, -sign]
            pair = _overlaid_neighbour(image, unit, t, normal, radius)
            if measured(pair):
                yield pair[0]
            pair = _clipped_neighbour(image, unit, t, normal, radius)
            if measured(pair):
                yield pair[0]
            pair = _alongside(image, matrix, unit, t, normal, radius, slope)
            if measured(pair):
                yield pair[0]
