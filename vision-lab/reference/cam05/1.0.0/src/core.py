"""Dependency-free CAM-01 scoring, coordinate and evaluation contracts."""

from functools import lru_cache
from itertools import combinations
from math import atan2, ceil, degrees, dist, floor, hypot, isfinite, nextafter, sqrt
import re

SCHEMA_VERSION = 1
ALGORITHMS = ("cam01", "cam02", "cam03", "cam04", "cam05", "cam06", "cam07")
LOCAL_ANALYSIS_ALGORITHMS = (*ALGORITHMS, "cam08", "cam09", "cam10")
RASTER_ALGORITHMS = tuple(algorithm for algorithm in LOCAL_ANALYSIS_ALGORITHMS if algorithm != "cam08")
ARC_ALGORITHMS = (*ALGORITHMS[1:], "cam09", "cam10")
IMAGE_PLANE_ALGORITHMS = ALGORITHMS[2:]
PROFILE = "wa-indoor-outer-v1"
DIAMETER_MM = 400
EPSILON = 1e-9
RING_RADII = tuple(i / 10 for i in range(1, 11))


def original_to_work(point, original, work):
    return [(v + 0.5) * w / o - 0.5 for v, o, w in zip(point, original, work)]


def work_to_original(point, original, work):
    return original_to_work(point, work, original)


def frame_index(seconds, fps, count):
    if not (isfinite(seconds) and seconds >= 0 and isfinite(fps) and fps > 0 and isfinite(count) and count >= 1):
        raise ValueError("Invalid timestamp, video FPS or frame count")
    # Compensate for multiplication rounding just below an integral frame index.
    position = nextafter(seconds * fps, float("inf"))
    if not isfinite(position) or position >= count:
        raise ValueError("Timestamp is outside the nominal video duration")
    return floor(position)


def score(point, shaft_mm, uncertainty=None):
    if not (1 <= shaft_mm <= 20 and all(map(isfinite, point))):
        raise ValueError("Invalid position or shaft diameter (1–20 mm)")
    if uncertainty is not None and not (isfinite(uncertainty) and uncertainty >= 0):
        raise ValueError("Invalid position uncertainty")
    distance = hypot(*point)
    edge = max(0, distance - shaft_mm / DIAMETER_MM)
    ring = next((i for i, radius in enumerate(RING_RADII) if edge <= radius + EPSILON), None)
    points = 10 - ring if ring is not None else 0
    return {
        "points": points, "code": str(points) if points else "M",
        "line_cut": ring is not None and distance > RING_RADII[ring] + EPSILON,
        "boundary_review": uncertainty is None or any(
            abs(distance - (radius + shaft_mm / DIAMETER_MM)) <= uncertainty + EPSILON
            for radius in RING_RADII
        ),
    }


def match_points(predicted, truth, tolerance):
    """Maximum cardinality, then minimum total distance. Truth has at most six entries."""
    if len(truth) > 6 or not (isfinite(tolerance) and tolerance > 0):
        raise ValueError("Expected at most six truth points and positive tolerance")
    by_mask = {0: (0.0, [])}
    for i, point in enumerate(predicted):
        updated = by_mask.copy()
        for mask, (cost, pairs) in by_mask.items():
            for j, actual in enumerate(truth):
                distance = hypot(point[0] - actual[0], point[1] - actual[1])
                bit = 1 << j
                if mask & bit or distance > tolerance:
                    continue
                new_mask = mask | bit
                if new_mask not in updated or cost + distance < updated[new_mask][0]:
                    updated[new_mask] = (cost + distance, pairs + [(i, j, distance)])
        by_mask = updated
    return min(by_mask.values(), key=lambda match: (-len(match[1]), match[0]))[1]


def percentile(values, fraction):
    if not values:
        return None
    ordered = sorted(values)
    rank = (len(ordered) - 1) * fraction
    lo = floor(rank)
    hi = min(lo + 1, len(ordered) - 1)
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (rank - lo)


def evaluate(samples, tolerance_px=12):
    """Rows pair immutable automated results with independently verified frame truth."""
    counts = dict(frames=0, rejected_frames=0, coordinate_frames=0, score_truth_frames=0,
                  count_truth_frames=0, complete_coordinate_frames=0, exact_count_frames=0,
                  entry_frames=0, scored_prediction_frames=0,
                  exact_count_and_series_score_frames=0, tp=0, fp=0, fn=0)
    latencies, errors_px, errors_mm = [], [], []
    precision_tp = 0
    for result, truth in samples:
        counts["frames"] += 1
        counts["rejected_frames"] += result["status"] in ("rejected", "error")
        elapsed = result.get("timing_ms", {}).get("total")
        if elapsed is not None:
            latencies.append(elapsed)
        entries = [item for item in result.get("candidates", []) if item.get("entry") is not None]
        predicted_scores = [e.get("predicted_score") for e in entries]
        has_scores = bool(entries) and all(s is not None for s in predicted_scores)
        counts["entry_frames"] += bool(entries)
        counts["scored_prediction_frames"] += has_scores
        expected = truth.get("actual_expected_arrow_count")
        counts["count_truth_frames"] += expected is not None
        available = result["status"] not in ("rejected", "error")
        exact = available and expected is not None and len(entries) == expected
        counts["exact_count_frames"] += exact
        points = truth.get("verified_coordinates")
        if points is not None:
            counts["coordinate_frames"] += 1
            # Null denotes an occluded or unverified coordinate. Predictions left
            # unmatched in such frames cannot safely be classified as false positives.
            visible = [point for point in points if point is not None]
            pairs = match_points([e["entry"]["original_px"] for e in entries], visible, tolerance_px)
            counts["tp"] += len(pairs)
            counts["fn"] += len(visible) - len(pairs)
            exhaustive = (result.get("data_kind") == "synthetic" and
                          (truth.get("ground_truth") or {}).get("contact_visibility_exhaustive") is True)
            if expected == len(visible) == len(points) or exhaustive:
                counts["complete_coordinate_frames"] += 1
                precision_tp += len(pairs)
                counts["fp"] += len(entries) - len(pairs)
            truth_matrix = truth.get("original_to_truth_normalized")
            for i, j, distance in pairs:
                errors_px.append(distance)
                if truth_matrix is not None:
                    a = project(truth_matrix, entries[i]["entry"]["original_px"])
                    b = project(truth_matrix, visible[j])
                    errors_mm.append(hypot(a[0] - b[0], a[1] - b[1]) * DIAMETER_MM / 2)
        scores = truth.get("verified_scores")
        if scores is not None and expected == len(scores) and all(s is not None for s in scores):
            counts["score_truth_frames"] += 1
            if exact and (has_scores or expected == 0):
                counts["exact_count_and_series_score_frames"] += (
                    sum(s["points"] for s in predicted_scores) == sum(scores)
                )
    tp, fp, fn = counts["tp"], counts["fp"], counts["fn"]
    return counts | {
        "match_tolerance_original_px": tolerance_px,
        "precision": ratio(precision_tp, precision_tp + fp),
        "recall_visible": ratio(tp, tp + fn),
        "rejected_fraction": ratio(counts["rejected_frames"], counts["frames"]),
        "entry_coverage": ratio(counts["entry_frames"], counts["frames"]),
        "score_coverage": ratio(counts["scored_prediction_frames"], counts["frames"]),
        "exact_count_rate": ratio(counts["exact_count_frames"], counts["count_truth_frames"]),
        "exact_count_and_series_score_rate": ratio(counts["exact_count_and_series_score_frames"], counts["score_truth_frames"]),
        "latency_ms": percentiles(latencies),
        "matched_error_px": percentiles(errors_px),
        "matched_error_mm": percentiles(errors_mm),
    }


