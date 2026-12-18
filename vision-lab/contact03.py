"""Bounded image-plane occlusions and paper-plane scoring for CAM-03."""

from math import hypot, isfinite

from core import project, score


def strip_interval(origin, direction, ends, half_width):
    """Signed distances on a unit ray inside a finite observed shaft strip."""
    ax, ay = ends[0]
    bx, by = ends[1]
    length = hypot(bx - ax, by - ay)
    if length <= 0 or half_width <= 0:
        return None
    ux, uy = (bx - ax) / length, (by - ay) / length
    x, y = origin[0] - ax, origin[1] - ay
    dx, dy = direction
    lo, hi = float("-inf"), float("inf")
    for at, delta, low, high in ((x*ux + y*uy, dx*ux + dy*uy, 0, length),
                                 (-x*uy + y*ux, -dx*uy + dy*ux, -half_width, half_width)):
        if abs(delta) < 1e-10:
            if not low <= at <= high:
                return None
            continue
        first, last = sorted(((low - at) / delta, (high - at) / delta))
        lo, hi = max(lo, first), min(hi, last)
    return (lo, hi) if lo < hi and isfinite(lo) and isfinite(hi) else None


def overlap_at_disappearance(intervals, pixel_margin):
    """Follow only the union of observed occluders at the visible break."""
    merged = []
    for lo, hi in sorted(intervals):
        if merged and lo <= merged[-1][1] + 1:
            merged[-1][1] = max(merged[-1][1], hi)
        else:
            merged.append([lo, hi])
    return next(((lo, hi) for lo, hi in merged if lo <= pixel_margin and hi >= 1), None)


def plane_corridor(matrix, corners):
    # A finite convex image corridor maps to a convex paper-plane corridor if it
    # stays on one side of the homography's horizon.
    a, b, c = matrix[2]
    denominators = [a*x + b*y + c for x, y in corners]
    if not (all(w > 1e-9 for w in denominators) or all(w < -1e-9 for w in denominators)):
        return None
    mapped = [project(matrix, p) for p in corners]
    return mapped if all(isfinite(x) and isfinite(y) for x, y in mapped) else None


def score_range(points, shaft_mm, uncertainty):
    """Exact radial extrema of a convex corridor, padded by geometric uncertainty."""
    if not points or uncertainty is None or not isfinite(uncertainty) or uncertainty < 0:
        return {"status": "unknown", "reason": "insufficient_scoring_geometry"}
    near = far = hypot(*points[0])
    if len(points) > 1:
        nearest_edges, sides = [], []
        for (x, y), (nx, ny) in zip(points, points[1:] + points[:1]):
            dx, dy = nx - x, ny - y
            squared = dx*dx + dy*dy
            if squared:
                t = max(0, min(1, -(x*dx + y*dy) / squared))
                nearest_edges.append(hypot(x + t*dx, y + t*dy))
                sides.append(x*dy - y*dx)
        if nearest_edges:
            inside = len(points) >= 3 and (min(sides) >= 0 or max(sides) <= 0)
            near = 0 if inside else min(nearest_edges)
        far = max(hypot(*p) for p in points)
    best = score((max(0, near - uncertainty), 0), shaft_mm)["points"]
    worst = score((far + uncertainty, 0), shaft_mm)["points"]
    return {"status": "bounded", "min": worst, "max": best, "possible_scores": list(range(worst, best + 1))}


def series_range(candidates):
    ranges = [c["predicted_score_range"] for c in candidates if c["predicted_score_range"]["status"] == "bounded"]
    unknown = len(candidates) - len(ranges)
    complete = bool(ranges) and not unknown
    return {"status": "bounded" if complete else "unknown", "bounded_tracks": len(ranges), "unknown_tracks": unknown,
            "min": sum(r["min"] for r in ranges) if complete else None,
            "max": sum(r["max"] for r in ranges) if complete else None}


