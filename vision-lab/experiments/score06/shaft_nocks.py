"""Resolve short shafts using bright nocks and measured colour changes."""
import math

import cv2 as cv
import numpy as np

from score import paper_mm


def _seeds(image, matrix, unit, *, paired=False):
    light = image.min(axis=2)
    inner = cv.GaussianBlur(light, (0, 0), max(1, 2*unit)).astype(float)
    surround = cv.GaussianBlur(light, (0, 0), max(2, 9*unit))
    weight = inner - surround
    peak = cv.dilate(weight, np.ones((9, 9), np.uint8))
    y, x = np.nonzero((weight == peak) & (weight > 38) & (inner > 67))
    out = []
    for i in np.argsort(-weight[y, x], kind='stable')[:128]:
        p = np.array([x[i], y[i]])
        r = math.hypot(*paper_mm(matrix, p))
        # Exclude white paper. Reflections along the red/blue boundary also
        # form a series of weak peaks, even on an empty sheet.
        if r > 155 or (abs(r-80) < 4 and weight[y[i], x[i]] < 55):
            continue
        if paired and (inner[y[i], x[i]] < 140 or weight[y[i], x[i]] < 70):
            continue
        if all(math.dist(p, q) >= (6 if paired else 26)*unit for q in out):
            out.append(p)
            if len(out) == 16:
                break
    if not paired and (len(out) < 4 or sum(weight[p[1], p[0]] >= 55 for p in out) < 2):
        return []
    return out


def _rays(image, matrix, unit, start, ink):
    # Follow the core and its two flanks in the camera plane. Only the
    # estimate of the background ink is measured on the target plane.
    angles = np.deg2rad(np.arange(0, 360, 2))
    axes = np.stack((np.cos(angles), np.sin(angles)), axis=1)
    t = np.arange(0, 164, 1.5)
    normal = axes[:, ::-1] * [1, -1]
    across = np.arange(-9, 10, 1.5)
    grid = start + (axes[:, None, None]*t[None, :, None, None] + normal[:, None, None]*across[:, None])*unit
    strip = cv.remap(image, grid.reshape(len(axes), -1, 2).astype(np.float32), None,
                     cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE)
    strip = strip.reshape(len(axes), len(t), len(across), 3).astype(np.float32)
    core = strip[:, :, 5:8].mean(axis=2)
    xy = cv.perspectiveTransform(grid[:, :, 6], matrix)*200
    r = np.rint(np.linalg.norm(xy, axis=2)).astype(int)
    residual = np.minimum.reduce([abs(core - ink[(r+off).clip(0, 200)]).max(axis=2) for off in (-3, 0, 3)])
    foreground = np.clip((residual-12)/33, 0, 1)
    left = abs(strip[:, :, 1:5] - strip[:, :, 3:7]).max(axis=(2, 3))
    right = abs(strip[:, :, 6:10] - strip[:, :, 8:12]).max(axis=(2, 3))
    paper = strip[:, :, [0, 1, -2, -1]].reshape(len(axes), len(t), 2, 2, 3).mean(axis=3)
    contrast = abs(paper-core[:, :, None]).max(axis=3).min(axis=2)
    strength = np.minimum(np.minimum(left, right), contrast)
    jitter = abs(np.roll(core, -1, axis=1) - np.roll(core, 1, axis=1)).max(axis=2)
    dark = paper.max(axis=3).mean(axis=2) - core.max(axis=2)
    edges = np.clip((strength-10)/40, 0, 1) * np.clip((38-jitter)/26, 0, 1)
    quality = .6*edges + .6*foreground + .15*np.clip(dark/55, -1, 1)
    j = np.arange(23, len(t)-10)

    def integral(z):
        return np.concatenate([np.zeros_like(z[:, :1]), z.cumsum(axis=1)], axis=1)

    def window(z, lo, hi):
        s = integral(z)
        return (s[:, j+hi] - s[:, j+lo]) / (hi-lo)

    # Skip the first 18 mm of vanes. A plausible contact needs an abrupt
    # change of colour followed by the disappearance of both side edges.
    sums = integral(quality)
    support = sums[:, j-1] - sums[:, [12]]
    before = support / (j-13)
    near = window(quality, -13, -1)
    beyond = window(edges, 2, 10)
    jump = abs(window(core, -4, -1) - window(core, 2, 5)).max(axis=2)
    drift = abs(window(core, -10, -6) - window(core, -4, -1)).max(axis=2)
    score = (.7*before + .4*near - .42*beyond + .28*np.clip(jump/65, 0, 1)
             - .18*np.clip(drift/75, 0, 1) - .12*np.clip(window(contrast, 2, 10)/65, 0, 1)
             + .5*(window(foreground, -12, -1) - window(foreground, 3, 9))
             + .025*(support - .4*(j-13)))
    visible = ((grid[:, j+9, 6] >= 0) & (grid[:, j+9, 6] < image.shape[1::-1])).all(axis=2)
    score[(window(dark, -12, -2) < 5) | (before < .28) | (near < .34) |
          (jump < 22) | (beyond > .48) | ~visible] = 0
    peak = cv.dilate(score, np.ones((9, 9), np.uint8))
    i, k = np.nonzero((score > .9) & (score == peak))
    order = np.argsort(-score[i, k], kind='stable')[:50]
    tips = start + axes[i]*(t[j[k], None]-2.7)*unit
    return np.column_stack((np.broadcast_to(start, tips.shape), tips, score[i, k]))[order]


