"""Trace patterned shafts through colour changes. Only used by the lab's --shafts mode."""
import math
from dataclasses import dataclass

import cv2 as cv
import numpy as np

from score import paper_mm
from shaft_groups import same_path


@dataclass
class Trace:
    origin: np.ndarray
    axis: np.ndarray
    tip: np.ndarray
    width: float  # fitted half-width in pixels at the sheet
    base: float   # half-width at the near end of the visible segment
    support: int
    uncertain: bool
    shadow: bool = False  # contact recovered from low-contrast samples
    slender_core: bool = False
    backstop: bool = False


def shared_axis(a, b):
    # A colour segment may begin halfway down a shaft already traced from
    # the border. Compare distances to the line over the common segment.
    if abs(a.axis @ b.axis) < .993:
        return False
    normal = np.array([-b.axis[1], b.axis[0]])
    along = np.array([a.origin - b.origin, a.tip - b.origin]) @ b.axis
    if along.max() < 0 or along.min() > math.dist(b.origin, b.tip):
        return False
    return (abs((a.origin - b.origin) @ normal) < 1.6 * b.base and
            abs((a.tip - b.origin) @ normal) < 1.8 * b.width)


def _sides(image, unit, *, faint=False):
    """Hough votes restricted to normals within 13 degrees of the local BGR gradient."""
    blurred = cv.GaussianBlur(image, (5, 5), 1)
    thresholds = (15, 33) if faint else (40, 85)
    y, x = np.nonzero(cv.Canny(blurred, *thresholds))
    if not len(x):
        return np.empty((0, 2, 2))
    dx = cv.Sobel(blurred, cv.CV_32F, 1, 0)[y, x]
    dy = cv.Sobel(blurred, cv.CV_32F, 0, 1)[y, x]
    channel = np.arange(len(x)), np.argmax(dx*dx + dy*dy, axis=1)
    angle = cv.phase(dx[channel], dy[channel], angleInDegrees=True).ravel()
    bins = 360
    theta = np.arange(bins) * np.pi / bins
    normals = np.column_stack([np.cos(theta), np.sin(theta)]).astype(np.float32)
    offset = int(math.hypot(*image.shape[:2])) + 1
    votes = np.empty((bins, 2*offset + 1), np.float32)
    step = np.rint(angle * bins / 180).astype(np.int32) % bins
    order = np.argsort(step, kind='stable')
    boundaries = np.searchsorted(step[order], np.arange(bins + 1))
    # Duplicate the sorted coordinates so windows around 0° wrap through 180°.
    xx, yy = (np.tile(a[order].astype(np.float32), 2) for a in (x, y))
    groups = []
    for i, (c, s) in enumerate(normals):
        start = (i - 26) % bins
        stop = start + 53
        group = slice(boundaries[start], boundaries[stop % bins] + (len(step) if stop >= bins else 0))
        groups.append(group)
        rho = np.rint(c * xx[group] + s * yy[group]).astype(np.int32)
        votes[i] = np.bincount(rho + offset, minlength=votes.shape[1])
    peaks = np.where(votes == cv.dilate(votes, np.ones((3, 5), np.uint8)), votes, 0).ravel()
    # Equal Hough votes retain angle/radius order on every CPU and in C++.
    indices = np.flatnonzero(peaks > max(22, unit * 16))
    results = []
    limit, gap, count, span = (440, 6, 14, 17) if faint else (200, 14, 20, 24)
    for index in indices[np.argsort(-peaks[indices], kind='stable')[:limit]]:
        i, j = divmod(index, votes.shape[1])
        n = normals[i].astype(float)
        axis = n[::-1] * [1, -1]
        x, y = xx[groups[i]], yy[groups[i]]
        c, s = normals[i]
        close = abs(c*x + s*y - (j - offset)) < 1.55
        points = np.column_stack((x[close], y[close]))
        along = points @ axis
        seq = np.argsort(along, kind='stable')
        for group in np.split(seq, np.flatnonzero(np.diff(along[seq]) > gap * unit) + 1):
            t = along[group]
            if len(t) < max(25, count * unit) or t[-1]-t[0] < span * unit or len(t) < .46 * (t[-1]-t[0]):
                continue
            # The span check guarantees a nonzero variance. A centred
            # straight-line fit avoids an SVD for each small fragment.
            across = points[group] @ n
            centre = t.mean()
            delta = t - centre
            slope = (delta @ across) / (delta @ delta)
            bias = across.mean() - slope*centre
            ends = t[[0, -1], None]
            results.append(ends * (axis + slope*n) + bias*n)
    # Bound the subsequent pair matrix even on very textured backgrounds.
    return np.array(results[:640]).reshape(-1, 2, 2)


def _tapers(segments, unit, *, faint=False):
    """Pair near-parallel sides and infer the paper end from the taper."""
    delta = segments[:, 1] - segments[:, 0]
    length = np.linalg.norm(delta, axis=1)
    axes = delta / length[:, None]
    i, j = np.where(np.triu(abs(axes @ axes.T) > (.975 if faint else .992), 1))
    axis = axes[i]
    normal = axis[:, ::-1] * [1, -1]
    relative = segments[j] - segments[i, 0, None]
    along = (relative * axis[:, None]).sum(axis=2)
    across = (relative * normal[:, None]).sum(axis=2)
    slope = (across[:, 1] - across[:, 0]) / (along[:, 1] - along[:, 0])
    intercept = across[:, 0] - along[:, 0]*slope
    lo = np.minimum(along.min(axis=1), 0)
    hi = np.maximum(along.max(axis=1), length[i])
    overlap = length[i] + length[j] - (hi - lo)
    start, stop = (intercept + lo*slope)/2, (intercept + hi*slope)/2
    width, base = np.minimum(abs(start), abs(stop)), np.maximum(abs(start), abs(stop))
    if faint:
        common, span, top, widest, taper = 24, 28, 5.2, 14, 0.
    else:
        common, span, top, widest, taper = 40, 42, 4.6, 12, .45
    valid = ((overlap >= common*unit) & (hi-lo > span*unit) & (start*stop > 0) &
             (width >= 2.1*unit) & (width <= top*unit) & (base <= widest*unit) & (base-width > taper*unit))
    # Keep Hough order when identical spans differ by floating-point noise.
    k = np.flatnonzero(valid)[np.argsort(-np.rint(overlap[valid]*1e8), kind='stable')[:4000 if faint else 512]]
    a = segments[i[k], 0] + axis[k]*lo[k, None] + normal[k]*start[k, None]
    b = segments[i[k], 0] + axis[k]*hi[k, None] + normal[k]*stop[k, None]
    flip = abs(start[k]) < abs(stop[k])
    a[flip], b[flip] = b[flip], a[flip]
    return a, b, base[k], width[k], np.rint(overlap[k]/unit).astype(int)


