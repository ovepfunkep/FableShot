"""Experimental paper visibility on a single five-colour, 400 mm sheet."""
import math

import cv2 as cv
import numpy as np

from geometry import matches_ink
from coarse_print import supported_print, verified_peaks
from paper import BAND, GRID, HALF, RADIUS, SCALE, SIDE, arc_measure
from print_divider import visible_divider
from print_split import stable_splits
from paper_damage import damage_review
from score import project, proposal


def _layer(light, border, threshold, arc):
    mask = ((light < threshold) & (border > 0)).astype(np.uint8)
    size = 5 if threshold < .32 else 7
    kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, (size, size))
    mask = cv.morphologyEx(mask, cv.MORPH_OPEN, kernel)
    depth = cv.distanceTransform(mask, cv.DIST_L2, 5) / SCALE
    _, labels, sizes, _ = cv.connectedComponentsWithStats(mask, connectivity=8)
    large = sizes[:, cv.CC_STAT_AREA] > 200 * SCALE**2
    ys, xs = np.where((depth >= 1.8) & (depth <= 5) & large[labels] &
                      (RADIUS < 203) & (border > 15))
    field = np.zeros_like(light)
    for start in range(0, len(xs), 2048):
        # Near arcs remain informative when the outer neighbourhood is worn.
        x, y = xs[start:start+2048], ys[start:start+2048]
        a, b, c, d = arc(mask, x, y)
        visibility = .35 * a + .30 * b + .20 * c + .15 * d
        field[y, x] = visibility - .075 * np.abs(depth[y, x] - 3.1)
    return field


def _evidence(light, border, dark, arc):
    # Each threshold spans the whole sheet. A jump in reference brightness at
    # a printed boundary would create artificial peaks along that boundary.
    levels = (dark * .4, dark * .5, dark * .6, .32, .45, .58, .70, .75, .80, .85)
    local = np.zeros_like(light)
    first = np.zeros_like(light)
    second = np.zeros_like(light)
    third = np.zeros_like(light)
    tolerance = cv.getStructuringElement(cv.MORPH_ELLIPSE, (7, 7))
    for level in sorted(set(levels)):
        field = _layer(light, border, level, arc)
        np.maximum(local, field, out=local)
        # Pool peaks within 1.5 mm. Keep only the best three observations.
        nearby = cv.dilate(field, tolerance)
        third = np.maximum(third, np.minimum(nearby, second))
        second = np.maximum(second, np.minimum(nearby, first))
        first = np.maximum(first, nearby)
    return np.where(local > .42, .5 * second + .25 * third + .25 * local, 0)


_WINDOW = 10 * SCALE
_LOCAL_RADIUS = RADIUS[HALF-_WINDOW:HALF+_WINDOW+1, HALF-_WINDOW:HALF+_WINDOW+1]
_CORE = _LOCAL_RADIUS < 3
_SPLIT_LEVELS = np.linspace(.25, .60, 15)
_RIM = (_LOCAL_RADIUS >= 2.5) & (_LOCAL_RADIUS < 4)
_DISK = np.float32(_LOCAL_RADIUS <= 3)
_SURROUND = np.float32((_LOCAL_RADIUS > 3) & (_LOCAL_RADIUS <= 5))
_CONTRAST = _SURROUND / _SURROUND.sum() - _DISK / _DISK.sum()


def _island_area(patch, level):
    """Area in mm² of an isolated dark region at the centre, or zero if open."""
    mask = cv.morphologyEx((patch < level).astype(np.uint8), cv.MORPH_OPEN,
                           cv.getStructuringElement(cv.MORPH_ELLIPSE, (5, 5)))
    _, labels, stats, _ = cv.connectedComponentsWithStats(mask, connectivity=8)
    label = labels[_WINDOW, _WINDOW]
    if not label:
        return 0
    x, y, width, height, area = stats[label]
    if x == 0 or y == 0 or x + width == patch.shape[1] or y + height == patch.shape[0]:
        return 0
    return area / SCALE**2


def _isolated_defect(patch):
    # A closed island smaller than a nominal disk at midtone, with its own
    # much smaller dark core, is weak evidence even on bright stock.
    area = _island_area(patch, .50)
    if 0 < area < math.pi * 3**2 and 0 < _island_area(patch, .32) < math.pi * 2**2:
        return True
    # A small, nearly black island can appear connected to distant damage only
    # at bright thresholds. Test the island before those regions merge.
    if np.median(patch[_CORE]) >= .05:
        return False
    area = _island_area(patch, .58)
    if not 12 <= area < 90:
        return False
    return _island_area(patch, .32) >= .60 * area


