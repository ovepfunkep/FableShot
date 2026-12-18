"""Deterministic synthetic data and a grouped, local manifest evaluator."""

import json
from math import isfinite
from pathlib import Path
from time import perf_counter

from core import DIAMETER_MM, PROFILE, SCHEMA_VERSION, evaluate, project, score

MAX_MANIFEST = 4 * 1024**2


def generate(directory):
    import cv2 as cv
    import numpy as np

    from cam01 import dumps, write_png

    directory.mkdir(parents=True, exist_ok=True)
    centers = [(.02, .005), (.14, -.31), (.245, .115), (-.33, .29), (.05, .23), (.33, -.08)]
    directions = [(-.75, -.13), (-.4, .58), (-.65, -.43), (.58, -.37), (.43, -.59), (-.45, -.46)]
    cases = [
        ("clean-1", 1, "flat"), ("holes-only", 0, "flat"), ("soft-3", 3, "blur"),
        ("close-6", 6, "flat"), ("partial-2", 2, "crop"), ("oval-3", 3, "ellipse"),
        ("angled-2", 2, "perspective"), ("plain-0", 0, "none"),
        ("two-faces", 0, "double"), ("clean-2", 2, "flat"),
        ("holes-only-worn", 0, "flat"), ("clean-4", 4, "flat"),
    ]
    samples = []
    for seed, (name, count, style) in enumerate(cases, 241):
        rng = np.random.default_rng(seed)
        canvas = np.full((600, 800, 3), (112, 127, 131), np.uint8)
        radius, cx, cy = (134, 212, 300) if style == "double" else (227, 400, 300)
        palette = [(235, 239, 247), (32, 35, 38), (194, 144, 43), (56, 67, 218), (57, 204, 246)]
        colors = [tuple(int(c) for c in np.clip(np.array(color) + rng.integers(-9, 10, 3), 0, 255))
                  for color in palette]

        def draw_face(center):
            for i, color in enumerate(colors):
                cv.circle(canvas, center, round(radius * (1 - i * .2)), color, -1, cv.LINE_AA)
            for i in range(1, 11):
                gray = 64 if i % 2 else 44
                cv.circle(canvas, center, round(radius * i / 10), (gray,) * 3, 1, cv.LINE_AA)

        if style != "none":
            draw_face((cx, cy))
        if style == "double":
            draw_face((575, 300))
        if style != "none":
            for _ in range(180 if "holes" in name else 70):
                dx, dy = rng.uniform(-.90, .90, 2)
                if dx * dx + dy * dy < .91:
                    cv.circle(canvas, (round(cx + dx * radius), round(cy + dy * radius)),
                              int(rng.integers(1, 4)), (18, 19, 20), -1, cv.LINE_AA)

        def to_pixel(point):
            return np.rint(np.array([cx, cy]) + np.asarray(point) * radius).astype(int)

        for point, direction in zip(centers[:count], directions[:count]):
            entry = to_pixel(point)
            vector = np.asarray(direction) / np.linalg.norm(direction)
            tail = entry + vector * (radius * .28)
            normal = np.array([-vector[1], vector[0]])
            cv.line(canvas, tuple(entry), tuple(np.rint(tail).astype(int)), (15, 17, 18), 5, cv.LINE_AA)
            fin = [tail + normal * 7, tail - normal * 7, tail - vector * 14 - normal * 2,
                   tail - vector * 14 + normal * 2]
            cv.fillConvexPoly(canvas, np.rint(fin).astype(np.int32), (14, 17, 19), cv.LINE_AA)

        warp = np.eye(3)
        if style == "ellipse":
            affine = cv.getRotationMatrix2D((cx, cy), 17, 1)
            affine[:, 0] *= .76
            affine[:, 2] += cv.getRotationMatrix2D((cx, cy), 17, 1)[:, 0] * cx * .24
            warp[:2] = affine
        elif style == "crop":
            warp[0, 2] = -232
        elif style == "perspective":
            source = np.float32([[0, 0], [799, 0], [799, 599], [0, 599]])
            destination = np.float32([[95, 55], [715, 133], [768, 491], [35, 552]])
            warp = cv.getPerspectiveTransform(source, destination)
        canvas = cv.warpPerspective(canvas, warp, (800, 600), borderValue=(112, 127, 131))
        if style == "blur":
            canvas = cv.filter2D(canvas, -1, np.ones((1, 41), np.float32) / 41)
            canvas = cv.GaussianBlur(canvas, (33, 33), 8)
        path = Path(f"synthetic-{name}.png")
        write_png(directory / path, canvas)
        positions = [project(warp, to_pixel(point)) for point in centers[:count]]
        original_to_truth = np.array([[1 / radius, 0, -cx / radius],
                                      [0, 1 / radius, -cy / radius], [0, 0, 1]]) @ np.linalg.inv(warp)
        visible = [point if 0 <= point[0] < 800 and 0 <= point[1] < 600 else None for point in positions]
        samples.append({
            "media_path": path.as_posix(), "format": "photo/png", "data_kind": "synthetic",
            "source": {"url": None, "license_or_permission": "Generated local fixture",
                       "clip_timestamp_s": None},
            "physical_series_id": f"synthetic-{name}", "session": f"synthetic-{seed}",
            "venue": None, "device": "deterministic OpenCV rendering",
            "split": "dev" if seed <= 246 else "held-out",
            "declared_target_profile": PROFILE, "declared_target_diameter_mm": DIAMETER_MM,
            "shaft_diameter_mm": 6, "actual_expected_arrow_count": count,
            "verified_coordinates": visible,
            "verified_scores": [score(project(original_to_truth, p), 6, 0)["points"] for p in positions],
            "ground_truth": {"source": "synthetic render parameters", "uncertainty": "rasterized tip ±1 px",
                             "occluded": [i for i, point in enumerate(visible) if point is None]},
            "original_to_truth_normalized": original_to_truth.tolist(),
        })
    manifest = directory / "synthetic-manifest.json"
    manifest.write_text(dumps({"schema_version": SCHEMA_VERSION, "samples": samples}) + "\n", encoding="utf-8")
    return manifest