def registered_view(result, name, capture_hash, checks_image, checks_target, checking_uncertainty):
    """Validate independent, labeled coplanar checks in a shared paper coordinate system."""
    import numpy as np

    frame, calibration = result["frame"], result["calibration"]
    view = {"view_id": name, "frame_id": frame["id"], "capture_sha256": capture_hash,
            "frame_kind": frame["kind"], "frame_index": frame["index"],
            "timestamp_s": frame.get("nominal_timestamp_s"), "calibration_status": "rejected",
            "calibration_reason": "independent_registration_failed", "observations": []}
    marker = calibration.get("manual_marker")
    if result["algorithm"] not in ("cam05", "cam06", "cam10") or calibration["status"] != "calibrated" or marker is None:
        return view
    image = np.asarray(checks_image, dtype=float)
    target = np.asarray(checks_target, dtype=float)
    if (image.shape != target.shape or target.ndim != 2 or target.shape[1] != 2 or not 3 <= len(target) <= 8
            or not np.isfinite(image).all() or not np.isfinite(target).all()
            or np.any(image < 0) or np.any(image > np.asarray(frame["original_size"]) - 1)
            or np.abs(target).max() > 2
            or not isfinite(checking_uncertainty) or not .001 <= checking_uncertainty <= .03):
        return view
    # The checks must cover a two-dimensional region and remain independent of fitted points.
    if (np.linalg.svd(target - target.mean(axis=0), compute_uv=False)[-1] < .16
            or np.linalg.norm(image[:, None] - np.asarray(marker["image_original_px"]), axis=2).min() < 5
            or np.linalg.norm(target[:, None] - np.asarray(marker["target_normalized"]), axis=2).min() < .045):
        return view
    mapped = plane_corridor(calibration["original_to_normalized"], image.tolist())
    if mapped is None:
        return view
    error = float(np.linalg.norm(mapped - target, axis=1).max())
    if error > .035:
        return view | {"calibration_check_max_error_normalized": error}
    uncertainty = max(.01, 2 * error + checking_uncertainty)
    if uncertainty > .060:
        return view | {"calibration_check_max_error_normalized": error}
    observations = []
    for index, candidate in enumerate(result["candidates"], 1):
        if result["algorithm"] == "cam10":
            ends = [point["original_px"] for point in candidate["shaft_ends"]]
            line = None
            if (candidate["status"] != "ambiguous_axis" and
                    not result.get("shaft_diagnostics", {}).get("proposal_limit_reached")):
                line = paper_line(calibration["original_to_normalized"], ends,
                                  candidate["shaft_diagnostics"]["fit_error_original_px"], uncertainty)
            observations.append({"track": index, "shaft_ends_original_px": ends,
                                 "status": "line_observed" if line else "line_unresolved",
                                 **(line or {})})
            continue
        localized = candidate.get("contact_localization")
        item = {"track": index, "status": "unlocalized", "entry_original_px": None}
        if localized is not None and candidate["entry"] is not None:
            plane = np.asarray(localized["bounds_normalized"])
            item |= {"status": "unmatched", "entry_original_px": candidate["entry"]["original_px"],
                     "bounds_original_px": localized["bounds_original_px"],
                     "bounds_normalized": [list(plane.min(axis=0) - uncertainty),
                                           list(plane.max(axis=0) + uncertainty)],
                     "tail_chroma": candidate["identity_evidence"]["tail_chroma"]}
        observations.append(item)
    return view | {"calibration_status": "registered", "calibration_reason": None,
                   "calibration_check_max_error_normalized": error,
                   "calibration_padding_normalized": uncertainty, "observations": observations}