def _paper_context(light, x, y, strength, support, consensus_dark, fine_support):
    """Return local score tolerance in mm, or None for an unsupported peak."""
    u, v = round(x), round(y)
    patch = light[v-_WINDOW:v+_WINDOW+1, u-_WINDOW:u+_WINDOW+1]
    covered = np.mean(patch < .75)
    radius = math.hypot(x - HALF, y - HALF) / SCALE
    if covered < .25 or (radius > 180 and covered > .5) or _isolated_defect(patch):
        return None
    laplacian = cv.Laplacian(cv.GaussianBlur(patch, (3, 3), .65), cv.CV_32F)
    edge = _WINDOW // 2
    texture = np.std(laplacian[edge:-edge, edge:-edge])
    compact = consensus_dark is not None
    # A smooth shadow on dark print can have strong visibility arcs. In the
    # high-detail mode, require local contrast against this sheet's black ink.
    ink = .40 * consensus_dark if compact else .15
    core = np.mean(patch[_CORE] < ink)
    if compact:
        if texture < .07 or (core < .125 and light[v, u] > .25 * consensus_dark):
            return None
    elif texture < .035 or (covered > .50 and support < .40 and texture < .10):
        return None
    # Weaker peaks need a broad base, a dark interior and sharp transitions.
    # Do not lower the threshold merely because fewer than six marks were found.
    if strength < (.60 if compact else .65):
        if core < .5 or texture < .085:
            return None
        # A narrow, well-defined peak may be lost by the wider smoothing
        # window. Only use the finer scale with independent tone agreement.
        narrow = compact and texture >= .12 and fine_support >= .30
        if support < (.25 if compact else .40) and not narrow:
            return None
    # One nominal mark radius plus a raster cell. Retain the wider tolerance
    # where too little print is visible to judge proximity to a boundary.
    return 5 if covered >= 2/3 else 3 + 1/SCALE


def _obscured(light, x, y, consensus_dark):
    """A large, almost black patch cannot reliably localize an individual mark."""
    u, v = round(x), round(y)
    extent = _WINDOW + 3 * SCALE
    patch = light[v-extent:v+extent+1, u-extent:u+extent+1]
    # Test the 20 mm neighbourhood across shifts of up to 3 mm so that a
    # nearby peak on the edge of the same worn area does not replace it.
    floor = min(.03, .10 * consensus_dark) if consensus_dark is not None else .03
    # Compression can lift black pixels slightly. Allow this only if most
    # obscured print in the central window is itself nearly black.
    core = patch[3*SCALE:-3*SCALE, 3*SCALE:-3*SCALE]
    if np.count_nonzero(core < .06) * 3 > np.count_nonzero(core < .75) * 2:
        floor = .06
    clipped = cv.boxFilter((patch < floor).astype(np.float32), -1, (2*_WINDOW+1,) * 2)
    return clipped[_WINDOW:-_WINDOW, _WINDOW:-_WINDOW].max() > 1/3


def _visible_ink_gap(raster, point):
    """Only rule out a higher score at a clearly visible two-colour boundary."""
    score = point['score']
    if score not in (8, 6) or point['range'][1] <= score:
        return False  # Same-colour rings and neutral ink have no reliable hue transition.
    radius = (10 - score) * 20
    radial = np.asarray(point['xy']) / math.hypot(*point['xy'])
    tangent = np.array([-radial[1], radial[0]])
    # Check 2 mm on either side, leaving the dividing line itself unsampled.
    offsets = np.arange(1, 2 * SCALE + 1) / SCALE
    across = np.arange(-2 * SCALE, 2 * SCALE + 1) / SCALE
    distances = radius + np.r_[-offsets, offsets]
    grid = HALF + SCALE * (distances[:, None, None] * radial + across[None, :, None] * tangent)
    samples = cv.remap(raster, grid.astype(np.float32), None, cv.INTER_LINEAR)
    outer = radius // 40
    bands = np.repeat([outer-1, outer], offsets.size * across.size)
    ink = matches_ink(samples.reshape(-1, 3), bands).reshape(samples.shape[:2])
    continuous = np.all(ink & (samples.max(axis=2) > 90), axis=0)
    mid = len(across) // 2
    return bool(continuous.mean() >= .75 and continuous[mid-1:mid+2].all())


