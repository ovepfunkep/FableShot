import importlib.util
import json
import math
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from core import evaluate, frame_index, match_points, original_to_work, project, score, work_to_original
from fixtures import read_manifest

HAVE_CV = all(importlib.util.find_spec(name) is not None for name in ("cv2", "numpy", "PIL"))
HERE = Path(__file__).resolve().parent


@unittest.skipUnless(HAVE_CV, "OpenCV is required")
class Cam08PreflightTests(unittest.TestCase):
    def test_cli_calibrates_without_reporting_a_model_detection_or_score(self):
        from contextlib import redirect_stdout
        from io import StringIO

        import cv2 as cv

        from cam01 import main
        from fixtures03 import render

        image, _ = render("crossing", "cam06")
        ok, png = cv.imencode(".png", image)
        self.assertTrue(ok)
        output = StringIO()
        with tempfile.TemporaryDirectory(dir=HERE) as scratch, redirect_stdout(output):
            file = Path(scratch) / "fixture.png"
            overlay = Path(scratch) / "overlay.png"
            file.write_bytes(png.tobytes())
            self.assertEqual(main(["analyze", str(file), "--algorithm", "cam08", "--expected", "5",
                                   "--synthetic", "--overlay-out", str(overlay)]), 2)
            self.assertFalse(overlay.exists())
        report = json.loads(output.getvalue())
        self.assertEqual(report["status"], "model_unavailable")
        self.assertEqual(report["model"], {"status": "unconfigured", "inference_ran": False})
        self.assertEqual(report["calibration"]["status"], "calibrated")
        self.assertEqual(report["candidates"], [])
        self.assertIsNone(report["counts"])
        self.assertNotIn("predicted_series_score_range", report)
        self.assertNotIn("assets", report)

    def test_documented_metadata_and_exact_artifact_hash_are_required_before_loading(self):
        import hashlib

        from vision import cam08_model_status

        contents = b"Fixture bytes for validating SHA-256 only"
        model_hash = hashlib.sha256(contents).hexdigest()
        metadata = {"schema_version": 1, "artifact": "fixture.onnx", "sha256": model_hash.upper(),
                    "source": "Synthetic fixture source", "revision": "fixture revision", "license": "fixture terms",
                    "documentation": "Fixture documentation", "input_contract": "Fixture input description",
                    "output_contract": "Fixture output description",
                    "classes": [{"id": 4, "label": "fixture label", "definition": "fixture definition"}]}
        with tempfile.TemporaryDirectory(dir=HERE) as scratch, patch("cv2.dnn.readNetFromONNX") as load:
            manifest = Path(scratch) / "manifest.json"
            artifact = manifest.with_name("fixture.onnx")
            artifact.write_bytes(contents)
            manifest.write_text(json.dumps(metadata), encoding="utf-8")
            self.assertEqual(cam08_model_status(manifest), {"status": "unsupported_contract", "inference_ran": False,
                                                            "artifact_sha256": model_hash})
            for change, message in (
                ({"artifact": "weights.pt"}, "sibling .onnx"),
                ({"artifact": "../fixture.onnx"}, "sibling .onnx"),
                ({"artifact": "//server/share/fixture.onnx"}, "sibling .onnx"),
                ({"output_contract": " "}, "manifest metadata"),
                ({"classes": metadata["classes"] * 2}, "unique integer IDs"),
                ({"sha256": "0" * 63}, "64-digit ONNX SHA-256"),
                ({"sha256": "0" * 64}, "SHA-256 differs"),
            ):
                with self.subTest(change=change), self.assertRaisesRegex(ValueError, message):
                    manifest.write_text(json.dumps(metadata | change), encoding="utf-8")
                    cam08_model_status(manifest)
            manifest.write_bytes(b" " * (16 * 1024 + 1))
            with self.assertRaisesRegex(ValueError, "16 KiB"):
                cam08_model_status(manifest)
            load.assert_not_called()


