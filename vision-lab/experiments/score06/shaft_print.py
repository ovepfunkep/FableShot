"""Additional single-image evidence for --shafts. Measurements use nominal paper mm."""
from dataclasses import dataclass
import math

import cv2 as cv
import numpy as np

from print_divider import shaft_divider, sloping_divider, white_divider
from score import grading_radius, paper_mm, project, proposal
from shaft_clearance import measured_boundary, verified_tolerance
from shaft_contact import refined_contact
from shaft_guides import crossed_ends, guides, hidden_continuation
from shaft_groups import duplicate_fit, is_vane, joined_tips, neighbours, reversed_group
from shaft_nocks import paired_contacts, short_contacts


_PAPER_MARGIN_MM = 32


def _hole_on_black(image, matrix, unit, trace):
    """A shaft seen over blue can be traced too far into smooth black ink."""
    if not 120 < math.hypot(*paper_mm(matrix, trace.tip)) < 160:
        return None
    length = min(70, int(math.dist(trace.origin, trace.tip)/unit))
    if length < 40:
        return None
    path = trace.tip - np.arange(length)[:, None]*unit*trace.axis
    radii = np.linalg.norm(cv.perspectiveTransform(path[None], matrix)[0], axis=1)*200
    if radii[20] >= radii[0]-5:
        return None
    normal = trace.axis[::-1]*[1, -1]
    offsets = np.array([-3, -.5, 0, .5, 3])
    grid = path[:, None]+offsets[:, None]*trace.width*normal
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return None
    light = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR).max(axis=2)
    # The apparent tip and both sides have to be plain ink. A narrow
    # reflection or dark core reaching that point is evidence to keep it.
    ink = light[1:11]
    if np.ptp(ink) > 15 or np.median(ink) > 85:
        return None
    core = np.median(light[:, 1:4], axis=1)
    sides = light[:, [0, 4]].min(axis=1)
    # Look for the dark puncture on the axis. Behind it we need both
    # visible sides of the shaft, not just another puncture in the ink.
    i = 12+np.argmin(core[12:-20])
    body = slice(i+6, i+20)
    if (radii[i] < 115 or core[i] > .45*np.median(ink) or
            np.median(core[i-6:i-2])-core[i] < 20 or
            np.median(core[body])-core[i] < 8 or
            np.max(core[body]) > 75 or np.median(sides[body]-core[body]) < 60):
        return None
    return path[i].tolist()


def _through_black(image, matrix, unit, trace):
    """A shaft can lose its two edges at the white/black transition before it ends."""
    if abs(math.hypot(*paper_mm(matrix, trace.tip)) - 160) > 11:
        return None
    t = np.arange(121)
    axis = trace.axis
    path = trace.tip + t[:, None] * unit * axis
    radii = np.linalg.norm(cv.perspectiveTransform(path[None], matrix)[0], axis=1) * 200
    if radii[14] > radii[0] - 3:
        return None
    normal = axis[::-1] * [1, -1]
    across = np.linspace(-2.7, 2.7, 19) * trace.width
    grid = path[:, None] + across[:, None] * normal
    valid = ((grid >= 0) & (grid < image.shape[1::-1])).all(axis=(1, 2))
    strip = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR).astype(float)
    core = np.median(strip[:, 8:11], axis=1)
    left = np.median(strip[:, 1:5], axis=1)
    right = np.median(strip[:, 14:18], axis=1)
    # There may be a lighter reflection against the black ink. Require a colour
    # difference from both sides regardless of the sign of the intensity change.
    contrast = np.minimum(np.linalg.norm(left - core, axis=1), np.linalg.norm(right - core, axis=1))
    light = np.minimum(left.max(axis=1), right.max(axis=1))
    prefix = np.r_[0., np.cumsum(np.clip((contrast - 6) / np.maximum(12, light / 3), 0, 1))]
    ends = np.arange(20, len(t) - 15)
    before = (prefix[ends] - prefix[ends - 17]) / 17
    after = (prefix[ends + 15] - prefix[ends + 2]) / 13
    continuity = (prefix[ends] - prefix[8]) / (ends - 8)
    jump = np.linalg.norm(core[ends + 3] - core[ends - 2], axis=1)
    quality = before - after + .7 * continuity + .4 * np.minimum(jump / 90, 1)
    quality[(before <= .47) | (after >= .46) | (~valid[ends + 14])] = 0
    i = quality.argmax()
    if continuity[i] <= .65 or quality[i] <= 1.35 or jump[i] < 25:
        return None
    # The far rim lies one projected shaft radius beyond the contact.
    centre = ends[i] - round(trace.width / unit)
    # On a black-to-blue transition the strongest jump may be the printed
    # boundary. Look for an earlier puncture followed by exposed black ink.
    if centre >= 14 and abs(radii[centre]-120) < 10:
        light = core.max(axis=1)
        hole = centre-10 + np.argmin(light[centre-10:centre])
        if (light[hole] < 12 and np.median(light[hole-4:hole]) > light[hole]+6 and
                22 < np.median(light[hole+2:hole+6]) < 85 and
                np.min(light[centre+5:centre+10]) > 120):
            centre = hole
    return path[centre].tolist() if centre > 0 else None


