"""Follow paired colour edges across changes of background on a small face."""
from dataclasses import dataclass
import math

import cv2 as cv
import numpy as np

from score import paper_mm


@dataclass
class Guide:
    origin: np.ndarray
    tip: np.ndarray
    axis: np.ndarray
    quality: float
    fragment: bool = False
    dark_span: bool = False


def _pairs(image, matrix, unit):
    # A light arrow can disappear in luminance but retain one edge in red
    # and the other in blue. Work in camera coordinates scaled to nominal mm.
    lsd = cv.createLineSegmentDetector(cv.LSD_REFINE_STD)
    lines = [lsd.detect(layer)[0] for layer in cv.split(image)]
    if not any(a is not None for a in lines):
        return
    pts = np.concatenate([a for a in lines if a is not None]).reshape(-1, 2, 2).astype(float)/unit
    lengths = np.linalg.norm(pts[:, 1]-pts[:, 0], axis=1)
    # Short segments of the printed circles would crowd out the short
    # straight edges we need at crossings. Keep long lines in any direction.
    radii = np.linalg.norm(cv.perspectiveTransform(pts*unit, matrix), axis=2)*200
    tangent = (np.ptp(radii, axis=1) <= 4) & (abs(radii.mean(axis=1) % 20 - 10) >= 6)
    lengths[tangent & (lengths < 45)] = 0
    pick = np.argsort(-lengths, kind='stable')[:640]
    pick = pick[lengths[pick] > 16]
    pts, lengths = pts[pick], lengths[pick]
    axis = (pts[:, 1]-pts[:, 0])/lengths[:, None]
    i, j = np.where(np.triu(abs(axis @ axis.T) > .997, 1))
    v = axis[i]
    normal = v[:, ::-1]*[1, -1]
    delta = pts[j]-pts[i, 0, None]
    x = (delta*v[:, None]).sum(axis=2)
    y = (delta*normal[:, None]).sum(axis=2)
    start = np.maximum(x.min(axis=1), 0)
    stop = np.minimum(x.max(axis=1), lengths[i])
    span = stop-start
    slope = (y[:, 1]-y[:, 0])/(x[:, 1]-x[:, 0])
    offset = y[:, 0]-slope*x[:, 0]
    width0, width1 = offset+start*slope, offset+stop*slope
    valid = ((span >= 16) & (width0*width1 > 0) & (np.minimum(abs(width0), abs(width1)) >= 3)
             & (np.maximum(abs(width0), abs(width1)) <= 12))
    taken = []
    for k in np.flatnonzero(valid)[np.argsort(-span[valid], kind='stable')]:
        direction = v[k] + .5*slope[k]*normal[k]
        direction /= np.linalg.norm(direction)
        half = (width0[k]+width1[k])*.25
        centre = pts[i[k], 0] + (start[k]+stop[k])*.5*v[k] + half*normal[k]
        if any(abs(direction @ w) > .9997 and abs((c-centre) @ normal[k]) < 1.6 for c, w in taken):
            continue
        taken.append((centre, direction))
        if abs(half) <= 4:
            yield centre, direction, span[k], abs(half)
        if len(taken) >= 70:
            break


