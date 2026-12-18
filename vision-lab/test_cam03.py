import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from contact03 import overlap_at_disappearance, plane_corridor, score_range, series_range, strip_interval
from fixtures03 import DEV


HERE = Path(__file__).resolve().parent
HAVE_CV = all(importlib.util.find_spec(name) is not None for name in ("cv2", "numpy", "PIL"))


class ContractTests(unittest.TestCase):
    def test_cam03_opt_in_and_dev_suite(self):
        for command, suffix in (("analyze", ",cam08,cam09,cam10"), ("serve", ",cam09"),
                                ("fixtures", ",cam09,cam10"), ("compare", ",cam09,cam10")):
            run = subprocess.run([sys.executable, "-B", str(HERE / "cam01.py"), command, "--help"],
                                 capture_output=True, text=True, timeout=15, check=True)
            self.assertIn("{cam01,cam02,cam03,cam04,cam05,cam06,cam07" + suffix + "}", run.stdout)
        self.assertEqual(len({case[0] for case in DEV.values()}), len(DEV))
        self.assertTrue(all(len(case[3]) <= 6 for case in DEV.values()))

    def test_cam06_fixture_truth_has_separate_sessions_and_visible_spans(self):
        if not HAVE_CV:
            self.skipTest("OpenCV is required to render the fixtures")
        from fixtures03 import CAM06_DEV, CAM06_HELD_OUT, render

        rows = [render(name, "cam06")[1] for name in CAM06_DEV | CAM06_HELD_OUT]
        self.assertEqual(len({row["session"] for row in rows}), len(rows))
        for row in rows:
            truth = row["ground_truth"]
            self.assertEqual(len(truth["shaft_visible_spans_original_px"]), row["actual_expected_arrow_count"])
            self.assertTrue(truth["contact_visibility_exhaustive"])

    @unittest.skipUnless(HAVE_CV, "OpenCV is required")
    def test_cam07_shaft_first_on_crossing_and_empty_frames(self):
        from benchmark02 import identity_metrics
        from fixtures03 import render
        from vision import analyze

        image, truth = render("crossing", "cam06")
        frame = {"kind": "photo", "index": 0}
        result = analyze(image, frame, expected=0, assets=False, algorithm="cam07")
        measured = identity_metrics(result["candidates"], truth, 12)
        self.assertEqual(measured["unmatched_tracks"], 0)
        self.assertTrue(all(arrow["classification"] == "full" for arrow in measured["arrows"]), measured)
        self.assertGreater(result["shaft_diagnostics"]["global_strip_models"], len(result["candidates"]))
        with patch("shafts03.MAX_TRACKS", 1):
            limited = analyze(image, frame, assets=False, algorithm="cam07")
        self.assertEqual(len(limited["candidates"]), 1)
        empty, _ = render("shadow-control", "cam07")
        control = analyze(empty, frame, expected=5, assets=False, algorithm="cam07")
        self.assertEqual(control["candidates"], [])

    @unittest.skipUnless(HAVE_CV, "OpenCV is required")
    def test_cam06_ring_only_region_uses_uncertainty_and_has_no_point(self):
        import cv2 as cv
        import numpy as np

        from shafts03 import Fragment, PhysicalPath, bounded_native_contact, physical_contact
        from vision import physical_candidates

        image = np.empty((240, 320, 3), np.uint8)
        image[:100], image[100:] = (194, 228, 237), (86, 95, 173)
        cv.line(image, (30, 100), (200, 100), (25, 27, 29), 6, cv.LINE_AA)
        lab = cv.cvtColor(image, cv.COLOR_BGR2LAB)
        direction, end = np.array([1., 0.]), np.array([200., 100.])
        matrix = np.array([[.005, 0, -.855], [0, .005, -.5], [0, 0, 1.]])
        start = np.array([50., 100.])
        part = Fragment(np.array([start, end]), 6., 30., np.array([28., 129., 130.]), 1.)
        path = PhysicalPath(direction, start, [part], 74., 1.)
        point, region, reason, _ = physical_contact(lab, matrix, path, 1, 5, [])
        self.assertIsNone(point)
        self.assertEqual(reason, "bounded_paper_contact")
        self.assertIsNotNone(region)
        trace = {"best": None, "bounded": region, "reason": "bounded_paper_contact", "anchor": [30., 100.],
                 "ends": [[30., 100.], end.tolist()], "observed": [[[30., 100.], end.tolist()]],
                 "gaps": [], "gap_states": [], "confidence": .7, "disputed": False, "fit_p90_original_px": 1.,
                 "alternatives": [], "reviews": [], "tail_chroma": None}
        calibration = {"original_to_normalized": matrix.tolist(), "scoring_eligible": True, "uncertainty_normalized": .009}
        exact, = physical_candidates(image, calibration, 6, [trace])
        self.assertIsNone(exact["entry"])
        self.assertIsNone(exact["predicted_score"])
        self.assertEqual(exact["score_state"], "exact")
        self.assertEqual(exact["predicted_score_range"]["possible_scores"], [9])
        nearby = calibration | {"uncertainty_normalized": .055}
        uncertain, = physical_candidates(image, nearby, 6, [trace])
        self.assertEqual(uncertain["score_state"], "range")
        self.assertIsNone(uncertain["entry"])
        unknown, = physical_candidates(image, calibration | {"scoring_eligible": False}, 6, [trace])
        self.assertEqual(unknown["score_state"], "unknown")
        cv.line(image, (200, 100), (300, 100), (25, 27, 29), 6, cv.LINE_AA)
        self.assertIsNone(bounded_native_contact(cv.cvtColor(image, cv.COLOR_BGR2LAB), matrix, end, direction, 6, 1, 1, []))

    @unittest.skipUnless(HAVE_CV, "NumPy is required")
    def test_identity_matching_does_not_exchange_fronts(self):
        from benchmark02 import identity_metrics

        axes = [[[20, 20], [190, 20]], [[20, 70], [190, 70]]]
        candidates = [
            {"anchor_original_px": [20, y], "shaft_ends": [{"original_px": p} for p in ([20, y], [190, front])],
             "fragments_original_px": [[[20, y], [190, front]]], "entry": None}
            for y, front in ((20, 70), (70, 20))
        ]
        result = identity_metrics(candidates, {"ground_truth": {"shaft_axes_original_px": axes,
                                  "shaft_visible_spans_original_px": [[axis] for axis in axes]},
                                  "verified_scores": [8, 8], "verified_coordinates": [a[1] for a in axes]}, 12)
        self.assertEqual([arrow["classification"] for arrow in result["arrows"]], ["wrong_association"] * 2)

    @unittest.skipUnless(HAVE_CV, "NumPy is required")
    def test_cam06_assignment_keeps_only_one_claim_on_the_same_front_fragment(self):
        import numpy as np

        from shafts03 import Fragment, PhysicalPath, assign_physical_paths

        direction = np.array([1., 0.])
        def path(y, rank):
            points = np.column_stack((np.arange(180., 231.), np.full(51, y)))
            part = Fragment(points, 6., 30., np.array([28., 129., 130.]), 1.)
            return PhysicalPath(direction, points[0], [part], rank, 1.)

        first, claim, distinct = path(100., 90.), path(101., 85.), path(114., 70.)
        best, = assign_physical_paths([[first], [claim, distinct]])[:1]
        self.assertIs(best[1][0], first)
        self.assertIs(best[1][1], distinct)

    @unittest.skipUnless(HAVE_CV, "OpenCV is required")
    def test_native_algorithms_reanalyze_the_same_pixels_in_offline_api(self):
        from contextlib import redirect_stdout
        from email.message import Message
        from io import BytesIO, StringIO
        import json
        from urllib.parse import urlencode
        from unittest.mock import Mock

        import cv2 as cv

        from cam01 import serve
        from fixtures03 import render

        with patch("cam01.ThreadingHTTPServer") as server, redirect_stdout(StringIO()):
            server.return_value.__enter__.return_value.server_port = 8765
            serve(8765, HERE)
            handler = server.call_args.args[1]
        image, _ = render("crossing", "cam06")
        ok, png = cv.imencode(".png", image)
        self.assertTrue(ok)

        def request(options, route="/api/analyze", body=None, expected=200):
            instance = object.__new__(handler)
            instance.headers = Message()
            instance.headers["Host"] = "127.0.0.1:8765"
            instance.headers["Origin"] = "http://127.0.0.1:8765"
            instance.headers["Content-Type"] = "application/json" if body is not None else "application/octet-stream"
            data = json.dumps(body).encode() if body is not None else png.tobytes()
            instance.headers["Content-Length"] = str(len(data))
            instance.path = route if body is not None else route + "?" + urlencode({"options": json.dumps(options | {"synthetic": True})})
            instance.rfile = BytesIO(data)
            instance.respond = Mock()
            instance.do_POST()
            status, response = instance.respond.call_args.args
            self.assertEqual(status, expected, response[:350] if status != expected else "")
            return json.loads(response)

        with patch("vision.analyze", side_effect=AssertionError("Preview must not run a detector")):
            preview = request({}, "/api/preview")
        default = request({})
        native = request({"algorithm": "cam06", "selection": {"roi_original_px": [[90, 50], [950, 690]]}})
        self.assertEqual(default["algorithm"], "cam02")
        self.assertEqual(native["algorithm"], "cam06")
        self.assertEqual(native["frame"]["id"], default["frame"]["id"])
        self.assertEqual(preview["frame"]["id"], native["frame"]["id"])
        self.assertEqual(preview["frame"]["media_sha256"], native["frame"]["media_sha256"])
        self.assertEqual(preview["frame"]["original_size"], list(image.shape[1::-1]))
        global_result = request({"algorithm": "cam07"})
        self.assertEqual(global_result["algorithm"], "cam07")
        self.assertEqual(global_result["frame"]["media_sha256"], preview["frame"]["media_sha256"])
        self.assertEqual(global_result["shaft_diagnostics"]["contact_pixel_source"], "original")
        self.assertTrue(global_result["candidates"])
        self.assertTrue(all("path_evidence" in candidate for candidate in global_result["candidates"]))
        scan_options = {"algorithm": "cam09", "scan_id": "4" * 36}
        first = request(scan_options)
        repeat = request(scan_options)
        reset = request(scan_options | {"scan_id": "5" * 36})
        self.assertEqual(first["scan"]["registration_status"], "reference")
        self.assertEqual(repeat["scan"]["registration_status"], "duplicate_frame")
        self.assertEqual(reset["scan"]["registration_status"], "reference")
        self.assertEqual(repeat["scan"]["counts"]["new"], 0)
        self.assertEqual(repeat["candidates"], [])
        unavailable = request({"algorithm": "cam08"}, expected=400)
        self.assertIn("browser analysis algorithm", unavailable["errors"][0])
        self.assertNotIn("candidates", preview)
        self.assertEqual(native["frame"]["work_sha256"], default["frame"]["work_sha256"])
        self.assertEqual(native["calibration"]["status"], "calibrated")
        self.assertTrue(native["candidates"])
        self.assertTrue(all("path_evidence" in candidate for candidate in native["candidates"]))
        from core import frame_identity
        from test_compare_photo import manual_truth

        truth = manual_truth() | {"frame": frame_identity(preview["frame"]), "arrows": [], "inventory_complete": False}
        report = request({}, "/api/compare-truth", {"truth": truth, "prediction": native})
        self.assertEqual(report["algorithm"], "cam06")
        self.assertIsNone(report["summary"]["false_positives"])
        mismatch = truth | {"frame": truth["frame"] | {"media_sha256": "0" * 64}}
        error = request({}, "/api/compare-truth", {"truth": mismatch, "prediction": native}, expected=400)
        self.assertIn("SHA-256", error["errors"][0])

    def test_only_overlap_at_break_bounds_the_search(self):
        crossing = strip_interval((0, 0), (1, 0), ((3, -9), (3, 10)), 2)
        self.assertEqual(crossing, (1, 5))
        self.assertIsNone(strip_interval((0, 0), (1, 0), ((3, 4), (3, 10)), 2))
        self.assertIsNone(strip_interval((0, 0), (1, 0), ((1, 5), (10, 5)), 2))
        self.assertEqual(overlap_at_disappearance([crossing, (5.5, 11), (20, 23)], 2.5), (1, 11))
        self.assertIsNone(overlap_at_disappearance([(20, 23)], 2.5))

    def test_projective_corridor_and_radial_extrema_use_edges_and_line_cut(self):
        corners = [(20, 30), (25, 30), (25, 32), (20, 32)]
        matrix = [[.01, 0, 0], [0, .01, -.31], [.001, 0, 1]]
        plane = plane_corridor(matrix, corners)
        self.assertAlmostEqual(plane[0][0], .2 / 1.02)
        self.assertEqual(score_range(plane, 6, .015)["possible_scores"], [8, 9])
        self.assertIsNone(plane_corridor([[.01, 0, 0], [0, .01, 0], [.05, 0, -1.1]], corners))
        self.assertEqual(score_range([(.115, 0)], 6, 0)["min"], 10)
        self.assertEqual(score_range([(.115, 0)], 6, .001)["possible_scores"], [9, 10])
        # The nearest point is inside an edge, although all vertices lie outside the 10 ring.
        corridor = [(.06, -.15), (.07, -.15), (.07, .15), (.06, .15)]
        self.assertEqual(score_range(corridor, 6, 0)["possible_scores"], [9, 10])
        self.assertEqual(score_range([(-.2, -.2), (-.2, .2), (.2, .2), (.2, -.2)], 6, 0)["max"], 10)

    def test_unknown_geometry_withholds_full_series_sum(self):
        def candidate(points, uncertainty):
            return {"predicted_score_range": score_range(points, 6, uncertainty)}

        known = [candidate([(.04, 0)], .02), candidate([(.30, 0), (.35, 0)], .01)]
        result = series_range(known)
        self.assertEqual((result["status"], result["min"], result["max"]), ("bounded", 17, 18))
        for unknown in (candidate([], .02), candidate([(.04, 0)], None)):
            incomplete = series_range(known + [unknown])
            self.assertEqual(incomplete, {"status": "unknown", "bounded_tracks": 2, "unknown_tracks": 1,
                                          "min": None, "max": None})
        self.assertEqual(series_range([])["status"], "unknown")