def _residual(image, matrix, radius):
    """Find pixels dissimilar to typical ink at the same distance from the centre."""
    c = radius + _PAPER_MARGIN_MM
    grid = np.array([[200, 0, c], [0, 200, c], [0, 0, 1.]]) @ matrix
    size = (2*c + 1, 2*c + 1)
    frame = cv.warpPerspective(image, grid, size)
    valid = cv.warpPerspective(np.ones(image.shape[:2], np.uint8), grid, size)
    angles = np.deg2rad(np.arange(360))
    rays = np.column_stack((np.cos(angles), np.sin(angles)))
    polar = (c + rays[None] * np.arange(c + 1)[:, None, None]).astype(np.float32)
    samples = cv.remap(frame, polar, None, cv.INTER_LINEAR).astype(float)
    visible = cv.remap(valid, polar, None, cv.INTER_NEAREST) > 0
    samples[~visible] = np.nan
    samples[~visible.any(axis=1)] = 0
    paper = np.nanmedian(samples, axis=1)
    y, x = np.ogrid[-c:c+1, -c:c+1]
    r = np.rint(np.hypot(x, y)).astype(int)
    # Allow for local print distortion on the two sides of a ring boundary.
    diff = np.minimum.reduce([np.linalg.norm(frame - paper[(r+j).clip(0, c)], axis=2)
                              for j in (-2, 0, 2)])
    mask = np.uint8((diff > 35) & (r < c) & (valid > 0)) * 255
    return cv.medianBlur(mask, 3), (valid == 0) | (r >= c-2)


@dataclass
class _Stroke:
    xy: np.ndarray
    axis: np.ndarray  # from proposed contact towards the nock, in paper coordinates
    span: int
    support: int


def _stroke(mask, clipped, a, b, spot):
    length = math.dist(a, b)
    axis = (b-a) / length
    centre = (a+b) * .5
    c = len(mask) // 2
    t = np.arange(-2*c, 2*c+1)
    # Refit the axis on narrow cross sections. Wide patches can be fletching,
    # bits of the support behind the paper or a pair of overlapping arrows.
    for attempt in (0, 1):
        normal = axis[::-1] * [1, -1]
        grid = centre + t[:, None, None] * axis + np.arange(-14, 15)[:, None] * normal
        samples = cv.remap(mask, grid.astype(np.float32), None, cv.INTER_NEAREST) > 0
        body = samples[:, 13:16].sum(axis=1) >= 2
        left = samples[:, :15][:, ::-1].cumprod(axis=1).sum(axis=1)
        right = samples[:, 14:].cumprod(axis=1).sum(axis=1)
        width = left + right - 1
        narrow = body & (width >= 3) & (width <= 13)
        core = np.flatnonzero(narrow & (abs(t) < length/2 + 9))
        if len(core) < 13:
            return None
        if not attempt:
            slope, bias = np.polyfit(t[core], .5*(right-left)[core], 1)
            centre += bias * normal
            axis += slope * normal
            axis /= np.linalg.norm(axis)

    # Bridge short gaps where the shaft and background colours match.
    indices = np.flatnonzero(body)
    groups = np.split(indices, np.flatnonzero(np.diff(indices) > 13) + 1)
    run = next((ii for ii in groups if len(ii) >= 20 and t[ii[0]] <= 0 <= t[ii[-1]]), None)
    if run is None:
        return None
    span = int(run[-1] - run[0] + 1)
    support = int(narrow[run].sum())
    if support < 23 or len(run) < .73*span:
        return None
    ends = []
    for seq, sign in ((run, 1), (run[::-1], -1)):
        dense = np.flatnonzero(abs(seq[5:] - seq[:-5]) <= 7)
        if not len(dense):
            continue
        j = seq[dense[0]]
        q = grid[j, 14]
        if np.any(q < 3) or np.any(q > 2*c-3) or clipped[round(q[1]), round(q[0])]:
            continue
        tip = centre - c + (t[j] + sign*2.7)*axis
        if np.linalg.norm(tip) > c - _PAPER_MARGIN_MM + 5:
            continue
        ahead = samples[j + sign*np.arange(-12, -2), 10:19].mean()
        section = j + sign*np.arange(2, 20)
        thickness = np.median(width[section])
        flanks = samples[section][:, [3, 5, 23, 25]].mean()
        near = body[section].mean()
        rear = samples[seq[-23:]][:, [4, 6, 22, 24]].mean()
        if 2 <= thickness <= 11 and near >= .6 and ahead <= .35 and flanks <= .36:
            ends.append((rear - flanks - ahead - thickness*.04, tip, sign*axis, near, ahead))
    if not ends:
        return None
    ends.sort(key=lambda end: -end[0])
    quality, tip, direction, near, ahead = ends[0]
    if (len(ends) > 1 and quality - ends[1][0] <= .12) or near < .75 or ahead > .28:
        return None
    if spot and (len(run) < .83*span or np.linalg.norm(tip + direction*(span-3)) < (125 if spot == 120 else 105)):
        return None
    return _Stroke(tip, direction, span, support)


