"""Compare Vision Lab algorithms on one local photo without exporting image assets."""

import argparse
import hashlib
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
import re
import struct
import sys
from time import perf_counter

from cam01 import dumps, load_small_json
from core import ALGORITHMS, ARC_ALGORITHMS, RASTER_ALGORITHMS, score


def pinned_versions():
    if sys.version_info[:2] not in ((3, 11), (3, 12)) or struct.calcsize("P") != 8:
        raise ValueError("Use 64-bit Python 3.11 or 3.12")
    requirements = Path(__file__).with_name("requirements.txt").read_text(encoding="utf-8")
    versions, mismatches = {}, []
    for requirement in requirements.splitlines():
        if not requirement.strip() or requirement.lstrip().startswith("#"):
            continue
        name, pinned = requirement.split("==")
        try:
            actual = version(name)
        except PackageNotFoundError:
            actual = "missing"
        versions[name] = actual
        if actual != pinned:
            mismatches.append(f"{name}=={pinned} (found {actual})")
    if mismatches:
        raise ValueError("Pinned dependencies required: " + ", ".join(mismatches))
    return versions


def read_verified_bytes(path, limit, expected_sha256=None, expected_bytes=None):
    with path.open("rb") as source:
        data = source.read(limit + 1)
    length = len(data)
    if not 0 < length <= limit:
        raise ValueError(f"Expected a non-empty photo of at most {limit} bytes")
    if expected_bytes is not None and length != expected_bytes:
        raise ValueError(f"Photo byte count differs: expected {expected_bytes}, read {length}")
    digest = hashlib.sha256(data).hexdigest()
    if expected_sha256 is not None and digest != expected_sha256.lower():
        raise ValueError(f"Photo SHA-256 differs: expected {expected_sha256.lower()}, read {digest}")
    return data, {"sha256": digest, "bytes": length}


def diagnostics(result):
    calibration = result.get("calibration", {})
    tracks = []
    for index, candidate in enumerate(result["candidates"], 1):
        track = {"index": index, "status": candidate["status"],
                 "axis_original_px": [point["original_px"] for point in candidate["shaft_ends"]]}
        for field in ("anchor_original_px", "entry", "entry_alternatives", "contact_interval", "predicted_score", "predicted_score_range",
                      "fragments_original_px", "confidence_heuristic", "contrast_support_fraction", "shaft_diagnostics",
                      "contact_localization", "identity_evidence", "path_evidence", "score_state", "contact_evidence"):
            if field in candidate:
                track[field] = candidate[field]
        tracks.append(track)
    return {
        "status": result["status"], "warnings": result.get("warnings", []), "errors": result["errors"],
        "calibration": {field: calibration.get(field) for field in (
            "status", "method", "quality", "reason", "scoring_eligible", "uncertainty_normalized",
            "observed_color_boundary_radii", "original_to_normalized",
        )},
        "work_size": (result.get("frame") or {}).get("work_size"), "counts": result.get("counts"),
        "timing_ms": result["timing_ms"], "tracks": tracks,
        "shaft_diagnostics": result.get("shaft_diagnostics"),
        "contact_diagnostics": result.get("contact_diagnostics"),
        "predicted_series_score_range": result.get("predicted_series_score_range"),
    }


def compare(options):
    for path in (options.photo, options.marker, options.selection):
        if path is not None and str(path).startswith(("\\\\", "//")):
            raise ValueError("Network and device paths are unsupported")
    if options.photo.suffix.lower() not in (".jpg", ".jpeg", ".png") or not options.photo.is_file():
        raise ValueError(f"Expected an accessible local JPEG or PNG file: {options.photo}")
    score([0, 0], options.shaft_mm)
    versions = pinned_versions()

    import cv2 as cv
    import numpy as np
    from vision import PHOTO_BYTES, analyze, error_result, read_photo

    marker = load_small_json(options.marker)
    selection = load_small_json(options.selection)
    started = perf_counter()
    data, photo = read_verified_bytes(options.photo, PHOTO_BYTES, options.sha256, options.expect_bytes)
    image, orientation = read_photo(data)
    input_ms = round((perf_counter() - started) * 1000, 2)
    size = list(image.shape[1::-1])
    if options.expect_size is not None and size != options.expect_size:
        raise ValueError(f"Display-oriented dimensions differ: expected {options.expect_size}, decoded {size}")
    photo.update({"original_size": size, "exif_orientation_applied": orientation})
    frame = {"kind": "photo", "index": 0, "exif_orientation_applied": orientation}
    algorithms = {}
    for algorithm in options.algorithms:
        started = perf_counter()
        try:
            result = analyze(image, frame, shaft_mm=options.shaft_mm, marker=marker, assets=False,
                             started=started, algorithm=algorithm, selection=selection if algorithm in ARC_ALGORITHMS else None)
        except (ValueError, cv.error, np.linalg.LinAlgError) as error:
            result = error_result(str(error))
            result["timing_ms"]["total"] = round((perf_counter() - started) * 1000, 2)
        algorithms[algorithm] = diagnostics(result)
    return {"data_kind": "local_unverified", "photo": photo,
            "runtime": {"python": sys.version.split()[0], "packages": versions},
            "input_read_hash_and_decode_ms": input_ms, "shaft_diameter_mm": options.shaft_mm,
            "selection": selection, "manual_marker_used": marker is not None, "algorithms": algorithms}


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["profile-cam05"]:
        from cam05_profile import main as profile_cam05
        return profile_cam05(argv[1:])
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("photo", type=Path, help="Local JPG, JPEG or PNG")
    parser.add_argument("--sha256", help="Require this SHA-256 for the bytes sent to the decoder")
    parser.add_argument("--expect-bytes", type=int, help="Require this file length")
    parser.add_argument("--expect-size", type=int, nargs=2, metavar=("WIDTH", "HEIGHT"),
                        help="Require these dimensions after EXIF orientation")
    parser.add_argument("--algorithms", choices=RASTER_ALGORITHMS, nargs="+", default=ALGORITHMS[1:])
    parser.add_argument("--shaft-mm", type=float, default=6)
    parser.add_argument("--selection", type=Path, help="Apply the same Lab ROI JSON to all algorithms")
    parser.add_argument("--marker", type=Path, help="Apply the same manual calibration JSON to all algorithms")
    options = parser.parse_args(argv)
    if options.sha256 is not None and not re.fullmatch(r"[0-9a-fA-F]{64}", options.sha256):
        parser.error("--sha256 must contain exactly 64 hexadecimal digits")
    if options.expect_bytes is not None and options.expect_bytes <= 0:
        parser.error("--expect-bytes must be positive")
    if options.expect_size is not None and min(options.expect_size) <= 0:
        parser.error("--expect-size dimensions must be positive")
    try:
        report = compare(options)
        print(dumps(report))
    except (OSError, ValueError, ImportError) as error:
        parser.exit(2, f"{error}\n")
    return 2 if any(value["status"] == "error" for value in report["algorithms"].values()) else 0


if __name__ == "__main__":
    raise SystemExit(main())