def _select(field, light, matrix, inverse, *, consensus_dark=None):
    # Rank by the surrounding support, then locate the centre on the original
    # evidence map. A flat plateau should not snap to its first grid cell.
    consensus = consensus_dark is not None
    base = cv.GaussianBlur(field, (0, 0), 1.75 * SCALE)
    fine = cv.GaussianBlur(field, (0, 0), SCALE) if consensus else None
    smooth = cv.GaussianBlur(field, (0, 0), 2.5 * SCALE) if consensus else base
    ys, xs = np.where(field > .5)
    strength = field[ys, xs]
    remaining = np.ones(len(xs), dtype=bool)
    accepted, pending, obscured = [], [], []
    candidates = np.arange(len(xs)) if consensus else np.flatnonzero(strength >= .6)
    support = smooth[ys[candidates], xs[candidates]]
    if consensus:
        # Suppress bright texture relative to the black print on this sheet.
        # Avoid ranking the darkest regions by tiny differences near zero.
        ratio = light[ys[candidates], xs[candidates]] / max(.05, consensus_dark)
        support *= np.exp(-np.maximum(2 * ratio - 1, 0))
        # The compact field already requires agreement between tone curves.
        support *= np.minimum(1, strength[candidates] / .60)
        order = candidates[np.argsort(-support, kind='stable')]
    else:
        order = candidates[np.lexsort((-support, strength[candidates] < .65))]
    for i in order:
        if not remaining[i]:
            continue
        squared = (xs - xs[i])**2 + (ys - ys[i])**2
        near = squared <= (2 * SCALE)**2
        weights = np.exp((strength[near] - strength[i]) / .1)
        x = float(np.average(xs[near], weights=weights))
        y = float(np.average(ys[near], weights=weights))
        note = f'Видимость печати при нескольких порогах {strength[i]:.2f}'
        position = round(y), round(x)
        tolerance = _paper_context(light, x, y, strength[i], base[position], consensus_dark,
                                   fine[position] if consensus else 0)
        point = proposal(matrix, project(inverse, (x, y)), note, uncertainty=tolerance or 5)
        point['uncertaintyMm'] = tolerance or 5
        point['scoreAmbiguous'] = point['range'][0] != point['range'][1]
        # Reserve the slot for review instead of filling the gap with a weaker
        # guess from elsewhere on the sheet.
        if tolerance is not None and len(accepted) + len(obscured) < 6:
            if _obscured(light, x, y, consensus_dark):
                point['note'] = 'Большой участок без различимой печати'
                obscured.append(point)
            else:
                accepted.append(point)
            remaining[squared < (10 * SCALE)**2] = False
        else:
            remaining[squared < (6 * SCALE)**2] = False
            # Averaging can move a marginal neighbour back inside the exclusion.
            if strength[i] >= .6 and all(math.dist(other['xy'], point['xy']) >= 10
                                          for other in accepted + obscured):
                pending.append(point)
    return accepted, obscured + pending


def enough_detail(matrix):
    """Avoid interpolating a finer local pattern than the original photo resolves."""
    origin = np.array([[[0., 0.], [.05, 0.], [0., .05]]])
    pixels = cv.perspectiveTransform(origin, np.linalg.inv(matrix))[0]
    # Each axis above spans 10 mm on this 400 mm sheet.
    return bool(np.linalg.svd((pixels[1:] - pixels[0]) / 10, compute_uv=False).min() >= SCALE)


def _consensus(light, border, dark, compact):
    # A shorter neighbourhood tolerates tightly packed blemishes. Require
    # agreement at the same location in at least two of three tone curves.
    fields = [_evidence(light ** gamma, border, np.float32(dark ** gamma), compact)
              for gamma in (.75, 1., 1.25)]
    return np.median(fields, axis=0)