def _verified(image, inverse, stroke, spot):
    """Check both sides and the end on the actual photo before accepting a ridge."""
    x, u = stroke.xy, stroke.axis
    normal = u[::-1] * [1, -1]
    across = np.array([-10, -7, -1, 0, 1, 7, 10])
    path = x + np.arange(-12, min(110, stroke.span-3))[:, None] * u
    grid = cv.perspectiveTransform((path[:, None] + across[:, None]*normal) / 200, inverse)
    if not ((grid[:13, 3] >= 0) & (grid[:13, 3] < image.shape[1::-1])).all():
        return False
    strip = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR,
                     borderMode=cv.BORDER_REPLICATE).astype(float)
    core = strip[:, 2:5].mean(axis=1)
    left, right = strip[:, :2].mean(axis=1), strip[:, 5:].mean(axis=1)
    paper = (left + right) * .5
    difference = np.minimum(np.linalg.norm(core-left, axis=1), np.linalg.norm(core-right, axis=1))
    jump = np.linalg.norm(core[:10].mean(axis=0) - core[12:22].mean(axis=0))
    darkness = np.median(paper[12:].max(axis=1) - core[12:].max(axis=1))
    contrast = np.median(difference[12:])
    near = np.median(difference[12:28])
    if spot:
        return min(contrast, near) >= 45 and jump >= 30 and darkness >= 35
    # Short segments require a clear paper-side edge. Reject printed arcs,
    # rough texture, and an apparent end with another stripe just behind it.
    if stroke.support < 32 or (stroke.support < 42 and near < 90):
        return False
    radii = np.linalg.norm(x + np.arange(stroke.span)[:, None]*u, axis=1)
    circular = np.mean(abs(radii - np.median(radii)) < 9)
    front = np.linalg.norm(strip[:9, 3] - paper[:9], axis=1).mean()
    jitter = np.median(np.linalg.norm(np.diff(core[12:], axis=0), axis=1))
    return (jump >= 42 and contrast >= 45 and darkness >= 25 and circular <= .55 and
            front <= 85 and jitter <= 11 and (near >= 45 or darkness >= 35))


def _strokes(image, matrix, spot, margin):
    radius = (120 if spot == 120 else 100) if spot else 200
    mask, clipped = _residual(image, matrix, radius)
    distance = cv.distanceTransform(mask, cv.DIST_L2, 5)
    peaks = (distance >= 1.4) & (distance == cv.dilate(distance, np.ones((3, 3), np.uint8)))
    lines = cv.HoughLinesP(peaks.astype(np.uint8), 1, np.pi/360, 10, minLineLength=17, maxLineGap=14)
    if lines is None:
        return []
    inverse = np.linalg.inv(matrix)
    verified = []
    for a, b in sorted(lines.reshape(-1, 2, 2), key=lambda line: -math.dist(*line))[:100]:
        stroke = _stroke(mask, clipped, a, b, spot)
        if stroke is not None and np.linalg.norm(stroke.xy) <= radius+margin and _verified(image, inverse, stroke, spot):
            verified.append(stroke)
    return sorted(verified, key=lambda item: -item.support)


def _propose(image, matrix, pt, note):
    offset, tolerance = shaft_divider(image, matrix, paper_mm(matrix, pt), 5.)
    mark = proposal(matrix, pt, note, uncertainty=tolerance, ring_offset=offset)
    return dict(mark, scoreAmbiguous=mark['range'][0] != mark['range'][1], reason='shaft',
                uncertaintyMm=tolerance, positionUncertain=True)


def _apply_offset(matrix, mark, offset):
    # Moving the local grading boundary must not move the measured centre.
    if offset:
        mark.update(proposal(matrix, mark['pt'], mark['note'],
                             uncertainty=mark['uncertaintyMm'], ring_offset=offset))
        mark['scoreAmbiguous'] = mark['range'][0] != mark['range'][1]


def _resolved_contact(image, matrix, unit, trace, marks, index):
    pt = refined_contact(image, trace, unit)
    if (pt is not None and math.hypot(*paper_mm(matrix, pt)) <= 200 and
            all(j == index or math.dist(q['pt'], pt) > 2*trace.width for j, q in enumerate(marks))):
        # A weak trace across a tear still occupies the original corridor.
        # Shortening it here would let neighbours count that strip twice.
        if not trace.uncertain:
            trace.tip = pt
        trace.uncertain = True
        marks[index] = _propose(image, matrix, pt.tolist(), 'Уточнённый конец древка')
        return
    mark = marks[index]
    # Keep any earlier measured shift. A weak second arc or an uncertain
    # endpoint already requires a wider range, so do not regrade it.
    if not mark.get('ringOffsetMm') and mark.get('uncertaintyMm', 5) == 3.5:
        _apply_offset(matrix, mark, sloping_divider(image, matrix, mark['xy']))


def _merge(marks, origins, stroke, image, matrix, inverse):
    # The new check only supplements resolved contacts. When the old trace
    # points in reverse, the ridge must also extend past its apparent tip.
    if any(math.dist(q['xy'], stroke.xy) < 20 for q in marks):
        return
    replace = None
    normal = stroke.axis[::-1] * [1, -1]
    for i, (q, origin) in enumerate(zip(marks, origins)):
        delta = np.array(q['xy']) - stroke.xy
        along, across = delta @ stroke.axis, abs(delta @ normal)
        if origin is None:
            continue
        v = origin - q['xy']
        cosine = v @ stroke.axis / max(1e-8, np.linalg.norm(v))
        if across < 8 and abs(cosine) > .95 and -100 < along < stroke.span + 36:
            if (cosine < -.97 and np.linalg.norm(origin-stroke.xy) < 14 and
                    25 < along < stroke.span - 20 and replace is None):
                replace = i
            else:
                return
        elif 20 < along < stroke.span + 10 and across < 5:
            # Crossing: the new stroke may have joined two unrelated parts.
            return
    pt = project(inverse, stroke.xy / 200)
    mark = _propose(image, matrix, pt, 'Конец древка на фоне печати')
    if replace is None:
        marks.append(mark)
        origins.append(stroke.xy + stroke.span * stroke.axis)
    else:
        marks[replace] = mark
        origins[replace] = stroke.xy + stroke.span * stroke.axis