def reconcile_views(series, views, shaft_mm, synthetic=False, algorithm="cam05", *, independent_viewpoints=False):
    """Conservatively intersect compatible contact bounds after independent registration."""
    from itertools import combinations

    if not isinstance(series, str) or not series.strip() or len(series) > 160 or not 2 <= len(views) <= 6:
        raise ValueError("Provide a physical series ID and two to six views")
    if len({view["view_id"] for view in views}) != len(views):
        raise ValueError("View IDs must be unique")
    if len({view["capture_sha256"] for view in views}) != len(views):
        raise ValueError("Views must contain distinct decoded images")
    if algorithm == "cam10" and independent_viewpoints is not True:
        raise ValueError("CAM10 requires verified independent camera viewpoints")
    views = [view | {"observations": [dict(item) for item in view["observations"]]} for view in views]
    report = {"schema_version": 1, "algorithm": algorithm, "physical_series_id": series,
              "data_kind": "synthetic" if synthetic else "local_unverified",
              "status": "insufficient_registered_views", "views": views, "contacts": []}
    if sum(view["calibration_status"] == "registered" for view in views) < 2:
        return report
    if algorithm == "cam10":
        return report | triangulate_lines(views, shaft_mm)
    report["status"] = "no_compatible_contacts"

    records = [(view, item) for view in views for item in view["observations"] if item["status"] == "unmatched"]
    neighbors = [set() for _ in records]
    for (i, (a, first)), (j, (b, second)) in combinations(enumerate(records), 2):
        if a["view_id"] == b["view_id"]:
            continue
        lo, hi = intersect_bounds([first, second])
        if not all(x <= y for x, y in zip(lo, hi)):
            continue
        # A nearby candidate with ambiguous colour must also be considered when
        # rejecting a non-unique match, even if it cannot support a pair itself.
        colors = first["tail_chroma"], second["tail_chroma"]
        if chroma_similarity(*colors) >= .53 or None in colors:
            neighbors[i].add(j)
            neighbors[j].add(i)

    pending = set(range(len(records)))
    while pending:
        start = min(pending)
        pending.remove(start)
        if not neighbors[start]:
            continue
        group, frontier = {start}, [start]
        while frontier:
            adjacent = neighbors[frontier.pop()] & pending
            pending.difference_update(adjacent)
            group.update(adjacent)
            frontier.extend(adjacent)
        items = [records[i] for i in sorted(group)]
        lo, hi = intersect_bounds([item for _, item in items])
        mutually_supported = (len({view["view_id"] for view, _ in items}) == len(items) and
                              all(group - {i} == neighbors[i] for i in group) and
                              all(x < y for x, y in zip(lo, hi)))
        if not mutually_supported:
            for _, item in items:
                item["status"] = "ambiguous_identity"
            continue
        if any(chroma_similarity(a["tail_chroma"], b["tail_chroma"]) < .72
               for (_, a), (_, b) in combinations(items, 2)):
            for _, item in items:
                item["status"] = "insufficient_appearance"
            continue
        for _, item in items:
            item["status"] = "compatible"
        region = [lo, [hi[0], lo[1]], hi, [lo[0], hi[1]]]
        report["contacts"].append({
            "status": "unverified_compatible_region", "bounds_normalized": region,
            "predicted_score_range": score_range(region, shaft_mm, 0.),
            "observations": [{"view_id": view["view_id"], "frame_id": view["frame_id"],
                              "track": item["track"], "bounds_original_px": item["bounds_original_px"]}
                             for view, item in items],
        })
    if report["contacts"]:
        report["status"] = "compatible_contact_regions"
    return report


def paper_line(matrix, ends, error_px, registration_error):
    """Transfer a measured image line using H^-T and bound its coefficient error."""
    from itertools import product

    import numpy as np

    h = np.asarray(matrix, dtype=float)
    points = np.column_stack((ends, [1., 1.]))
    delta = points[1, :2] - points[0, :2]
    length = np.linalg.norm(delta)
    if not (isfinite(length) and isfinite(error_px) and 0 < error_px <= length / 12
            and isfinite(registration_error) and 0 <= registration_error <= .060):
        return None
    if not np.isfinite(h).all() or np.linalg.cond(h) > 1e7:
        return None
    inverse_transpose = np.linalg.inv(h).T

    center = inverse_transpose @ np.cross(*points)
    normal_length = np.linalg.norm(center[:2])
    if normal_length <= 1e-10:
        return None
    line = center / normal_length
    normal = np.r_[[-delta[1], delta[0]], 0.] * (error_px / length)
    padding = []
    for a, b in product((-1, 1), repeat=2):
        variant = inverse_transpose @ np.cross(*(points + np.array([a * normal, b * normal])))
        length = np.linalg.norm(variant[:2])
        if length <= 1e-10 or variant[:2] @ line[:2] < .97 * length:
            return None
        difference = (variant - center) / normal_length
        # The unnormalized line is affine in the two transverse shifts, so
        # the four corner perturbations bound residual at the true contact.
        padding.append(1.02 * np.linalg.norm(difference[:2]) + abs(difference[2]))
    half_width = registration_error + max(padding)
    if not 0 < half_width <= .08:
        return None
    return {"line_normalized": line.tolist(), "band_half_width_normalized": float(half_width)}