def _pairs(segments, unit):
    for a, b, base, width, support in zip(*_tapers(segments, unit)):
        yield Trace(a, (b-a) / math.dist(a, b), b, width, base, int(support), False)


def _backstop_miss(image, unit, trace):
    """A clipped shaft ending in a textured butt beyond the white paper."""
    axis = trace.axis
    normal = axis[::-1]*[1, -1]
    length = math.dist(trace.origin, trace.tip)
    if (trace.support < 75 or length < 85*unit or trace.support*unit < .7*length or
            not 2.5*unit < trace.width < 4.7*unit or trace.base < 1.25*trace.width or
            np.minimum(trace.origin, image.shape[1::-1]-trace.origin).min() > 6*unit):
        return False
    # Unlike a stripe in the foam, a shaft hides the texture continuously
    # between both measured edges. Require the texture to resume at its end.
    t = np.arange(-80, 18)
    radius = trace.width + t*unit*(trace.width-trace.base)/length
    path = trace.tip + t[:, None]*unit*axis
    grid = path[:, None] + radius[:, None, None]*np.array([-1.5, -.6, 0, .6, 1.5])[:, None]*normal
    if np.any(grid < 0) or np.any(grid >= image.shape[1::-1]):
        return False
    light = cv.remap(image, grid.astype('f'), None, cv.INTER_LINEAR).max(axis=2).astype(float)
    core = light[:, 1:4]
    sides = light[:70, ::4]
    if (np.max(core[:70]) > 90 or np.mean(abs(np.diff(core[:70], axis=0)) < 10) < .96 or
            np.min(np.std(sides, axis=0)) < 15 or
            np.min(np.mean(sides-core[:70, 1:2] > 10, axis=0)) < .5 or
            np.median(core[88:])-np.median(core[63:78]) < 15):
        return False
    # Confirm that this axis leads back onto the white margin of the face.
    paper = trace.tip + unit*(np.arange(20, 85, 4)[:, None, None]*axis +
                              np.array([-6, 0, 6])[:, None]*normal)
    return np.count_nonzero(cv.remap(image, paper.astype('f'), None, cv.INTER_LINEAR)
                            .min(axis=(1, 2)) > 130) >= 6


def _rim_contacts(image, matrix, unit, segments, chosen):
    """A clipped shaft can lose one side on the black band. Test the original pixels."""
    # Distances in nominal mm. Test both sides of a measured edge for a
    # dark core about one projected radius away, with paper on both flanks.
    along = np.arange(-32, 24)[:, None, None]
    offsets = np.array([-2, 2.5, 3.5, 4.5, 10])[:, None]
    for segment in segments:
        length = math.dist(*segment)/unit
        if length < 30:
            continue
        for start, end in (segment, segment[::-1]):
            if min(*start, *(image.shape[1::-1]-start)) > 4*unit:
                continue
            r = math.hypot(*paper_mm(matrix, end))
            if not 105 <= r <= 168 or math.hypot(*paper_mm(matrix, start)) < r+12:
                continue
            axis = (end-start)/(length*unit)
            for sign in (-1, 1):
                normal = axis[::-1]*[sign, -sign]
                grid = end + unit*(along*axis + offsets*normal)
                light = cv.remap(image, grid.astype('f'), None, cv.INTER_LINEAR,
                                 borderMode=cv.BORDER_REPLICATE).max(axis=2).astype(float)
                core = np.median(light[:, 1:4], axis=1)
                contrast = light[:, ::4]-core[:, None]
                for k in np.flatnonzero(core[30:45]-core[28:43] >= 20)+30:
                    if np.any(grid[k-5:k+10, 1:4] < 0) or np.any(grid[k-5:k+10, 1:4] >= image.shape[1::-1]):
                        continue
                    rim = np.median(core[k-5:k-1])
                    after = core[k+1:k+7]
                    if (rim > 32 or after.min() < rim+14 or np.median(after) < rim+22 or
                            np.sum(contrast[k+1:k+10].min(axis=1) < 14) < 6):
                        continue
                    body = slice(k-30, k-6)
                    if (np.max(core[body]) > 60 or np.max(light[body, 1:4]) > 95 or
                            np.sum(abs(np.diff(core[body])) > 10) > 2 or
                            np.sum(contrast[body] > 14, axis=0).min() < 14):
                        continue
                    # The step is half a sample past the rim, one radius beyond the centre.
                    tip = end + unit*(3.5*normal+(k-32-4)*axis)
                    if (not 110 <= math.hypot(*paper_mm(matrix, tip)) <= 162 or
                            any(math.dist(q.tip, tip) < 10*unit for q in chosen)):
                        break
                    t = Trace(start+3.5*unit*normal, axis, tip, 3.5*unit, 3.5*unit, 0, True)
                    matches = [q for q in chosen if _same_line(t, q)]
                    # A single side cannot separate two overlapping cylinders.
                    if not matches and not same_path(np.linspace(tip, t.origin, 5), chosen, 2*t.width):
                        chosen.append(t)
                    elif len(matches) == 1:
                        # The original fit may have continued through exposed
                        # ink to an older hole. Keep its axis and measured width.
                        q = matches[0]
                        if ((q.tip-tip) @ q.axis > 14*unit and q.axis @ axis > .99 and
                                abs((q.tip-tip) @ (q.axis[::-1]*[1, -1])) < q.width and
                                110 <= math.hypot(*paper_mm(matrix, q.tip)) <= 162):
                            # A drifting side can leave an intact shaft. Confirm
                            # the transition on the independently fitted axis.
                            centre = q.tip - ((q.tip-tip) @ q.axis)*q.axis
                            path = centre + np.arange(13)[:, None]*unit*q.axis
                            value = cv.remap(image, path[None].astype('f'), None,
                                             cv.INTER_LINEAR)[0].max(axis=1)
                            if np.median(value[6:]) >= np.median(value[:3])+20:
                                q.tip = tip
                                q.uncertain = True
                    break


