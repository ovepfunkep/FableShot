"""Reproduce single-photo CAM05 timing and offline accuracy measurements."""

import argparse
from collections import defaultdict
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
from time import perf_counter_ns, process_time_ns
from unittest.mock import patch


MODULES = ("core", "vision", "calibration02", "shafts02", "shafts03", "contact03", "cam05_strip",
           "cam01", "fixtures", "benchmark02")
STAGES = ("calibration", "cam04_candidates", "cam04_angular_search", "cam04_line_proposals_and_tracks",
          "cam05_native_review", "cam05_angular_strip", "cam05_strip_edge_segments", "bgr_to_lab",
          "opencv_lsd_detect", "perspective_warp", "asset_png_encode", "asset_work_fingerprint")


def local_path(value):
    if str(value).startswith(("\\\\", "//")):
        raise ValueError("Network and device paths are unsupported")
    return Path(value).resolve()


def stamp():
    return perf_counter_ns(), process_time_ns()


def elapsed(start):
    wall, cpu = stamp()
    return {"wall_ms": (wall - start[0]) / 1e6, "cpu_ms": (cpu - start[1]) / 1e6}


def source_hashes(source):
    return {name: hashlib.sha256((source / (name + ".py")).read_bytes()).hexdigest() for name in MODULES}


class StageProfile:
    """Single-threaded inclusive stage counters, used only in the separate instrumented pass."""

    def __init__(self):
        self.samples = defaultdict(lambda: {"calls": 0, "wall_ms": 0., "cpu_ms": 0.})

    def measure(self, name, function, *args, **kwargs):
        start = stamp()
        try:
            return function(*args, **kwargs)
        finally:
            cost = elapsed(start)
            row = self.samples[name]
            row["calls"] += 1
            for key, value in cost.items():
                row[key] += value

    def install(self, stack):
        import calibration02
        import cam05_strip
        import cv2 as cv
        import shafts03
        import vision

        def watch(module, attribute, stage):
            function = getattr(module, attribute)
            stack.enter_context(patch.object(module, attribute, lambda *a, **kw: self.measure(stage, function, *a, **kw)))

        for module, attribute, stage in (
            (calibration02, "calibrate", "calibration"),
            (shafts03, "detect_arrow_objects", "cam04_candidates"),
            (shafts03, "directions_from_seed", "cam04_angular_search"),
            (shafts03, "detect_shafts", "cam04_line_proposals_and_tracks"),
            (shafts03, "localize_native_contacts", "cam05_native_review"),
            (cam05_strip, "aligned_strip", "cam05_angular_strip"),
            (cam05_strip, "stripe_edges", "cam05_strip_edge_segments"),
            (vision, "encode_png", "asset_png_encode"),
            (vision, "work_fingerprint", "asset_work_fingerprint"),
            (cv, "warpPerspective", "perspective_warp"),
        ):
            watch(module, attribute, stage)

        convert = cv.cvtColor

        def conversion(image, code, *args, **kwargs):
            if code == cv.COLOR_BGR2LAB:
                return self.measure("bgr_to_lab", convert, image, code, *args, **kwargs)
            return convert(image, code, *args, **kwargs)

        stack.enter_context(patch.object(cv, "cvtColor", conversion))
        create = cv.createLineSegmentDetector
        profile = self

        class LSD:
            def __init__(self, *args, **kwargs):
                self.detector = create(*args, **kwargs)

            def detect(self, *args, **kwargs):
                return profile.measure("opencv_lsd_detect", self.detector.detect, *args, **kwargs)

            def __getattr__(self, name):
                return getattr(self.detector, name)

        stack.enter_context(patch.object(cv, "createLineSegmentDetector", LSD))


def prediction(result):
    """Keep enough evidence for the visible-segment audit and strict repeat parity."""
    return {key: value for key, value in result.items() if key not in ("timing_ms", "assets", "frame")} | {
        "original_size": result["frame"]["original_size"], "frame_id": result["frame"]["id"]}


def worker(source, mode, path, repetitions):
    # Import the requested tree in a fresh interpreter. Do not mix modules from two revisions.
    sys.path[0] = str(source)
    import cv2 as cv
    cv.setNumThreads(1)
    cv.ocl.setUseOpenCL(False)
    import vision

    if mode == "held-out":
        from benchmark02 import compare
        return compare(path, "held-out", algorithms=("cam05",))
    stage_run = mode == "stages"
    records, hashes, first_prediction = [], [], None
    photo_hash = None
    for _ in range(repetitions):
        stages = StageProfile()
        with ExitStack() as stack:
            if stage_run:
                stages.install(stack)
            start = stamp()
            image, frame = vision.read_media(path, 0, identify=True)
            input_time = elapsed(start)
            if photo_hash is not None and photo_hash != frame["media_sha256"]:
                raise ValueError("Photo changed between measurements")
            photo_hash = frame["media_sha256"]
            analysis_start = stamp()
            result = vision.analyze(image, frame, algorithm="cam05", shaft_mm=6, assets=stage_run)
            analysis_time = elapsed(analysis_start)
            total_time = elapsed(start)
        if result["expected_count"] is not None or result["errors"]:
            raise ValueError("CAM05 run returned an error or received an expected count")
        observed = prediction(result)
        hashes.append(hashlib.sha256(json.dumps(observed, allow_nan=False, sort_keys=True).encode()).hexdigest())
        if first_prediction is None:
            first_prediction = observed
        records.append({"read_hash_decode": input_time, "analyze": analysis_time, "total": total_time,
                        "stages": dict(stages.samples) if stage_run else None})
    return {"sha256": photo_hash, "samples": records, "prediction_hashes": hashes, "prediction": first_prediction}


