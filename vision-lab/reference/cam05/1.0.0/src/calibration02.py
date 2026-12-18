"""Fit the nominal five-color face to independently observed boundary arcs."""

import cv2 as cv
import numpy as np

from core import original_to_work, work_to_original
from vision import UNIT, ellipse_matrix, manual_target, transform

RADII = np.array([.2, .4, .6, .8])
SECTORS = 24
MIN_AXIS = 58  # Working pixels per unit (full target radius).
MAX_TILT = .18  # Maximum change in perspective denominator at the outer edge.
MIN_AXIS_RATIO = .58


def selection_rectangle(selection, original, work):
    if selection is None:
        return (0, 0, *work)
    if not isinstance(selection, dict) or set(selection) != {"roi_original_px"}:
        raise ValueError("Selection requires roi_original_px")
    points = selection["roi_original_px"]
    if (not isinstance(points, list) or len(points) != 2 or
            any(not isinstance(p, list) or len(p) != 2 or
                any(type(v) not in (int, float) or not 0 <= v < size
                    for v, size in zip(p, original)) for p in points) or
            any(b - a < 2 for a, b in zip(*points))):
        raise ValueError("Selection must be an ordered rectangle within the original frame")
    a, b = [original_to_work(p, original, work) for p in points]
    return (*np.maximum(np.floor(a).astype(int), 0), *np.minimum(np.ceil(b).astype(int) + 1, work))


def color_masks(image):
    # Light blur and close apply only to calibration. The shaft pass uses the unfiltered working image.
    h, s, v = cv.split(cv.cvtColor(cv.GaussianBlur(image, (3, 3), .6), cv.COLOR_BGR2HSV))
    dark, light = np.percentile(v, [12, 88])
    black = np.clip(dark + .32 * (light - dark), 80, 135)
    white = np.clip(dark + .68 * (light - dark), 113, 188)
    colored = (s >= 47) & (v >= max(39, .32 * dark))
    masks = [
        colored & (h >= 15) & (h <= 48),
        colored & ((h <= 12) | (h >= 165)),
        colored & (h >= 75) & (h <= 137),
        (v < black) & ((s <= 117) | (v < .56 * black)),
        (s <= 72) & (v > white),
    ]
    kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, (5, 5))
    return [cv.morphologyEx(mask.astype(np.uint8), cv.MORPH_CLOSE, kernel) for mask in masks]


def transitions(masks):
    """Collect pixel centers close to both colors, including across printed ink."""
    distances = [cv.distanceTransform(1 - m, cv.DIST_L2, cv.DIST_MASK_3) for m in masks]
    boundaries = []
    for inside, outside in zip(distances, distances[1:]):
        paired = (np.maximum(inside, outside) <= 6) & (np.abs(inside - outside) <= 1.05)
        paired &= (inside + outside > 0)  # Ignore pixels claimed by both masks.
        boundaries.append(paired.astype(np.uint8))
    return boundaries


def as_points(mask):
    points = cv.findNonZero(mask)
    return points.reshape(-1, 2).astype(np.float64) if points is not None else np.empty((0, 2))


