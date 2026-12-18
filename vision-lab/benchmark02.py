"""Controlled CAM-02 fixtures and paired evaluation against unchanged CAM-01 logic."""

import hashlib
import json
from math import isfinite
from time import perf_counter

from core import (DIAMETER_MM, PROFILE, RASTER_ALGORITHMS, SCHEMA_VERSION,
                  evaluate, match_points, percentile, percentiles, project, ratio, score)
from fixtures import read_manifest

# Independent parameter groups. Tests use DEV only. The comparison CLI owns the held-out pass.
DEV = (
    ("clean", 2601, 1, (386, 302, 209), ()),
    ("crop-neighbor-tear", 2602, 5, (569, 234, 264), ("crop", "neighbor", "damage")),
    ("crop-top-right", 2603, 0, (609, 171, 260), ("crop",)),
    ("perspective", 2604, 3, (384, 296, 221), ("perspective", "blur", "lighting")),
    ("two-faces", 2605, 0, (192, 277, 153), ("double",)),
    ("empty-holes", 2606, 0, (394, 286, 224), ("damage",)),
    ("blank", 2607, 0, (402, 287, 209), ("none",)),
    ("overlap", 2608, 4, (386, 310, 226), ("overlap",)),
    ("steep", 2609, 2, (392, 290, 224), ("steep",)),
    ("fragment", 2610, 0, (806, 64, 224), ("crop",)),
)
HELD_OUT = (
    ("lit-five-crop", 2701, 5, (590, 190, 280), ("crop", "neighbor", "damage", "lighting", "blur")),
    ("top-right-zero", 2702, 0, (625, 171, 255), ("crop", "damage")),
    ("soft-angle-three", 2703, 3, (373, 301, 221), ("perspective", "blur")),
    ("flat-one", 2704, 1, (374, 299, 208), ("lighting",)),
    ("crossing-six", 2705, 6, (414, 319, 250), ("overlap", "damage")),
    ("aligned-two", 2706, 2, (369, 282, 200), ("overlap", "perspective")),
    ("two-plausible", 2707, 0, (206, 294, 154), ("double", "lighting")),
    ("board-with-holes", 2708, 0, (403, 302, 211), ("none", "lighting")),
    ("steep-four", 2709, 4, (399, 280, 230), ("steep",)),
    ("too-little-face", 2710, 0, (810, 64, 206), ("crop", "damage")),
)