def _fragment_pair(marks, starts, guide, unit):
    """Two apparent contacts on the same pair of edges, split by vanes."""
    axis = guide.axis
    normal = axis[::-1]*[1, -1]
    span = math.dist(guide.origin, guide.tip)/unit
    pieces = []
    for i, (q, start) in enumerate(zip(marks, starts)):
        delta = (guide.tip-q['pt'])/unit
        if abs(delta @ normal) > 3 or not -3 < delta @ axis < span-12:
            continue
        v = q['pt']-start
        cosine = v @ axis / max(1e-8, np.linalg.norm(v))
        if abs(cosine) > .98:
            pieces.append((delta @ axis, i, cosine))
    if len(pieces) != 2:
        return None
    (front, i, face), (back, j, rear) = sorted(pieces)
    # Two short fits may point away from a single break in the middle.
    # Only collapse them if the measured dark centre covers both fits
    # without a gap and continues all the way to a white-paper contact.
    if (guide.dark_span and face > 0 and rear < 0 and front > 20 and
            math.dist(starts[i], starts[j]) < 10*unit and
            all(abs((guide.tip-start) @ normal) < 6*unit and
                front < (guide.tip-start) @ axis/unit < back for start in (starts[i], starts[j]))):
        return i, j, True
    if rear < 0 or back-front < 20 or not marks[j].get('positionUncertain'):
        return None
    # The front segment reaches the measured contact, either directly or
    # in reverse. The earlier apparent end is inside that same shaft.
    if face < 0:
        if math.dist(starts[i], guide.tip) < 6*unit:
            return i, j, True
    elif (front <= 20 and marks[i].get('positionUncertain') and
          abs((guide.tip-starts[i]) @ normal) < 4*unit and
          (guide.tip-starts[i]) @ axis > (back+12)*unit):
        return i, j, False
    return None


def _rear_piece(trace, traces, guides, unit):
    """A vane or a printed wrap can break a distant arrow into two fits."""
    if trace.base < 2*trace.width:
        return False
    for other in traces:
        delta = (other.tip-trace.tip)/unit
        if (trace.axis @ other.axis < .995 or delta @ trace.axis < 45 or
                abs(delta @ (trace.axis[::-1]*[1, -1])) > 10):
            continue
        for g in guides:
            if (math.dist(g.tip, other.tip) > 6*unit or g.axis @ trace.axis < .99 or
                    (g.origin-trace.tip) @ trace.axis > 18*unit):
                continue
            # At least one of the independently fitted lines must pass
            # through the apparent rear end, not just run parallel to it.
            if min(abs((trace.tip-q.tip) @ (q.axis[::-1]*[1, -1])) for q in (g, other)) < 4*unit:
                return True
    return False


def _merge_guide(marks, origins, guide, image, matrix, unit, inverse):
    axis, pt = guide.axis, guide.tip
    normal = axis[::-1]*[1, -1]
    starts = [np.array(project(inverse, origin/200)) for origin in origins]
    pair = _fragment_pair(marks, starts, guide, unit)
    if pair:
        i, j, reverse = pair
        if reverse:
            marks[i] = _propose(image, matrix, pt.tolist(), 'Парные края древка')
        origins[i] = np.array(paper_mm(matrix, guide.origin))
        del marks[j], origins[j]
        return
    replace = None
    for i, (q, start) in enumerate(zip(marks, starts)):
        delta = (pt-q['pt'])/unit
        if np.linalg.norm(delta) < 16:
            return
        previous = q['pt'] - start
        direction = previous / max(1e-8, np.linalg.norm(previous))
        cosine = direction @ axis
        if abs(cosine) < .97:
            continue
        # Test both finite segments. Two separate arrows can line up on
        # opposite sides of the target without overlapping at all.
        along = delta @ axis
        rear = along + previous @ axis/unit
        if max(along, rear) < -8 or min(along, rear) > math.dist(guide.origin, pt)/unit+8:
            continue
        across = direction[::-1]*[1, -1]
        if (abs(delta @ normal) > 8 and
                max(abs(delta @ across), abs((guide.origin-q['pt']) @ across)/unit) > 8):
            continue
        # A shorter view of an existing shaft is no new hit. Only extend
        # a trace across the black band, or over a long, verified segment.
        if (cosine < 0 or along < 16 or replace is not None or
                (math.hypot(*q['xy']) < 145 and along < 45)):
            return
        # A crossing shadow can impersonate the extension of a shaft.
        # Don't jump over an exposed stretch of coloured paper.
        if along >= 45:
            path = pt - np.arange(6, along-5)[:, None]*unit*axis
            core = cv.remap(image, path[None].astype('f'), None, cv.INTER_LINEAR)[0]
            paper = (core.max(axis=1) > 180) & (np.ptp(core, axis=1) > 80)
            if np.convolve(paper, np.ones(12), 'valid').max() == 12:
                return
        replace = i
    mark = _propose(image, matrix, pt.tolist(), 'Парные края древка')
    start = np.array(paper_mm(matrix, guide.origin))
    if replace is None:
        marks.append(mark)
        origins.append(start)
    else:
        marks[replace], origins[replace] = mark, start