def ratio(numerator, denominator):
    return numerator / denominator if denominator else None


def percentiles(values):
    return {"n": len(values), "p50": percentile(values, .5), "p90": percentile(values, .9)}


# Static end review. All distances on paper are in target radii. One pixel
# coordinate system covers the EXIF-oriented source, including its homography.
_HISTORY = 10
_TRACKS = 10
_OBSERVATIONS = 16


def _cross(a, b):
    return (a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0])


def _dot(a, b):
    return sum(x*y for x, y in zip(a, b))


def _vector(value, length):
    return isinstance(value, (list, tuple)) and len(value) == length and all(_number(v) for v in value)


def _paper_transform(matrix):
    if not isinstance(matrix, (list, tuple)) or len(matrix) != 3 or not all(_vector(row, 3) for row in matrix):
        raise ValueError("invalidCalibration")
    # Homogeneous scale does not change either point or line geometry.
    scale = max(abs(v) for row in matrix for v in row)
    if not scale:
        raise ValueError("invalidCalibration")
    h = [tuple(v/scale for v in row) for row in matrix]
    cofactors = [_cross(h[1], h[2]), _cross(h[2], h[0]), _cross(h[0], h[1])]
    if abs(_dot(h[0], cofactors[0])) < 1e-14:
        raise ValueError("invalidCalibration")
    return h, cofactors  # cofactor matrix is det(H) H^-T


def _pixel_measurement(h, point, sigma):
    x, y = project(h, point)
    w = _dot(h[2], (*point, 1))
    # Largest singular value of the local homography Jacobian.
    a, b = [(h[0][j] - x*h[2][j])/w for j in (0, 1)]
    c, d = [(h[1][j] - y*h[2][j])/w for j in (0, 1)]
    s1, s2 = a*a + b*b, c*c + d*d
    largest = (s1 + s2 + hypot(s1-s2, 2*(a*c+b*d))) / 2
    return (x, y), max(.0001, sigma*sqrt(largest))


def _region(value):
    if value is None:
        return None
    if not _vector(value, 4) or value[0] > value[2] or value[1] > value[3]:
        raise ValueError("invalidRegion")
    return tuple(value)


def _region_contains(region, point, margin=0):
    return (region is None or
            region[0]-margin <= point[0] <= region[2]+margin and region[1]-margin <= point[1] <= region[3]+margin)


def _common_region(items):
    regions = [o["region"] for o in items if o["region"] is not None]
    if regions:
        return (max(r[0] for r in regions), max(r[1] for r in regions),
                min(r[2] for r in regions), min(r[3] for r in regions))


def _measurement(candidate, frame, h, dual, size, registration, view):
    if not isinstance(candidate, dict) or not isinstance(candidate.get("id"), str) or not candidate["id"]:
        raise ValueError("invalidCandidateId")
    axis, contact = candidate.get("axisImage"), candidate.get("contactImage")
    item = {"id": candidate["id"], "frame": frame["frameId"], "view": view, "registration": registration,
            "region": _region(candidate.get("regionNormalized")), "appearance": candidate.get("appearanceId"),
            "line": None, "point": None}
    if item["appearance"] is not None and (not isinstance(item["appearance"], str) or not item["appearance"]):
        raise ValueError("invalidAppearance")
    if axis is not None:
        sigma = candidate.get("axisSigmaPx")
        if (not isinstance(axis, (list, tuple)) or len(axis) != 2 or not all(_point(p, size) for p in axis)
                or not _number(sigma) or sigma <= 0):
            raise ValueError("invalidAxis")
        line = _cross((*axis[0], 1), (*axis[1], 1))
        normal = [_dot(row, line) for row in dual]
        norm = hypot(*normal[:2])
        a, sigma_a = _pixel_measurement(h, axis[0], sigma)
        b, sigma_b = _pixel_measurement(h, axis[1], sigma)
        length = dist(a, b)
        if norm <= 1e-18 or length <= 1e-6:
            raise ValueError("invalidAxis")
        item.update(line=tuple(v/norm for v in normal), start=a, end=b, axisLength=length,
                    endpointSigma=(sigma_a, sigma_b))
    if contact is not None:
        sigma = candidate.get("contactSigmaPx")
        if not _point(contact, size) or not _number(sigma) or sigma <= 0:
            raise ValueError("invalidContact")
        item["point"], pixel_sigma = _pixel_measurement(h, contact, sigma)
        item["pointSigma"] = hypot(registration, pixel_sigma)
    if item["point"] is None and item["line"] is None and item["region"] is None:
        raise ValueError("noCandidateEvidence")
    return item


def distinct_paper_viewpoints(a, b):
    # Caller supplies independently verified optical centres, in target radii.
    # Pure rotation, zoom, crop and repeated captures have zero translation.
    return a is not None and b is not None and dist(a, b) > max(.08, .015*max(abs(a[2]), abs(b[2])))


def _line_sigma(o, p):
    a, b = o["start"], o["end"]
    t = _dot((p[0]-a[0], p[1]-a[1]), (b[0]-a[0], b[1]-a[1])) / o["axisLength"]**2
    sa, sb = o["endpointSigma"]
    return hypot(o["registration"], (1-t)*sa, t*sb)