def _faint_contacts(image, matrix, unit, *, inspect=False, segments=None):
    """Check short clipped and strongly tapered shafts with weak edges.

    Boost contrast for the Hough votes only. Validate on the original BGR
    samples in one batch, including the loss of both sides at the paper.
    """
    if segments is None:
        segments = _sides(cv.convertScaleAbs(image, alpha=3), unit, faint=True)
    start, tips, base, width, support = _tapers(segments, unit, faint=True)
    if not len(start):
        return
    length = np.linalg.norm(tips - start, axis=1)
    margin = np.minimum(start, image.shape[1::-1]-start).min(axis=1)
    clipped = (margin < 2*unit) & (length < 60*unit) & (support >= 28)
    tapered = (base > 1.25*width) & (support >= 30)
    xy = cv.perspectiveTransform(tips[:, None].copy(), matrix)[:, 0]
    if inspect:
        outer = np.linalg.norm(xy, axis=1)
        for k in np.flatnonzero((outer > 1.1) & (outer <= 1.3) & (support >= 75))[:64]:
            trace = Trace(start[k], (tips[k]-start[k])/length[k], tips[k], width[k], base[k],
                          int(support[k]), True, backstop=True)
            if _backstop_miss(image, unit, trace):
                yield trace
    valid = (clipped | tapered) & (support*unit >= .45*length) & (np.linalg.norm(xy, axis=1) < 1.08)
    pick = np.flatnonzero(valid)[:512]
    if not len(pick):
        return
    start, tips, base, width, length, clipped = (
        x[pick] for x in (start, tips, base, width, length, clipped))
    axis = (tips-start)/length[:, None]
    normal = axis[:, ::-1]*[1, -1]
    # One cross section per millimetre. The centre of a reflective shaft
    # can change gradually from near-black to the colour of the paper.
    t = np.arange(-46, 28)
    radius = width[:, None] + t*unit*((width-base)/length)[:, None]
    centres = tips[:, None] + unit*t[:, None]*axis[:, None]
    across = np.array([-1.45, -1.15, -.65, -.25, 0, .25, .65, 1.15, 1.45])
    grid = centres[:, :, None] + radius[:, :, None, None]*across[:, None]*normal[:, None, None]
    samples = cv.remap(image, grid.reshape(len(pick), -1, 2).astype(np.float32), None,
                       cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE)
    samples = samples.reshape(len(pick), len(t), len(across), 3).astype(np.float32)
    core = samples[:, :, 3:6].mean(axis=2)
    value = core.max(axis=2)
    wide = abs(samples[:, :, [0, 8]]-samples[:, :, [2, 6]]).max(axis=3)
    narrow = abs(samples[:, :, [1, 7]]-samples[:, :, [2, 6]]).max(axis=3)
    strength = np.clip((.6*narrow+.4*wide-7)/40, 0, 1).min(axis=2)
    smooth = abs(np.diff(core, axis=1)).max(axis=2) < 14
    indices = np.flatnonzero((t >= -12) & (t <= 15))

    def mean(x, lo, hi):
        prefix = np.pad(np.cumsum(x, axis=1), ((0, 0), (1, 0)))
        return (prefix[:, indices+hi]-prefix[:, indices+lo])/(hi-lo)

    cover = mean(strength, -31, -5)
    loss = mean(strength, -14, -2) - mean(strength, 3, 12)
    bright = mean(value, 2, 7)
    jump = np.clip((bright-mean(value, -2, 0))/100, 0, 1)
    dark = mean(value, -31, -4)
    stable = mean(smooth, -30, -4)
    score = cover + .6*loss + .7*jump + stable - .015*abs(t[indices])
    ok = ((bright > 140) & (jump > .45) & (dark < 150) & (stable > .8) &
          (cover > .80) & (loss > .45) & (score > 2.65))
    ok |= clipped[:, None] & (dark < 50) & (jump > .75) & (cover > .53) & (stable > .9) & (loss > .4)
    # Black ink cannot produce a bright end. Require a long measured
    # taper, a darker puncture, then uniform ink across the whole tip.
    ink = (tapered[pick] & (support[pick] >= 60) &
           (abs(np.linalg.norm(xy[pick], axis=1)*200 - 140) < 20))
    if ink.any():
        section = samples[ink, :, ::2].max(axis=3)
        flat = ((section.min(axis=2) > 32) & (section.max(axis=2) < 105) &
                (np.ptp(section, axis=2) < 25))
        ok[ink] |= ((dark[ink] < 45) & (stable[ink] > .9) & (cover[ink] > .2) &
                    (jump[ink] > .4) & (mean(value[ink], -2, 0) < 18) &
                    (mean(flat, 3, 12) >= .8))
    # Require exposed paper outside at least one edge. Otherwise a gap
    # between two dark shafts can itself look like a bright cylinder.
    outside = samples[:, :, ::8].max(axis=(2, 3))
    exposed = mean(outside - value > 15, -31, -4)
    score[(~ok) | (exposed < .35)] = 0
    best = score.max(axis=1)
    # The input is already capped at 512 pairs. Let the caller merge
    # repeated fits before discarding distinct, weaker contacts.
    for k in np.argsort(-best, kind='stable'):
        if not best[k]:
            break
        end = indices[score[k].argmax()]
        r = radius[k, end]
        if not 2.25*unit < r < 4.65*unit or length[k]+t[end]*unit < 30*unit:
            continue
        # The edge lies between the last dark and first light samples,
        # half a sample before the measured jump.
        tip = centres[k, end] - (r + .5*unit)*axis[k]
        if not ((tip >= 0).all() and (tip < image.shape[1::-1]).all()):
            continue
        if math.hypot(*paper_mm(matrix, tip)) <= 203:
            yield Trace(start[k], axis[k], tip, r, base[k], int(support[pick[k]]), True)


