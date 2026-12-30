"""Resolve dark neighbours of already measured shafts in one camera image."""
import math

import cv2 as cv
import numpy as np


def duplicate_fit(weak, strong):
    """The weaker centre line must lie inside the stronger taper throughout."""
    if (weak.support <= 0 or 2*weak.support >= strong.support or weak.axis @ strong.axis < .995
            or weak.base < 3*weak.width):
        return False
    points = np.array([weak.tip, weak.origin])-strong.tip
    length = math.dist(strong.tip, strong.origin)
    along = -points @ strong.axis
    if not length or along[1] > length+strong.base:
        return False
    # A shorter edge fit can stop one diameter early on the same core.
    # Never extend this allowance past the observed tip or to a short fragment.
    if (math.dist(weak.tip, strong.tip) >= strong.width and
            not (0 < along[0] < 2*strong.width and along[1]-along[0] > .8*length)):
        return False
    radii = strong.width+(strong.base-strong.width)*along/length
    # Both sides of the fitted taper are straight, so checking both ends
    # also covers the intermediate points. Close but diverging shafts stay.
    return np.all(abs(points @ (strong.axis[::-1]*[1, -1])) < radii)


def _light(image, grid, *, fill=255):
    return cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR,
                    borderMode=cv.BORDER_CONSTANT, borderValue=(fill,)*3).max(axis=2)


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


def same_path(points, traces, radius):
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


def reversed_group(image, unit, trace, traces):
    """A pair can narrow towards the camera where the silhouettes merge."""
    t = trace
    length = int(math.dist(t.origin, t.tip)/unit)
    if not t.uncertain or not t.support or length < 65 or t.width < 2.5*unit:
        return []
    normal = t.axis[::-1]*[1, -1]
    wide = t.base >= 6*unit
    # Require an independent direction cue from a nearby parallel arrow.
    if not any(t.axis @ q.axis < -.97 and
               5*unit < abs((q.tip-t.origin) @ normal) < (18 if wide else 12)*unit and
               abs((q.tip-t.origin) @ t.axis) < 50*unit for q in traces):
        return []
    line = t.origin + np.arange(-8, length+21)[:, None]*unit*t.axis
    grid = line[:, None] + np.arange(-5, 6)[:, None]*unit*normal
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return []
    light = _light(image, grid).astype(float)
    # Paper before the cap, then uninterrupted material through and at
    # least 20 mm beyond the alleged tip. Never flip on taper alone.
    ends = []
    for col in ([1, 9] if wide else [5]):
        core = light[:, col-1:col+2]
        if np.max(core[-31:, 1]) > 70:
            return []
        bright = np.flatnonzero(core[:, 1] > 80)
        if not len(bright):
            return []
        k = bright[-1]+1
        if (k < 8 or k > 56 or np.median(core[k-8:k]) < 145 or
                np.max(core[k+2:k+32]) > 70 or np.std(core[k+2:, 1]) > 16 or
                np.min(core[k:k+3, 1]) > 22):
            return []
        ends.append(k)
    if wide:
        # Two distinct cores must be separated by a visible seam.
        k = max(ends)
        seam = light[k:k+16, 5]-light[k:k+16, [1, 9]].max(axis=1)
        if abs(ends[0]-ends[1]) > 12 or np.sum(seam > 20) < 4:
            return []
        return [grid[i+3, j] for i, j in zip(ends, [1, 9])]
    return [line[ends[0]+3]]


def _short_neighbour(image, unit, trace, normal):
    """A short exposed end beside a shaft before the two silhouettes merge."""
    r = trace.width
    if not 2.5*unit <= r <= 4.5*unit or math.dist(trace.origin, trace.tip) < 45*unit:
        return None
    line = trace.tip - np.arange(76)[:, None]*unit*trace.axis
    grid = line[:, None] + np.arange(31)[:, None]*(r/8)*normal
    light = _light(image, grid).astype(float)
    if np.median(light[:10, 0]) > 70:
        return None
    best = None
    for col in range(13, 21):
        core = light[:, col-1:col+2]
        # A separate rim must be visible across the entire sampled core.
        steps = (core[7:46].min(axis=1) > 100) & (core[10:49].max(axis=1) < 65)
        for k in np.flatnonzero(steps)+9:
            rim = np.median(core[k:k+5])
            if rim > 40 or np.median(core[k-8:k-1]) < 140:
                continue
            body = slice(k+3, k+28)
            # Demand a bright seam between dark cores and visible paper
            # beyond the second one. A reflection by itself is insufficient.
            if (np.max(light[body, 0]) > 85 or np.sum(core[body] > 70) > 3 or
                    np.std(core[body, 1]) > 14):
                continue
            region = grid[k-8:k+28, [0, col+10]]
            if np.any(region < 0) or np.any(region >= image.shape[1::-1]):
                continue
            seam = light[body, 5:col-2].max(axis=1)-np.maximum(light[body, 0], core[body, 1])
            ridge = np.count_nonzero(seam >= 12)
            exposed = np.count_nonzero(light[body, col+10] > 115)
            if min(ridge, exposed) < 16:
                continue
            quality = ridge+exposed
            if best is None or quality > best[0]:
                best = quality, (grid[k+round(r/unit), col], grid[k+24, col])
    return best[1] if best else None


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