def _miss(o, p, extra=0):
    if not _region_contains(o["region"], p, extra):
        return float("inf")
    if o["point"] is not None:
        return dist(p, o["point"]) / hypot(o["pointSigma"], extra)
    if o["line"] is not None:
        return abs(_dot(o["line"], (*p, 1))) / hypot(_line_sigma(o, p), extra)
    return 0


def _intersection(a, b):
    if a["line"] is None or b["line"] is None or not distinct_paper_viewpoints(a["view"], b["view"]):
        return None
    x, y, w = _cross(a["line"], b["line"])
    if abs(w) < .10:
        return None
    p = (x/w, y/w)
    if (not _region_contains(a["region"], p) or not _region_contains(b["region"], p)
            or 2*hypot(_line_sigma(a, p), _line_sigma(b, p))/abs(w) > .09):
        return None
    return p


def _independent(items, p):
    # Correlated frames may corroborate visibility but cannot reduce a
    # calibration error bar through repeated votes from the same camera pose.
    def quality(o):
        return (o["point"] is None, o["pointSigma"] if o["point"] is not None else _line_sigma(o, p))
    chosen = []
    for o in sorted(items, key=quality):
        if o["view"] is None:
            if o["point"] is not None and not any(k["view"] is None for k in chosen):
                chosen.append(o)
        elif all(k["view"] is None or distinct_paper_viewpoints(k["view"], o["view"]) for k in chosen):
            chosen.append(o)
    return chosen


def _weighted_fit(items, p):
    xx = xy = yy = bx = by = 0.
    for o in items:
        if o["point"] is not None:
            w = 1/o["pointSigma"]**2
            xx += w
            yy += w
            bx += w*o["point"][0]
            by += w*o["point"][1]
        else:
            nx, ny, offset = o["line"]
            w = 1/_line_sigma(o, p)**2
            xx += w*nx*nx
            xy += w*nx*ny
            yy += w*ny*ny
            bx -= w*offset*nx
            by -= w*offset*ny
    det = xx*yy - xy*xy
    if det <= 1e-10*max(xx, yy)**2 or det <= 0:
        return None
    point = ((yy*bx - xy*by)/det, (xx*by - xy*bx)/det)
    major = sqrt((xx + yy + hypot(xx-yy, 2*xy))/(2*det))
    return point, major


def _fit_contact(items):
    measured = [o for o in items if o["point"] is not None or o["line"] is not None]
    seeds = [o["point"] for o in measured if o["point"] is not None]
    seeds.extend(p for a, b in combinations(measured, 2) if (p := _intersection(a, b)) is not None)
    models = []
    for seed in seeds:
        votes = [o for o in measured if _miss(o, seed) <= 3]
        independent = _independent(votes, seed)
        fit = _weighted_fit(independent, seed)
        if fit is None:
            continue
        point, sigma = fit
        if any(_miss(o, point) > 3 for o in independent):
            continue
        if 2*sigma > .09 and not any(o["point"] is not None for o in independent):
            continue
        loss = sum(_miss(o, point)**2 for o in independent)
        models.append((len(independent), loss, point, sigma, independent))
    if not models:
        return None, None, 0, False
    models.sort(key=lambda m: (-m[0], m[1]))
    count, loss, point, sigma, independent = models[0]
    if any(n == count and cost <= loss+2 and dist(point, other) > 3*hypot(sigma, error)
           for n, cost, other, error, _ in models[1:]):
        return None, None, 0, True
    # Include observed scatter and a shared registration floor in the 2-sigma
    # radius. Pixel fit alone could otherwise overstate precision.
    sigma = max(max(o["registration"] for o in independent), sigma*sqrt(max(1, loss/max(1, count-2))))
    conflict = any(_miss(o, point, sigma) > 4 for o in items)
    return point, 2*sigma, sum(o["view"] is not None for o in independent), conflict


def _partial_matches(costs):
    """Possible choices in all near-optimal one-to-one partial assignments."""
    unmatched, margin = 4., .55

    def choices(row, mask):
        yield None, mask, unmatched
        for column, cost in costs[row].items():
            bit = 1 << column
            if not mask & bit:
                yield column, mask | bit, cost

    @lru_cache(maxsize=None)
    def best(row, mask):
        if row == len(costs):
            return 0.
        return min(cost + best(row+1, mask2) for _, mask2, cost in choices(row, mask))

    limit = best(0, 0) + margin
    states, options = {0: 0.}, []
    for row in range(len(costs)):
        next_states, feasible = {}, set()
        for mask, prefix in states.items():
            for column, mask2, cost in choices(row, mask):
                subtotal = prefix + cost
                if subtotal + best(row+1, mask2) <= limit + EPSILON:
                    feasible.add(column)
                    next_states[mask2] = min(subtotal, next_states.get(mask2, float("inf")))
        states = next_states
        options.append(feasible)
    return options


def _association_cost(items, fit, obs, pending):
    labels = {o["appearance"] for o in items if o["appearance"] is not None}
    label = obs["appearance"]
    if labels and label is not None:
        # A conflicting geometric measurement with the same verified visual
        # identity stays on that track and is surfaced by the consensus fit.
        return .05 if label in labels else None
    region = _common_region(items + [obs])
    if region and (region[0] > region[2] or region[1] > region[3]):
        return None
    p, error, _, _ = fit
    if p is not None:
        miss = _miss(obs, p, error/2)
        if miss <= 3:
            return .4 + .75*miss
        return None
    if obs["point"] is not None:
        miss = max(_miss(o, obs["point"], obs["pointSigma"]) for o in items)
        return .4 + .75*miss if miss <= 3 else None
    if region and obs["region"] and any(o["region"] for o in items):
        return 2.
    # Any two infinite lines may cross. Do not rank anonymous assignments
    # by where their two-line intersection happens to land. An unassigned
    # third independent view can break a tie when its line fits the crossing.
    intersections = [(o, p) for o in items if (p := _intersection(o, obs)) is not None]
    if intersections:
        for old, p in intersections:
            for other in pending:
                if (other["frame"] not in (old["frame"], obs["frame"]) and other["line"] is not None
                        and distinct_paper_viewpoints(old["view"], other["view"])
                        and distinct_paper_viewpoints(obs["view"], other["view"]) and _miss(other, p) <= 2.5):
                    return .55
        return 2.5
    # The line alone supplies no discriminating evidence. An explicitly
    # unmatched choice remains within the assignment's ambiguity margin.
    return 3.8