def _black_print(light, border, dark, arc, matrix, inverse):
    """Look for local contrast against black ink rather than white stock."""
    if dark <= 0:
        return []
    best = np.zeros_like(light)
    first = np.zeros_like(light)
    second = np.zeros_like(light)
    kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, (5, 5))
    for level in (.50, .60, .70, .80):
        layer = _layer(light, border, dark * level, arc)
        np.maximum(best, layer, out=best)
        nearby = cv.dilate(layer, kernel)
        second = np.maximum(second, np.minimum(first, nearby))
        first = np.maximum(first, nearby)
    field = np.where(BAND == 3, .50 * best + .25 * (first + second), 0)
    candidates, _ = _select(field, light, matrix, inverse)
    result = []
    for point in candidates:
        u, v = np.rint(np.asarray(point['xy']) * SCALE + HALF).astype(int)
        patch = light[v-_WINDOW:v+_WINDOW+1, u-_WINDOW:u+_WINDOW+1]
        if np.median(patch[_CORE]) < .30 * dark:
            point['note'] = 'Локальный контраст на чёрной печати'
            result.append(point)
    return result


def _supported_centre(light, xy):
    """Move a narrow tear tip only when the same wider patch persists."""
    if math.hypot(*xy) > 120:
        return None  # The black print itself forms a broad connected region.
    u, v = np.rint(HALF + SCALE * np.asarray(xy)).astype(int)
    if light[v, u] > .32:
        return None
    extent = 36 * SCALE
    patch = light[v-extent:v+extent+1, u-extent:u+extent+1]
    centres = []
    for level in (.40, .45, .50, .55):
        mask = (patch < level).astype(np.uint8)
        depth = cv.distanceTransform(mask, cv.DIST_L2, 5)
        if depth[extent, extent] >= 3 * SCALE:
            return None
        _, labels = cv.connectedComponents(mask)
        ys, xs = np.where((labels == labels[extent, extent]) & (depth >= 3 * SCALE))
        if not len(xs):
            continue
        distances = (xs-extent)**2 + (ys-extent)**2
        k = distances.argmin()
        if distances[k] <= (32 * SCALE)**2:
            centres.append((xs[k]+u-extent, ys[k]+v-extent))
    if len(centres) < 3:
        return None
    centre = np.median(centres, axis=0)
    if math.dist((u, v), centre) < 3 * SCALE:
        return None
    if sum(math.dist(other, centre) <= 2 * SCALE for other in centres) < 3:
        return None
    return centre


def _island_centre(light, dark, xy):
    """Look for a separate, stable midtone region beside a large dark tear."""
    if not 0 < dark < 1 or math.hypot(*xy) > 120:
        return None
    u, v = np.rint(HALF + SCALE * np.asarray(xy)).astype(int)
    core = light[v-_WINDOW:v+_WINDOW+1, u-_WINDOW:u+_WINDOW+1]
    # Require a closed area of at least two nominal disks, even as the
    # black-ink threshold is relaxed. Avoid moving a small isolated spot.
    low = dark ** .85
    if any(_island_area(core, t) < 2 * math.pi * 3**2 for t in (dark, low)):
        return None
    extent = 15 * SCALE
    patch = light[v-extent:v+extent+1, u-extent:u+extent+1]
    radius = RADIUS[HALF-extent:HALF+extent+1, HALF-extent:HALF+extent+1]
    centres = []
    for exponent in (.50, .45, .40):
        mask = (patch < dark ** exponent).astype(np.uint8)
        depth = cv.distanceTransform(mask, cv.DIST_L2, 5) / SCALE
        _, labels = cv.connectedComponents(mask)
        if not labels[extent, extent]:
            return None
        connected = labels == labels[extent, extent]
        ys, xs = np.where(connected & (depth >= 2.5) & (radius <= 12) & (patch >= low))
        if len(xs) < math.pi * (2*SCALE)**2 or radius[ys, xs].min() <= 3:
            return None
        centres.append([np.median(xs)+u-extent, np.median(ys)+v-extent])
    centre = np.median(centres, axis=0)
    if math.dist(centre, (u, v)) <= 4 * SCALE or any(math.dist(c, centre) > 2*SCALE for c in centres):
        return None
    return centre