def render(case):
    import cv2 as cv
    import numpy as np

    name, seed, count, (cx, cy, radius), styles = case
    rng = np.random.default_rng(seed)
    background = (102, 117, 129)
    size = (800, 600)
    canvas = np.full((size[1], size[0], 3), background, np.uint8)
    colors = np.array([(235, 239, 243), (34, 33, 34), (191, 129, 42), (57, 57, 209), (51, 192, 235)])
    colors = np.clip(colors + rng.integers(-10, 11, colors.shape), 0, 255)
    style = set(styles)

    def face(center, r):
        for i, color in enumerate(colors):
            cv.circle(canvas, center, round(r * (1 - i * .2)), tuple(map(int, color)), -1, cv.LINE_AA)
        for i in range(1, 10, 2):
            cv.circle(canvas, center, round(r * i / 10), (55, 53, 56), 1, cv.LINE_AA)

    if "neighbor" in style:
        face((28, 322), 188)
    if "double" in style:
        face((cx + 397, cy - 5), radius + 1)
    if "none" not in style:
        face((cx, cy), radius)

    for _ in range(245 if "damage" in style else 75):
        x, y = rng.uniform(-.97, .97, 2)
        if x*x + y*y < .94:
            p = (round(cx + x * radius), round(cy + y * radius))
            cv.circle(canvas, p, int(rng.integers(1, 4)), (29, 27, 24), -1, cv.LINE_AA)
    if "damage" in style:
        tear = np.array([[-.08, -.16], [.07, -.27], [.15, -.13], [.31, -.12], [.43, .04],
                         [.27, .12], [.13, .07], [.18, .24], [.03, .16], [-.05, .09], [-.18, .05]])
        cv.fillPoly(canvas, [np.rint([cx, cy] + radius * tear).astype(np.int32)], (143, 166, 173), cv.LINE_AA)
        cv.line(canvas, (cx - radius, cy + 46), (cx + radius, cy + 31), (126, 124, 125), 1, cv.LINE_AA)

    tips = np.array([[-.08, .036], [.148, -.058], [.033, .178], [-.238, -.083], [.266, .044], [-.15, .235]])
    tips += rng.uniform(-.025, .025, tips.shape)
    directions = np.array([[-.91, -.39], [-.16, .99], [.79, .61], [-.51, -.86], [.94, -.34], [.42, -.91]])
    if "overlap" in style:
        tips[1] = tips[0] + [.035, .022]
        directions[1] = [-.91, -.41]
        directions[3] = [.92, .4]
    fletching = [(139, 34, 241), (43, 149, 40), (247, 205, 24), (25, 28, 28), (13, 118, 241), (236, 234, 214)]
    entries, strokes = [], []
    for i, (tip, direction) in enumerate(zip(tips[:count], directions[:count])):
        entry = np.rint([cx, cy] + tip * radius).astype(int)
        axis = direction / np.linalg.norm(direction)
        normal = np.array([-axis[1], axis[0]])
        tail = entry + axis * radius * rng.uniform(.32, .54)
        entries.append(entry.tolist())
        color = (32, 29, 30) if i % 3 else (117, 121, 127)
        cv.line(canvas, tuple(entry), tuple(np.rint(tail).astype(int)), color, 5, cv.LINE_AA)
        if i % 3 == 0:
            cv.line(canvas, tuple(entry), tuple(np.rint(tail).astype(int)), (179, 185, 194), 1, cv.LINE_AA)
        fin = np.rint([tail + normal * 8, tail - normal * 8,
                       tail - axis * 21 - normal * 2, tail - axis * 21 + normal * 2]).astype(np.int32)
        cv.fillConvexPoly(canvas, fin, fletching[i], cv.LINE_AA)
        strokes.append((entry, tail, fin))

    warp = np.eye(3)
    if "perspective" in style or "steep" in style:
        source = np.float32([[0, 0], [799, 0], [799, 599], [0, 599]])
        corners = ([[190, 198], [614, 233], [754, 400], [67, 457]] if "steep" in style else
                   [[53, 50], [750, 77], [779, 528], [24, 548]])
        warp = cv.getPerspectiveTransform(source, np.float32(corners))
        canvas = cv.warpPerspective(canvas, warp, size, borderValue=background)
    if "lighting" in style:
        factor = np.linspace(.72, 1.05, size[0])[None, :, None]
        canvas = np.clip(canvas * factor + [6, 4, 1], 0, 255).astype(np.uint8)
    if "blur" in style:
        canvas = cv.GaussianBlur(canvas, (7, 7), 1.4)
    to_truth = np.array([[1 / radius, 0, -cx / radius], [0, 1 / radius, -cy / radius], [0, 0, 1]]) @ np.linalg.inv(warp)
    points = [project(warp, entry) for entry in entries]
    visible = []
    for i, point in enumerate(points):
        tip = np.asarray(entries[i])
        covered = False
        for start, tail, fin in strokes[i+1:]:
            axis = tail - start
            nearest = start + np.clip((tip - start) @ axis / (axis @ axis), 0, 1) * axis
            covered |= np.linalg.norm(tip - nearest) <= 3 or cv.pointPolygonTest(fin, tuple(map(float, tip)), False) >= 0
        visible.append(point if not covered and all(0 <= v < bound for v, bound in zip(point, size)) else None)
    # Distinguish a known lack of a unique usable target from an unverified photo.
    usable = not ({"double", "none", "steep"} & style) and cx < size[0]
    row = {
        "media_path": f"cam02-{name}.png", "format": "photo/png", "data_kind": "synthetic",
        "physical_series_id": f"cam02-{name}", "session": f"cam02-{seed}",
        "split": "dev" if case in DEV else "held-out",
        "source": {"url": None, "license_or_permission": "Generated local fixture", "clip_timestamp_s": None},
        "device": "deterministic OpenCV rendering", "venue": None,
        "declared_target_profile": PROFILE, "declared_target_diameter_mm": DIAMETER_MM,
        "shaft_diameter_mm": 6, "actual_expected_arrow_count": count,
        "verified_coordinates": visible,
        "verified_scores": [score(project(to_truth, p), 6, 0)["points"] for p in points] if usable else None,
        "ground_truth": {"source": "synthetic draw and warp parameters", "uncertainty": "rasterized tip ±1 px",
                         "occluded": [i for i, point in enumerate(visible) if point is None]},
        "original_to_truth_normalized": to_truth.tolist() if "none" not in style else None,
        "calibration_expected": usable,
    }
    return canvas, row


