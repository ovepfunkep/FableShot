"""Local media decoding, target calibration and shaft observations."""

import base64
import hashlib
import io
import json
from math import hypot, isfinite
from os import fstat
from pathlib import Path
import re
from stat import FILE_ATTRIBUTE_REPARSE_POINT, S_ISLNK, S_ISREG
from time import perf_counter

import cv2 as cv
import numpy as np
from PIL import Image, ImageOps

from contact03 import plane_corridor, score_range, series_range
from core import (LOCAL_ANALYSIS_ALGORITHMS, ARC_ALGORITHMS, IMAGE_PLANE_ALGORITHMS, DIAMETER_MM, EPSILON, PROFILE, RING_RADII, SCHEMA_VERSION, frame_index, original_to_work,
                  project, score, work_to_original)

PHOTO = {".jpg", ".jpeg", ".png"}
VIDEO = {".mp4", ".mov", ".avi", ".m4v"}
PHOTO_BYTES = 24 * 1024**2
VIDEO_BYTES = 180 * 1024**2
PIXELS = 16_000_000
WORK_EDGE = 1280
RECT_SIZE = 512
RECT_RADIUS = 216
MAX_DURATION = 600


def check_size(width, height):
    if not (32 <= width <= 8192 and 32 <= height <= 8192 and width * height <= PIXELS):
        raise ValueError("Unsupported dimensions (32–8192 px, at most 16 MP)")


def read_photo(data):
    if not 0 < len(data) <= PHOTO_BYTES:
        raise ValueError("Photo exceeds file size limit or is empty")
    try:
        with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as source:
            check_size(*source.size)
            if getattr(source, "is_animated", False):
                raise ValueError("Animated photos are unsupported")
            orientation = source.getexif().get(274, 1)
            rgb = np.array(ImageOps.exif_transpose(source).convert("RGB"))
            return cv.cvtColor(rgb, cv.COLOR_RGB2BGR), orientation
    except (OSError, SyntaxError, Image.DecompressionBombError) as error:
        raise ValueError("Cannot decode JPEG/PNG photo") from error


def read_video(path, timestamp):
    with Path(path).open("rb") as source:
        header = source.read(16)
    if not video_header(header, Path(path).suffix.lower()):
        raise ValueError("File does not match an allowed local video container")
    capture = cv.VideoCapture(str(path), cv.CAP_FFMPEG)
    try:
        if not capture.isOpened():
            raise ValueError("Cannot open video with local OpenCV codec")
        # Backends that support rotation expose display-oriented frames after decoding.
        capture.set(cv.CAP_PROP_ORIENTATION_AUTO, 1)
        check_size(capture.get(cv.CAP_PROP_FRAME_WIDTH), capture.get(cv.CAP_PROP_FRAME_HEIGHT))
        fps = capture.get(cv.CAP_PROP_FPS)
        count = capture.get(cv.CAP_PROP_FRAME_COUNT)
        if not (isfinite(count) and 0 < count <= 144000 and isfinite(fps)
                and 0 < fps <= 240 and count / fps <= MAX_DURATION):
            raise ValueError("Unsupported video metadata or duration (maximum 10 minutes)")
        index = frame_index(timestamp, fps, count)
        if index and not capture.set(cv.CAP_PROP_POS_FRAMES, index):
            raise ValueError("Video backend cannot seek")
        ok, image = capture.read()
        if not ok or image is None:
            raise ValueError("Cannot decode selected video frame")
        if abs(capture.get(cv.CAP_PROP_POS_FRAMES) - index - 1) > 0.1:
            raise ValueError("Video backend did not confirm the requested frame index")
        check_size(*image.shape[1::-1])
        position_ms = capture.get(cv.CAP_PROP_POS_MSEC)
        return image, {
            "kind": "video", "index": index, "requested_timestamp_s": timestamp,
            "nominal_timestamp_s": index / fps, "nominal_duration_s": count / fps,
            "backend_timestamp_s": position_ms / 1000 if isfinite(position_ms) and position_ms > 0 else None,
            "nominal_fps": fps,
        }
    finally:
        capture.release()


def video_header(header, suffix):
    if suffix == ".avi":
        return header[:4] == b"RIFF" and header[8:12] == b"AVI "
    return suffix in VIDEO and header[4:8] in (b"ftyp", b"wide", b"moov", b"mdat", b"free")


def read_media(path, timestamp, *, identify=False):
    path = Path(path)
    suffix = path.suffix.lower()
    limit = PHOTO_BYTES if suffix in PHOTO else VIDEO_BYTES
    if suffix not in PHOTO | VIDEO or not path.is_file() or not 0 < path.stat().st_size <= limit:
        raise ValueError("Expected bounded local JPEG, PNG, MP4, MOV, AVI or M4V")
    if suffix in PHOTO:
        if timestamp:
            raise ValueError("Timestamp applies to video only")
        with path.open("rb") as source:
            data = source.read(PHOTO_BYTES + 1)
        image, orientation = read_photo(data)
        frame = {"kind": "photo", "index": 0, "exif_orientation_applied": orientation}
        if identify:
            frame["media_sha256"] = hashlib.sha256(data).hexdigest()
        return image, frame
    if not identify:
        return read_video(path, timestamp)
    with path.open("rb") as source:
        before = fstat(source.fileno())
        digest = hashlib.file_digest(source, "sha256").hexdigest()
        image, frame = read_video(path, timestamp)
        after = path.stat()
        if (before.st_size, before.st_mtime_ns, before.st_ino) != (after.st_size, after.st_mtime_ns, after.st_ino):
            raise ValueError("Video changed while decoding")
    return image, frame | {"media_sha256": digest}


def original_frame_id(image, index):
    width, height = image.shape[1::-1]
    digest = hashlib.sha256(np.asarray([width, height, index], dtype="<i4"))
    digest.update(np.ascontiguousarray(image))
    return digest.hexdigest()


def preview_frame(image, frame):
    return {
        "schema_version": 1,
        "frame": frame | {"id": original_frame_id(image, frame["index"]), "original_size": list(image.shape[1::-1])},
        "preview_png": encode_png(image),
    }


def masks_for(image):
    hue, saturation, value = cv.split(cv.cvtColor(image, cv.COLOR_BGR2HSV))
    color = (saturation > 65) & (value > 48)
    return [
        color & (hue >= 16) & (hue <= 44),
        color & ((hue <= 13) | (hue >= 168)),
        color & (hue >= 79) & (hue <= 132),
        (value < 103) & ((saturation < 110) | (value < 50)),
        (saturation < 60) & (value > 152),
    ]


def ellipse_matrix(ellipse):
    (x, y), (a, b), degrees = ellipse
    angle = np.deg2rad(degrees)
    c, s = np.cos(angle), np.sin(angle)
    axes = np.array([[c, s], [-s, c]]) / np.array([[a / 2], [b / 2]])
    return np.vstack((np.column_stack((axes, -axes @ [x, y])), [0, 0, 1]))


def transform(matrix, points):
    array = np.asarray(points, dtype=np.float64).reshape(-1, 1, 2)
    return cv.perspectiveTransform(array, np.asarray(matrix, dtype=np.float64)).reshape(-1, 2)