def _shadow_centre(raster, light, dark, point):
    """Recheck a disputed colour boundary when shaded ink masks a wider core."""
    if point['range'] not in ([8, 9], [6, 7]) or not 0 < dark < 1:
        return None
    u, v = np.rint(HALF + SCALE * np.asarray(point['xy'])).astype(int)
    if light[v, u] >= dark * .55:
        return None
    # Keep a margin beyond the 10 mm search disk for the distance transform.
    extent = 16 * SCALE
    area = np.s_[v-extent:v+extent+1, u-extent:u+extent+1]
    patch = light[area]
    radius = RADIUS[HALF-extent:HALF+extent+1, HALF-extent:HALF+extent+1]
    disk = radius <= 10
    # Shadowed paper retains the expected hue. Ignore the printed border,
    # which is dark even when illumination is uniform.
    band = BAND[area]
    boundary = 20 * (10 - point['range'][0])
    ink = matches_ink(raster[area].reshape(-1, 3), band.ravel()).reshape(patch.shape)
    shaded = disk & ink & (patch < np.sqrt(dark)) & (np.abs(RADIUS[area] - boundary) > 1)
    if np.count_nonzero(shaded) < .20 * np.count_nonzero(disk):
        return None

    # Under a shadow the fraction of nearly black pixels varies with exposure.
    # Reject broad voids by local thickness instead, as in missing_print.
    thickness = cv.distanceTransform(np.uint8(patch < dark**1.5), cv.DIST_L2, 5)
    if thickness[disk].max() >= 4.5 * SCALE:
        return None

    # At progressively lighter thresholds, compare the largest inscribed
    # disk with the best one near the old centre in the very same component.
    candidates = []
    for ratio in (.15, .25, .35, .45, .55):
        mask = np.uint8(patch < dark * ratio)
        if not mask[extent, extent]:
            continue
        _, labels = cv.connectedComponents(mask)
        connected = labels == labels[extent, extent]
        depth = cv.distanceTransform(mask, cv.DIST_L2, 5) / SCALE
        depth = cv.GaussianBlur(depth, (5, 5), 1)
        depth[~connected] = 0
        y, x = np.unravel_index(np.argmax(depth * disk), patch.shape)
        if not (3 <= radius[y, x] <= 9 and 2.5 <= depth[y, x] <= 4):
            continue
        if depth[y, x] - depth[radius <= 2].max() < .5 / SCALE:
            continue
        candidates.append([x, y])
    if len(candidates) < 4:
        return None
    centre = np.median(candidates, axis=0)
    if sum(math.dist(p, centre) <= 1.5 * SCALE for p in candidates) < 4:
        return None
    return centre + [u-extent, v-extent]


def _boundary_centre(light, xy):
    """Resolve sub-cell rounding near a score boundary only with strong contrast."""
    distance = math.hypot(*xy)
    if abs((distance - 3 + 10) % 20 - 10) > 1/SCALE:
        return None
    u, v = np.rint(HALF + SCALE * np.asarray(xy)).astype(int)
    extent = _WINDOW + SCALE
    patch = light[v-extent:v+extent+1, u-extent:u+extent+1]
    best = None
    for level in (.25, .50, .75):
        response = cv.matchTemplate(np.minimum(patch / level, 1).astype(np.float32),
                                    _CONTRAST, cv.TM_CCORR)
        _, peak, _, offset = cv.minMaxLoc(response)
        if peak < .30 or peak - response[SCALE, SCALE] < .05 or (best and offset != best):
            return None
        best = offset
    return np.array([u, v]) + best - SCALE


def _same_patch(light, first, second, level):
    """Check local connectivity without following damage elsewhere on the sheet."""
    a, b = np.rint(HALF + SCALE * np.asarray([first, second])).astype(int)
    x, y = np.minimum(a, b) - 6 * SCALE
    u, v = np.maximum(a, b) + 6 * SCALE + 1
    _, labels = cv.connectedComponents((light[y:v, x:u] < level).astype(np.uint8))
    label = labels[a[1]-y, a[0]-x]
    return bool(label and label == labels[b[1]-y, b[0]-x])


def _relocate(point, centre, matrix, inverse, note):
    updated = proposal(matrix, project(inverse, centre), note, uncertainty=point['uncertaintyMm'])
    point.update(updated, scoreAmbiguous=updated['range'][0] != updated['range'][1])