def write_new_file(path, data):
    with path.open("xb") as output:
        output.write(data)


def generate(directory):
    import cv2 as cv

    directory.mkdir(parents=True, exist_ok=True)
    if any(directory.iterdir()):
        raise ValueError("Use an empty directory for CAM-02 fixtures")
    rows = []
    for case in DEV + HELD_OUT:
        image, row = render(case)
        ok, png = cv.imencode(".png", image)
        if not ok:
            raise ValueError("Cannot encode synthetic PNG")
        data = png.tobytes()
        write_new_file(directory / row["media_path"], data)
        row["media_sha256"] = hashlib.sha256(data).hexdigest()
        rows.append(row)
    path = directory / "cam02-manifest.json"
    write_new_file(path, (json.dumps({"schema_version": SCHEMA_VERSION, "samples": rows},
                                    ensure_ascii=False, indent=2) + "\n").encode())
    return path


def radial_error(calibration, truth_matrix):
    import numpy as np
    from vision import UNIT, transform

    points = np.vstack([np.zeros((1, 2)), *(UNIT * radius for radius in (.2, .4, .6, .8, 1))])
    pixels = transform(np.linalg.inv(truth_matrix), points)
    predicted = transform(calibration["original_to_normalized"], pixels)
    delta = abs(np.linalg.norm(predicted, axis=1) - np.linalg.norm(points, axis=1))
    return float(np.quantile(delta, .9))


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def matched_scores(samples, tolerance):
    exact_errors, interval_errors, widths = [], [], []
    visible_total = 0
    for result, truth in samples:
        coordinates, scores = truth.get("verified_coordinates"), truth.get("verified_scores")
        if coordinates is None or scores is None:
            continue
        known = [(point, value) for point, value in zip(coordinates, scores) if point is not None and value is not None]
        visible_total += len(known)
        entries = [item for item in result["candidates"] if item["entry"] is not None]
        matches = match_points([e["entry"]["original_px"] for e in entries], [p for p, _ in known], tolerance)
        for i, j, _ in matches:
            predicted, verified = entries[i]["predicted_score"], known[j][1]
            interval = entries[i].get("predicted_score_range")
            if predicted is not None:
                exact_errors.append(abs(predicted["points"] - verified))
            if interval and interval["status"] == "bounded":
                lo, hi = interval["min"], interval["max"]
            elif predicted is not None and interval is None:
                lo = hi = predicted["points"]
            else:
                continue
            widths.append(hi - lo)
            interval_errors.append(max(0, lo - verified, verified - hi))
    correct = exact_errors.count(0)
    return {"matched_scores": len(exact_errors), "matching_scores": correct,
            "matched_score_agreement": ratio(correct, len(exact_errors)),
            "visible_truth_with_score": visible_total,
            "point_score_coverage": ratio(len(exact_errors), visible_total),
            "point_score_mae": ratio(sum(exact_errors), len(exact_errors)),
            "bounded_scores": len(interval_errors), "bounded_score_coverage": ratio(len(interval_errors), visible_total),
            "score_range_misses": len(interval_errors) - interval_errors.count(0),
            "score_range_mean_error": ratio(sum(interval_errors), len(interval_errors)),
            "score_range_mean_width": ratio(sum(widths), len(widths))}