def ellipse_candidates(mask):
    closed = cv.morphologyEx(mask.astype(np.uint8), cv.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    contours, _ = cv.findContours(closed, cv.RETR_LIST, cv.CHAIN_APPROX_NONE)
    found = []
    for contour in sorted(contours, key=cv.contourArea, reverse=True)[:32]:
        if len(contour) < 30 or cv.contourArea(contour) < 125:
            continue
        ellipse = cv.fitEllipse(contour)
        if min(ellipse[1]) < 12:
            continue
        points = transform(ellipse_matrix(ellipse), contour)
        residual = float(np.quantile(np.abs(np.linalg.norm(points, axis=1) - 1), .9))
        if residual <= .09:
            found.append((ellipse, contour, residual))
    return found


ANGLES = np.linspace(0, 2 * np.pi, 96, endpoint=False)
UNIT = np.column_stack((np.cos(ANGLES), np.sin(ANGLES)))


def face_evidence(matrix, masks):
    """Test projected annuli over the full circumference, including frame coverage."""
    inverse = np.linalg.inv(matrix)
    height, width = masks[0].shape
    outline = transform(inverse, UNIT)
    if not np.isfinite(outline).all() or np.any(outline < 3) or np.any(outline > [width - 4, height - 4]):
        return None, "face_cropped"
    if min(np.ptp(outline, axis=0)) < 115:
        return None, "face_too_small"
    support = []
    for i, mask in enumerate(masks):
        samples = np.vstack([UNIT * (i * .2 + offset) for offset in (.044, .079, .127, .158)])
        mapped = transform(inverse, samples)
        if not np.isfinite(mapped).all() or np.any(mapped < 0) or np.any(mapped > [width - 1, height - 1]):
            return None, "face_cropped"
        x, y = np.rint(mapped).astype(int).T
        support.append(float(mask[y, x].mean()))
    if min(support) < .57 or np.mean(support) < .73:
        return None, "color_annuli_inconsistent"
    return support, None


def automatic_targets(masks):
    annuli = [ellipse_candidates(mask) for mask in masks]
    accepted, reasons = [], set()
    # Seed with the outer white edge, then select independently fitted inner boundaries.
    for outer, _, outer_residual in annuli[-1]:
        axes = outer[1]
        if min(axes) / max(axes) < .53:
            reasons.add("extreme_ellipse")
            continue
        matrix = ellipse_matrix(outer)
        observed = []
        for i, candidates in enumerate(annuli[:-1], 1):
            expected = i * .2
            matches = []
            for ellipse, contour, local_residual in candidates:
                center_error = np.linalg.norm(transform(matrix, [ellipse[0]])[0])
                if center_error > .11:
                    continue
                radial = np.linalg.norm(transform(matrix, contour), axis=1)
                error = float(np.quantile(np.abs(radial - expected), .9))
                if error < .1:
                    matches.append(error + local_residual * .03)
            if matches:
                observed.append((round(expected, 1), min(matches)))
        # Color sampling alone cannot establish scale or separate the white edge.
        if len(observed) < 3 or not any(radius <= .4 for radius, _ in observed):
            continue
        support, reason = face_evidence(matrix, masks)
        if reason:
            reasons.add(reason)
            continue
        disagreement = max(outer_residual, *(error for _, error in observed))
        likeness = min(axes) / max(axes)
        stable = likeness >= .93 and disagreement <= .045
        candidate = {
            "method": "color_ellipse_affine", "quality": "near_frontal_approximate" if stable else "approximate_only",
            "scoring_eligible": stable, "color_support": support,
            "axis_ratio": likeness, "radial_disagreement_normalized": disagreement,
            "reprojection_rms_px": None, "uncertainty_normalized": max(.025, disagreement) if stable else None,
            "observed_color_boundary_radii": [r for r, _ in observed] + [1.0],
        }
        accepted.append((matrix, candidate))
    accepted.sort(key=lambda item: (-sum(item[1]["color_support"]), item[1]["radial_disagreement_normalized"]))
    distinct = []
    for matrix, data in accepted:
        center = transform(np.linalg.inv(matrix), [[0, 0]])[0]
        if all(np.linalg.norm(transform(existing, [center])[0]) > .19 for existing, _ in distinct):
            distinct.append((matrix, data))
    return distinct, reasons


def manual_target(marker, original, work, masks, evidence=face_evidence):
    try:
        if not isinstance(marker, dict) or marker.get("coplanar_verified") is not True:
            raise ValueError
        image = np.asarray(marker["image_original_px"], dtype=np.float64)
        target = np.asarray(marker["target_normalized"], dtype=np.float64)
        if image.shape != (4, 2) or target.shape != (4, 2):
            raise ValueError
        if not (np.isfinite(image).all() and np.isfinite(target).all() and np.abs(target).max() <= 2):
            raise ValueError
        if np.any(image < 0) or np.any(image > np.asarray(original) - 1):
            raise ValueError
        pixels = np.array([original_to_work(point, original, work) for point in image], np.float32)
        for points, min_area in ((pixels, 500), (target.astype(np.float32), .035)):
            if not cv.isContourConvex(points) or cv.contourArea(points, oriented=True) < min_area:
                raise ValueError
        matrix = cv.getPerspectiveTransform(pixels, target.astype(np.float32))
        if not np.isfinite(matrix).all() or np.linalg.cond(matrix) > 1e7:
            raise ValueError
        inverse = np.linalg.inv(matrix)
        denominators = np.column_stack((UNIT, np.ones(len(UNIT)))) @ inverse[2]
        if denominators.min() * denominators.max() <= 0 or np.min(np.abs(denominators)) < 1e-8:
            raise ValueError
        support, reason = evidence(matrix, masks)
        if reason:
            return None, reason
        back = transform(inverse, target)
        rms = float(np.sqrt(np.mean(np.sum((back - pixels) ** 2, axis=1))))
        if rms > .5:
            raise ValueError
    except (KeyError, TypeError, ValueError, OverflowError, np.linalg.LinAlgError, cv.error):
        return None, "invalid_manual_correspondences"
    return (matrix, {
        "method": "four_coplanar_correspondences", "quality": "manual_assumptions",
        "scoring_eligible": True, "color_support": support, "reprojection_rms_px": rms,
        "residual_kind": "four_fitted_points_work_px_no_independent_check",
        "uncertainty_normalized": None, "observed_color_boundary_radii": [],
        "manual_marker": marker,
    }), None


def calibrate(image, marker, original):
    gray = cv.cvtColor(image, cv.COLOR_BGR2GRAY)
    sharpness = float(cv.Laplacian(gray, cv.CV_32F).var())
    masks = masks_for(image)
    targets, reasons = automatic_targets(masks)
    if len(targets) > 1:
        return None, {"status": "rejected", "reason": "multiple_supported_targets", "laplacian_variance": sharpness}
    if marker is not None:
        selected, reason = manual_target(marker, original, image.shape[1::-1], masks)
    else:
        selected = targets[0] if targets else None
        reason = "face_cropped" if "face_cropped" in reasons else "no_consistent_complete_target"
    if selected is None:
        return None, {"status": "rejected", "reason": reason, "laplacian_variance": sharpness}
    matrix, details = selected
    inverse = np.linalg.inv(matrix)
    outline = transform(inverse, UNIT)
    face = np.zeros(gray.shape, np.uint8)
    cv.fillConvexPoly(face, np.rint(outline * .92 + transform(inverse, [[0, 0]]) * .08).astype(np.int32), 1)
    face_sharpness = float(cv.Laplacian(gray, cv.CV_32F)[face > 0].var())
    if face_sharpness < 34:
        return None, {"status": "rejected", "reason": "low_face_sharpness",
                      "laplacian_variance": face_sharpness}
    return matrix, details | {"status": "calibrated", "laplacian_variance": face_sharpness}


def shaft_profile(gray, center, axis, normal, positions):
    offsets = np.arange(-12, 13, dtype=np.float32)
    samples = center + positions[:, None, None] * axis + offsets[None, :, None] * normal
    pixels = cv.remap(gray, samples[:, :, 0].astype(np.float32), samples[:, :, 1].astype(np.float32),
                      cv.INTER_LINEAR, borderMode=cv.BORDER_REFLECT_101).astype(np.float32)
    # Dark center bounded by two lighter sides, which also rejects a single ring edge.
    baseline = np.minimum(np.median(pixels[:, :4], axis=1), np.median(pixels[:, -4:], axis=1))
    dark = pixels < baseline[:, None] - 25
    center_dark = dark[:, 12]
    left = np.cumprod(dark[:, 11::-1], axis=1).sum(axis=1)
    right = np.cumprod(dark[:, 13:], axis=1).sum(axis=1)
    width = np.where(center_dark & (abs(left - right) <= 5), left + right + 1, 0)
    return width


def endpoint_hypothesis(positions, widths, start, end):
    """Infer direction only with a widened tail and a narrow, isolated opposite endpoint."""
    if start < 8 or end >= len(widths) - 8 or end - start < 36:
        return None
    middle = widths[start + 12:end - 11]
    thin = middle[(middle >= 2) & (middle <= 11)]
    if thin.size < .7 * len(middle):
        return None
    normal_width = float(np.median(thin))
    start_width, end_width = widths[start:start + 12], widths[end - 11:end + 1]
    tail_start = np.count_nonzero(start_width >= normal_width + 4) >= 5
    tail_end = np.count_nonzero(end_width >= normal_width + 4) >= 5
    if tail_start == tail_end:
        return None
    index = end if tail_start else start
    inside = end_width if tail_start else start_width
    beyond = widths[end + 1:end + 8] if tail_start else widths[start - 7:start]
    if np.count_nonzero((inside >= 2) & (inside <= normal_width + 2)) < 8 or np.any(beyond >= 2):
        return None
    return float(positions[index])


def detect_shafts(rectified):
    """Conservative line/contrast baseline in rectified display pixels."""
    gray = cv.cvtColor(rectified, cv.COLOR_BGR2GRAY)
    edges = cv.Canny(gray, 45, 115)
    segments = cv.HoughLinesP(edges, 1, np.pi / 180, 34, minLineLength=34, maxLineGap=8)
    if segments is None:
        return []
    ranked = []
    origin = np.full(2, RECT_SIZE / 2)
    lines = sorted(segments[:, 0], key=lambda s: -hypot(s[2] - s[0], s[3] - s[1]))[:100]
    for x1, y1, x2, y2 in lines:
        length = hypot(x2 - x1, y2 - y1)
        axis = np.array([x2 - x1, y2 - y1]) / length
        normal = np.array([-axis[1], axis[0]])
        midpoint = np.array([(x1 + x2) / 2, (y1 + y2) / 2])
        positions = np.arange(-length / 2 - 54, length / 2 + 55, dtype=np.float32)
        for shift in (-5, -3, -1, 1, 3, 5, 0):
            center = midpoint + shift * normal
            widths = shaft_profile(gray, center, axis, normal, positions)
            support = (widths >= 2) & (widths <= 21)
            linked = cv.morphologyEx(support.astype(np.uint8)[None, :], cv.MORPH_CLOSE,
                                     np.ones((1, 5), np.uint8))[0]
            changes = np.flatnonzero(np.diff(np.r_[0, linked, 0]))
            for start, stop in changes.reshape(-1, 2):
                run = stop - start
                fraction = float(support[start:stop].mean())
                if run < 36 or fraction < .78 or max(positions[start], -length / 2) >= min(positions[stop - 1], length / 2):
                    continue
                first, last = center + positions[[start, stop - 1], None] * axis
                if np.any(np.array([first, last]) < 8) or np.any(np.array([first, last]) > RECT_SIZE - 9):
                    continue
                middle = (first + last) / 2
                radii = np.linalg.norm(np.array([first, middle, last]) - origin, axis=1)
                printed_ring = round(radii[1] / RECT_RADIUS * 10) * RECT_RADIUS / 10
                if 0 < printed_ring <= RECT_RADIUS and np.max(np.abs(radii - printed_ring)) < 3.5:
                    continue
                pos = endpoint_hypothesis(positions, widths, start, stop - 1)
                entry = center + pos * axis if pos is not None else None
                if entry is not None and np.linalg.norm(entry - origin) > RECT_RADIUS * 1.10:
                    entry = None
                if radii[1] > RECT_RADIUS * 1.11:
                    continue
                rank = min(run / 145, .55) + fraction * .32 + (.12 if entry is not None else 0)
                ranked.append((rank, first, last, axis, entry, fraction))
    kept = []
    for candidate in sorted(ranked, key=lambda item: -item[0]):
        _, start, stop, axis, entry, _ = candidate
        for _, other_start, other_stop, other_axis, other_entry, _ in kept:
            along = sorted(np.array([other_start - start, other_stop - start]) @ axis)
            overlap = min(np.linalg.norm(stop - start), along[1]) - max(0, along[0])
            normal = np.array([-axis[1], axis[0]])
            separation = abs(((other_start + other_stop) / 2 - (start + stop) / 2) @ normal)
            same_line = abs(axis @ other_axis) > .975 and separation < 7 and overlap > 16
            same_entry = entry is not None and other_entry is not None and np.linalg.norm(entry - other_entry) < 8
            if same_line or same_entry:
                break
        else:
            kept.append(candidate)
        if len(kept) >= 24:
            break
    return kept


def encode_png(image):
    ok, encoded = cv.imencode(".png", image)
    if not ok:
        raise ValueError("Cannot encode frame")
    return "data:image/png;base64," + base64.b64encode(encoded).decode("ascii")


def work_fingerprint(image):
    """Hash decoded BGR pixels in display order, independent of PNG encoding."""
    return hashlib.sha256(np.ascontiguousarray(image)).hexdigest()


def error_result(message):
    return {"schema_version": SCHEMA_VERSION, "status": "error", "errors": [message],
            "frame": None, "candidates": [], "timing_ms": {}}


def open_cam08_file(path, suffix):
    path = path.absolute()
    if (path.suffix.lower() != suffix or str(path).startswith(("\\\\", "//")) or path.is_reserved()
            or any(part == ".." or ":" in part for part in path.parts[1:])):
        raise ValueError(f"CAM08 requires a local {suffix} file")
    # Check each component before traversing it. Linked folders can refer to a remote share.
    for component in (*reversed(path.parents[:-1]), path):
        info = component.lstat()
        if S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("CAM08 paths must not traverse symlinks or reparse points")
    if not S_ISREG(info.st_mode):
        raise ValueError(f"CAM08 requires a regular {suffix} file")
    return path.open("rb")


def cam08_model_status(manifest_path):
    if manifest_path is None:
        return {"status": "unconfigured", "inference_ran": False}

    metadata_limit = 16 * 1024
    with open_cam08_file(manifest_path, ".json") as source:
        raw = source.read(metadata_limit + 1)
    if not 0 < len(raw) <= metadata_limit:
        raise ValueError("CAM08 manifest must be between 1 byte and 16 KiB")
    try:
        manifest = json.loads(raw)
    except (ValueError, RecursionError) as error:
        raise ValueError("Invalid CAM08 manifest JSON") from error

    fields = {"source", "revision", "license", "documentation", "input_contract", "output_contract"}
    if (not isinstance(manifest, dict) or set(manifest) != fields | {"schema_version", "artifact", "sha256", "classes"}
            or type(manifest["schema_version"]) is not int or manifest["schema_version"] != 1
            or any(not isinstance(manifest[key], str) or not manifest[key].strip() for key in fields)):
        raise ValueError("Incomplete or invalid CAM08 manifest metadata")
    classes = manifest["classes"]
    if (not isinstance(classes, list) or not classes or any(
            not isinstance(item, dict) or set(item) != {"id", "label", "definition"}
            or type(item["id"]) is not int or item["id"] < 0
            or any(not isinstance(item[key], str) or not item[key].strip() for key in ("label", "definition"))
            for item in classes) or len({item["id"] for item in classes}) != len(classes)):
        raise ValueError("CAM08 requires documented class definitions with unique integer IDs")
    artifact, expected = manifest["artifact"], manifest["sha256"]
    if not isinstance(artifact, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*\.onnx", artifact):
        raise ValueError("CAM08 artifact must be a sibling .onnx filename")
    if not isinstance(expected, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", expected):
        raise ValueError("CAM08 requires a 64-digit ONNX SHA-256")

    limit = 128 * 1024**2
    digest, size = hashlib.sha256(), 0
    with open_cam08_file(manifest_path.with_name(artifact), ".onnx") as source:
        for chunk in iter(lambda: source.read(1024**2), b""):
            size += len(chunk)
            if size > limit:
                raise ValueError("CAM08 artifact exceeds 128 MiB")
            digest.update(chunk)
    if not size or digest.hexdigest() != expected.lower():
        raise ValueError("CAM08 artifact is empty or its SHA-256 differs")
    return {"status": "unsupported_contract", "inference_ran": False,
            "artifact_sha256": digest.hexdigest()}


def physical_candidates(image, calibration, shaft_mm, traces, merge_reason="native_physical_trace"):
    """Keep the contact region, coordinate, and automatic score as separate evidence."""
    matrix = calibration["original_to_normalized"]
    uncertainty = calibration["uncertainty_normalized"] if calibration["scoring_eligible"] else None
    size = np.asarray(image.shape[1::-1])
    candidates = []
    for trace in traces:
        best, bounded = trace["best"], trace["bounded"]
        reason = trace["reason"]
        entry = localization = estimate = None
        interval = {"status": "unknown", "reason": reason}
        score_bounds = {"status": "unknown", "reason": reason}
        region = best if best is not None else bounded
        if region is not None:
            corners = region["corners"]
            plane = plane_corridor(matrix, corners)
            if plane is not None and ((corners >= 0) & (corners <= size - 1)).all() and all(hypot(*p) <= 1.10 for p in plane):
                score_bounds = score_range(plane, shaft_mm, uncertainty)
                if best is not None:
                    entry = {"original_px": best["point"].tolist(), "normalized": project(matrix, best["point"])}
                    localization = {"bounds_original_px": corners.tolist(), "bounds_normalized": plane}
                    interval = None
                    if score_bounds["status"] == "bounded" and score_bounds["min"] == score_bounds["max"]:
                        estimate = score(entry["normalized"], shaft_mm, uncertainty)
                else:
                    interval = {"status": "bounded", "reason": reason, "bounds_original_px": corners.tolist()}
            else:
                reason = "outside_supported_geometry"
                interval = score_bounds = {"status": "unknown", "reason": reason}
        state = ("exact" if score_bounds["min"] == score_bounds["max"] else "range"
                 ) if score_bounds["status"] == "bounded" else "unknown"
        item = {
            "status": "entry_hypothesis" if entry else "occluded_contact" if interval and interval["status"] == "bounded" else "shaft_only",
            "confidence_heuristic": trace["confidence"], "contrast_support_fraction": None,
            "shaft_ends": [{"original_px": point, "normalized": None} for point in trace["ends"]],
            "entry": entry, "entry_alternatives": [], "predicted_score": estimate, "predicted_score_range": score_bounds,
            "score_state": state, "contact_interval": interval, "contact_localization": localization,
            "fragments_original_px": trace["observed"][:16],
            "path_evidence": {"observed_original_px": trace["observed"], "gaps_original_px": trace["gaps"],
                              "gap_states": trace["gap_states"],
                              "state": ("ambiguous" if trace["disputed"] else "observed" if trace["observed"] else
                                        "attachment_only" if trace.get("attachments") else "tail_only")},
            "shaft_diagnostics": {
                "end_reasons": ["tail_anchor" if trace["anchor"] else "unoriented", reason],
                "entry_state": "hypothesis" if entry else "occluded" if bounded and interval["status"] == "bounded" else "unresolved",
                "merge_reason": merge_reason, "fragment_count": len(trace["observed"]),
                "fit_p90_original_px": trace["fit_p90_original_px"],
                "local_attachment_support": trace.get("attachments", []),
                "association_alternatives": trace["alternatives"],
                "contact_review": [{**{k: v for k, v in review.items() if k not in ("corners", "point", "rank")},
                                    "original_px": review["point"].tolist()} for review in trace["reviews"][:5]],
            },
            "identity_evidence": {"basis": "tail_anchor" if trace["anchor"] else "shaft_only", "tail_chroma": trace["tail_chroma"]},
        }
        if "association_gap_px" in trace:
            item["shaft_diagnostics"]["association_gap_px"] = trace["association_gap_px"]
        if trace["anchor"] is not None:
            item["anchor_original_px"] = trace["anchor"]
        candidates.append(item)
    return candidates


def image_plane_candidates(working, matrix, original, work, calibration, shaft_mm, algorithm="cam03", image=None):
    from shafts03 import detect_arrow_objects, detect_shafts as reconstruct_shafts, localize_native_contacts

    if algorithm == "cam07":
        from shafts03 import reconstruct_global_paths

        source = working if image is None else image
        if tuple(source.shape[1::-1]) != tuple(original):
            return [], {"contact_pixel_source": "working_only", "line_proposals": 0,
                        "supported_fragments": 0, "rejection_events": {}}
        traces, diagnostics = reconstruct_global_paths(source, np.asarray(calibration["original_to_normalized"]))
        diagnostics["contact_pixel_source"] = "original"
        return physical_candidates(source, calibration, shaft_mm, traces, "global_strip_assignment"), diagnostics

    detector = detect_arrow_objects if algorithm in ("cam04", "cam05", "cam06") else reconstruct_shafts
    tracks, diagnostics = detector(working, matrix)
    if algorithm == "cam06":
        from shafts03 import reconstruct_physical_paths

        source = working if image is None else image
        full_resolution = tuple(source.shape[1::-1]) == tuple(original)
        diagnostics.pop("rejected_axes", None)
        diagnostics["contact_pixel_source"] = "original" if full_resolution else "working_only"
        if not full_resolution:
            return [], diagnostics
        traces = reconstruct_physical_paths(source, matrix, work, tracks)
        return physical_candidates(source, calibration, shaft_mm, traces), diagnostics
    native = None
    if algorithm == "cam05":
        source = working if image is None else image
        full_resolution = tuple(source.shape[1::-1]) == tuple(original)
        native = localize_native_contacts(source, full_resolution, matrix, work, tracks)
        diagnostics["contact_pixel_source"] = "original" if full_resolution else "working_only"

    def original_point(point):
        return work_to_original(np.clip(point, 0, np.asarray(work) - 1), original, work)

    def contact(point):
        return {"original_px": original_point(point), "normalized": project(matrix, point)}

    if "rejected_axes" in diagnostics:
        diagnostics["rejected_axes"] = [
            {"reason": item["reason"], "ends_original_px": [original_point(point) for point in item["ends_work_px"]]}
            for item in diagnostics["rejected_axes"]
        ]
    candidates = []
    for index, (track, confidence, entry, alternatives, evidence) in enumerate(tracks):
        review = native[index] if native is not None else None
        localization = None
        strip_end = None
        if review is not None:
            entry, alternatives = None, []
            evidence = dict(evidence)
            evidence.pop("entry_reason", None)
            option = review["best"]
            if option is not None:
                corners = option["corners"].tolist()
                work_corners = [original_to_work(p, original, work) for p in corners]
                plane = plane_corridor(matrix, work_corners)
                if plane is not None and all(hypot(*p) <= 1.10 for p in plane):
                    entry = original_to_work(option["point"], original, work)
                    localization = {"bounds_original_px": corners, "bounds_normalized": plane}
                    if option["verdict"] == "last_strip_break":
                        strip_end = option
                else:
                    review["reason"] = "outside_target"
            reason = option["verdict"] if entry is not None else review["reason"]
            evidence["entry_state"] = "hypothesis" if entry is not None else "unresolved"
            evidence["end_reasons"] = [evidence["end_reasons"][0], reason]
            evidence["occlusion"] = None if entry is not None else {"reason": reason}
            if entry is not None:
                evidence["entry_reason"] = reason
            preferred = [option] if option is not None else []
            preferred += [item for item in review["options"] if item is not option][:4]
            evidence["contact_review"] = [{
                **{k: v for k, v in item.items() if k not in ("corners", "point", "rank")},
                "original_px": item["point"].tolist(),
            } for item in preferred]
            if review["old_point"] is not None:
                evidence["cam04_entry_original_px"] = review["old_point"].tolist()
        location = contact(entry) if entry is not None else None
        interval = None
        predicted_range = {"status": "unknown", "reason": "insufficient_contact_evidence"}
        predicted_score = None
        occlusion = evidence.get("occlusion")
        candidate_evidence = {key: value for key, value in evidence.items()
                              if key not in ("occlusion", "anchor_work_px")}
        if localization is not None and calibration["scoring_eligible"]:
            uncertainty = calibration["uncertainty_normalized"]
            predicted_range = score_range(localization["bounds_normalized"], shaft_mm, uncertainty)
            if predicted_range["status"] == "bounded" and predicted_range["min"] == predicted_range["max"]:
                predicted_score = score(location["normalized"], shaft_mm, uncertainty)
        elif location is not None and calibration["scoring_eligible"]:
            uncertainty = calibration["uncertainty_normalized"]
            if uncertainty is not None:
                # Bound the four-pixel neighbourhood in the local paper plane.
                offsets = np.array([[-4, -4], [4, -4], [4, 4], [-4, 4]])
                neighbourhood = plane_corridor(matrix, entry + offsets)
                if neighbourhood is None:
                    uncertainty = None
                else:
                    displacement = np.linalg.norm(np.asarray(neighbourhood) - location["normalized"], axis=1)
                    uncertainty += float(displacement.max())
            predicted_score = score(location["normalized"], shaft_mm, uncertainty)
            predicted_range = score_range([location["normalized"]], shaft_mm, uncertainty)
        elif location is not None:
            predicted_range = {"status": "unknown", "reason": "insufficient_scoring_geometry"}
        elif occlusion is not None:
            corners = occlusion.get("corners_work_px")
            plane = None
            if corners is not None and ((np.asarray(corners) >= 0) & (np.asarray(corners) <= np.asarray(work) - 1)).all():
                plane = plane_corridor(matrix, corners)
            if plane is not None and all(hypot(*p) <= 1.10 for p in plane):
                interval = {"status": "bounded", "reason": occlusion["reason"],
                            "bounds_original_px": [original_point(p) for p in corners]}
                uncertainty = calibration["uncertainty_normalized"] if calibration["scoring_eligible"] else None
                predicted_range = score_range(plane, shaft_mm, uncertainty)
            else:
                reason = occlusion["reason"] if corners is None else "overlap_outside_supported_geometry"
                candidate_evidence["entry_state"] = "unresolved"
                interval = {"status": "unknown", "reason": reason}
                predicted_range = {"status": "unknown", "reason": reason}
        fragments = [[original_point(part.points[0]), original_point(part.points[-1])] for part in track.parts[:16]]
        bounded = interval is not None and interval["status"] == "bounded"
        candidates.append({
            "status": "entry_hypothesis" if location else "occluded_contact" if bounded else "shaft_only",
            "confidence_heuristic": confidence, "contrast_support_fraction": track.support,
            "shaft_ends": [{"original_px": original_point(point), "normalized": None} for point in track.ends],
            "entry": location, "predicted_score": predicted_score,
            "contact_interval": interval, "predicted_score_range": predicted_range,
            "entry_alternatives": [{**contact(point), "status": "unconfirmed", "reason": reason}
                                   for point, reason in alternatives],
            "fragments_original_px": fragments, "shaft_diagnostics": candidate_evidence,
        })
        if "anchor_work_px" in evidence:
            candidates[-1]["anchor_original_px"] = original_point(evidence["anchor_work_px"])
        if strip_end is not None:
            candidate = candidates[-1]
            candidate_evidence["initial_axis_original_px"] = [end["original_px"] for end in candidate["shaft_ends"]]
            candidate["shaft_ends"] = [{"original_px": p, "normalized": None} for p in
                                       (candidate["anchor_original_px"], location["original_px"])]
            candidate["fragments_original_px"] = [strip_end["supported_centerline_original_px"]]
        if review is not None and location and calibration["scoring_eligible"]:
            radius = hypot(*location["normalized"])
            center_ring = next((10 - i for i, r in enumerate(RING_RADII) if radius <= r + EPSILON), 0)
            candidate_evidence["estimated_center_ring"] = center_ring
            candidate_evidence["estimated_score_at_point"] = score(
                location["normalized"], shaft_mm, calibration["uncertainty_normalized"])["points"]
        if review is not None:
            candidates[-1]["contact_localization"] = localization
            candidates[-1]["identity_evidence"] = {
                "basis": review["identity_basis"],
                "tail_chroma": review["appearance"],
            }
    return candidates, diagnostics


def local_contact_candidates(image, calibration, shaft_mm):
    from shafts03 import detect_local_contacts

    matrix = np.asarray(calibration["original_to_normalized"])
    outline = np.asarray(calibration["outline_original_px"])
    options, diagnostics = detect_local_contacts(image, matrix, outline, shaft_mm, ("luma", "chroma", "tiles"))
    candidates = []
    for option in options:
        point = option["point"].tolist()
        corners = option["corners"].tolist()
        bounds = plane_corridor(matrix, corners)
        if bounds is None or hypot(*project(matrix, point)) > 1.02:
            continue
        uncertainty = calibration["uncertainty_normalized"] if calibration["scoring_eligible"] else None
        localized = {"bounds_original_px": corners, "bounds_normalized": bounds}
        evidence = {key: value for key, value in option.items()
                    if key not in ("point", "corners", "start", "end")}
        if evidence["ambiguous"]:
            value = {"status": "unknown", "reason": "competing_local_ends"}
        else:
            value = score_range(bounds, shaft_mm, uncertainty)
        candidates.append({
            "status": "ambiguous_local_contact" if evidence["ambiguous"] else "local_contact_hypothesis",
            "shaft_ends": [{"original_px": p.tolist(), "normalized": None} for p in (option["start"], option["end"])],
            "entry": {"original_px": point, "normalized": project(matrix, point)},
            "contact_localization": localized, "contact_evidence": evidence,
            "predicted_score": None, "predicted_score_range": value,
        })
    return candidates, diagnostics


def line_candidates(image, matrix, calibration, original, shaft_mm):
    from shafts03 import detect_line_traces

    size = image.shape[1::-1]
    center, x, y = transform(np.linalg.inv(matrix), [[0, 0], [.05, 0], [0, .05]])
    radius = np.sqrt(abs(np.linalg.det([x - center, y - center]))) / .05
    traces, diagnostics = detect_line_traces(image, matrix, radius)
    candidates = []
    for trace in traces:
        ends = [work_to_original(point, original, size) for point in trace["ends"]]
        entry = None
        bounds = None
        value = {"status": "unknown", "reason": "unresolved_axis_end"}
        if len(trace["contacts"]) == 1:
            contact = trace["contacts"][0]
            mapped = project(matrix, contact["point"])
            region = plane_corridor(matrix, contact["corners"].tolist())
            if region is not None and hypot(*mapped) <= 1.02:
                entry = {"original_px": work_to_original(contact["point"], original, size), "normalized": mapped}
                bounds = {"bounds_original_px": [work_to_original(p, original, size) for p in contact["corners"]],
                          "bounds_normalized": region}
                uncertainty = calibration["uncertainty_normalized"] if calibration["scoring_eligible"] else None
                value = score_range(region, shaft_mm, uncertainty)
        elif len(trace["contacts"]) > 1:
            value["reason"] = "both_ends_plausible"
        elif trace["competing_axes"]:
            value["reason"] = "competing_axes"
        resolution = max(o / s for o, s in zip(original, size))
        candidates.append({
            "status": "ambiguous_axis" if trace["competing_axes"] else "entry_hypothesis" if entry else "shaft_only",
            "shaft_ends": [{"original_px": point, "normalized": None} for point in ends],
            "entry": entry, "contact_localization": bounds,
            "predicted_score": None, "predicted_score_range": value,
            "shaft_diagnostics": {"fit_error_original_px": max(.75, trace["residual_px"]) * resolution,
                                  "strip_width_original_px": trace["width_px"] * resolution,
                                  "two_edge_support": round(float(trace["support"]), 3),
                                  "contrast_lab": round(float(trace["contrast_lab"]), 2),
                                  "end_reviews": trace["end_reviews"], "competing_axes": trace["competing_axes"]},
        })
    return candidates, diagnostics


def analyze(image, frame, expected=None, shaft_mm=6, marker=None, synthetic=False, assets=True,
            started=None, original_size=None, algorithm="cam01", selection=None, cam08_manifest=None,
            scan_session=None, select_frame=None, line_fallback=False):
    started = perf_counter() if started is None else started
    if algorithm not in LOCAL_ANALYSIS_ALGORITHMS:
        raise ValueError("Unknown algorithm")
    if cam08_manifest is not None and algorithm != "cam08":
        raise ValueError("A model manifest applies to CAM08 only")
    if scan_session is not None and algorithm != "cam09":
        raise ValueError("Scan sessions require CAM09")
    if line_fallback and algorithm != "cam05":
        raise ValueError("Line fallback requires CAM05")
    uses_arcs = algorithm in ARC_ALGORITHMS or algorithm == "cam08"
    if selection is not None and not uses_arcs:
        raise ValueError("Target selection requires an arc-calibrated algorithm")
    if expected is not None and (type(expected) is not int or not 0 <= expected <= 6):
        raise ValueError("Expected arrow count must be 0–6 (0 for controls)")
    score([0, 0], shaft_mm)
    model = cam08_model_status(cam08_manifest) if algorithm == "cam08" else None
    assets = assets and model is None
    width, height = image.shape[1::-1]
    original = list(original_size or (width, height))
    check_size(*original)
    scale = min(1.0, WORK_EDGE / max(width, height))
    work = (round(width * scale), round(height * scale))
    working = cv.resize(image, work, interpolation=cv.INTER_AREA) if scale < 1 else image
    frame = frame | {
        "id": frame.get("id") or original_frame_id(image, frame["index"]),
        "original_size": original, "work_size": work,
        "coordinates": "display_oriented_pixel_centers_xy; normalized_xy_y_down",
    }
    after_decode = perf_counter()
    line_image = working
    line_matrix = None
    if uses_arcs:
        from calibration02 import calibrate as calibrate_arcs

        if algorithm in ("cam09", "cam10") and max(work) > 900:
            coarse = tuple(round(size * 900 / max(work)) for size in work)
            reduced = cv.resize(working, coarse, interpolation=cv.INTER_AREA)
            line_image = reduced
            line_matrix, calibration = calibrate_arcs(reduced, marker, original, selection)
            matrix = None
            if line_matrix is not None:
                sx, sy = [a / b for a, b in zip(coarse, work)]
                matrix = line_matrix @ np.array([[sx, 0, (sx-1)/2], [0, sy, (sy-1)/2], [0, 0, 1]])
            calibration["diagnostics"]["calibration_size"] = list(coarse)
        else:
            matrix, calibration = calibrate_arcs(working, marker, original, selection)
    else:
        matrix, calibration = calibrate(working, marker, original)
    after_calibration = perf_counter()
    result = {
        "schema_version": SCHEMA_VERSION, "algorithm": algorithm,
        "data_kind": "synthetic" if synthetic else "local_unverified",
        "frame": frame, "target": {"profile": PROFILE, "declared_diameter_mm": DIAMETER_MM},
        "expected_count": expected, "shaft_diameter_mm": shaft_mm, "calibration": calibration,
        "score_rule": {"ring_radii": RING_RADII, "shaft_radius": shaft_mm / DIAMETER_MM, "epsilon": EPSILON},
        "candidates": [], "status": "rejected", "errors": [], "warnings": [],
    }
    bundle = {}
    scan_registration = None
    if matrix is None:
        result["warnings"].append(calibration["reason"])
    else:
        inverse = np.linalg.inv(matrix)
        center = RECT_SIZE / 2
        normalized_to_rect = np.array([[RECT_RADIUS, 0, center], [0, RECT_RADIUS, center], [0, 0, 1]])
        warp = normalized_to_rect @ matrix
        if not uses_arcs or algorithm == "cam02" or assets:
            rectified = cv.warpPerspective(working, warp, (RECT_SIZE, RECT_SIZE))
        outline = transform(inverse, UNIT)
        original_outline = np.array([work_to_original(point, original, work) for point in outline])
        pixel_center = transform(inverse, [[0, 0]])[0]
        origin_to_work = np.array([[work[0] / original[0], 0, (work[0] / original[0] - 1) / 2],
                                   [0, work[1] / original[1], (work[1] / original[1] - 1) / 2], [0, 0, 1]])
        calibration.update({
            "work_to_normalized": matrix.tolist(), "normalized_to_work": inverse.tolist(),
            "original_to_normalized": (matrix @ origin_to_work).tolist(),
            "center_original_px": work_to_original(pixel_center, original, work),
            "outline_original_px": original_outline.tolist(),
            "target_bounds_original_px": [original_outline.min(axis=0).tolist(), original_outline.max(axis=0).tolist()],
            "normalized_radius": 1.0, "rectified_center_px": [center, center], "rectified_radius_px": RECT_RADIUS,
        })

        def locate(rectified_point):
            normalized = (rectified_point - center) / RECT_RADIUS
            return {"normalized": normalized.tolist(),
                    "original_px": work_to_original(project(inverse, normalized), original, work)}

        before_registration = perf_counter()
        if scan_session is not None:
            scan_registration = scan_session.prepare(image, result)
        selected = select_frame is None or select_frame(result)
        after_registration = perf_counter()
        if model is not None or not selected:
            traces = []
        elif algorithm == "cam09":
            traces = []
            if list(image.shape[1::-1]) != original:
                result["warnings"].append("native_source_required")
            elif scan_registration is None or scan_registration["refine"]:
                result["candidates"], result["contact_diagnostics"] = local_contact_candidates(image, calibration, shaft_mm)
        elif algorithm == "cam10":
            traces = []
            result["candidates"], result["shaft_diagnostics"] = line_candidates(
                line_image, matrix if line_matrix is None else line_matrix, calibration, original, shaft_mm)
        elif algorithm in IMAGE_PLANE_ALGORITHMS:
            result["candidates"], result["shaft_diagnostics"] = image_plane_candidates(
                working, matrix, original, work, calibration, shaft_mm, algorithm, image)
            if line_fallback and not result["candidates"]:
                # Only the empty result triggers the second detector. Keep CAM05's full search.
                line_size = tuple(round(n * min(1., 900 / max(work))) for n in work)
                line_image = working if line_size == work else cv.resize(working, line_size, interpolation=cv.INTER_AREA)
                sx, sy = [w / s for w, s in zip(work, line_size)]
                to_work = np.array([[sx, 0, (sx-1)/2], [0, sy, (sy-1)/2], [0, 0, 1]])
                result["candidates"], result["line_fallback_diagnostics"] = line_candidates(
                    line_image, matrix @ to_work, calibration, original, shaft_mm)
                result["candidate_source"] = "cam10"
            traces = []
        elif algorithm == "cam02":
            from shafts02 import detect_shafts as trace_shafts
            available = cv.warpPerspective(np.ones(working.shape[:2], np.uint8), warp,
                                           (RECT_SIZE, RECT_SIZE), flags=cv.INTER_NEAREST)
            traces = trace_shafts(rectified, available)
        else:
            traces = detect_shafts(rectified)
        for confidence, first, last, _, entry, support in traces:
            location = locate(entry) if entry is not None else None
            predicted_score = None
            if location is not None and calibration["scoring_eligible"]:
                uncertainty = calibration["uncertainty_normalized"]
                predicted_score = score(location["normalized"], shaft_mm,
                                        uncertainty + 4 / RECT_RADIUS if uncertainty is not None else None)
            result["candidates"].append({
                "status": "entry_hypothesis" if location else "shaft_only",
                "confidence_heuristic": confidence, "contrast_support_fraction": support,
                "shaft_ends": [locate(first), locate(last)], "entry": location,
                "predicted_score": predicted_score,
            })
        if not calibration["scoring_eligible"]:
            result["warnings"].append("ellipse_warp_is_approximate_scores_withheld")
        after_detection = perf_counter()
        if assets:
            bundle["rectified_png"] = encode_png(rectified)
        result["status"] = "not_ready" if result["candidates"] else "no_supported_arrows"
    entries = sum(item["entry"] is not None for item in result["candidates"])
    result["counts"] = {
        "shaft_candidates": len(result["candidates"]), "entry_hypotheses": entries,
        "missing_vs_expected": max(0, expected - entries) if expected is not None else None,
        "extra_vs_expected": max(0, entries - expected) if expected is not None else None,
    }
    if algorithm == "cam10":
        result["counts"]["unambiguous_axes"] = sum(c["status"] != "ambiguous_axis" for c in result["candidates"])
    if algorithm in IMAGE_PLANE_ALGORITHMS:
        result["counts"]["occluded_contact_intervals"] = sum(c["status"] == "occluded_contact" for c in result["candidates"])
        result["predicted_series_score_range"] = series_range(result["candidates"])
    if model is not None:
        result.update(status="model_unavailable", model=model, counts=None)
    before_association = perf_counter()
    if scan_session is not None:
        result["scan"] = scan_session.update(result, scan_registration)
    after_association = perf_counter()
    if assets:
        bundle["frame_png"] = encode_png(working)
        frame["work_sha256"] = work_fingerprint(working)
        result["assets"] = bundle
    finished = perf_counter()
    result["timing_ms"] = {
        "media_and_resize": round((after_decode - started) * 1000, 2),
        "calibration": round((after_calibration - after_decode) * 1000, 2),
        "detection_and_output": round((finished - after_calibration) * 1000, 2),
        "total": round((finished - started) * 1000, 2),
    }
    if scan_session is not None:
        result["timing_ms"]["scan_registration"] = round(
            (after_registration - before_registration) * 1000, 2) if matrix is not None else 0
        result["timing_ms"]["scan_association"] = round((after_association - before_association) * 1000, 2)
    if select_frame is not None:
        result["timing_ms"]["selection_and_registration"] = round(
            (after_registration - before_registration) * 1000, 2) if matrix is not None else 0
        result["timing_ms"]["candidate_detection"] = round(
            (after_detection - after_registration) * 1000, 2) if matrix is not None and selected else 0
    return result


_paper_grid = np.linspace(-1, 1, 41)
_paper_xy = np.stack(np.meshgrid(_paper_grid, _paper_grid), axis=-1).reshape(-1, 2)
_paper_xy = _paper_xy[np.linalg.norm(_paper_xy, axis=1) <= 1]


def frame_quality(image, motion_blur_px=None):
    """Cheap image checks at a fixed maximum edge; optional exposure-integrated motion in source pixels."""
    width, height = image.shape[1::-1]
    scale = min(1., 384 / max(width, height))
    small = cv.resize(image, (round(width * scale), round(height * scale)), interpolation=cv.INTER_AREA)
    gray = cv.cvtColor(small, cv.COLOR_BGR2GRAY)
    low, high = np.percentile(gray, [5, 95])
    sharpness = float(cv.Laplacian(gray, cv.CV_32F).var())
    if motion_blur_px is not None and (type(motion_blur_px) not in (int, float)
                                       or not isfinite(motion_blur_px) or motion_blur_px < 0):
        raise ValueError("Invalid measured motion blur")
    quality = {"lumaP05": float(low), "lumaP95": float(high), "laplacianVariance": sharpness,
               "motionBlurPx": motion_blur_px, "paperCoverage": None}
    if high < 45 or low > 222 or high - low < 36:
        return quality, "exposure"
    if motion_blur_px is not None and motion_blur_px > 2.5:
        return quality, "motion"
    return quality, "blur" if sharpness < 22 else None


def paper_camera_center(pixel_to_paper, camera_matrix):
    """Optical centre in paper radii from oriented, undistorted pinhole intrinsics and a metric plane."""
    if camera_matrix is None:
        return None
    intrinsic = np.asarray(camera_matrix, dtype=float)
    if (intrinsic.shape != (3, 3) or not np.isfinite(intrinsic).all()
            or not np.allclose(intrinsic[2], [0, 0, 1]) or intrinsic[0, 0] <= 0 or intrinsic[1, 1] <= 0
            or abs(intrinsic[1, 0]) > 1e-8):
        raise ValueError("Expected display-oriented rectified camera intrinsics")
    plane = np.linalg.solve(intrinsic, np.linalg.inv(pixel_to_paper))
    first, second, offset = plane.T
    a, b = np.linalg.norm(first), np.linalg.norm(second)
    if min(a, b) <= 1e-10 or abs(a - b) > .05 * max(a, b) or abs(first @ second) > .05 * a * b:
        return None
    offset = offset / ((a + b) / 2)
    x, y = -float(first @ offset / a), -float(second @ offset / b)
    depth_squared = float(offset @ offset) - x*x - y*y
    return [x, y, depth_squared ** .5] if depth_squared > .01 else None


def portable_candidate(candidate, index, matrix, source, resolution, saturated):
    diagnostics = candidate.get("shaft_diagnostics", {})
    review = next((r for r in diagnostics.get("contact_review", [])
                   if r.get("verdict") == diagnostics.get("entry_reason")), {})
    ends = [p["original_px"] for p in candidate["shaft_ends"]]
    axis = review.get("supported_centerline_original_px", ends)
    sigma = diagnostics.get("fit_error_original_px")
    if sigma is None:
        sigma = max(1., resolution * diagnostics.get("fit_p90_work_px", 2.))
    entry = candidate.get("entry")
    localized = candidate.get("contact_localization") or {}
    interval = candidate.get("contact_interval") or {}
    region = None
    if interval.get("status") == "bounded":
        bounds = transform(matrix, interval["bounds_original_px"])
        region = [*bounds.min(axis=0).tolist(), *bounds.max(axis=0).tolist()]
    # A break can occur at an occluder. Export the proposal separately from measured contact.
    return {
        "id": f"c{index}", "source": source, "axisImage": axis, "axisSigmaPx": max(.75, sigma),
        "edgeSupportImage": review.get("paired_edges_original_px", []),
        "fragmentsImage": candidate.get("fragments_original_px", []), "anchorImage": candidate.get("anchor_original_px"),
        "ambiguousAxis": candidate["status"] == "ambiguous_axis" or saturated,
        "contactImage": None, "regionNormalized": region,
        "pointHypothesisNormalized": project(matrix, entry["original_px"]) if entry else None,
        "hypothesisRegionNormalized": [project(matrix, p) for p in localized.get("bounds_original_px", [])] or None,
        "scoreHypothesisRange": candidate.get("predicted_score_range"), "appearanceId": None,
        "occlusion": "possible_crossing" if review.get("at_crossing") else interval.get("reason", "unknown"),
        "basis": diagnostics.get("entry_reason", candidate["status"]),
    }


class SelectedFrameAnalyzer:
    """One serialized worker per scan. Retains only reference features and bounded frame metadata."""

    def __init__(self, session_id, target_id, registration_version, *, algorithm="cam05", shaft_mm=6,
                 synthetic=False, expected_count=None):
        from contact03 import ContactScan
        from core import MultiviewSession

        if algorithm not in ("cam05", "cam10"):
            raise ValueError("Selected-frame analysis supports CAM05 and CAM10")
        self.tracker = MultiviewSession(session_id, target_id, registration_version,
                                        expected_count=expected_count, shaft_mm=shaft_mm)
        self.identity = {"sessionId": session_id, "targetId": target_id, "registrationVersion": registration_version}
        self.paper = ContactScan(session_id, shaft_mm, synthetic)
        self.algorithm = algorithm
        self.last_timestamp = -float("inf")
        self.prior_views = []
        self.registration_mode = None

    def process(self, image, frame, timestamp, *, frame_id=None, marker=None, checks=None, camera_matrix=None,
                motion_blur_px=None, context=None):
        from contact03 import registered_view

        started = perf_counter()
        timing = {}
        def skipped(reason):
            return {"status": reason, "frameId": frame_id, "timestamp": timestamp, "quality": quality,
                    "timingMs": timing | {"total": round((perf_counter() - started) * 1000, 2)}}

        quality = {}
        if context is not None and any(context.get(k) != v for k, v in self.identity.items()):
            return skipped("context_mismatch")
        if type(timestamp) not in (int, float) or not isfinite(timestamp) or timestamp < 0:
            raise ValueError("Expected nonnegative capture timestamp in milliseconds")
        if timestamp <= self.last_timestamp:
            return skipped("stale_frame")
        self.last_timestamp = timestamp
        check_size(*image.shape[1::-1])
        content = original_frame_id(image, 0)  # Deliberately independent of capture ID and video index.
        frame_id = frame_id or content
        if any(content == old[0] for old in self.prior_views):
            return skipped("duplicate_content")
        quality, reason = frame_quality(image, motion_blur_px)
        timing["preflight"] = round((perf_counter() - started) * 1000, 2)
        if reason:
            return skipped(reason)
        prepared = {}
        def select(result):
            nonlocal reason
            calibration = result["calibration"]
            original_matrix = np.asarray(calibration["original_to_normalized"])
            width, height = image.shape[1::-1]
            grid = transform(np.linalg.inv(original_matrix), _paper_xy)
            coverage = np.all((grid >= 0) & (grid <= [width-1, height-1]), axis=1).mean()
            quality["paperCoverage"] = round(float(coverage), 4)
            if coverage < .65:
                reason = "insufficient_paper_coverage"
                return False
            mode = "checked_landmarks" if checks is not None else "paper_texture"
            if self.registration_mode not in (None, mode):
                reason = "registration_mode_changed"
                return False
            if checks is not None:
                view = registered_view(result, frame_id, content, checks["image"], checks["paper"], checks["uncertainty"])
                if view["calibration_status"] != "registered":
                    reason = view["calibration_reason"]
                    return False
                matrix = original_matrix
                sigma = view["calibration_padding_normalized"]
                prepared["registration"] = {"status": mode, "checkMaxError": view["calibration_check_max_error_normalized"]}
            else:
                reg = self.paper.prepare(image, result, capture=content)
                if not reg["refine"]:
                    reason = reg["status"]
                    return False
                matrix = reg["alignment"] @ original_matrix
                sigma = calibration["uncertainty_normalized"] + reg["registration_error"]
                prepared["features"] = reg.get("features")
                prepared["registration"] = {"status": reg["status"], "matches": reg.get("matches"),
                                            "residualNormalized": reg["registration_error"]}
            viewpoint = paper_camera_center(matrix, camera_matrix)
            if self.prior_views:
                if viewpoint is None or any(old[1] is None for old in self.prior_views):
                    reason = "viewpoint_unverified"
                    return False
                # Whole-frame shift/zoom/rotation is insufficient evidence of parallax.
                for _, previous, prior_sigma in self.prior_views:
                    separation = np.linalg.norm(np.subtract(viewpoint, previous))
                    if separation <= max(.18, (prior_sigma + sigma) * max(np.linalg.norm(viewpoint), 1.) * 2):
                        reason = "viewpoint_too_similar"
                        return False
            prepared.update(matrix=matrix, sigma=sigma, viewpoint=viewpoint, mode=mode)
            return True

        result = analyze(image, frame | {"id": frame_id}, algorithm=self.algorithm, shaft_mm=self.paper.shaft_mm,
                         marker=marker, assets=False, synthetic=self.paper.synthetic, select_frame=select,
                         line_fallback=self.algorithm == "cam05")
        timing.update(calibration=result["timing_ms"]["calibration"],
                      registration=result["timing_ms"]["selection_and_registration"],
                      detection=result["timing_ms"]["candidate_detection"])
        if reason or not prepared.get("mode"):
            return skipped(reason or result["calibration"].get("reason", "calibration_rejected"))
        width, height = image.shape[1::-1]
        resolution = max(width, height) / max(result["frame"]["work_size"])
        matrix = prepared["matrix"]
        source = result.get("candidate_source", self.algorithm)
        diagnostics = result.get("line_fallback_diagnostics", result.get("shaft_diagnostics", {}))
        observations = [portable_candidate(c, i, matrix, source, resolution, diagnostics.get("proposal_limit_reached", False))
                        for i, c in enumerate(result["candidates"], 1)]
        timing["observation"] = round((perf_counter() - started) * 1000, 2)
        packet = {**self.identity, "schemaVersion": 1, "engineVersion": "fableshot.opencv.scan/1",
                  "frameId": frame_id, "contentId": content, "timestamp": timestamp,
                  "image": {"width": width, "height": height, "orientation": "display_upright",
                            "sourceExifOrientation": frame.get("exif_orientation_applied"),
                            "crop": [0, 0, width, height], "pixelToPaper": matrix.tolist()},
                  "calibration": {"quality": result["calibration"]["quality"], "uncertaintyNormalized": prepared["sigma"],
                                  "registration": prepared["registration"]}, "viewpoint": prepared["viewpoint"],
                  "quality": quality, "candidates": observations, "timingMs": timing.copy()}
        before_association = perf_counter()
        state = self.tracker.observe(packet)
        timing.update(association=round((perf_counter()-before_association)*1000, 2),
                      total=round((perf_counter()-started)*1000, 2))
        if state["lastFrameStatus"] != "accepted":
            return skipped(state["lastFrameStatus"])
        self.prior_views = [*self.prior_views[-7:], (content, prepared["viewpoint"], prepared["sigma"])]
        self.registration_mode = prepared["mode"]
        if prepared.get("features") is not None:
            self.paper.reference = prepared["features"]
        return {"status": "accepted", "frameId": frame_id, "timestamp": timestamp, "observation": packet,
                "timingMs": timing}