def _contact(image, unit, trace, *, inferred=False, shadow_segments=None):
    """Sample at 1 mm intervals along a taper. Colour inside the shaft may change."""
    u = trace.axis
    v = u[::-1] * [1, -1]
    length = math.dist(trace.origin, trace.tip)
    t = np.arange(-round(length / unit), 121, dtype=float)
    radius = trace.width + (trace.width - trace.base) * t * unit / length
    centre = trace.tip + t[:, None] * unit * u
    cross = np.array([-1.6, -1.35, -1.15, -.75, -.53, -.35, 0, .35, .53, .75, 1.15, 1.35, 1.6])
    grid = centre[:, None] + radius[:, None, None] * cross[None, :, None] * v
    samples = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR,
                       borderMode=cv.BORDER_REPLICATE).astype(np.float32)
    # Re-evaluate only a long pair of measured sides against dark ink.
    # Lift the sampled strip, preserving the original photo and registration.
    shadow = shadow_segments is not None
    if shadow:
        samples = np.minimum(samples*3.5, 255)
    value = samples[:, 5:8].mean(axis=1).max(axis=1)
    wide = abs(samples[:, [1, 11]] - samples[:, [4, 8]]).max(axis=2)
    narrow = abs(samples[:, [2, 10]] - samples[:, [3, 9]]).max(axis=2)
    contrast = np.clip((.7*narrow + .3*wide - 8) / 42, 0, 1)
    both = contrast.min(axis=1)
    edge = both*.75 + contrast.max(axis=1)*.25
    edge[radius < 1.6*unit] = 0
    strong = np.flatnonzero(np.convolve(edge, np.ones(12)/12, 'same') > .66)
    if not len(strong) or strong[-1] - strong[0] < 33:
        return None
    # Look on both sides of the last fitted edge. Print or another arrow
    # can extend it past the contact, and a black ring can interrupt it.
    start = strong[0]
    pos = np.arange(max(start + 20, len(t) - 195), len(t) - 34)
    if not len(pos):
        return None

    def mean(prefix, lo, hi):
        return (prefix[pos + hi] - prefix[pos + lo]) / (hi - lo)

    edges = np.r_[0., np.cumsum(edge, dtype=float)]
    body = np.r_[0., np.cumsum(value, dtype=float)]
    bright = np.r_[0., np.cumsum(value > 155)]
    loss = (.6*mean(edges, -15, -2) + .4*mean(edges, -20, -6) -
            .6*mean(edges, 3, 14) - .4*mean(edges, 14, 32))
    jump = np.clip((mean(body, 3, 8) - mean(body, -2, 1)) / 90, -1, 1)
    shade = np.clip((145 - mean(body, -12, -1)) / 80, -1, 1)
    # Penalise crossing lit paper to reach an unrelated older hole.
    evidence = loss + .65*jump + .2*shade - .005*abs(t[pos]) - .5*mean(bright, -20, -2)
    best = np.argmax(evidence)
    end, change = pos[best], evidence[best]
    # A ragged hole can continue a shaft with two unrelated bright fibres.
    # Stop at the first one only if a smooth dark cylinder preceded it and
    # both the brightness and the side support break there.
    broken = False
    for i in np.flatnonzero(value[max(start+15, end-30):end-5] > 160) + max(start+15, end-30):
        if (value[i-15:i].max() < 65 and edge[i-15:i].mean() > .7 and
                edge[i:i+4].mean() < .5 and value[i+1:i+5].min() < 80 and
                value[i+3:i+12].max() > 160):
            end, broken = i - 1, True
            break
    # A dark shaft entering the black band can be followed by the bright
    # boundary of the next ring. Prefer a resolved dark rim at the near end
    # of that gap over the second jump to light paper.
    before = np.arange(max(start + 20, end - 18), end - 5)
    if len(before):
        rim = before[(value[before] < 6) & (value[before+4] > 22) & (value[before+4] < 75)]
        if len(rim) and value[rim[-1]+3:end].max() < 80 and value[end+5] > 115:
            end = rim[-1] + 2
    r = radius[end]
    section = slice(start, end)
    span = end - start
    coverage = edge[section].mean()
    background = samples[section, 0::12].max(axis=2).min(axis=1)
    darker = (background - value[section] > 32).mean()
    shaded = (value[section] < 135).mean()
    if (span < 45 or not 1.6*unit <= r <= 5*unit or coverage < .56 or
            (shaded < .4 and not shadow) or change < .5):
        return None
    # A dark band of ink or another arrow may cover one flank. Require
    # sustained contrast on both sides and exposed paper on at least one.
    bright_side = samples[section, 0::12].max(axis=(1, 2))
    asymmetric = (shadow and span >= 70 and both[section].mean() > .72 and
                  (bright_side - value[section] > 45).mean() > .6 and
                  np.median(value[section]) < 185 and change > .9)
    if shadow and (abs(t[end]) > 25 or coverage < .73 or (shaded < .6 and not asymmetric) or change < .8):
        return None
    if inferred and (abs(t[end]) > 16 or span < 48 or coverage < .76 or both[section].mean() < .68 or
                     darker < .48 or shaded < .63 or change < .93):
        return None
    # The last brightening occurs at the rim beyond the shaft centre.
    tip = centre[end] - .75*r*u
    if not ((tip >= 0).all() and (tip < image.shape[1::-1]).all()):
        return None
    quality = change + .8*coverage + .4*darker + .002*min(span, 180)
    if inferred:
        quality -= .4
    uncertain = inferred or shadow or broken or change < 1.
    result = Trace(trace.origin, u, tip, r, trace.base, trace.support, uncertain, shadow)
    # For weaker evidence require an independently resolved rear contact.
    if darker < .21 and not asymmetric and (not shadow or _behind(image, unit, shadow_segments, result) is None):
        return None
    return quality, result