def contact_metrics(candidates, coordinates, tolerance, exhaustive=False):
    if coordinates is None:
        return None
    visible = [point for point in coordinates if point is not None]
    entries = [c["entry"]["original_px"] for c in candidates if c["entry"] is not None]
    matches = match_points(entries, visible, tolerance)
    return {"matches": len(matches), "missed_visible": len(visible) - len(matches),
            "false_positives": len(entries) - len(matches) if exhaustive or len(visible) == len(coordinates) else None}


def axis_metrics(candidates, truth, tolerance):
    """Match finite image-plane shafts, counting duplicate fragments as excess axes."""
    import numpy as np

    if truth is None:
        return None
    expected = np.asarray(truth, dtype=float)
    if (len(truth) and expected.shape != (len(truth), 2, 2)) or not np.isfinite(expected).all():
        raise ValueError("Invalid shaft axis truth")
    votes = []
    for candidate in candidates:
        ends = np.array([point["original_px"] for point in candidate["shaft_ends"]])
        options = []
        for i, (start, stop) in enumerate(expected):
            axis = stop - start
            length = np.linalg.norm(axis)
            if length == 0:
                raise ValueError("Shaft axis truth must have nonzero length")
            axis /= length
            offsets = ends - start
            lo, hi = sorted(offsets @ axis)
            overlap = min(length, hi) - max(0, lo)
            observed_length = np.linalg.norm(ends[1] - ends[0])
            if overlap < min(length, 28) or overlap < .40 * observed_length:
                continue
            distances = abs(offsets @ np.array([-axis[1], axis[0]]))
            if distances.max() <= tolerance:
                options.append((float(distances.mean()), i))
        votes.append([i for _, i in sorted(options)])

    assigned = {}

    def assign(index, seen):
        for target in votes[index]:
            if target not in seen:
                seen.add(target)
                if target not in assigned or assign(assigned[target], seen):
                    assigned[target] = index
                    return True
        return False

    for index in range(len(votes)):
        assign(index, set())
    return {"matches": len(assigned), "missed": len(truth) - len(assigned),
            "false_positives": len(candidates) - len(assigned)}


