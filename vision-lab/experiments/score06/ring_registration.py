"""Fit the four colour transitions of a five-colour printed face in one photo."""

import cv2 as cv
import numpy as np

from geometry import check_rings, observed_rings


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
    for i, radius in enumerate((.2, .4, .5) if compact else (.2, .4, .6, .8)):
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
    return (audit['coverage'] >= 0.3 and audit['medianMM'] <= 2 and audit['p95MM'] <= 7
            and sum(ring['coverage'] >= 0.2 for ring in audit['details']) >= 3)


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


def register_outer_rings(image, *, prefer_complete=False):
    """Last resort when both conventional fits fail. Reject competing centres."""
    fits = []
    for initial in _outer_frames(image):
        matrix = _validated_fit(image, initial)
        if matrix is not None:
            fits.append(matrix)
    if not fits:
        return None
    if prefer_complete and len(fits) > 1:
        # A neighbouring sheet can be clipped through its very centre. Only
        # disregard it if another face has its entire blue disk in view.
        directions = np.arange(32) * np.pi / 16
        circle = np.stack((np.cos(directions), np.sin(directions)), axis=1)

        def visible(h, radius):
            pts = cv.perspectiveTransform((circle * radius)[None], np.linalg.inv(h))[0]
            return (pts >= 0).all() and (pts < image.shape[1::-1]).all()

        if any(visible(h, .6) for h in fits):
            fits = [h for h in fits if visible(h, .1)]
    best = fits[0]
    for matrix in fits[1:]:
        # Two different faces can appear in the same photograph.
        mapped = best @ np.linalg.inv(matrix)[:, 2]
        if abs(mapped[2]) < 1e-8 or np.linalg.norm(mapped[:2] / mapped[2]) > 0.05:
            return None
    return best


def register_alternate(image):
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
        for compact in (False, True):
            points, targets = _transitions(small, initial, compact=compact)
            if len(points) < 155 or np.unique(targets).size < 3:
                continue
            transform = _fit(points, targets)
            if transform is None:
                continue
            matrix = transform @ initial @ resize
            # The first pass finds broad HSV transitions. Recover the actual
            # edges between each pair of colour plateaus on the source pixels.
            for _ in range(3):
                if compact:
                    audit = check_rings(image, matrix, compact=True)
                    if (audit['coverage'] >= .50 and min(r['coverage'] for r in audit['details']) >= .20
                            and audit['medianMM'] <= 2 and audit['p95MM'] <= 5):
                        break
                elif matches_rings(image, matrix):
                    break
                points, targets = observed_rings(image, matrix, compact=compact)
                if len(points) < 150 or np.unique(targets).size < 3:
                    break
                adjustment = _fit(points, targets)
                if adjustment is None:
                    break
                matrix = adjustment @ matrix
            if compact:
                audit = check_rings(image, matrix, compact=True)
                if (audit['coverage'] < .50 or min(r['coverage'] for r in audit['details']) < .20
                        or audit['medianMM'] > 2 or audit['p95MM'] > 5):
                    continue
            elif not matches_rings(image, matrix):
                continue
            if fits:
                previous, spot = fits[0]
                origin = previous @ np.linalg.inv(matrix)[:, 2]
                if (spot != compact or abs(origin[2]) < 1e-8 or
                        np.linalg.norm(origin[:2] / origin[2]) > .05):
                    return None, False
            fits.append((matrix, compact))
            break
    return fits[0] if fits else (None, False)