def _reverse_fragment(short, long):
    """Is a weak reverse end hidden inside the body of a better-resolved shaft?"""
    if not short.uncertain or short.support >= long.support or short.axis @ long.axis > -.98:
        return False
    # A crossing has a separate edge. Here the apparent tip must be inside
    # the long shaft, and the two silhouettes must overlap up to the midpoint.
    section = np.array([short.origin, (short.origin + short.tip) / 2, short.tip]) - long.origin
    along = section @ long.axis
    length = math.dist(long.origin, long.tip)
    if not (long.base < along[2] < along[0] <= length):
        return False
    across = abs(section @ (long.axis[::-1] * [1, -1]))
    radii = long.base + (long.width - long.base) * along / length
    return (across[2] < radii[2] and
            across[1] < radii[1] + (short.base + short.width) / 2)


def _false_branch(image, short, long):
    """A tapered fit can run along a shadow and end on a real dark tip."""
    if (not short.uncertain or short.base < 3*short.width or short.support >= long.support
            or short.axis @ long.axis < .95 or math.dist(short.tip, long.tip) > 3*long.width):
        return False
    # Require the entering shaft to be dark and the supposed branch to be
    # mostly bright paper, with no second dark core before the shared end.
    def light(trace):
        path = trace.origin + (trace.tip-trace.origin)*np.linspace(.15, .85, 15)[:, None]
        return cv.remap(image, path[None].astype(np.float32), None, cv.INTER_LINEAR,
                        borderMode=cv.BORDER_REPLICATE)[0].max(axis=1)

    a, b = light(short), light(long)
    return np.median(b) < 50 and np.median(a[:8]) > 120 and np.median(a[-4:]) < 55


def _ink_chord(image, matrix, trace):
    """A cropped black ring can supply a long edge but has no separate core."""
    if min(*trace.origin, *(image.shape[1::-1]-trace.origin)) > trace.base:
        return False
    ends = np.array([paper_mm(matrix, p) for p in (trace.origin, trace.tip)])
    r = np.linalg.norm(ends, axis=1)
    if (r.min() < 110 or r.max() > 170 or math.dist(*ends) < 40 or
            abs(r[0]-r[1]) > .5*math.dist(*ends)):
        return False
    along = np.linspace(.1, .9, 21)[:, None]
    centres = trace.origin + along*(trace.tip-trace.origin)
    widths = trace.base + along*(trace.width-trace.base)
    side = widths*(trace.axis[::-1]*[1, -1])
    grid = centres[:, None] + side[:, None]*np.array([-1.5, 0, 1.5])[:, None]
    light = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR,
                     borderMode=cv.BORDER_REPLICATE).max(axis=2).astype(float)
    # One flank continues the same dark ink, the other reveals white
    # paper or blue. A real dark shaft usually breaks both profiles.
    core = light[:, 1]
    return (np.median(core) < 90 and
            any(np.sum(abs(light[:, j]-core) < 20) >= 16 and
                np.sum(light[:, 2-j] > 140) >= 10 for j in (0, 2)))


def _printed_shadow(image, matrix, unit, trace, traces):
    """The paper remains visible through a stripe pointing at a darker shaft."""
    length = math.dist(trace.origin, trace.tip)/unit
    if length < 40:
        return False
    on_black = 112 <= math.hypot(*paper_mm(matrix, trace.tip)) <= 168
    normal = trace.axis[::-1]*[1, -1]
    anchors = []
    for other in traces:
        if other is trace or not other.support or math.dist(other.origin, other.tip) < 40*unit:
            continue
        delta = (other.tip-trace.tip)/unit
        ahead = delta @ trace.axis
        # A shadow can disappear at a change of ink long before the
        # shaft. Allow a small angular error on the extrapolated axis.
        shared = np.linalg.norm(delta) <= 8 and trace.axis @ other.axis < .8
        if (unit < 2 and other.support > trace.support and abs(trace.axis @ other.axis) < .8
                and math.dist(trace.origin, other.tip) <= 6*unit):
            shared = True
        if shared or (on_black and ahead >= -6 and abs(delta @ normal) <= 6 + .02*max(0, ahead)):
            anchors.append((other, shared))
    if not anchors:
        return False

    # Follow the core in 2 mm steps. Look just beyond the apparent end
    # too, since black ink can swallow both edges of a light shadow.
    d = np.arange(-min(400, int(length))+3, 19, 2)
    path = trace.tip + d[:, None]*unit*trace.axis
    grid = path[:, None] + np.array([-9, -6, 0, 6, 9])[:, None]*unit*normal
    pixels = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR).astype(float)
    core = pixels[:, 2]
    light = core.max(axis=1)
    body = d <= -4
    # At a shared contact demand two different inks in the stripe, each
    # confirmed on exposed paper. A coloured shaft alone is insufficient.
    flanks = pixels[:, [0, 4]]
    contrast = flanks.max(axis=2)-light[:, None]
    colour = flanks[:, :, 0]-flanks[:, :, 2]
    tint = core[:, 0]-core[:, 2]

    def ink(sign):
        matching = ((sign*colour > 65) & (contrast >= 25)).any(axis=1)
        return np.count_nonzero(body & (sign*tint > 15) & matching)

    inks = min(ink(1), ink(-1))
    # A silver shaft may be brighter than its shadow. Require both inks
    # over long runs and a stronger contact at one end of the stripe.
    if unit < 2 and inks >= 12 and any(shared and q.support > trace.support for q, shared in anchors):
        return True
    # On a white-to-black crossing the background and the stripe darken
    # together, with the stripe still darker than either flank on both inks.
    sides = pixels[:, [1, 3]]
    level = sides.max(axis=2)
    drop = level.min(axis=1)-light
    white = (body & (level.min(axis=1) > 165) & (np.ptp(sides, axis=2).max(axis=1) < 40)
             & (light > 85) & (np.ptp(core, axis=1) < 40) & (drop > 25))
    black = (level.max(axis=1) < 125) & (drop >= 18) & (light < 65)
    crossing = (np.count_nonzero(white) >= 10 and
                np.count_nonzero(black & (d > d[white][-1]) & (d <= d[white][-1]+24)) >= 4)
    if not (inks >= 8 or crossing):
        return False
    typical = np.median(light[body])
    for other, shared in anchors:
        if not crossing and not shared:
            continue
        points = other.origin + np.linspace(.1, .9, 17)[:, None]*(other.tip-other.origin)
        values = cv.remap(image, points[None].astype(np.float32), None, cv.INTER_LINEAR,
                          borderMode=cv.BORDER_REPLICATE)[0]
        if np.median(values.max(axis=1)) < min(90, typical-12):
            return True
    return False