class MultiviewSession:
    """Bounded observation-only review of one static, registered paper face.

    All frame-local IDs are scoped to their capture. Only appearanceId is a
    repeatable visual signature. Null optical centre is valid for a still.
    The producer must start a new session after arrow removal or paper motion.
    """

    def __init__(self, session_id, target_id, registration_id, *, expected_count=None,
                 developer_auto_ready=False, shaft_mm=6):
        if not all(isinstance(v, str) and v for v in (session_id, target_id)):
            raise ValueError("invalidSessionIdentity")
        if type(registration_id) not in (int, str) or registration_id == "":
            raise ValueError("invalidRegistrationVersion")
        if expected_count is not None and (type(expected_count) is not int or not 0 <= expected_count <= 6):
            raise ValueError("invalidExpectedCount")
        if not _number(shaft_mm) or not 1 <= shaft_mm <= 20 or type(developer_auto_ready) is not bool:
            raise ValueError("invalidSessionOptions")
        self.identity = (session_id, target_id, registration_id)
        self.expected_count = expected_count
        self.developer_auto_ready = developer_auto_ready
        self.shaft_mm = shaft_mm
        self.frames, self.tracks, self.pending = [], {}, {}
        self.next_track = 1
        self.accepted = 0
        self.last_timestamp = -1
        self.last_frame_status = None
        self.finished = False
        self.streak = 0
        self.stable_ids = set()

    def _reject(self, reason):
        self.last_frame_status = reason
        if reason not in ("duplicate", "stale", "finished"):
            self.streak = 0
        return self.summary()

    def observe(self, frame):
        if self.finished:
            return self._reject("finished")
        if not isinstance(frame, dict):
            return self._reject("invalidFrame")
        for name, value in zip(("sessionId", "targetId", "registrationVersion"), self.identity):
            if frame.get(name) != value or type(frame[name]) != type(value):
                return self._reject("mismatched" + name[0].upper() + name[1:])
        fid, content, timestamp = (frame.get(k) for k in ("frameId", "contentId", "timestamp"))
        if not all(isinstance(v, str) and v for v in (fid, content)) or not _number(timestamp) or timestamp < 0:
            return self._reject("invalidFrameIdentity")
        if any(f["id"] == fid or f["content"] == content for f in self.frames):
            return self._reject("duplicate")
        if timestamp <= self.last_timestamp:
            return self._reject("stale")
        try:
            image, cal = frame["image"], frame["calibration"]
            h, dual = _paper_transform(image["pixelToPaper"])
            size = image["width"], image["height"]
            registration = cal["uncertaintyNormalized"]
            if (not all(type(v) is int and v > 1 for v in size) or not _number(registration) or registration < 0):
                raise ValueError("invalidCalibration")
            view = frame.get("viewpoint")
            if view is not None and not _vector(view, 3):
                raise ValueError("invalidViewpoint")
            candidates = frame["candidates"]
            if not isinstance(candidates, list):
                raise ValueError("invalidCandidates")
            seen, signatures, measured, issues = set(), set(), [], []
            if len(candidates) > _OBSERVATIONS:
                # Do not silently truncate the selected inventory.
                issues.append({"frameId": fid, "reason": "candidateCapacity"})
            else:
                for c in candidates:
                    if not isinstance(c, dict) or not isinstance(c.get("id"), str) or not c["id"] or c["id"] in seen:
                        raise ValueError("invalidCandidateId")
                    seen.add(c["id"])
                    if c.get("ambiguousAxis") is True or all(c.get(key) is None for key in
                                                             ("axisImage", "contactImage", "regionNormalized")):
                        issues.append({"frameId": fid, "candidateId": c["id"], "reason": "ambiguousOrMissingGeometry"})
                        continue
                    o = _measurement(c, frame, h, dual, size, registration, tuple(view) if view is not None else None)
                    endpoints = tuple(sorted((o["start"], o["end"]))) if o["line"] else None
                    signature = (endpoints, o["point"], o["region"], o["appearance"])
                    if signature not in signatures:
                        signatures.add(signature)
                        measured.append(o)
        except (KeyError, TypeError, IndexError, ValueError, OverflowError) as exc:
            return self._reject(str(exc) if isinstance(exc, ValueError) else "invalidFrameGeometry")

        self.last_timestamp = timestamp
        if len(self.frames) == _HISTORY:
            expired = self.frames.pop(0)["id"]
            self.pending.pop(expired, None)
            for key, items in list(self.tracks.items()):
                self.tracks[key] = [o for o in items if o["frame"] != expired]
                if not self.tracks[key]:
                    del self.tracks[key]
        self.frames.append({"id": fid, "content": content, "issues": issues})
        self.accepted += 1
        self._associate(fid, measured, allow_birth=True)
        # Revisit ambiguous older frames using the additional constraints.
        # Each successful pass consumes at least one pending observation.
        for old in list(self.pending):
            if old != fid:
                self._associate(old, self.pending[old], allow_birth=False)
        self.last_frame_status = "accepted"
        tracks = self._track_rows()
        ids = {row["id"] for row in tracks}
        complete = (bool(tracks) and len(tracks) == self.expected_count and not self._unresolved()
                    and all(row["status"] == "stable" and row["scoreRange"][0] == row["scoreRange"][1]
                            and row["observations"][-1]["frameId"] == fid for row in tracks))
        self.streak = (self.streak+1 if ids == self.stable_ids else 1) if complete else 0
        self.stable_ids = ids
        return self.summary(tracks)

    def _associate(self, frame_id, observations, allow_birth):
        keys = [key for key, items in self.tracks.items() if not any(o["frame"] == frame_id for o in items)]
        fits = [_fit_contact(self.tracks[key]) for key in keys]
        pending = [o for group in self.pending.values() for o in group if o["frame"] != frame_id]
        costs = []
        for obs in observations:
            row = {}
            for col, key in enumerate(keys):
                cost = _association_cost(self.tracks[key], fits[col], obs, pending)
                if cost is not None:
                    row[col] = cost
            costs.append(row)
        unresolved = []
        for o, edges, options in zip(observations, costs, _partial_matches(costs)):
            if len(options) == 1 and None not in options:
                self.tracks[keys[next(iter(options))]].append(o)
            elif allow_birth and not edges and len(self.tracks) < _TRACKS:
                self.tracks[self.next_track] = [o]
                self.next_track += 1
            else:
                unresolved.append(o)
        if unresolved:
            self.pending[frame_id] = unresolved
        else:
            self.pending.pop(frame_id, None)

    def _track_rows(self):
        order = {f["id"]: i for i, f in enumerate(self.frames)}
        tracks = []
        for key, items in self.tracks.items():
            ordered = sorted(items, key=lambda o: order[o["frame"]])
            point, error, views, conflict = _fit_contact(items)
            region = _common_region(items)
            if region and (region[0] > region[2] or region[1] > region[3]):
                region, conflict = None, True
            has_identity = any(o["appearance"] or o["point"] is not None for o in items)
            stable = point is not None and error <= .045 and views >= (2 if has_identity else 3)
            status = "conflict" if conflict else "stable" if stable else "provisional"
            score_range = None
            if point is not None and not conflict:
                radius = hypot(*point)
                score_range = [score([radius+error, 0], self.shaft_mm)["points"],
                               score([max(0, radius-error), 0], self.shaft_mm)["points"]]
            def quality(o):
                if point is None:
                    return (o["point"] is None, o["registration"])
                return (o["point"] is None, _miss(o, point), o["registration"])
            tracks.append({"id": f"track-{key}", "status": status, "pointNormalized": list(point) if point else None,
                           "regionNormalized": list(region) if region else None, "uncertaintyNormalized": error,
                           "independentViews": views, "scoreRange": score_range, "bestFrameId": min(ordered, key=quality)["frame"],
                           "observations": [{"frameId": o["frame"], "candidateId": o["id"]} for o in ordered]})
        return tracks

    def _unresolved(self):
        return ([issue.copy() for f in self.frames for issue in f["issues"]] +
                [{"frameId": o["frame"], "candidateId": o["id"], "reason": "associationUnresolved"}
                 for group in self.pending.values() for o in group])

    def summary(self, tracks=None):
        tracks = self._track_rows() if tracks is None else tracks
        best = max(self.frames, key=lambda f: (sum(row["bestFrameId"] == f["id"] for row in tracks),
                   -len(f["issues"])), default=None)
        ready = self.developer_auto_ready and self.streak >= 2 and not self.finished
        return {"sessionId": self.identity[0], "targetId": self.identity[1], "registrationVersion": self.identity[2],
                "status": "review" if self.finished else "ready" if ready else "collecting", "autoReady": ready,
                "manualReviewRequired": True, "acceptedFrames": self.accepted, "historySize": len(self.frames),
                "lastFrameStatus": self.last_frame_status, "expectedCount": self.expected_count,
                "bestFrameId": best["id"] if best else None, "tracks": tracks, "unresolved": self._unresolved()}

    def finish(self):
        self.finished = True
        return self.summary()