def _same_line(a, b):
    """Compare shared sections, including fragments separated by a colour change."""
    cosine = abs(a.axis @ b.axis)
    if cosine < .99:
        return False
    radius = max(a.width, b.width)
    normal = b.axis[::-1] * [1, -1]
    ends = (b.origin - a.origin) @ a.axis, (b.tip - a.origin) @ a.axis
    low = max(min(ends), 0)
    high = min(max(ends), math.dist(a.origin, a.tip))
    between = a.tip - b.tip
    if (a.axis @ b.axis > .998 and abs(between @ normal) < 1.6*radius and
            abs(between @ (a.axis[::-1] * [1, -1])) < 1.6*radius):
        return True
    if high < low - 5 * max(a.base, b.base):
        return False
    p = a.origin - b.origin
    left = (p + low*a.axis) @ normal
    right = (p + high*a.axis) @ normal
    if cosine > .997 and abs(left + right) < 2.4*radius:
        return True
    return (high >= low and abs(left) + abs(right) < 1.6*(a.width + b.width) and
            max(abs(left), abs(right)) < 1.25*(a.width + b.width))


def _partial_sides(image, matrix, unit, segments):
    """One side may be interrupted. Require the opposite edge in actual cross sections."""
    # Test gentle and pronounced perspective. A single fitted line is never
    # sufficient to return a mark. Pre-screen short sections in one remap.
    candidates = []
    width = 2.8 * unit
    for a, b in segments:
        length = math.dist(a, b)
        if length < 55*unit:
            continue
        for start, end in ((a, b), (b, a)):
            if math.hypot(*paper_mm(matrix, end)) > 199:
                continue
            axis = (end - start) / length
            for sign in (-1, 1):
                normal = axis[::-1] * [sign, -sign]
                for slope in (.008, .04):
                    base = width + slope*length
                    x, y = start + normal*base, end + normal*width
                    candidates.append(Trace(x, (y-x)/math.dist(x, y), y, width, base, 0, True))
    if not candidates:
        return
    tips = np.array([a.tip for a in candidates])
    axes = np.array([a.axis for a in candidates])
    lengths = np.linalg.norm(tips - np.array([a.origin for a in candidates]), axis=1)
    slopes = (np.array([a.base for a in candidates]) - width) / lengths
    along = unit * np.arange(10, 52, 4)
    centres = tips[:, None] - along[:, None] * axes[:, None]
    offsets = (width + slopes[:, None]*along)[:, :, None] * (axes[:, None, ::-1] * [1, -1])
    grid = centres[:, :, None] + offsets[:, :, None] * np.array([-1.6, 0, 1.6])[:, None]
    samples = cv.remap(image, grid.reshape(len(tips), -1, 2).astype(np.float32), None,
                       cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE)
    value = samples.reshape(len(tips), -1, 3, 3).max(axis=3).astype(float)
    contrast = np.minimum(value[:, :, 0], value[:, :, 2]) - value[:, :, 1]
    for i in np.flatnonzero((contrast > 20).mean(axis=1) > .35):
        yield candidates[i]


def _behind(image, unit, segments, trace):
    """Check for a second shaft emerging alongside a partially occluding one."""
    if trace.support < 60:
        return
    u, r = trace.axis, trace.width
    v = u[::-1]*[1, -1]
    length = math.dist(trace.origin, trace.tip)
    slope = (trace.base - r) / length
    along = (segments - trace.tip) @ u
    across = (segments - trace.tip) @ v
    lo, hi = np.sort(along, axis=1).T
    # The outer edge of the rear shaft must meet the foreground silhouette
    # towards the camera, opening up to a full diameter at the sheet.
    gap = abs(across) - (r - slope*along)
    i = np.arange(len(segments))
    end = np.argmax(along, axis=1)
    start, stop = gap[i, 1-end], gap[i, end]
    valid = ((hi-lo > 55*unit) & (lo > -length-3*r) & (abs(hi) < 5*r) &
             (start > -.5*r) & (start < r) & (stop > 1.4*r) & (stop < 2.6*r) &
             (stop-start > .5*r) & (across.prod(axis=1) > 0))
    for j in np.flatnonzero(valid):
        a, b = segments[j, 1-end[j]], segments[j, end[j]]
        normal = np.sign(across[j, end[j]]) * v
        t = np.linspace(.35, .9, 40)
        edge = a + t[:, None]*(b-a)
        z = (edge-trace.tip) @ u
        seam = trace.tip + z[:, None]*u + (r-slope*z)[:, None]*normal
        grid = np.stack([edge+.5*r*normal, (edge+seam)/2, seam+.35*r*normal,
                         seam-.23*r*normal], axis=1)
        val = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR).max(axis=2).astype(float)
        # A nearby shadow or decoration must not split a single cylinder.
        distinct = ((val[:, 0]-val[:, 1] > 45) & (val[:, 1] < 40) & (val[:, 3]-val[:, 2] > 12))
        if distinct.mean() < .7:
            continue
        # Fit the hidden centre from the measured outer side. Require
        # its own dark end followed by paper, independently of the first tip.
        base = r + (hi[j]-lo[j])*slope
        tip, origin = b - normal*r, a - normal*base
        axis = (tip-origin)/math.dist(tip, origin)
        path = tip + np.arange(-3, 6, .25)[:, None]*r*axis
        line = cv.remap(image, path[:, None].astype(np.float32), None, cv.INTER_LINEAR,
                        borderMode=cv.BORDER_REPLICATE)[:, 0].max(axis=1)
        bright = np.flatnonzero(line > 55)
        if not len(bright):
            continue
        k = bright[0]
        if not 9 <= k <= 24 or np.median(line[k+3:k+10]) < 120 or np.median(line[k-8:k-2]) > 30:
            continue
        point = path[k-4]  # one radius before the far rim
        if not ((point >= 0).all() and (point < image.shape[1::-1]).all()):
            continue
        if (point-trace.tip) @ normal < 1.3*r:
            continue
        return Trace(origin, axis, point, r, base, round((hi[j]-lo[j])/unit), True)
    return None