@unittest.skipUnless(HAVE_CV, "requires OpenCV, NumPy and Pillow")
class ShaftTests(unittest.TestCase):
    def track(self, start, end, width=5, color=(62, 126, 128)):
        import numpy as np
        from shafts03 import Fragment, fit

        points = np.linspace(start, end, 35)
        return fit([Fragment(points, width, 34, np.asarray(color), .96)])

    def test_join_disconnected_fragments_without_collapsing_close_tracks(self):
        from collections import Counter
        from shafts03 import join, reconstruct

        left, right = self.track((10, 52), (108, 52)), self.track((134, 52), (240, 52))
        join_result, _ = join(left, right)
        self.assertAlmostEqual(join_result[1], 26, places=2)
        tracks, competing = reconstruct([left, right], Counter())
        self.assertEqual((len(tracks), len(tracks[0].parts), len(competing)), (1, 2, 0))
        for rival in (self.track((10, 57), (108, 57)), self.track((134, 53), (240, 58))):
            self.assertIsNone(join(left, rival)[0])
        alternative = self.track((134, 50.55), (240, 50.55))
        tracks, competing = reconstruct([left, right, alternative], Counter())
        self.assertEqual(len(tracks), 3)
        self.assertTrue(competing)

    def test_cross_profile_accepts_weak_strip_but_rejects_single_edge(self):
        import numpy as np
        from shafts03 import CENTER, OFFSETS, ridge

        colors = np.full((2, len(OFFSETS), 3), [45, 128, 128], np.float32)
        colors[0, CENTER-2:CENTER+3, 0] = 31
        colors[1, CENTER:, 0] = 31
        shift, widths, contrasts, _ = ridge(colors, np.ones(colors.shape[:2], bool), search=4)
        self.assertEqual((shift[0], widths[0], contrasts[0]), (0, 5, 14))
        self.assertEqual(widths[1], 0)

    def test_gap_cannot_be_a_contact_even_with_long_distance_to_continuation(self):
        import numpy as np
        from shafts03 import OFFSETS, STEP, terminal

        track = self.track((15, 50), (100, 50))
        positions = np.arange(240) * STEP
        centers = np.column_stack((positions, np.full_like(positions, 50)))
        colors = np.full((len(centers), len(OFFSETS), 3), 110, np.float32)
        present = np.ones(colors.shape[:2], bool)
        widths = np.zeros(len(centers))
        widths[10:67] = 5
        matrix = np.array([[.005, 0, -.5], [0, .005, -.25], [0, 0, 1]])
        profile = (positions, centers, colors, present, np.zeros(len(centers)), widths, widths > 0, [(10, 67)])
        point, reason, _ = terminal(matrix, track, profile, 66, -1, False, False)
        self.assertIsNotNone(point)
        self.assertEqual(reason, "clean_cutoff")
        profile[-1].append((140, 220))
        point, reason, _ = terminal(matrix, track, profile, 66, -1, False, False)
        self.assertIsNone(point)
        self.assertEqual(reason, "shaft_continues")

    def test_overlap_with_clear_exit_produces_corridor_instead_of_point(self):
        import numpy as np
        from shafts03 import CENTER, OFFSETS, STEP, inspect_track, occluded_contact

        track = self.track((30, 90), (99, 90))
        blocker = self.track((104, 55), (104, 115), width=7)
        positions = np.arange(120) * STEP
        centers = np.column_stack((positions, np.full_like(positions, 90)))
        # Profile indices are relative to the fit origin, as in complete_profile.
        progress = (centers - track.origin) @ track.axis
        colors = np.full((len(centers), len(OFFSETS), 3), 110, np.float32)
        colors[20:67, CENTER-2:CENTER+3, 0] = 50
        present = np.ones(colors.shape[:2], bool)
        widths = np.zeros(len(centers))
        widths[20:67] = 5
        profile = (progress, centers, colors, present, np.zeros(len(centers)), widths, widths > 0, [(20, 67)])
        matrix = np.array([[.005, 0, -.27], [0, .005, -.45], [0, 0, 1]])
        with patch("shafts03.complete_profile", return_value=profile), \
                patch("shafts03.tail_evidence", side_effect=[True, False]):
            entry, alternatives, evidence = inspect_track(None, matrix, track, False, [track, blocker])
        self.assertIsNone(entry)
        self.assertEqual(alternatives, [])
        self.assertEqual(evidence["entry_state"], "occluded")
        corners = evidence["occlusion"]["corners_work_px"]
        self.assertLess(min(p[0] for p in corners), 99)
        self.assertGreater(max(p[0] for p in corners), 108)
        self.assertIsNone(occluded_contact(track, profile, 66, -1, [track], True))
        self.assertEqual(occluded_contact(track, profile, 66, -1, [blocker], False)["reason"],
                         "overlap_without_direction")
        colors[73:] = colors[66, CENTER]
        self.assertEqual(occluded_contact(track, profile, 66, -1, [blocker], True),
                         {"reason": "no_clear_exit_from_overlap"})

    def test_hidden_corridor_serializes_without_entry_and_respects_calibration(self):
        import numpy as np
        from vision import image_plane_candidates

        image = np.zeros((200, 320, 3), np.uint8)
        matrix = np.array([[.01, 0, 0], [0, .01, -1], [0, 0, 1]])
        track = self.track((9, 100), (19, 100))
        evidence = {"entry_state": "occluded", "occlusion": {"reason": "bounded_shaft_overlap",
                    "corners_work_px": [[19, 99], [25, 99], [25, 101], [19, 101]]}}
        with patch("shafts03.detect_shafts", return_value=([(track, .8, None, [], evidence)], {})):
            for uncertainty, expected in ((.01, [8, 9]), (None, None)):
                calibration = {"scoring_eligible": True, "uncertainty_normalized": uncertainty}
                candidates, _ = image_plane_candidates(image, matrix, (320, 200), (320, 200), calibration, 6)
                candidate = candidates[0]
                self.assertIsNone(candidate["entry"])
                self.assertIsNone(candidate["predicted_score"])
                self.assertEqual(candidate["contact_interval"]["status"], "bounded")
                self.assertEqual(candidate["predicted_score_range"].get("possible_scores"), expected)

    def test_analyze_projects_only_hypotheses_and_keeps_count_diagnostic(self):
        import numpy as np
        from core import project, work_to_original
        from vision import analyze

        image = np.zeros((839, 1547, 3), np.uint8)
        matrix = np.array([[.003, .0001, -1.1], [.0002, .0035, -.8], [.00005, -.00018, 1]])
        track = self.track((306, 281), (450, 231))
        point = np.array([450., 231.])
        traces = [(track, .8, point, [], {"entry_state": "hypothesis"}),
                  (track, .6, None, [(point, "clean_cutoff")], {"entry_state": "ambiguous"})]
        diagnostics = {"scoring_eligible": True, "uncertainty_normalized": .03}
        frame = {"kind": "photo", "index": 0}
        with patch("calibration02.calibrate", side_effect=lambda *args: (matrix, dict(diagnostics))), \
                patch("shafts03.detect_shafts", return_value=(traces, {})) as detect:
            args = {"algorithm": "cam03", "assets": False, "selection": {"roi_original_px": [[5, 5], [500, 500]]}}
            result = analyze(image, frame, expected=0, **args)
            another = analyze(image, frame, expected=6, **args)
        first, second = result["candidates"]
        self.assertEqual(result["candidates"], another["candidates"])
        self.assertEqual(result["counts"]["extra_vs_expected"], 1)
        self.assertEqual(another["counts"]["missing_vs_expected"], 5)
        self.assertIsNone(first["shaft_ends"][0]["normalized"])
        self.assertIsNone(second["entry"])
        self.assertIsNone(second["predicted_score"])
        self.assertIsNotNone(first["predicted_score"])
        original, work = result["frame"]["original_size"], result["frame"]["work_size"]
        self.assertEqual(detect.call_args.args[0].shape[1::-1], tuple(work))
        self.assertEqual(first["entry"]["original_px"], work_to_original(point, original, work))
        self.assertEqual(first["entry"]["normalized"], project(matrix, point))
        np.testing.assert_allclose(project(result["calibration"]["original_to_normalized"], first["entry"]["original_px"]),
                                   first["entry"]["normalized"])

    def test_real_render_and_shared_calibration_rejection(self):
        import numpy as np
        from fixtures03 import render
        from vision import analyze

        frame = {"kind": "photo", "index": 0}
        blank, truth = render("no-target")
        self.assertFalse(truth["calibration_expected"])
        with patch("shafts03.detect_shafts") as detect:
            result = analyze(blank, frame, algorithm="cam03", assets=False)
            compare = analyze(blank, frame, algorithm="cam02", assets=False)
        detect.assert_not_called()
        self.assertEqual((result["status"], result["calibration"]), ("rejected", compare["calibration"]))
        first, truth = render("bare-off-center-resized")
        again, other_truth = render("bare-off-center-resized")
        np.testing.assert_array_equal(first, again)
        self.assertEqual(truth, other_truth)
        from core import project
        for arrow, entry in zip(DEV["bare-off-center-resized"][3], truth["verified_coordinates"]):
            np.testing.assert_allclose(project(truth["original_to_truth_normalized"], entry), arrow[0])

    def test_cam04_border_control_and_bare_shaft(self):
        from benchmark02 import axis_metrics
        from fixtures03 import render
        from vision import analyze

        frame = {"kind": "photo", "index": 0}
        for scene in ("paper-border-control", "bare-off-center-resized"):
            with self.subTest(scene=scene):
                image, truth = render(scene)
                result = analyze(image, frame, algorithm="cam04", assets=False)
                self.assertEqual(result["algorithm"], "cam04")
                self.assertEqual(result["calibration"]["status"], "calibrated")
                axes = axis_metrics(result["candidates"], truth["ground_truth"]["shaft_axes_original_px"], 12)
                self.assertEqual(axes["false_positives"], 0)
                if scene == "paper-border-control":
                    self.assertEqual(result["candidates"], [])
                    self.assertTrue(result["shaft_diagnostics"]["rejected_axes"])
                else:
                    self.assertGreaterEqual(axes["matches"], 1)
                    self.assertTrue(all(c["shaft_ends"][0]["normalized"] is None for c in result["candidates"]))
                    self.assertTrue(all(c["entry"] is None for c in result["candidates"]))


