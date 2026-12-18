import contextlib
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from copy import deepcopy

from cam01 import main as lab_cli
from compare_photo import diagnostics, main, read_verified_bytes
from core import compare_truth


class PhotoReportTests(unittest.TestCase):
    def test_existing_visible_reference_distinguishes_duplicate_from_unverified_candidate(self):
        from cam05_profile import visible_audit

        reference = {"photo": {"sha256": "a", "original_size": [200, 200]}, "tolerance_px": 2,
                     "visible_reference_segments_px": [[[0, 0], [100, 0]], [[0, 50], [100, 50]]],
                     "minimum_reference_coverage": .25, "known_series_score_evaluation_only": 19}
        candidates = [{"shaft_ends": [{"original_px": [0, y]}, {"original_px": [100, y]}]} for y in (0, 1, 150)]
        measured = {"sha256": "a", "prediction": {"original_size": [200, 200], "candidates": candidates,
                    "predicted_series_score_range": {"status": "bounded", "min": 17, "max": 19}}}
        row = visible_audit(measured, reference)
        self.assertEqual(row["coverage_one_candidate_per_shaft"], .5)
        self.assertEqual(row["missing_reference_indices"], [2])
        self.assertEqual(row["unmatched_candidate_indices"], [2, 3])
        self.assertEqual(row["possible_duplicate_candidate_indices"], [2])
        self.assertIsNone(row["verified_false_positive_count"])
        self.assertIsNone(row["entry_error_px"])
        self.assertTrue(row["candidate_range_contains_known_total"])
        measured["sha256"] = "b"
        with self.assertRaisesRegex(ValueError, "photo hash"):
            visible_audit(measured, reference)

    def test_identity_checks_apply_to_the_bytes_returned(self):
        path = Path(__file__)
        contents = path.read_bytes()
        digest = hashlib.sha256(contents).hexdigest()
        self.assertEqual(read_verified_bytes(path, len(contents), digest.upper(), len(contents)),
                         (contents, {"sha256": digest, "bytes": len(contents)}))
        for limit, checksum, length, message in (
            (len(contents) - 1, None, None, "at most"),
            (len(contents), digest, len(contents) + 1, "byte count differs"),
            (len(contents), "0" * 64, len(contents), "SHA-256 differs"),
        ):
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                read_verified_bytes(path, limit, checksum, length)

    def test_report_produces_diagnostics_without_image_assets(self):
        source = {"status": "not_ready", "errors": [], "timing_ms": {"total": 12},
                  "calibration": {"status": "calibrated", "diagnostics": {"hypotheses": []}},
                  "assets": {"frame_png": "private"}, "frame": {"media_name": "private.jpg"},
                  "candidates": [{"status": "occluded_contact", "entry": None, "predicted_score": None,
                                  "contact_interval": {"status": "bounded"},
                                  "shaft_ends": [{"original_px": [1, 2]}, {"original_px": [3, 4]}]}]}
        report = diagnostics(source)
        self.assertIsNone(report["tracks"][0]["entry"])
        self.assertIsNone(report["tracks"][0]["predicted_score"])
        self.assertEqual(report["tracks"][0]["axis_original_px"], [[1, 2], [3, 4]])
        self.assertNotIn("private", str(report))

    def test_remote_and_device_paths_are_rejected_before_io(self):
        for path in (r"\\server\share\input.jpg", r"\\.\device.jpg"):
            errors = io.StringIO()
            with self.subTest(path=path), contextlib.redirect_stderr(errors), self.assertRaises(SystemExit) as caught:
                main([path])
            self.assertEqual(caught.exception.code, 2)
            self.assertIn("Network and device paths are unsupported", errors.getvalue())


def manual_truth():
    """Deliberately synthetic annotations. Neither a detector nor a benchmark supplies them."""
    frame = {"media_sha256": "a" * 64, "id": "b" * 64, "kind": "photo", "index": 0,
             "original_size": [320, 240], "nominal_timestamp_s": None}

    def arrow(key, nock, parts, contact):
        return {"id": key, "physical_arrow_id": "", "nock": nock, "visibility": "Синтетика",
                "spans": [{"kind": "observed", "gap_before": "occluded" if i else None, "points": part}
                          for i, part in enumerate(parts)],
                "contact": {"state": "observed" if contact else "hidden", "point": contact},
                "score": {"state": "unknown", "value": None, "min": None, "max": None, "reason": "Не проверены"}}

    return {"kind": "fableshot-ground-truth", "schema_version": 1, "provenance": "manual_independent",
            "frame": frame, "inventory_complete": True,
            "metadata": {"physical_series_id": "synthetic-crossing", "session": "synthetic", "split": None,
                         "shaft_diameter_mm": None, "calibration_notes": "", "notes": ""},
            "arrows": [
                arrow("arrow-a", [15, 40], [[[30, 45], [100, 80]], [[140, 100], [245, 152.5]]], [250, 155]),
                arrow("arrow-b", [15, 160], [[[30, 152.5], [250, 42.5]]], [260, 37.5]),
            ]}