def _edge_traces(image, matrix, unit, segments, *, partial=None):
    found, seen = [], []
    for trace in _pairs(segments, unit):
        if math.hypot(*paper_mm(matrix, trace.tip)) > 245:
            continue
        # A failed pair can span two neighbours. Let a distant endpoint
        # on the same taper compete until one contact has been confirmed.
        if any(shared_axis(trace, q) and (trace.axis @ q.axis < 0 or math.dist(q.tip, trace.tip) < 30*unit)
               for q in seen):
            continue
        if any(shared_axis(trace, q) for _, q in found):
            continue
        seen.append(trace)
        match = _contact(image, unit, trace)
        if match is None and trace.support >= 60:
            match = _contact(image, unit, trace, shadow_segments=segments)
        if match is not None:
            found.append(match)
    for trace in _partial_sides(image, matrix, unit, segments):
        if any(math.dist(trace.tip, q.tip) < 25*unit and _same_line(trace, q) for _, q in found):
            continue
        match = _contact(image, unit, trace, inferred=True)
        if match is not None:
            found.append(match)
        elif partial is not None:
            partial.append(trace)
    chosen = []
    for _, trace in sorted(found, key=lambda a: -a[0]):
        if math.hypot(*paper_mm(matrix, trace.tip)) > 207:
            continue
        if not any(_same_line(trace, q) for q in chosen):
            chosen.append(trace)
    return chosen


def _printed_band(matrix, trace):
    """Two nearby arcs can pass a straight line fit on a foreshortened sheet."""
    # Project both sides, since the width in sensor pixels alone is unreliable.
    # A band follows the same pair of consecutive 20 mm dividers throughout.
    t = np.linspace(.2, .8, 7)[:, None]
    centre = trace.origin + t*(trace.tip-trace.origin)
    offset = (trace.base + t*(trace.width-trace.base)) * (trace.axis[::-1] * [1, -1])
    sides = np.stack((centre-offset, centre+offset), axis=1)
    xy = cv.perspectiveTransform(sides, matrix) * 200
    radii = np.sort(np.linalg.norm(xy, axis=2), axis=1)
    inner = 20 * round(np.median(radii[:, 0]) / 20)
    if not 20 <= inner <= 180:
        return False
    return np.count_nonzero(np.max(abs(radii - [inner, inner+20]), axis=1) <= 4) >= 5


def _visible_end(image, trace):
    # A strip of paper between two shafts can look like a bright shaft.
    # Require two contrasting sides just before the tip and their loss beyond.
    offsets = np.arange(-4, 7)[:, None] * trace.axis
    cross = np.array([-3., -1.5, 0., 1.5, 3.])[:, None] * (trace.axis[::-1] * [1, -1])
    grid = trace.tip + trace.width * (offsets[:, None] + cross)
    samples = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR).astype(float)
    # A dark bar crossing all the way through a bright patch is not a rim.
    if np.any(samples[5:9].max(axis=(1, 2)) < 45) or np.median(samples[:, [0, 4]].max(axis=2)) < 30:
        return False
    contrast = abs(samples[:, [1, 3]] - samples[:, 2:3]).max(axis=2).min(axis=1)
    return np.median(contrast[:4]) > 32 and np.median(contrast[6:]) < .65*np.median(contrast[:4])


def _crossing_end(image, trace, others):
    """Look past an occluding shaft only along an independently fitted axis."""
    if not trace.uncertain or not trace.support:
        return
    r, u = trace.width, trace.axis
    v = u[::-1] * [1, -1]
    for other in others:
        delta = other.tip - trace.tip
        if (other is trace or other.axis @ u < .94 or not 2*r < delta @ u < 15*r or
                abs(delta @ v) > 2.5*r or abs(delta @ (other.axis[::-1] * [1, -1])) > 2*other.width):
            continue
        # Require a continuous darker path ending in its own dark rim with
        # lit paper beyond. A crossing alone provides no location estimate.
        path = trace.tip + np.arange(0, 19, .25)[:, None]*r*u
        value = cv.remap(image, path[:, None].astype(np.float32), None,
                         cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE)[:, 0].max(axis=1)
        dark = np.flatnonzero(value < 24)
        if not len(dark):
            continue
        first = dark[0]
        if (first < 8 or first + 12 >= len(value) or value[:first].max() > 155 or
                value[first:first+5].min() >= 16 or np.median(value[first+6:first+13]) < 160):
            continue
        trace.tip = path[first]
        other.uncertain = True
        return


def _paper_gap(image, trace, other):
    u = trace.axis
    r = trace.width
    # A lit gap before a second dark hole terminates a continuous dark shaft.
    distance = (other.tip-trace.tip) @ u
    if not 3*r <= distance <= 8*r:
        return False
    grid = trace.tip + np.arange(-3, 5, .25)[:, None] * r * u
    values = cv.remap(image, grid[:, None].astype(np.float32), None,
                      cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE)[:, 0].max(axis=1)
    return values[:12].max() < 30 and np.median(values[19:26]) > 60 and np.median(values[23:28]) > 45