def subprocess_run(source, mode, path, repeats):
    env = dict(os.environ, OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1")
    args = [sys.executable, "-B", "-X", "utf8", str(Path(__file__).resolve()), str(source),
            mode, str(path), str(repeats)]
    start = perf_counter_ns()
    result = subprocess.run(args, capture_output=True, encoding="utf-8", env=env)
    if result.returncode:
        raise ValueError(result.stderr.strip() or f"Worker failed with exit code {result.returncode}")
    return json.loads(result.stdout), (perf_counter_ns() - start) / 1e6


def distribution(values):
    from core import percentile
    return {"n": len(values), "p50": percentile(values, .5), "p90": percentile(values, .9)}


def time_summary(records):
    return {section: {clock: distribution([row[section][clock] for row in records])
                      for clock in ("wall_ms", "cpu_ms")} for section in ("read_hash_decode", "analyze", "total")}


def measure_photo(source, path, cold_runs, warm_runs, stage_runs):
    cold, warm = [], []
    elapsed_process, all_hashes = [], set()
    photo_hash, first = None, None
    # Every cold sample has a distinct process. Reuse the last one for warmed calls.
    for index in range(cold_runs):
        repeats = 1 + warm_runs if index == cold_runs - 1 else 1
        batch, process_wall = subprocess_run(source, "time", path, repeats)
        if photo_hash is not None and photo_hash != batch["sha256"]:
            raise ValueError("Photo changed across workers")
        photo_hash = batch["sha256"]
        first = first or batch["prediction"]
        cold.append(batch["samples"][0])
        warm.extend(batch["samples"][1:])
        if repeats == 1:
            elapsed_process.append(process_wall)
        all_hashes.update(batch["prediction_hashes"])
    stages, _ = subprocess_run(source, "stages", path, stage_runs)
    if stages["sha256"] != photo_hash:
        raise ValueError("Photo changed before stage profiling")
    all_hashes.update(stages["prediction_hashes"])
    if len(all_hashes) != 1:
        raise ValueError("Predictions diverged across cold, warm or instrumented runs")
    samples = stages["samples"]
    stage_summary = {}
    for key in STAGES:
        rows = [sample["stages"].get(key, {}) for sample in samples]
        stage_summary[key] = {"observed_runs": sum(bool(row) for row in rows),
                              **{metric: distribution([row.get(metric, 0) for row in rows])
                                 for metric in ("wall_ms", "cpu_ms", "calls")}}
    return {"name": path.name, "sha256": photo_hash, "prediction": first, "prediction_sha256": all_hashes.pop(),
            "cold": time_summary(cold), "warm": time_summary(warm), "profiled_with_assets": time_summary(samples),
            "inclusive_stages_with_assets": stage_summary, "fresh_single_run_process_wall_ms": distribution(elapsed_process),
            "single_frame_registration": {"applicable": False}, "raw": {"cold": cold, "warm": warm, "stages": samples}}


def visible_audit(result, reference):
    """One-to-one matching of existing approximate visible segments, never detector input."""
    import numpy as np

    if reference["photo"]["sha256"] != result["sha256"] or reference["photo"]["original_size"] != result["prediction"]["original_size"]:
        raise ValueError("Visible audit does not match the photo hash and oriented dimensions")
    samples = np.array([np.linspace(*ends, 101) for ends in reference["visible_reference_segments_px"]])
    tolerance = reference["tolerance_px"]
    threshold = reference["minimum_reference_coverage"]
    candidates = result["prediction"]["candidates"]
    coverage = []
    for candidate in candidates:
        fragments = (candidate.get("path_evidence") or {}).get("observed_original_px") or [
            [p["original_px"] for p in candidate["shaft_ends"]]]
        distances = []
        for fragment in fragments:
            for a, b in zip(fragment, fragment[1:]):
                delta = np.asarray(b) - a
                span = delta @ delta
                fraction = np.clip((samples - a) @ delta / span, 0, 1) if span else np.zeros(samples.shape[:2])
                distances.append(np.linalg.norm(samples - a - fraction[..., None] * delta, axis=-1))
        coverage.append((np.min(distances, axis=0) <= tolerance).mean(axis=1).tolist() if distances else
                        [0.] * len(samples))
    states = {0: (0., [])}
    for index, fractions in enumerate(coverage, 1):
        for used, (total, assignments) in list(states.items()):
            for ref, value in enumerate(fractions):
                bit = 1 << ref
                if value < threshold or used & bit:
                    continue
                updated = used | bit
                if updated not in states or total + value > states[updated][0]:
                    states[updated] = total + value, [*assignments, (index, ref + 1, value)]
    total, matched = max(states.values(), key=lambda row: (len(row[1]), row[0]))
    unmatched = sorted(set(range(1, len(candidates) + 1)) - {item[0] for item in matched})
    similar = [i for i in unmatched if any(coverage[i-1][ref-1] >= threshold for _, ref, _ in matched)]
    bounds = result["prediction"].get("predicted_series_score_range") or {}
    known_sum = reference.get("known_series_score_evaluation_only")
    return {"source": "existing_approximate_visible_segments", "tolerance_px": tolerance,
            "minimum_reference_coverage": threshold, "matched": len(matched), "references": len(samples),
            "coverage_one_candidate_per_shaft": total / len(samples), "assignments": matched,
            "coverage_by_candidate_and_reference": coverage, "unmatched_candidate_indices": unmatched,
            "possible_duplicate_candidate_indices": similar, "verified_false_positive_count": None,
            "missing_reference_indices": sorted(set(range(1, len(samples) + 1)) - {r for _, r, _ in matched}),
            "entry_error_px": None, "individual_score_accuracy": None, "known_series_score_evaluation_only": known_sum,
            "candidate_range_contains_known_total": bounds["min"] <= known_sum <= bounds["max"]
            if known_sum is not None and bounds.get("status") == "bounded" else None}


def main(argv):
    from compare_photo import pinned_versions
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("photos", type=Path, nargs="+")
    parser.add_argument("--source", type=Path, default=Path(__file__).resolve().parent)
    parser.add_argument("--cold-runs", type=int, default=3)
    parser.add_argument("--warm-runs", type=int, default=5)
    parser.add_argument("--stage-runs", type=int, default=2)
    parser.add_argument("--visible-audit", type=Path)
    parser.add_argument("--held-out", type=Path)
    parser.add_argument("--out", type=Path, help="Local UTF-8 JSON destination (default stdout)")
    args = parser.parse_args(argv)
    if min(args.cold_runs, args.warm_runs, args.stage_runs) < 1:
        parser.error("All repetition counts must be positive")
    try:
        source = local_path(args.source)
        photos = [local_path(photo) for photo in args.photos]
        if len(set(photos)) != len(photos):
            raise ValueError("Use distinct photos")
        if any(path.suffix.lower() not in (".jpg", ".jpeg", ".png") or not path.is_file() for path in photos):
            raise ValueError("Expected accessible local JPEG or PNG photos")
        before = source_hashes(source)
        report = {"algorithm": "cam05", "runtime": {"python": sys.version.split()[0], "packages": pinned_versions(),
                  "platform": platform.platform(), "opencv_threads": 1, "blas_threads": 1, "opencl": False},
                  "source_sha256": before, "shaft_diameter_mm": 6, "expected_count_input": None,
                  "settings": {"cold_runs": args.cold_runs, "warm_runs": args.warm_runs, "stage_runs": args.stage_runs,
                               "cold": "first read, hash, decode and analyze in fresh process; imports of vision excluded",
                               "warm": "same pipeline, repeated in a process after its first call",
                               "stages": "separate runs with PNG assets; inclusive nested times must not be added"},
                  "photos": [measure_photo(source, path, args.cold_runs, args.warm_runs, args.stage_runs)
                             for path in photos]}
        if args.visible_audit:
            audit_path = local_path(args.visible_audit)
            annotations = json.loads(audit_path.read_text(encoding="utf-8-sig"))
            by_hash = {row["photo"]["sha256"]: row for row in annotations}
            report["visible_audit_sha256"] = hashlib.sha256(audit_path.read_bytes()).hexdigest()
            for photo in report["photos"]:
                if photo["sha256"] not in by_hash:
                    raise ValueError(f"No existing visible reference for {photo['name']}")
                photo["visible_audit"] = visible_audit(photo, by_hash[photo["sha256"]])
        if args.held_out:
            report["held_out"], _ = subprocess_run(source, "held-out", local_path(args.held_out), 1)
        if before != source_hashes(source):
            raise ValueError("Source changed during profiling; use a fixed source snapshot")
        value = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)
        if args.out:
            local_path(args.out).write_text(value + "\n", encoding="utf-8")
        else:
            print(value)
    except (OSError, ValueError, ImportError) as error:
        parser.exit(2, f"{error}\n")
    return 0


if __name__ == "__main__":
    source, mode, photo, repeats = sys.argv[1:]
    print(json.dumps(worker(local_path(source), mode, local_path(photo), int(repeats)), allow_nan=False))