def identity_metrics(candidates, truth, tolerance):
    """Assign by tail or visible rear support before evaluating the front."""
    import numpy as np

    scene = truth.get("ground_truth") or {}
    spans = scene.get("shaft_visible_spans_original_px")
    if spans is None:
        return None
    axes = np.asarray(scene["shaft_axes_original_px"], dtype=float)
    if (len(spans) != len(axes) or len(axes) > 6 or not np.isfinite(axes).all() or
            len(axes) and (axes.shape != (len(axes), 2, 2) or np.any(np.linalg.norm(axes[:, 1] - axes[:, 0], axis=1) <= 0))):
        raise ValueError("Invalid visible shaft truth")
    scores = truth.get("verified_scores")
    coordinates = truth.get("verified_coordinates")
    if any(values is not None and len(values) != len(axes) for values in (scores, coordinates)):
        raise ValueError("Contact and shaft truth must use the same arrow order")
    exhaustive = scene.get("contact_visibility_exhaustive") is True

    def samples(segments):
        parts = []
        for segment in segments:
            pair = np.asarray(segment, dtype=float)
            if pair.shape != (2, 2) or not np.isfinite(pair).all():
                raise ValueError("Invalid visible shaft segment")
            length = np.linalg.norm(pair[1] - pair[0])
            if length > 0:
                parts.append(np.linspace(*pair, int(np.ceil(length)) + 1))
        return np.vstack(parts) if parts else np.empty((0, 2))

    def covered(points, segments):
        eligible = np.zeros(len(points), dtype=bool)
        for a, b in segments:
            a, b = np.asarray(a), np.asarray(b)
            axis = b - a
            norm = np.linalg.norm(axis)
            if not norm:
                continue
            axis = axis / norm
            along = (points - a) @ axis
            lateral = (points - a) @ [-axis[1], axis[0]]
            eligible |= (abs(lateral) <= tolerance) & (along >= -tolerance) & (along <= norm + tolerance)
        return eligible

    observed_segments = [(c["path_evidence"]["observed_original_px"] if "path_evidence" in c else
                          c.get("fragments_original_px", [])) for c in candidates]
    tails = [(i, c["anchor_original_px"]) for i, c in enumerate(candidates) if "anchor_original_px" in c]
    matches = match_points([p for _, p in tails], [axis[0] for axis in axes], max(24, 2.2 * tolerance))
    mapping = {j: (tails[i][0], distance, "tail") for i, j, distance in matches}
    occupied = {i for i, _, _ in mapping.values()}
    # A cropped tail or an arrow without a nock cue still has identifiable rear
    # pixels. Use only visible rear support, rejecting near-tied associations.
    by_rear = []
    for i, observed in enumerate(observed_segments):
        if i in occupied or not observed:
            continue
        points = samples(observed)
        options = []
        for j, ((tail, tip), visible) in enumerate(zip(axes, spans)):
            if j in mapping or not visible:
                continue
            delta = tip - tail
            length = np.linalg.norm(delta)
            unit = delta / length
            along = (points - tail) @ unit
            lateral = abs((points - tail) @ [-unit[1], unit[0]])
            rear = (along >= 0) & (along <= .40 * length)
            supported = rear & (lateral <= min(8, tolerance)) & covered(points, visible)
            if supported.sum() >= 20 and supported.sum() >= .65 * rear.sum():
                options.append((float(np.median(lateral[supported])), j))
        options.sort()
        if options and (len(options) == 1 or options[1][0] - options[0][0] >= 2.5):
            by_rear.append((*options[0], i))
    for distance, j, i in sorted(by_rear):
        if j not in mapping and not any(k == j and other != i and abs(error - distance) < 2.5
                                       for error, k, other in by_rear):
            mapping[j] = (i, distance, "visible_rear")
    annotations = []
    for j, (axis, segments) in enumerate(zip(axes, spans)):
        verified = scores[j] if scores is not None else None
        contact_truth = coordinates[j] if coordinates is not None else None
        base = {"truth_index": j + 1, "verified_score": verified, "visible_contact": contact_truth is not None}
        if j not in mapping:
            annotations.append(base | {"classification": "unmatched_tail"})
            continue
        i, rear_error, basis = mapping[j]
        candidate = candidates[i]
        path = candidate.get("path_evidence")
        observed = observed_segments[i]
        ends = [point["original_px"] for point in candidate["shaft_ends"]]
        drawn = observed if path is not None else [ends]
        visible = samples(segments)
        plotted = samples(drawn)
        coverage = ratio(int(covered(visible, observed).sum()), len(visible))
        off_axis = ratio(int((~covered(plotted, [axis])).sum()), len(plotted))
        outside_visible = ratio(int((~covered(plotted, segments)).sum()), len(plotted))
        front_error = angle = front_deviation = None
        delta = axis[1] - axis[0]
        if len(visible) and observed:
            progress = (visible - axis[0]) @ delta / (delta @ delta)
            front_samples = visible[progress >= np.min(progress) + .67 * np.ptp(progress)]
            distances = []
            for a, b in observed:
                step = np.subtract(b, a)
                length_squared = step @ step
                if length_squared > 0:
                    t = np.clip((front_samples - a) @ step / length_squared, 0, 1)
                    distances.append(np.linalg.norm(front_samples - a - t[:, None] * step, axis=1))
            if distances:
                front_deviation = float(np.quantile(np.min(distances, axis=0), .90))
        wrong = False
        if observed:
            if basis == "tail":
                front = np.asarray(ends[1] if path is None else observed[-1][1])
                rear = np.asarray(candidate["anchor_original_px"])
            else:
                support = np.asarray(observed).reshape(-1, 2)
                order = support @ delta
                rear, front = support[order.argmin()], support[order.argmax()]
            front_error = float(np.linalg.norm(front - (np.asarray(segments[-1][1]) if segments else axis[1])))
            heading = front - rear
            cos = heading @ delta / max(1e-9, np.linalg.norm(heading) * np.linalg.norm(delta))
            angle = float(np.degrees(np.arccos(np.clip(cos, -1, 1))))
            wrong = not bool(covered(front[None], [axis])[0]) and any(
                k != j and covered(front[None], [other])[0] for k, other in enumerate(axes))
        full = (coverage is not None and coverage >= .8 and front_error is not None and front_error <= tolerance
                and off_axis is not None and off_axis <= .05 and angle <= 2)
        location = candidate["entry"]
        error = float(np.linalg.norm(np.subtract(location["original_px"], contact_truth))) if location and contact_truth is not None else None
        bounds = candidate.get("predicted_score_range")
        score_interval = [bounds["min"], bounds["max"]] if bounds and bounds["status"] == "bounded" else None
        annotations.append(base | {"classification": "full" if full else "wrong_association" if wrong else "partial",
                                   "track_index": i + 1, "match_basis": basis, "rear_error_px": rear_error,
                                   "front_error_px": front_error,
                                   "front_visible_p90_deviation_px": front_deviation,
                                   "angle_error_degrees": angle, "visible_coverage": coverage,
                                   "drawn_off_axis_fraction": off_axis, "drawn_outside_visible_fraction": outside_visible,
                                   "location_error_px": error,
                                   "false_location": bool(location and (exhaustive if error is None else error > tolerance)),
                                   "score_interval": score_interval, "score_only": bool(score_interval and not location),
                                   "score_error": bool(score_interval and verified is not None and
                                                       not score_interval[0] <= verified <= score_interval[1])})
    unmatched = set(range(len(candidates))) - {i for i, _, _ in mapping.values()}
    return {"arrows": annotations, "unmatched_tracks": len(unmatched),
            "unmatched_localizations": sum(candidates[i]["entry"] is not None for i in unmatched)}