def _crossed_neighbour(image, unit, trace):
    """Follow opposite exposed edges of a shaft passing behind another."""
    length = math.dist(trace.origin, trace.tip)
    radius = trace.width/unit
    if length < 70*unit or not 2.5 <= radius <= 5:
        return None
    y = np.arange(min(180, int(length/unit)))
    axis = trace.tip - y[:, None]*unit*trace.axis
    normal = trace.axis[::-1]*[1, -1]
    # Padding must not supply a bright edge. Conversely, when validating
    # the dark core below, padding must not extend it beyond the sensor.
    band = _light(image, axis[:, None]+np.arange(-28, 28.5, .5)[:, None]*unit*normal, fill=0)
    widths = radius+y*(trace.base-trace.width)/length
    sides = []
    for sign in (-1, 1):
        half = band[:, 56::sign]
        k = (half > 125).argmax(axis=1)
        edge = k*.5-.25
        rows = y[(edge > widths+1) & (edge < widths+2.5*radius) & (k < 54) &
                 (half[y, np.minimum(k+2, 56)] > 155) & (half[y, k-3] < 105)]
        if len(rows) < 10:
            return None
        run = max(np.split(rows, np.flatnonzero(np.diff(rows) > 2)+1), key=len)
        if len(run) < 10:
            return None
        slope, bias = np.polyfit(run, sign*edge[run], 1)
        if np.std(sign*edge[run]-run*slope) > .5:
            return None
        sides.append((run, slope, bias))
    (left, a, b), (right, c, d) = sides
    # Distinct exposed sections with a real crossing between them. The
    # two fitted edges must form a taper, not a widening paper gap.
    if (len(left)+len(right) < 36 or not .1 < abs((a+c)/2) < .5 or not 0 <= c-a <= .25 or
            not (left[-1] < right[0] and a > 0 or right[-1] < left[0] and c < 0)):
        return None
    centre = ((a+c)*y+b+d)/2
    width = ((c-a)*y+d-b)/2
    path = axis + centre[:, None]*unit*normal
    stop = max(left[-1], right[-1])+1
    if centre[0]*centre[stop-1] >= 0:
        return None
    grid = path[:, None]+width[:, None, None]*np.array([-.25, 0, .25])[:, None]*unit*normal
    light = _light(image, grid)
    core = np.median(light, axis=1)
    bright = np.flatnonzero(core[:min(left[0], right[0])] > 140)
    if len(bright) < 3:
        return None
    k = bright[-1]+1
    if (stop-k < 50 or min(core[k:k+4]) > 50 or np.min(core[k-3:k]) < 135 or
            not .7*radius < width[k] < 1.4*radius or
            np.mean(light[k:stop] < 110) < .95 or np.max(core[k:stop]) > 145):
        return None
    return path[k+round(width[k])], path[stop-1]


def _exposed_core(image, tip, body, radius, side):
    """A shared tear can extend past the outer edge of one of two touching shafts."""
    axis = (body-tip)/math.dist(body, tip)
    normal = axis[::-1]*[1, -1]
    if normal @ side < 0:
        normal = -normal
    along = np.arange(-2, 33)/4
    grid = tip + radius*(along[:, None, None]*axis + np.array([-.3, 0, .3, 1.5])[:, None]*normal)
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return tip
    light = _light(image, grid)
    core = np.median(light[:, :3], axis=1)
    dark, lit = np.median(core[:5]), np.median(core[18:])
    # Require exposed backing outside the cylinder, followed by bright
    # paper next to a stable, brighter shaft. Locate the half-height edge.
    if (dark > 12 or lit-dark < 15 or np.std(core[18:]) > 8 or
            np.median(light[3:11, 3]) > 12 or np.median(light[18:, 3]) < 110):
        return tip
    k = np.flatnonzero(core >= (dark+lit)/2)[0]
    if 4 <= k <= 10 and np.min(core[k:18]) >= (dark+lit)/2:
        return grid[k, 1]
    return tip