def _recover_distinct_patch(field, light, dark, accepted, matrix, inverse):
    # Two peaks can explain just one break in the visible print. Only replace
    # the weaker one if an independent region can be verified elsewhere.
    pairs = [(p, q) for i, p in enumerate(accepted) for q in accepted[i+1:]
             if _same_patch(light, p['xy'], q['xy'], .20)]
    if len(pairs) > 1:
        for pair in pairs:
            for point in pair:
                point['positionUncertain'] = True
        return
    if len(pairs) != 1 or len(accepted) < 6:
        return

    def support(p):
        x, y = np.rint(HALF + SCALE * np.asarray(p['xy'])).astype(int)
        return field[y-3:y+4, x-3:x+4].max()

    weak, strong = sorted(pairs[0], key=support)
    if support(weak) > .85 * support(strong):
        return
    smooth = cv.GaussianBlur(field, (0, 0), SCALE)
    depth = cv.distanceTransform((light < .45).astype(np.uint8), cv.DIST_L2, 5)
    strength = .6 * field + .4 * smooth
    ys, xs = np.where((field >= .45) & (smooth >= .20) & (depth >= 3*SCALE) &
                      (RADIUS <= 120) & (light < dark))
    for i in np.argsort(-strength[ys, xs]):
        x, y = xs[i], ys[i]
        xy = ((x-HALF)/SCALE, (y-HALF)/SCALE)
        if any(math.dist(q['xy'], xy) < 10 for q in accepted):
            continue
        if any(_same_patch(light, q['xy'], xy, .28) for q in accepted):
            continue
        if _obscured(light, x, y, dark):
            continue
        # A recovered, lower-ranked region needs its own wider uncertainty.
        weak['uncertaintyMm'] = 5
        _relocate(weak, (x, y), matrix, inverse, 'Отдельный участок с видимой печатью')
        return
    weak['positionUncertain'] = True


def _neighbour_hint(light, dark, point):
    """Return the strongest stable split for the neighbouring mark pass."""
    u, v = np.rint(np.asarray(point['xy']) * SCALE + HALF).astype(int)
    best = None
    for x, y, saddle, votes in stable_splits(light, dark, u, v, _SPLIT_LEVELS):
        # A broad featureless dark area can split at every threshold.
        # For shallow dips require visible paper around the second peak.
        i, j = round(x), round(y)
        rim = light[j-_WINDOW:j+_WINDOW+1, i-_WINDOW:i+_WINDOW+1][_RIM]
        visible = np.mean(rim > .50)
        sharp = saddle <= .55 or (saddle <= .60 and votes == len(_SPLIT_LEVELS))
        if not sharp and (saddle > .90 or visible < 1/3 or votes < 6):
            continue
        rank = (visible >= 1/3, sharp, votes, -saddle)
        if 4 * SCALE <= math.hypot(x-u, y-v) < 10 * SCALE and (not best or rank > best[0]):
            best = rank, (float(x), float(y))
    return best


def _nearby_marks(light, dark, matrix, inverse, accepted, *, after_damage=False):
    if len(accepted) >= 6:
        return []
    # Recovery can already resolve two spots inside the usual 10 mm exclusion
    # zone. A second split there would be another reading of the same patch.
    grouped = set()
    if after_damage:
        for i, point in enumerate(accepted):
            for j in range(i):
                if math.dist(point['xy'], accepted[j]['xy']) < 10:
                    grouped.update((i, j))
    marks = []
    candidates = [_neighbour_hint(light, dark, point) for i, point in enumerate(accepted)
                  if i not in grouped]
    for _, centre in sorted(filter(None, candidates), reverse=True):
        x, y = centre
        if math.hypot(x-HALF, y-HALF) > 203 * SCALE:
            continue
        if _obscured(light, x, y, dark):
            continue
        mark = proposal(matrix, project(inverse, centre), 'Соседняя отметка')
        # The averaged mark position need not coincide with a depth maximum.
        if any(math.dist(q['xy'], mark['xy']) < (10 if i in grouped else 4)
               for i, q in enumerate(accepted + marks)):
            continue
        if mark['score'] == 0:
            continue
        mark.update(reason='nearby', scoreAmbiguous=mark['range'][0] != mark['range'][1])
        marks.append(mark)
        if len(accepted) + len(marks) == 6:
            break
    return marks


