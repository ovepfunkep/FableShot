"""Fit the four colour transitions of a five-colour printed face in one photo."""

import cv2 as cv
import numpy as np

from geometry import print_radii, check_rings, observed_rings


def _initial_frame(image):
    # The yellow disk has radius 0.2. Its hull bridges gaps in the print.
    yellow = cv.inRange(cv.cvtColor(image, cv.COLOR_BGR2HSV), (14, 65, 125), (46, 255, 255))
    size = max(3, round(min(yellow.shape) / 45) | 1)
    kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, (size, size))
    yellow = cv.morphologyEx(yellow, cv.MORPH_CLOSE, kernel)
    yellow = cv.morphologyEx(yellow, cv.MORPH_OPEN, kernel)
    regions, _ = cv.findContours(yellow, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE)
    if not regions:
        return None
    hull = cv.convexHull(max(regions, key=cv.contourArea))
    if len(hull) < 5 or cv.contourArea(hull) < 0.0025 * yellow.size:
        return None
    (x, y), (width, height), _ = cv.fitEllipse(hull)
    radius = (width + height) / (4 * 0.2)
    if not np.isfinite(radius) or radius <= 0:
        return None
    return np.array([[1, 0, -x], [0, 1, -y], [0, 0, radius]]) / radius


def _transitions(image, initial, *, compact=False):
    angles = np.deg2rad(np.arange(0, 360, 2))
    rays = np.column_stack((np.cos(angles), np.sin(angles)))
    radii = np.arange(0, 1.3, 0.0025)
    grid = cv.perspectiveTransform(rays[:, None] * radii[:, None], np.linalg.inv(initial))
    scans = cv.remap(image, grid.astype(np.float32), None, cv.INTER_LINEAR)
    h, s, v = cv.cvtColor(scans, cv.COLOR_BGR2HSV).transpose(2, 0, 1)
    vivid = (v >= 40) & (s >= 45)
    inks = (vivid & (h >= 14) & (h <= 48),
            vivid & ((h <= 13) | (h >= 164)),
            vivid & (h >= 74) & (h <= 138),
            (v < 155) & (v > 15) & ((s <= 125) | (v < 70)),
            (v >= 115) & (s <= 95))

    # Require ink on both sides of a boundary over two adjacent 10 mm windows.
    span = 20
    windows = []
    for ink in inks:
        cumulative = np.cumsum(ink, axis=1, dtype=np.int32)
        windows.append(cumulative[:, span:] - cumulative[:, :-span])
    samples = radii[span:-span]
    points, targets = [], []
    if compact:
        windows = [*windows[:3], windows[4]]
    for i, nominal in enumerate(print_radii(compact)):
        radius = nominal / 200
        inner, outer = windows[i][:, :-span], windows[i+1][:, span:]
        support = inner + outer
        distance = np.abs(samples - radius)
        support[(inner < 12) | (outer < 12) | (distance > 0.35 * radius)] = 0
        # Break ties in favour of the initial estimate.
        index = np.argmax(support * (1 - 0.05 * distance), axis=1)
        valid = support.max(axis=1) > 0
        points.append(rays[valid] * samples[index[valid], None])
        targets.append(np.full(valid.sum(), radius))
    return np.concatenate(points), np.concatenate(targets)


def _fit(points, targets):
    # Concentric circles cannot determine rotation. A symmetric 2x2 block
    # keeps the solution aligned with the upright image.
    matrix = np.eye(3)
    x, y = points.T
    for scale in (0.06, 0.04, 0.025, 0.015, 0.008, 0.005, 0.005, 0.005):
        divisor = matrix[2, 0] * x + matrix[2, 1] * y + 1
        if divisor.min() <= 0:
            return None
        projected = cv.perspectiveTransform(points[:, None], matrix)[:, 0]
        radii = np.linalg.norm(projected, axis=1)
        if radii.min() < 1e-8:
            return None
        nx, ny = (projected / radii[:, None]).T
        error = radii - targets
        weight = 1 / (1 + (error / scale)**2)
        jacobian = np.column_stack((x * nx, y * nx + x * ny, nx, y * ny, ny, -x * radii, -y * radii))
        step, _, rank, _ = np.linalg.lstsq(jacobian * (weight / divisor)[:, None], -error * weight, rcond=None)
        if rank < 7 or not np.isfinite(step).all():
            return None
        a, b, c, d, e, f, g = step
        matrix += np.array([[a, b, c], [b, d, e], [f, g, 0]])
    if np.linalg.det(matrix) <= 0 or np.linalg.cond(matrix) > 10:
        return None
    return matrix


def _validated_fit(image, initial):
    points, targets = _transitions(image, initial)
    if len(points) < 180 or np.unique(targets).size < 3:
        return None
    transform = _fit(points, targets)
    if transform is None:
        return None
    matrix = transform @ initial
    return matrix if matches_rings(image, matrix) else None