def cam_prediction(truth, candidates):
    return {"schema_version": 1, "algorithm": "cam06", "status": "not_ready" if candidates else "no_supported_arrows",
            "frame": deepcopy(truth["frame"]), "candidates": candidates}


def candidate(nock, parts=(), contact=None, bounds=None, gaps=()):
    return {"anchor_original_px": nock, "path_evidence": {"observed_original_px": list(parts),
                                                          "gaps_original_px": list(gaps)},
            "entry": {"original_px": contact} if contact else None,
            "predicted_score_range": {"status": "bounded", "min": bounds[0], "max": bounds[1]} if bounds else None}


class ManualTruthTests(unittest.TestCase):
    def test_crossed_fronts_remain_on_their_own_arrow_across_occlusion(self):
        truth = manual_truth()
        a, b = truth["arrows"]
        pred = cam_prediction(truth, [
            candidate(b["nock"], [b["spans"][0]["points"]], b["contact"]["point"]),
            candidate(a["nock"], [a["spans"][0]["points"], [[140, 97.5], [250, 42.5]]], [255, 40],
                      gaps=[[[100, 80], [140, 97.5]]]),
        ])
        report = compare_truth(truth, pred)
        first, second = report["arrows"]
        self.assertEqual((first["prediction_index"], second["prediction_index"]), (2, 1))
        self.assertEqual(first["nock_error_px"], 0)
        self.assertGreater(first["contact_error_px"], 100)
        self.assertGreater(first["shaft"]["front_endpoint_error_px"], 80)
        self.assertGreater(first["shaft"]["extension_off_axis_fraction"], .35)
        self.assertGreater(first["shaft"]["angle_mean_deg"], 10)
        self.assertLess(first["shaft"]["visible_coverage"], .7)
        self.assertAlmostEqual(second["shaft"]["visible_coverage"], 1)

    def test_reversed_points_and_gaps_exclude_uncertain_geometry(self):
        truth = manual_truth()
        truth["arrows"] = [a := truth["arrows"][0]]
        rear, front = [span["points"] for span in a["spans"]]
        a["spans"].insert(1, {"kind": "extrapolated", "gap_before": "occluded",
                             "points": [[100, 80], [130, 170], [140, 100]]})
        a["spans"].reverse()
        for i, span in enumerate(a["spans"]):
            span["gap_before"] = "occluded" if i else None
            span["points"] = span["points"][::-1]
        pred = cam_prediction(truth, [candidate(a["nock"], [front[::-1], rear[::-1]], a["contact"]["point"],
                                                gaps=[[rear[-1], front[0]]])])
        row = compare_truth(truth, pred)["arrows"][0]
        self.assertAlmostEqual(row["shaft"]["visible_coverage"], 1)
        self.assertAlmostEqual(row["shaft"]["centerline_mean_px"], 0)
        self.assertAlmostEqual(row["shaft"]["angle_mean_deg"], 0)
        self.assertAlmostEqual(row["shaft"]["extension_off_axis_fraction"], 0)
        self.assertGreater(row["shaft"]["extension_unassessed_px"], 40)
        self.assertAlmostEqual(row["shaft"]["front_endpoint_error_px"], 5.59016994)

    def test_global_gate_and_near_optimal_ambiguity(self):
        truth = manual_truth()
        a, b = truth["arrows"]
        a["nock"], b["nock"] = [30, 40], [40, 40]
        pred = cam_prediction(truth, [candidate([35, 40]), candidate([20, 40]), candidate([90, 90])])
        report = compare_truth(truth, pred)
        self.assertEqual([row["prediction_index"] for row in report["arrows"]], [2, 1])
        self.assertEqual(report["unassigned_predictions"], [{"index": 3, "status": "false_positive"}])
        a["nock"], b["nock"] = [20, 40], [24, 40]
        pred["candidates"] = [candidate([21, 40]), candidate([22, 40])]
        report = compare_truth(truth, pred)
        self.assertEqual([row["status"] for row in report["arrows"]], ["ambiguous", "ambiguous"])
        self.assertEqual(report["arrows"][0]["association_options"], [1, 2])
        self.assertIsNone(report["summary"]["false_positives"])
        pred["candidates"].pop()
        report = compare_truth(truth, pred)
        self.assertEqual(report["arrows"][0]["association_options"], [1, None])
        self.assertEqual(report["arrows"][1]["association_options"], [1, None])

    def test_score_only_requires_identity_but_never_requires_geometric_marks(self):
        truth = manual_truth()
        truth["arrows"] = [a := truth["arrows"][0]]
        a.update(nock=None, spans=[], contact={"state": "uncertain", "point": None},
                 score={"state": "exact", "value": 0, "min": None, "max": None, "reason": "Синтетический протокол"})
        pred = cam_prediction(truth, [candidate(None, bounds=(0, 0))])
        automatic = compare_truth(truth, pred)
        self.assertEqual(automatic["arrows"][0]["status"], "unresolved")
        self.assertEqual(automatic["summary"]["score"], {"known": 1, "evaluated": 0, "fraction": 0})
        self.assertIsNone(automatic["arrows"][0]["score"]["exact_correct"])
        original = deepcopy(truth)
        manual = compare_truth(truth, pred, overrides=[{"arrow_id": a["id"], "prediction_index": 1}])
        self.assertEqual(truth, original)
        row = manual["arrows"][0]
        self.assertEqual(row["status"], "manual")
        self.assertIsNone(row["nock_error_px"])
        self.assertIsNone(row["contact_error_px"])
        self.assertTrue(row["score"]["exact_correct"])
        self.assertTrue(row["score"]["range_covers_exact"])
        self.assertEqual(manual["summary"]["score"], {"known": 1, "evaluated": 1, "fraction": 1})

    def test_contact_and_score_range_accuracy_use_independent_denominators(self):
        truth = manual_truth()
        a, b = truth["arrows"]
        a["score"] = {"state": "range", "value": None, "min": 8, "max": 9, "reason": "Известны два кольца"}
        b["score"] = {"state": "exact", "value": 9, "min": None, "max": None, "reason": "Синтетический протокол"}
        pred = cam_prediction(truth, [candidate(a["nock"], contact=[500, 300], bounds=(9, 10)),
                                      candidate(b["nock"], bounds=(7, 8))])
        report = compare_truth(truth, pred)
        self.assertEqual(report["summary"]["contact"]["evaluated"], 0)
        self.assertIsNone(report["summary"]["contact_error_px"]["p50"])
        self.assertEqual(report["summary"]["score"]["evaluated"], 2)
        self.assertTrue(report["arrows"][0]["score"]["compatible_with_truth_range"])
        self.assertFalse(report["arrows"][0]["score"]["covers_truth_range"])
        self.assertFalse(report["arrows"][1]["score"]["range_covers_exact"])
        self.assertIsNone(report["summary"]["exact_scores"]["fraction"])

    def test_no_result_zero_candidates_and_incomplete_truth(self):
        truth = manual_truth()
        with self.assertRaisesRegex(ValueError, "Выберите результат"):
            compare_truth(truth, None)
        empty_result = compare_truth(truth, cam_prediction(truth, []))
        self.assertEqual(empty_result["summary"]["association_counts"]["missed"], 2)
        self.assertEqual(empty_result["arrows"][0]["shaft"]["visible_coverage"], 0)
        self.assertIsNone(empty_result["arrows"][0]["shaft"]["angle_mean_deg"])
        truth["arrows"] = []
        truth["inventory_complete"] = False
        report = compare_truth(truth, cam_prediction(truth, [candidate([1, 1])]))
        self.assertIsNone(report["summary"]["false_positives"])
        self.assertEqual(report["unassigned_predictions"][0]["status"], "unassigned")
        self.assertIsNone(report["summary"]["score"]["fraction"])
        truth["inventory_complete"] = True
        self.assertEqual(compare_truth(truth, cam_prediction(truth, [candidate(None)]))["summary"]["false_positives"], 1)

    def test_identity_validation_requires_media_hash_size_frame_and_video_time(self):
        truth = manual_truth()
        truth["frame"].update(kind="video", index=13, nominal_timestamp_s=1.3)
        pred = cam_prediction(truth, [])
        compare_truth(truth, pred)
        for key, value in (("media_sha256", None), ("media_sha256", "d" * 64), ("id", "e" * 64),
                           ("original_size", [640, 480]), ("index", 12), ("nominal_timestamp_s", 1.2)):
            changed = deepcopy(pred)
            changed["frame"][key] = value
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                compare_truth(truth, changed)
        truth["schema_version"] = 2
        with self.assertRaises(ValueError):
            compare_truth(truth, pred)

    def test_cli_round_trip_from_saved_files_drops_image_assets(self):
        truth = manual_truth()
        pred = cam_prediction(truth, [candidate(truth["arrows"][0]["nock"])])
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent) as scratch:
            truth_path = Path(scratch) / "truth.json"
            pred_path = Path(scratch) / "prediction.json"
            truth_path.write_text(json.dumps(truth), encoding="utf-8")
            pred_path.write_text(json.dumps({"result": pred | {"assets": {"frame_png": "unexpected image"}}}), encoding="utf-8")
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(lab_cli(["evaluate-truth", str(truth_path), str(pred_path)]), 0)
        report = json.loads(output.getvalue())
        self.assertEqual(report, compare_truth(truth, pred))
        self.assertNotIn("unexpected image", output.getvalue())


if __name__ == "__main__":
    unittest.main()