def _white_end(matrix, unit, centre, axis, length, half, strip, valid, core):
    """Test a local pair of edges terminating on white, even at a corner."""
    if length < 30:
        return None
    mid = len(strip)//2
    near = mid+round(length/2)
    if near+22 >= len(strip):
        return None
    # Find the jump from the dark tip to white paper. Even a narrow strip
    # before the black ring is enough when both sides agree behind it.
    j = np.arange(near-5, near+17)
    step = core[j+2]-core[j-2]
    k = j[step.argmax()]
    if (step.max() < 80 or not valid[k+5] or
            np.median(strip[k+1:k+5, 11:14].min(axis=2)) < 135):
        return None
    tip = (centre+(k-mid-half)*axis)*unit
    xy = paper_mm(matrix, tip)
    if math.hypot(*xy) <= 165 or max(map(abs, xy)) > 203:
        return None
    flanks = strip[k-28:k-6, [4, 20]].min(axis=2)
    if (np.median(flanks, axis=0).min() < 125 or
            np.median(flanks-core[k-28:k-6, None], axis=0).min() < 70):
        return None
    # Follow the same narrow dark centre back to the frame or across a long
    # stretch of the sheet. Don't join over a gap of bright paper.
    dark = valid[:k-4] & (core[:k-4] < 100)
    gaps = np.flatnonzero(~dark[2:] & ~dark[1:-1] & ~dark[:-2])
    start = int(gaps[-1]+3) if len(gaps) else 0
    if k-start < 55 or not valid[start] or dark[start:].mean() < .9:
        return None
    origin = (centre+(start-mid)*axis)*unit
    if valid[max(0, start-8)]:
        sides = strip[start:k-6, [4, 20]]
        contrast = sides.max(axis=2).min(axis=1)-core[start:k-6]
        if k-start < 120 or np.count_nonzero(contrast > 70) < 60:
            return None
    return Guide(origin, tip, axis, 2., dark_span=True)


def _clipped_end(matrix, unit, centre, axis, half, strip, valid, traces):
    """A cropped shaft can briefly vanish against dark tape at the rim."""
    mid = len(strip)//2
    if not valid[mid] or valid[mid-45]:
        return None
    first = mid-np.argmin(valid[mid::-1])+1
    # Use a neighbour to confirm width and direction before following a
    # short pair through tape. A tape corner alone is not a second shaft.
    if not any(t.axis @ axis > .99 and .65 < half*unit/t.width < 1.5 and
               15 < math.dist(centre*unit, t.tip)/unit < 100 for t in traces):
        return None
    core = strip[:, 11:14].max(axis=(1, 2))
    clear = np.flatnonzero(core[mid:mid+55] > 85)
    if not len(clear):
        return None
    end = mid+clear[0]
    if (end-first < 30 or end-mid < 10 or not valid[end+10] or
            np.quantile(core[first:end], .9) > 50 or
            np.median(strip[end+2:end+10, 11:14].min(axis=2)) < 130):
        return None
    sides = strip[first:end, [5, 19]].max(axis=2).min(axis=1)
    contrast = sides-core[first:end]
    if (np.count_nonzero(contrast > 55) < 8 or np.max(contrast[-5:]) < 90):
        return None
    tip = (centre+(end-mid-half)*axis)*unit
    if 165 < math.hypot(*paper_mm(matrix, tip)) <= 203:
        return Guide((centre+(first-mid)*axis)*unit, tip, axis, 1.)
    return None