class ContractTests(unittest.TestCase):
    def test_round_trip_with_asymmetric_rounding_and_y_down(self):
        sizes = ([2713, 1547], [1280, 730])
        for point in ([0, 0], [2712, 1546], [101.4, 927.3]):
            recovered = work_to_original(original_to_work(point, *sizes), *sizes)
            for value, expected in zip(recovered, point):
                self.assertAlmostEqual(value, expected)
        self.assertEqual(project([[.01, 0, -2], [0, .01, -1], [0, 0, 1]], [200, 125]), [0, .25])

    def test_line_cut_boundary_and_miss_are_identical_to_target_rules(self):
        self.assertEqual(score([0, 0], 6, 0)["code"], "10")
        self.assertFalse(score([.1, 0], 6, 0)["line_cut"])
        hit = score([.115, 0], 6, .002)
        self.assertEqual((hit["points"], hit["line_cut"], hit["boundary_review"]), (10, True, True))
        self.assertEqual(score([.11501, 0], 6, .002)["points"], 9)
        self.assertEqual(score([1.015, 0], 6, 0)["points"], 1)
        self.assertEqual(score([1.016, 0], 6, 0)["code"], "M")
        self.assertTrue(score([.3, 0], 6)["boundary_review"])
        self.assertFalse(score([.3, 0], 6, .01)["boundary_review"])

    def test_timestamp_validation(self):
        self.assertEqual(frame_index(0, 20, 40), 0)
        self.assertEqual(frame_index(.149, 20, 40), 2)
        self.assertEqual(frame_index(.29, 100, 40), 29)
        self.assertEqual(frame_index(1.999, 20, 40), 39)
        for time, fps, count in [(2, 20, 40), (-1, 20, 40), (0, 0, 1), (math.nan, 20, 40), (0, 20, math.nan)]:
            with self.subTest(time=time, fps=fps), self.assertRaises(ValueError):
                frame_index(time, fps, count)

    def test_matching_maximizes_cardinality_before_distance(self):
        pairs = match_points([[3, 0], [0, 0], [100, 0]], [[0, 0], [6, 0]], 4)
        self.assertEqual({(i, j) for i, j, _ in pairs}, {(0, 1), (1, 0)})
        self.assertEqual(len(match_points([[0, 0], [0, 1]], [[0, 0]], 4)), 1)

    def test_rejections_count_as_false_negatives_and_score_coverage_is_separate(self):
        automated = {"entry": {"original_px": [11, 10]}, "predicted_score": {"points": 10}}
        frame_truth = {"actual_expected_arrow_count": 1, "verified_coordinates": [[10, 10]],
                       "verified_scores": [10],
                       "original_to_truth_normalized": [[.005, 0, 0], [0, .005, 0], [0, 0, 1]]}
        row = {"status": "not_ready", "timing_ms": {"total": 5}, "candidates": [automated, {"entry": None}]}
        rejected = {"status": "rejected", "timing_ms": {"total": 15}, "candidates": []}
        metrics = evaluate([(row, frame_truth), (rejected, frame_truth)])
        self.assertEqual((metrics["tp"], metrics["fp"], metrics["fn"]), (1, 0, 1))
        self.assertEqual(metrics["recall_visible"], .5)
        self.assertEqual(metrics["precision"], 1)
        self.assertEqual(metrics["exact_count_and_series_score_rate"], .5)
        self.assertEqual(metrics["score_coverage"], .5)
        self.assertEqual(metrics["rejected_fraction"], .5)
        self.assertEqual(metrics["latency_ms"], {"n": 2, "p50": 10, "p90": 14})
        self.assertAlmostEqual(metrics["matched_error_mm"]["p50"], 1)

    def test_unknown_coordinates_do_not_inflate_precision(self):
        good = {"entry": {"original_px": [10, 10]}}
        stray = {"entry": {"original_px": [200, 200]}}
        row = {"status": "not_ready", "candidates": [good, stray]}
        partial = {"actual_expected_arrow_count": 2, "verified_coordinates": [[10, 10], None]}
        full = {"actual_expected_arrow_count": 1, "verified_coordinates": [[10, 10]]}
        metrics = evaluate(iter([(row, partial), (row, full)]))
        self.assertEqual((metrics["tp"], metrics["fp"], metrics["precision"]), (2, 1, .5))

    def test_invalid_score_values(self):
        for point, shaft, uncertainty in [([math.inf, 0], 6, 0), ([0, 0], 0, 0), ([0, 0], 6, -1)]:
            with self.subTest(point=point, shaft=shaft), self.assertRaises(ValueError):
                score(point, shaft, uncertainty)

    def test_manifest_grouping_and_malformed_inputs(self):
        base = {
            "media_path": "photo.png", "format": "photo/png", "data_kind": "local_unverified",
            "physical_series_id": "s1", "session": "same-session", "split": "dev",
            "declared_target_profile": "wa-indoor-outer-v1", "declared_target_diameter_mm": 400,
            "source": {"url": None, "license_or_permission": "My photo", "clip_timestamp_s": None},
            "actual_expected_arrow_count": None,
        }
        with tempfile.TemporaryDirectory(dir=HERE) as tmp:
            path = Path(tmp) / "manifest.json"
            for rows in ([base], [dict(base, physical_series_id="s2"), base]):
                path.write_text(json.dumps({"schema_version": 1, "samples": rows}), encoding="utf-8")
                self.assertEqual(len(read_manifest(path)), len(rows))
            for malformed in (
                [base, dict(base, session="other", split="held-out")],
                [base, dict(base, physical_series_id="s2", split="held-out")],
                [dict(base, media_path="../photo.png")], [dict(base, verified_scores=[11])],
                [dict(base, actual_expected_arrow_count=1, verified_coordinates=[[1, 2]])],
            ):
                path.write_text(json.dumps({"schema_version": 1, "samples": malformed}), encoding="utf-8")
                with self.assertRaises(ValueError):
                    read_manifest(path)
            path.write_text("{", encoding="utf-8")
            with self.assertRaises(ValueError):
                read_manifest(path)


