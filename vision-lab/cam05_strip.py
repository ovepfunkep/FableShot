"""Re-measure a directed CAM-05 shaft in native pixels, from the collar outward."""

import cv2 as cv
import numpy as np

from shafts02 import runs
from shafts03 import normal, sample_lab


def aligned_strip(lab, anchor, direction, length, width):
    """Find a straight ray with sustained, opposite edges of the same ribbon."""
    step = max(1., width / 9)
    distance = np.arange(0., min(length * 1.65, np.hypot(*lab.shape[:2])) + step, step)
    search = (distance >= max(2 * width, .32 * length)) & (distance < 1.23 * length)
    if not search.any():
        return None
    half_step = max(2, round(width * .09))
    radii = np.unique(np.maximum(2, np.rint(width * np.array([.17, .23, .30, .39, .50, .65, .82])).astype(int)))
    radius = int(radii[-1]) + 2 * half_step + 1
    offsets = np.arange(-radius, radius + 1)
    left = radius - half_step - radii
    right = radius - half_step + radii
    shoulders = radii + 2 * half_step
    bounds = np.asarray(lab.shape[1::-1]) - 1
    window = max(5, round(2.4 * width / step) | 1)
    long_window = max(window, round(5 * width / step) | 1)
    angles = np.arange(-12., 12.01, max(.25, np.degrees(.25 * width / length)))
    best = None
    for angle in np.unique(np.r_[angles, 0.]):
        theta = np.radians(angle)
        axis = direction * np.cos(theta) + normal(direction) * np.sin(theta)
        centers = anchor + distance[:, None] * axis
        grid = centers[:, None] + offsets[None, :, None] * normal(axis)
        inside = ((grid[:, 0] >= 1) & (grid[:, 0] < bounds) &
                  (grid[:, -1] >= 1) & (grid[:, -1] < bounds)).all(axis=1)
        pixels = sample_lab(lab, grid)
        # Only the interior columns have two transverse neighbours. Compute
        # Lab dot products in place along the channel axis of those sections.
        axial = np.gradient(pixels[:, half_step:-half_step], axis=0)
        along = np.sqrt(np.einsum("ijk,ijk->ij", axial, axial)) * half_step / step
        across = pixels[:, 2 * half_step:] - pixels[:, :-2 * half_step]
        magnitude = np.sqrt(np.einsum("ijk,ijk->ij", across, across))
        gradient = np.clip(magnitude - .75 * along, 0, 70)
        peaks = np.maximum(np.maximum(gradient[:, :-2], gradient[:, 1:-1]), gradient[:, 2:])
        first, second = peaks[:, left - 1], peaks[:, right - 1]
        center = pixels[:, [radius]]
        contrast = np.sqrt(np.maximum(0, np.einsum("ijk,ijk->ij", center - pixels[:, radius - shoulders],
                                                   center - pixels[:, radius + shoulders])))
        reversal = -np.einsum("ijk,ijk->ij", across[:, left], across[:, right]) / np.maximum(1, magnitude[:, left] * magnitude[:, right])
        balance = np.minimum(first, second) / np.maximum(1, np.maximum(first, second))
        signal = np.sqrt(first * second) * np.minimum(1, contrast / 38) * (.5 + .5 * balance)
        signal *= np.clip(.6 + .4 * reversal, .2, 1)
        signal[~inside] = 0
        smooth = cv.blur(signal, (1, long_window), borderType=cv.BORDER_CONSTANT)
        rating = np.maximum(smooth.max(axis=1)[search] - 9, 0).sum() * step
        if rating > 0 and (best is None or rating > best[0]):
            chosen = smooth.argmax(axis=1)
            local = cv.blur(signal, (1, window), borderType=cv.BORDER_CONSTANT)
            best = (rating, axis, distance, pixels, inside, local[np.arange(len(local)), chosen], radii[chosen])
    return best


