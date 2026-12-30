"""Locate visible shafts on one registered five-colour target."""
import math

import cv2 as cv
import numpy as np

from paper import GRID, RADIUS, SCALE, SIDE
from print_divider import colour_offset, shaft_divider
from score import paper_mm, proposal
from shaft_edges import Trace as _Trace, refine_traces, shared_axis as _shared_axis


def torn_print(image, matrix):
    """Look for exposed white fibres next to dark gaps in coloured ink."""
    warp = GRID @ matrix
    raster = cv.warpPerspective(image, warp, (SIDE, SIDE))
    valid = cv.warpPerspective(np.ones(image.shape[:2], np.uint8), warp, (SIDE, SIDE),
                               flags=cv.INTER_NEAREST) > 0
    value = raster.max(axis=2)
    bands = [(RADIUS >= r) & (RADIUS < r + 40) & valid for r in (0, 40, 80)]
    if not all(b.any() for b in bands):
        return False
    ink = np.median([np.percentile(value[b], 65) for b in bands])
    # Stay a mark radius away from the neutral bands and from the yellow
    # centre, where a single large hole already has a separate recovery pass.
    colour = (RADIUS > 43) & (RADIUS < 117) & valid
    kernel = np.ones((6 * SCALE + 1,) * 2, np.uint8)
    near_gap = cv.dilate(((value < .20 * ink) & valid).astype(np.uint8), kernel)
    fibres = colour & (raster.min(axis=2) > .65 * ink) & (near_gap > 0)
    connected = cv.morphologyEx(fibres.astype(np.uint8), cv.MORPH_CLOSE,
                                np.ones((SCALE + 1,) * 2, np.uint8))
    # Require two nominal disk areas in a 40 mm square. Scattered pinholes
    # and white stock outside the face should not change the usual detector.
    area = cv.boxFilter(connected, cv.CV_32S, (40 * SCALE,) * 2, normalize=False)
    return bool(area.max() >= 2 * math.pi * (3 * SCALE)**2)


def _pixels_per_mm(matrix):
    # The homography maps pixel centres to units of one target radius (200 mm).
    # Two 10 mm diameters give the local area scale, even on a tilted sheet.
    cross = np.array([[[-.025, 0], [.025, 0], [0, -.025], [0, .025]]])
    pixels = cv.perspectiveTransform(cross, np.linalg.inv(matrix))[0]
    return math.sqrt(abs(np.linalg.det((pixels[1::2] - pixels[::2]) / 10)))


def _edge_votes(edges, unit):
    """Vote at the midpoint of two neighbouring colour edges, in either polarity."""
    mask = np.zeros_like(edges)
    votes = []
    for transposed, scan in enumerate((edges, edges.T)):
        y, x = np.nonzero(scan)
        gaps = np.diff(x)
        keep = np.flatnonzero((y[1:] == y[:-1]) & (gaps >= 3 * unit) & (gaps <= 28 * unit))
        xy = np.column_stack((x[keep] + gaps[keep] / 2, y[keep]))
        if transposed:
            xy = xy[:, ::-1]
        mask[tuple(np.rint(xy[:, ::-1]).astype(int).T)] = 255
        votes.append((xy, gaps[keep]))
    return mask, votes