def project(matrix, point):
    x, y = point
    a, b, c = [row[0] * x + row[1] * y + row[2] for row in matrix]
    if abs(c) < 1e-12:
        raise ValueError("Point projects to infinity")
    return [a / c, b / c]


TRUTH_KIND = "fableshot-ground-truth"
TRUTH_PROVENANCE = "manual_independent"
TRUTH_BYTES = 2 * 1024**2


def _number(value):
    return type(value) in (float, int) and -1e12 <= value <= 1e12


def _shape(value, fields):
    return isinstance(value, dict) and value.keys() == set(fields.split())


def _point(value, size):
    return (isinstance(value, list) and len(value) == 2 and
            all(_number(v) and 0 <= v <= edge - 1 for v, edge in zip(value, size)))


def _text(value):
    return isinstance(value, str) and len(value) <= 500


def _score_value(value):
    return type(value) is int and 0 <= value <= 10


def frame_identity(frame):
    """Canonical identity of an oriented photo or selected decoded video frame."""
    if not isinstance(frame, dict):
        raise ValueError("Нет идентификатора исходного кадра.")
    for field in ("media_sha256", "id"):
        if not isinstance(frame.get(field), str) or not re.fullmatch(r"[a-f0-9]{64}", frame[field]):
            raise ValueError("Для сравнения нужны SHA-256 исходного медиа и отпечаток кадра.")
    size, kind, index = frame.get("original_size"), frame.get("kind"), frame.get("index")
    if (not isinstance(size, list) or len(size) != 2 or
            not all(type(v) is int and 32 <= v <= 8192 for v in size) or size[0] * size[1] > 16_000_000 or
            type(index) is not int or not 0 <= index < 144000 or kind not in ("photo", "video")):
        raise ValueError("Некорректный размер или индекс исходного кадра.")
    timestamp = frame.get("nominal_timestamp_s")
    if (kind == "photo" and (index != 0 or timestamp is not None) or
            kind == "video" and (not _number(timestamp) or not 0 <= timestamp < 600)):
        raise ValueError("Некорректный таймкод исходного кадра.")
    return {key: frame.get(key) for key in ("media_sha256", "id", "kind", "index", "original_size", "nominal_timestamp_s")}


def _same_frame(a, b):
    return (all(a[key] == b[key] for key in a if key != "nominal_timestamp_s") and
            abs((a["nominal_timestamp_s"] or 0) - (b["nominal_timestamp_s"] or 0)) <= 1e-6)