def _ends(image, matrix, unit, centre, axis, length, half, traces=()):
    t = np.arange(-400, 401)
    normal = axis[::-1]*[1, -1]
    grid = (centre + t[:, None, None]*axis + np.arange(-12, 13)[:, None]*normal)*unit
    valid = np.all((grid[:, 12] >= 1) & (grid[:, 12] < np.array(image.shape[1::-1])-1), axis=1)
    strip = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR,
                     borderMode=cv.BORDER_REPLICATE).astype(np.float32)
    # Both sides must differ from a stable core. The signs can change
    # independently as the shaft runs from white to black and back.
    gradient = abs(strip[:, 3:19]-strip[:, 7:23]).max(axis=2)
    left, right = gradient[:, 1:7].max(axis=1), gradient[:, 8:14].max(axis=1)
    core = strip[:, 11:14].mean(axis=1)
    side = strip[:, [4, 20]]
    contrast = abs(side-core[:, None]).max(axis=2).min(axis=1)
    jitter = abs(np.roll(core, -1, axis=0)-np.roll(core, 1, axis=0)).max(axis=1)
    strength = np.minimum(np.minimum(left, right), contrast)
    weight = np.clip((strength-8)/42, 0, 1)*np.clip((48-jitter)/30, 0, 1)*valid
    # Test both ends of the segment. Require continuity from the near edge
    # of the frame and a clear change just beyond the proposed contact.
    begin = int(400-length*.45)
    j = np.arange(400+int(.38*length), len(t)-15)
    if begin < 0 or not len(j):
        return
    light = core.max(axis=1)
    for sign in (-1, 1):
        if traces and length < 45:
            clipped = _clipped_end(matrix, unit, centre, sign*axis, half,
                                   strip[::sign], valid[::sign], traces)
            if clipped is not None:
                yield clipped
        white = _white_end(matrix, unit, centre, sign*axis, length, half,
                           strip[::sign], valid[::sign], light[::sign])
        if white is not None:
            yield white
        runs = np.r_[0., np.cumsum(weight[::sign], dtype=float)]
        prior = np.flatnonzero(valid[::sign][:begin])
        body = (runs[j-3]-runs[j-26])/23
        after = (runs[j+14]-runs[j+4])/10
        color = core[::sign]
        jump = abs(color[j-3]-color[j+3]).max(axis=1)
        support = runs[j]-runs[begin]
        density = support/(j-begin)
        merit = body-after + .35*np.minimum(jump/70, 1) + .015*support - .013*(j-begin-support)
        weak = (body < .48) & ((body < .30) | (density < .70) | (after > .15) | (jump < 32))
        merit[(after > .4) | weak | (density < .45) | (jump < 21) | ~valid[::sign][j+12]] = 0
        k = merit.argmax()
        if merit[k] < 1:
            continue
        end = j[k]
        pt = (centre + sign*(t[end]-half)*axis)*unit
        r = math.hypot(*paper_mm(matrix, pt))
        quality = density[k]+body[k]-after[k]
        # A local ending without continuous sides back to the frame is
        # evidence only at a separately observed crossing or on a known axis.
        if r < 200 and support[k] > 28 and body[k] > .5 and after[k] < .12 and jump[k] > 65:
            yield Guide((centre + sign*t[begin]*axis)*unit, pt, sign*axis, quality, fragment=True)
        if density[k] < .70 or after[k] > .28 or jump[k] < 28:
            continue
        if len(prior) and begin-prior[0] >= 20 and runs[begin]-runs[prior[0]] < .25*(begin-prior[0]):
            continue
        rear = begin
        if support[k] < 40:
            # A bright section near the tip can be much shorter than the
            # shaft. Demand confirmation all the way back to the frame.
            if not len(prior) or support[k] < 20 or body[k] < .8 or after[k] > .15:
                continue
            rear = prior[0]
            if runs[end]-runs[rear] < max(40, .7*(end-rear)):
                continue
        start = (centre + sign*t[rear]*axis)*unit
        if r > 210 or math.hypot(*paper_mm(matrix, start)) <= r+24:
            continue
        if r > 160:
            # A fold or the edge of a sheet is often a step in brightness.
            # On the white rim a shaft must be darker than both flanks.
            flank = side[::sign][end-24:end-5].max(axis=2)
            shade = color[end-24:end-5].max(axis=1)
            if np.median(flank-shade[:, None], axis=0).min() < 10:
                continue
            # A penumbra can broaden until only the distant edges remain.
            # Require a previously distinct core so a wide shaft survives.
            if np.median(shade) > 85:
                near = strip[::sign][end-40:end-2, [7, 17]]
                edges = abs(near-color[end-40:end-2, None]).max(axis=2)
                if (np.median(edges[:16].min(axis=1)) > 30 and
                        np.median(edges[-10:].max(axis=1)) < 12):
                    continue
            # Drifting off the side of another arrow produces a slow fade.
            # Only demand a sharp step on white, beyond the uncertainty
            # of the black/white boundary and the radius of the shaft.
            rim = color[end-5:end+5]
            if r > 165 and abs(np.diff(rim, axis=0)).max() < .3*np.ptp(rim, axis=0).max():
                continue
        if r > 200:
            # At the outer rim, tape on a dark backing can end exactly at
            # the paper edge. Require bright paper alongside the arrow too.
            background = color[end+5:end+10].max(axis=1).mean()
            if background < 130 or np.median(flank, axis=0).max() < background-25:
                continue
        yield Guide(start, pt, sign*axis, quality)


def guides(image, matrix, unit, traces=()):
    ends = [g for pair in _pairs(image, matrix, unit) for g in _ends(image, matrix, unit, *pair, traces)]
    ends.sort(key=lambda g: -g.quality)
    return [g for g in ends if not g.fragment], [g for g in ends if g.fragment]