def read_manifest(path):
    with path.open("rb") as source:
        content = source.read(MAX_MANIFEST + 1)
    if len(content) > MAX_MANIFEST:
        raise ValueError("Manifest exceeds 4 MiB")
    manifest = json.loads(content)
    if not isinstance(manifest, dict) or manifest.get("schema_version") != SCHEMA_VERSION:
        raise ValueError("Unsupported manifest schema")
    samples = manifest.get("samples")
    if not isinstance(samples, list) or not 1 <= len(samples) <= 2000:
        raise ValueError("Manifest must contain 1–2000 samples")
    base = path.resolve().parent
    groups = {"physical_series_id": {}, "session": {}}
    for row in samples:
        if not isinstance(row, dict):
            raise ValueError("Manifest sample must be an object")
        split = row.get("split")
        if split not in ("dev", "held-out"):
            raise ValueError("Expected dev or held-out group split")
        for group, assigned in groups.items():
            identifier = row.get(group)
            if group == "session" and identifier is None:
                continue
            if not isinstance(identifier, str) or not identifier.strip():
                raise ValueError(f"Missing or invalid {group}")
            if assigned.setdefault(identifier, split) != split:
                raise ValueError(f"Leakage across splits for {group}: {identifier}")
        source = row.get("source")
        if (row.get("data_kind") not in ("synthetic", "local_unverified") or
                not isinstance(source, dict) or not isinstance(source.get("license_or_permission"), str) or
                not source["license_or_permission"].strip()):
            raise ValueError("Missing data kind or source permission")
        if row.get("declared_target_profile") != PROFILE or row.get("declared_target_diameter_mm") != DIAMETER_MM:
            raise ValueError("Unsupported declared target in manifest")
        expected = row.get("actual_expected_arrow_count")
        if expected is not None and (type(expected) is not int or not 0 <= expected <= 6):
            raise ValueError("Invalid actual expected arrow count")
        points, scores = row.get("verified_coordinates"), row.get("verified_scores")
        if points is not None:
            if not isinstance(points, list) or expected != len(points):
                raise ValueError("Expected one coordinate or null per actual arrow")
            for point in points:
                if point is not None and not finite_list(point, 2):
                    raise ValueError("Invalid truth coordinate")
        if scores is not None and (not isinstance(scores, list) or expected != len(scores) or
                                   any(s is not None and (type(s) is not int or not 0 <= s <= 10) for s in scores)):
            raise ValueError("Expected one verified score or null per actual arrow")
        if points is not None or scores is not None:
            truth = row.get("ground_truth")
            if not isinstance(truth, dict) or not isinstance(truth.get("source"), str) or not truth["source"].strip():
                raise ValueError("Verified truth requires an independent source")
        matrix = row.get("original_to_truth_normalized")
        if matrix is not None and (not isinstance(matrix, list) or len(matrix) != 3 or
                                   not all(finite_list(line, 3) for line in matrix)):
            raise ValueError("Invalid independent truth transform")
        media = row.get("media_path")
        if not isinstance(media, str) or not media or ":" in media:
            raise ValueError("Expected a relative local media path")
        relative = Path(media)
        resolved = (base / relative).resolve()
        if relative.is_absolute() or base not in resolved.parents:
            raise ValueError("Media must stay within the manifest directory")
        kind = row.get("format")
        timestamp = source.get("clip_timestamp_s")
        if not isinstance(kind, str) or kind.split("/")[0] not in ("photo", "video"):
            raise ValueError("Expected photo or video format")
        if kind.startswith("video") != (timestamp is not None):
            raise ValueError("Use a clip timestamp only for video")
        if timestamp is not None and (not finite_list([timestamp], 1) or timestamp < 0):
            raise ValueError("Invalid source timestamp")
        allowed = {".mp4", ".mov", ".avi", ".m4v"} if timestamp is not None else {".jpg", ".jpeg", ".png"}
        if relative.suffix.lower() not in allowed:
            raise ValueError("Media format and path extension disagree")
        index = row.get("frame_index")
        if index is not None and (type(index) is not int or index < 0):
            raise ValueError("Invalid recorded frame index")
        shaft = row.get("shaft_diameter_mm", 6)
        if not finite_list([shaft], 1) or not 1 <= shaft <= 20:
            raise ValueError("Invalid shaft diameter")
    return samples