def seed_models(masks, boundaries, offset, shape):
    """Seed from color contours and connected open arcs. Every seed is tested against all rings."""
    seeds = []
    kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, (9, 9))
    for i, (radius, boundary) in enumerate(zip(RADII, boundaries)):
        bands = cv.dilate(boundary, kernel)
        nlabels, labels, stats, _ = cv.connectedComponentsWithStats(bands)
        samples = []
        for label in sorted(range(1, nlabels), key=lambda k: -stats[k, cv.CC_STAT_AREA])[:8]:
            x, y, w, h, area = stats[label]
            if area < 90:
                continue
            tile = np.s_[y:y+h, x:x+w]
            points = as_points((boundary[tile] & (labels[tile] == label)).astype(np.uint8)) + [x, y]
            samples.append(points)
        contours, _ = cv.findContours(masks[i], cv.RETR_LIST, cv.CHAIN_APPROX_NONE)
        for contour in sorted(contours, key=cv.contourArea, reverse=True)[:6]:
            if cv.contourArea(contour) < 120:
                continue
            points = contour[:, 0]
            x, y = points.T
            # A clipped color region has straight edges along the frame or selection.
            off_edge = (x > 1) & (y > 1) & (x < boundary.shape[1] - 2) & (y < boundary.shape[0] - 2)
            samples.append(points[off_edge])
        for points in samples:
            if len(points) < 30:
                continue
            points = points[::max(1, len(points) // 500)] + offset
            try:
                ellipse = cv.fitEllipseAMS(points.astype(np.float32))
            except cv.error:
                continue
            center, sizes, _ = ellipse
            major, minor = max(sizes) / (2 * radius), min(sizes) / (2 * radius)
            if (not np.isfinite(np.r_[center, sizes, ellipse[2]]).all() or
                    minor < MIN_AXIS * .72 or major > max(shape) * 1.65 or minor / major < .40 or
                    not np.all((np.asarray(center) >= 0) & (np.asarray(center) < shape))):
                continue
            affine = ellipse_matrix(ellipse)[:2, :2] * radius
            # Symmetric ellipse square root keeps near-frontal axes aligned with the image.
            values, vectors = np.linalg.eigh(affine.T @ affine)
            affine = (vectors * np.sqrt(values)) @ vectors.T
            matrix = np.vstack((np.column_stack((affine, -affine @ center)), [0, 0, 1]))
            seeds.append(matrix)
    return seeds


def sector_indices(normalized):
    theta = np.arctan2(normalized[:, 1], normalized[:, 0])
    return np.floor((theta + np.pi) * (SECTORS / (2 * np.pi))).astype(int) % SECTORS


def gather(matrix, boundaries, tolerance):
    """Select and cap samples per sector so dense arcs cannot overrule separated ones."""
    selected = []
    for radius, points in zip(RADII, boundaries):
        if not len(points):
            selected.append([])
            continue
        mapped = transform(matrix, points)
        errors = np.abs(np.linalg.norm(mapped, axis=1) - radius)
        good = errors <= tolerance
        indices = np.flatnonzero(good)
        groups = sector_indices(mapped[good])
        ring = []
        for sector in np.flatnonzero(np.bincount(groups, minlength=SECTORS) >= 4):
            sample = indices[groups == sector]
            # Require arc length within the sector, not a few adjacent hole pixels.
            arc = mapped[sample]
            if np.linalg.norm(np.ptp(arc, axis=0)) < radius * .065:
                continue
            ring.append((int(sector), points[sample[np.linspace(0, len(sample) - 1, min(len(sample), 12), dtype=int)]]))
        selected.append(ring)
    return selected


def parameters_matrix(p):
    a, b, d, x, y, g, h = p
    return np.array([[a, b, x], [b, d, y], [g, h, 1]])


def fit(seed, boundaries):
    """Deterministic re-selection and robust least squares on seven projective parameters."""
    params = np.array([1., 0, 1, 0, 0, 0, 0])
    for tolerance in (.074, .055, .040, .028, .023):
        groups = gather(parameters_matrix(params) @ seed, boundaries, tolerance)
        usable = [(radius, points) for radius, ring in zip(RADII, groups) if len(ring) >= 3 for _, points in ring]
        if len(usable) < 10:
            break
        pixels = np.concatenate([points for _, points in usable])
        targets = np.concatenate([np.full(len(points), radius) for radius, points in usable])
        weights = np.concatenate([np.full(len(points), 1 / np.sqrt(len(points))) for _, points in usable])
        xy = transform(seed, pixels)
        x, y = xy.T
        for _ in range(3):
            denom = 1 + xy @ params[5:]
            if min(denom) < .45:
                return None
            mapped = transform(parameters_matrix(params), xy)
            length = np.maximum(1e-8, np.linalg.norm(mapped, axis=1))
            errors = length - targets
            u, v = (mapped / (length * denom)[:, None]).T
            jacobian = np.column_stack((u*x, u*y + v*x, v*y, u, v, -length*x/denom, -length*y/denom))
            robust = weights * np.sqrt(np.minimum(1, .011 / np.maximum(np.abs(errors), 1e-8)))
            step, _, rank, _ = np.linalg.lstsq(jacobian * robust[:, None], -errors * robust, rcond=1e-5)
            if rank < 7 or not np.isfinite(step).all() or np.linalg.norm(step) > .40:
                return None
            params += step
    matrix = parameters_matrix(params) @ seed
    return matrix if abs(np.linalg.det(matrix)) > 1e-12 else None


def inspect(matrix, boundaries, masks, offset, original, work, manual=False, include_arcs=True):
    inverse = np.linalg.inv(matrix)
    if abs(inverse[2, 2]) < 1e-10:
        return None
    inverse /= inverse[2, 2]
    tilt = float(np.linalg.norm(inverse[2, :2]))
    if tilt >= .65:
        return None
    center = inverse[:2, 2]
    linear = inverse[:2, :2] - np.outer(center, inverse[2, :2])
    axes = np.linalg.svd(linear, compute_uv=False)
    if axes[-1] < MIN_AXIS * .85 or axes[0] > max(work) * 1.65:
        return None
    tolerance = float(np.clip(2.6 / axes[-1], .016, .034))
    rings = gather(matrix, boundaries, tolerance)
    visible = np.zeros(SECTORS, dtype=bool)
    all_sectors = set()
    diagnostics = []
    radial_errors = []
    color_support = []
    for i, (radius, ring) in enumerate(zip(RADII, rings)):
        # Check the color order at the same angles using a band on either side.
        in_mask, out_mask = masks[i:i+2]
        height, width = in_mask.shape
        angles = (np.arange(SECTORS * 6) + .5) * (2 * np.pi / (SECTORS * 6)) - np.pi
        unit = np.column_stack((np.cos(angles), np.sin(angles)))
        probe = [np.rint(transform(inverse, unit * (radius + delta)) - offset).astype(int)
                 for delta in (-.047, .047)]
        valid = np.logical_and.reduce([((p >= 0) & (p < [width, height])).all(axis=1) for p in probe])
        order = np.zeros(len(valid), bool)
        order[valid] = in_mask[tuple(probe[0][valid, ::-1].T)] & out_mask[tuple(probe[1][valid, ::-1].T)]
        sector_order = order.reshape(SECTORS, -1).sum(axis=1) >= 2
        nearby = valid.reshape(SECTORS, -1).any(axis=1)
        color_support.append(round(float(order.sum() / max(1, valid.sum())), 3))
        ring = [(sector, points) for sector, points in ring if sector_order[sector]]
        sectors = [sector for sector, _ in ring]
        # Each supported boundary needs separated directions and the union must wrap around the face.
        supported = len(sectors) >= 6 and angular_gap(sectors) <= 18
        if supported:
            visible[sectors] = True
            all_sectors.update(sectors)
            radial_errors.extend(abs(np.linalg.norm(transform(matrix, np.concatenate(
                [points for _, points in ring])), axis=1) - radius))
        diagnostics.append({
            "radius": float(radius), "supported": supported, "sectors": sectors,
            "sectors_visible": int(nearby.sum()), "sector_count": SECTORS,
            "points_original_px": [work_to_original(point, original, work)
                                   for _, points in ring for point in points[::2]] if include_arcs else [],
        })
    count = sum(ring["supported"] for ring in diagnostics)
    disagreement = float(np.quantile(radial_errors, .9)) if radial_errors else None
    axis_ratio = float(axes[-1] / axes[0])
    reason = None
    if count < 3 or not diagnostics[-1]["supported"]:
        reason = "insufficient_color_boundaries"
    elif len(all_sectors) < 14 or angular_gap(all_sectors) > 10:
        reason = "insufficient_arc_coverage"
    elif not manual and (tilt > MAX_TILT or axis_ratio < MIN_AXIS_RATIO):
        reason = "severe_projective_geometry"
    elif disagreement > .028:
        reason = "inconsistent_arc_fit"
    return {
        "reason": reason, "rings": diagnostics, "supported_sectors": int(visible.sum()),
        "supported_boundaries": count, "max_sector_gap": angular_gap(all_sectors),
        "axis_ratio": axis_ratio, "perspective_denominator_delta": tilt,
        "radial_disagreement_normalized": disagreement, "color_support": color_support,
        "center_original_px": work_to_original(center, original, work),
    }


def angular_gap(sectors):
    if not sectors:
        return SECTORS
    ordered = sorted(sectors)
    return int(np.diff(ordered + [ordered[0] + SECTORS]).max())


def strength(details):
    return (sum(len(ring["sectors"]) for ring in details["rings"] if ring["supported"]) +
            details["supported_sectors"] * .6)


def same_face(first, second, center_tolerance=.16, scale_tolerance=.18):
    # Center distance alone can hide a competing scale on the same patch.
    both = transform(first @ np.linalg.inv(second), [[0, 0], *UNIT[::24]])
    return (np.linalg.norm(both[0]) < center_tolerance and
            np.max(np.abs(np.linalg.norm(both[1:], axis=1) - 1)) < scale_tolerance)


def calibrate(image, marker, original, selection):
    work = image.shape[1::-1]
    x, y, right, bottom = selection_rectangle(selection, original, work)
    offset = np.array([x, y])
    region = image[y:bottom, x:right]
    masks = color_masks(region)
    maps = transitions(masks)
    # Bound work on highly textured input. The ordered pixel stride is deterministic.
    boundaries = [points[::max(1, (len(points) + 8499) // 8500)] + offset
                  for points in map(as_points, maps)]
    diagnostics = {"selection": selection, "boundary_model": "adjacent_colors", "hypotheses": []}

    def checked(matrix, manual=False, arcs=True):
        return inspect(matrix, boundaries, masks, offset, original, work, manual, arcs)

    def reject(reason):
        return None, {"status": "rejected", "reason": reason, "diagnostics": diagnostics}

    if marker is not None:
        def verify(matrix, _):
            details = checked(matrix, manual=True)
            diagnostics["hypotheses"] = [details] if details is not None else []
            if details is None:
                return None, "severe_projective_geometry"
            return details["color_support"], details["reason"]

        chosen, reason = manual_target(marker, original, work, masks, evidence=verify)
        if chosen is None:
            return reject(reason)
        matrix, data = chosen
    else:
        seeds = []
        for seed in seed_models(masks, maps, offset, work):
            groups = gather(seed, boundaries, .079)
            votes = sorted((len(ring) for ring in groups), reverse=True)
            if votes[1] >= 5 and votes[2] >= 3:
                seeds.append((sum(votes), seed))
        fitted = []
        tried = []
        for _, seed in sorted(seeds, key=lambda item: -item[0]):
            if any(same_face(previous, seed, .032, .05) for previous in tried):
                continue
            if len(tried) >= 16:
                break
            tried.append(seed)
            matrix = fit(seed, boundaries)
            if matrix is None:
                continue
            details = checked(matrix, arcs=False)
            if details is not None:
                fitted.append((matrix, details))
        fitted.sort(key=lambda item: (item[1]["reason"] is not None, -strength(item[1]),
                                      item[1]["radial_disagreement_normalized"] or 0))
        distinct = []
        for matrix, details in fitted:
            if all(not same_face(existing, matrix) for existing, _ in distinct):
                distinct.append((matrix, details))
        diagnostics["hypotheses"] = [checked(matrix) for matrix, _ in distinct[:4]]
        if not distinct:
            return reject("no_supported_arc_model")
        matrix, details = distinct[0]
        if details["reason"] is not None:
            return reject(details["reason"])
        if any(other["reason"] is None and strength(other) >= .78 * strength(details)
               for _, other in distinct[1:]):
            return reject("multiple_supported_targets")
        residual = details["radial_disagreement_normalized"]
        # This is a review band from observed disagreement and a pixel floor, not a probability.
        data = {
            "method": "common_projective_color_arcs", "quality": "supported_arc_geometry",
            "scoring_eligible": True, "axis_ratio": details["axis_ratio"],
            "radial_disagreement_normalized": residual,
            "reprojection_rms_px": None, "uncertainty_normalized": max(.025, residual * 2),
            "color_support": details["color_support"],
            "observed_color_boundary_radii": [r["radius"] for r in details["rings"] if r["supported"]],
        }
    return matrix, data | {"status": "calibrated", "diagnostics": diagnostics}