def clip_line_bands(lines, widths):
    """Intersect half planes to bound a contact under the line error model."""
    import numpy as np

    region = [np.array(p) for p in ((-1.02, -1.02), (1.02, -1.02), (1.02, 1.02), (-1.02, 1.02))]
    for line, width in zip(lines, widths):
        for boundary in (line, -line):
            output = []
            if not region:
                return []
            for a, b in zip(region, region[1:] + region[:1]):
                da, db = a @ boundary[:2] + boundary[2] - width, b @ boundary[:2] + boundary[2] - width
                if (da <= 0) != (db <= 0):
                    output.append(a + da / (da - db) * (b - a))
                if db <= 0:
                    output.append(b)
            region = output
    return region


def line_assignment(hypotheses):
    """Find a one-to-one global assignment and withhold near-tied associations."""
    from collections import defaultdict
    from functools import lru_cache

    by_observation = defaultdict(list)
    masks = []
    for i, hypothesis in enumerate(hypotheses):
        mask = 0
        for observation in hypothesis["observations"]:
            bit = 1 << observation
            by_observation[bit].append(i)
            mask |= bit
        masks.append(mask)
    calls = 0

    @lru_cache(maxsize=32_000)
    def best(available, forbidden):
        nonlocal calls
        calls += 1
        if calls > 32_000:
            raise OverflowError
        if not available:
            return (0, 0, 0.), ()
        pivot = available & -available
        value, chosen = best(available ^ pivot, forbidden)
        for index in by_observation[pivot]:
            mask = masks[index]
            if index == forbidden or mask & available != mask:
                continue
            rest, others = best(available ^ mask, forbidden)
            count = mask.bit_count()
            candidate = (rest[0] + count, rest[1] + count * (count - 1),
                         rest[2] - hypotheses[index]["fit_cost"])
            if candidate > value:
                value, chosen = candidate, (*others, index)
        return value, chosen

    available = sum(by_observation)
    try:
        optimum, chosen = best(available, -1)
        unique = []
        for index in chosen:
            alternative, _ = best(available, index)
            if alternative[:2] != optimum[:2] or optimum[2] - alternative[2] > .55:
                unique.append(index)
    except OverflowError:
        return [], None
    return unique, len(chosen) - len(unique)