def finite_list(values, size):
    return isinstance(values, list) and len(values) == size and all(
        type(value) in (int, float) and abs(value) <= 1e9 and isfinite(value) for value in values
    )


def benchmark_manifest(path, split, tolerance):
    import cv2 as cv

    from vision import analyze, error_result, read_media

    if not (isfinite(tolerance) and tolerance > 0):
        raise ValueError("Match tolerance must be positive")
    samples = [row for row in read_manifest(path) if row["split"] == split]
    if not samples:
        raise ValueError(f"No samples in split {split}")
    kinds = {row["data_kind"] for row in samples}
    if len(kinds) != 1:
        raise ValueError("Evaluate synthetic and real inputs in separate manifests")
    kind = kinds.pop()
    outputs = []
    summaries = []
    for row in samples:
        started = perf_counter()
        timestamp = row["source"].get("clip_timestamp_s") or 0
        try:
            image, frame = read_media(path.parent / row["media_path"], timestamp)
            result = analyze(image, frame, row.get("actual_expected_arrow_count"),
                             row.get("shaft_diameter_mm", 6), synthetic=kind == "synthetic",
                             assets=False, started=started)
            if row.get("frame_index") not in (None, result["frame"]["index"]):
                raise ValueError("Decoded index differs from annotated frame")
        except (OSError, ValueError, cv.error) as error:
            result = error_result(str(error))
            result["timing_ms"]["total"] = round((perf_counter() - started) * 1000, 2)
        scores = row.get("verified_scores")
        benchmarkable = kind == "synthetic" or scores is not None and (
            scores == [] and row["actual_expected_arrow_count"] == 0 or any(s is not None for s in scores)
        )
        if benchmarkable:
            outputs.append((result, row))
        summaries.append({
            "physical_series_id": row["physical_series_id"], "media_path": row["media_path"],
            "timestamp_s": row["source"].get("clip_timestamp_s"), "status": result["status"],
            "counts": result.get("counts"),
            "warnings": result.get("warnings", []), "errors": result["errors"], "benchmarkable": benchmarkable,
        })
    return {"schema_version": SCHEMA_VERSION, "data_kind": kind, "split": split,
            "real_data_evaluation": "local_manifest" if kind != "synthetic" and outputs else "not_run",
            "research_only_frames": len(samples) - len(outputs),
            "metrics": evaluate(outputs, tolerance), "observations": summaries}