def _cast_shadow(image, unit, trace, other):
    """A shadow converges on a real contact but still shows the coloured paper."""
    if (trace.support >= other.support or trace.axis @ other.axis > .8 or
            math.dist(trace.tip, other.tip) > trace.width + other.width or
            min(*trace.origin, *(image.shape[1::-1]-trace.origin)) < trace.base or
            min(math.dist(t.origin, t.tip) for t in (trace, other)) < 18*unit):
        return False
    along = np.arange(10, 17)[:, None]*unit
    core = trace.tip - along*trace.axis
    side = 1.7*trace.width*(trace.axis[::-1]*[1, -1])
    grid = np.stack((core-side, core, core+side, other.tip-along*other.axis), axis=1)
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return False
    pixels = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR).astype(float)
    light = pixels.max(axis=2)
    shade = pixels[:, 1]
    # Look for the same hue with a roughly neutral brightness drop.
    return (np.median(light[:, 3]) < 90 and np.median(light[:, 1]) > 110 and
            np.median(np.ptp(shade, axis=1)) > 60 and
            any(np.sum(((light[:, j]-light[:, 1]) > 25) &
                       (np.ptp(pixels[:, j]-shade, axis=1) < 45)) >= 5 for j in (0, 2)))


def _black_arc(image, matrix, trace):
    """Reject a short chord on the black band with the paper edge intact."""
    if not trace.uncertain or trace.base < 2*trace.width:
        return False
    axis = np.linspace(trace.origin, trace.tip, 17)
    xy = cv.perspectiveTransform(axis[None], matrix)[0]*200
    r = np.linalg.norm(xy, axis=1)
    if r.min() < 150 or r.max() > 162 or math.dist(*xy[[0, -1]]) < 40:
        return False
    # The radial profiles must show uniform black ink on the inside and
    # uninterrupted white beyond it. An arrow covering the edge breaks this.
    radii = np.array([152., 154., 156., 158., 162., 164., 166.])
    points = (xy/r[:, None])[:, None]*radii[None, :, None]/200
    grid = cv.perspectiveTransform(points, np.linalg.inv(matrix))
    light = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR).max(axis=2)
    # Allow local colour changes at the ends. Demand the white strip
    # along the whole arc, including the apparent contact itself.
    ink = light[2:-2, :4]
    return (np.mean((ink.max(axis=1) < 75) & (np.ptp(ink, axis=1) < 25)) >= .8 and
            np.mean(light[:, 4:].min(axis=1) > 120) >= .9)


def _joins_trace(trace, pt, other):
    # A crossing can split the same arrow into two consecutive traces.
    # Only join when the measured extension reaches the other start and
    # its far end still lies inside the extrapolated width.
    if not other.uncertain or trace.axis @ other.axis < .99:
        return False
    normal = trace.axis[::-1]*[1, -1]
    return (math.dist(pt, other.origin) < trace.width + other.base and
            abs((other.tip-trace.tip) @ normal) < trace.width + other.width)


def _occluded_contacts(image, matrix, unit, marks, origins, traces, fragments):
    for i, trace in enumerate(traces):
        if math.dist(marks[i]['pt'], trace.tip) > unit:
            continue
        inside = np.linalg.norm(origins[i]) < 200
        if inside:
            ends = crossed_ends(trace, traces, fragments, unit)
            if ends is None:
                continue
            tip, contact, start = ends
            if (math.hypot(*paper_mm(matrix, start)) <= math.hypot(*paper_mm(matrix, contact))+40
                    or math.hypot(*paper_mm(matrix, tip)) >= math.hypot(*marks[i]['xy'])
                    or any(math.dist(q['pt'], contact) < 14*unit for q in marks)):
                continue
        else:
            tip = hidden_continuation(image, trace, fragments, unit)
            if tip is None:
                continue
        if any(j != i and math.dist(tip, q['pt']) < 14*unit for j, q in enumerate(marks)):
            continue
        if inside:
            origins[i] = np.array(marks[i]['xy'])
            marks.append(_propose(image, matrix, contact.tolist(), 'Пересечение древков'))
            origins.append(np.array(paper_mm(matrix, start)))
        marks[i] = _propose(image, matrix, tip.tolist(), 'Конец частично закрытого древка')