def shaft_run(distance, quality, half_width, pixels, inside, length, width):
    step = distance[1]
    search = inside & (distance > max(2 * width, .27 * length))
    if not search.any():
        return None
    peak = np.quantile(quality[search], .92)
    strong = search & (quality >= max(9, .41 * peak))
    spans = [(a, b) for a, b in runs(strong, max(1, int(.9 * width / step)))
             if (b - a) * step > max(22, 2.4 * width)]
    seeded = [(a, b) for a, b in spans if distance[a] + 1.5 * width <= length]
    if peak < 10 or not seeded:
        return None
    start, end = max(seeded, key=lambda span: np.maximum(quality[slice(*span)] - 5, 0).sum())
    # Bridge a short interruption only when the downstream strip has compatible
    # width and material. A later hole or a printed line is a separate object.
    center = pixels[:, pixels.shape[1] // 2]
    for a, b in spans:
        if a < end or (a - end) * step > 3 * width:
            continue
        near = max(2, round(width / step))
        before, after = slice(end - near, end), slice(a, a + near)
        ratio = np.median(half_width[after]) / np.median(half_width[before])
        center_col = pixels.shape[1] // 2
        flank = min(center_col, round(np.median(half_width[before])) + 3)
        gap = pixels[end:a]
        paper = ((np.linalg.norm(gap[:, center_col] - gap[:, center_col-flank], axis=1) < 14) &
                 (np.linalg.norm(gap[:, center_col] - gap[:, center_col+flank], axis=1) < 14))
        if len(paper) and any((j-i)*step >= 1.5*width for i, j in runs(paper, 1)):
            break
        if .6 <= ratio <= 1.55 and np.linalg.norm(np.median(center[after], axis=0) -
                                                  np.median(center[before], axis=0)) < 28:
            end = b
    return distance[start], distance[end - 1]


def stripe_edges(pixels, distance, inside, end, width):
    """Finite line segments in a rectified strip, expressed in axial/native pixels."""
    radius = pixels.shape[1] // 2
    raster = pixels.transpose(1, 0, 2).astype(np.uint8)
    raster = cv.resize(raster, (round(distance[-1]) + 1, raster.shape[0]))
    detector = cv.createLineSegmentDetector(cv.LSD_REFINE_STD)
    edges = []
    for channel in cv.split(raster):
        segments = detector.detect(channel)[0]
        if segments is None:
            continue
        for segment in segments.reshape(-1, 2, 2):
            first, last = sorted(segment, key=lambda p: p[0])
            # cv.resize maps pixel centers with a half-pixel translation.
            lo, hi = ((np.asarray([first[0], last[0]]) + .5) * len(distance) / raster.shape[1] - .5) * distance[1]
            if hi < end - 2 * width or lo > end + 4 * width or hi - lo < max(10, .75 * width):
                continue
            slope = (last[1] - first[1]) / (hi - lo)
            i, j = np.clip(np.rint(np.array([lo, hi]) / distance[1]).astype(int), 0, len(inside) - 1)
            if abs(slope) <= .15 and inside[i:j+1].all():
                edges.append((lo, hi, .5 * (first[1] + last[1]) - radius, slope))
    return sorted(edges)


def lateral(edge, distance):
    start, end, offset, slope = edge
    return offset + slope * (distance - .5 * (start + end))


def terminal_pair(edges, end, width):
    pairs = []
    for i, first in enumerate(edges):
        for second in edges[i+1:]:
            lo, hi = max(first[0], second[0]), min(first[1], second[1])
            if hi - lo < max(7, .6 * width):
                continue
            mid = .5 * (lo + hi)
            left, right = sorted((first, second), key=lambda s: lateral(s, mid))
            diameter = lateral(right, mid) - lateral(left, mid)
            offset = .5 * (lateral(right, mid) + lateral(left, mid))
            if (max(4., .35 * width) < diameter < 1.6 * width and abs(offset) <= .65 * width and
                    min(lateral(right, x) - lateral(left, x) for x in (lo, hi)) >= .5 * diameter):
                pairs.append((lo, hi, left, right, diameter))
    cursor = end
    connected = []
    for pair in sorted(pairs):
        lo, hi = pair[:2]
        if lo > cursor + .65 * width:
            break
        if hi >= end - 2 * width:
            cursor = max(cursor, hi)
            connected.append(pair)
    if not connected:
        return None

    def support(pair):
        lo, hi, left, right, _ = pair
        return hi + .12 * min(hi - lo, 3 * width) - .125 * abs(lateral(left, hi) + lateral(right, hi))

    lo, hi, left, right, diameter = max(connected, key=support)
    far = max(left[1], right[1])
    for segment in edges:
        if segment[0] <= far + .45 * diameter and any(
                abs(lateral(segment, segment[0]) - lateral(edge, segment[0])) <= .22 * diameter and
                abs(segment[3] - edge[3]) < .09 for edge in (left, right)):
            far = max(far, segment[1])
    return lo, hi, left, right, diameter, far


def last_strip_break(lab, anchor, direction, length, width):
    """The last visible end is an estimate, including when another shaft covers it."""
    if length < 45 or width < 3 or width > 50:
        return None
    width = np.clip(width, 4, 36)
    strip = aligned_strip(lab, anchor, direction, length, width)
    if strip is None:
        return None
    _, axis, distance, pixels, inside, quality, radii = strip
    span = shaft_run(distance, quality, radii, pixels, inside, length, width)
    if span is None:
        return None
    pair = terminal_pair(stripe_edges(pixels, distance, inside, span[1], width), span[1], width)
    if pair is None:
        return None
    lo, hi, left, right, diameter, far = pair
    step = distance[1]
    radius = pixels.shape[1] // 2
    if not np.any(inside & (distance >= far + 1.5 * diameter)):
        return None
    window = max(1, round(.22 * diameter / step))
    band = (distance >= far - .25 * diameter) & (distance <= far + max(5, diameter)) & inside
    last, strength = far, 0.
    for k in np.flatnonzero(band):
        if k < window or k + window >= len(distance) or not inside[k-window:k+window+1].all():
            continue
        x = distance[k]
        sides = [lateral(edge, x) for edge in (left, right)]
        if sides[1] <= sides[0] or max(abs(v) for v in sides) >= radius:
            continue
        cols = np.rint(radius + np.linspace(*sides, 7)[1:-1]).astype(int)
        before = np.median(pixels[k-window:k, cols], axis=0)
        after = np.median(pixels[k+1:k+window+1, cols], axis=0)
        value = np.median(np.linalg.norm(before - after, axis=-1)) / (1 + abs(x - far) / max(5, diameter))
        if value > strength:
            last, strength = x, value
    color_break = strength >= 12
    if not color_break:
        # A hole can have the same colour as the end of the shaft. If both
        # measured edges die out together, their last break still gives a point.
        following = (distance >= far + diameter) & (distance <= far + 3 * diameter) & inside
        previous = (distance >= lo) & (distance <= hi)
        if (abs(left[1] - right[1]) > 2 * diameter or not following.any() or not previous.any() or
                np.median(quality[following]) >= .75 * np.median(quality[previous])):
            return None
        last = far
    side = normal(axis)

    def center(x):
        return anchor + x * axis + .5 * (lateral(left, x) + lateral(right, x)) * side

    point = center(last)
    # Include the disagreement between paired edges and the transverse colour break.
    along = max(step, last - hi, abs(last - far), .5 * diameter)
    across = max(2., .5 * diameter)
    corners = np.array([point + s * along * axis + t * across * side for s, t in
                        ((-1, -1), (1, -1), (1, 1), (-1, 1))])
    following = np.flatnonzero(inside & (distance > last) & (distance <= last + diameter))
    # Count similar center/flank sections for the existing native-review schema.
    # This evidence is reported independently from the termination decision.
    middle = int(np.clip(round(radius + .5 * (lateral(left, last) + lateral(right, last))), 0, 2 * radius))
    flank = round(.5 * diameter + 2)
    colors = pixels[following]
    clear = np.zeros(len(colors), bool)
    if 0 <= middle - flank and middle + flank <= 2 * radius:
        clear = ((np.linalg.norm(colors[:, middle] - colors[:, middle - flank], axis=1) < 18) &
                 (np.linalg.norm(colors[:, middle] - colors[:, middle + flank], axis=1) < 18))
    return {"point": point, "corners": corners, "rank": float(strength), "verdict": "last_strip_break",
            "termination_evidence": "transverse_color_change" if color_break else "both_edges_end",
            "paired_sections": int(((distance >= lo) & (distance <= hi) & inside).sum()),
            "paper_sections": int(clear.sum()),
            "width_px": round(float(diameter), 1), "transition_strength_lab": round(float(strength), 1),
            "paired_edges_original_px": [[(anchor + x * axis + lateral(edge, x) * side).tolist()
                                          for x in (lo, hi)] for edge in (left, right)],
            "supported_centerline_original_px": [center(x).tolist() for x in (lo, hi)]}