def triangulate_lines(views, shaft_mm):
    """Intersect supported, independently measured paper lines conservatively."""
    from itertools import combinations, product
    from time import perf_counter

    import numpy as np

    started = perf_counter()
    registered = [view for view in views if view["calibration_status"] == "registered"]
    records, groups = [], []
    for view in registered:
        group = []
        for item in view["observations"]:
            if item["status"] == "line_observed":
                group.append(len(records))
                records.append((view["view_id"], item))
        groups.append(group)
    result = {"contacts": [], "line_geometry": {
        "usable_observations_by_view": dict(zip((v["view_id"] for v in registered), map(len, groups))),
        "minimum_crossing_angle_deg": 10, "compatible_pair_count": 0, "hypotheses": [], "ambiguous_assignments": 0}}
    audit = result["line_geometry"]

    def finish(status):
        audit["timing_ms"] = round((perf_counter() - started) * 1000, 2)
        return result | {"status": status}

    if max(map(len, groups), default=0) > 12:
        return finish("line_observation_limit")
    if sum(bool(group) for group in groups) < 2:
        return finish("insufficient_line_observations")
    lines = np.array([item["line_normalized"] for _, item in records])
    widths = np.array([item["band_half_width_normalized"] for _, item in records])
    determinants = abs(lines[:, 0, None] * lines[:, 1] - lines[:, 1, None] * lines[:, 0])
    diverse = determinants >= np.sin(np.deg2rad(10))

    def pack(ids, point, region, fit_cost):
        return {"observations": ids, "position_normalized": point.tolist(),
                "bounds_normalized": [p.tolist() for p in region],
                "fit_cost": float(fit_cost)}

    def bounded_fit(ids):
        axes, band = lines[list(ids)], widths[list(ids)]
        point = np.linalg.lstsq(axes[:, :2] / band[:, None], -axes[:, 2] / band, rcond=None)[0]
        errors = abs(axes[:, :2] @ point + axes[:, 2]) / band
        if np.linalg.norm(point) > 1.02 or errors.max() > 1.:
            return None
        region = clip_line_bands(axes, band)
        if len(region) >= 3 and max(np.linalg.norm(p - point) for p in region) <= .11:
            return pack(ids, point, region, (errors ** 2).mean())
        return None

    pair_hypotheses, hypotheses = [], {}
    seen = set()
    for (a_index, a), (b_index, b) in combinations(enumerate(groups), 2):
        for i, j in product(a, b):
            if not diverse[i, j]:
                continue
            pair = lines[[i, j]]
            point = np.linalg.solve(pair[:, :2], -pair[:, 2])
            if np.linalg.norm(point) > 1.02:
                continue
            audit["compatible_pair_count"] += 1
            if len(registered) == 2:
                region = clip_line_bands(pair, widths[[i, j]])
                if len(region) >= 3 and max(np.linalg.norm(p - point) for p in region) <= .11:
                    pair_hypotheses.append(pack((i, j), point, region, 0.))
                continue
            residuals = abs(lines[:, :2] @ point + lines[:, 2])
            # A noisy pair intersection can move the seed away from a third
            # true line. Use its bounded region to screen attainable support.
            pair_region = clip_line_bands(pair, widths[[i, j]])
            if len(pair_region) < 3:
                continue
            pair_extent = np.asarray(pair_region) - point
            for record_index, group in enumerate(groups):
                if record_index in (a_index, b_index):
                    continue
                for k in group:
                    if not (diverse[i, k] and diverse[j, k]):
                        continue
                    if residuals[k] > widths[k] + np.max(abs(pair_extent @ lines[k, :2])):
                        continue
                    ids = tuple(sorted((i, j, k)))
                    if ids in seen:
                        continue
                    seen.add(ids)
                    if len(seen) > 4096:
                        return finish("line_hypothesis_limit")
                    hypothesis = bounded_fit(ids)
                    if hypothesis is not None:
                        hypotheses[ids] = hypothesis

    # Accept a further view if it supports a bounded solution from an
    # already diverse triple. A nearly parallel pair cannot seed a contact.
    by_view = {i: view for view, group in enumerate(groups) for i in group}
    for extent in range(4, len(registered) + 1):
        for previous in [ids for ids in hypotheses if len(ids) == extent - 1]:
            used = {by_view[i] for i in previous}
            support = hypotheses[previous]
            region = np.asarray(support["bounds_normalized"])
            for k in (i for group, records_in_view in enumerate(groups) if group not in used for i in records_in_view):
                if sum(diverse[k, i] for i in previous) < 2:
                    continue
                distances = region @ lines[k, :2] + lines[k, 2]
                if distances.min() > widths[k] or distances.max() < -widths[k]:
                    continue
                ids = tuple(sorted((*previous, k)))
                if ids in seen:
                    continue
                seen.add(ids)
                if len(seen) > 4096:
                    return finish("line_hypothesis_limit")
                hypothesis = bounded_fit(ids)
                if hypothesis is not None:
                    hypotheses[ids] = hypothesis

    def describe(hypothesis):
        return {**hypothesis, "observations": [
            {"view_id": records[i][0], "track": records[i][1]["track"]} for i in hypothesis["observations"]]}

    candidates = list(hypotheses.values())
    audit["hypothesis_count"] = len(candidates) + len(pair_hypotheses)
    audit["hypotheses"] = [describe(h) for h in (candidates or pair_hypotheses)[:64]]
    if len(registered) == 2 and pair_hypotheses:
        if list(map(len, groups)) != [1, 1]:
            return finish("ambiguous_two_view_association")
        result["contacts"] = [describe(pair_hypotheses[0]) | {"status": "provisional_two_view_geometry",
            "predicted_score_range": {"status": "unknown", "reason": "third_view_required"}}]
        return finish("provisional_two_view_geometry")
    unique, ambiguous = line_assignment(candidates)
    audit["ambiguous_assignments"] = ambiguous
    if ambiguous is None:
        return finish("line_assignment_limit")
    result["contacts"] = [
        describe(candidates[i]) | {"status": "unverified_triangulated_region",
                                   "predicted_score_range": score_range(candidates[i]["bounds_normalized"], shaft_mm, 0.)}
        for i in unique
    ]
    return finish("triangulated_regions" if unique else
                  "ambiguous_line_association" if ambiguous else "no_supported_line_intersections")