def _reverse_contact(image, unit, trace):
    """A reflection can narrow towards the camera while the actual shaft continues."""
    if (trace.uncertain and min(*trace.tip, *(image.shape[1::-1]-trace.tip)) < unit
            and math.dist(trace.origin, trace.tip) > 60*unit):
        # A clipped end cannot expose paper beyond the cap. Search from
        # that edge for the first sustained transition from shaft to paper.
        n = int(math.dist(trace.origin, trace.tip)/unit)
        path = trace.tip - np.arange(n)[:, None]*unit*trace.axis
        side = trace.width*(trace.axis[::-1]*[1, -1])
        grid = path[:, None] + np.array([-.4, 0, .4])[:, None]*side
        strip = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR,
                         borderMode=cv.BORDER_REPLICATE).max(axis=2)
        edge = np.flatnonzero(np.median(strip, axis=1) > 125)
        if len(edge):
            k = edge[0]
            if (36 <= k <= n-10 and np.median(strip[5:k-2]) < 65 and
                    np.mean(strip[5:k-2] < 95) > .9 and np.min(strip[k+1:k+9]) > 140):
                return path[k] + trace.width*trace.axis
    if trace.width >= 2.5*unit or trace.support < 40 or trace.base < 3*unit:
        return None
    axis = trace.axis
    normal = axis[::-1]*[1, -1]
    path = np.vstack((trace.origin + np.arange(-12, 21)[:, None]*unit*axis,
                      trace.tip + np.arange(-6, 37)[:, None]*unit*axis))
    grid = path[:, None] + np.array([-6, -1, 0, 1, 6])[:, None]*unit*normal
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return None
    strip = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR).max(axis=2)
    core = np.median(strip[:, 1:4], axis=1)
    # Require a puncture at the opposite end and bright flanks behind it.
    if (core[:8].min() < 150 or core[10:15].min() > 45 or
            np.median(strip[18:33, ::4].min(axis=1)-core[18:33]) < 60 or
            core[33:].max() > 115 or np.ptp(core[33:]) > 50):
        return None
    return trace.origin + (trace.base/2)*axis


def _paper_strip(image, unit, tip, axis, traces):
    """Two parallel shafts can supply both edges of a strip of paper."""
    normal = axis[::-1]*[1, -1]
    sides = {}
    for other in traces:
        if other.axis @ axis < .99:
            continue
        length = math.dist(other.origin, other.tip)
        along = (tip-other.origin) @ other.axis
        if along < 36*unit or along + 12*unit > length:
            continue
        offset = (other.origin+along*other.axis-tip) @ normal
        width = other.base + (other.width-other.base)*along/length
        if 0 < abs(offset)-width < 10*unit:
            sign = offset > 0
            if sign not in sides or abs(offset) < abs(sides[sign]):
                sides[sign] = offset
    if len(sides) != 2:
        return False
    path = tip - np.arange(5, 37)[:, None]*unit*axis
    offsets = np.array([sides[False], -1.5*unit, 0, 1.5*unit, sides[True]])
    grid = path[:, None] + offsets[:, None]*normal
    strip = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR,
                     borderMode=cv.BORDER_REPLICATE)
    centre = strip[:, 1:4]
    paper = (centre[:, 1].max(axis=1) > 140) & (np.ptp(centre, axis=1).max(axis=1) < 30)
    return np.count_nonzero(paper & (strip[:, ::4].max(axis=(1, 2)) < 90)) >= 24


def _paper_gap(image, unit, candidate, traces):
    # The gap can disappear towards the paper as the shafts converge.
    axis = candidate.axis
    return (_paper_strip(image, unit, candidate.tip, axis, traces) or
            (math.dist(candidate.tip, candidate.origin) > 76*unit and
             _paper_strip(image, unit, candidate.origin+40*unit*axis, axis, traces)))