def matches_rings(image, matrix):
    """Apply the same print audit to a new fit and to an existing projection."""
    audit = check_rings(image, matrix)
    return _valid_audit(audit)


def _valid_audit(audit):
    return (audit['coverage'] >= 0.3 and audit['medianMM'] <= 2 and audit['p95MM'] <= 7
            and sum(ring['coverage'] >= 0.2 for ring in audit['details']) >= 3)


def refine_projection(image, matrix):
    """Recheck a marginal full-face fit using only measured ink transitions."""
    points, targets = observed_rings(image, matrix)
    errors = abs(np.linalg.norm(points, axis=1)-targets)*200
    if len(points) < 216 or np.median(errors) < 1:
        return matrix
    adjustment = _fit(points, targets)
    if adjustment is None:
        return matrix
    candidate = adjustment @ matrix
    audit = check_rings(image, candidate)
    # A smaller residual on fewer visible arcs could just hide the bad side.
    if (_valid_audit(audit) and audit['samples'] >= 1.1*len(points) and
            audit['medianMM'] <= .5*np.median(errors) and
            audit['p95MM'] <= np.percentile(errors, 95) + 1e-8):
        return candidate
    return matrix


def register_rings(image):
    """Return a pixel-to-normalized-paper homography or None for a poor fit."""
    if image.ndim != 3 or image.shape[2] != 3 or image.dtype != np.uint8 or not image.size:
        raise ValueError("Expected non-empty uint8 BGR image")
    initial = _initial_frame(image)
    return _validated_fit(image, initial) if initial is not None else None