def _broken_core(image, trace):
    """Stop before a neighbouring hole or a narrow tear along the shaft axis."""
    r, u = trace.width, trace.axis
    if math.dist(trace.origin, trace.tip) < 10*r:
        return
    # A tear can stay black on the centreline. Look for exposed paper
    # *inside* the expected half-width, where a solid shaft would hide it.
    along = np.arange(-80, 9) / 8
    across = np.array([-1.25, -.75, -.5, -.25, 0, .25, .5, .75, 1.25])
    grid = trace.tip + r*(along[:, None, None]*u + across[:, None]*(u[::-1]*[1, -1]))
    if (grid < 0).any() or (grid >= image.shape[1::-1]).any():
        return
    samples = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR)
    value = samples.max(axis=2)
    if np.median(value[78:83, 4]) > 32:
        return
    centre = np.median(value[:, 3:6], axis=1)
    peak = value[:, 2:-2].max(axis=1)
    bright = peak > 110
    for k in np.flatnonzero(bright[24:73] | (centre[24:73] > 75)) + 24:
        if centre[k-22:k-2].max() > 85:
            continue
        # A painted stripe can brighten the core, but still has two
        # distinct sides. Require the loss of at least one fitted edge.
        strip = samples[k:k+12].astype(float)
        edge = abs(strip[:, [0, 8]] - strip[:, [1, 7]]).max(axis=2)
        if (edge.min(axis=1) < 50).sum() < 3:
            continue
        # A shaded gap still has an exposed flank and a rise from the
        # first dark rim. A tear may only expose paper to one side of
        # the axis, so require a longer break in the full dark core.
        rim = np.median(centre[k-8:k-2])
        gap = (rim < 40 and (centre[k:k+12] > 75).sum() >= 6 and
               np.median(centre[k:k+8]) > rim+45 and
               np.median(value[k:k+8, [1, 7]], axis=0).max() > 120)
        tear = (np.median(value[k-6:k, 2:-2]) < 10 and bright[k:k+9].sum() >= 8 and
                bright[k:81].mean() > .65 and peak[k-22:k-2].max() < 85)
        if gap or tear:
            # The forward edge at half radius is sqrt(1 - .5²) radii
            # beyond the centre. Do not anchor the contour on the hole.
            trace.tip = trace.tip + (along[k] - math.sqrt(.75))*r*u
            trace.uncertain = True
            return


def _refine_rim(image, trace):
    """Distinguish a fading reflection from the end of a well lit cylinder."""
    r, u = trace.width, trace.axis
    v = u[::-1]*[1, -1]
    along = np.arange(-15, 30) / 5
    cross = np.array([-1.4, -.25, 0, .25, 1.4])
    grid = trace.tip + r*(along[:, None, None]*u + cross[:, None]*v)
    val = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR,
                   borderMode=cv.BORDER_REPLICATE).max(axis=2)
    # Reject torn or shadowed sides. A ragged hole can extend the dark
    # centre long after the two sides have disappeared.
    flank = val[7:18, [0, 4]]
    # Let samples close to the brightness threshold vote fractionally.
    # A single JPEG intensity step should not move the tip by a diameter.
    if np.min(np.clip((flank.astype(float)-75)/30, 0, 1).mean(axis=0)) < .75:
        return False
    centre = np.median(val[:, 1:4], axis=1)
    before = np.median(centre[3:12])
    bright = np.flatnonzero(centre > 100)
    if not len(bright) or before < 25:
        return False
    k = bright[0]
    # Require a full dark rim followed by a sustained return to paper.
    if (not 2.5 < along[k] <= 3.5 or np.min(centre[k-6:k]) > min(18, before*.4) or
            np.median(centre[k:k+7]) < 145 or np.max(centre[k-6:k-2]) > 75 or
            centre[k-2] > max(75, centre[k-1])):
        return False
    trace.tip = trace.tip + (along[k]-1)*r*u
    trace.uncertain = True
    return True


def _cap(image, trace):
    """Estimate a rounded end if the whole leading arc meets bright paper."""
    r, u = trace.width, trace.axis
    v = u[::-1]*[1, -1]
    across = np.linspace(-.75, .75, 13)
    along = np.arange(-10, 55)/20
    grid = trace.tip + r*(along[:, None, None]*u + across[:, None]*v)
    val = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR,
                   borderMode=cv.BORDER_REPLICATE).max(axis=2)
    if np.max(val[:10]) > 90 or np.min(np.median(val[-12:], axis=0)) < 120:
        return
    first = np.argmax(val > 110, axis=0)
    # Subtract the forward projection of the radius on every chord.
    centre = along[first] - np.sqrt(1-across**2)
    shift = np.median(centre)
    # Include the 0.85 grid point even when 1.85 - 1 rounds just above it.
    if np.std(centre) < .18 and .25 < shift <= .85 + 1e-10:
        # Average the independent axial and rounded-end estimates.
        trace.tip = trace.tip + .5*shift*r*u


def _foreground_edge(image, trace, others):
    """Stop at the near side of a crossing that obscures the contact."""
    r, u = trace.width, trace.axis
    for other in others:
        normal = other.axis[::-1]*[1, -1]
        speed = abs(u @ normal)
        if other is trace or speed < .5:
            continue
        distance = ((other.tip-trace.tip) @ normal) / (u @ normal)
        if not 1.5*r < distance < 5*r:
            continue
        crossing = trace.tip + distance*u
        behind = (other.tip-crossing) @ other.axis
        length = math.dist(other.origin, other.tip)
        if not 3*other.width < behind < length:
            continue
        radius = other.width + (other.base-other.width)*behind/length
        entry = distance-radius/speed
        if not .5*r < entry < 3*r:
            continue
        # The dark path must reach the crossing without a paper gap.
        far = distance+radius/speed
        along = np.linspace(0, far+2*r, 36)
        path = trace.tip + along[:, None]*u
        if not ((path >= 0).all() and (path < image.shape[1::-1]).all()):
            continue
        val = cv.remap(image, path[:, None].astype(np.float32), None, cv.INTER_LINEAR)[:, 0].max(axis=1)
        if val[0] < 75 and val[along <= distance].max() < 165 and np.median(val[-5:]) > 160:
            trace.tip = trace.tip + entry*u
            trace.uncertain = True
            return