def inspect_contacts(image, matrix, unit, marks, traces, *, spot=False, margin=3):
    """Recheck contacts before consulting any scores, expected counts or annotations."""
    origins = [np.array(paper_mm(matrix, trace.origin)) for trace in traces]
    radius = (120 if spot == 120 else 100) if spot else 200
    entering = [t for t, origin in zip(traces, origins) if np.linalg.norm(origin) > radius]
    # A painted band can be traced in reverse, entirely inside the face.
    # Keep independently entering shafts even when they almost coincide.
    for i in reversed(range(len(traces))):
        if not spot and (_paper_gap(image, unit, traces[i], traces) or _ink_chord(image, matrix, traces[i]) or
                         _printed_shadow(image, matrix, unit, traces[i], traces) or
                         any(duplicate_fit(traces[i], other) or is_vane(image, unit, traces[i], other)
                             or _cast_shadow(image, unit, traces[i], other)
                             for other in traces)):
            del marks[i], origins[i], traces[i]
        elif (np.linalg.norm(origins[i]) < radius and
                any(_reverse_fragment(traces[i], other) or _false_branch(image, traces[i], other)
                    for other in entering)):
            del marks[i], origins[i], traces[i]
    if not spot:
        for i in reversed(range(len(traces))):
            trace = traces[i]
            pt = _reverse_contact(image, unit, trace)
            if (pt is not None and math.hypot(*paper_mm(matrix, pt)) <= 200 and
                    all(j == i or math.dist(q['pt'], pt) > 10*unit for j, q in enumerate(marks))):
                origins[i] = np.array(marks[i]['xy'])
                marks[i] = _propose(image, matrix, pt.tolist(), 'Прокол на обратном конце блика')
                continue
            if unit >= 2:
                tips = reversed_group(image, unit, trace, traces)
                if tips and all(math.hypot(*paper_mm(matrix, p)) <= 200 and
                                all(j == i or math.dist(q['pt'], p) > 6*unit for j, q in enumerate(marks))
                                for p in tips):
                    origins[i] = np.array(marks[i]['xy'])
                    marks[i] = _propose(image, matrix, tips[0].tolist(), 'Обратное направление группы')
                    for p in tips[1:]:
                        marks.append(_propose(image, matrix, p.tolist(), 'Второе древко в группе'))
                        origins.append(origins[i])
                    continue
                _resolved_contact(image, matrix, unit, trace, marks, i)
            elif _black_arc(image, matrix, trace):
                del marks[i], origins[i], traces[i]
                continue
            pt = _through_black(image, matrix, unit, trace)
            if pt is None:
                pt = _hole_on_black(image, matrix, unit, trace)
                if pt is not None and all(j == i or math.dist(q['pt'], pt) > 10*unit
                                          for j, q in enumerate(marks)):
                    marks[i] = _propose(image, matrix, pt, 'Прокол у чёрного кольца')
                continue
            if any(j != i and _joins_trace(trace, pt, other) for j, other in enumerate(traces)):
                del marks[i], origins[i], traces[i]
                continue
            xy = paper_mm(matrix, pt)
            if all(j == i or math.dist(q['xy'], xy) > 10 for j, q in enumerate(marks)):
                marks[i] = _propose(image, matrix, pt, 'Продолжение древка на чёрном кольце')
        # A shared dark patch makes the fitted centres less certain. Keep
        # both coordinates and the measured divider, widen only the question.
        for i, trace in enumerate(traces):
            mark = marks[i]
            if (mark.get('uncertaintyMm', 5) < 5 and
                    any(i != j and joined_tips(image, unit, trace, other)
                        for j, other in enumerate(traces))):
                mark.update(proposal(matrix, mark['pt'], mark['note'],
                                     ring_offset=mark.get('ringOffsetMm', 0)))
                mark.update(uncertaintyMm=5., positionUncertain=True,
                            scoreAmbiguous=mark['range'][0] != mark['range'][1])
    # Reflection-based detection normally resolves a shaft at 2 px/mm.
    # A spot can have a very short segment between the frame and the impact.
    if spot or unit < 2:
        inverse = np.linalg.inv(matrix)
        if not spot:
            entering_guides, fragments = guides(image, matrix, unit, traces)
            entering_guides = [g for g in entering_guides if not _paper_gap(image, unit, g, traces)]
            for i in reversed(range(len(traces))):
                if (math.hypot(*marks[i]['xy']) > 160 and
                        _rear_piece(traces[i], traces, entering_guides, unit)):
                    del traces[i], marks[i], origins[i]
            _occluded_contacts(image, matrix, unit, marks, origins, traces, fragments)
            # A dark tip ending on white has a measured edge. The ink
            # residual alone can extend it up to the nearby black ring.
            for guide in entering_guides:
                if guide.dark_span:
                    _merge_guide(marks, origins, guide, image, matrix, unit, inverse)
        for stroke in _strokes(image, matrix, spot, margin):
            _merge(marks, origins, stroke, image, matrix, inverse)
        if not spot:
            for guide in entering_guides:
                if not guide.dark_span:
                    _merge_guide(marks, origins, guide, image, matrix, unit, inverse)
            if marks:
                for pt in paired_contacts(image, matrix, unit, traces):
                    if all(math.dist(pt, q['pt']) > 12*unit for q in marks):
                        marks.append(_propose(image, matrix, pt.tolist(), 'Древко со светлым хвостовиком'))
            else:
                for _, pt in short_contacts(image, matrix, unit):
                    if math.hypot(*paper_mm(matrix, pt)) <= 203:
                        marks.append(_propose(image, matrix, pt.tolist(), 'Древко со стороны хвостовика'))
            for q in marks:
                if q.get('ringOffsetMm') or abs(grading_radius(q)-183) > 6:
                    continue
                _apply_offset(matrix, q, white_divider(image, matrix, q['xy']))
    if not spot:
        for tip in neighbours(image, matrix, unit, traces):
            xy = paper_mm(matrix, tip)
            if (math.hypot(*xy) <= 200+margin and all(math.dist(xy, q['xy']) >= 4.5 for q in marks)):
                marks.append(_propose(image, matrix, tip.tolist(), 'Соседнее древко в группе'))
    # Only the final contact can certify a grade. Merging and rechecking
    # traces above may have changed either the position or the local print.
    for i, q in enumerate(marks):
        tolerance = q.get('uncertaintyMm', 5)
        offset = q.get('ringOffsetMm', 0)
        verified = verified_tolerance(image, matrix, unit, q['xy'], margin, offset,
                                      tolerance, q.get('positionUncertain', False), radius)
        if verified < tolerance:
            q.update(proposal(matrix, q['pt'], q['note'], uncertainty=verified, ring_offset=offset))
            q.update(uncertaintyMm=verified, scoreAmbiguous=q['range'][0] != q['range'][1])
        elif not spot:
            trace = traces[i] if i < len(traces) else None
            measured = measured_boundary(image, matrix, unit, q, trace, margin)
            if measured is not None:
                pt, boundary = measured
                q.pop('ringOffsetMm', None)
                q.update(proposal(matrix, pt, q['note'], uncertainty=tolerance, ring_offset=boundary))
                q['scoreAmbiguous'] = q['range'][0] != q['range'][1]
    if spot:
        # Only printed zones exist on the cropped face. Do not infer
        # misses from missing arrows. A marginal contact needs a manual check.
        marks = [q for q in marks if grading_radius(q) <= radius+margin]
        floor = 11-radius//20
        for q in marks:
            if q['range'][0] < floor <= q['range'][1]:
                q['range'][0] = floor
                q.update(checkOutside=True, positionUncertain=True, scoreAmbiguous=q['range'][1] != floor)
    return marks