def _junction(origin, axis, end, other, unit):
    """Two finite shafts must cross close to the observed edge termination."""
    normal = other.axis[::-1]*[1, -1]
    speed = axis @ normal
    if abs(speed) < .4:
        return None
    along = (other.tip-origin) @ normal / speed
    pt = origin + axis*along
    behind = (other.tip-pt) @ other.axis
    if (along > 40*unit and 14*unit < behind < math.dist(other.origin, other.tip)-12*unit
            and math.dist(pt, end) <= 10*unit):
        return pt
    return None


def crossed_ends(trace, traces, fragments, unit):
    """Trace the exposed part of a shaft between two crossings.

    A weak fit can point back towards the vanes. Only reverse it if a
    second pair of edges ends at a crossing with a resolved shaft and
    another short segment terminates on the exposed part of this one.
    """
    if not trace.uncertain or trace.support:
        return None
    for front in fragments:
        if (front.axis @ trace.axis > -.98 or math.dist(front.tip, trace.origin) > 25*unit
                or abs((front.tip-trace.tip) @ (trace.axis[::-1]*[1, -1])) > 6*unit):
            continue
        for other in traces:
            if other is trace or not other.support:
                continue
            tip = _junction(trace.tip, -trace.axis, front.tip, other, unit)
            if tip is None:
                continue
            for rear in fragments:
                contact = _junction(rear.origin, rear.axis, rear.tip, trace, unit)
                if contact is not None and math.dist(contact, front.origin) < 12*unit:
                    return tip, contact, rear.origin
    return None


def _unbroken_extension(image, trace, guide, unit):
    # A glossy shaft can change colour gradually, but a gap on the paper
    # would produce a step inside the extension. Stay on the measured axis.
    length = (guide.tip-trace.tip) @ guide.axis / unit
    path = guide.tip - np.arange(3, length)[:, None]*unit*guide.axis
    if len(path) < 4 or np.any(path < 0) or np.any(path >= image.shape[1::-1]):
        return False
    core = cv.remap(image, path[None].astype(np.float32), None, cv.INTER_LINEAR)[0]
    return np.max(cv.absdiff(core[3:], core[:-3])) < 55


def hidden_continuation(image, trace, fragments, unit):
    """Confirm a long shaft on both sides of a false stop at the vanes."""
    if math.dist(trace.origin, trace.tip) < 60*unit:
        return None
    normal = trace.axis[::-1]*[1, -1]
    candidates = []
    for guide in fragments:
        delta = guide.tip-trace.tip
        if (guide.axis @ trace.axis < .995 or delta @ trace.axis < 30*unit
                or abs(delta @ normal) > 2*trace.width):
            continue
        # A short extension is only safe if the paired edges straddle
        # the apparent tip, with a measured segment on each side.
        if trace.uncertain or delta @ trace.axis < 60*unit:
            if (not trace.support or (trace.tip-guide.origin) @ guide.axis < 20*unit or
                    not _unbroken_extension(image, trace, guide, unit)):
                continue
        flank = guide.axis[::-1]*[1, -1]
        if max(abs(delta @ flank), abs((guide.tip-trace.origin) @ flank)) <= trace.width:
            candidates.append(guide)
    if not candidates:
        return None
    # The colour of the core must continue through the apparent end. Also
    # require the far contact to be supported by more than one edge fit.
    path = trace.tip + np.arange(-6, 8)[:, None]*unit*trace.axis
    core = cv.remap(image, path[None].astype(np.float32), None, cv.INTER_LINEAR)[0]
    if np.ptp(core, axis=0).max() > 35:
        return None
    for g in candidates:
        short = (g.tip-trace.tip) @ trace.axis < 60*unit
        evidence = candidates if trace.uncertain or short else fragments
        if any(f is not g and g.axis @ f.axis > .99 and math.dist(f.tip, g.tip) < 6*unit
               and math.dist(f.origin, g.origin) > 30*unit for f in evidence):
            return g.tip
    return None
