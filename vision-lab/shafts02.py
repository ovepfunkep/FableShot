"""Line proposals, two-sided contrast and conservative endpoint hypotheses."""

import cv2 as cv
import numpy as np

from vision import RECT_RADIUS, RECT_SIZE

OFFSETS = np.arange(-12, 13, dtype=np.float32)
ORIGIN = np.full(2, RECT_SIZE / 2)


def cross_sections(lab, available, mid, axis, normal, positions):
    lattice = mid + positions[:, None, None] * axis + OFFSETS[None, :, None] * normal
    mx, my = (lattice[:, :, i].astype(np.float32) for i in range(2))
    colors = cv.remap(lab, mx, my, cv.INTER_LINEAR).astype(np.float32)
    valid = cv.remap(available, mx, my, cv.INTER_NEAREST).all(axis=1)
    left = np.median(colors[:, :3], axis=1)
    right = np.median(colors[:, -3:], axis=1)
    center = colors[:, 12]
    flank = (left + right) * .5
    delta = center - flank
    magnitude = np.linalg.norm(delta, axis=1)
    # Both flanks must differ from the center in the same Lab direction.
    differs = (np.einsum("ij,ij->i", center-left, center-right) > 160) & (magnitude > 17)
    blends = np.einsum("ijk,ik->ij", colors - flank[:, None], delta)
    shaft = blends > np.maximum(70, magnitude * magnitude * .49)[:, None]
    a = np.cumprod(shaft[:, 11::-1], axis=1).sum(axis=1)
    b = np.cumprod(shaft[:, 13:], axis=1).sum(axis=1)
    widths = np.where(valid & differs & (abs(a-b) <= 5), a + b + 1, 0)
    return widths, colors[:, 12], valid


def runs(support, gap):
    linked = cv.morphologyEx(support.astype(np.uint8)[None, :], cv.MORPH_CLOSE,
                             np.ones((1, gap + 1), np.uint8))[0]
    return np.flatnonzero(np.diff(np.r_[0, linked, 0])).reshape(-1, 2)


def endpoint(widths, colors, valid, first, last):
    """Return a narrow terminal pixel only when the opposite end has directional evidence."""
    if first < 9 or last + 9 >= len(widths) or last - first < 38:
        return None
    middle = widths[first+12:last-11]
    narrow = middle[(middle >= 2) & (middle <= 11)]
    if not len(narrow) or len(narrow) < .68 * len(middle):
        return None
    typical = np.median(narrow)
    sections = [(first, 1), (last, -1)]
    tail = []
    for end, direction in sections:
        indices = end + direction * np.arange(14)
        wide = widths[indices] >= typical + 4
        # A fin can be a widening or a widening with a chromatic change of any hue.
        chroma = np.linalg.norm(colors[indices, 1:] - np.median(colors[first+15:last-14, 1:], axis=0), axis=1)
        tail.append(np.count_nonzero(wide) >= 5 or np.count_nonzero(wide & (chroma > 19)) >= 3)
    if tail[0] == tail[1]:
        return None
    end, direction = sections[int(tail[0])]
    inside = widths[end + direction * np.arange(11)]
    outside = end - direction * np.arange(1, 9)
    if (np.count_nonzero((inside >= 2) & (inside <= typical + 2)) < 8 or
            not valid[outside].all() or np.any(widths[outside] >= 2)):
        return None
    return end


def line_proposals(rectified, available):
    lab = cv.cvtColor(rectified, cv.COLOR_BGR2LAB)
    edges = cv.Canny(lab[:, :, 0], 38, 101)
    for channel in (1, 2):
        edges |= cv.Canny(lab[:, :, channel], 23, 64)
    edges &= cv.erode(available, np.ones((5, 5), np.uint8)) * 255
    lines = cv.HoughLinesP(edges, 1, np.pi / 360, 28, minLineLength=30, maxLineGap=9)
    if lines is None:
        return
    lines = lines[:, 0].reshape(-1, 2, 2)
    lengths = np.linalg.norm(lines[:, 1] - lines[:, 0], axis=1)
    for index in np.argsort(-lengths, kind="stable")[:110]:
        pair, length = lines[index], lengths[index]
        axis = (pair[1] - pair[0]) / length
        normal = np.array([-axis[1], axis[0]])
        positions = np.arange(-length / 2 - 62, length / 2 + 63, dtype=np.float32)
        mid = pair.mean(axis=0)
        for shift in (0, -2, 2, -4, 4, -6, 6):
            center = mid + shift * normal
            widths, colors, valid = cross_sections(lab, available, center, axis, normal, positions)
            support = (widths >= 2) & (widths <= 21)
            for start, stop in runs(support, 7):
                length_supported = stop - start
                fraction = float(support[start:stop].mean())
                narrow = widths[start:stop]
                narrow = narrow[(narrow >= 2) & (narrow <= 11)]
                if (length_supported < 38 or fraction < .77 or len(narrow) < .55 * length_supported or
                        min(positions[stop-1], length/2) - max(positions[start], -length/2) < 20):
                    continue
                ends = center + positions[[start, stop - 1], None] * axis
                radii = np.linalg.norm(np.array([ends[0], ends.mean(axis=0), ends[1]]) - ORIGIN, axis=1)
                nearest_ring = round(radii[1] / RECT_RADIUS * 10) * RECT_RADIUS / 10
                if (min(radii) > RECT_RADIUS * 1.08 or
                        0 < nearest_ring <= RECT_RADIUS and max(abs(radii - nearest_ring)) < 4.2):
                    continue
                index = endpoint(widths, colors, valid, start, stop - 1)
                entry = center + positions[index] * axis if index is not None else None
                if entry is not None and np.linalg.norm(entry - ORIGIN) > RECT_RADIUS * 1.09:
                    entry = None
                rank = min(length_supported / 190, .54) + .36 * fraction + .10 * (entry is not None)
                yield rank, ends[0], ends[1], axis, entry, fraction, float(np.median(narrow))


def represents_same_trace(best, other):
    _, a, b, axis, _, _, width = best
    _, c, d, other_axis, _, _, other_width = other
    if abs(axis @ other_axis) < .990:
        return False
    extent = np.linalg.norm(b - a)
    along = np.sort((np.asarray([c, d]) - a) @ axis)
    start, stop = max(0, along[0]), min(extent, along[1])
    if stop - start < 19:
        return False
    sample = a + np.array([start, stop])[:, None] * axis
    other_normal = np.array([-other_axis[1], other_axis[0]])
    # Test separation at both ends of shared support. Diverging lines can have nearly identical entries.
    return max(abs((sample - c) @ other_normal)) < max(3.2, .54 * (width + other_width))


def detect_shafts(rectified, available):
    kept = []
    for proposal in sorted(line_proposals(rectified, available), key=lambda item: -item[0]):
        for best, entries in kept:
            if represents_same_trace(best, proposal):
                if proposal[4] is not None and proposal[0] >= best[0] - .12:
                    entries.append(proposal[4])
                break
        else:
            if len(kept) < 24:
                kept.append((proposal, [proposal[4]] if proposal[4] is not None else []))
    results = []
    for (rank, a, b, axis, entry, support, _), nearby in kept:
        # An alternative endpoint far from the strongest one leaves the observed line unresolved.
        if entry is not None and any(np.linalg.norm(entry - alt) > 9 for alt in nearby):
            entry = None
        results.append((rank, a, b, axis, entry, support))
    return results