def _segments(edges, unit):
    """Fit the midline and the taper over contiguous pairs, anywhere in the image."""
    mask, votes = _edge_votes(edges, unit)
    lines = cv.HoughLines(mask, 1, np.pi / 720, max(36, round(46 * unit)))
    if lines is None:
        return
    # Bound the cost of processing repetitive textures. Each line can contain
    # several disjoint runs, and the same shaft usually receives many votes.
    for rho, theta in lines[:100, 0]:
        normal = np.array([math.cos(theta), math.sin(theta)])
        axis = np.array([-normal[1], normal[0]])
        dim = int(abs(normal[1]) > abs(normal[0]))
        xy, gaps = votes[dim]
        close = np.abs(xy @ normal - rho) < 1.6
        if close.sum() < 30 * unit:
            continue
        points = xy[close]
        along = points @ axis
        if along[-1] < along[0]:
            axis, along = -axis, -along
        widths = gaps[close]
        for seq in np.split(np.arange(len(points)), np.flatnonzero(np.diff(along) > 13 * unit) + 1):
            t = along[seq]
            if len(t) < 32 * unit or t[-1]-t[0] < 46 * unit or len(t) < .46 * (t[-1]-t[0]):
                continue
            slope, bias = np.polyfit(t, points[seq] @ normal, 1)
            direction = axis + slope * normal
            direction /= np.linalg.norm(direction)
            start = t[0] * axis + (bias + slope * t[0]) * normal
            end = t[-1] * axis + (bias + slope * t[-1]) * normal
            # Correct the width of an oblique scan before fitting the two sides.
            radii = widths[seq] * abs(direction[1-dim]) / 2
            fit = np.polyfit(t, radii, 1)
            for _ in range(2):
                valid = np.abs(radii - np.polyval(fit, t)) < 1.25 * unit
                if valid.sum() < .7 * len(t):
                    break
                fit = np.polyfit(t[valid], radii[valid], 1)
            else:
                r1, r2 = np.polyval(fit, [t[0], t[-1]])
                if min(r1, r2) < 1.5 * unit or max(r1, r2) > 12 * unit or abs(fit[0]) > .09:
                    continue
                if r1 < r2:
                    start, end, direction, r1, r2 = end, start, -direction, r2, r1
                yield _Trace(start, direction, end, r2, r1, int(valid.sum()), False)


def _edge_contact(image, trace, unit):
    """Follow the shaft colour until it changes to ink or to a dark contact."""
    h, w = image.shape[:2]

    def margin(p):
        return min(p[0], p[1], w-1-p[0], h-1-p[1])

    start, end, axis = trace.origin, trace.tip, trace.axis
    base, width = trace.base, trace.width
    # A fully visible bar with indistinguishable ends has no known direction.
    if base - width < .65 * unit:
        if margin(start) > margin(end):
            start, end, axis, base, width = end, start, -axis, width, base
        if margin(start) > 3 * unit:
            return None
    if not 1.7 * unit <= width <= 6 * unit or margin(end) < 2 * unit:
        return None
    length = math.dist(start, end)
    t = np.arange(0, length + 30 * unit)
    path = start + t[:, None] * axis
    profile = cv.remap(image, path[:, None].astype(np.float32), None, cv.INTER_LINEAR)[:, 0].astype(float)
    # A ring can extend a pair of edges beyond the actual end. Withhold the
    # last 22 mm from the colour estimate and search back through that region.
    body = (t >= 4 * unit) & (t <= length - 22 * unit)
    centre = np.median(profile[body], axis=0)
    error = np.abs(profile - centre).max(axis=1)
    if np.percentile(error[body], 90) > 26:
        return None
    changes = np.flatnonzero((t > length - 22 * unit) & (error > 39))
    if not len(changes):
        return None
    j = changes[0]
    # Short, broad strips of ink between two rings can mimic a taper.
    # Require at least six mean diameters of visible shaft.
    if (t[j] < max(46 * unit, 6 * (base + width)) or j+3 >= len(t) or margin(path[j]) < 2 * unit or
            np.median(error[j:j+4]) < 39):
        return None
    # Reject gaps between objects and arcs of print. Both sides must stand
    # out from the shaft at the predicted width on most cross sections.
    normal = np.array([-axis[1], axis[0]])
    section = (t >= 2 * unit) & (t < t[j] - 3 * unit)
    radius = base + (width-base) * t[section] / length
    outside = path[section, None] + (radius + 1.6 * unit)[:, None, None] * np.array([-normal, normal])
    sides = cv.remap(image, outside.astype(np.float32), None, cv.INTER_LINEAR).astype(float)
    contrast = np.abs(sides - profile[section, None]).max(axis=2)
    if np.mean(contrast.min(axis=1) > 32) < .55:
        return None
    dark_rim = profile[j+3].max() < min(70, centre.max() * .5)
    tip = path[j] + axis * width * (.72 if dark_rim else -.8)
    if margin(tip) < 0:
        return None
    return _Trace(start, axis, tip, width, base, trace.support, False)