@unittest.skipUnless(HAVE_CV, "requires OpenCV, NumPy and Pillow")
class Cam05Contacts(unittest.TestCase):
    def test_refined_collar_axis_finds_last_break_and_records_ring(self):
        import cv2 as cv
        import numpy as np
        from vision import analyze

        image = np.full((300, 520, 3), (130, 180, 210), np.uint8)
        cv.line(image, (51, 160), (330, 160), (32, 40, 47), 10, cv.LINE_AA)
        cv.rectangle(image, (295, 148), (306, 172), (130, 180, 210), -1)
        cv.line(image, (371, 160), (447, 160), (26, 34, 41), 7, cv.LINE_AA)
        track = ShaftTests().track((51, 160), (339, 130), width=11)
        evidence = {"anchor_work_px": np.array([51., 160.]), "anchor_scale_work_px": 8.,
                    "direction_state": "tail_to_shaft", "tail_cues": [True, False],
                    "end_reasons": ["independent_tail_anchor", "weak_termination"],
                    "merge_reason": "tail_axis_fit", "fragment_count": 1}
        matrix = np.array([[.003, 0, -.77], [0, .003, -.48], [0, 0, 1.]])
        cal = {"status": "calibrated", "scoring_eligible": True, "uncertainty_normalized": .005}
        with patch("calibration02.calibrate", return_value=(matrix, cal)), \
                patch("shafts03.detect_arrow_objects", return_value=([(track, .8, None, [], evidence)], {})):
            result = analyze(image, {"kind": "photo", "index": 0}, algorithm="cam05", assets=False)
        candidate, = result["candidates"]
        details = candidate["shaft_diagnostics"]
        self.assertEqual(details["entry_reason"], "last_strip_break")
        # A round cap extends five pixels past the center of the drawn line.
        self.assertLess(np.linalg.norm(np.asarray(candidate["entry"]["original_px"]) - [335, 160]), 4)
        self.assertEqual(candidate["shaft_ends"][1]["original_px"], candidate["entry"]["original_px"])
        self.assertEqual(details["estimated_center_ring"], 8)
        self.assertEqual(details["estimated_score_at_point"], 8)
        self.assertGreater(details["contact_review"][0]["paired_sections"], 0)

    def test_frame_edge_and_blank_strip_do_not_give_a_hit(self):
        import cv2 as cv
        import numpy as np
        from cam05_strip import last_strip_break

        image = np.full((300, 520, 3), (130, 180, 210), np.uint8)
        for crosses_frame in (False, True):
            if crosses_frame:
                cv.line(image, (51, 160), (600, 160), (32, 40, 47), 10, cv.LINE_AA)
            self.assertIsNone(last_strip_break(cv.cvtColor(image, cv.COLOR_BGR2LAB), np.array([51., 160.]),
                                               np.array([1., 0.]), 310, 11))

    def test_native_terminal_vs_lower_contrast_decoy_and_measured_intersection(self):
        import cv2 as cv
        import numpy as np
        from shafts03 import native_contact_options

        image = np.full((300, 540, 3), (150, 178, 210), np.uint8)
        cv.line(image, (45, 154), (316, 154), (34, 39, 43), 6, cv.LINE_AA)
        cv.line(image, (348, 156), (389, 156), (39, 73, 118), 3, cv.LINE_AA)
        matrix = np.array([[.003, 0, -.8], [0, .003, -.46], [0, 0, 1]])
        origin, axis = np.array([45., 154.]), np.array([1., 0.])

        def review(rivals=()):
            return native_contact_options(cv.cvtColor(image, cv.COLOR_BGR2LAB), matrix, origin, 272,
                                          axis, 7, .8, rivals)

        candidates = [item for item in review() if item["verdict"] == "native_visible_end"]
        self.assertTrue(candidates)
        best = candidates[0]
        self.assertLess(np.linalg.norm(best["point"] - [316, 154]), 7.)
        self.assertLess(max(item["point"][0] for item in candidates), 330.)
        cv.line(image, (314, 106), (314, 208), (56, 76, 80), 9, cv.LINE_AA)
        options = review([(np.array([[314., 106.], [314., 208.]]), 5.)])
        self.assertTrue(any(item["verdict"] == "native_junction" for item in options))
        self.assertFalse(any(item["verdict"] == "native_visible_end" for item in options))
        # A crop may leave the shaft center inside while removing one flank.
        cropped = cv.cvtColor(image[148:], cv.COLOR_BGR2LAB)
        options = native_contact_options(cropped, matrix, np.array([45., 6.]), 272, axis, 7, .8, ())
        self.assertEqual(options, [])

    def test_original_resolution_and_count_do_not_change_cam04_axes(self):
        import cv2 as cv
        import numpy as np
        from vision import analyze

        image = np.full((720, 1600, 3), (118, 180, 214), np.uint8)
        cv.line(image, (400, 390), (850, 390), (27, 21, 22), 6, cv.LINE_AA)
        matrix = np.array([[.002, 0., -1.35], [0., .002, -.62], [0., 0., 1.]])
        track = ShaftTests().track((320, 312), (678, 312), width=5)
        evidence = {"tail_cues": [True, False], "direction_state": "tail_to_shaft",
                    "end_reasons": ["widened_tail", "weak_termination"], "fragment_count": 1,
                    "merge_reason": "single_fragment"}
        trace = (track, .8, None, [], evidence)
        frame = {"index": 0, "kind": "photo"}
        def cal(*_):
            return matrix, {"status": "calibrated", "scoring_eligible": True, "uncertainty_normalized": .01}

        with patch("calibration02.calibrate", side_effect=cal), \
                patch("shafts03.detect_arrow_objects", side_effect=lambda *_: ([trace], {})):
            base = analyze(image, frame, algorithm="cam04", assets=False)
            first = analyze(image, frame, expected=0, algorithm="cam05", assets=False)
            second = analyze(image, frame, expected=6, algorithm="cam05", assets=False)
            work = cv.resize(image, tuple(first["frame"]["work_size"]), interpolation=cv.INTER_AREA)
            degraded = analyze(work, frame, original_size=image.shape[1::-1], algorithm="cam05", assets=False)
        found = first["candidates"][0]
        self.assertEqual(first["candidates"], second["candidates"])
        self.assertEqual(found["shaft_ends"], base["candidates"][0]["shaft_ends"])
        self.assertEqual(found["shaft_ends"][1]["normalized"], None)
        self.assertIsNotNone(found["contact_localization"])
        self.assertLess(np.linalg.norm(np.asarray(found["entry"]["original_px"]) - [850, 390]), 7.)
        self.assertEqual(degraded["shaft_diagnostics"]["contact_pixel_source"], "working_only")
        self.assertIsNone(degraded["candidates"][0]["entry"])

    def test_independent_registration_rejects_rotated_or_reused_checks(self):
        from contact03 import registered_view

        to_plane = [[.01, 0, -2.0], [0, .01, -2.0], [0, 0, 1.]]
        marker = {"image_original_px": [[121, 121], [279, 121], [279, 279], [121, 279]],
                  "target_normalized": [[-.79, -.79], [.79, -.79], [.79, .79], [-.79, .79]]}
        targets = [[-.5, -.4], [.5, -.3], [.2, .5], [-.4, .4]]
        pixels = [[150, 160], [250, 170], [220, 250], [160, 240]]
        result = {"frame": {"index": 0, "id": "test", "kind": "photo", "original_size": [400, 400]},
                  "algorithm": "cam05", "calibration": {"status": "calibrated", "manual_marker": marker,
                                                         "original_to_normalized": to_plane}, "candidates": []}
        self.assertEqual(registered_view(result, "first", "a", pixels, targets, .003)["calibration_status"],
                         "registered")
        for checks in (pixels[::-1], marker["image_original_px"]):
            self.assertEqual(registered_view(result, "second", "b", checks, targets, .003)["calibration_status"],
                             "rejected")

    def test_view_groups_need_unique_appearance_and_compatible_bounds(self):
        from contact03 import reconcile_views

        def local(track, x, type_=0):
            chroma = [1., 0.] if type_ == 0 else [0., 1.] if type_ == 1 else None
            return {"track": track, "status": "unmatched", "tail_chroma": chroma,
                    "bounds_normalized": [[x-.026, -.018], [x+.026, .018]],
                    "bounds_original_px": [[5, 6], [7, 6], [7, 9], [5, 9]]}

        def view(name, *items, status="registered"):
            return {"view_id": name, "frame_id": name, "capture_sha256": name,
                    "calibration_status": status, "observations": list(items)}

        def reconcile(*views):
            return reconcile_views("synthetic-series", views, 6, synthetic=True)

        first = view("a", local(1, .111), local(2, -.41, 1), {"status": "unlocalized", "track": 3})
        second = view("b", local(5, .116), local(6, -.67, 1))
        third = view("c", local(3, .11))
        result = reconcile(first, second, third)
        self.assertEqual(len(result["contacts"]), 1)
        fused = result["contacts"][0]
        self.assertEqual(fused["predicted_score_range"]["possible_scores"], [9, 10])
        self.assertEqual([link["track"] for link in fused["observations"]], [1, 5, 3])
        self.assertNotIn("entry", fused)
        self.assertEqual(first["observations"][0]["status"], "unmatched")
        self.assertEqual(result["views"][1]["observations"][1]["status"], "unmatched")
        alternatives = view("d", local(4, .11), local(5, .13))
        rejected = reconcile(first, alternatives)
        self.assertEqual(rejected["contacts"], [])
        self.assertEqual(rejected["views"][0]["observations"][0]["status"], "ambiguous_identity")
        self.assertEqual(reconcile(first, view("e", local(4, .11, 2)))["contacts"], [])
        # Pairwise overlap along a chain cannot provide a common contact.
        self.assertEqual(reconcile(view("f", local(1, 0)), view("g", local(1, .04)),
                                   view("h", local(1, .08)))["contacts"], [])
        self.assertEqual(reconcile(first, view("z", status="rejected"))["status"],
                         "insufficient_registered_views")
        with self.assertRaisesRegex(ValueError, "distinct"):
            reconcile(first, view("distinct", local(10, .1)) | {"capture_sha256": "a"})