def _touching_pair(image, unit, trace, normal):
    """Two shafts touching near the paper can separate nearer the camera."""
    radius = trace.width/unit
    if not 2.5 <= radius <= 5 or math.dist(trace.origin, trace.tip) < 150*unit:
        return []
    y = np.arange(6, 81)
    line = trace.tip - y[:, None]*unit*trace.axis
    band = _light(image, line[:, None]+np.arange(0, 40, .5)[:, None]*unit*normal, fill=0)
    # Find a broad dark strip separated from the known shaft by lit paper.
    rising = (band[:, 10:30] < 90) & (band[:, 9:29] >= 90) & (band[:, 7:27] > 125)
    start = rising.argmax(axis=1)+10
    end = np.argmax((np.arange(80) > start[:, None]) & (band > 105), axis=1)
    good = rising.any(axis=1) & (end-start >= 6*radius) & (end-start <= 12*radius)
    if good.sum() < 40:
        return []
    edges = np.stack((start, end), axis=1)*.5-.25
    fit = np.polyfit(y[good], edges[good], 1)
    good &= np.max(abs(edges-y[:, None]*fit[0]-fit[1]), axis=1) < 1.5
    if good.sum() < 36 or np.ptp(y[good]) < 45:
        return []
    slope, offset = np.polyfit(y[good], edges[good], 1)
    if max(abs(slope)) > .2 or not 0 <= slope[1]-slope[0] <= .15:
        return []
    # The outer edges constrain two centre lines. A long visible seam
    # between dark cores is independent evidence for the split.
    y = np.arange(-80, min(210, int(math.dist(trace.origin, trace.tip)/unit)))
    edges = offset+y[:, None]*slope
    width = edges[:, 1]-edges[:, 0]
    paths = trace.tip - y[:, None]*unit*trace.axis
    grid = paths[:, None]+(edges[:, :1]+width[:, None]*np.array([.25, .5, .75]))[:, :, None]*unit*normal
    light = _light(image, grid)
    body = light[80:, ::2]
    seam = light[80:, 1].astype(float)-body.max(axis=1)
    if np.max(np.mean(body > 75, axis=0)) > .05 or np.sum(seam > 60) < 24:
        return []
    result = []
    for j in (0, 2):
        k = np.flatnonzero(light[:80, j] > 115)
        if not len(k):
            return []
        k = k[-1]+1
        if (k < 12 or np.median(light[k-10:k, j]) < 155 or
                np.mean(light[k:k+55, j] < 75) < .95 or width[k] < 3*radius):
            return []
        tip, body = grid[k+round(radius), j], grid[120, j]
        result.append((_exposed_core(image, tip, body, radius*unit, (j-1)*normal), body))
    return result


def neighbours(image, matrix, unit, traces):
    # Estimate the projected radius and taper from other shafts in the
    # same frame. There is no assumed number of impacts.
    long = [t for t in traces if math.dist(t.tip, t.origin) >= 65*unit]
    if not long or unit < 1.5:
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
        return not same_path(np.linspace(tip, body, 5), traces, radius*unit)

    for i, t in enumerate(long):
        pair = _crossed_neighbour(image, unit, t)
        if measured(pair):
            yield pair[0]
        for other in long[:i]:
            pair = _between(image, unit, t, other, radius)
            if measured(pair):
                yield pair[0]
        for sign in (-1, 1):
            normal = t.axis[::-1]*[sign, -sign]
            for pair in _touching_pair(image, unit, t, normal):
                if measured(pair):
                    yield pair[0]
            if len(long) < 2:
                continue
            pair = _overlaid_neighbour(image, unit, t, normal, radius)
            if measured(pair):
                yield pair[0]
            pair = _clipped_neighbour(image, unit, t, normal, radius)
            if measured(pair):
                yield pair[0]
            pair = _alongside(image, matrix, unit, t, normal, radius, slope)
            if measured(pair):
                yield pair[0]
    if len(long) >= 2:
        for t in traces:
            for sign in (-1, 1):
                pair = _short_neighbour(image, unit, t, t.axis[::-1]*[sign, -sign])
                if measured(pair):
                    yield pair[0]