def summarize_identities(frames):
    arrows = [arrow for frame in frames for arrow in frame["arrows"]]
    matched = [arrow for arrow in arrows if arrow["classification"] != "unmatched_tail"]
    def values(key):
        return [arrow[key] for arrow in matched if arrow[key] is not None]

    false_locations = sum(arrow["false_location"] for arrow in matched)
    correct_locations = sum(value <= frames[0]["tolerance_px"] for value in values("location_error_px"))
    return {
        "truth_arrows": len(arrows), "tail_matches": sum(arrow["match_basis"] == "tail" for arrow in matched),
        "rear_matches": sum(arrow["match_basis"] == "visible_rear" for arrow in matched),
        "unmatched_tracks": sum(frame["unmatched_tracks"] for frame in frames),
        "full_paths": sum(arrow["classification"] == "full" for arrow in matched),
        "wrong_associations": sum(arrow["classification"] == "wrong_association" for arrow in matched),
        "off_axis_drawings": sum(value > .05 for value in values("drawn_off_axis_fraction")),
        "coverage_p50_p90": percentiles(values("visible_coverage")),
        "front_error_px": percentiles(values("front_error_px")),
        "front_visible_deviation_px": percentiles(values("front_visible_p90_deviation_px")),
        "angle_error_degrees": percentiles(values("angle_error_degrees")),
        "location_error_px": percentiles(values("location_error_px")),
        "false_localizations": false_locations,
        "inside_tolerance_localizations": correct_locations,
        "false_localization_fraction": ratio(false_locations, false_locations + correct_locations),
        "unattributed_localizations": sum(frame["unmatched_localizations"] for frame in frames),
        "bounded_scores": len(values("score_interval")), "score_only": sum(arrow["score_only"] for arrow in matched),
        "exact_score_only": sum(arrow["score_only"] and arrow["score_interval"][0] == arrow["score_interval"][1] for arrow in matched),
        "score_errors": sum(arrow["score_error"] for arrow in matched),
        "visible_contact_truth": sum(arrow["visible_contact"] for arrow in arrows),
        "unknown_contacts_for_visible_truth": sum(arrow["visible_contact"] and arrow.get("location_error_px") is None
                                                  for arrow in arrows),
        "unknown_scores_for_known_truth": sum(arrow["verified_score"] is not None and arrow.get("score_interval") is None
                                              for arrow in arrows),
        "correct_score_only": sum(arrow["score_only"] and arrow["verified_score"] is not None and not arrow["score_error"]
                                  for arrow in matched),
        "incorrect_score_only": sum(arrow["score_only"] and arrow["score_error"] for arrow in matched),
    }


