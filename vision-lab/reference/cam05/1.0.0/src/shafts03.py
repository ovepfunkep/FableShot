"""Image-plane shaft reconstruction and conservative contact hypotheses."""

from collections import Counter
from dataclasses import dataclass, replace

import cv2 as cv
import numpy as np

from contact03 import overlap_at_disappearance, strip_interval
from shafts02 import runs
from vision import transform


STEP = 1.5  # working pixels along a trace
OFFSETS = np.arange(-23, 24)
CENTER = len(OFFSETS) // 2
MAX_TRACKS = 24
MAX_FRAGMENTS = 120
LAB_SUM = np.ones((1, 3), np.float32)


@dataclass
class Fragment:
    points: np.ndarray
    width: float
    contrast: float
    color: np.ndarray
    support: float


@dataclass
class Track:
    parts: list
    origin: np.ndarray
    axis: np.ndarray
    ends: np.ndarray
    residual: float
    width: float
    contrast: float
    color: np.ndarray
    support: float
    length: float


def normal(axis):
    return np.array([-axis[1], axis[0]])


def fit(parts):
    points = np.vstack([part.points for part in parts])
    dx, dy, x, y = cv.fitLine(points.astype(np.float32), cv.DIST_HUBER, 0, .01, .01).ravel()
    origin, axis = np.array([x, y]), np.array([dx, dy], dtype=float)
    axis /= np.linalg.norm(axis)
    if axis[np.argmax(abs(axis))] < 0:
        axis = -axis
    offsets = points - origin
    progress = offsets @ axis
    ends = origin + np.array([progress.min(), progress.max()])[:, None] * axis
    weights = [len(part.points) for part in parts]
    return Track(parts, origin, axis, ends, float(np.quantile(abs(offsets @ normal(axis)), .9)),
                 float(np.average([p.width for p in parts], weights=weights)),
                 float(np.average([p.contrast for p in parts], weights=weights)),
                 np.average([p.color for p in parts], axis=0, weights=weights),
                 float(np.average([p.support for p in parts], weights=weights)), float(np.ptp(progress)))