def print_peaks(image, matrix, arc, *, compact=None, outer=False, diagnostics=None):
    warp = GRID @ matrix
    raster = cv.warpPerspective(image, warp, (SIDE, SIDE))
    valid = cv.warpPerspective(np.ones(image.shape[:2], np.uint8), warp, (SIDE, SIDE),
                               flags=cv.INTER_NEAREST)
    value = raster.max(axis=2)
    inks = []
    for band in range(5):
        pixels = value[(BAND == band) & (RADIUS <= 200) & (valid > 0)]
        if len(pixels) < 100:
            return [], []
        inks.append(np.percentile(pixels, 65))
    reference = np.median(np.asarray(inks, np.float32))
    if reference < 30:
        return [], []
    light = value / reference
    border = cv.distanceTransform(valid, cv.DIST_L2, 3) / SCALE
    dark = np.float32(inks[3]) / reference
    centre = (RADIUS < 40) & (valid > 0)
    # The geometric mean of paper and dark ink follows changes in gamma.
    crowded = np.mean(light[centre] < np.sqrt(dark)) > .30
    detail = enough_detail(matrix)
    consensus = compact is not None and (outer or crowded) and detail
    if consensus:
        field = _consensus(light, border, dark, compact)
    else:
        field = _evidence(light, border, dark, arc or arc_measure)
    inverse = np.linalg.inv(warp)
    accepted, pending = _select(field, light, matrix, inverse, consensus_dark=dark if consensus else None)
    if outer and not detail:
        return verified_peaks(accepted + pending, field, raster, light, border, dark,
                              matrix, inverse, _CONTRAST, _same_patch, black_value=inks[3])
    # A border or adjacent sheet can look like a mark in a neutral band.
    for p in accepted.copy():
        x, y = np.rint(HALF + SCALE * np.asarray(p['xy'])).astype(int)
        if BAND[y, x] >= 3 and not supported_print(raster, border, x, y, black_value=inks[3]):
            accepted.remove(p)
            pending.append(p)
    if consensus or outer:
        _recover_distinct_patch(field, light, dark, accepted, matrix, inverse)
    for p in accepted:
        # A cluster with multiple explanations is not a reliable anchor.
        if any(q.get('positionUncertain') for q in accepted):
            break
        centre = _supported_centre(light, p['xy'])
        note = 'Центр устойчивой области рядом с разрывом печати'
        if centre is None:
            centre = _island_centre(light, dark, p['xy'])
            note = 'Устойчивый участок рядом с изолированным разрывом'
        if centre is None:
            centre = _boundary_centre(light, p['xy'])
            note = 'Контраст печати на границе оценки'
        if centre is None or _obscured(light, *centre, dark):
            centre = _shadow_centre(raster, light, dark, p) if detail else None
            if centre is None:
                continue
            note = 'Устойчивый центр тёмного пятна на затенённой печати'
        xy = (centre-HALF)/SCALE
        if any(math.dist(other['xy'], xy) < 10 for other in accepted if other is not p):
            continue
        _relocate(p, centre, matrix, inverse, note)
    pending = [q for q in pending if all(math.dist(p['xy'], q['xy']) >= 10 for p in accepted)]
    if len(accepted) < 6:
        for point in _black_print(light, border, dark, arc or arc_measure, matrix, inverse):
            x, y = np.rint(HALF + SCALE * np.asarray(point['xy'])).astype(int)
            if not supported_print(raster, border, x, y, black_value=inks[3]):
                continue
            if all(math.dist(other['xy'], point['xy']) >= 10 for other in accepted):
                accepted.append(point)
                pending = [q for q in pending if math.dist(q['xy'], point['xy']) >= 10]
                if len(accepted) == 6:
                    break
    for point in accepted:
        if visible_divider(light, point):
            point['range'] = [point['score']] * 2
            point['scoreAmbiguous'] = False
            point['uncertaintyMm'] = 1
        elif _visible_ink_gap(raster, point):
            point['range'] = [point['score']] * 2
            point['scoreAmbiguous'] = False
            point['uncertaintyMm'] = 0
    revised = damage_review(raster, light, border, dark, matrix, accepted) if detail else None
    if revised is not None and (accepted or revised):
        accepted = revised
        if diagnostics is not None:
            diagnostics['damageAdjusted'] = True
        # The recovered positions may coincide with a former review candidate.
        pending = [q for q in pending if all(math.dist(p['xy'], q['xy']) >= 10 for p in accepted)]
    # Check for extra marks only after all replacements and capacity changes.
    nearby = _nearby_marks(light, dark, matrix, inverse, accepted, after_damage=revised is not None)
    if nearby:
        pending = [q for q in pending if all(math.dist(p['xy'], q['xy']) >= 10 for p in nearby)]
    return accepted + nearby, pending