def compare(path, split, tolerance=12, algorithms=("cam01", "cam02")):
    import cv2 as cv
    import numpy as np

    from vision import analyze, error_result, read_media

    if not isfinite(tolerance) or tolerance <= 0:
        raise ValueError("Match tolerance must be positive")
    if not algorithms or len(set(algorithms)) != len(algorithms) or any(a not in RASTER_ALGORITHMS for a in algorithms):
        raise ValueError("Choose distinct supported algorithms")
    rows = [r for r in read_manifest(path) if r["split"] == split]
    kinds = {r["data_kind"] for r in rows}
    if len(kinds) != 1:
        raise ValueError("Requested split needs one data kind and at least one frame")
    kind = kinds.pop()
    media = [path.parent / r["media_path"] for r in rows]
    media_hashes = []
    for row, source in zip(rows, media):
        truth = row.get("calibration_expected")
        if truth is not None and type(truth) is not bool:
            raise ValueError("calibration_expected must be true, false or null")
        if truth is True:
            matrix = row.get("original_to_truth_normalized")
            if matrix is None or np.linalg.matrix_rank(matrix) != 3:
                raise ValueError("Usable geometry truth requires an invertible independent transform")
        actual_hash = digest(source) if "media_sha256" in row else None
        if "media_sha256" in row and actual_hash != row["media_sha256"]:
            raise ValueError(f"Media hash differs from frozen manifest: {source.name}")
        media_hashes.append(actual_hash)
    pairs = {algorithm: [] for algorithm in algorithms}
    observations = []
    # One evaluation per algorithm per row. Rotate processing order to share cold starts.
    for i, (row, source, media_hash) in enumerate(zip(rows, media, media_hashes)):
        per_frame = {}
        offset = i % len(algorithms)
        order = list(algorithms[offset:]) + list(algorithms[:offset])
        for algorithm in order:
            started = perf_counter()
            try:
                image, frame = read_media(source, row["source"]["clip_timestamp_s"] or 0)
                if row.get("frame_index") not in (None, frame["index"]):
                    raise ValueError("Decoded index differs from annotated frame")
                result = analyze(image, frame, shaft_mm=row.get("shaft_diameter_mm", 6),
                                 synthetic=kind == "synthetic", assets=False, started=started, algorithm=algorithm)
            except (OSError, ValueError, cv.error, np.linalg.LinAlgError) as error:
                result = error_result(str(error))
                result["timing_ms"]["total"] = round((perf_counter() - started) * 1000, 2)
            cal = result.get("calibration", {})
            accepted = cal.get("status") == "calibrated"
            truth = row.get("calibration_expected")
            matrix = row.get("original_to_truth_normalized")
            error = radial_error(cal, matrix) if accepted and truth is True and matrix is not None else None
            valid = truth is True and error is not None and error <= .045
            exhaustive = kind == "synthetic" and (row.get("ground_truth") or {}).get("contact_visibility_exhaustive") is True
            contacts = contact_metrics(result["candidates"], row.get("verified_coordinates"), tolerance, exhaustive)
            shafts = axis_metrics(result["candidates"], (row.get("ground_truth") or {}).get("shaft_axes_original_px"),
                                 tolerance)
            identity = identity_metrics(result["candidates"], row, tolerance)
            if identity is not None:
                identity["tolerance_px"] = tolerance
            per_frame[algorithm] = {
                "status": result["status"], "accepted": accepted,
                "false_accept": accepted and (truth is False or error is not None and not valid),
                "geometry_valid": valid, "radial_p90_normalized": error, "scoring_eligible": cal.get("scoring_eligible"),
                "reason": cal.get("reason"), "errors": result["errors"], "counts": result.get("counts"),
                "timing_ms": result["timing_ms"], "contact_metrics": contacts, "axis_metrics": shafts,
                "shaft_identity_metrics": identity,
                "unconfirmed_alternatives": sum(len(c.get("entry_alternatives", ())) for c in result["candidates"]),
                "predicted_series_score_range": result.get("predicted_series_score_range"),
            }
            pairs[algorithm].append((result, row))
        observations.append({"media_path": row["media_path"], "media_sha256": media_hash,
                             "calibration_expected": row.get("calibration_expected"),
                             "expected_arrows": row.get("actual_expected_arrow_count"),
                             "algorithms": per_frame})

    metrics = {}
    for algorithm, samples in pairs.items():
        cases = [row["algorithms"][algorithm] for row in observations]
        valid = [(result, truth) for (result, truth), case in zip(samples, cases) if case["geometry_valid"]]
        radial = [case["radial_p90_normalized"] for case in cases if case["radial_p90_normalized"] is not None]
        geometric_truth = [row["calibration_expected"] for row in observations]
        count_errors = [sum(c.get("entry") is not None for c in result["candidates"]) -
                        truth["actual_expected_arrow_count"] for result, truth in samples
                        if truth.get("actual_expected_arrow_count") is not None]
        stage_times = {stage: percentiles([case["timing_ms"][stage] for case in cases if stage in case["timing_ms"]])
                       for stage in ("calibration", "detection_and_output")}
        axis_count_errors = [len(result["candidates"]) - truth["actual_expected_arrow_count"]
                             for result, truth in samples if truth.get("actual_expected_arrow_count") is not None]
        metrics[algorithm] = {
            "calibration": {"accepted": sum(case["accepted"] for case in cases),
                            "expected_usable": sum(value is True for value in geometric_truth),
                            "expected_reject": sum(value is False for value in geometric_truth),
                            "false_accepts": sum(case["false_accept"] for case in cases),
                            "valid_geometry": len(valid), "radial_error_p90_frames_median": percentile(radial, .5)},
            "observations": {name: value for name, value in evaluate(samples, tolerance).items()
                             if "score" not in name},
            "axis_count": {"frames": len(axis_count_errors), "exact_frames": axis_count_errors.count(0),
                           "undercount_frames": sum(e < 0 for e in axis_count_errors),
                           "overcount_frames": sum(e > 0 for e in axis_count_errors),
                           "mean_abs_error": ratio(sum(map(abs, axis_count_errors)), len(axis_count_errors))},
            "count_errors": {"frames": len(count_errors), "under_count_frames": sum(e < 0 for e in count_errors),
                             "over_count_frames": sum(e > 0 for e in count_errors),
                             "missing_hypotheses": sum(-e for e in count_errors if e < 0),
                             "extra_hypotheses": sum(e for e in count_errors if e > 0)},
            "stage_latency_ms": stage_times,
            "score_on_valid_geometry": {
                **{name: value for name, value in evaluate(valid, tolerance).items() if "score" in name},
                **matched_scores(valid, tolerance),
            },
        }
        measured_axes = [case["axis_metrics"] for case in cases if case["axis_metrics"] is not None]
        if measured_axes:
            counts = {key: sum(item[key] for item in measured_axes) for key in ("matches", "missed", "false_positives")}
            hits = counts["matches"]
            metrics[algorithm]["shaft_axes"] = {"frames": len(measured_axes), **counts,
                "precision": ratio(hits, hits + counts["false_positives"]),
                "recall": ratio(hits, hits + counts["missed"])}
        measured_identities = [case["shaft_identity_metrics"] for case in cases if case["shaft_identity_metrics"] is not None]
        if measured_identities:
            metrics[algorithm]["shaft_identities"] = summarize_identities(measured_identities)
    return {"schema_version": SCHEMA_VERSION, "data_kind": kind, "split": split, "tolerance_px": tolerance,
            "manifest_sha256": digest(path), "metrics": metrics, "frames": observations}