def _colour_traces(image, unit):
    # Use the strongest of the three channel gradients. Equal luminance
    # does not imply equal colour, and a bright shaft has reversed edges.
    scale = min(1., 1.4 / unit, 1024 / max(image.shape[:2]))
    if unit * scale < .5:
        return
    small = cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
    blurred = cv.GaussianBlur(small, (3, 3), .8)
    edges = cv.Canny(blurred, 70, 145)
    seen = []
    for segment in _segments(edges, unit * scale):
        if any(_shared_axis(segment, previous) for previous in seen):
            continue
        trace = _edge_contact(blurred, segment, unit * scale)
        if trace is None:
            continue
        seen.append(trace)
        yield _Trace((trace.origin + .5) / scale - .5, trace.axis, (trace.tip + .5) / scale - .5,
                     trace.width / scale, trace.base / scale, trace.support, trace.uncertain)


def _slender(light, origin, axis, length, radius):
    # A thin shaft may merge with the printed black annulus for dozens
    # of pixels. Follow the central core until it clears, but require
    # independent support on both flanks of most of the measured span.
    radius = max(1., radius)
    normal = axis[::-1] * [1, -1]
    path = origin + np.arange(length)[:, None] * axis
    across = radius * np.array([-2.8, -1.8, -.4, 0, .4, 1.8, 2.8])
    grid = path[:, None] + across[None, :, None]*normal
    strip = cv.remap(light, grid.astype(np.float32), None, cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE).astype(float)
    core = strip[:, 2:5].min(axis=1)
    sides = np.minimum(strip[:, :2].max(axis=1), strip[:, 5:].max(axis=1))
    bright = core > 100
    clear = np.flatnonzero(bright[:-3] & bright[1:-2] & bright[2:-1] & bright[3:])
    if not clear.size:
        return None
    end = int(clear[0])
    if end < max(55, 24*radius) or end + 6 >= length:
        return None
    flank = sides[:end] - core[:end] > 45
    if flank.mean() < .60 or flank[-12:].sum() < 7 or core[end:end+6].mean() - core[end-6:end].mean() < 55:
        return None
    return _Trace(origin, axis, origin + axis*(end-radius), radius, radius, int(flank.sum()), True, slender_core=True)