def _outer_frames(image, *, rescue=False):
    # A neutral patch can cover the entire yellow disk. The outer contours
    # of the red and blue inks still give independent scale estimates.
    h, s, v = cv.cvtColor(image, cv.COLOR_BGR2HSV).transpose(2, 0, 1)
    vivid = (v >= 40) & (s >= 45)
    size = max(3, round(min(h.shape) / (100 if rescue else 35)) | 1)
    kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, (size, size))
    for band, radius in (((h <= 13) | (h >= 164), 0.4), ((h >= 74) & (h <= 138), 0.6)):
        mask = cv.morphologyEx((vivid & band).astype(np.uint8), cv.MORPH_CLOSE, kernel)
        regions, _ = cv.findContours(mask, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
        for region in sorted(regions, key=cv.contourArea, reverse=True)[:4 if rescue else 2]:
            hull = cv.convexHull(region)
            if len(hull) < 5 or cv.contourArea(hull) < (.002 if rescue else .01) * h.size:
                continue
            (x, y), (a, b), angle = cv.fitEllipse(hull)
            if not np.isfinite([x, y, a, b, angle]).all() or min(a, b) < (.25 if rescue else .5) * max(a, b) or min(a, b) < 1:
                continue
            if not (0 <= x < h.shape[1] and 0 <= y < h.shape[0]):
                continue
            # Undo the ellipse foreshortening while retaining image orientation.
            theta = np.deg2rad(angle)
            c, t = np.cos(theta), np.sin(theta)
            rotation = np.array([[c, -t], [t, c]])
            linear = rotation @ np.diag([2 * radius / a, 2 * radius / b]) @ rotation.T
            initial = np.eye(3)
            initial[:2, :2] = linear
            initial[:2, 2] = -linear @ [x, y]
            yield initial


def _visible(image, matrix, radius):
    directions = np.arange(32) * np.pi / 16
    circle = np.stack((np.cos(directions), np.sin(directions)), axis=1)
    pts = cv.perspectiveTransform((circle * radius)[None], np.linalg.inv(matrix))[0]
    return (pts >= 0).all() and (pts < image.shape[1::-1]).all()


def register_outer_rings(image, *, prefer_complete=False, recover_centre=False):
    """Last resort when both conventional fits fail. Reject competing centres."""
    fits = []
    for initial in _outer_frames(image):
        matrix = _validated_fit(image, initial)
        if matrix is not None:
            fits.append(matrix)
    if not fits:
        return None
    if recover_centre:
        # A clipped neighbour may have the largest unbroken yellow patch.
        # Keep competing intact centres in the ambiguity check below.
        fits = [h for h in fits if _visible(image, h, .2)]
        if not fits or not _visible(image, fits[0], .6):
            return None
        centre = fits[0] @ [image.shape[1]/2, image.shape[0]/2, 1.]
        if np.linalg.norm(centre[:2]) > .2*abs(centre[2]):
            return None
    if prefer_complete and len(fits) > 1:
        # A neighbouring sheet can be clipped through its very centre. Only
        # disregard it if another face has its entire blue disk in view.
        if any(_visible(image, h, .6) for h in fits):
            fits = [h for h in fits if _visible(image, h, .1)]
    best = fits[0]
    for matrix in fits[1:]:
        # Two different faces can appear in the same photograph.
        mapped = best @ np.linalg.inv(matrix)[:, 2]
        if abs(mapped[2]) < 1e-8 or np.linalg.norm(mapped[:2] / mapped[2]) > 0.05:
            return None
    return best


def centred_alternative(image, matrix):
    """Only revisit an empty, clipped face well away from the viewfinder centre."""
    centre = matrix @ [image.shape[1]/2, image.shape[0]/2, 1.]
    if _visible(image, matrix, .2) or np.linalg.norm(centre[:2]) <= abs(centre[2]):
        return None
    return register_outer_rings(image, recover_centre=True)


def _alternate_fit(image, matrix, compact):
    if not compact:
        return matches_rings(image, matrix)
    audit = check_rings(image, matrix, compact=compact)
    return (audit['coverage'] >= .50 and min(r['coverage'] for r in audit['details']) >= .20
            and audit['medianMM'] <= 2 and audit['p95MM'] <= 5)


def _alternate_fits(image, layouts):
    """Retry distant faces and distinguish a 6–10 spot from a crop of a full face."""
    # Use small closing kernels so the ink on a distant target does not merge
    # with its surroundings. Audit the proposed fit on the actual photograph.
    scale = min(1., 900 / max(image.shape[:2]))
    small = image if scale == 1 else cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
    shift = (scale - 1) / 2
    resize = np.array([[scale, 0, shift], [0, scale, shift], [0, 0, 1.]])
    fits = []
    for initial in _outer_frames(small, rescue=True):
        # The red ellipse is common to both profiles. For a blue ellipse the
        # six ring ends at 100 mm instead of the usual 120 mm.
        for compact in layouts:
            points, targets = _transitions(small, initial, compact=compact)
            if len(points) < 155 or np.unique(targets).size < 3:
                continue
            transform = _fit(points, targets)
            if transform is None:
                continue
            matrix = transform @ initial @ resize
            # The first pass finds broad HSV transitions. Recover the actual
            # edges between each pair of colour plateaus on the source pixels.
            for attempt in range(4):
                matched = _alternate_fit(image, matrix, compact)
                if matched or attempt == 3:
                    break
                points, targets = observed_rings(image, matrix, compact=compact)
                if len(points) < 150 or np.unique(targets).size < 3:
                    break
                adjustment = _fit(points, targets)
                if adjustment is None:
                    break
                matrix = adjustment @ matrix
            if not matched:
                continue
            fits.append((matrix, compact))
            break
    return fits


def _separation(a, b):
    origin = a @ np.linalg.inv(b)[:, 2]
    return np.inf if abs(origin[2]) < 1e-8 else np.linalg.norm(origin[:2] / origin[2])


def vertical_strip(fits):
    # Reject competing centres and incomplete strips. Calibrate each print
    # independently: real sheet spacing need not match the app's drawing.
    unique = []
    for h, kind in fits:
        if kind != 100:
            return None
        if all(_separation(u, h) > .05 for u in unique):
            unique.append(h)
    if len(unique) != 3:
        return None
    centres = [np.linalg.inv(h)[:, 2] for h in unique]
    centres = np.array([p[:2] / p[2] for p in centres])
    order = np.argsort(centres[:, 1])
    top, mid, bottom = (unique[i] for i in order)
    a, b = np.diff(centres[order], axis=0)
    if (min(a[1], b[1]) <= max(abs(a[0]), abs(b[0])) or
            a @ b < .97 * np.linalg.norm(a) * np.linalg.norm(b)):
        return None
    for u, v in ((top, mid), (mid, bottom)):
        if not all(.85 <= d <= 1.65 for d in (_separation(u, v), _separation(v, u))):
            return None
    return [top, mid, bottom]


def register_reduced(image, outer, vertical=False):
    fits = _alternate_fits(image, (outer,))
    if vertical:
        return vertical_strip(fits)
    h, _ = _single_fit(image, fits)
    return [h] if h is not None else None


def register_layout(image):
    # Unlabelled photos have no training settings. Identify print geometry
    # only. Do not guess X, the physical diameter or an inner-ten rule.
    fits = _alternate_fits(image, (False, 100, 120))
    strip = vertical_strip(fits)
    if strip:
        return strip, 100
    h, outer = _single_fit(image, fits)
    return ([h] if h is not None else None), outer


def register_alternate(image):
    return _single_fit(image, _alternate_fits(image, (False, True)))


def _single_fit(image, fits):
    if not fits:
        return None, False
    # Vertical strips can show the edge of a neighbouring spot. Ignore it
    # only if its gold is clipped and another entire spot is visible.
    if (len(fits) > 1 and all(spot for _, spot in fits)
            and any(_visible(image, h, print_radii(spot)[-1]/200) for h, spot in fits)):
        fits = [(h, spot) for h, spot in fits if _visible(image, h, .2)]
    previous, spot = fits[0]
    for matrix, compact in fits[1:]:
        origin = previous @ np.linalg.inv(matrix)[:, 2]
        if (spot != compact or abs(origin[2]) < 1e-8 or
                np.linalg.norm(origin[:2] / origin[2]) > .05):
            return None, False
    return previous, spot