@unittest.skipUnless(HAVE_CV, "requires OpenCV, NumPy and Pillow")
class VisionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from fixtures import generate

        cls.temp = tempfile.TemporaryDirectory(dir=HERE)
        cls.addClassCleanup(cls.temp.cleanup)
        cls.directory = Path(cls.temp.name)
        cls.manifest = generate(cls.directory)

    def test_no_fake_count_on_hole_noise(self):
        from vision import analyze, read_media

        image, frame = read_media(self.directory / "synthetic-holes-only.png", 0)
        zero = analyze(image, frame, 0, synthetic=True, assets=False)
        six = analyze(image, frame, 6, synthetic=True, assets=False)
        self.assertEqual(zero["calibration"]["status"], "calibrated")
        self.assertEqual(zero["candidates"], six["candidates"])
        self.assertEqual(zero["counts"]["entry_hypotheses"], 0)
        self.assertEqual(six["counts"]["missing_vs_expected"], 6)

    def test_unreliable_geometry_withholds_scores(self):
        from vision import analyze, read_media

        for name in ("partial-2", "plain-0", "two-faces", "soft-3"):
            with self.subTest(name=name):
                image, frame = read_media(self.directory / f"synthetic-{name}.png", 0)
                result = analyze(image, frame, 3, synthetic=True, assets=False)
                self.assertEqual(result["status"], "rejected")
                self.assertEqual(result["candidates"], [])
        image, frame = read_media(self.directory / "synthetic-oval-3.png", 0)
        result = analyze(image, frame, 3, synthetic=True, assets=False)
        self.assertFalse(result["calibration"].get("scoring_eligible"))

    def test_manual_homography_and_degenerate_marker(self):
        from vision import analyze, read_media

        image, frame = read_media(self.directory / "synthetic-clean-1.png", 0)
        corners = [[-.65, -.65], [.65, -.65], [.65, .65], [-.65, .65]]
        pixels = [[400 + 227 * x, 300 + 227 * y] for x, y in corners]
        marker = {"target_normalized": corners, "image_original_px": pixels, "coplanar_verified": True}
        result = analyze(image, frame, marker=marker, assets=False)
        cal = result["calibration"]
        self.assertEqual(cal["method"], "four_coplanar_correspondences")
        self.assertAlmostEqual(project(cal["original_to_normalized"], [400, 300])[0], 0, places=5)
        self.assertLess(cal["reprojection_rms_px"], .01)
        bad = analyze(image, frame, marker=dict(marker, image_original_px=pixels[::-1]), assets=False)
        self.assertEqual(bad["status"], "rejected")

    def test_invalid_media_and_exif_rotation(self):
        import io
        from PIL import Image
        from vision import read_photo

        with self.assertRaises(ValueError):
            read_photo(b"fake PNG")
        source = Image.new("RGB", (70, 40), "red")
        exif = source.getexif()
        exif[274] = 6
        buffer = io.BytesIO()
        source.save(buffer, format="JPEG", exif=exif)
        image, orientation = read_photo(buffer.getvalue())
        self.assertEqual((image.shape[:2], orientation), ((70, 40), 6))

    def test_endpoint_needs_directional_evidence(self):
        import numpy as np
        from vision import endpoint_hypothesis

        positions = np.arange(100)
        widths = np.zeros(100)
        widths[15:70] = 5
        self.assertIsNone(endpoint_hypothesis(positions, widths, 15, 69))
        widths[15:22] = 13
        self.assertEqual(endpoint_hypothesis(positions, widths, 15, 69), 69)
        widths[63:70] = 13
        self.assertIsNone(endpoint_hypothesis(positions, widths, 15, 69))

    def test_seeks_and_decodes_selected_video_frame(self):
        import hashlib

        import cv2 as cv
        import numpy as np
        from cam01 import media_result
        from core import frame_identity
        from vision import preview_frame, read_media

        file = self.directory / "synthetic-timestamps.avi"
        writer = cv.VideoWriter(str(file), cv.VideoWriter_fourcc(*"MJPG"), 10, (64, 48))
        if not writer.isOpened():
            self.skipTest("local MJPG writer unavailable")
        try:
            for gray in (30, 70, 120, 190):
                writer.write(np.full((48, 64, 3), gray, np.uint8))
        finally:
            writer.release()
        image, info = read_media(file, .25, identify=True)
        self.assertEqual((info["index"], info["nominal_timestamp_s"]), (2, .2))
        self.assertAlmostEqual(float(image.mean()), 120, delta=5)
        preview = preview_frame(image, info)
        _, analyzed = media_result(file, .21, None, 6, None, True)
        self.assertEqual(frame_identity(preview["frame"]), frame_identity(analyzed["frame"]))
        self.assertEqual(preview["frame"]["media_sha256"], hashlib.sha256(file.read_bytes()).hexdigest())
        another = preview_frame(*read_media(file, .31, identify=True))
        self.assertNotEqual(another["frame"]["id"], preview["frame"]["id"])
        with self.assertRaises(ValueError):
            read_media(file, 1)

    def test_benchmark_uses_only_requested_split(self):
        from fixtures import benchmark_manifest

        report = benchmark_manifest(self.manifest, "held-out", 12)
        self.assertEqual(report["real_data_evaluation"], "not_run")
        self.assertEqual(report["metrics"]["frames"], 6)
        self.assertEqual(report["metrics"]["latency_ms"]["n"], 6)


if __name__ == "__main__":
    unittest.main()