def line_seeds(lab):
    """Keep separate budgets for short fine lines and longer, coarser strokes."""
    lsd = cv.createLineSegmentDetector(cv.LSD_REFINE_STD)
    for scale, quota in ((1.0, 115), (.65, 75)):
        layer = lab if scale == 1 else cv.resize(lab, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)
        light, a, b = cv.split(layer)
        edges = cv.Canny(light, 14, 43)
        for channel in (a, b):
            edges |= cv.Canny(channel, 12, 35)
        hough = cv.HoughLinesP(edges, 1, np.pi / 360, 20, minLineLength=17, maxLineGap=5)
        segments = lsd.detect(light)[0]
        for source, budget in ((hough, quota), (segments, quota // 2)):
            if source is None:
                continue
            pairs = source.reshape(-1, 2, 2).astype(float) / scale
            lengths = np.linalg.norm(pairs[:, 1] - pairs[:, 0], axis=1)
            for i in np.argsort(-lengths, kind="stable")[:budget]:
                if lengths[i] >= 20:
                    yield pairs[i], lengths[i]


def sections(lab, centers, axis):
    lattice = centers[:, None, :] + OFFSETS[:, None] * normal(axis)
    mx, my = (lattice[:, :, i].astype(np.float32) for i in range(2))
    height, width = lab.shape[:2]
    present = (mx >= 0) & (mx <= width - 1) & (my >= 0) & (my <= height - 1)
    return cv.remap(lab, mx, my, cv.INTER_LINEAR).astype(np.float32), present


def leading_support(mask):
    """Length of the initial true run in each row."""
    first_false = np.argmin(mask, axis=1)
    return np.where((first_false == 0) & mask[:, 0], mask.shape[1], first_false)


def lab_dot(first, second):
    """Pointwise three-channel dot product on sampled Lab sections."""
    if first.ndim == 3 and first.size:
        return cv.transform(first * second, LAB_SUM)
    return np.einsum("...i,...i->...", first, second)


def ridge(colors, present, search):
    """Find a narrow, centered strip bounded by two opposed Lab edges."""
    centers = CENTER + np.arange(-search, search + 1)
    start, stop = CENTER - search, CENTER + search + 1
    core = colors[:, start:stop]
    flanks = (colors[:, :-1] + colors[:, 1:]) * .5
    best = np.zeros(core.shape[:2], np.float32)
    width = np.zeros_like(best)
    strength = np.zeros_like(best)
    for radius in (2, 3, 4, 5, 6, 8, 10):
        left = flanks[:, start-radius-1:stop-radius-1]
        right = flanks[:, start+radius:stop+radius]
        delta = core - (left + right) * .5
        mag2 = lab_dot(delta, delta)
        mag = np.sqrt(mag2)
        left_depth = lab_dot(core - left, delta)
        right_depth = lab_dot(core - right, delta)
        # A step at a ring or paper edge has only one opposing flank.
        balanced = np.minimum(left_depth, right_depth) > .53 * mag2
        gap = left - right
        balanced &= np.sqrt(lab_dot(gap, gap)) < np.maximum(14, 1.15 * mag)
        rows, columns = np.nonzero(present[:, start-radius-1:stop-radius-1] & present[:, start+radius+1:stop+radius+1]
                                  & balanced & (mag >= 8))
        if not len(rows):
            continue
        # Use the first half-height crossing on each side to avoid counting a nearby ridge twice.
        offsets = centers[columns, None]
        chosen_core = core[rows, columns]
        chosen_delta = delta[rows, columns]
        threshold = .56 * mag2[rows, columns, None]
        inside, edge_slope = [], []
        for side in (-1, 1):
            band = colors[rows[:, None], offsets + side * np.arange(1, radius + 1)]
            projection = np.einsum("nrc,nc->nr", chosen_core[:, None] - band, chosen_delta)
            inside.append(leading_support(projection < threshold))
            edge_slope.append(np.maximum(projection[:, 0], np.diff(projection, axis=1).max(axis=1)))
        a, b = inside
        diameter = a + b + 1
        valid = ((a < radius) & (b < radius) & (abs(a - b) <= 2)
                 & (diameter <= 15) & (radius - np.maximum(a, b) <= 4))
        valid &= np.minimum(*edge_slope) >= .23 * mag2[rows, columns]
        contrast = mag[rows, columns]
        value = contrast / (1 + .26 * abs(a - b) + .09 * (radius * 2 - diameter))
        better = valid & (value > best[rows, columns])
        key = rows[better], columns[better]
        best[key], width[key], strength[key] = value[better], diameter[better], contrast[better]
    # Prefer the predicted center for ties and for nearly equivalent responses.
    selected = np.argmax(best - .55 * abs(centers - CENTER), axis=1)
    rows = np.arange(len(colors))
    return centers[selected] - CENTER, width[rows, selected], strength[rows, selected], core[rows, selected]


def on_face(matrix, points):
    homogeneous = np.column_stack((points, np.ones(len(points)))) @ matrix.T
    return np.linalg.norm(homogeneous[:, :2], axis=1) <= 1.045 * abs(homogeneous[:, 2])


def printed_arc(matrix, ends, width):
    points = ends[0] + np.linspace(0, 1, 7)[:, None] * (ends[1] - ends[0])
    radii = np.linalg.norm(transform(matrix, points), axis=1)
    ring = round(radii[3] * 10) / 10
    return width <= 5 and .1 <= ring <= 1 and np.max(abs(radii - ring)) < .018


def overlapping(a, b):
    along = np.sort((b.ends - a.ends[0]) @ a.axis)
    lo, hi = max(0, along[0]), min(a.length, along[1])
    return lo, hi, along


def duplicate(a, b):
    if abs(a.axis @ b.axis) < .997:
        return False
    lo, hi, _ = overlapping(a, b)
    shared = hi - lo
    if shared < max(12, .55 * min(a.length, b.length)):
        return False
    sample = a.ends[0] + np.array([lo, hi])[:, None] * a.axis
    error = abs((sample - b.origin) @ normal(b.axis))
    return error.max() <= max(1.35, .22 * min(a.width, b.width))


def fragments_for_seed(lab, pair, length, rejected):
    axis = (pair[1] - pair[0]) / length
    positions = np.arange(-28, length + 29, STEP)
    centers = pair[0] + positions[:, None] * axis
    colors, present = sections(lab, centers, axis)
    shifts, widths, contrasts, ink = ridge(colors, present, search=7)
    supported = widths > 0
    found = []
    for start, stop in runs(supported, 4):
        if (stop - start) * STEP < 23 or min(positions[stop - 1], length) - max(positions[start], 0) < 14:
            continue
        mask = supported[start:stop]
        if mask.mean() < .72:
            continue
        index = np.flatnonzero(mask) + start
        points = centers[index] + shifts[index, None] * normal(axis)
        width = float(np.median(widths[index]))
        stable = abs(widths[index] - width) <= max(1, width * .50)
        if stable.mean() < .67:
            rejected["unstable_width"] += 1
            continue
        part = Fragment(points[stable], width, float(np.median(contrasts[index])),
                        np.median(ink[index], axis=0), float(mask.mean()))
        track = fit([part])
        if track.residual > max(1.35, .26 * width):
            rejected["line_fit_residual"] += 1
        else:
            found.append(track)
    if not found:
        rejected["no_balanced_strip"] += 1
    return found


def join(a, b):
    """Return a compatible pair and its gap. Check individual ends against one axis."""
    if abs(a.axis @ b.axis) < .9975 or max(a.width, b.width) > min(a.width, b.width) * 1.6 + 1:
        return None, "shape_mismatch"
    lo, hi, along = overlapping(a, b)
    gap = max(lo - hi, 0)
    if gap > min(86, max(34, 10 * min(a.width, b.width), .62 * min(a.length, b.length))):
        return None, "gap_too_long"
    # Parallel tracks must share a centerline at both far ends, even if they converge at the gap.
    limit = max(1.7, .28 * min(a.width, b.width))
    if hi - lo >= min(a.length, b.length) * .55 and not duplicate(a, b):
        return None, "separate_overlapping_axes"
    # With a positive gap, extrapolate to its midpoint and compare the actual centers there.
    middle = (lo + hi) / 2
    point = a.ends[0] + middle * a.axis
    if abs((point - b.origin) @ normal(b.axis)) > limit:
        return None, "axis_offset"
    if gap and max(abs((b.ends - a.origin) @ normal(a.axis)).max(),
                   abs((a.ends - b.origin) @ normal(b.axis)).max()) > max(3, 1.8 * limit):
        return None, "axis_offset"
    if gap > 0 and (np.linalg.norm(a.color - b.color) > 46 or
                    max(a.contrast, b.contrast) > 5 * min(a.contrast, b.contrast)):
        return None, "appearance_mismatch"
    combined = fit(a.parts + b.parts)
    if any(max(abs((t.ends - combined.origin) @ normal(combined.axis))) > limit for t in (a, b)):
        return None, "axis_offset"
    if combined.residual > limit or len(combined.parts) > 16:
        return None, "line_fit_residual"
    # The side key identifies competing continuations of the same end.
    side_a = int(np.mean(along) >= a.length / 2)
    side_b = int((a.origin - b.origin) @ b.axis >= 0)
    return (combined, gap, side_a, side_b), None


def reconstruct(seeds, rejected):
    tracks = []
    for candidate in sorted(seeds, key=lambda t: -t.length * t.support / (1 + t.residual)):
        if any(duplicate(existing, candidate) for existing in tracks):
            rejected["duplicate_strip"] += 1
        elif len(tracks) < MAX_FRAGMENTS:
            tracks.append(candidate)
        else:
            rejected["fragment_budget"] += 1
    competing = set()
    # Refit after each disjoint set of joins. If two distinct continuations compete at
    # an end, leave it unresolved even if one of them has somewhat stronger contrast.
    for _ in range(5):
        links, degrees = [], Counter()
        for i, a in enumerate(tracks):
            for j in range(i + 1, len(tracks)):
                b = tracks[j]
                if (abs(a.axis @ b.axis) < .9975 or np.linalg.norm(a.ends.mean(axis=0) - b.ends.mean(axis=0)) >
                        (a.length + b.length) / 2 + 88 or abs((b.origin - a.origin) @ normal(a.axis)) > 12):
                    continue
                link, reason = join(a, b)
                if link is None:
                    rejected[reason] += 1
                    continue
                combined, gap, side_a, side_b = link
                ka, kb = (i, side_a), (j, side_b)
                degrees.update((ka, kb))
                links.append((gap, ka, kb, combined))
        used, merged = set(), []
        for _, ka, kb, combined in sorted(links, key=lambda item: item[0]):
            i, j = ka[0], kb[0]
            if degrees[ka] > 1 or degrees[kb] > 1:
                competing.update(id(part) for track in (tracks[i], tracks[j]) for part in track.parts)
                rejected["competing_continuations"] += 1
            elif i not in used and j not in used:
                used.update((i, j))
                merged.append(combined)
        if not merged:
            break
        tracks = [track for i, track in enumerate(tracks) if i not in used] + merged
    return tracks, competing


def complete_profile(lab, track):
    height, width = lab.shape[:2]
    diagonal = np.hypot(width, height)
    positions = np.arange(-diagonal, diagonal + STEP, STEP)
    centers = track.origin + positions[:, None] * track.axis
    inside = ((centers >= 0) & (centers <= [width - 1, height - 1])).all(axis=1)
    positions, centers = positions[inside], centers[inside]
    colors, present = sections(lab, centers, track.axis)
    shifts, widths, contrasts, ink = ridge(colors, present, search=1)
    narrow = ((widths > 0) & (abs(widths - track.width) <= max(2, .60 * track.width))
              & (np.linalg.norm(ink - track.color, axis=1) < np.maximum(31, .75 * contrasts)))
    spans = [(a, b) for a, b in runs(narrow, 4) if (b - a) * STEP >= 13 and narrow[a:b].mean() >= .68]
    return positions, centers, colors, present, shifts, widths, narrow, spans


def tail_evidence(track, colors, present, narrow, end, inward):
    """Detect local widening with a chromatic, tapered or soft profile of any hue."""
    indices = end + inward * np.arange(-12, 27)
    indices = indices[(indices >= 0) & (indices < len(colors))]
    if len(indices) < 20:
        return False
    profile, valid = colors[indices], present[indices]
    inner = min(9, max(3, round(track.width / 2) + 2))
    outer = min(19, inner + 8)
    left = profile[:, CENTER - outer:CENTER - outer + 3].mean(axis=1)
    right = profile[:, CENTER + outer - 2:CENTER + outer + 1].mean(axis=1)
    center = profile[:, CENTER]
    delta = center - (left + right) * .5
    power = np.sum(delta ** 2, axis=1)
    contrast = np.sqrt(power)
    bilateral = (np.einsum("ij,ij->i", center - left, center - right) > .54 * power)
    side_colors = profile[:, [CENTER - inner, CENTER + inner]]
    fill = np.einsum("ijk,ik->ij", side_colors - (left + right)[:, None] * .5, delta)
    wide = (fill.min(axis=1) > .40 * power) & bilateral & (contrast >= 15)
    wide &= valid[:, CENTER - outer] & valid[:, CENTER + outer]
    chroma = np.linalg.norm(center[:, 1:] - track.color[1:], axis=1)
    gradients = np.linalg.norm(np.diff(profile[:, CENTER - outer:CENTER + outer + 1], axis=1), axis=2)
    soft = gradients.max(axis=1) < contrast * .55
    for a, b in runs(wide, 2):
        if (b - a < 5 or b > 31 or wide[a:b].mean() < .72 or
                np.count_nonzero(narrow[indices[b:b+15]]) < 6):
            continue
        # A bright or dark fin can also taper into the shaft without chromatic change.
        shoulder = fill[a:b, :].min(axis=1) / power[a:b].clip(1)
        taper = shoulder[:max(2, (b-a)//2)].mean() - shoulder[-2:].mean() > .15
        if taper or np.count_nonzero(wide[a:b] & ((chroma[a:b] >= 13) | soft[a:b])) >= 4:
            return True
    return False


def terminal(matrix, track, profile, end, inward, tail, competing):
    _, centers, colors, present, shifts, widths, narrow, spans = profile
    inside = end + inward * np.arange(10)
    outside = end - inward * np.arange(1, 13)
    if outside.min() < 0 or outside.max() >= len(centers):
        return None, "frame_clipped", False
    # Look along the full image line in both directions. Far support cannot turn a gap
    # into a contact merely because it lies beyond the seed or a fixed look-ahead.
    other_side = any(b - 1 < end - 3 if inward == 1 else a > end + 3 for a, b in spans)
    if other_side or np.count_nonzero(narrow[outside]) >= 3:
        return None, "shaft_continues", False
    if competing:
        return None, "competing_continuations", False
    if tail:
        return None, "widened_tail", False
    if not present[np.ix_(outside, [CENTER - 10, CENTER + 10])].all():
        return None, "frame_clipped", False
    if inside.min() < 0 or inside.max() >= len(centers) or narrow[inside].sum() < 7 or narrow[outside[:5]].any():
        return None, "weak_termination", False
    flank = min(13, max(5, round(track.width / 2) + 3))
    left, right = colors[:, CENTER - flank], colors[:, CENTER + flank]
    near, far = inside[2:7], outside[3:9]
    left_jump = np.median(left[far], axis=0) - np.median(left[near], axis=0)
    right_jump = np.median(right[far], axis=0) - np.median(right[near], axis=0)
    if (left_jump @ right_jump > 120 or max(np.linalg.norm(left_jump), np.linalg.norm(right_jump)) > 31):
        return None, "background_boundary_or_occlusion", False
    strength = np.linalg.norm(colors[far, CENTER] - (left[far] + right[far]) * .5, axis=1)
    if np.median(strength) > max(10, .45 * track.contrast):
        return None, "background_boundary_or_occlusion", False
    point = centers[end] + shifts[end] * normal(track.axis) - .5 * inward * STEP * track.axis
    if not on_face(matrix, point[None])[0]:
        return None, "outside_target", False
    # A compact mark next to a narrowing shaft is stronger than a blank cutoff.
    # Neither a mark nor a taper alone establishes direction for a bare shaft.
    taper = np.median(widths[inside[:3]]) <= np.median(widths[inside[3:]]) - 1
    near_outside = outside[:3]
    mark_strength = np.linalg.norm(colors[near_outside, CENTER] - (left[near_outside] + right[near_outside]) * .5, axis=1)
    puncture = mark_strength.max() > 19 and np.median(strength) < 9 and not narrow[near_outside].any()
    return point, "taper_and_local_mark" if taper and puncture else "clean_cutoff", bool(taper and puncture)


def occluded_contact(track, profile, end, inward, blockers, directed, step=STEP):
    positions, centers, colors, present, shifts, _, narrow, _ = profile
    origin = centers[end] + shifts[end] * normal(track.axis)
    direction = -inward * track.axis
    margin = max(2.5, track.residual + step)
    intervals = []
    for blocker in blockers:
        if blocker is track:
            continue
        for part in blocker.parts:
            # Only measured support may obscure the candidate. A reconstructed
            # bridge through a gap contributes no opaque pixels.
            ends = part.points[0], part.points[-1]
            half_width = part.width / 2 + max(.75, blocker.residual)
            observed = strip_interval(origin, direction, ends, half_width)
            if observed is None or observed[1] < 0:
                continue
            lo, hi = observed
            mid = origin + max(0, (max(lo, 0) + hi) / 2) * direction
            along = (part.points - mid) @ blocker.axis
            if np.min(abs(along)) <= 2 * step:
                expanded = strip_interval(origin, direction, ends, half_width + margin)
                if expanded is not None:
                    intervals.append(expanded)
    overlap = overlap_at_disappearance(intervals, margin)
    if overlap is None:
        return None
    if not directed:
        return {"reason": "overlap_without_direction"}

    lo, hi = overlap
    # Support just before the overlap plus an observable, clear patch beyond it
    # bound the hidden contact. A target ring or a drop in contrast is not a bound.
    progress = (positions - positions[end]) * -inward
    approach = np.flatnonzero((progress <= 0) & (progress >= -10 * step))
    clear = np.flatnonzero((progress >= hi + margin) & (progress < hi + margin + 9 * step))
    if len(approach) < 8 or narrow[approach].sum() < 7 or len(clear) < 8 or narrow[clear].sum() > 1:
        return {"reason": "no_clear_exit_from_overlap"}
    ink = np.median(colors[approach[narrow[approach]], CENTER], axis=0)
    flank = min(16, max(5, round(track.width / 2) + 3))
    left, middle, right = (colors[clear, CENTER + i] for i in (-flank, 0, flank))
    background = (left + right) * .5
    expected = np.linalg.norm(background - ink, axis=1)
    observable = ((expected >= max(18, track.contrast * .35)) &
                  (np.linalg.norm(left - right, axis=1) < np.maximum(12, expected * .42)) &
                  (np.linalg.norm(middle - background, axis=1) < np.maximum(7, expected * .23)))
    observable &= present[np.ix_(clear, [CENTER - flank, CENTER, CENTER + flank])].all(axis=1)
    if observable.sum() < 7 or not observable[:2].all():
        return {"reason": "no_clear_exit_from_overlap"}

    start = min(0, max(lo, -margin)) - margin
    stop = hi + margin
    lateral = margin + max(abs(start), stop) * track.residual / max(30, track.length)
    perp = normal(track.axis) * lateral
    first, last = origin + start * direction, origin + stop * direction
    return {"reason": "bounded_shaft_overlap", "corners_work_px": [first - perp, last - perp, last + perp, first + perp]}


def inspect_track(lab, matrix, track, competing, blockers):
    profile = complete_profile(lab, track)
    positions, _, colors, present, _, _, narrow, spans = profile
    limits = (track.ends - track.origin) @ track.axis
    aligned = [(a, b) for a, b in spans if positions[a] <= limits[1] + 8 and positions[b-1] >= limits[0] - 8]
    projections = [(part.points - track.origin) @ track.axis for part in track.parts]
    intervals = sorted((points.min(), points.max()) for points in projections)
    far_end, largest_gap = intervals[0][1], 0.
    for lo, hi in intervals[1:]:
        largest_gap = max(largest_gap, lo - far_end)
        far_end = max(far_end, hi)
    evidence = {"end_reasons": ["weak_termination"] * 2, "tail_cues": [False, False],
                "merge_reason": "aligned_consistent_fragments" if len(track.parts) > 1 else "single_fragment",
                "fragment_count": len(track.parts), "fit_p90_work_px": round(track.residual, 3),
                "width_work_px": round(track.width, 2), "max_gap_work_px": round(float(largest_gap), 2)}
    alternatives, entry = [], None
    if aligned:
        ends = [aligned[0][0], aligned[-1][1] - 1]
        tail = [tail_evidence(track, colors, present, narrow, end, inward) for end, inward in zip(ends, (1, -1))]
        evidence["tail_cues"] = tail
        terminals = []
        for i, (end, inward) in enumerate(zip(ends, (1, -1))):
            result = terminal(matrix, track, profile, end, inward, tail[i], competing)
            directed = tail[1 - i] and not tail[i]
            if result[1] in ("weak_termination", "clean_cutoff", "taper_and_local_mark", "background_boundary_or_occlusion"):
                occlusion = occluded_contact(track, profile, end, inward, blockers, directed)
                if occlusion is not None:
                    result = None, occlusion["reason"], False
                    evidence["occlusion"] = occlusion
            if directed and result[1] in ("background_boundary_or_occlusion", "weak_termination", "frame_clipped"):
                evidence["occlusion"] = {"reason": result[1]}
            terminals.append(result)
        evidence["end_reasons"] = [reason for _, reason, _ in terminals]
        for i, (point, reason, marked_taper) in enumerate(terminals):
            if point is None:
                continue
            other, _, other_marked = terminals[1 - i]
            if tail[1 - i] or (marked_taper and not other_marked and other is not None):
                entry = point
                evidence["entry_reason"] = "opposite_tail_cue" if tail[1 - i] else "asymmetric_contact_cue"
                break
            alternatives.append((point, reason))
        if entry is not None:
            alternatives.clear()
            evidence.pop("occlusion", None)
        # Include matching connected support that extends beyond the seed fragments.
        observed = positions[ends]
        extent = np.array([min(limits[0], observed[0]), max(limits[1], observed[1])])
        track.ends = track.origin + extent[:, None] * track.axis
        evidence["continued_beyond_seed"] = bool(np.max(abs(extent - limits)) > 9)
    bounded = "corners_work_px" in evidence.get("occlusion", {})
    if bounded:
        alternatives.clear()
    evidence["entry_state"] = ("hypothesis" if entry is not None else "occluded" if bounded else
                               "ambiguous" if alternatives else "unresolved")
    return entry, alternatives, evidence


def detect_shafts(working, matrix):
    lab = cv.cvtColor(working, cv.COLOR_BGR2LAB)
    rejected = Counter()
    seeds = []
    proposals = 0
    for pair, length in line_seeds(lab):
        proposals += 1
        seeds.extend(fragments_for_seed(lab, pair, length, rejected))
    tracks, competing = reconstruct(seeds, rejected)
    relevant = []
    for track in tracks:
        samples = track.ends[0] + np.linspace(0, 1, 33)[:, None] * (track.ends[1] - track.ends[0])
        if not on_face(matrix, samples).any():
            rejected["outside_target"] += 1
        elif printed_arc(matrix, track.ends, track.width):
            rejected["follows_printed_ring"] += 1
        elif track.length >= 35 and (track.contrast >= 13 or track.length >= 58):
            relevant.append(track)
        else:
            rejected["short_or_weak_trace"] += 1
    kept = []
    for track in sorted(relevant, key=lambda t: -t.length * t.support / (1 + t.residual)):
        if any(duplicate(previous, track) for previous in kept):
            rejected["duplicate_strip"] += 1
            continue
        if len(kept) == MAX_TRACKS:
            rejected["track_budget"] += 1
            continue
        kept.append(track)
    result = []
    for track in kept:
        entry, alternatives, evidence = inspect_track(lab, matrix, track,
            any(id(part) in competing for part in track.parts), kept)
        rank = min(.55, track.length / 340) + .25 * track.support + min(.10, track.contrast / 280)
        result.append((track, min(1., rank + .10 * (entry is not None)), entry, alternatives, evidence))
    return result, {"line_proposals": proposals, "supported_fragments": len(seeds), "rejection_events": dict(rejected)}


@dataclass
class TailSeed:
    center: np.ndarray
    scale: float
    strength: float
    axis: np.ndarray | None = None
    source: str = "peak"
    direction_support: float = 0.
    spine_extent: float = 0.


def collar_seeds(working, lab):
    """Split compact chromatic components at local hue boundaries, then look for collars."""
    hue, saturation, light = cv.split(cv.cvtColor(working, cv.COLOR_BGR2HSV))
    sat_floor = max(60, float(np.quantile(saturation, .5)))
    foreground = ((saturation > sat_floor) & (light > 45)).astype(np.uint8)
    hue_values = np.arange(256)
    kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, (5, 5))
    seeds = []
    for angle in range(0, 180, 9):
        delta = abs((hue_values - angle + 90) % 180 - 90)
        mask = cv.LUT(hue, (delta <= 9).astype(np.uint8)) & foreground
        mask = cv.morphologyEx(mask, cv.MORPH_OPEN, kernel)
        _, components, stats, _ = cv.connectedComponentsWithStats(mask)
        for i, (x, y, width, height, area) in enumerate(stats[1:], 1):
            if not (95 <= area <= 3900 and 8 <= min(width, height) and max(width, height) <= 93):
                continue
            ys, xs = np.nonzero(components[y:y + height, x:x + width] == i)
            points = np.column_stack((xs + x, ys + y)).astype(float)
            center = points.mean(axis=0)
            covariance = (points - center).T @ (points - center) / len(points)
            variance, vectors = np.linalg.eigh(covariance)
            short, long = np.sqrt(variance)
            if long / short < 1.16 or long / short > 4:
                continue
            axis = vectors[:, 1]
            perp = normal(axis)
            tone = np.median(lab[ys + y, xs + x], axis=0)
            ends = center + np.array([-1, 1])[:, None, None, None] * axis * (
                np.linspace(1.7, 4.1, 12)[None, :, None, None] * long)
            lattice = ends + np.linspace(-1., 1., 9)[None, None, :, None] * short * perp
            colors = sample_lab(lab, lattice)
            # A collar is brighter or markedly different from its nock, and
            # concentrated on the projected axis, not an entire blank flank.
            inner = colors[:, :, 3:6].mean(axis=2)
            outer = colors[:, :, [0, 8]].mean(axis=2)
            distinction = np.linalg.norm(inner - tone, axis=2)
            brightness = inner[:, :, 0] - tone[0]
            compact = np.linalg.norm(inner - outer, axis=2)
            quality = np.maximum(0, brightness) * .48 + .42 * compact + .13 * distinction
            side, step = np.unravel_index(np.argmax(quality), quality.shape)
            if quality[side, step] < 34 or compact[side, step] < 17 or brightness[side, step] < 16:
                continue
            forward = axis * (-1 if side == 0 else 1)
            collar = ends[side, step, 0].copy()
            seeds.append(TailSeed(collar, float(short), float(quality[side, step]), forward, "component"))
    kept = []
    for seed in sorted(seeds, key=lambda a: -a.strength):
        if not any(np.linalg.norm(seed.center - other.center) < 26 for other in kept):
            kept.append(seed)
    return kept[:32]


def compact_collar(lab, seed):
    """Find a dark/colored nock lobe beside a compact light or pale collar."""
    sigma = seed.scale
    center = sample_lab(lab, seed.center[None])[0]
    if center[0] < 185 or sigma < 3:
        return None
    radius = round(sigma * 4)
    x, y = seed.center.astype(int)
    height, width = lab.shape[:2]
    if not (radius <= x < width - radius and radius <= y < height - radius):
        return None
    chip = lab[y-radius:y+radius+1, x-radius:x+radius+1].astype(np.float32)
    similar = (chip[..., 0] >= center[0] - 20) & (np.linalg.norm(chip[..., 1:] - center[1:], axis=2) < 22)
    _, regions, stats, _ = cv.connectedComponentsWithStats(similar.astype(np.uint8))
    region = regions[radius, radius]
    left, top, wide, high, area = stats[region]
    if (region == 0 or not 1.8 * sigma ** 2 <= area <= 14 * sigma ** 2 or
            min(left, top) < 1 or max(left + wide, top + high) > 2 * radius or
            max(wide, high) > 1.6 * min(wide, high)):
        return None
    yy, xx = np.nonzero(regions == region)
    shape = np.linalg.eigvalsh(np.cov(np.stack((xx, yy))))
    if shape[1] > 3.1 * max(.25, shape[0]):
        return None
    yp, xp = np.ogrid[-radius:radius+1, -radius:radius+1]
    collar_flanks = (xp*xp + yp*yp >= (1.7 * sigma)**2) & (xp*xp + yp*yp <= (3.4 * sigma)**2)
    if center[0] - np.median(chip[..., 0][collar_flanks]) < 43:
        return None
    axis = COARSE_AXES
    perp = COARSE_NORMALS
    positions = np.arange(3.3, 12.4, .67) * sigma
    offsets = np.arange(-4, 5) * sigma * 1.17
    lattice = (seed.center + axis[:, None, None] * positions[None, :, None, None] +
               perp[:, None, None] * offsets[None, None, :, None])
    profile = sample_lab(lab, lattice)
    middle = profile[:, :, 3:6].mean(axis=2)
    sides = profile[:, :, [0, 1, 7, 8]].mean(axis=2)
    darkness = np.clip(center[0] - 55 - middle[:, :, 0], 0, 130)
    saturation = np.linalg.norm(middle[:, :, 1:] - 128, axis=2)
    chroma = np.linalg.norm(middle[:, :, 1:] - sides[:, :, 1:], axis=2)
    separation = np.minimum(profile[:, :, :2, 0].mean(axis=2), profile[:, :, -2:, 0].mean(axis=2)) - middle[:, :, 0]
    response = np.sqrt(darkness * saturation) + .4 * chroma + .3 * np.clip(separation, -30, 70)
    score = response[:, 1:10].mean(axis=1)
    best = int(np.argmax(score))
    opposite = (best + len(axis) // 2) % len(axis)
    if score[best] < 63 or score[best] - score[opposite] < 14:
        return None
    return TailSeed(seed.center, sigma, float(score[best]), -axis[best], "collar")


def tail_spine(lab, seed):
    """Find an elongated continuation of the collar's local material."""
    angles = np.radians(np.arange(-28, 29))
    axes = np.cos(angles)[:, None] * seed.axis + np.sin(angles)[:, None] * normal(seed.axis)
    normals = axes[:, ::-1] * [-1, 1]
    distance = np.arange(3.4, 45.6, .84) * seed.scale
    offsets = np.array([-4.4, -3, -2, -1, -.34, 0, .34, 1, 2, 3, 4.4]) * seed.scale
    lattice = (seed.center + axes[:, None, None] * distance[None, :, None, None] +
               normals[:, None, None] * offsets[None, None, :, None])
    colors = sample_lab(lab, lattice)
    origin_tone = sample_lab(lab, seed.center[None])[0]
    core = colors[:, :, 4:7].mean(axis=2)
    flank = colors[:, :, [1, 2, 8, 9]].mean(axis=2)
    same_tone = np.linalg.norm(core[:, :, 1:] - origin_tone[1:], axis=2) < 32
    light = np.clip((core[:, :, 0] - origin_tone[0] + 95) / 50, 0, 1)
    contrast = np.clip(core[:, :, 0] - flank[:, :, 0] - 8, 0, 45)
    stable = np.minimum(colors[:, :, 2, 0], colors[:, :, 8, 0]) < core[:, :, 0] - 8
    response = contrast * same_tone * light * stable
    weights = 1 + .005 * distance
    strength = response @ weights / weights.sum()
    best = int(np.argmax(strength))
    if strength[best] >= 6 and (response[best] > 9).sum() >= 8:
        seed.axis = axes[best]
        seed.direction_support = float(strength[best])
        seed.spine_extent = float(distance[np.flatnonzero(response[best] > 9)[-1]])
    return seed


def tail_seeds(lab):
    """Find compact intensity or chroma changes at several blur scales.

    A component may contribute several local maxima, including separate collars
    on overlapping vanes. A maximum by itself says nothing about arrow count.
    """
    candidates = []
    image = lab.astype(np.float32)
    window = np.ones((5, 5), np.uint8)
    for sigma in (2., 3.5, 6., 10.):
        middle = cv.GaussianBlur(image, (0, 0), sigma)
        surrounding = cv.GaussianBlur(middle, (0, 0), 1.65 * sigma)
        delta = middle - surrounding
        light, a, b = cv.split(delta)
        weighted_a, weighted_b = a.astype(np.float64) * 1.3, b.astype(np.float64) * 1.3
        energy = np.sqrt(light.astype(np.float64) ** 2 + weighted_a ** 2 + weighted_b ** 2).astype(np.float32)
        contrast_floor = max(6., float(np.quantile(energy, .94)))
        # Local scale-space peaks on the chroma components and on bright or
        # dark collars. Penalize the elongated response of a single hard edge.
        contours = cv.cornerEigenValsAndVecs(middle[:, :, 0].copy(), 9, 3)
        luma = np.minimum(1, contours[:, :, 1] / np.maximum(.25, .16 * contours[:, :, 0]))
        chroma = np.sqrt(a * a + b * b)
        energy *= np.maximum(.3 + .7 * luma, np.minimum(1, chroma / np.maximum(1, .6 * energy)))
        y, x = np.where((energy >= contrast_floor) & (energy == cv.dilate(energy, window)))
        order = np.argsort(-energy[y, x], kind="stable")[:160]
        candidates.extend(TailSeed(np.array([x[i], y[i]], dtype=float), sigma, float(energy[y[i], x[i]]))
                          for i in order)
    seeds, cells = [], Counter()
    for seed in sorted(candidates, key=lambda item: -item.strength):
        cell = tuple((seed.center // 85).astype(int))
        if cells[cell] >= 5 or any(np.linalg.norm(seed.center - other.center) < 9 for other in seeds):
            continue
        cells[cell] += 1
        seeds.append(seed)
        if len(seeds) == 115:
            break
    return seeds


def sample_lab(lab, lattice):
    shape = lattice.shape[:-1]
    if lattice.ndim == 3 and 0 < min(shape) and max(shape) < 32767:
        grid = np.ascontiguousarray(lattice, dtype=np.float32)
        return cv.remap(lab, grid, None, cv.INTER_LINEAR, borderMode=cv.BORDER_REFLECT_101).astype(np.float32)
    # OpenCV limits either remap output dimension to a signed short.
    points = lattice.reshape(-1, 2)
    count = len(points)
    rows = (count + 511) // 512
    grid = np.zeros((rows * 512, 2), np.float32)
    grid[:count] = points
    grid = grid.reshape(rows, 512, 2)
    return (cv.remap(lab, grid, None, cv.INTER_LINEAR, borderMode=cv.BORDER_REFLECT_101)
            .reshape(-1, 3)[:count].reshape(*shape, 3).astype(np.float32))


def strip_response(colors, offsets, radii):
    """A central ridge with two same-polarity flanks, allowing soft edges."""
    def band(shift):
        if isinstance(offsets, slice):
            return colors[..., offsets.start+shift:offsets.stop+shift, :]
        return colors[..., offsets + shift, :]

    middle = band(0)
    best = np.zeros(middle.shape[:-1], np.float32)
    chosen = np.zeros_like(best)
    for radius in radii:
        left, right = band(-radius), band(radius)
        first, second = middle - left, middle - right
        dot = lab_dot(first, second)
        gap = left - right
        asymmetry = np.sqrt(lab_dot(gap, gap))
        power = np.sqrt(np.maximum(0, dot))
        strength = (power - .42 * asymmetry) / (1 + .027 * radius)
        better = strength > best
        np.copyto(best, strength, where=better)
        np.copyto(chosen, radius, where=better)
    return best, chosen


COARSE_ANGLES = np.arange(120) * np.pi / 60
COARSE_AXES = np.column_stack((np.cos(COARSE_ANGLES), np.sin(COARSE_ANGLES)))
COARSE_NORMALS = COARSE_AXES[:, ::-1] * [-1, 1]
COARSE_PROGRESS = np.arange(28, 617, 12.)
COARSE_OFFSETS = np.arange(-30, 31, 3.)
COARSE_GRID = (COARSE_AXES[:, None, None] * COARSE_PROGRESS[None, :, None, None] +
               COARSE_NORMALS[:, None, None] * COARSE_OFFSETS[None, None, :, None])


def directions_from_seed(lab, matrix, seed):
    restricted = seed.direction_support > 0
    if restricted:
        angle = np.radians(np.arange(-6, 6.1, 1.5))
        axes = np.cos(angle)[:, None] * seed.axis + np.sin(angle)[:, None] * normal(seed.axis)
        centers = (seed.center + axes[:, None, None] * COARSE_PROGRESS[None, :, None, None] +
                   axes[:, None, None, ::-1] * [-1, 1] * COARSE_OFFSETS[None, None, :, None])
        valid_angles = np.arange(len(axes))
    else:
        valid_angles = np.arange(len(COARSE_AXES)) if seed.axis is None else np.flatnonzero(COARSE_AXES @ seed.axis > .82)
        axes = COARSE_AXES[valid_angles]
        centers = seed.center + COARSE_GRID[valid_angles]
    height, width = lab.shape[:2]
    usable = ((centers[:, :, 10] >= 3) & (centers[:, :, 10] <= [width - 4, height - 4])).all(axis=-1)
    # The forward ray must be able to meet this face. No preference for its center.
    ray = seed.center + axes[:, None] * np.linspace(27, np.hypot(width, height), 32)[None, :, None]
    towards_paper = on_face(matrix, ray.reshape(-1, 2)).reshape(len(ray), -1).any(axis=1)
    # These two masks already zero out the score. Sample only the sections
    # that can contribute to one of the original radial windows.
    usable &= towards_paper[:, None]
    if not usable.any():
        return
    colors = sample_lab(lab, centers[usable])
    strength, _ = strip_response(colors, slice(7, 14), (1, 2, 3, 4, 5, 6, 7))
    best = np.zeros(usable.shape)
    best[usable] = np.maximum(0, strength - 8 - .9 * abs(np.arange(-3, 4))).max(axis=1)
    support = (best >= 7).astype(float)
    # Score several radial windows so nearby fins and long bare portions can
    # contribute independently. Window quality depends on coverage as well as contrast.
    quality = np.zeros(len(axes))
    for start, stop in ((0, 8), (6, 15), (12, 21), (18, 30), (26, 39), (35, 49), (5, 48)):
        cover = support[:, start:stop].mean(axis=1)
        rank = np.minimum(best[:, start:stop], 42).mean(axis=1) * cover
        quality = np.maximum(quality, rank)
    if seed.axis is not None:
        quality *= np.clip((axes @ seed.axis - .82) / .14, 0, 1)
    picked = []
    for index in np.argsort(-quality, kind="stable"):
        quota = 9 if restricted else 5 if seed.source == "collar" else 3 if seed.axis is not None else 2
        if quality[index] < (3 if seed.source == "collar" else 6) or len(picked) >= quota:
            break
        direction_index = valid_angles[index]
        if seed.source != "collar" and any(min(abs(direction_index - old), len(COARSE_AXES) - abs(direction_index - old)) <= 1
                                          for old in picked):
            continue
        picked.append(direction_index)
        yield axes[index], float(quality[index])


TRACE_STEP = 2.
TRACE_OFFSETS = np.arange(-32, 33)
TRACE_CENTER = len(TRACE_OFFSETS) // 2


def object_profile(lab, origin, axis, distance, search):
    """Follow a fitted axis using independently scaled cross-sections."""
    height, width = lab.shape[:2]
    positions = np.arange(-60, distance, TRACE_STEP)
    centers = origin + positions[:, None] * axis
    valid = ((centers >= 1) & (centers <= [width - 2, height - 2])).all(axis=1)
    return trace_sections(lab, positions[valid], centers[valid], axis, search)


def trace_sections(lab, positions, centers, axis, search, radii=(2, 3, 4, 5, 6, 8, 10, 13, 16, 20, 23)):
    lattice = centers[:, None] + TRACE_OFFSETS[None, :, None] * normal(axis)
    colors = sample_lab(lab, lattice)
    offsets = np.arange(-search, search + 1)
    strength, radii = strip_response(colors, slice(TRACE_CENTER - search, TRACE_CENTER + search + 1), radii)
    penalty = abs(offsets) * (.8 if search > 3 else 1.5)
    indices = np.argmax(strength - penalty, axis=1)
    rows = np.arange(len(positions))
    shift = offsets[indices]
    middle_index = TRACE_CENTER + shift
    radius = radii[rows, indices].astype(int)
    middle = colors[rows, middle_index]
    left = colors[rows, middle_index - radius]
    right = colors[rows, middle_index + radius]
    delta = middle - (left + right) * .5
    power = np.einsum("ni,ni->n", delta, delta)
    samples = np.arange(1, 24)
    edges = []
    for sign in (-1, 1):
        bands = colors[rows[:, None], middle_index[:, None] + sign * samples]
        change = np.einsum("nsc,nc->ns", middle[:, None] - bands, delta)
        edge = leading_support((change < .56 * power[:, None]) & (samples <= radius[:, None]))
        edges.append(edge + .5)
    width = edges[0] + edges[1]
    balance = np.minimum(*edges) / np.maximum(*edges)
    grounded = (balance >= .30) & (width < 2 * radius) & (width >= 2)
    # Width measures the first opposing edge crossings, rather than the
    # sampling radius. A large one-sided background step cannot widen a shaft.
    return (positions, centers, colors, shift, strength[rows, indices] * grounded,
            width, middle)


def trace_parts(profile, axis, *, loose=False):
    positions, centers, _, shifts, strength, radii, ink = profile
    supported = (strength >= (14 if loose else 10)) & (positions > 11)
    parts = []
    for start, stop in runs(supported, 5):
        good = np.flatnonzero(supported[start:stop]) + start
        if len(good) < (12 if loose else 8) or len(good) < .55 * (stop - start):
            continue
        points = centers[good] + shifts[good, None] * normal(axis)
        parts.append(Fragment(points, float(np.median(radii[good])),
                              float(np.median(strength[good])), np.median(ink[good], axis=0),
                              float(len(good) / (stop - start))))
    return parts


def fit_seed_ray(lab, matrix, seed, direction):
    diagonal = np.hypot(*lab.shape[:2])
    profile = object_profile(lab, seed.center, direction, min(diagonal, 680), 8)
    parts = trace_parts(profile, direction, loose=True)
    if not parts:
        return None
    # One straight, measured fragment drives each fit. Fins or a crossing
    # can shift the strongest profile off-center, so score the aligned inliers.
    points = np.vstack([part.points for part in parts])
    strongest = None
    limit = max(4.5, seed.scale * .90) if seed.direction_support else max(8, seed.scale * 1.4)
    for first in points[::12]:
        partial = points[::9] - first
        length = partial @ direction
        viable = length > 38
        if not viable.any():
            continue
        hypotheses = partial[viable] / np.linalg.norm(partial[viable], axis=1)[:, None]
        normals = hypotheses[:, ::-1] * [-1, 1]
        miss = abs((seed.center - first) @ normals.T)
        valid = (miss < limit) & ((hypotheses @ direction) > (.999 if seed.direction_support else .997))
        if not valid.any():
            continue
        errors = abs((points - first) @ normals[valid].T)
        members = errors < 1.65
        ranks = members.sum(axis=0) - 1.5 * miss[valid]
        best = int(np.argmax(ranks))
        if strongest is None or ranks[best] > strongest[0]:
            strongest = ranks[best], members[:, best]
    if strongest is None or strongest[1].sum() < 23:
        return None
    initial = fit([Fragment(points[strongest[1]], parts[0].width, parts[0].contrast, parts[0].color, 1.)])
    # Match the anchor to a collar/vanes neighborhood, then fit only the stem.
    miss = float((seed.center - initial.origin) @ normal(initial.axis))
    if abs(miss) > max(10, seed.scale * 1.7) or abs(initial.axis @ direction) < .994:
        return None
    direction = initial.axis * np.sign(initial.axis @ direction)
    origin = seed.center - miss * normal(initial.axis)
    profile = object_profile(lab, origin, direction, diagonal, 2)
    parts = trace_parts(profile, direction)
    if not parts:
        return None
    # Follow coherent support beyond holes or overlaps. A lone far fragment
    # cannot connect a short seed to another object across a wide blank.
    connected = []
    end = 0.
    last_part = None
    for part in parts:
        lo, hi = (part.points[[0, -1]] - origin) @ direction
        from_tail = seed.direction_support > 0 and end <= seed.spine_extent + 32 and len(part.points) >= 26
        gap_limit = (410 if seed.source == "collar" else 110) if not connected else 54
        if from_tail:
            gap_limit = max(gap_limit, min(164, seed.spine_extent * .72))
        if lo - end > gap_limit:
            break
        if connected and not from_tail and lo - end > 16 and (np.linalg.norm(part.color - last_part.color) > 55
                                                               or len(part.points) < 14):
            break
        if part.width > 31 or (seed.source != "collar" and part.width > 16):
            continue
        connected.append(part)
        end = hi
        last_part = part
    if not connected:
        return None
    track = fit(connected)
    if track.length < 48 or track.residual > 2.5 or sum(len(part.points) for part in connected) < 24:
        return None
    points = np.vstack([part.points for part in connected])
    if not on_face(matrix, points).any():
        return None
    # A seed in the middle of a shaft or along a printed rule is not a tail.
    progress, _, _, shifts, strength, radii, _ = profile
    backward = (progress < -10) & (progress >= -47)
    if seed.axis is None and np.count_nonzero(backward & (strength > 11) & (abs(shifts) < 3) & (radii <= 8)) >= 9:
        return None
    # A thin, well supported run contributes more than a wide patch of vanes
    # or a long extrapolation. Compact collar direction is a local prior only.
    strength = sum(len(part.points) * min(1.0, part.contrast / 30) for part in connected)
    angle = np.arccos(np.clip(direction @ seed.axis, -1, 1)) if seed.axis is not None else 0
    directional = -(950 if seed.direction_support else 280) * angle ** 2
    rank = (min(220, 2.6 * strength) + .10 * min(end, 550) + directional
            + min(seed.strength, 100) - 22 * track.residual - 9 * abs(miss))
    directed = track.axis * np.sign(track.axis @ direction)
    if (track.ends[1] - track.ends[0]) @ directed < 0:
        track.ends = track.ends[::-1].copy()
    return rank, track, directed


def same_object(a, b):
    """Compare the shared run, including curves masquerading as nearby lines."""
    if abs(a.axis @ b.axis) < .995:
        return False
    a_ends = np.sort((a.ends - a.origin) @ a.axis)
    b_ends = np.sort((b.ends - a.origin) @ a.axis)
    lo, hi = max(a_ends[0], b_ends[0]), min(a_ends[1], b_ends[1])
    if hi - lo < 18:
        return False
    samples = a.origin + np.array([lo, hi])[:, None] * a.axis
    return abs((samples - b.origin) @ normal(b.axis)).max() < max(3.2, .54 * max(a.width, b.width))


def printed_background(matrix, track):
    points = track.ends[0] + np.linspace(0, 1, 13)[:, None] * (track.ends[1] - track.ends[0])
    radii = np.linalg.norm(transform(matrix, points), axis=1)
    nearby = np.round(radii * 10) / 10
    direction = np.ptp(radii)
    return bool(direction < .065 and np.median(abs(radii - nearby)) < .018 or
                direction < .085 and np.median(radii) > .86 and track.width <= 8)


def assign_fragments(objects):
    """Resolve competing claims using all fitted axes, independent of proposal order."""
    for _, _, track, _ in objects:
        exclusive, ambiguous = [], []
        for part in track.parts:
            samples = part.points[[0, len(part.points) // 2, -1]]
            claims = []
            for _, _, rival, _ in objects:
                coordinates = (samples - rival.ends[0]) @ rival.axis
                extent = (rival.ends[1] - rival.ends[0]) @ rival.axis
                lo, hi = sorted((0, extent))
                if coordinates.min() >= lo - 9 and coordinates.max() <= hi + 9:
                    loss = float(np.mean(abs((samples - rival.origin) @ normal(rival.axis))))
                    claims.append((loss, rival))
            claims.sort(key=lambda claim: claim[0])
            if not claims:
                continue
            if len(claims) > 1 and claims[1][0] <= claims[0][0] + 1.1 and claims[1][0] <= 3.2:
                ambiguous.append(part)
            elif claims[0][1] is track:
                exclusive.append(part)
        yield track, exclusive, ambiguous


def covers_point(track, point):
    """Look for observed material crossing a point with support on both sides."""
    for part in track.parts:
        progress = (part.points - point) @ track.axis
        nearby = part.points[abs(progress) <= 5]
        if (progress.min() <= -7 and progress.max() >= 7 and len(nearby) >= 3 and
                abs((nearby - point) @ normal(track.axis)).min() <= .5 * part.width):
            return True
    return False


def visible_object_tip(lab, matrix, track, direction):
    """Look for a shaft-to-paper transition with a visible patch beyond it."""
    origin = track.ends[0]
    profile = object_profile(lab, origin, direction, np.hypot(*lab.shape[:2]), 1)
    positions, centers, colors, shifts, strength, widths, ink = profile
    on_paper = on_face(matrix, centers)
    last_observed = float((track.ends[1] - origin) @ direction)
    measured = np.sort((np.vstack([part.points for part in track.parts]) - origin) @ direction)
    narrow = (strength >= 12) & (widths >= 3) & (widths <= min(25, max(9, track.width * 1.15)))
    endings = []
    for stop in np.flatnonzero(on_paper & narrow &
                               (positions > max(30, last_observed - 100)) & (positions < last_observed + 19)):
        if stop < 11 or stop + 16 >= len(positions) or narrow[stop+1:stop+4].all():
            continue
        inside = np.arange(stop - 10, stop + 1)
        outside = np.arange(stop + 2, stop + 15)
        good = narrow[inside]
        if good.sum() < 5 or narrow[stop+1:stop+5].sum() > 2 or np.min(abs(measured - positions[stop])) > 9:
            continue
        widths_here = widths[inside][good]
        if np.ptp(widths_here) > max(8, np.median(widths_here) * .85):
            continue
        flank = int(np.clip(round(np.median(widths_here) / 2) + 5, 8, 18))
        left, right = colors[:, TRACE_CENTER - flank], colors[:, TRACE_CENTER + flank]
        background = (left + right) * .5
        patch = background[outside]
        bg = np.median(patch, axis=0)
        texture = np.linalg.norm(patch - bg, axis=1)
        contrast = np.linalg.norm(ink[inside][good] - bg, axis=1)
        symmetry = np.linalg.norm(left[outside] - right[outside], axis=1)
        center_gap = np.linalg.norm(colors[outside, TRACE_CENTER] - patch, axis=1)
        clear = ((center_gap <= 15) & (texture < 26) & (symmetry < 33) & on_paper[outside])
        registered = (centers[stop] + shifts[stop] * normal(direction)) + direction
        contrasting_approach = np.linalg.norm(colors[inside, TRACE_CENTER] - bg, axis=1)
        if (clear.sum() < 7 or clear[:5].sum() < 2 or np.median(contrast) < 21 or
                (contrasting_approach > 23).sum() < 8):
            continue
        # A visible continuation with the same material invalidates this cutoff.
        typical = np.median(ink[inside][good], axis=0)
        continuation = narrow & (np.linalg.norm(ink - typical, axis=1) < 30)
        if any(continuation[a:b].sum() >= 9 for a, b in runs(continuation, 3) if a > stop + 5):
            continue
        # Penalize stops lining up with a background step. A surface cut-through
        # or a ring boundary must not look like disappearance into a clear patch.
        before_left = np.median(left[inside[-6:]], axis=0)
        before_right = np.median(right[inside[-6:]], axis=0)
        changes = np.array([before_left - bg, before_right - bg])
        surface_jump = np.linalg.norm(changes, axis=1)
        strength_before = float(np.median(contrast))
        if surface_jump.min() > max(30, .23 * strength_before) or surface_jump.max() > max(65, .42 * strength_before):
            continue
        quality = float(clear.sum() + np.median(contrast) / 8 + good.sum() - .22 * surface_jump.mean())
        endings.append((quality, registered))
    endings.sort(key=lambda item: -item[0])
    if not endings or any(np.linalg.norm(endings[0][1] - point) >= 13 and quality > endings[0][0] - 3
                          for quality, point in endings[1:]):
        return None
    return endings[0]


def object_contact(lab, matrix, track, direction, blockers):
    origin = track.ends[0]
    profile = object_profile(lab, origin, direction, np.hypot(*lab.shape[:2]), 2)
    progress, centers, colors, shifts, strength, radii, ink = profile
    end = float((track.ends[1] - origin) @ direction)
    close = (progress >= max(0, end - 17)) & (progress <= end + 14)
    narrow = (strength >= 10) & (radii <= min(22, max(7, track.width * 1.65)))
    measured = np.flatnonzero(close & narrow)
    if not len(measured):
        return None, None, "weak_termination"
    last = measured[-1]
    before = np.arange(last - 8, last + 1)
    after = np.arange(last + 1, last + 13)
    if before[0] < 0 or after[-1] >= len(progress):
        return None, None, "frame_clipped"
    if narrow[before].sum() < 5:
        return None, None, "weak_termination"
    before_ink = np.median(ink[before[narrow[before]]], axis=0)
    same_material = np.linalg.norm(ink - before_ink, axis=1) < max(28, .5 * track.contrast)
    continuation = narrow & same_material
    if any(continuation[a:b].sum() >= 8 for a, b in runs(continuation, 4) if a > last + 3):
        return None, None, "shaft_continues"
    flank = int(np.clip(round(np.median(radii[before[narrow[before]]]) / 2) + 4, 6, 15))
    present = ((centers[:, None] + TRACE_OFFSETS[None, :, None] * normal(direction) >= 0) &
               (centers[:, None] + TRACE_OFFSETS[None, :, None] * normal(direction) <=
                np.asarray(lab.shape[1::-1]) - 1)).all(axis=2)
    if not present[np.ix_(after, [TRACE_CENTER - flank, TRACE_CENTER + flank])].all():
        return None, None, "frame_clipped"
    # Reuse the finite measured-strip occlusion test with the directed profile.
    if blockers:
        section = slice(TRACE_CENTER - CENTER, TRACE_CENTER + CENTER + 1)
        signed_track = Track(track.parts, track.origin, direction, track.ends, track.residual,
                             track.width, track.contrast, track.color, track.support, track.length)
        overlap = occluded_contact(signed_track,
            (progress, centers, colors[:, section], present[:, section], shifts, radii, narrow, []), last, -1,
            blockers, True, TRACE_STEP)
        if overlap is not None:
            return None, overlap, overlap["reason"]
    point = centers[last] + shifts[last] * normal(direction) + direction
    if not on_face(matrix, point[None])[0]:
        return None, None, "outside_target"
    left, right = colors[:, TRACE_CENTER - flank], colors[:, TRACE_CENTER + flank]
    background = (left + right) * .5
    # To certify a visible cutoff the background must be distinguishable from
    # the approaching shaft and observable across its projected centerline.
    expected = np.linalg.norm(background[after] - before_ink, axis=1)
    symmetric = np.linalg.norm(left[after] - right[after], axis=1)
    center_error = np.linalg.norm(colors[after, TRACE_CENTER] - background[after], axis=1)
    clear = ((expected > 12) & (symmetric < np.maximum(19, .8 * expected)) &
             (center_error < np.maximum(9, .34 * expected)) & ~narrow[after])
    if clear.sum() < 7 or clear[:4].sum() < 2:
        return None, None, "background_boundary_or_occlusion"
    side_jump = np.median(background[after][clear], axis=0) - np.median(background[before], axis=0)
    if np.linalg.norm(side_jump) > 31:
        return None, None, "background_boundary_or_occlusion"
    return point, None, "directed_visible_cutoff"


def detect_arrow_objects(working, matrix):
    """CAM-04: establish independent tail-to-stem hypotheses before contact."""
    lab = cv.cvtColor(working, cv.COLOR_BGR2LAB)
    soft = cv.GaussianBlur(lab, (0, 0), 1.2)
    peaks = tail_seeds(lab)
    compact = [tail_spine(lab, collar) for seed in peaks if (collar := compact_collar(lab, seed)) is not None]
    collars = collar_seeds(working, lab)
    collars = compact + [seed for seed in collars if not any(np.linalg.norm(seed.center - other.center) < 25
                                                            for other in compact)]
    anchors = collars + [seed for seed in peaks[:24]
                         if not any(np.linalg.norm(seed.center - collar.center) < 18 for collar in collars)]
    rejection, proposals, objects, rejected_axes = Counter(), [], [], []

    def reject(track, reason):
        rejection[reason] += 1
        if len(rejected_axes) < 32:
            rejected_axes.append({"ends_work_px": track.ends, "reason": reason})

    ray_count = 0
    for seed in anchors:
        for axis, quality in directions_from_seed(soft, matrix, seed):
            ray_count += 1
            traced = fit_seed_ray(lab, matrix, seed, axis)
            if traced is None:
                rejection["anchor_without_axis"] += 1
                continue
            rank, track, axis = traced
            if printed_background(matrix, track):
                reject(track, "follows_printed_ring")
            else:
                if seed.direction_support <= 0:
                    profile = complete_profile(lab, track)
                    positions, _, colors, present, _, _, narrow, _ = profile
                    end = np.argmin(abs(positions - (track.ends[0] - track.origin) @ track.axis))
                    if not tail_evidence(track, colors, present, narrow, end, int(np.sign(axis @ track.axis))):
                        reject(track, "unanchored_strip")
                        continue
                tip = visible_object_tip(lab, matrix, track, axis)
                bonus = min(134, 4.1 * tip[0]) if tip else 0
                proposals.append((rank + quality * .65 + min(100, 8 * seed.direction_support) + bonus, seed, track, axis, tip))
    # Compare whole hypotheses in a common pool. Competing seeds on the same
    # run only win one identity; a crossing with distinct axes keeps both.
    tip_proposals = {}
    for rank, seed, track, axis, tip in sorted(proposals, key=lambda item: -item[0]):
        if any(np.linalg.norm(seed.center - previous.center) < 15 or same_object(track, other)
               for _, previous, other, _ in objects):
            rejection["competing_anchor"] += 1
            continue
        objects.append((rank, seed, track, axis))
        if tip:
            tip_proposals[id(track)] = tip[1]
        if len(objects) == MAX_TRACKS:
            break
    baseline, diagnostic = detect_shafts(working, matrix)
    rejection.update(diagnostic["rejection_events"])
    anchored = [track for _, _, track, _ in objects]
    assignments = {id(track): (parts, ambiguous) for track, parts, ambiguous in assign_fragments(objects)}
    kept = []
    for track, confidence, entry, alternatives, detail in baseline:
        if len(kept) + len(objects) >= MAX_TRACKS:
            break
        if any(same_object(other, track) for other in anchored):
            rejection["assigned_to_tail_axis"] += 1
            continue
        # Isolated strips need independent object evidence. Preserve bare
        # shafts with clear cutoffs, or long compact tracks with both edges.
        samples = track.ends[0] + np.linspace(0, 1, 21)[:, None] * (track.ends[1] - track.ends[0])
        if not (entry is not None or not printed_background(matrix, track) and
                (len(alternatives) == 2 or track.length >= 79 and track.width <= 9 and track.residual <= 1.65 and
                 track.contrast >= 25 and on_face(matrix, samples).mean() >= .5 and
                 (alternatives or track.length >= 117 and track.support > .81))):
            reason = "follows_printed_ring" if printed_background(matrix, track) else "unanchored_strip"
            reject(track, reason)
            continue
        kept.append((track, confidence, entry, alternatives, detail))
    blockers = {id(track): replace(track, parts=assignments[id(track)][0]) for track in anchored}
    blockers.update({id(item[0]): item[0] for item in kept})
    for rank, seed, track, axis in objects:
        others = [other for key, other in blockers.items() if key != id(track) and other.parts]
        point, overlap, reason = object_contact(lab, matrix, track, axis, others)
        reviewed = tip_proposals.get(id(track))
        if reviewed is not None and overlap is None:
            blocked = any(covers_point(other, reviewed) for other in others)
            if not blocked:
                point, reason = reviewed, "directed_visible_cutoff"
            else:
                point, reason = None, "background_boundary_or_occlusion"
        exclusive, ambiguous = assignments[id(track)]
        if ambiguous and not exclusive:
            point, overlap, reason = None, None, "competing_continuations"
        bounded = overlap is not None and "corners_work_px" in overlap
        evidence = {
            "end_reasons": ["independent_tail_anchor", reason], "tail_cues": [True, False],
            "merge_reason": "tail_axis_fit", "fragment_count": len(track.parts),
            "fit_p90_work_px": round(track.residual, 3), "width_work_px": round(track.width, 2),
            "entry_state": "hypothesis" if point is not None else "occluded" if bounded else "unresolved",
            "anchor_work_px": seed.center, "anchor_scale_work_px": seed.scale,
            "anchor_confidence_heuristic": round(min(1., seed.strength / 45), 3),
            "direction_state": "tail_to_shaft",
            "exclusive_fragments": len(exclusive), "ambiguous_fragments": len(ambiguous),
            "tail_direction_support": round(seed.direction_support, 2),
        }
        if point is not None:
            evidence["entry_reason"] = reason
            track.ends[1] = point
        else:
            evidence["occlusion"] = overlap or {"reason": reason}
            rejection[reason] += 1
        track.ends[0] = track.origin + ((seed.center - track.origin) @ track.axis) * track.axis
        kept.append((track, round(min(.99, rank / 500), 3), point, [], evidence))
    return kept, {"line_proposals": diagnostic["line_proposals"],
                  "supported_fragments": diagnostic["supported_fragments"],
                  "anchor_candidates": len(anchors), "anchor_rays": ray_count,
                  "anchored_axes": len(objects), "shaft_only_axes": len(kept) - len(objects),
                  "rejection_events": dict(rejection), "rejected_axes": rejected_axes}


def native_contact_options(lab, matrix, origin, observed, direction, width, residual, rivals):
    """Review measured endings on the native pixel grid, with paper and blocker alternatives."""
    extent = np.hypot(*lab.shape[:2])
    positions = np.arange(max(12., observed - max(94., 5. * width)), min(extent, observed + 280.))
    centers = origin + positions[:, None] * direction
    side = normal(direction)
    # The common sampler reflects edge pixels. Reflected flanks cannot support a contact.
    margin = 1 + np.abs(side) * TRACE_CENTER
    valid = ((centers >= margin) & (centers <= np.asarray(lab.shape[1::-1]) - 1 - margin)).all(axis=1)
    if valid.sum() < 30:
        return []
    search = int(np.clip(np.ceil(residual + 1), 2, 6))
    positions, centers, colors, shift, strength, widths, material = trace_sections(
        lab, positions[valid], centers[valid], direction, search)
    projected = on_face(matrix, centers)
    paired = (strength >= 12) & (widths >= 2) & (widths <= min(38, max(10, width * 1.65)))
    options = []
    for stop in np.flatnonzero(paired & projected & (positions <= observed + 32)):
        if stop < 14 or stop + 24 >= len(positions) or paired[stop+1:stop+5].sum() > 2:
            continue
        approach = slice(stop - 14, stop + 1)
        support = paired[approach]
        if support.sum() < 9 or support[-6:].sum() < 4:
            continue
        typical = float(np.median(widths[approach][support]))
        lateral = float(np.median(shift[stop-4:stop+1][paired[stop-4:stop+1]]))
        middle = TRACE_CENTER + round(lateral)
        flank = int(np.clip(np.ceil(typical / 2 + 3), 5, 23))
        left = np.median(colors[:, middle-flank-2:middle-flank+1], axis=1)
        right = np.median(colors[:, middle+flank:middle+flank+3], axis=1)
        background = (left + right) * .5
        central = colors[:, middle]
        center_gap = np.linalg.norm(central - background, axis=1)
        flank_gap = np.linalg.norm(left - right, axis=1)
        before = np.arange(stop - 8, stop + 1)[paired[stop-8:stop+1]]
        after = np.arange(stop + 2, stop + 24)
        contrast = float(np.median(center_gap[before]))
        if contrast < 11:
            continue
        ribbon = centers[stop] + lateral * side
        last_ink = np.median(material[before], axis=0)
        clear = ((center_gap < min(26., max(10., .33 * contrast))) &
                 (flank_gap < min(46., max(23., .63 * contrast))) & projected)
        # A thin printed line or pinhole may interrupt the surrounding paper.
        first_clear = next((i for i in after[:10] if clear[i:i+6].sum() >= 4), None)
        aft = after[clear[after]]
        ink_change = float(np.linalg.norm(last_ink - np.median(central[aft], axis=0))) if len(aft) else 0.
        flank_at_break = [np.linalg.norm(np.median(c[stop-3:stop], axis=0) -
                                         np.median(c[stop+2:stop+5], axis=0)) for c in (left, right)]
        left_step, right_step = [
            float(np.linalg.norm(np.median(side_color[after], axis=0) -
                                 np.median(side_color[before], axis=0)))
            for side_color in (left, right)
        ]
        paper_step = min(left_step, right_step)
        follows = paired & (abs(shift - lateral) <= max(2.5, residual + 1))
        follows &= np.linalg.norm(material - last_ink, axis=1) < max(19., .27 * contrast)
        continuation = any(b - a >= 12 and follows[a:b].sum() >= 10
                           for a, b in runs(follows, 3) if a > stop + 5)
        crossing = any(covers_native_junction(ribbon, direction, ends, half, typical)
                       for ends, half in rivals)
        gap = int(first_clear - stop) if first_clear is not None else None
        width_change = float(np.median(widths[before])) - typical
        step_limit = max(27., .42 * contrast)
        if crossing:
            verdict = "native_junction"
        elif continuation:
            verdict = "shaft_continues"
        elif first_clear is None or len(aft) < 11:
            verdict = "native_paper_not_visible"
        elif min(flank_at_break) > step_limit:
            verdict = "native_surface_transition"
        elif ink_change < max(11., .27 * contrast):
            verdict = "native_surface_texture"
        elif np.mean(abs(shift[before] - lateral) <= 2) < .75 or width_change > max(4., .55 * typical):
            verdict = "native_profile_unstable"
        else:
            verdict = "native_visible_end"
        forward = 1. if gap is None else .5 * gap
        point = ribbon + forward * direction
        longitudinal = max(2., forward + .8, min(5., typical * .45))
        transverse = max(1.5, residual, np.quantile(abs(shift[before] - lateral), .9) + .75)
        corners = np.array([point + a * longitudinal * direction + b * transverse * side
                            for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
        rank = (support.sum() + clear[after].sum() + min(12., contrast / 9) -
                .12 * paper_step - .10 * abs(positions[stop] - observed) - (gap or 9))
        options.append({
            "point": point, "corners": corners, "rank": float(rank), "verdict": verdict,
            "paired_sections": int(support.sum()), "paper_sections": int(clear[after].sum()),
            "width_px": round(typical, 1), "width_change_px": round(width_change, 1),
            "flank_step_lab": round(paper_step, 1), "ink_change_lab": round(ink_change, 1), "transition_px": gap,
        })
    unique = []
    for option in sorted(options, key=lambda option: -option["rank"]):
        if not any(other["verdict"] == option["verdict"] and np.linalg.norm(other["point"] - option["point"]) < 7
                   for other in unique):
            unique.append(option)
    return unique


def native_tail_shape(lab, ends, width):
    """Seek a broad collar or vane tapering into an adjacent, narrower stem."""
    delta = ends[0] - ends[1]
    direction = delta / np.linalg.norm(delta)
    positions = np.arange(-38., 81.)
    centers = ends[0] + positions[:, None] * direction
    margin = np.maximum(18, 1 + np.abs(normal(direction)) * TRACE_CENTER)
    keep = ((centers >= margin) & (centers <= np.asarray(lab.shape[1::-1]) - margin - 1)).all(axis=1)
    if keep.sum() < 40:
        return None
    distances, _, _, shifts, contrast, widths, material = trace_sections(
        lab, positions[keep], centers[keep], direction, 5)
    stem = (distances < -11) & (contrast > 11) & (widths >= 2) & (widths < 16)
    if stem.sum() < 9:
        return None
    narrow = np.median(widths[stem])
    broad = (distances > -9) & (contrast > 18) & (abs(shifts) < 5)
    broad &= (widths >= max(9., 1.65 * narrow)) & (widths <= min(32., max(22., 3.8 * width)))
    for a, b in runs(broad, 3):
        members = broad[a:b]
        if members.sum() < 8 or distances[a] > 28:
            continue
        # A tail cue needs a bounded shape attached to the stem rather than a paper step.
        stem_before = stem[max(0, a-24):a].sum()
        closed = b < len(distances) - 6 and (contrast[b:b+8] < 16).sum() >= 3
        change = np.linalg.norm(np.median(material[a:b][members], axis=0) - np.median(material[stem], axis=0))
        if stem_before >= 5 and closed and change > 17:
            center = ends[0] + np.median(distances[a:b][members]) * direction
            return center, max(9., float(np.median(widths[a:b][members])) * .75)
    return None


def covers_native_junction(point, direction, ends, half, width):
    """A competing measured strip straddles the break in the image."""
    crossing = strip_interval(point, direction, ends, half)
    length = np.linalg.norm(ends[1] - ends[0])
    measured = (ends[1] - ends[0]) / length
    across = abs(measured @ normal(direction))
    return crossing is not None and across > .17 and crossing[0] <= max(2., width / 2) and crossing[1] >= -2.


def localize_native_contacts(image, full_resolution, matrix, work, tracks):
    """Keep CAM-04 identities and refine directed strips on the original image."""
    from cam05_strip import last_strip_break

    if not tracks:
        return []
    size = np.asarray(image.shape[1::-1])
    scale = size / np.asarray(work)
    to_work = np.array([[1 / scale[0], 0, (1 / scale[0] - 1) / 2],
                        [0, 1 / scale[1], (1 / scale[1] - 1) / 2], [0, 0, 1]])

    def native(point):
        return (np.asarray(point) + .5) * scale - .5

    pixels = cv.cvtColor(image, cv.COLOR_BGR2LAB) if full_resolution else None
    reviewed = []
    for index, (track, _, old_entry, _, evidence) in enumerate(tracks):
        old_point = native(old_entry) if old_entry is not None else None
        anchor = None
        if "anchor_work_px" in evidence:
            anchor = (native(evidence["anchor_work_px"]),
                      np.clip(1.3 * evidence["anchor_scale_work_px"] * scale.mean(), 7, 42))
        options = []
        last_break = None
        reason = "native_source_required" if pixels is None else "native_direction_unknown"
        tails = evidence.get("tail_cues", [False, False])
        orders = [(0, 1)] if evidence.get("direction_state") == "tail_to_shaft" else []
        if not orders and tails.count(True) == 1:
            tail = tails.index(True)
            orders = [(tail, 1 - tail)]
        if not orders and old_point is not None:
            tip = int(np.argmin(np.linalg.norm(native(track.ends) - old_point, axis=1)))
            orders = [(1 - tip, tip)]
        if pixels is not None and anchor is None and np.linalg.norm(track.ends[1] - track.ends[0]) > 45:
            ends = native(track.ends)
            cues = [native_tail_shape(pixels, pair, track.width * scale.mean()) for pair in (ends, ends[::-1])]
            if orders:
                anchor = cues[orders[0][0]]
            elif sum(cue is not None for cue in cues) == 1:
                tail = 0 if cues[0] is not None else 1
                orders, anchor = [(tail, 1 - tail)], cues[tail]
        appearance = tail_appearance(pixels, *anchor) if pixels is not None and anchor is not None else None
        if pixels is not None and orders:
            first, last = orders[0]
            origin, limit = native(track.ends[[first, last]])
            delta = limit - origin
            extent = np.linalg.norm(delta)
            if extent > 30:
                rivals = [(native(part.points[[0, -1]]), max(1., part.width * scale.mean() * .43))
                          for i, (other, *_) in enumerate(tracks) if i != index
                          for part in other.parts if len(part.points) >= 8 and
                          np.linalg.norm(part.points[-1] - part.points[0]) >= 12]
                options = native_contact_options(pixels, matrix @ to_work, origin, extent, delta / extent,
                                                 track.width * scale.mean(), track.residual * scale.mean(), rivals)
                if "anchor_work_px" in evidence and evidence.get("direction_state") == "tail_to_shaft":
                    last_break = last_strip_break(pixels, anchor[0], delta / extent, extent, track.width * scale.mean())
                    if last_break is not None:
                        corners = last_break["corners"]
                        if (((corners < 0) | (corners > size - 1)).any() or
                                not on_face(matrix @ to_work, corners).all()):
                            last_break = None
                reason = "native_no_supported_end"
        visible = [option for option in options if option["verdict"] == "native_visible_end"
                   and ((option["corners"] >= 0) & (option["corners"] <= size - 1)).all()]
        best = visible[0] if visible else None
        if best and any(np.linalg.norm(option["point"] - best["point"]) > 9 and
                        option["rank"] >= best["rank"] - 6 for option in visible[1:]):
            best, reason = None, "native_competing_ends"
        elif not best and options:
            reason = options[0]["verdict"]
        if last_break is not None:
            best, reason = last_break, last_break["verdict"]
            options.insert(0, last_break)
        reviewed.append({"best": best, "reason": reason, "options": options, "old_point": old_point,
                         "appearance": appearance,
                         "identity_basis": ("tail_anchor" if "anchor_work_px" in evidence else
                                            "native_tail_shape" if anchor is not None else "shaft_only")})

    # A single unresolved group of terminal pixels cannot serve two objects.
    conflicts = set()
    for i, first in enumerate(reviewed):
        a = first["best"]
        if a is None:
            continue
        for j in range(i + 1, len(reviewed)):
            second = reviewed[j]
            b = second["best"]
            if b is None or np.linalg.norm(a["point"] - b["point"]) > max(5., .45 * (a["width_px"] + b["width_px"])):
                continue
            if abs(a["rank"] - b["rank"]) < 9:
                conflicts.update((i, j))
            else:
                conflicts.add(i if a["rank"] < b["rank"] else j)
    for i in conflicts:
        reviewed[i]["best"], reviewed[i]["reason"] = None, "native_shared_ending"
    axes = []
    for (track, _, _, _, evidence), review in zip(tracks, reviewed):
        end = review["best"]
        if end is not None and end["verdict"] == "last_strip_break":
            axes.append((np.array([native(evidence["anchor_work_px"]), end["point"]]), end["width_px"] / 2))
        else:
            axes.append((native(track.ends), track.width * scale.mean() / 2))
    for i, review in enumerate(reviewed):
        end = review["best"]
        if end is not None and end["verdict"] == "last_strip_break":
            ray = axes[i][0][1] - axes[i][0][0]
            end["at_crossing"] = any(covers_native_junction(end["point"], ray / np.linalg.norm(ray),
                                                            ends, half, end["width_px"])
                                     for j, (ends, half) in enumerate(axes)
                                     if j != i and np.linalg.norm(ends[1] - ends[0]) > 1)
    return reviewed


def tail_appearance(lab, center, radius):
    """Describe the chroma of a tail against the visible surround."""
    x, y = np.rint(center).astype(int)
    extent = round(radius * 1.65)
    left, top = max(0, x - extent), max(0, y - extent)
    patch = lab[top:y+extent+1, left:x+extent+1].astype(float)
    dy, dx = np.ogrid[top-y:top-y+patch.shape[0], left-x:left-x+patch.shape[1]]
    distance = np.hypot(dx, dy)
    surround = patch[distance > radius * 1.18]
    core = patch[distance <= radius]
    if len(surround) < 12 or len(core) < 16:
        return None
    chroma = core[:, 1:] - 128.
    weight = np.linalg.norm(chroma, axis=1)
    background = np.median(surround[:, 1:], axis=0)
    distinct = np.linalg.norm(core[:, 1:] - background, axis=1) > 18
    colorful = (weight > 19) & distinct
    if colorful.mean() < .08:
        return None
    angles = np.arctan2(chroma[colorful, 1], chroma[colorful, 0])
    histogram = np.histogram(angles, bins=12, range=(-np.pi, np.pi), weights=weight[colorful])[0]
    # Smooth adjacent hue bins to reduce sensitivity to small illumination differences.
    histogram = .70 * histogram + .15 * (np.roll(histogram, 1) + np.roll(histogram, -1))
    return (histogram / histogram.sum()).round(5).tolist()


@dataclass
class PhysicalPath:
    axis: np.ndarray
    origin: np.ndarray
    parts: list
    rank: float
    residual: float


def physical_sections(lab, origin, axis, distance, search, *, narrow=False):
    side = normal(axis)
    centers = origin + distance[:, None] * axis
    margin = 1 + np.abs(side) * TRACE_CENTER
    inside = ((centers >= margin) & (centers <= np.asarray(lab.shape[1::-1]) - 1 - margin)).all(axis=1)
    if not inside.any():
        return None
    if narrow:
        return trace_sections(lab, distance[inside], centers[inside], axis, search, (2, 3, 4, 5, 6, 8, 10))
    return trace_sections(lab, distance[inside], centers[inside], axis, search)


def physical_parts(profile, axis, scale, step):
    """Keep persistent paired edges while tolerating a missing raster sample."""
    if profile is None:
        return []
    distance, centers, colors, shift, strength, width, material = profile
    good = (strength >= 9) & (width >= 2) & (width <= 39 * scale)
    # A lit flank can look like a ridge when the far-side edge belongs to a vane.
    # The contrast and width of both sides should persist along the same trace.
    change = np.linalg.norm(np.diff(material, axis=0), axis=1)
    width_jump = np.maximum(width[1:], width[:-1]) > 2.2 * np.minimum(width[1:], width[:-1])
    split = np.flatnonzero(((change > 47) | width_jump) & (good[1:] & good[:-1])) + 1
    parts = []
    for lo, hi in zip(np.r_[0, split], np.r_[split, len(distance)]):
        hits = np.flatnonzero(good[lo:hi]) + lo
        for indices in np.split(hits, np.flatnonzero(np.diff(hits) > 2) + 1):
            if len(indices) * step < 11 * scale:
                continue
            span = indices[-1] - indices[0] + 1
            if len(indices) < .73 * span:
                continue
            shifts = shift[indices]
            if np.quantile(abs(shifts - np.median(shifts)), .85) > max(2, 1.15 * scale):
                continue
            points = centers[indices] + shifts[:, None] * normal(axis)
            parts.append(Fragment(points, float(np.median(width[indices])), float(np.median(strength[indices])),
                                  np.median(material[indices], axis=0), len(indices) / span))
    return parts


def paired_edge_parts(profile, axis, scale, step):
    """Track opposed edge locations across sections even against unequal flanks."""
    if profile is None:
        return []
    distance, centers, colors, *_ = profile
    offsets = np.arange(-3, 4)
    centers_idx = TRACE_CENTER + offsets
    parts = []
    for radius in sorted({int(np.clip(round(scale * value), 2, TRACE_CENTER - 5)) for value in (2, 3.5, 5, 7.5, 11)}):
        middle = colors[:, centers_idx]
        left = colors[:, centers_idx - radius + 1] - colors[:, centers_idx - radius - 1]
        right = colors[:, centers_idx + radius - 1] - colors[:, centers_idx + radius + 1]
        paired = np.minimum(np.linalg.norm(left, axis=2), np.linalg.norm(right, axis=2))
        # Penalize a bright/dark ramp with two edges going in the same direction.
        # Unequal flank tones remain admissible if both edge positions persist.
        dot = np.einsum("nij,nij->ni", left, right)
        paired *= np.where(dot > 0, 1., .48)
        best = np.argmax(paired - .9 * abs(offsets), axis=1)
        i = np.arange(len(centers))
        fixed_profile = (distance, centers, colors, offsets[best], paired[i, best],
                         np.full(len(centers), radius * 2.), middle[i, best])
        parts.extend(part for part in physical_parts(fixed_profile, axis, scale, step)
                     if np.linalg.norm(part.points[-1] - part.points[0]) >= max(18 * scale, 2.6 * radius))
    return parts


def physical_chain(parts, origin, axis, anchor_scale, scale):
    """Assemble supported runs with bounded gaps and material changes."""
    states = []
    for part in parts:
        lo, hi = (part.points[[0, -1]] - origin) @ axis
        length = hi - lo
        weight = min(1., part.contrast / 26) * part.support * np.clip(1.40 - part.width / (48 * scale), .45, 1)
        support = length * weight
        # A trace starting beyond the local collar neighborhood needs an intervening
        # measured fragment. Length elsewhere cannot substitute for an attachment.
        score = support - 1.20 * lo if lo <= max(36 * scale, 12 * anchor_scale) else -np.inf
        chain = [part]
        for old, old_end, old_score, old_chain in states:
            gap = lo - old_end
            width_ratio = max(old.width, part.width) / min(old.width, part.width)
            tone = np.linalg.norm((old.color - part.color) * [.48, 1, 1])
            if gap < -2 * scale or gap > max(26 * scale, 4.2 * min(old.width, part.width)):
                continue
            if width_ratio > 2.15 or tone > (49 if gap < 9 * scale else 33):
                # Fletching can conceal the stem immediately after the collar.
                # Permit a single direct transition from that broad run to a
                # paired, narrower run, with no detached fragment at the front.
                if not (old.width >= 16 * scale and part.width < old.width * .76 and gap <= 9 * scale
                        and old_chain[0].width >= 16 * scale and all(p.width >= 16 * scale for p in old_chain)):
                    continue
            value = old_score + support - .92 * gap - .28 * tone - 7 * np.log(width_ratio)
            if value > score:
                score, chain = value, old_chain + [part]
        if np.isfinite(score):
            states.append((part, hi, score, chain))
    if not states:
        return None
    _, _, rank, chain = max(states, key=lambda item: item[2])
    if rank < 13 * scale:
        return None
    fitted = fit(chain)
    if fitted.residual > 2.8 * scale:
        return None
    direction = fitted.axis * np.sign(fitted.axis @ axis)
    return PhysicalPath(direction, fitted.origin, chain, rank / scale, fitted.residual)


def reciprocal_axis(path, scale):
    """Refit both visible faces of a gap and check their return to the opposite segment."""
    for first, last in zip(path.parts, path.parts[1:]):
        gap = (last.points[0] - first.points[-1]) @ path.axis
        span = min(np.linalg.norm(part.points[-1] - part.points[0]) for part in (first, last))
        if gap <= 8 * scale or span < 20 * scale:
            continue
        rear, front = fit([first]), fit([last])
        misses = [abs((point - model.origin) @ normal(model.axis))
                  for point, model in ((first.points[-1], front), (last.points[0], rear))]
        allowance = max(3. * scale, .45 * min(rear.width, front.width))
        allowance += (rear.residual + front.residual + scale) * gap / span
        if max(misses) > allowance:
            return False
    return True


def physical_options(lab, anchor, direction, anchor_scale, scale, edges, directed):
    """Propose lines through the collar neighborhood and refit measured centerlines."""
    radius = max(3. * scale, .95 * anchor_scale)
    angles = np.radians(np.arange(-18, 19, 2) if directed else np.arange(-8, 9, 2))
    axes = np.cos(angles[:, None]) * direction + np.sin(angles[:, None]) * normal(direction)
    origins = anchor + axes[:, None, ::-1] * [-1, 1] * np.linspace(-radius, radius, 5)[None, :, None]
    rays = [(origin, axis) for axis, starts in zip(axes, origins) for origin in starts]
    for edge in edges:
        delta = edge[1] - edge[0]
        length = np.linalg.norm(delta)
        axis = delta / length * np.sign(delta @ direction)
        side = normal(axis)
        if axis @ direction < .946 or (edge.mean(axis=0) - anchor) @ axis < 12 * scale:
            continue
        miss = (edge[0] - anchor) @ side
        if abs(miss) > radius + 8 * scale:
            continue
        rays.extend((anchor + (miss + shift * scale) * side, axis)
                    for shift in (-5, -2, 2, 5) if abs(miss + shift * scale) <= 1.3 * radius)
    extent = np.hypot(*lab.shape[:2])
    step = max(2., 3.5 * scale)
    coarse = np.arange(max(12 * scale, anchor_scale * 3.2), extent, step)
    proposals = []
    for origin, axis in rays:
        profile = physical_sections(lab, origin, axis, coarse, 2)
        parts = physical_parts(profile, axis, scale, step)
        path = physical_chain(parts, origin, axis, anchor_scale, scale)
        if path is None or abs((anchor - path.origin) @ normal(path.axis)) > 1.4 * radius:
            continue
        if path.axis @ axis < .998:
            continue
        path.rank -= 8 * path.residual / scale + 2.2 * abs((anchor - path.origin) @ normal(path.axis)) / scale
        proposals.append(path)
    alternatives = []
    distance = np.arange(max(10 * scale, anchor_scale * 2.7), extent, max(1., 1.35 * scale))
    for path in sorted(proposals, key=lambda item: -item.rank):
        side = normal(path.axis)
        start = anchor + ((path.origin - anchor) @ side) * side
        if any(abs((start - other.origin) @ normal(other.axis)) < 2.7 * scale and
               path.axis @ other.axis > .99991 for other in alternatives):
            continue
        step = distance[1] - distance[0]
        parts = []
        for narrow in (False, True):
            profile = physical_sections(lab, start, path.axis, distance, 2, narrow=narrow)
            parts.extend(physical_parts(profile, path.axis, scale, step))
            if narrow:
                parts.extend(paired_edge_parts(profile, path.axis, scale, step))
        parts.sort(key=lambda part: (part.points[0] - start) @ path.axis)
        refined = physical_chain(parts, start, path.axis, anchor_scale, scale)
        if refined is None or abs((anchor - refined.origin) @ normal(refined.axis)) > 1.4 * radius:
            continue
        if not reciprocal_axis(refined, scale):
            continue
        refined.rank -= 9 * refined.residual / scale + 2.8 * abs((anchor - refined.origin) @ normal(refined.axis)) / scale
        alternatives.append(refined)
        if len(alternatives) == 7:
            break
    return sorted(alternatives, key=lambda item: -item.rank)


def shared_physical_fragment(a, b):
    """A crossing is allowed. Sustained claims on the same axial pixels are exclusive."""
    if abs(a.axis @ b.axis) < .985:
        return False
    perpendicular = normal(a.axis)
    for first in a.parts:
        for second in b.parts:
            along = (second.points - first.points[0]) @ a.axis
            length = (first.points[-1] - first.points[0]) @ a.axis
            near = abs((second.points - first.points[0]) @ perpendicular) <= max(2., .36 * min(first.width, second.width))
            shared = along[near & (along >= 0) & (along <= length)]
            if len(shared) >= 3 and np.ptp(shared) >= min(24, .60 * length):
                return True
    return False


def assign_physical_paths(options):
    """Compare complete one-to-one assignments, including the unresolved choice."""
    pool = [(0., ())]
    for group in options:
        pool = [(rank + (path.rank if path else 0), paths + (path,))
                for rank, paths in pool for path in [*group, None]
                if path is None or not any(other and shared_physical_fragment(other, path) for other in paths)]
        pool.sort(key=lambda item: -item[0])
        pool = pool[:32]
    return pool


def gap_state(a, b, axis, rivals):
    length = (b - a) @ axis
    if length <= 0:
        return "unobserved"
    for ends, radius in rivals:
        interval = strip_interval(a, axis, ends, radius)
        if interval is not None:
            low, high = interval
            if min(high, length) - max(low, 0) >= .65 * length:
                return "occluded"
    return "unobserved"


def bounded_native_contact(lab, matrix, origin, axis, width, residual, scale, rivals):
    """Bound a terminal transition when damaged paper makes its exact cutoff ambiguous."""
    side = normal(axis)
    padding = max(3 * scale, residual + 1.)
    positions = np.arange(-max(24 * scale, 4 * width), max(27 * scale, 5 * width), max(1., scale))
    centers = origin + positions[:, None] * axis
    half = max(2., .55 * width)
    offsets = np.array([-half - 5, -half - 3, -half - 1, -half * .4, 0,
                        half * .4, half + 1, half + 3, half + 5])
    lattice = centers[:, None] + offsets[:, None] * side
    if not ((lattice >= 1) & (lattice < np.asarray(lab.shape[1::-1]) - 1)).all():
        return None
    colors = sample_lab(lab, lattice)
    left, ink, right = (np.median(colors[:, a:b], axis=1) for a, b in ((0, 3), (3, 6), (6, 9)))
    before = (positions >= -max(19 * scale, 3 * width)) & (positions <= -2 * scale)
    material = np.median(ink[before], axis=0)
    separation = [np.linalg.norm(ink - flank, axis=1) for flank in (left, right)]
    contrast = np.median(np.minimum(*separation)[before])
    material_error = np.linalg.norm(ink - material, axis=1)
    stem = (material_error < max(14., .30 * contrast)) & (np.minimum(*separation) > max(12., .30 * contrast))
    if contrast < 19 or stem[before].mean() < .72 or not on_face(matrix, [origin])[0]:
        return None
    # Permit different flank tones near a tear. Each flank must remain stable
    # longitudinally and the new center must meet at least one of those surfaces.
    # A thin shadow, paper color change, or a rival shaft alone cannot bound entry.
    old_flanks = [np.median(flank[before], axis=0) for flank in (left, right)]
    paper = (np.minimum(*separation) < max(13., .29 * contrast)) & (material_error > max(15., .44 * contrast))
    limits = []
    for stop in np.flatnonzero(stem & (positions >= -5 * scale) & (positions <= 5 * scale)):
        if stem[stop + 2:].sum() > 2:
            continue
        for clear in np.flatnonzero(paper & (positions > positions[stop]) & (positions <= max(13 * scale, 2 * width))):
            after = slice(clear, clear + 10)
            if clear + 10 > len(positions) or paper[after].sum() < 7:
                continue
            stable = [np.linalg.norm(np.median(flank[after], axis=0) - old) < max(19., .32 * contrast)
                      for flank, old in zip((left, right), old_flanks)]
            if not all(stable):
                continue
            limits.append((positions[stop], positions[clear]))
            break
    if not limits:
        return None
    low, high = min(lo for lo, _ in limits) - 2 * scale, max(hi for _, hi in limits) + 2 * scale
    if any(covers_native_junction(origin + t * axis, axis, ends, radius, width)
           for ends, radius in rivals for t in (low, (low + high) / 2, high)):
        return None
    corners = np.array([origin + a * axis + b * side
                        for a, b in ((low, -padding), (high, -padding), (high, padding), (low, padding))])
    return {"corners": corners}


def physical_contact(lab, matrix, path, scale, anchor_scale, rivals):
    last = path.parts[-1]
    axis = path.axis
    origin = last.points[-1]
    if not stem_support(last, scale, anchor_scale):
        return None, None, "no_supported_paper_contact", []
    options = native_contact_options(lab, matrix, origin - axis * 115 * scale, 115 * scale, axis,
                                     last.width, path.residual, rivals)
    supported = [item for item in options if np.linalg.norm(item["point"] - origin) <= max(10 * scale, last.width)]
    visible = [item for item in supported if item["verdict"] == "native_visible_end"]
    if visible and not any(np.linalg.norm(item["point"] - visible[0]["point"]) > 8 * scale for item in visible[1:]):
        return visible[0], None, "native_visible_end", supported
    if len(visible) > 1:
        return None, None, "native_competing_ends", supported
    region = bounded_native_contact(lab, matrix, origin, axis, last.width, path.residual, scale, rivals)
    if region is not None:
        return None, region, "bounded_paper_contact", supported
    reason = supported[0]["verdict"] if supported else "no_supported_paper_contact"
    return None, None, reason, supported


def stem_support(part, scale, anchor_scale):
    return (part.width <= max(8 * scale, 1.65 * anchor_scale) and
            np.linalg.norm(part.points[-1] - part.points[0]) >= 3 * part.width)


def reconstruct_physical_paths(image, matrix, work, tracks):
    """CAM-06 native-pixel paths. Working-frame tracks supply tail proposals only."""
    size = np.asarray(image.shape[1::-1])
    scale_xy = size / np.asarray(work)
    scale = scale_xy.mean()
    to_work = np.array([[1 / scale_xy[0], 0, (1 / scale_xy[0] - 1) / 2],
                        [0, 1 / scale_xy[1], (1 / scale_xy[1] - 1) / 2], [0, 0, 1]])
    lab = cv.cvtColor(image, cv.COLOR_BGR2LAB)
    detected = cv.createLineSegmentDetector(cv.LSD_REFINE_STD).detect(lab[:, :, 0])[0]
    edges = [] if detected is None else detected.reshape(-1, 2, 2)
    edges = [edge for edge in edges if np.linalg.norm(edge[1] - edge[0]) >= 33 * scale]
    seeds, groups = [], []
    for track, confidence, _, _, evidence in tracks:
        ends = (track.ends + .5) * scale_xy - .5
        tail_cues = evidence.get("tail_cues", [False, False])
        directed = "anchor_work_px" in evidence
        if not directed and tail_cues == [False, True]:
            ends = ends[::-1]
        anchor = ((np.asarray(evidence["anchor_work_px"]) + .5) * scale_xy - .5 if directed else ends[0])
        anchor_scale = evidence.get("anchor_scale_work_px", max(3., track.width / 2)) * scale
        if not directed and np.linalg.norm(ends[1] - ends[0]) > 45 * scale:
            cues = [native_tail_shape(lab, pair, track.width * scale) for pair in (ends, ends[::-1])]
            if tail_cues.count(True) == 1 and cues[0] is not None:
                anchor, anchor_scale = cues[0]
            elif tail_cues.count(True) != 1 and sum(cue is not None for cue in cues) == 1:
                if cues[0] is None:
                    ends = ends[::-1]
                anchor, anchor_scale = next(cue for cue in cues if cue is not None)
                directed = True
        direction = ends[1] - ends[0]
        direction /= np.linalg.norm(direction)
        groups.append(physical_options(lab, anchor, direction, anchor_scale, scale, edges, directed))
        seeds.append((anchor, anchor_scale, directed or tail_cues.count(True) == 1, confidence))
    pool = assign_physical_paths(groups)
    best_rank, paths = pool[0]
    candidates = []
    for index, (anchor, anchor_scale, directed, confidence) in enumerate(seeds):
        path = paths[index]
        alternatives = [{"rank": round(item.rank, 1), "axis": item.axis.tolist(),
                         "segments": [[part.points[0].tolist(), part.points[-1].tolist()] for part in item.parts]}
                        for item in groups[index][:5]]
        competitors = [other[index] for total, other in pool[1:] if total >= best_rank - 14 and other[index] is not path]
        parts = [] if path is None else path.parts
        # Near-tied assignments may share a prefix. Retain only the part measured on
        # both candidate lines, and never localize the disputed front.
        disputed = False
        if path is not None:
            for rival in competitors:
                if rival is None:
                    parts, disputed = [], True
                    break
                end = parts[-1].points[-1] if parts else anchor
                front_limit = rival.parts[-1].points[-1]
                lateral_limit = max(3 * scale, path.parts[-1].width * .5)
                if (abs((end - rival.origin) @ normal(rival.axis)) <= lateral_limit and
                        (end - front_limit) @ rival.axis <= max(12 * scale, path.parts[-1].width)):
                    continue
                disputed = True
                retained = []
                for part in parts:
                    close = (abs((part.points - rival.origin) @ normal(rival.axis)) <= max(3 * scale, part.width * .45))
                    progress = (part.points - rival.origin) @ rival.axis
                    shared_support = np.zeros(len(progress), dtype=bool)
                    for segment in rival.parts:
                        low, high = (segment.points[[0, -1]] - rival.origin) @ rival.axis
                        shared_support |= (progress >= low - 3 * scale) & (progress <= high + 3 * scale)
                    close &= shared_support
                    first = np.flatnonzero(~close)
                    keep = len(close) if not len(first) else int(first[0])
                    if keep >= 5:
                        retained.append(replace(part, points=part.points[:keep]))
                    if keep < len(close):
                        break
                parts = retained
        if not parts and not directed:
            continue
        rivals = [(part.points[[0, -1]], part.width * .45) for i, other in enumerate(paths)
                  if i != index and other for part in other.parts]
        best, bounded, reason, reviews = (None, None, "competing_associations" if disputed else "tail_only", [])
        if parts and not disputed and directed:
            best, bounded, reason, reviews = physical_contact(lab, matrix @ to_work, path, scale, anchor_scale, rivals)
        elif parts and not disputed:
            reason = "native_direction_unknown"
        stem = [part for part in parts if stem_support(part, scale, anchor_scale)]
        if not stem and not directed:
            continue
        if parts and not stem and not disputed:
            reason = "attachment_only"
        observed = [(path.origin + ((part.points[[0, -1]] - path.origin) @ path.axis)[:, None] * path.axis).tolist()
                    for part in stem]
        ends = [observed[0][0], observed[-1][1]] if observed else [anchor.tolist(), anchor.tolist()]
        attachments = [{"ends_original_px": [part.points[0].tolist(), part.points[-1].tolist()],
                        "width_px": round(part.width, 2), "contrast_lab": round(part.contrast, 2)}
                       for part in parts if not stem_support(part, scale, anchor_scale)]
        gaps = [[first[1], second[0]] for first, second in zip(observed, observed[1:])]
        states = [gap_state(np.asarray(a), np.asarray(b), path.axis, rivals) for a, b in gaps]
        candidates.append({"anchor": anchor.tolist() if directed else None, "ends": ends,
                           "observed": observed, "gaps": gaps, "gap_states": states, "attachments": attachments,
                           "confidence": confidence,
                           "best": best, "bounded": bounded, "reason": reason, "reviews": reviews,
                           "tail_chroma": tail_appearance(lab, anchor, max(7, 1.3 * anchor_scale)) if directed else None,
                           "alternatives": alternatives, "disputed": disputed,
                           "fit_p90_original_px": round(path.residual, 2) if path is not None else None})
    conflicts = set()
    for i, first in enumerate(candidates):
        a = first["best"] or first["bounded"]
        if a is None:
            continue
        for j, second in enumerate(candidates[i+1:], i + 1):
            b = second["best"] or second["bounded"]
            if b is None:
                continue
            shared, _ = cv.intersectConvexConvex(a["corners"].astype(np.float32), b["corners"].astype(np.float32))
            if shared > 0:
                conflicts.update((i, j))
    for i in conflicts:
        candidates[i].update(best=None, bounded=None, reason="native_shared_ending")
    return candidates

# CAM-07 discovers strips in the unrectified image before considering tail identity.
# Only the final contact region is projected onto the calibrated paper plane.
GLOBAL_METHODS = ("luma", "chroma", "hough")


def global_edges(lab, methods, minimum=None):
    detector = cv.createLineSegmentDetector(cv.LSD_REFINE_STD)
    minimum = max(21., .024 * max(lab.shape[:2])) if minimum is None else minimum
    sources = []
    if "luma" in methods:
        light = lab[..., 0].copy()
        sources.append((detector.detect(light)[0], 1., 150))
        sources.append((detector.detect(cv.resize(light, None, fx=.67, fy=.67, interpolation=cv.INTER_AREA))[0], .67, 90))
    if "chroma" in methods:
        for index in (1, 2):
            channel = np.clip((lab[..., index].astype(np.float32) - 128) * 1.65 + 128, 0, 255).astype(np.uint8)
            sources.append((detector.detect(channel)[0], 1., 95))
    if "hough" in methods:
        light = cv.GaussianBlur(lab[..., 0], (5, 5), .9)
        edge_map = cv.Canny(light, 30, 82, L2gradient=True)
        lines = cv.HoughLinesP(edge_map, 1, np.pi / 720, 24, minLineLength=int(1.45 * minimum), maxLineGap=7)
        sources.append((lines, 1., 110))
    edges = []
    for lines, scale, limit in sources:
        if lines is None:
            continue
        lines = (lines.reshape(-1, 2, 2).astype(float) + .5) / scale - .5
        lengths = np.linalg.norm(lines[:, 1] - lines[:, 0], axis=1)
        edges.extend(lines[i] for i in np.argsort(-lengths, kind="stable")[:limit] if lengths[i] >= minimum)
    return edges


def scan_global_strip(lab, origin, axis, distance, search, widths=None):
    """Measure two flanks independently, including dark, light and chromatic material."""
    centers = origin + distance[:, None] * axis
    side = normal(axis)
    offset = np.arange(-search, search + 1)
    radii = [2, 3, 4, 5, 6, 8, 10, 13, 16, 20]
    if widths is not None:
        radii = [r for r in radii if max(2., .20 * widths) <= r <= max(4., .83 * widths)]
    half = search + max(radii) + 3
    margin = 1 + np.abs(side) * half
    inside = ((centers >= margin) & (centers <= np.asarray(lab.shape[1::-1]) - 1 - margin)).all(axis=1)
    if not inside.any():
        return None
    distance, centers = distance[inside], centers[inside]
    colors = sample_lab(lab, centers[:, None] + np.arange(-half, half + 1)[None, :, None] * side)
    idx = half + offset
    middle = colors[:, idx]
    best = np.zeros(middle.shape[:2], np.float32)
    width = np.zeros_like(best)
    for radius in radii:
        left = colors[:, idx - radius + 1] - colors[:, idx - radius - 2]
        right = colors[:, idx + radius - 1] - colors[:, idx + radius + 2]
        first, second = np.linalg.norm(left, axis=2), np.linalg.norm(right, axis=2)
        alignment = np.einsum("...i,...i->...", left, right) / np.maximum(1., first * second)
        flanks = (colors[:, idx - radius - 2] + colors[:, idx + radius + 2]) * .5
        plateau = np.linalg.norm(middle - flanks, axis=2)
        # Penalize monotone steps and wide shoulders. A soft shaft can have
        # lower gradient magnitude than its central contrast.
        response = (np.minimum(first, second) * (.65 + .35 * np.maximum(0, alignment)) +
                    .26 * np.minimum(plateau, 1.6 * np.minimum(first, second))) / (1 + .029 * radius)
        better = response > best
        best[better], width[better] = response[better], 2 * radius
    rows = np.arange(len(centers))
    col = np.argmax(best - (1.45 if widths is not None else .42) * abs(offset), axis=1)
    return distance, centers, colors, offset[col], best[rows, col], width[rows, col], middle[rows, col]


def global_parts(profile, axis, step, *, seed=False):
    if profile is None:
        return []
    distance, centers, _, shift, strength, width, material = profile
    # A stable weak paired edge can be useful on noisy paper. Noise is
    # estimated locally along the strip rather than from the full frame.
    material_noise = np.median(np.linalg.norm(np.diff(material, axis=0), axis=1)) if len(material) > 1 else 0
    good = strength >= max(7.5, min(15., 4.5 + .7 * material_noise))
    parts = []
    for lo, hi in runs(good, 2):
        hit = np.flatnonzero(good[lo:hi]) + lo
        if not len(hit):
            continue
        jump = ((abs(np.diff(shift[hit])) > 3) |
                (np.maximum(width[hit[1:]], width[hit[:-1]]) > 2.1 * np.minimum(width[hit[1:]], width[hit[:-1]])))
        for group in np.split(hit, np.flatnonzero(jump) + 1):
            if not len(group):
                continue
            start, end = group[0], group[-1]
            typical = float(np.median(width[group]))
            minimum = max(17. if seed else 15., 2.45 * typical)
            if (distance[end] - distance[start] < minimum or len(group) < .75 * (end - start + 1) or
                    np.quantile(abs(shift[group] - np.median(shift[group])), .85) > (3.2 if seed else 2.4)):
                continue
            points = centers[group] + shift[group, None] * normal(axis)
            parts.append(Fragment(points, typical, float(np.median(strength[group])),
                                  np.median(material[group], axis=0), len(group) / (end - start + 1)))
    return parts


def strip_fit(parts, direction):
    points = np.vstack([part.points for part in parts])
    x, y, u, v = cv.fitLine(points.astype(np.float32), cv.DIST_HUBER, 0, .01, .01).reshape(4)
    origin, axis = np.array([u, v], dtype=float), np.array([x, y], dtype=float)
    axis *= np.sign(axis @ direction)
    residual = float(np.quantile(abs((points - origin) @ normal(axis)), .9))
    return origin, axis, residual


def parallel_strips(edges, minimum, aspect):
    """Propose an axis from overlapping, separately detected line edges."""
    if not edges:
        return []
    lines = np.asarray(edges)
    delta = lines[:, 1] - lines[:, 0]
    unit = delta / np.linalg.norm(delta, axis=1)[:, None]
    pairs = []
    for i, (start, end) in enumerate(lines):
        axis = unit[i]
        side = normal(axis)
        along = np.sort((lines[i + 1:] - start) @ axis, axis=1)
        low, high = np.maximum(0., along[:, 0]), np.minimum(np.linalg.norm(end - start), along[:, 1])
        separation = (lines[i + 1:] - start) @ side
        width = abs(separation.mean(axis=1))
        good = ((abs(unit[i + 1:] @ axis) >= .992) & (high - low >= np.maximum(minimum, aspect * width)) &
                (width >= 2.6) & (width <= 33.) & (abs(separation[:, 0] - separation[:, 1]) <= 5.5))
        for k in np.flatnonzero(good):
            other = lines[k + i + 1]
            along_other = (other - start) @ axis
            transverse = np.interp([low[k], high[k]], along_other[np.argsort(along_other)],
                                   separation[k, np.argsort(along_other)])
            centers = start + np.array([low[k], high[k]])[:, None] * axis + .5 * transverse[:, None] * side
            pairs.append((high[k] - low[k], width[k], centers))
    return pairs


def paired_global_seeds(edges, lab):
    """Verify the edges against a sampled strip and estimate its centerline."""
    seeds = []
    for length, width, centers in sorted(parallel_strips(edges, 20., 2.8), key=lambda pair: -pair[0])[:250]:
        axis = centers[1] - centers[0]
        axis /= np.linalg.norm(axis)
        if any(abs(axis @ previous) >= .9998 and
               np.max(abs((centers - origin) @ normal(previous))) <= 1.8
               for _, origin, previous, _ in seeds):
            continue
        distance = np.linspace(2, length - 2, max(8, int(length / 2.5)))
        profile = scan_global_strip(lab, centers[0], axis, distance, 2, width)
        for part in global_parts(profile, axis, distance[1] - distance[0], seed=True):
            covered = np.linalg.norm(part.points[-1] - part.points[0])
            if covered >= .46 * length:
                origin, direction, residual = strip_fit([part], axis)
                if residual <= 2.6:
                    seeds.append((covered * min(1., part.contrast / 19), origin, direction, part))
    return seeds


def global_strip_models(lab, matrix, edges):
    """Fit locally measured centers and then validate the entire image-plane line."""
    minimum = max(37., .047 * max(lab.shape[:2]))
    proposals = paired_global_seeds(edges, lab)
    for start, end in edges:
        length = np.linalg.norm(end - start)
        axis = (end - start) / length
        distance = np.linspace(2, length - 2, max(6, int(length / 3)))
        profile = scan_global_strip(lab, start, axis, distance, 14)
        for part in global_parts(profile, axis, distance[1] - distance[0], seed=True):
            if printed_arc(matrix, part.points[[0, -1]], part.width):
                continue
            origin, fitted, residual = strip_fit([part], axis)
            length = np.linalg.norm(part.points[-1] - part.points[0])
            if residual <= 2.6 and abs(fitted @ axis) >= .993:
                proposals.append((length * min(1., part.contrast / 19), origin, fitted, part))
    models = []
    for _, origin, axis, seed in sorted(proposals, key=lambda proposal: -proposal[0]):
        size = np.asarray(lab.shape[1::-1]) - 1
        corners = np.array([[0, 0], [size[0], 0], size, [0, size[1]]])
        low, high = ((corners - origin) @ axis).min(), ((corners - origin) @ axis).max()
        distance = np.arange(low, high, 2.)
        if not on_face(matrix, origin + distance[::5, None] * axis).any():
            continue
        if any(abs(axis @ other.axis) > .99975 and
               np.max(abs((seed.points[[0, -1]] - other.origin) @ normal(other.axis))) < 2.3
               for other in models):
            continue
        parts = global_parts(scan_global_strip(lab, origin, axis, distance, 3, seed.width), axis, 2.)
        parts = [part for part in parts if not printed_arc(matrix, part.points[[0, -1]], part.width)]
        if sum(np.linalg.norm(part.points[-1] - part.points[0]) for part in parts) < minimum:
            continue
        refined, heading, residual = strip_fit(parts, axis)
        # Keep the originating model when remote clutter biases the robust fit.
        if (residual <= 2.5 and abs(heading @ axis) >= .9993 and
                np.max(abs((seed.points[[0, -1]] - refined) @ normal(heading))) <= 3.):
            origin, axis = refined, heading
        models.append(PhysicalPath(axis, origin, parts, 0., residual))
        if len(models) >= 160:
            break
    return models


def global_tail_paths(model, seed, matrix):
    """Attach an existing strip to a compact tail using its rear-facing geometry."""
    side = normal(model.axis)
    miss = abs((seed.center - model.origin) @ side)
    if miss > max(5.5, 2.0 * seed.scale if seed.direction_support >= 6 else 1.4 * seed.scale):
        return None
    if seed.direction_support >= 6:
        axis = model.axis * (1 if model.axis @ seed.axis > 0 else -1)
        alignment = float(axis @ seed.axis)
        if alignment < .949:
            return None
    else:
        delta = (model.parts[-1].points[-1] + model.parts[0].points[0]) * .5 - seed.center
        axis = model.axis * (1 if delta @ model.axis > 0 else -1)
        alignment = float(abs(axis @ seed.axis))
        if alignment < .82:
            return None
    parts = model.parts if axis @ model.axis > 0 else [
        replace(part, points=part.points[::-1]) for part in reversed(model.parts)]
    front = []
    for part in parts:
        measured = part.points[(part.points - seed.center) @ axis >= max(3., seed.scale)]
        if len(measured) < 6:
            continue
        # A broad feature is useful independently of the tail only when its
        # own two edges persist well beyond the width of the strip.
        length = np.linalg.norm(measured[-1] - measured[0])
        if part.width > max(15., 2.7 * seed.scale):
            start = (measured[0] - seed.center) @ axis
            if (start < 4.5 * part.width or length < 4.2 * part.width or part.contrast < 23):
                continue
        front.append(replace(part, points=measured))
    if not front:
        return None
    # Do not let a dark tear or printed edge beyond a long break define the
    # front. A separate distal strip needs compatible width and color, or
    # neighboring measured samples joining it to the approach.
    while len(front) > 1:
        previous, terminal = front[-2:]
        gap = (terminal.points[0] - previous.points[-1]) @ axis
        color_change = np.linalg.norm(terminal.color - previous.color)
        extent = np.linalg.norm(terminal.points[-1] - terminal.points[0])
        if (gap <= max(28., 3.8 * min(previous.width, terminal.width)) or color_change <= 38. or
                extent >= max(48., 7. * terminal.width)):
            break
        front.pop()
    nearest = float((front[0].points[0] - seed.center) @ axis)
    farthest = float((front[-1].points[-1] - seed.center) @ axis)
    if (farthest < max(65., 9 * seed.scale) or not on_face(matrix, front[-1].points[-3:]).all() or
            seed.direction_support == 0 and nearest > max(68., 10 * seed.scale)):
        return None
    if sum(np.linalg.norm(part.points[-1] - part.points[0]) for part in front if part.contrast >= 12) < 52:
        return None
    support = np.array([np.linalg.norm(part.points[-1] - part.points[0]) * min(1., part.contrast / 16)
                        for part in front])
    if support.sum() < 45:
        return None
    rear = max(0., 55. - .40 * max(0., nearest - 2 * seed.scale))
    # Reward corroboration across the line, including the front. A distant
    # isolated strip cannot win solely by pointing at the target.
    gaps = sum(max(0., float((b.points[0] - a.points[-1]) @ axis) - 35.)
               for a, b in zip(front, front[1:]))
    rank = (.60 * support.sum() + .80 * support.max() + rear + min(20., seed.strength * .16) -
            7. * miss - 260 * (1 - alignment) - .40 * gaps - .43 * max(0., nearest - 50.))
    return PhysicalPath(axis, model.origin, front, float(rank), model.residual)


def distinct_global_paths(paths):
    kept = []
    for path in sorted(paths, key=lambda item: -item.rank):
        end = path.parts[-1].points[-1]
        if not any(abs((end - other.origin) @ normal(other.axis)) <= 2.8 and
                   abs((end - other.parts[-1].points[-1]) @ other.axis) <= 23
                   for other in kept):
            kept.append(path)
    return kept[:6]


def terminal_surface(lab, point, axis, width):
    """Check that the exposed surface was already visible beside the approach."""
    side = normal(axis)
    lateral = width * .5 + 4
    offsets = np.array([-lateral - 5, -lateral - 2, -lateral, 0, lateral, lateral + 2, lateral + 5])
    distance = np.r_[np.arange(-24., -6.), np.arange(6., 24.)]
    lattice = point + distance[:, None, None] * axis + offsets[None, :, None] * side
    if not ((lattice >= 1) & (lattice < np.asarray(lab.shape[1::-1]) - 1)).all():
        return False
    pixels = sample_lab(lab, lattice)
    count = len(distance) // 2
    before, after = pixels[:count], pixels[count:]
    exposed = np.median(after[:, 3], axis=0)
    # A crossing surface changes both flanks. Compare the newly exposed
    # center to a continued flank, allowing a seam on the other side.
    for flank in (slice(0, 3), slice(4, 7)):
        approach = np.median(before[:, flank], axis=1)
        continuation = np.median(after[:, flank], axis=1)
        tone = np.median(approach, axis=0)
        noise = float(np.quantile(np.linalg.norm(approach - tone, axis=1), .65))
        limit = min(23., 11. + 1.3 * noise)
        if (np.linalg.norm(np.median(continuation, axis=0) - tone) <= limit and
                np.linalg.norm(exposed - tone) <= limit):
            return True
    return False


def contact_end_profile(lab, start, end, width, residual):
    """Review a finite strip at its observed end using fixed-width native samples."""
    axis = end - start
    length = np.linalg.norm(axis)
    axis /= length
    half = .5 * width
    step = max(1., half / 4)
    before = max(17., 4 * width)
    reach = max(8., 1.6 * width)
    progress = np.arange(-before, 2 * reach + step, step)
    offsets = np.array([-half - 5, -half - 2, -half - .8, -half + .8, 0,
                        half - .8, half + .8, half + 2, half + 5])
    lattice = end + progress[:, None, None] * axis + offsets[None, :, None] * normal(axis)
    if not ((lattice >= 1) & (lattice < np.asarray(lab.shape[1::-1]) - 1)).all():
        return "outside_pixels", None
    pixels = sample_lab(lab, lattice)
    left, right, center = np.moveaxis(pixels[:, [1, 7, 4], :], 1, 0)
    delta_l, delta_r = center - left, center - right
    pair = np.sqrt(np.maximum(0, np.einsum("ij,ij->i", delta_l, delta_r)))
    sharp = np.minimum(np.linalg.norm(pixels[:, 2] - pixels[:, 3], axis=1),
                       np.linalg.norm(pixels[:, 5] - pixels[:, 6], axis=1))
    reference = (progress < -2 * step) & (progress >= -min(length, before))
    signal = np.median(pair[reference])
    ink = np.median(center[reference], axis=0)
    ink_error = np.linalg.norm(center - ink, axis=1)
    supported = (pair > max(17., .48 * signal)) & (ink_error < max(22., .39 * signal))
    sharpness = np.median(sharp[reference])
    if signal < 24 or sharpness < max(7., .13 * signal) or supported[reference].mean() < .76:
        return "weak_or_irregular_strip", None

    # Where the center becomes paper, both immediate flanks must describe the
    # exposed patch. A continuation or a different surface across the break
    # supplies no contact location.
    paper_error = np.maximum(np.linalg.norm(delta_l, axis=1), np.linalg.norm(delta_r, axis=1))
    paper = (paper_error < max(15., min(27., .26 * signal))) & (ink_error > max(19., .53 * signal))
    last = np.flatnonzero(supported & (progress < reach))
    if not len(last) or progress[last[-1]] < -reach:
        return "no_adjacent_strip", None
    i = last[-1]
    if np.any(supported[i+1:]):
        return "strip_continues", None
    for j in np.flatnonzero(paper & (progress > progress[i]) & (progress <= progress[i] + reach)):
        after = (progress >= progress[j]) & (progress < progress[j] + reach)
        if after.sum() < 5 or paper[after].mean() < .84:
            continue
        prior = (progress >= progress[i] - reach) & (progress <= progress[i])
        if supported[prior].mean() < .75:
            continue
        background = np.median(center[after], axis=0)
        shoulders = [np.linalg.norm(np.median(flank[prior], axis=0) - background) for flank in (left, right)]
        if min(shoulders) > max(15., .22 * signal) or max(shoulders) > max(35., .44 * signal):
            return "paper_step_or_occluder", None
        gap = progress[j] - progress[i]
        point = end + .5 * (progress[i] + progress[j]) * axis
        along, across = .5 * gap + step, max(1.5, residual + .75)
        corners = np.array([point + a * along * axis + b * across * normal(axis)
                            for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
        strength = min(3., signal / 35) + min(2., sharpness / 18) + min(2., length / (8 * width))
        return "strip_to_paper", {
            "point": point, "corners": corners, "start": start, "end": end + progress[i] * axis,
            "exposed": lattice[after, 4], "surface_lab": background.round(1).tolist(),
            "rank": float(strength - gap / reach), "width_px": float(width),
            "paired_sections": int(supported[reference].sum()), "paper_sections": int(paper[after].sum()),
            "transition_px": float(gap), "contrast_lab": round(float(signal), 1),
            "edge_response_lab": round(float(sharpness), 1),
            "paper_flank_delta_lab": [round(float(value), 1) for value in shoulders],
        }
    return "no_exposed_paper", None


def line_trace_segment(lab, ends, width, radius):
    """Verify a proposed edge pair, then fit the center of the supported strip."""
    origin = ends[0]
    delta = ends[1] - origin
    length = np.linalg.norm(delta)
    axis = delta / length
    reach = max(24., min(.48 * radius, 1.4 * length))
    step = 2.
    distance = np.arange(-reach, length + reach, step)
    profile = scan_global_strip(lab, origin, axis, distance, 3, width)
    parts = global_parts(profile, axis, step)
    fitted = []
    for part in parts:
        progress = (part.points[[0, -1]] - origin) @ axis
        covered = progress[1] - progress[0]
        overlap = min(length, progress[1]) - max(0., progress[0])
        if (covered < max(26., .12 * radius, 5 * part.width) or overlap < .42 * length or
                not .65 * width <= part.width <= 1.55 * width):
            continue
        point, direction, residual = strip_fit([part], axis)
        if residual <= max(1.35, .18 * part.width) and abs(direction @ axis) >= .997:
            extent = (part.points - point) @ direction
            observed = point + extent[[0, -1], None] * direction
            fitted.append((covered * min(1., part.contrast / 16), observed, part, residual))
    return max(fitted, key=lambda value: value[0], default=None)


def line_trace_duplicates(first, second, width, overlap_fraction=.45):
    """Check proximity over the common supported extent rather than at crossings."""
    a, b = first
    delta = b - a
    length = np.linalg.norm(delta)
    axis = delta / length
    other = second[1] - second[0]
    if abs(axis @ other) < .996 * np.linalg.norm(other):
        return False
    endpoints = (second - a) @ axis
    order = np.argsort(endpoints)
    start, stop = endpoints[order]
    lo, hi = max(0., start), min(length, stop)
    if hi - lo < max(2 * width, overlap_fraction * min(length, stop - start)):
        return False
    offsets = (second - a) @ normal(axis)
    return np.max(abs(np.interp([lo, hi], endpoints[order], offsets[order]))) <= width


def detect_line_traces(image, matrix, radius):
    """Fit narrow foreground axes and independently review both visible ends."""
    from time import perf_counter

    from calibration02 import color_masks

    started = perf_counter()
    lab = cv.cvtColor(image, cv.COLOR_BGR2LAB)
    edges = global_edges(lab, ("luma", "hough"), minimum=max(16., .060 * radius))
    pairs = parallel_strips(edges, max(19., .083 * radius), 2.8)
    proposed = perf_counter()
    seeds = []
    for length, width, ends in sorted(pairs, key=lambda item: -item[0]):
        if width > max(10., .095 * radius):
            continue
        points = np.linspace(*ends, 5)
        mapped = transform(matrix, points)
        radii = np.linalg.norm(mapped, axis=1)
        if not np.isfinite(radii).all() or radii.min() > 1.05:
            continue
        ring = round(10 * radii[2]) / 10
        if ring >= .1 and np.max(abs(radii - ring)) < .046:
            continue
        if any(line_trace_duplicates(other, ends, max(1.5, .24 * min(w, width)))
               and .65 * w <= width <= 1.55 * w for w, other in seeds):
            continue
        seeds.append((width, ends))
    # Keep latency bounded without selecting a number of arrows.
    limit = 72
    fitted = []
    for width, ends in seeds[:limit]:
        value = line_trace_segment(lab, ends, width, radius)
        if value is not None:
            fitted.append(value)
    traces = []
    for rank, ends, part, residual in sorted(fitted, key=lambda value: -value[0]):
        radii = np.linalg.norm(transform(matrix, part.points), axis=1)
        if part.contrast < 17. or radii.min() > .97 or follows_paper_curve(matrix, part):
            continue
        duplicate = next((other for other in traces if
                          line_trace_duplicates(other["ends"], ends, max(1.8, .32 * min(part.width, other["width_px"])),
                                                overlap_fraction=.10)), None)
        if duplicate is not None:
            axis = duplicate["ends"][1] - duplicate["ends"][0]
            merged = [*duplicate["parts"], part]
            origin, direction, error = strip_fit(merged, axis)
            if error <= max(1.5, .2 * duplicate["width_px"]):
                positions = (np.vstack([item.points for item in merged]) - origin) @ direction
                duplicate.update(ends=origin + np.array([positions.min(), positions.max()])[:, None] * direction,
                                 residual_px=error, parts=merged)
            continue
        traces.append({"ends": ends, "width_px": part.width, "residual_px": residual,
                       "contrast_lab": part.contrast, "support": part.support,
                       "rank": rank, "parts": [part]})
    fitted_at = perf_counter()
    face_colors = None
    for index, trace in enumerate(traces, 1):
        trace.pop("parts")
        trace["competing_axes"] = [
            other_index for other_index, other in enumerate(traces, 1) if other_index != index and
            line_trace_duplicates(trace["ends"], other["ends"], .55 * (trace["width_px"] + other["width_px"]))
        ]
        trace["end_reviews"] = []
        trace["contacts"] = []
        if trace["competing_axes"]:
            trace["end_reviews"] = ["competing_axes", "competing_axes"]
            continue
        for ends in (trace["ends"], trace["ends"][::-1]):
            start, end = ends
            if np.linalg.norm(transform(matrix, [end])[0]) > 1.03:
                trace["end_reviews"].append("outside_face")
                continue
            verdict, option = contact_end_profile(lab, start, end, trace["width_px"], trace["residual_px"])
            if option is not None:
                # An end along a second observed trace can be an occlusion.
                rivals = [other for other in traces if other is not trace]
                if any(covers_native_junction(option["point"], (end - start) / np.linalg.norm(end - start),
                                              other["ends"], other["width_px"] * .5, trace["width_px"])
                       for other in rivals):
                    verdict = "competing_trace"
                elif not terminal_surface(lab, option["point"], (end - start) / np.linalg.norm(end - start),
                                          trace["width_px"]):
                    verdict = "surface_continuity_unresolved"
                else:
                    if face_colors is None:
                        face_colors = np.stack(color_masks(image))
                    exposed = option["exposed"]
                    x, y = np.rint(exposed).astype(int).T
                    radii = np.linalg.norm(transform(matrix, exposed), axis=1)
                    band = np.arange(5)[:, None] * .2
                    matches = (band - .035 <= radii) & (radii <= band + .235) & face_colors[:, y, x]
                    if np.any(matches, axis=0).mean() < .60:
                        verdict = "exposed_surface_disagrees_with_paper"
                    else:
                        trace["contacts"].append(option)
            trace["end_reviews"].append(verdict)
    finished = perf_counter()
    return traces, {"edges": len(edges), "edge_pairs": len(pairs), "eligible_proposals": len(seeds),
                    "profiled_proposals": min(limit, len(seeds)), "proposal_limit_reached": len(seeds) > limit,
                    "timing_ms": {"propose": round((proposed - started) * 1000, 2),
                                  "verify_and_fit": round((fitted_at - proposed) * 1000, 2),
                                  "review_ends": round((finished - fitted_at) * 1000, 2)}}


def contact_tile_edges(lab):
    """Preserve fine edge segments that a full-frame length ranking drops."""
    detector = cv.createLineSegmentDetector(cv.LSD_REFINE_STD, scale=1.)
    height, width = lab.shape[:2]
    light = lab[..., 0]
    edges = []
    for y in range(0, height, 170):
        for x in range(0, width, 170):
            left, top = max(x - 24, 0), max(y - 24, 0)
            tile = light[top:y+194, left:x+194].copy()
            detected = detector.detect(tile)[0]
            if detected is None:
                continue
            lines = detected.reshape(-1, 2, 2) + [left, top]
            length = np.linalg.norm(lines[:, 1] - lines[:, 0], axis=1)
            midpoint = lines.mean(axis=1)
            keep = ((length >= 9.) & (length < 62.) &
                    ((midpoint >= [x, y]) & (midpoint < [x+170, y+170])).all(axis=1))
            edges.extend(lines[np.flatnonzero(keep)[:60]])
    return np.asarray(edges).reshape(-1, 2, 2)


def detect_local_contacts(image, matrix, outline, shaft_mm, methods=("luma", "chroma")):
    """Find paper transitions without linking a whole shaft or knowing its direction."""
    from time import perf_counter

    from calibration02 import color_masks

    started = perf_counter()
    size = np.asarray(image.shape[1::-1])
    lower = np.maximum(np.floor(outline.min(axis=0)).astype(int) - 25, 0)
    upper = np.minimum(np.ceil(outline.max(axis=0)).astype(int) + 26, size)
    x, y = lower
    right, bottom = upper
    tile = image[y:bottom, x:right]
    report = {"proposals": 0, "reviewed": 0, "rejections": {}, "options": [], "timing_ms": {}}
    if min(tile.shape[:2]) < 44:
        return [], report
    # Bound the proposal image. Native sampling is limited to small strips at
    # the proposed ends, including on larger phone images.
    scale = min(1., 1100 / max(tile.shape[:2]))
    small = cv.resize(tile, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA) if scale < 1 else tile
    native = cv.cvtColor(tile, cv.COLOR_BGR2LAB)
    lab = cv.cvtColor(small, cv.COLOR_BGR2LAB) if scale < 1 else native
    local_to_image = np.array([[1., 0, x], [0, 1., y], [0, 0, 1.]])
    to_plane = matrix @ local_to_image
    projected_center = transform(np.linalg.inv(to_plane), [[0, 0], [.05, 0], [0, .05]])
    radius = np.sqrt(abs(np.linalg.det(projected_center[1:] - projected_center[0]))) / .05
    width_limit = np.clip(3.2 * radius * shaft_mm / 200, 7., 32.)
    whole_edges = np.asarray(global_edges(lab, methods, minimum=10.)).reshape(-1, 2, 2)
    tile_edges = contact_tile_edges(lab) if "tiles" in methods else np.empty((0, 2, 2))
    edges = np.concatenate((whole_edges, tile_edges))
    if not len(edges):
        return [], report
    native_edges = (edges + .5) / scale - .5
    probes = np.concatenate((native_edges, native_edges.mean(axis=1, keepdims=True)), axis=1)
    normalized = transform(to_plane, probes.reshape(-1, 2)).reshape(-1, 3, 2)
    radii = np.linalg.norm(normalized, axis=-1)
    lengths = np.linalg.norm(normalized[:, 0] - normalized[:, 1], axis=1)
    ring_band = abs(radii - np.rint(10 * radii[:, 2, None]) / 10).max(axis=1)
    printed = (radii[:, 2] > .07) & (ring_band < .018) & (np.ptp(radii, axis=1) < .24 * lengths)
    edges = edges[~printed & (radii.min(axis=1) < 1.06)]
    # Keep a bounded, spatially distributed set of proposals. Long coplanar
    # edges near the border otherwise consume most of the strip pass.
    cells = Counter()
    selected, short_edges = [], []
    for edge in sorted(edges, key=lambda e: -np.linalg.norm(e[1] - e[0])):
        cell = tuple(np.floor(edge.mean(axis=0) / 85).astype(int))
        if np.linalg.norm(edge[1] - edge[0]) < 62:
            short_edges.append(edge)
        if cells[cell] < 5 and len(selected) < 150:
            selected.append(edge)
            cells[cell] += 1
    edges = selected
    proposed = perf_counter()
    strips = [(p, axis) for _, _, axis, p in paired_global_seeds(edges, lab)]
    for start, end in edges:
        length = np.linalg.norm(end - start)
        axis = (end - start) / length
        # A single detected edge proposes a strip; its other edge is required
        # in the independently sampled profile. Review only near its two ends.
        reach = min(length, 105.)
        windows = [(0., length)] if length <= 2 * reach else [(0., reach), (length - reach, length)]
        for a, b in windows:
            distance = np.linspace(a, b, max(8, int((b - a) / 3) + 1))
            profile = scan_global_strip(lab, start, axis, distance, 10)
            strips.extend((part, axis) for part in global_parts(profile, axis, distance[1] - distance[0], seed=True))
    profiled = perf_counter()
    review, kept, tested = [], [], []
    counts = Counter()
    face_colors = None
    measured = []
    for part, direction in sorted(strips, key=lambda item: -item[0].contrast):
        length = np.linalg.norm(part.points[-1] - part.points[0]) / scale
        width = part.width / scale
        if width > width_limit or length < max(23., 4.5 * width):
            continue
        origin, axis, residual = strip_fit([part], direction)
        original = (part.points[[0, -1]] + .5) / scale - .5
        original -= ((original - ((origin + .5) / scale - .5)) @ normal(axis))[:, None] * normal(axis)
        measured.append((original, axis, width, residual / scale, "ridge_profile"))
    pairs = parallel_strips(short_edges, 10., 1.55)
    cells.clear()
    for length, width, ends in sorted(pairs, key=lambda pair: -pair[0] / np.sqrt(pair[1])):
        if length / scale < 12. or width / scale > width_limit:
            continue
        cell = tuple(np.floor(ends.mean(axis=0) / 78).astype(int))
        if cells[cell] >= 5:
            continue
        cells[cell] += 1
        centers = (ends + .5) / scale - .5
        axis = (ends[1] - ends[0]) / length
        measured.append((centers, axis, width / scale, 1., "local_edge_pair"))
    for original, axis, width, residual, method in measured:
        radii = np.linalg.norm(transform(to_plane, original), axis=1)
        for flip in (False, True):
            start, end = original[::-1] if flip else original
            ray = -axis if flip else axis
            if radii[0 if flip else 1] > 1.04 or any(
                np.linalg.norm(end - point) < 3 and ray @ heading > .995 and abs(width - other_width) <= 2
                for point, heading, other_width in tested
            ):
                continue
            tested.append((end, ray, width))
            verdict, option = contact_end_profile(native, start, end, width, residual)
            audit = {"method": method, "end_original_px": (end + lower).round(2).tolist(),
                     "start_original_px": (start + lower).round(2).tolist(), "width_px": round(width, 2)}
            if option is not None:
                if face_colors is None:
                    face_colors = np.stack(color_masks(small))
                exposed = option.pop("exposed")
                uv = np.rint((exposed + .5) * scale - .5).astype(int)
                uv = np.clip(uv, 0, np.asarray(small.shape[1::-1]) - 1)
                radii_after = np.linalg.norm(transform(to_plane, exposed), axis=1)
                # Matching flanks also occur inside a vane or a dark tear.
                # Require the exposed pixels to agree with the locally
                # projected face, allowing for uncertain printed boundaries.
                bands = (np.arange(5)[:, None] * .2 - .025 <= radii_after)
                bands &= radii_after <= (np.arange(1, 6)[:, None] * .2 + .025)
                fraction = float(np.mean(np.any(bands & face_colors[:, uv[:, 1], uv[:, 0]], axis=0)))
                audit.update(contact_original_px=(option["point"] + lower).round(2).tolist(),
                             surface_lab=option["surface_lab"], exposed_paper_fraction=round(fraction, 2),
                             paired_sections=option["paired_sections"], paper_sections=option["paper_sections"],
                             transition_px=option["transition_px"])
                if fraction < .6:
                    verdict = "exposed_surface_disagrees_with_paper"
                else:
                    for key in ("point", "corners", "start", "end"):
                        option[key] = option[key] + lower
                    option.update(method=method, exposed_paper_fraction=round(fraction, 2))
                    kept.append(option)
            counts[verdict] += 1
            review.append(audit | {"verdict": verdict})
    unique = []
    for option in sorted(kept, key=lambda item: -item["rank"]):
        rival = next((other for other in unique
                      if np.linalg.norm(option["point"] - other["point"]) <
                      max(3., .45 * min(option["width_px"], other["width_px"]))), None)
        if rival is not None:
            a, b = option["end"] - option["start"], rival["end"] - rival["start"]
            if a @ b < .96 * np.linalg.norm(a) * np.linalg.norm(b):
                rival["ambiguous"] = True
            continue
        option["ambiguous"] = False
        unique.append(option)
    for option in unique:
        option["ambiguous"] |= any(
            np.linalg.norm(option["start"] - other["end"]) <= max(6., option["width_px"])
            and np.linalg.norm(other["start"] - option["end"]) <= max(6., other["width_px"])
            for other in unique if other is not option
        )
    finished = perf_counter()
    report.update(proposals=len(edges), tile_edges=len(tile_edges), short_edge_pairs=len(pairs),
                  reviewed=len(tested), rejections=dict(counts),
                  options=review, withheld=len(unique) if len(unique) > 24 else 0,
                  timing_ms={"propose": round(1000 * (proposed - started), 2),
                             "fit": round(1000 * (profiled - proposed), 2),
                             "refine": round(1000 * (finished - profiled), 2)})
    return unique if len(unique) <= 24 else [], report


def follows_paper_curve(matrix, part):
    normalized = transform(matrix, part.points)
    radii = np.linalg.norm(normalized, axis=1)
    if np.ptp(radii) <= .050 and np.median(radii) >= .16:
        # A long paired response that hugs a level arc has little radial
        # extent. This test removes track-like chords along printed edges.
        return np.linalg.norm(normalized[-1] - normalized[0]) >= 2.5 * max(.015, np.ptp(radii))
    return False


def global_path_contact(lab, matrix, path, rivals):
    last = path.parts[-1]
    end = last.points[-1]
    if last.width > 23 or np.linalg.norm(last.points[-1] - last.points[0]) < max(19., 2.5 * last.width):
        return None, None, "no_supported_paper_contact", []
    # A long observed approach supports the check. The terminal review still
    # requires two edges and new paper, and checks for continuation past them.
    options = native_contact_options(lab, matrix, end - 115 * path.axis, 115., path.axis, last.width,
                                     min(path.residual, 3.), rivals)
    nearby = [item for item in options if np.linalg.norm(item["point"] - end) <= max(13., .9 * last.width)]
    visible = [item for item in nearby if item["verdict"] == "native_visible_end" and
               terminal_surface(lab, item["point"], path.axis, last.width)]
    if visible and not any(np.linalg.norm(item["point"] - visible[0]["point"]) > 6 for item in visible[1:]):
        return visible[0], None, "native_visible_end", nearby
    if visible:
        return None, None, "native_competing_ends", nearby
    bounded = bounded_native_contact(lab, matrix, end, path.axis, last.width, min(path.residual, 3.), 1., rivals)
    if bounded is not None and terminal_surface(lab, bounded["corners"].mean(axis=0), path.axis, last.width):
        return None, bounded, "bounded_paper_contact", nearby
    reason = nearby[0]["verdict"] if nearby else "no_supported_paper_contact"
    return None, None, "native_paper_not_visible" if reason == "native_visible_end" else reason, nearby


def global_bare_path(model):
    """Produce a coherent narrow path for an obscured or off-frame tail."""
    eligible = [part for part in model.parts if part.width <= 14 and part.contrast >= 12]
    if not eligible:
        return None
    longest = max(eligible, key=lambda part: np.linalg.norm(part.points[-1] - part.points[0]))
    length = np.linalg.norm(longest.points[-1] - longest.points[0])
    if length < 70 or length < 8 * longest.width:
        return None
    coherent = [longest]
    index = next(i for i, part in enumerate(eligible) if part is longest)
    for sign in (-1, 1):
        previous = longest
        for other in eligible[index + sign::sign] if index + sign >= 0 else ():
            gap = (other.points[0] - previous.points[-1]) @ model.axis if sign > 0 else (
                previous.points[0] - other.points[-1]) @ model.axis
            if (gap > max(45., 6 * longest.width) or np.linalg.norm(other.color - longest.color) > 38 or
                    max(other.width, longest.width) > 1.8 * min(other.width, longest.width)):
                break
            coherent.append(other)
            previous = other
    coherent.sort(key=lambda part: (part.points[0] - model.origin) @ model.axis)
    return replace(model, parts=coherent, rank=float(length * min(1., longest.contrast / 28)))


def sharp_global_edges(lab, part):
    """Distinguish a solid strip edge from a gradual cast shadow."""
    ends = part.points[[0, -1]]
    delta = ends[1] - ends[0]
    axis = delta / np.linalg.norm(delta)
    centers = ends[0] + np.linspace(.13, .87, 37)[:, None] * delta
    lattice = centers[:, None] + np.arange(-15., 16.)[None, :, None] * normal(axis)
    if not ((lattice >= 1) & (lattice < np.asarray(lab.shape[1::-1]) - 1)).all():
        return False
    pixels = sample_lab(lab, lattice)
    gradient = np.linalg.norm(np.diff(pixels, axis=1), axis=2)
    left = np.argmax(gradient[:, 3:15], axis=1) + 3
    right = np.argmax(gradient[:, 15:27], axis=1) + 15
    rows = np.arange(len(centers))
    level = np.minimum(np.linalg.norm(pixels[:, 15] - pixels[rows, left - 3], axis=1),
                       np.linalg.norm(pixels[:, 15] - pixels[rows, right + 4], axis=1))
    edges = np.minimum(gradient[rows, left], gradient[rows, right])
    return bool(np.median(edges / np.maximum(1., level)) >= .31)


def opaque_global_strip(lab, part):
    """Recognize a persistent foreground material across changing backgrounds."""
    ends = part.points[[0, -1]]
    delta = ends[1] - ends[0]
    length = np.linalg.norm(delta)
    if length < max(105., 14. * part.width):
        return False
    side = normal(delta / length)
    centers = ends[0] + np.linspace(.05, .95, 37)[:, None] * delta
    width = part.width
    offsets = np.array([-width / 2 - 5, -width / 2 - 3, -.20 * width, 0,
                        .20 * width, width / 2 + 3, width / 2 + 5])
    lattice = centers[:, None] + offsets[None, :, None] * side
    if not ((lattice >= 1) & (lattice < np.asarray(lab.shape[1::-1]) - 1)).all():
        return False
    pixels = sample_lab(lab, lattice)
    ink = np.median(pixels[:, 2:5], axis=1)
    left, right = pixels[:, :2].mean(axis=1), pixels[:, 5:].mean(axis=1)
    tone = np.median(ink, axis=0)
    consistency = np.linalg.norm(ink - tone, axis=1)
    separation = np.minimum(np.linalg.norm(ink - left, axis=1), np.linalg.norm(ink - right, axis=1))
    backgrounds = (left + right) * .5
    variation = np.linalg.norm(backgrounds[:, None] - backgrounds[None, :], axis=2)
    return bool(((consistency <= 16) & (separation >= 15)).mean() >= .76 and
                np.quantile(variation, .70) >= 30)


def reverse_global_path(path):
    return replace(path, axis=-path.axis, parts=[replace(part, points=part.points[::-1]) for part in reversed(path.parts)])


def global_rivals(paths, current):
    return [(part.points[[0, -1]], part.width * .5) for other in paths if other is not current and other
            for part in other.parts]


def supported_global_prefix(path, rivals):
    """Keep the observed common prefix of materially different assignments."""
    parts, disputed = path.parts, False
    for rival in rivals:
        if rival is not None:
            front = path.parts[-1].points[-1]
            rival_end = rival.parts[-1].points[-1]
            if (abs((front - rival.origin) @ normal(rival.axis)) <= 3.5 and
                    abs((front - rival_end) @ path.axis) <= 23):
                continue
        disputed = True
        if rival is None:
            return [], disputed
        overlap = []
        for part in parts:
            points = part.points
            progress = (points - rival.origin) @ rival.axis
            visible = np.zeros(len(points), bool)
            for fragment in rival.parts:
                low, high = (fragment.points[[0, -1]] - rival.origin) @ rival.axis
                visible |= (progress >= low - 3.) & (progress <= high + 3.)
            close = visible & (abs((points - rival.origin) @ normal(rival.axis)) <= max(2.5, .28 * part.width))
            missing = np.flatnonzero(~close)
            end = missing[0] if len(missing) else len(close)
            if end >= 6:
                overlap.append(replace(part, points=points[:end]))
            if len(missing):
                break
        parts = overlap
    return parts, disputed


def reconstruct_global_paths(image, matrix, methods=GLOBAL_METHODS):
    """Discover whole-frame strips, then resolve tail assignments and paper contacts."""
    lab = cv.cvtColor(image, cv.COLOR_BGR2LAB)
    edges = global_edges(lab, methods)
    models = global_strip_models(lab, matrix, edges)
    compact = [tail_spine(lab, collar) for peak in tail_seeds(lab)
               if (collar := compact_collar(lab, peak)) is not None]
    components = collar_seeds(image, lab)
    groups, tails = [], []
    for seed in sorted(compact + components, key=lambda item: (-item.direction_support, -item.strength)):
        if any(np.linalg.norm(seed.center - other.center) <= max(14., 2 * seed.scale) for other in tails):
            continue
        options = distinct_global_paths([path for model in models
                                         if (path := global_tail_paths(model, seed, matrix)) is not None and path.rank >= 74])
        if not options and not (seed.direction_support >= 6 and seed.strength >= 82):
            continue
        if seed.direction_support == 0 and seed.source == "component":
            viable = []
            for option in options:
                if option.rank >= 130 and option.parts[-1].width <= 14:
                    point, region, _, _ = global_path_contact(lab, matrix, option, [])
                    if point is not None or region is not None:
                        viable.append(option)
            options = viable
            if not options:
                continue
        tails.append(seed)
        groups.append(options)
        if len(tails) >= MAX_TRACKS:
            break

    assignments = assign_physical_paths(groups)
    rank, chosen = assignments[0]
    accepted = []
    for i, (seed, path) in enumerate(zip(tails, chosen)):
        alternatives = [{"rank": round(item.rank, 1), "axis": item.axis.tolist(),
                         "segments": [part.points[[0, -1]].tolist() for part in item.parts]} for item in groups[i]]
        close = [other[i] for total, other in assignments[1:] if total >= rank - max(13., .08 * (path.rank if path else 0))
                 and other[i] is not path]
        strong_collar = seed.direction_support >= 6 and seed.strength >= 82
        if path is None and groups[i] and not strong_collar:
            continue  # Another tail owns the same shaft evidence.
        parts, disputed = supported_global_prefix(path, close) if path else ([], bool(groups[i]))
        if disputed and not parts and seed.source == "component":
            continue
        reason = "competing_associations" if disputed else "tail_only" if not parts else None
        accepted.append((seed, path, parts, disputed, reason, alternatives, None))

    bare = [path for model in models if (path := global_bare_path(model)) is not None]
    for path in sorted(bare, key=lambda item: -item.rank):
        if len(accepted) >= MAX_TRACKS:
            break
        occupied = [item[1] for item in accepted if item[1]]
        if any(shared_physical_fragment(path, other) for other in occupied):
            continue
        longest = max(path.parts, key=lambda part: np.linalg.norm(part.points[-1] - part.points[0]))
        endpoints = np.array([path.parts[0].points[0], path.parts[-1].points[-1]])
        # A visible straight strip crossing both edges of the convex face
        # and ending off the face on both sides cannot stop on that face.
        if (not on_face(matrix, endpoints).any() or follows_paper_curve(matrix, longest) or
                longest.contrast < 20.):
            continue
        solid = opaque_global_strip(lab, longest)
        if not (solid or sharp_global_edges(lab, longest)):
            continue
        rivals = global_rivals(occupied, path)
        forward = global_path_contact(lab, matrix, path, rivals)
        backward = global_path_contact(lab, matrix, reverse_global_path(path), rivals)
        available = [review for review in (forward, backward) if review[0] is not None or review[1] is not None]
        if not available and solid and on_face(matrix, longest.points).mean() >= .25:
            covered_by_wide_strip = any(
                abs(path.axis @ other.axis) >= .985 and any(
                    part.width >= 1.8 * longest.width and np.count_nonzero(
                        (abs((longest.points - part.points[0]) @ normal(other.axis)) <= .55 * part.width) &
                        ((longest.points - part.points[0]) @ other.axis >= 0) &
                        ((longest.points - part.points[-1]) @ other.axis <= 0)
                    ) >= 18 for part in other.parts)
                for other in occupied
            )
            if covered_by_wide_strip:
                continue
            accepted.append((None, path, path.parts, False, "native_direction_unknown", [],
                             (None, None, "native_direction_unknown", [])))
            continue
        if len(available) != 1:
            continue
        if available[0] is backward:
            path = reverse_global_path(path)
        # Native sharp rings and creases can have cutoffs. Require a long
        # independent strip with a plausible rear away from the contact.
        region = available[0][0] or available[0][1]
        point = region["point"] if "point" in region else region["corners"].mean(axis=0)
        if (path.rank < 112 or np.linalg.norm(transform(matrix, [point])[0]) > 1.01 or
                printed_arc(matrix, np.array([path.parts[0].points[0], path.parts[-1].points[-1]]), 4)):
            continue
        accepted.append((None, path, path.parts, False, None, [], available[0]))

    candidates = []
    paths = [item[1] for item in accepted]
    for seed, path, parts, disputed, reason, alternatives, terminal in accepted:
        rivals = global_rivals(paths, path)
        anchor = seed.center.tolist() if seed is not None else None
        best, bounded, reviews = None, None, []
        if not disputed and parts:
            best, bounded, reason, reviews = global_path_contact(lab, matrix, path, rivals) if terminal is None else terminal
        observed = [part.points[[0, -1]].tolist() for part in parts]
        gaps = [[first[1], second[0]] for first, second in zip(observed, observed[1:])]
        states = [gap_state(np.asarray(a), np.asarray(b), path.axis, rivals) for a, b in gaps]
        candidates.append({"anchor": anchor, "ends": [observed[0][0], observed[-1][1]] if observed else [anchor, anchor],
                           "observed": observed, "gaps": gaps, "gap_states": states, "attachments": [],
                           "confidence": round(min(.99, (path.rank if path else seed.strength) / 520.), 3),
                           "best": best, "bounded": bounded, "reason": reason, "reviews": reviews,
                           "tail_chroma": tail_appearance(lab, seed.center, max(7., 1.3 * seed.scale)) if seed else None,
                           "alternatives": alternatives, "disputed": disputed,
                           "association_gap_px": (round(float((parts[0].points[0] - seed.center) @ path.axis), 1)
                                                  if parts and seed is not None else None),
                           "fit_p90_original_px": round(path.residual, 2) if path else None})
    # Two distinct strips cannot both localize the same occlusion or cutoff.
    for i, first in enumerate(candidates):
        a = first["best"] or first["bounded"]
        if a is None:
            continue
        for second in candidates[i + 1:]:
            b = second["best"] or second["bounded"]
            if b is None:
                continue
            overlap, _ = cv.intersectConvexConvex(a["corners"].astype(np.float32), b["corners"].astype(np.float32))
            if overlap > 0:
                for candidate in (first, second):
                    candidate.update(best=None, bounded=None, reason="native_shared_ending")
    counts = Counter(candidate["reason"] for candidate in candidates)
    return candidates, {"line_proposals": len(edges), "supported_fragments": sum(len(model.parts) for model in models),
                        "global_strip_models": len(models), "proposal_methods": list(methods),
                        "anchor_candidates": len(compact) + len(components), "anchor_rays": sum(map(len, groups)),
                        "anchored_axes": sum(item["anchor"] is not None for item in candidates),
                        "shaft_only_axes": sum(item["anchor"] is None for item in candidates),
                        "rejection_events": dict(counts)}