def validate_truth(doc):
    if (not _shape(doc, "kind schema_version provenance frame inventory_complete metadata arrows") or
            doc["kind"] != TRUTH_KIND or type(doc["schema_version"]) is not int or doc["schema_version"] != 1 or
            doc["provenance"] != TRUTH_PROVENANCE or type(doc["inventory_complete"]) is not bool):
        raise ValueError("Ожидается независимый эталон Vision Lab версии 1.")
    frame = frame_identity(doc["frame"])
    if frame != doc["frame"]:
        raise ValueError("Эталон должен содержать только поля идентификатора кадра.")
    metadata = doc["metadata"]
    if (not _shape(metadata, "physical_series_id session split shaft_diameter_mm calibration_notes notes") or
            metadata["split"] not in (None, "dev", "held-out") or
            not all(_text(metadata[key]) for key in ("physical_series_id", "session", "calibration_notes", "notes"))):
        raise ValueError("Некорректные поля серии или калибровки эталона.")
    shaft = metadata["shaft_diameter_mm"]
    if shaft is not None and (not _number(shaft) or not 1 <= shaft <= 20):
        raise ValueError("Диаметр древка должен быть от 1 до 20 мм.")
    arrows = doc["arrows"]
    if not isinstance(arrows, list) or len(arrows) > 6:
        raise ValueError("В эталоне может быть до шести стрел.")
    ids, physical_ids = set(), set()
    size = frame["original_size"]
    for arrow in arrows:
        if (not _shape(arrow, "id physical_arrow_id nock spans contact score visibility") or
                not isinstance(arrow["id"], str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", arrow["id"]) or
                arrow["id"] in ids or not _text(arrow["visibility"]) or not _text(arrow["physical_arrow_id"])):
            raise ValueError("Некорректная стрела или повтор ID в эталоне.")
        ids.add(arrow["id"])
        physical = arrow["physical_arrow_id"].strip()
        if physical and physical in physical_ids:
            raise ValueError("ID физической стрелы должен быть уникален в кадре.")
        physical_ids.add(physical)
        if arrow["nock"] is not None and not _point(arrow["nock"], size):
            raise ValueError("Хвостовик за пределами исходного кадра.")
        contact = arrow["contact"]
        if (not _shape(contact, "state point") or
                contact["state"] not in ("observed", "hidden", "uncertain", "unmarked") or
                (not _point(contact["point"], size) if contact["state"] == "observed" else contact["point"] is not None)):
            raise ValueError("Проверьте видимость и координату входа.")
        spans = arrow["spans"]
        if not isinstance(spans, list) or len(spans) > 2048:
            raise ValueError("Некорректные участки оси.")
        count = 0
        for i, span in enumerate(spans):
            if (not _shape(span, "kind gap_before points") or span["kind"] not in ("observed", "uncertain", "extrapolated") or
                    span["gap_before"] not in ((None,) if not i else (None, "occluded", "unobserved")) or
                    not isinstance(span["points"], list) or not 1 <= len(span["points"]) <= 2048 or
                    not all(_point(point, size) for point in span["points"])):
                raise ValueError("Некорректная точка или тип участка оси.")
            count += len(span["points"])
        if count > 2048:
            raise ValueError("Слишком много точек оси одной стрелы.")
        verified = arrow["score"]
        if (not _shape(verified, "state value min max reason") or not _text(verified["reason"]) or
                not verified["reason"].strip() or verified["state"] not in ("exact", "range", "unknown") or
                (not _score_value(verified["value"]) if verified["state"] == "exact" else verified["value"] is not None) or
                (not (_score_value(verified["min"]) and _score_value(verified["max"]) and verified["min"] < verified["max"])
                 if verified["state"] == "range" else verified["min"] is not None or verified["max"] is not None)):
            raise ValueError("Укажите подтверждённые очки, обоснованный диапазон или причину неизвестности.")
    return doc


def _distance(a, b):
    return hypot(a[0] - b[0], a[1] - b[1])


def _association_options(edges, margin):
    """Find every association admitted by a near-optimal globally unique matching."""
    masks = (1 << len(edges)) - 1
    columns = sorted({j for row in edges for j in row})
    bits = {j: 1 << j for j in columns}

    @lru_cache(maxsize=None)
    def best(mask, excluded):
        costs = {0: 0.0}
        for j in columns:
            if bits[j] == excluded:
                continue
            updated = costs.copy()
            for used, cost in costs.items():
                for i, row in enumerate(edges):
                    bit = 1 << i
                    if bit & mask and not bit & used and j in row:
                        assigned = used | bit
                        updated[assigned] = min(updated.get(assigned, float("inf")), cost + row[j])
            costs = updated
        used, cost = min(costs.items(), key=lambda item: (-item[0].bit_count(), item[1]))
        return used.bit_count(), cost

    cardinality, cost = best(masks, 0)
    options = []
    for i, row in enumerate(edges):
        rest = masks ^ (1 << i)
        feasible = []
        for j, distance in row.items():
            count, total = best(rest, bits[j])
            if count + 1 == cardinality and total + distance <= cost + margin + EPSILON:
                feasible.append(j)
        count, total = best(rest, 0)
        if count == cardinality and total <= cost + margin + EPSILON:
            feasible.append(None)
        options.append(feasible)
    return options


def _candidate(candidate, size, index):
    if not isinstance(candidate, dict):
        raise ValueError("Некорректная строка кандидата.")

    def point(value):
        return value if _point(value, size) else None

    def located(value):
        return point(value.get("original_px")) if isinstance(value, dict) else None

    def spans(value):
        if not isinstance(value, list) or len(value) > 128:
            raise ValueError("Некорректные участки оси результата.")
        return [part for part in value if isinstance(part, list) and len(part) == 2 and all(point(p) for p in part)]

    raw_ends = candidate.get("shaft_ends")
    ends = [located(end) for end in raw_ends] if isinstance(raw_ends, list) and len(raw_ends) == 2 else []
    ends = ends if ends and all(ends) else []
    path = candidate.get("path_evidence")
    if isinstance(path, dict):
        observed, inferred = spans(path.get("observed_original_px", [])), spans(path.get("gaps_original_px", []))
        basis = "observations"
    elif "fragments_original_px" in candidate:
        observed, inferred = spans(candidate["fragments_original_px"]), [ends] if ends else []
        basis = "fragments"
    else:
        observed, inferred = [ends] if ends else [], []
        basis = "axis_estimate"
    estimated = candidate.get("predicted_score")
    exact = estimated.get("points") if isinstance(estimated, dict) else None
    exact = exact if _score_value(exact) else None
    bounds = candidate.get("predicted_score_range")
    interval = None
    if isinstance(bounds, dict) and bounds.get("status") == "bounded":
        low, high = bounds.get("min"), bounds.get("max")
        if _score_value(low) and _score_value(high) and low <= high:
            interval = [low, high]
            if exact is None and low == high:
                exact = low
    return {"index": index, "nock": point(candidate.get("anchor_original_px")), "contact": located(candidate.get("entry")),
            "exact_score": exact, "score_range": interval, "axis_ends": ends,
            "visible_spans": observed, "inferred_spans": inferred, "shaft_basis": basis}


def _segments(parts):
    for part in parts:
        for a, b in zip(part, part[1:]):
            dx, dy = b[0] - a[0], b[1] - a[1]
            length = hypot(dx, dy)
            if length > EPSILON:
                yield a, dx / length, dy / length, length


def _samples(segments):
    step = max(4, sum(segment[3] for segment in segments) / 2048)
    for (x, y), ux, uy, length in segments:
        count = min(256, ceil(length / step))
        weight = length / count
        for i in range(count):
            t = (i + .5) * weight
            yield (x + ux * t, y + uy * t), ux, uy, weight


def _segment_distance(point, segment, clipped=True):
    (x, y), ux, uy, length = segment
    dx, dy = point[0] - x, point[1] - y
    t = dx * ux + dy * uy
    if clipped:
        t = min(length, max(0, t))
    elif not -EPSILON <= t <= length + EPSILON:
        return None
    return hypot(dx - ux * t, dy - uy * t)


def _shaft_metrics(arrow, predicted, tolerance):
    visible = [span["points"] for span in arrow["spans"] if span["kind"] == "observed"]
    actual = list(_segments(visible))
    estimated = list(_segments(predicted["visible_spans"])) if predicted else []
    length = sum(segment[3] for segment in actual)
    if not visible:
        return None
    marks = [point for part in visible for point in part]
    mark_errors = [min(_segment_distance(point, segment) for segment in estimated) for point in marks] if estimated else []
    covered = distance_sum = angle_sum = 0.0
    for point, ux, uy, weight in _samples(actual):
        if not estimated:
            break
        distance, px, py = min((_segment_distance(point, segment), segment[1], segment[2]) for segment in estimated)
        distance_sum += distance * weight
        angle_sum += degrees(atan2(abs(ux * py - uy * px), abs(ux * px + uy * py))) * weight
        if distance <= tolerance:
            covered += weight
    front = visible[-1][-1]
    contact = arrow["contact"]["point"]
    # Stored spans are ordered toward the paper. Independent endpoint marks
    # also let us interpret a polyline stored in reverse.
    reverse = (contact is not None and _distance(visible[0][0], contact) < _distance(front, contact) or
               contact is None and arrow["nock"] is not None and
               _distance(visible[0][0], arrow["nock"]) > _distance(front, arrow["nock"]))
    if reverse:
        front = visible[0][0]
    assessed = wrong = unassessed = 0.0
    forward_error = beyond = None
    if predicted:
        drawing = predicted["visible_spans"] + predicted["inferred_spans"]
        if predicted["shaft_basis"] == "fragments" and predicted["inferred_spans"]:
            # The overall drawn axis already includes the fragments' domain.
            drawing = predicted["inferred_spans"]
        displayed = list(_segments(drawing))
        for point, _, _, weight in _samples(displayed):
            offsets = [d for segment in actual if (d := _segment_distance(point, segment, clipped=False)) is not None]
            if offsets:
                assessed += weight
                if min(offsets) > tolerance:
                    wrong += weight
            else:
                unassessed += weight
        if contact is not None and displayed:
            if actual:
                _, ux, uy, _ = actual[0 if reverse else -1]
                if reverse:
                    ux, uy = -ux, -uy
            else:
                start = arrow["nock"] or visible[0][0]
                dx, dy = contact[0] - start[0], contact[1] - start[1]
                norm = hypot(dx, dy)
                ux, uy = (dx / norm, dy / norm) if norm > EPSILON else (0, 0)
            if (contact[0] - front[0]) * ux + (contact[1] - front[1]) * uy >= -EPSILON and (ux or uy):
                points = [p for a, dx, dy, span_length in displayed for p in
                          (a, [a[0] + dx * span_length, a[1] + dy * span_length])]
                projection = lambda p: (p[0] - contact[0]) * ux + (p[1] - contact[1]) * uy
                predicted_front = max(points, key=lambda p: (projection(p), -_distance(p, contact)))
                forward_error, beyond = _distance(predicted_front, contact), max(0, projection(predicted_front))
    return {
        "annotated_visible_px": length, "visible_coverage": min(1.0, covered / length) if length else None,
        "centerline_mean_px": ratio(distance_sum, length) if estimated else None,
        "angle_mean_deg": ratio(angle_sum, length) if estimated else None,
        "visible_marked_points": len(marks), "marked_point_coverage": sum(e <= tolerance for e in mark_errors) / len(marks),
        "marked_point_error_mean_px": ratio(sum(mark_errors), len(mark_errors)),
        "front_visible_error_px": min((_segment_distance(front, s) for s in estimated), default=None),
        "extension_assessed_px": assessed, "extension_off_axis_fraction": ratio(wrong, assessed),
        "extension_unassessed_px": unassessed, "front_endpoint_error_px": forward_error, "beyond_contact_px": beyond,
    }


def _score_comparison(truth, predicted):
    if truth["state"] == "unknown" or predicted is None:
        return {"exact_correct": None, "absolute_error": None, "range_covers_exact": None,
                "compatible_with_truth_range": None, "covers_truth_range": None}
    exact, interval = predicted["exact_score"], predicted["score_range"]
    nominal = truth["value"]
    low, high = truth["min"], truth["max"]
    offered = interval or ([exact, exact] if exact is not None else None)
    return {
        "exact_correct": exact == nominal if exact is not None and nominal is not None else None,
        "absolute_error": abs(exact - nominal) if exact is not None and nominal is not None else None,
        "range_covers_exact": interval[0] <= nominal <= interval[1] if interval and nominal is not None else None,
        "compatible_with_truth_range": offered[0] <= high and low <= offered[1] if offered and low is not None else None,
        "covers_truth_range": offered[0] <= low and high <= offered[1] if offered and low is not None else None,
    }


def compare_truth(doc, result, *, nock_gate=12, shaft_tolerance=6, ambiguity_margin=2, overrides=None):
    """Evaluate one detector result against independent oriented-frame marks."""
    validate_truth(doc)
    if (not _number(nock_gate) or not 0 < nock_gate <= 500 or
            not _number(shaft_tolerance) or not 0 < shaft_tolerance <= 500 or
            not _number(ambiguity_margin) or not 0 <= ambiguity_margin <= 100):
        raise ValueError("Некорректные допуски сравнения.")
    if isinstance(result, dict) and "result" in result:
        result = result["result"]
    if result is None:
        raise ValueError("Выберите результат CAM для этого кадра.")
    if (not isinstance(result, dict) or type(result.get("schema_version")) is not int or result["schema_version"] != 1 or
            result.get("algorithm") not in ALGORITHMS or
            result.get("status") not in ("rejected", "not_ready", "no_supported_arrows") or
            not isinstance(result.get("candidates"), list) or len(result["candidates"]) > 24):
        raise ValueError("Ожидается штатный результат CAM01–07 версии 1.")
    identity = frame_identity(result.get("frame"))
    if not _same_frame(doc["frame"], identity):
        raise ValueError("Кадры не совпадают по SHA-256, размерам, отпечатку или таймкоду.")
    arrows = doc["arrows"]
    preds = {i: _candidate(item, identity["original_size"], i) for i, item in enumerate(result["candidates"], 1)}
    overrides = [] if overrides is None else overrides
    if not isinstance(overrides, list) or len(overrides) > len(arrows):
        raise ValueError("Некорректные ручные соответствия.")
    forced = {}
    ids = {arrow["id"] for arrow in arrows}
    for override in overrides:
        if (not _shape(override, "arrow_id prediction_index") or not isinstance(override["arrow_id"], str) or
                override["arrow_id"] not in ids or override["arrow_id"] in forced or
                type(override["prediction_index"]) is not int or override["prediction_index"] not in preds or
                override["prediction_index"] in forced.values()):
            raise ValueError("Ручное соответствие должно связывать одну стрелу с одним кандидатом.")
        forced[override["arrow_id"]] = override["prediction_index"]
    free = {j: item for j, item in preds.items() if j not in forced.values()}
    automatic = [arrow for arrow in arrows if arrow["id"] not in forced]
    edges = [{j: d for j, item in free.items() if arrow["nock"] and item["nock"] and
              (d := _distance(arrow["nock"], item["nock"])) <= nock_gate} for arrow in automatic]
    possibilities = dict(zip((arrow["id"] for arrow in automatic), _association_options(edges, ambiguity_margin)))
    rows = []
    pending = set()
    for arrow in arrows:
        key = arrow["id"]
        choices = possibilities.get(key, [])
        index = forced.get(key, choices[0] if len(choices) == 1 else None)
        if key in forced:
            status = "manual"
        elif index is not None:
            status = "matched"
        elif len(choices) > 1:
            status = "ambiguous"
            pending.update(j for j in choices if j is not None)
        elif not free or (arrow["nock"] is not None and all(item["nock"] is not None for item in free.values())):
            status = "missed"
        else:
            status = "unresolved"
        prediction = preds.get(index)
        nock, contact = arrow["nock"], arrow["contact"]["point"]
        rows.append({
            "arrow_id": key, "status": status, "prediction_index": index, "association_options": choices,
            "nock_error_px": _distance(nock, prediction["nock"]) if nock and prediction and prediction["nock"] else None,
            "shaft": _shaft_metrics(arrow, prediction, shaft_tolerance) if status in ("matched", "manual", "missed") else None,
            "contact_error_px": _distance(contact, prediction["contact"]) if contact and prediction and prediction["contact"] else None,
            "score": _score_comparison(arrow["score"], prediction),
        })
    assigned = {row["prediction_index"] for row in rows}
    exhaustive = doc["inventory_complete"] and all(row["status"] in ("matched", "manual", "missed") for row in rows)
    unassigned = [{"index": j, "status": "ambiguous" if j in pending else "false_positive" if exhaustive else "unassigned"}
                  for j in preds if j not in assigned]
    paired = [(arrow, preds[row["prediction_index"]]) for arrow, row in zip(arrows, rows) if row["prediction_index"] is not None]
    score_rows = [row["score"] for row in rows]

    def coverage(known, measured):
        return {"known": known, "evaluated": measured, "fraction": ratio(measured, known)}

    def checks(field):
        values = [item[field] for item in score_rows if item[field] is not None]
        return {"checked": len(values), "met": sum(values), "fraction": ratio(sum(values), len(values))}

    def shaft_distribution(field):
        return percentiles([row["shaft"][field] for row in rows
                            if row["shaft"] is not None and row["shaft"][field] is not None])

    return {
        "kind": "fableshot-truth-comparison", "schema_version": 1, "truth": doc, "algorithm": result["algorithm"],
        "prediction_status": result["status"], "overrides": overrides,
        "parameters": {"nock_gate_px": nock_gate, "shaft_tolerance_px": shaft_tolerance,
                       "ambiguity_margin_px": ambiguity_margin},
        "arrows": rows, "predictions": list(preds.values()), "unassigned_predictions": unassigned,
        "summary": {
            "truth_arrows": len(arrows), "predictions": len(preds),
            "association_counts": {status: sum(row["status"] == status for row in rows)
                                   for status in ("matched", "manual", "ambiguous", "unresolved", "missed")},
            "false_positives": sum(item["status"] == "false_positive" for item in unassigned) if exhaustive else None,
            "nock": coverage(sum(arrow["nock"] is not None for arrow in arrows), sum(r["nock_error_px"] is not None for r in rows)),
            "contact": coverage(sum(arrow["contact"]["state"] == "observed" for arrow in arrows),
                                sum(r["contact_error_px"] is not None for r in rows)),
            "shaft": coverage(sum(any(span["kind"] == "observed" for span in a["spans"]) for a in arrows),
                              sum(any(span["kind"] == "observed" for span in a["spans"]) and bool(p["visible_spans"])
                                  for a, p in paired)),
            "score": coverage(sum(a["score"]["state"] != "unknown" for a in arrows),
                              sum(a["score"]["state"] != "unknown" and (p["exact_score"] is not None or p["score_range"] is not None)
                                  for a, p in paired)),
            "unknown_nocks": sum(a["nock"] is None for a in arrows),
            "unknown_contacts": sum(a["contact"]["state"] != "observed" for a in arrows),
            "unknown_scores": sum(a["score"]["state"] == "unknown" for a in arrows),
            "exact_scores": checks("exact_correct"), "predicted_range_on_exact": checks("range_covers_exact"),
            "truth_range_overlap": checks("compatible_with_truth_range"), "truth_range_covered": checks("covers_truth_range"),
            "nock_error_px": percentiles([r["nock_error_px"] for r in rows if r["nock_error_px"] is not None]),
            "contact_error_px": percentiles([r["contact_error_px"] for r in rows if r["contact_error_px"] is not None]),
            "shaft_centerline_mean_px": shaft_distribution("centerline_mean_px"),
            "shaft_angle_mean_deg": shaft_distribution("angle_mean_deg"),
            "shaft_visible_coverage": shaft_distribution("visible_coverage"),
        },
    }