def _fade(image, trace, other):
    """Follow a fading reflection only if two fitted sides continue beyond it."""
    r, u = trace.width, trace.axis
    if (other.tip-trace.tip) @ u < r:
        return False
    path = trace.tip + np.arange(-2, 3, .125)[:, None]*r*u
    val = cv.remap(image, path[:, None].astype(np.float32), None, cv.INTER_LINEAR,
                   borderMode=cv.BORDER_REPLICATE)[:, 0].max(axis=1)
    if np.median(val[:12]) < 80 or val[16] < 65:
        return False
    dark = np.flatnonzero(val[16:] < 25)
    if not len(dark) or dark[0] <= 8 or val[16:16+dark[0]].max() >= val[16]+10:
        return False
    trace.tip = trace.tip + u*r*(dark[0]/8-1)
    trace.uncertain = True
    return True


def _shared_tip(trace, other):
    """Reject a weak edge pair spanning a measured shaft and its neighbour."""
    distance = math.dist(trace.tip, other.tip)
    radius = max(trace.width, other.width)
    if distance < 1.2*radius:
        return True
    if distance >= 2*radius or trace.axis @ other.axis < .975:
        return False
    # Two real contacts may be close. Only merge a much steeper taper
    # ending inside the stronger shaft, with no independent lateral tip.
    normal = other.axis[::-1]*[1, -1]
    return (abs((trace.tip - other.tip) @ normal) < other.width and
            (trace.base - trace.width) * math.dist(other.origin, other.tip) >
            3 * (other.base - other.width) * math.dist(trace.origin, trace.tip))


def _from_black(image, matrix, unit, trace):
    """A cropped shaft can emerge from black ink with only a short segment visible on blue."""
    origin, tip = trace.origin, trace.tip
    if min(*origin, *(image.shape[1::-1]-origin)) > 4*unit:
        return False
    if not (120 < math.hypot(*paper_mm(matrix, origin)) < 160 and
            80 < math.hypot(*paper_mm(matrix, tip)) < 105):
        return False
    # One straight side has already been measured. Require the dark core
    # back to the frame, both flanks on blue, and exposed paper beyond.
    length = math.dist(origin, tip)
    y = np.arange(-16, int(length/unit)-2)
    width = trace.width + (trace.base-trace.width)*y*unit/length
    path = tip - y[:, None]*trace.axis*unit
    normal = trace.axis[::-1]*[1, -1]
    cross = np.array([-1.85, -.5, 0, .5, 1.85])
    grid = path[:, None] + width[:, None, None]*cross[:, None]*normal
    if np.any(grid[:40] < 0) or np.any(grid[:40] >= image.shape[1::-1]):
        return False
    light = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR).max(axis=2)
    core = np.median(light[:, 1:4], axis=1)
    bright = light[20:40, ::4].astype(float) - core[20:40, None]
    return (np.mean(core[17:] < 90) > .95 and np.std(core[17:]) < 18 and
            np.mean(bright > 55, axis=0).min() >= .65 and np.median(core[:10]) > 155)


def refine_traces(image, matrix, unit, traces, dark_count, *, inspect=False):
    segments = _sides(image, unit)
    partial = [] if inspect else None
    edges = _edge_traces(image, matrix, unit, segments, partial=partial)
    # Keep a reflection-based contact when it agrees. A distant transition
    # along the very same taper is evidence of an intervening painted stripe.
    chosen = []
    for i, trace in enumerate(traces):
        same = next((q for q in edges if _same_line(q, trace)), None)
        dark = i < dark_count
        if same is None:
            if dark or (not _printed_band(matrix, trace) and (not edges or _visible_end(image, trace))):
                chosen.append(trace)
            continue
        # Ignore a reversed fragment ending on an intervening painted band.
        if (trace.slender_core and trace.axis @ same.axis < -.99 and
                math.dist(trace.tip, same.origin) <= 2*trace.width and
                (same.tip - trace.origin) @ trace.axis > 0):
            chosen.append(trace)
            continue
        agrees = math.dist(trace.tip, same.tip) <= (12 if dark else 5)*unit
        # On black ink the dark centre can run on to the next white ring.
        extends = (not same.shadow and trace.axis @ same.axis > .99 and
                   (trace.tip - same.tip) @ trace.axis > 0)
        if agrees or (dark and (extends or _paper_gap(image, trace, same))):
            if dark and agrees and same.support:
                if not _refine_rim(image, trace) and not _fade(image, trace, same):
                    _cap(image, trace)
            chosen.append(trace)
    independent = []
    for trace in edges:
        if not any(_same_line(trace, q) for q in chosen):
            _crossing_end(image, trace, chosen)
            chosen.append(trace)
            independent.append(trace)
    for trace in independent:
        _foreground_edge(image, trace, chosen)
        rear = _behind(image, unit, segments, trace)
        if rear is None or math.hypot(*paper_mm(matrix, rear.tip)) > 207:
            continue
        if not any(q is not trace and (_same_line(rear, q) or math.dist(rear.tip, q.tip) < rear.width)
                   for q in chosen):
            trace.uncertain = True
            chosen.append(rear)
    faint = _sides(cv.convertScaleAbs(image, alpha=3), unit, faint=True)
    for trace in _faint_contacts(image, matrix, unit, inspect=inspect, segments=faint):
        # A feather can imitate a bright contact at the other end. Resolve
        # direction by measured taper only if the opposing fit had one side.
        conflicts = [q for q in chosen if _same_line(trace, q) or _shared_tip(trace, q)]
        if not conflicts:
            chosen.append(trace)
        elif (len(conflicts) == 1 and not conflicts[0].support and
              trace.axis @ conflicts[0].axis < -.99 and math.dist(trace.tip, conflicts[0].tip) > 30*unit):
            chosen = [q for q in chosen if q is not conflicts[0]]
            chosen.append(trace)
    for trace in chosen:
        if not trace.backstop:
            _broken_core(image, trace)
    for trace in partial or ():
        if (_from_black(image, matrix, unit, trace) and
                not any(_same_line(trace, q) or math.dist(trace.tip, q.tip) < 10*unit for q in chosen)):
            chosen.append(trace)
    if inspect and unit >= 1.5:
        _rim_contacts(image, matrix, unit, faint, chosen)
    return chosen