def chroma_similarity(first, second):
    if first is None or second is None:
        return 0.
    return sum((a * b) ** .5 for a, b in zip(first, second))


def intersect_bounds(observations):
    lows, highs = zip(*(item["bounds_normalized"] for item in observations))
    return list(map(max, zip(*lows))), list(map(min, zip(*highs)))


class ContactScan:
    """Accumulate automatically registered contact hypotheses within one physical series."""

    def __init__(self, series, shaft_mm, synthetic=False):
        if not isinstance(series, str) or not series.strip() or len(series) > 160:
            raise ValueError("Provide a physical series ID")
        score((0, 0), shaft_mm)
        self.series = series
        self.shaft_mm = shaft_mm
        self.synthetic = synthetic
        self.reference = None
        self.tracks = []
        self.recent_frames = []
        self.next_id = 1

    def prepare(self, image, result, *, capture=None):
        import cv2 as cv
        import numpy as np

        calibration = result["calibration"]
        uncertainty = calibration["uncertainty_normalized"]
        if (result["data_kind"] == "synthetic") != self.synthetic or result["shaft_diameter_mm"] != self.shaft_mm:
            raise ValueError("Scan frames must use the same source kind and shaft diameter")
        if not calibration["scoring_eligible"] or uncertainty is None or uncertainty > .060:
            return {"status": "weak_calibration", "refine": False}
        matrix = np.asarray(calibration["original_to_normalized"])
        raster = np.array([[176., 0, 208.], [0, 176., 208.], [0, 0, 1.]])
        from vision import work_fingerprint

        if capture is None:
            capture = work_fingerprint(image)
        gray = cv.cvtColor(image, cv.COLOR_BGR2GRAY)
        face = cv.warpPerspective(gray, raster @ matrix, (416, 416))
        y, x = np.ogrid[-208:208, -208:208]
        radius = np.hypot(x, y)
        off_ink = (radius < 169) & (abs((radius + 8.8) % 17.6 - 8.8) > 3.2)
        orb = cv.ORB_create(nfeatures=850, edgeThreshold=15, fastThreshold=12)
        points, descriptors = orb.detectAndCompute(face, off_ink.astype(np.uint8))
        if descriptors is None or len(points) < 14:
            return {"status": "insufficient_paper_texture", "refine": False}
        points = np.float32([p.pt for p in points])
        if self.reference is None:
            if cv.contourArea(cv.convexHull(points)) < 4200:
                return {"status": "insufficient_paper_texture", "refine": False}
            return {"status": "reference", "refine": True, "alignment": np.eye(3), "capture": capture,
                    "registration_error": 0., "features": (points, descriptors)}
        ref_points, ref_descriptors = self.reference
        matcher = cv.BFMatcher(cv.NORM_HAMMING)

        def good_matches(query, train):
            return {a.queryIdx: a.trainIdx for a, b in matcher.knnMatch(query, train, k=2)
                    if a.distance < .75 * b.distance and a.distance <= 63}

        forward = good_matches(descriptors, ref_descriptors)
        backward = good_matches(ref_descriptors, descriptors)
        pairs = [(a, b) for a, b in forward.items() if backward.get(b) == a]
        if len(pairs) < 10:
            return {"status": "paper_identity_unresolved", "refine": False, "matches": len(pairs)}
        first, second = np.asarray(pairs).T
        affine, mask = cv.estimateAffinePartial2D(points[first], ref_points[second], method=cv.RANSAC,
                                                ransacReprojThreshold=3., maxIters=1000)
        if affine is None:
            return {"status": "paper_alignment_unresolved", "refine": False}
        residual = np.linalg.norm(points[first] @ affine[:, :2].T + affine[:, 2] - ref_points[second], axis=1)
        accepted = mask[:, 0].astype(bool)
        landmarks = ref_points[second][accepted]
        if (len(landmarks) < 10 or accepted.mean() < .40 or
                np.linalg.svd(landmarks - landmarks.mean(axis=0), compute_uv=False)[-1] < 48 or
                cv.contourArea(cv.convexHull(landmarks)) < 4200):
            return {"status": "paper_alignment_unresolved", "refine": False, "matches": len(landmarks)}
        alignment = np.linalg.inv(raster) @ np.vstack((affine, [0, 0, 1])) @ raster
        if not .94 < np.linalg.norm(alignment[:2, 0]) < 1.06 or np.linalg.norm(alignment[:2, 2]) > .060:
            return {"status": "paper_alignment_disagrees_with_rings", "refine": False}
        error = float(np.quantile(residual[accepted], .9) / 176)
        return {"status": "registered", "refine": capture not in self.recent_frames, "capture": capture,
                "alignment": alignment, "registration_error": error, "matches": len(landmarks)}

    def update(self, result, registration):
        import numpy as np

        counts = {"new": 0, "stable": 0, "provisional": 0,
                  "ambiguous": result.get("contact_diagnostics", {}).get("withheld", 0)}
        frame_id = result["frame"]["id"]
        status = "frame_calibration_rejected" if registration is None else registration["status"]
        alignment = None if registration is None else registration.get("alignment")
        current_from_reference = None
        if alignment is not None:
            calibration = result["calibration"]
            matrix = alignment @ calibration["original_to_normalized"]
            current_from_reference = np.linalg.inv(matrix).tolist()
            if registration["capture"] in self.recent_frames:
                status = "duplicate_frame"
            else:
                if self.reference is None:
                    self.reference = registration["features"]
                self.recent_frames = [*self.recent_frames[-31:], registration["capture"]]
                observations = []
                for candidate in result["candidates"]:
                    if candidate["contact_evidence"]["ambiguous"]:
                        counts["ambiguous"] += 1
                        continue
                    bounds = np.asarray(candidate["contact_localization"]["bounds_normalized"])
                    bounds = np.array([project(alignment, point) for point in bounds])
                    error = calibration["uncertainty_normalized"] + registration["registration_error"]
                    point = project(matrix, candidate["entry"]["original_px"])
                    approach = np.subtract(project(matrix, candidate["shaft_ends"][0]["original_px"]), point)
                    approach /= np.linalg.norm(approach)
                    observations.append({
                        "bounds_normalized": [list(bounds.min(axis=0) - error), list(bounds.max(axis=0) + error)],
                        "position_normalized": point, "approach": approach.tolist(),
                        "frame_id": frame_id, "frame_index": result["frame"]["index"],
                        "timestamp_s": result["frame"].get("nominal_timestamp_s"),
                        "entry_original_px": candidate["entry"]["original_px"],
                        "bounds_original_px": candidate["contact_localization"]["bounds_original_px"],
                        "calibration_padding_normalized": error, "registration_status": status,
                        "predicted_score_range": candidate["predicted_score_range"],
                    })
                self._associate(observations, counts)

        contacts = []
        for track in self.tracks:
            lo, hi = track["bounds_normalized"]
            region = [lo, [hi[0], lo[1]], hi, [lo[0], hi[1]]]
            state = "stable" if track["stable"] else "provisional"
            counts[state] += 1
            contacts.append({
                "id": track["id"], "status": state, "position_normalized": track["position_normalized"],
                "bounds_normalized": region, "observations": list(track["observations"]),
                "diverse_pair": track.get("diverse_pair"),
                "predicted_score_range": score_range(region, self.shaft_mm, .012)
                if track["stable"] else {"status": "unknown", "reason": "awaiting_independent_approach"},
            })
        return {"physical_series_id": self.series, "registration_status": status, "counts": counts,
                "matches": registration.get("matches") if registration else None,
                "registration_error_normalized": registration.get("registration_error") if registration else None,
                "reference_to_current_original": current_from_reference, "contacts": contacts}

    def _associate(self, observations, counts):
        for observation, choices in zip(observations, scan_associations(observations, self.tracks)):
            if len(choices) != 1:
                counts["ambiguous"] += 1
                continue
            index = choices[0]
            if index is None:
                if len(self.tracks) >= 24:
                    counts["ambiguous"] += 1
                    continue
                self.tracks.append({
                    "id": self.next_id, "bounds_normalized": observation["bounds_normalized"],
                    "position_normalized": observation["position_normalized"], "stable": False,
                    "observations": [observation],
                })
                self.next_id += 1
                counts["new"] += 1
                continue
            track = self.tracks[index]
            separation = hypot(*(a-b for a, b in zip(observation["position_normalized"], track["position_normalized"])))
            if separation > .028:
                counts["ambiguous"] += 1
                continue
            if observation["frame_id"] in {item["frame_id"] for item in track["observations"]}:
                continue
            # Repeated sightings with the same projected approach may come
            # from a moving crop or a pure planar warp. Keep them provisional.
            witness = min(track["observations"], key=lambda item: approach_similarity(item, observation))
            if not track["stable"] and approach_similarity(witness, observation) < .978:
                track["stable"] = True
                track["diverse_pair"] = [witness, observation]
            lo, hi = intersect_bounds([track, observation])
            track["bounds_normalized"] = [lo, hi]
            track["position_normalized"] = [(a+b) / 2 for a, b in zip(lo, hi)]
            track["observations"] = [track["observations"][0], *track["observations"][1:][-6:], observation]


