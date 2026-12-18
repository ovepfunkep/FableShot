"""Audit a supplied paper homography without refitting it or reading score labels.

The four printed colour changes are also features of the registration itself.
Residuals measure consistency with this image, not independent metric accuracy.
A missing or badly displaced edge can lower coverage instead of raising P95.
"""
import cv2 as cv
import numpy as np


_RADII = (40, 80, 120, 160)  # mm on a 400 mm face
_ANGLES = np.deg2rad(np.arange(1, 360, 2))
_OFFSETS = np.arange(-16, 16.01, 0.5)


def _profiles(bgr, H):
    """Sample radial BGR scans directly from the original, in paper units."""
    matrix = np.asarray(H, dtype=float).reshape(3, 3)
    if not np.isfinite(matrix).all() or np.linalg.matrix_rank(matrix) != 3:
        raise ValueError("A finite, invertible pixel-to-paper homography is required")
    radii = (np.array(_RADII)[:, None, None] + _OFFSETS) / 200
    dirs = np.stack((np.cos(_ANGLES), np.sin(_ANGLES)), axis=-1)
    xy = (radii[..., None] * dirs[:, None, :]).reshape(-1, len(_OFFSETS), 2)
    inv = np.linalg.inv(matrix)
    uvw = xy @ inv[:, :2].T + inv[:, 2]
    with np.errstate(divide="ignore", invalid="ignore"):
        uv = uvw[..., :2] / uvw[..., 2:]
    h, w = bgr.shape[:2]
    visible = ((uv >= 0) & (uv <= [w - 1, h - 1])).all(axis=(1, 2))
    uv[~visible] = 0
    scans = cv.remap(bgr, uv.astype(np.float32), None, cv.INTER_LINEAR)
    return scans.astype(np.float32), visible


def matches_ink(colours, indices):
    """Check each BGR sample against its expected printed colour band."""
    # Broad hue classes only check that both plateaus are plausible. The
    # transition estimate uses their local colours, not a fixed palette.
    h, s, v = cv.cvtColor(colours.astype(np.uint8)[:, None], cv.COLOR_BGR2HSV)[:, 0].T
    vivid = (v >= 40) & (s >= 45)
    classes = np.stack((vivid & (h >= 14) & (h <= 48),
                        vivid & ((h <= 13) | (h >= 164)),
                        vivid & (h >= 74) & (h <= 138),
                        (v < 155) & ((s <= 125) | (v < 70)),
                        (v >= 115) & (s <= 95)))
    return classes[indices, np.arange(len(indices))]


def _stats(offsets, total):
    errors = np.abs(offsets)
    return dict(samples=int(errors.size), attempted=total, coverage=errors.size / total,
                medianMM=float(np.median(errors)) if errors.size else None,
                p95MM=float(np.percentile(errors, 95)) if errors.size else None,
                signedMedianMM=float(np.median(offsets)) if errors.size else None)


def check_rings(bgr, H):
    """Check all four transitions. H maps source pixels to units of one radius."""
    if bgr.ndim != 3 or bgr.shape[2] != 3 or bgr.dtype != np.uint8:
        raise ValueError("Expected uint8 BGR image")
    scans, valid = _profiles(bgr, H)
    ring = np.repeat(np.arange(len(_RADII)), len(_ANGLES))
    inner = np.median(scans[:, _OFFSETS <= -11], axis=1)
    outer = np.median(scans[:, _OFFSETS >= 11], axis=1)
    contrast = np.linalg.norm(inner - outer, axis=-1)
    valid &= matches_ink(inner, ring) & matches_ink(outer, ring + 1) & (contrast >= 50)

    def cost(side):
        diff = np.linalg.norm(scans - side[:, None, :], axis=2)
        return np.minimum(diff / np.maximum(contrast[:, None], 1), 0.65)

    # Split each profile into two plateaus. Clip losses so a printed outline
    # or scratch has limited influence. Midpoint of ties handles a dark divider.
    left, right = cost(inner), cost(outer)
    losses = np.cumsum(left - right, axis=1)[:, :-1] + right.sum(axis=1, keepdims=True)
    best = losses.min(axis=1)
    ties = losses <= best[:, None] + 1e-4
    midpoints = (_OFFSETS[1:] + _OFFSETS[:-1]) / 2
    offsets = (ties @ midpoints) / ties.sum(axis=1)
    valid &= (best / len(_OFFSETS) < 0.2) & (np.abs(offsets) <= 10)
    details = [dict(radiusMM=r, **_stats(offsets[valid & (ring == i)], len(_ANGLES)))
               for i, r in enumerate(_RADII)]
    return dict(details=details, **_stats(offsets[valid], len(valid)))