def _axes(light, min_width=8):
    """Vote for straight midlines of dark runs in rows and columns."""
    h, w = light.shape
    mask = np.zeros_like(light)
    for scan, dst in ((light, mask), (light.T, mask.T)):
        for level in (28, 55, 90):
            dark = scan < level
            y, x = np.nonzero(dark[:, 1:] != dark[:, :-1])
            width = np.diff(x)
            starts = np.flatnonzero((y[1:] == y[:-1]) & dark[y[:-1], x[:-1]+1] &
                                    (width >= min_width) & (width <= 72))
            dst[y[starts], (x[starts] + x[starts+1] + 1) // 2] = 255
    lines = cv.HoughLines(mask, 1, np.pi / 720, 45)
    if lines is None:
        return
    points = np.column_stack(np.nonzero(mask)[::-1])
    seen = []
    for (rho, theta), in lines[:140]:
        normal = np.array([math.cos(theta), math.sin(theta)])
        close = points[np.abs(points @ normal - rho) < 2]
        tangent = np.array([-normal[1], normal[0]])
        along = close @ tangent
        if not len(along) or np.ptp(along) < 40:
            continue
        slope, offset = np.polyfit(along, close @ normal, 1)
        axis = tangent + slope * normal
        axis /= np.linalg.norm(axis)
        point = normal * offset
        # Clip the infinite line to the sensor. Test both directions since
        # the near end may enter through any of the four frame boundaries.
        box = np.array([[0, 0], [w-1, h-1]])
        lower, upper = np.sort((box - point) / np.where(axis == 0, 1e-8, axis), axis=0)
        start, stop = max(lower), min(upper)
        if stop - start < 130:
            continue
        for distance, direction in ((start, axis), (stop, -axis)):
            origin = point + distance * axis
            x, y = np.rint(origin + 15 * direction).astype(int)
            if not (0 <= x < w and 0 <= y < h) or light[y, x] > 100:
                continue
            if any(math.dist(origin, o) < 10 and math.dist(direction, d) < .035 for o, d in seen):
                continue
            seen.append((origin, direction))
            yield origin, direction, int(stop - start)


_FIRST_EDGE_RADIUS = 5


def _edge(samples):
    """Location and strength of the steepest outward rise on each cross section."""
    rise = samples[:, 6:] - samples[:, :-6]
    first = _FIRST_EDGE_RADIUS - 3
    index = np.argmax(rise[:, first:26], axis=1) + first
    return index + 3, rise[np.arange(len(index)), index]


def _contact(sums, t, k, radius):
    # A long clipped region can join an old hole. Use the loss of the
    # reflection on the shaft if it was clearly visible before the gap.
    if sums[k] < 5*4:
        bright = np.flatnonzero(sums[:k] >= 5*4)
        if len(bright):
            start = bright[-1] + 1
            if (2 * radius <= t[k] - t[start] <= 5 * radius and
                    sums[max(0, start-20):start].mean() > 5*12):
                return t[start], True
    # A shorter fade into the dark rim may precede the transition back to
    # paper. Following the bright edge alone would then overshoot the mark.
    drop = sums[5:] - sums[:-5]
    fades = np.flatnonzero((drop < -5*15) & (t[:-5] > t[k]-40) & (t[:-5] < t[k]) &
                           (2*sums[5:] < np.minimum(10*20, sums[:-5])))
    if len(fades) and fades[0] + 5 <= k:
        return t[fades[0]+5], False
    if sums[k+3] < sums[k]:
        return t[k], False
    return t[k+2] - 1.15 * radius, False


def _trace(light, origin, axis, length):
    normal = np.array([-axis[1], axis[0]])
    t = np.arange(0, length, 2)
    path = origin + t[:, None] * axis
    grid = path[:, None] + np.arange(-35, 36)[None, :, None] * normal
    strip = cv.remap(light, grid.astype(np.float32), None, cv.INTER_LINEAR,
                     borderMode=cv.BORDER_REPLICATE).astype(np.float32)
    # Keep sums over five pixels: subtracting two rounded averages can
    # turn a drop of exactly 15 into a false fade in float32 or double.
    sums = strip[:, 33:38].sum(axis=1, dtype=np.int32)
    # A straight dark axis must remain smooth until its first abrupt change.
    change = np.abs(sums[3:] - sums[:-3])
    jumps = np.flatnonzero(((change > 5*25) | ((sums[:-3] < 5*5) & (change > 5*20))) & (t[:-3] > 30))
    if not len(jumps):
        return None
    k = jumps[0]
    end = k + 2
    if t[end] < 120 or sums[6:k].mean() > 5*70:
        return None
    left, a = _edge(strip[:, 35:])
    right, b = _edge(strip[:, 35::-1])
    good = ((np.abs(left-right) <= 4) & (a > 15) & (b > 15) &
            (t < t[end]) & (sums < 5*85))
    if good.sum() < 28:
        return None
    # The two sides of a cylinder project to lines. Refit on cross sections
    # where both sides agree, so a nearby shadow cannot widen the whole shaft.
    widths = (left + right) / 2
    fit = np.polyval(np.polyfit(t[good], widths[good], 1), t)
    pairs = good & (np.abs(left-fit) < 3) & (np.abs(right-fit) < 3)
    support = int(pairs.sum())
    if support < max(22, .27 * end):
        return None
    # A constant width has exactly zero taper. A numerical slope from the
    # least-squares fit can otherwise arbitrarily reverse the orientation.
    fit = (np.full_like(t, widths[pairs][0], dtype=float) if np.ptp(widths[pairs]) == 0
           else np.polyval(np.polyfit(t[pairs], widths[pairs], 1), t))
    if not 4 <= fit[end] <= 13 or fit[0] < fit[end]:
        return None
    sides = ((np.abs(left-fit) < 3) & (a > 13)).astype(int) + ((np.abs(right-fit) < 3) & (b > 13))
    near = np.convolve(sides[:end+1], np.ones(7), 'same')
    if not np.any(near[-49:] >= 6):
        return None
    distance, uncertain = _contact(sums, t, k, fit[end])
    return _Trace(origin, axis, origin + distance * axis, fit[end], fit[0], support, uncertain)


def _same_shaft(a, b):
    if math.dist(a.origin, b.origin) >= 30 or math.dist(a.axis, b.axis) >= .09:
        return False
    if math.dist(a.tip, b.tip) < max(a.width, b.width):
        return True
    # Nearly parallel neighbours can share a dark region at the image edge.
    length = min(math.dist(s.tip, s.origin) for s in (a, b))
    return math.dist(a.origin + length * a.axis, b.origin + length * b.axis) < 2 * max(a.width, b.width)


def _overlap(light, trace):
    """A rapidly widening outline can contain two shafts with separate shadows."""
    if trace.base < 4 * trace.width:
        return None
    u = trace.axis
    v = np.array([-u[1], u[0]])
    # Look for two distinct troughs on the same side of the tip, with lit
    # paper outside and a bright separation across several parallel slices.
    r = trace.width
    along = np.linspace(-5, 3, 41)
    across = np.linspace(1.5, 2.5, 7)
    for side in (-v, v):
        grid = trace.tip + r * (along[None, :, None] * u + across[:, None, None] * side)
        samples = cv.remap(light, grid.astype(np.float32), None, cv.INTER_LINEAR, borderValue=255)
        profile = np.median(samples, axis=0)
        first = np.argmin(profile[8:20]) + 8
        second = np.argmin(profile[23:31]) + 23
        if not 1.5 <= along[second] - along[first] <= 3.5:
            continue
        gap = np.max(profile[first:second])
        floor = max(profile[first], profile[second])
        if floor > 35 or gap - floor < 25 or min(profile[0], profile[-1]) < floor + 60:
            continue
        return trace.tip + r * ((along[first] - along[second]) * u + .75 * side)
    return None


def _visible_miss(image, trace, unit):
    """A dark shaft ending on white stock just beyond the scoring face."""
    if not (2 <= trace.width/unit <= 5 and trace.base >= trace.width and
            math.dist(trace.origin, trace.tip) >= 55*unit):
        return False
    axis = trace.axis
    normal = axis[::-1]*[1, -1]
    distances = np.r_[7:16, -22:-7]
    grid = trace.tip + unit*(distances[:, None, None]*axis + np.array([-10, 0, 10])[:, None]*normal)
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return False
    strip = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR)
    # White paper ahead and alongside the tip rules out tape, a shadow
    # crossing the rim and a shaft which actually continues off the sheet.
    white = strip.min(axis=2) > 125
    return (white[:9].mean() >= .85 and white[9:, ::2].mean(axis=0).min() >= .75
            and np.mean(strip[9:, 1].max(axis=1) < 70) >= .85)