def approach_similarity(first, second):
    return sum(a*b for a, b in zip(first["approach"], second["approach"]))


def scan_associations(observations, tracks):
    """Resolve independent competing groups with the existing globally unique assignment."""
    from core import _association_options

    edges = []
    for observation in observations:
        row = {}
        for j, track in enumerate(tracks):
            lo, hi = intersect_bounds([observation, track])
            distance = hypot(*(a-b for a, b in zip(observation["position_normalized"], track["position_normalized"])))
            if all(a <= b for a, b in zip(lo, hi)) and distance <= .060:
                row[j] = distance
        edges.append(row)
    options = [[None] for _ in edges]
    pending = {i for i, row in enumerate(edges) if row}
    while pending:
        group = {min(pending)}
        columns = set(edges[min(pending)])
        while True:
            adjacent = {i for i in pending - group if columns.intersection(edges[i])}
            if not adjacent:
                break
            group.update(adjacent)
            for i in adjacent:
                columns.update(edges[i])
        pending.difference_update(group)
        indices = sorted(group)
        if len(group) > 8 or len(columns) > 12:
            for i in indices:
                options[i] = []
            continue
        for i, choices in zip(indices, _association_options([edges[i] for i in indices], .012)):
            # An unmatched detection next to an occupied track may be a
            # duplicate. Require spatially distinct evidence before adding it.
            options[i] = choices if choices != [None] else []
    return options