def _bundle(groups, unit):
    # Approximately parallel arrows of similar length give tip ~= k*nock + b
    # under perspective. For each depth ratio k, look for a common offset b.
    # This relation only selects among measured ends. It never creates a tip.
    choices = np.vstack(groups)
    origins, tips = choices[:, :2], choices[:, 2:4]
    quality = np.maximum(0, (choices[:, 4]-.65)*.75)**1.5
    quality *= np.clip((np.linalg.norm(tips-origins, axis=1)/unit-23)/36, .2, 1.)
    offsets = np.cumsum([0] + [len(g) for g in groups])
    for i, group in enumerate(groups[1:], 1):
        gap = min(math.dist(other[0, :2], group[0, :2]) for other in groups[:i])
        quality[offsets[i]:offsets[i+1]] *= min(1., (gap / (32*unit))**2)
    best = -1
    for ratio in np.arange(.15, .81, .05):
        b = tips - ratio*origins
        delta = np.linalg.norm(b[:, None]-b[None], axis=2)/unit
        votes = np.exp(-.5*(delta/18)**2)*quality[None, :]
        # Count at most one vote per nock, however many directions it has.
        sums = np.maximum.reduceat(votes, offsets[:-1], axis=1).sum(axis=1)
        i = sums.argmax()
        if sums[i] > best:
            best = sums[i]
            selected = [a + votes[i, a:z].argmax() for a, z in zip(offsets, offsets[1:])]
            weights = votes[i, selected]
            matches = choices[selected]
    vectors = matches[:, 2:4] - matches[:, :2]
    directions = vectors / np.linalg.norm(vectors, axis=1)[:, None]
    strong = directions[weights > .24]
    # Do not mistake a group of streaks running along one arrow for a fan.
    if len(strong) < 3 or (strong @ strong.T).min() > -.35:
        return []
    accepted = []
    for i in np.argsort(-np.linalg.norm(vectors, axis=1), kind='stable'):
        if weights[i] < .065:
            continue
        start, end = matches[i, :2], matches[i, 2:4]
        # Reject secondary peaks on vanes of a longer verified trace.
        if any(_on_trace(start, a, b, 16*unit) for a, b in accepted):
            continue
        if any(math.dist(end, b) < 12*unit for _, b in accepted):
            continue
        accepted.append((start, end))
    return accepted if len(accepted) >= 3 else []


def _on_trace(point, start, end, margin):
    v = end - start
    along = np.clip((point-start) @ v / (v @ v), 0, 1)
    return math.dist(point, start+along*v) < margin


def _paper_ink(smooth, matrix):
    angles = np.deg2rad(np.arange(360))
    rings = np.stack([np.cos(angles), np.sin(angles)], axis=1)[None]*np.arange(201)[:, None, None]/200
    grid = cv.perspectiveTransform(rings, np.linalg.inv(matrix))
    samples = cv.remap(smooth, grid.astype(np.float32), None, cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE)
    return np.median(samples, axis=1).astype(np.float32)


def paired_contacts(image, matrix, unit, traces):
    """Two highlights on one elongated bright nock must lead to the same end."""
    smooth = cv.medianBlur(image, 3)
    seeds = _seeds(smooth, matrix, unit, paired=True)
    seeds = [p for p in seeds if not any(_on_trace(p, t.origin, t.tip, 12*unit) for t in traces)]
    pairs = [(p, q) for i, p in enumerate(seeds) for q in seeds[:i]
             if 9*unit <= math.dist(p, q) <= 23*unit]
    if not pairs:
        return
    ink = _paper_ink(smooth, matrix)
    tips = {}
    for point in {tuple(p) for pair in pairs for p in pair}:
        rays = _rays(smooth, matrix, unit, np.array(point), ink)
        if len(rays) and rays[0, 4] > 2 and (len(rays) == 1 or rays[0, 4] > 1.15*rays[1, 4]):
            tips[point] = rays[0, 2:4]
    for p, q in pairs:
        a, b = tips.get(tuple(p)), tips.get(tuple(q))
        if a is None or b is None or math.dist(a, b) > 5*unit:
            continue
        tip = (a+b)/2
        axis = tip-(p+q)/2
        span = np.linalg.norm(axis)
        if span < 60*unit or abs((p-q) @ axis) < .94*span*math.dist(p, q):
            continue
        if (math.hypot(*paper_mm(matrix, tip)) <= 200 and
                not any(_on_trace(tip, t.origin, t.tip, 10*unit) for t in traces)):
            yield tip


def short_contacts(image, matrix, unit):
    smooth = cv.medianBlur(image, 3)
    seeds = _seeds(smooth, matrix, unit)
    if not seeds:
        return []
    ink = _paper_ink(smooth, matrix)
    groups = [g for p in seeds if len(g := _rays(smooth, matrix, unit, p, ink))]
    return _bundle(groups, unit) if len(groups) >= 4 else []