@unittest.skipUnless(HAVE_CV, "OpenCV is required")
class ContactScanTests(unittest.TestCase):
    def test_independent_views_add_an_occluded_contact_and_keep_identity(self):
        import cv2 as cv
        import numpy as np

        from benchmark02 import contact_metrics
        from contact03 import ContactScan
        from fixtures03 import render
        from vision import analyze

        scan = ContactScan("synthetic-session", 6, True)

        def capture(image, index):
            return analyze(image, {"index": index, "kind": "photo"}, assets=False,
                           synthetic=True, algorithm="cam09", scan_session=scan)

        first_image, truth = render("pair-oblique", "cam09")
        first = capture(first_image, 0)
        self.assertEqual(truth["verified_coordinates"][0], None)
        self.assertEqual(first["scan"]["counts"], {"new": 1, "stable": 0, "provisional": 1, "ambiguous": 0})

        # A transformed copy changes image coordinates without revealing another approach.
        mapping = np.array([[.97, -.062, 38.], [.062, .97, -21.], [0, 0, 1.]])
        warped = cv.warpPerspective(first_image, mapping, first_image.shape[1::-1])
        warped_result = capture(warped, 1)["scan"]
        self.assertEqual(warped_result["registration_status"], "registered")
        self.assertEqual(warped_result["counts"]["stable"], 0)
        self.assertEqual(len(warped_result["contacts"]), 1)

        opposite, truth = render("pair-opposite", "cam09")
        result = capture(opposite, 2)
        self.assertEqual(contact_metrics(result["candidates"], truth["verified_coordinates"], 12, True),
                         {"matches": 2, "missed_visible": 0, "false_positives": 0})
        self.assertEqual(result["scan"]["counts"], {"new": 1, "stable": 1, "provisional": 1, "ambiguous": 0})
        stable, provisional = result["scan"]["contacts"]
        self.assertIsNotNone(stable["diverse_pair"])
        self.assertIn(truth["verified_scores"][1], stable["predicted_score_range"]["possible_scores"])
        self.assertEqual(provisional["predicted_score_range"]["status"], "unknown")
        self.assertEqual(capture(opposite, 3)["scan"]["registration_status"], "duplicate_frame")
        foreign, _ = render("false-alignment", "cam05")
        rejected = capture(foreign, 4)
        self.assertNotIn(rejected["scan"]["registration_status"], ("registered", "reference"))
        self.assertEqual(rejected["candidates"], [])
        self.assertEqual(len(rejected["scan"]["contacts"]), 2)

    def test_one_to_one_assignment_preserves_dense_tracks_and_withholds_ties(self):
        from contact03 import scan_associations

        def at(x):
            return {"position_normalized": [x, 0],
                    "bounds_normalized": [[x-.027, -.027], [x+.027, .027]]}

        tracks = [at(.12), at(.15)]
        self.assertEqual(scan_associations([at(.153), at(.123)], tracks), [[1], [0]])
        self.assertEqual(scan_associations([at(.135)], tracks), [[0, 1]])
        self.assertEqual(scan_associations([at(.4)], tracks), [[None]])
        self.assertEqual(scan_associations([at(.12), at(.121)], tracks[:1]), [[0, None], [0, None]])