def shaft_marks(image, matrix, *, patterned=False, inspect=False, spot=False, margin=3):
    """Score each independent shaft. None means no usable contact was found."""
    unit = _pixels_per_mm(matrix)
    if not math.isfinite(unit) or unit < .5:
        return None
    # Keep the dark reflection model in its resolved range (roughly 6–10
    # pixels per nominal radius). Never enlarge the input by more than 2x.
    scale = min(1280 / max(image.shape[:2]), 2., np.clip(1., 2 / unit, (10/3) / unit))
    original = image
    if scale != 1:
        image = cv.resize(image, None, fx=scale, fy=scale,
                          interpolation=cv.INTER_AREA if scale < 1 else cv.INTER_LINEAR)

    def sensor(point):
        return ((point + .5) / scale - .5).tolist()

    def usable(trace, pt, frame, density):
        radius = math.hypot(*paper_mm(matrix, pt))
        return radius <= 200+margin or (inspect and not spot and radius <= 220 and
                                 _visible_miss(frame, trace, density))

    gray = cv.cvtColor(image, cv.COLOR_BGR2GRAY)
    sharp = cv.addWeighted(gray, .5, image.max(axis=2), .5, 0)
    light = cv.GaussianBlur(sharp, (5, 5), 1)
    small_radius = margin * unit * scale
    # Compare raster widths to the minimum dark run, including rounding.
    narrow = margin < 2.5 and round(2 * small_radius) <= 8
    traces = []
    for candidate in _axes(sharp if narrow else light, 2 if narrow else 8):
        trace = _slender(sharp, *candidate, small_radius) if narrow else None
        if trace is None:
            trace = _trace(light, *candidate)
        if trace is not None and usable(trace, sensor(trace.tip), image, unit*scale):
            traces.append(trace)
    chosen = []
    for trace in sorted(traces, key=lambda a: -a.support):
        if not any(_same_shaft(trace, other) for other in chosen):
            chosen.append(trace)
    # Retain the more precise reflection-based contact on a shared dark axis.
    # Sample colour edges directly from the sensor to avoid a second resize.
    # The first possible edge bin gives an upper bound, not a resolved
    # diameter. Keep it only if no independent colour pair covers this axis.
    def unresolved(t):
        return inspect and not t.slender_core and t.width == t.base == _FIRST_EDGE_RADIUS
    reserve = [t for t in chosen if unresolved(t)]
    chosen = [t for t in chosen if not unresolved(t)]
    dark_count = len(chosen)
    # Edge-pair width is measured in shaft diameters. Using the full face
    # scale here can erase both sides of a narrow outdoor shaft on resize.
    edge_unit = unit * margin / 3 if narrow else unit
    for trace in _colour_traces(original, edge_unit):
        if not usable(trace, trace.tip, original, unit):
            continue
        trace.origin = (trace.origin + .5) * scale - .5
        trace.tip = (trace.tip + .5) * scale - .5
        trace.base *= scale
        trace.width *= scale
        if not any(_shared_axis(trace, existing) for existing in chosen):
            chosen.append(trace)

    for trace in reserve:
        if not any(_shared_axis(q, trace) for q in chosen[dark_count:]):
            chosen.insert(dark_count, trace)
            dark_count += 1
    if patterned:
        shift = .5 / scale - .5
        scaled = matrix @ np.array([[1/scale, 0, shift], [0, 1/scale, shift], [0, 0, 1]])
        chosen = refine_traces(image, scaled, unit*scale, chosen, dark_count, inspect=inspect and not spot)

    marks, evidence = [], []
    for trace in chosen:
        other = _overlap(light, trace)
        if other is not None and any(math.dist(other, q.tip) < q.width for q in chosen if q is not trace):
            other = None
        for point in (trace.tip, other):
            if point is None:
                continue
            uncertain = trace.uncertain or other is not None
            tolerance = 5 if uncertain else 3.5
            note = 'Перекрывающиеся древки' if other is not None else 'Конец видимого древка'
            pt = sensor(point)
            xy = paper_mm(matrix, pt)
            if patterned:
                offset, tolerance = shaft_divider(original, matrix, xy, tolerance)
            else:
                offset = colour_offset(original, matrix, xy)
            mark = proposal(matrix, pt, note, uncertainty=tolerance, ring_offset=offset)
            if not mark['score'] and not patterned:
                continue
            if not mark['score']:
                # Only a measured contact just outside the rim can be a miss.
                # Never infer one from a missing shaft or the requested count.
                if not trace.backstop and math.hypot(*mark['xy']) > 207 and (
                        point is not trace.tip or not usable(trace, pt, image, unit*scale)):
                    continue
                uncertain = True
            mark.update(reason='shaft', uncertaintyMm=tolerance,
                        scoreAmbiguous=mark['range'][0] != mark['range'][1])
            if uncertain:
                mark['positionUncertain'] = True
            for previous in marks:
                if math.dist(previous['xy'], mark['xy']) < 6:
                    previous['positionUncertain'] = mark['positionUncertain'] = True
            marks.append(mark)
            if inspect:
                evidence.append(_Trace(np.array(sensor(trace.origin)), trace.axis, np.array(pt),
                                       trace.width/scale, trace.base/scale, trace.support, uncertain))
    if inspect:
        from shaft_print import inspect_contacts
        marks = inspect_contacts(original, matrix, unit, marks, evidence, spot=spot, margin=margin)
    return marks or None