@unittest.skipUnless(HAVE_CV, "OpenCV is required")
class Cam10LineTests(unittest.TestCase):
    def registered(self, fixtures):
        import cv2 as cv
        import numpy as np

        from contact03 import registered_view
        from fixtures03 import CHECK_LANDMARKS

        views = []
        for index, fixture in enumerate(fixtures):
            marker = fixture["marker"]
            matrix = cv.getPerspectiveTransform(np.float32(marker["image_original_px"]),
                                                np.float32(marker["target_normalized"]))
            # Reverse alternating observation lists so an index cannot match identity.
            segments = fixture["segments"][::(-1 if index % 2 else 1)]
            frame = {"id": str(index), "kind": "photo", "index": 0, "original_size": fixture["size"]}
            result = {
                "algorithm": "cam10", "frame": frame,
                "calibration": {"status": "calibrated", "manual_marker": marker, "original_to_normalized": matrix.tolist()},
                "candidates": [{"status": "shaft_only", "shaft_ends": [{"original_px": p.tolist()} for p in segment],
                                "shaft_diagnostics": {"fit_error_original_px": .65}} for segment in segments],
            }
            views.append(registered_view(result, str(index), f"capture-{index}", fixture["check_image_original_px"],
                                         CHECK_LANDMARKS, .002))
        return views

    def reconcile(self, fixtures):
        from contact03 import reconcile_views

        return reconcile_views("line-fixture", self.registered(fixtures), 6, True, "cam10", independent_viewpoints=True)

    def test_crossing_projections_and_hidden_tips_with_calibration_noise(self):
        from itertools import chain

        import cv2 as cv
        import numpy as np

        from fixtures03 import project_line_fixture

        truth = (((-.21, -.16), (.3015, -.0327, 1.13)), ((.05, -.10), (-.1499, -.2890, 1.22)))
        fixtures = project_line_fixture(truth, measurement_noise_px=.35, marker_noise_px=.55)
        a, b = fixtures[2]["segments"]
        intersection = np.linalg.solve(np.column_stack((a[1] - a[0], b[0] - b[1])), b[0] - a[0])
        self.assertTrue(((0 < intersection) & (intersection < 1)).all())
        report = self.reconcile(fixtures)
        self.assertEqual(report["status"], "triangulated_regions")
        self.assertEqual(len(report["contacts"]), 2)
        supports = list(chain.from_iterable(c["observations"] for c in report["contacts"]))
        self.assertEqual(len({(v["view_id"], v["track"]) for v in supports}), len(supports))
        expected = sorted(point for point, _ in truth)
        for contact, point in zip(sorted(report["contacts"], key=lambda c: c["position_normalized"]), expected):
            self.assertEqual(len(contact["observations"]), 4)
            self.assertLess(np.linalg.norm(np.subtract(contact["position_normalized"], point)) * 200, 1.)
            self.assertGreaterEqual(cv.pointPolygonTest(np.float32(contact["bounds_normalized"]), point, False), 0)

    def test_close_matching_and_two_view_statuses(self):
        from fixtures03 import LINE_CAMERAS, LINE_CONTACTS, project_line_fixture

        close = (((.15, -.13), (.36, .29, 1.15)), ((.24, -.09), (-.21, .22, 1.2)))
        report = self.reconcile(project_line_fixture(close, measurement_noise_px=.35, marker_noise_px=.55))
        self.assertEqual(report["status"], "ambiguous_line_association")
        self.assertEqual(report["line_geometry"]["ambiguous_assignments"], 2)
        self.assertEqual(report["contacts"], [])
        crowded = self.reconcile(project_line_fixture(cameras=LINE_CAMERAS[:2]))
        self.assertEqual(crowded["status"], "ambiguous_two_view_association")
        self.assertEqual(crowded["contacts"], [])
        single = self.reconcile(project_line_fixture(LINE_CONTACTS[:1], LINE_CAMERAS[:2]))
        self.assertEqual(single["status"], "provisional_two_view_geometry")
        self.assertEqual(single["contacts"][0]["predicted_score_range"]["status"], "unknown")

    def test_near_parallel_copy_mismatch_and_registration_failure(self):
        import numpy as np

        from contact03 import reconcile_views
        from core import project
        from fixtures03 import LINE_CAMERAS, LINE_CONTACTS, project_line_fixture

        single = LINE_CONTACTS[:1]
        parallel = (LINE_CAMERAS[0], (2.22, -.74, 4.))
        self.assertEqual(self.reconcile(project_line_fixture(single, parallel))["contacts"], [])
        first = project_line_fixture(single, LINE_CAMERAS[:1])[0]
        warp = np.array([[.97, -.062, 38.], [.062, .97, -21.], [0., 0., 1.]])
        warped = first | {
            "marker": first["marker"] | {
                "image_original_px": [project(warp, p) for p in first["marker"]["image_original_px"]]},
            "check_image_original_px": [project(warp, p) for p in first["check_image_original_px"]],
            "segments": [np.array([project(warp, p) for p in segment]) for segment in first["segments"]],
        }
        views = self.registered([first, warped])
        with self.assertRaisesRegex(ValueError, "independent camera viewpoints"):
            reconcile_views("fixture", views, 6, True, "cam10")
        self.assertEqual(self.reconcile([first, warped])["line_geometry"]["compatible_pair_count"], 0)
        duplicate = [views[0], views[1] | {"capture_sha256": views[0]["capture_sha256"]}]
        with self.assertRaisesRegex(ValueError, "distinct decoded images"):
            reconcile_views("fixture", duplicate, 6, True, "cam10", independent_viewpoints=True)
        different = project_line_fixture((((.83, .24), (.22, .38, 1.15)),), LINE_CAMERAS[2:3])[0]
        mismatched = [*project_line_fixture(single, LINE_CAMERAS[:2]), different]
        self.assertEqual(self.reconcile(mismatched)["status"], "no_supported_line_intersections")
        bad = project_line_fixture(single, LINE_CAMERAS[:3], marker_noise_px=45.)
        self.assertEqual(self.reconcile(bad)["status"], "insufficient_registered_views")

    def test_raster_cli_recovers_two_contacts_without_reading_truth(self):
        import numpy as np

        from cam01 import reconcile_manifest
        from fixtures03 import LINE_CONTACTS, generate_line_views

        with tempfile.TemporaryDirectory(dir=HERE) as directory:
            path = generate_line_views(Path(directory))
            report = reconcile_manifest(path, "cam10")
        self.assertEqual(report["status"], "triangulated_regions")
        self.assertEqual(len(report["contacts"]), len(LINE_CONTACTS))
        positions = sorted(contact["position_normalized"] for contact in report["contacts"])
        for got, (expected, _) in zip(positions, LINE_CONTACTS):
            self.assertLess(np.linalg.norm(np.subtract(got, expected)) * 200, 1.)


if __name__ == "__main__":
    unittest.main()
