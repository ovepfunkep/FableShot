import base64
import contextlib
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Event, Thread
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

from benchmark02 import DEV
from core import score

HERE = Path(__file__).resolve().parent
HAVE_CV = all(importlib.util.find_spec(name) is not None for name in ("cv2", "numpy", "PIL"))


class FixtureContractTests(unittest.TestCase):
    def test_cli_help_exposes_existing_and_new_entry_points(self):
        run = subprocess.run([sys.executable, "-B", str(HERE / "cam01.py"), "--help"],
                             capture_output=True, text=True, timeout=15, check=True)
        for command in ("analyze", "serve", "fixtures", "benchmark", "compare"):
            self.assertIn(command, run.stdout)

    def test_group_disjointness_and_fresh_fixture_directory(self):
        from benchmark02 import HELD_OUT, write_new_file

        for key in (0, 1):
            self.assertFalse({row[key] for row in DEV} & {row[key] for row in HELD_OUT})
        with tempfile.TemporaryDirectory(dir=HERE) as directory:
            path = Path(directory) / "existing.png"
            write_new_file(path, b"user data")
            with self.assertRaises(FileExistsError):
                write_new_file(path, b"fixture")
            self.assertEqual(path.read_bytes(), b"user data")

    def test_scoring_boundaries_including_exact_line_cut(self):
        for ring in range(1, 11):
            boundary = ring / 10 + 6 / 400
            with self.subTest(ring=ring):
                self.assertEqual(score([0, boundary], 6, 0)["points"], 11-ring)
                self.assertEqual(score([0, boundary + .00001], 6, 0)["points"], 10-ring)


@unittest.skipUnless(HAVE_CV, "requires OpenCV, NumPy and Pillow")
class Vision02Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from benchmark02 import render
        cls.frames = {case[0]: render(case) for case in DEV}

    def analyze(self, name, **options):
        from vision import analyze
        image, _ = self.frames[name]
        return analyze(image, {"kind": "photo", "index": 0}, synthetic=True, assets=False,
                       algorithm="cam02", **options)

    def assert_geometry(self, name, result):
        from benchmark02 import radial_error
        cal = result["calibration"]
        self.assertEqual(cal["status"], "calibrated", cal.get("reason"))
        self.assertLess(radial_error(cal, self.frames[name][1]["original_to_truth_normalized"]), .045)
        return cal

    def test_crop_and_partial_neighbor_and_center_damage(self):
        for name in ("crop-top-right", "crop-neighbor-tear"):
            with self.subTest(case=name):
                cal = self.assert_geometry(name, self.analyze(name))
                model = cal["diagnostics"]["hypotheses"][0]
                self.assertGreaterEqual(model["supported_boundaries"], 3)
                self.assertGreaterEqual(model["supported_sectors"], 14)
                self.assertTrue(any(x > 799 or y < 0 for x, y in cal["outline_original_px"]))
                self.assertTrue(all(0 <= x < 800 and 0 <= y < 600 for ring in model["rings"]
                                    for x, y in ring["points_original_px"]))

    def test_clean_and_mild_projective_blur(self):
        for name in ("clean", "perspective"):
            with self.subTest(case=name):
                self.assert_geometry(name, self.analyze(name))

    def test_outer_color_boundaries_survive_complete_loss_of_yellow(self):
        import cv2 as cv
        from vision import analyze

        name = "crop-top-right"
        image = self.frames[name][0].copy()
        x, y, radius = next(case[3] for case in DEV if case[0] == name)
        cv.circle(image, (x, y), round(radius * .25), (132, 145, 149), -1, cv.LINE_AA)
        result = analyze(image, {"kind": "photo", "index": 0}, synthetic=True, assets=False, algorithm="cam02")
        calibration = self.assert_geometry(name, result)
        self.assertEqual(calibration["observed_color_boundary_radii"], [.4, .6, .8])

    def test_ambiguity_and_roi_on_same_original_frame(self):
        both = self.analyze("two-faces")
        self.assertEqual(both["calibration"]["reason"], "multiple_supported_targets")
        roi = {"roi_original_px": [[31, 99], [365, 470]]}
        selected = self.analyze("two-faces", selection=roi)
        cal = self.assert_geometry("two-faces", selected)
        self.assertEqual(cal["diagnostics"]["selection"], roi)
        self.assertEqual(both["frame"], selected["frame"])
        self.assertGreaterEqual(len(both["calibration"]["diagnostics"]["hypotheses"]), 2)

    def test_four_known_points_remain_available_on_clipped_face(self):
        x, y, radius = next(case[3] for case in DEV if case[0] == "crop-top-right")
        target = [[-.6, -.55], [.6, -.55], [.6, .6], [-.6, .6]]
        marker = {"target_normalized": target, "coplanar_verified": True,
                  "image_original_px": [[x + radius*u, y + radius*v] for u, v in target]}
        result = self.analyze("crop-top-right", marker=marker)
        cal = self.assert_geometry("crop-top-right", result)
        self.assertEqual(cal["method"], "four_coplanar_correspondences")
        self.assertEqual(self.analyze("crop-top-right", marker={})["calibration"]["reason"],
                         "invalid_manual_correspondences")

    def test_reject_blank_fragment_and_steep_face_and_withhold_scores(self):
        for name in ("blank", "fragment", "steep"):
            with self.subTest(case=name):
                result = self.analyze(name)
                self.assertEqual(result["status"], "rejected")
                self.assertEqual(result["candidates"], [])

    def test_old_holes_zero_and_count_is_comparison_only(self):
        result = self.analyze("empty-holes", expected=0)
        self.assert_geometry("empty-holes", result)
        self.assertEqual(result["counts"]["entry_hypotheses"], 0)
        unchanged = self.analyze("overlap")["candidates"]
        for n in (0, 2, 4, 6):
            with self.subTest(expected=n):
                outcome = self.analyze("overlap", expected=n)
                self.assert_geometry("overlap", outcome)
                self.assertEqual(outcome["candidates"], unchanged)
                self.assertEqual(outcome["counts"]["missing_vs_expected"],
                                 max(0, n-outcome["counts"]["entry_hypotheses"]))

    def test_fletching_and_endpoint_needs_terminal_evidence(self):
        import numpy as np
        from shafts02 import endpoint, represents_same_trace

        widths = np.zeros(105)
        colors = np.zeros((105, 3))
        valid = np.ones(105, dtype=bool)
        widths[15:80] = 5
        self.assertIsNone(endpoint(widths, colors, valid, 15, 79))
        for chroma in ([0, 0], [42, -31], [-29, 42]):
            widths[15:22] = 12
            colors[15:22, 1:] = chroma
            self.assertEqual(endpoint(widths, colors, valid, 15, 79), 79)
        widths[83] = 5  # Other evidence beyond the narrow apparent terminus.
        self.assertIsNone(endpoint(widths, colors, valid, 15, 79))
        a = (1, np.array([0, 0]), np.array([90, 0]), np.array([1., 0]), np.array([90, 0]), .8, 5)
        duplicate = (1, np.array([0, 2]), np.array([90, 2]), np.array([1., 0]), None, .8, 5)
        separated = (1, np.array([0, 9]), np.array([90, 9]), np.array([1., 0]), None, .8, 5)
        crossing = (1, np.array([0, 9]), np.array([90, 0]), np.array([.995, -.10]), np.array([90, 0]), .8, 5)
        self.assertTrue(represents_same_trace(a, duplicate))
        self.assertFalse(represents_same_trace(a, separated))
        self.assertFalse(represents_same_trace(a, crossing))

    def test_bare_trace_is_detected_without_inventing_an_entry(self):
        import cv2 as cv
        import numpy as np
        from shafts02 import detect_shafts

        image = np.full((512, 512, 3), 225, dtype=np.uint8)
        cv.line(image, (145, 247), (330, 247), (35, 38, 40), 5, cv.LINE_AA)
        traces = detect_shafts(image, np.ones(image.shape[:2], dtype=np.uint8))
        line = [trace for trace in traces if abs((trace[1][1] + trace[2][1]) / 2 - 247) < 4 and
                abs(trace[1][0] - trace[2][0]) > 120]
        self.assertTrue(line, "The isolated two-sided contrast trace should remain visible")
        self.assertTrue(all(trace[4] is None for trace in traces))

    def test_conflicting_entries_stay_as_a_single_unscored_observation(self):
        import numpy as np

        start, stop, axis = np.array([146., 247]), np.array([330., 247]), np.array([1., 0.])
        first = (.93, start, stop, axis, start, .91, 5.)
        alternative = (.91, start + [0, 1], stop + [0, 1], axis, stop, .90, 5.)
        with patch("shafts02.line_proposals", return_value=[first, alternative]):
            result = self.analyze("clean", expected=2)
        self.assertEqual(result["counts"]["shaft_candidates"], 1)
        self.assertEqual(result["counts"]["entry_hypotheses"], 0)
        self.assertEqual(result["candidates"][0]["status"], "shaft_only")
        self.assertIsNone(result["candidates"][0]["entry"])
        self.assertIsNone(result["candidates"][0]["predicted_score"])

    def test_bad_roi_and_version_input(self):
        for roi in ({"roi_original_px": [[8, 9], [0, 2]]}, {"roi_original_px": [[0, 0], [800, 600]]},
                    {"roi_original_px": [[0, 0], [20, float("nan")]]}, [],
                    {"roi_original_px": [[True, 0], [20, 20]]}, {"other": 1}):
            with self.subTest(roi=roi), self.assertRaises(ValueError):
                self.analyze("clean", selection=roi)
        from vision import analyze
        image, _ = self.frames["clean"]
        with self.assertRaisesRegex(ValueError, "Unknown algorithm"):
            analyze(image, {"index": 0}, algorithm="unknown")

    def test_cli_analyze_default_and_cam01_baseline_exports(self):
        import cv2 as cv

        with tempfile.TemporaryDirectory(dir=HERE) as directory:
            path = Path(directory) / "crop.png"
            ok, png = cv.imencode(".png", self.frames["crop-top-right"][0])
            self.assertTrue(ok)
            path.write_bytes(png.tobytes())
            command = [sys.executable, "-B", str(HERE / "cam01.py"), "analyze", str(path),
                       "--synthetic", "--expected", "0"]
            overlay = path.with_name("overlay.png")
            for arguments, algorithm, calibration in ((["--overlay-out", str(overlay)], "cam02", "calibrated"),
                                                       (["--algorithm", "cam01"], "cam01", "rejected")):
                run = subprocess.run(command + arguments, capture_output=True, timeout=30, check=True)
                result = json.loads(run.stdout)
                self.assertEqual((result["schema_version"], result["algorithm"], result["data_kind"]),
                                 (1, algorithm, "synthetic"))
                self.assertEqual(result["calibration"]["status"], calibration)
            self.assertTrue(overlay.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))

    def test_compare_on_same_hashed_dev_images_and_reject_mismatch(self):
        import hashlib
        import cv2 as cv
        from benchmark02 import compare

        with tempfile.TemporaryDirectory(dir=HERE) as directory:
            base = Path(directory)
            rows = []
            for name in ("crop-top-right", "blank"):
                image, row = self.frames[name]
                data = cv.imencode(".png", image)[1].tobytes()
                (base / row["media_path"]).write_bytes(data)
                rows.append(row | {"media_sha256": hashlib.sha256(data).hexdigest()})
            path = base / "manifest.json"
            path.write_text(json.dumps({"schema_version": 1, "samples": rows}), encoding="utf-8")
            run = subprocess.run([sys.executable, "-B", str(HERE / "cam01.py"), "compare", str(path),
                                  "--split", "dev"], capture_output=True, timeout=30, check=True)
            report = json.loads(run.stdout)
            self.assertEqual(set(report["metrics"]), {"cam01", "cam02"})
            a, b = [report["metrics"][algorithm]["calibration"] for algorithm in ("cam01", "cam02")]
            self.assertEqual((a["accepted"], b["accepted"], b["valid_geometry"], b["false_accepts"]), (0, 1, 1, 0))
            (base / rows[0]["media_path"]).write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "Media hash differs"):
                compare(path, "dev")

    def test_loopback_handler_and_same_frame_recalibration(self):
        import cv2 as cv
        import numpy as np
        from cam01 import serve
        from vision import PHOTO_BYTES

        ready = Event()
        servers = []

        def capture(address, handler):
            self.assertEqual(address, ("127.0.0.1", 0))
            server = ThreadingHTTPServer(address, handler)
            servers.append(server)
            ready.set()
            return server

        with patch("cam01.ThreadingHTTPServer", capture), contextlib.redirect_stdout(io.StringIO()):
            thread = Thread(target=serve, args=(0, HERE), daemon=True)
            thread.start()
            self.assertTrue(ready.wait(5))
            host = f"127.0.0.1:{servers[0].server_port}"

            def request(method, path, body=None, headers=None):
                connection = HTTPConnection(host, timeout=20)
                try:
                    connection.request(method, path, body=body, headers=headers or {})
                    response = connection.getresponse()
                    return response.status, response.read()
                finally:
                    connection.close()

            def post(image, options=None, route="analyze", override=None):
                headers = {"Origin": f"http://{host}", "Content-Type": "application/octet-stream"}
                headers.update(override or {})
                query = urlencode({"options": json.dumps(options or {})})
                return request("POST", f"/api/{route}?{query}", image, headers)

            try:
                code, html = request("GET", "/")
                self.assertEqual(code, 200)
                self.assertIn(b'id="select-roi"', html)
                self.assertEqual(request("GET", "/lab.js", headers={"Host": "invalid.local"})[0], 403)
                self.assertEqual(post(b"bad", override={"Origin": "http://invalid.local"})[0], 403)
                self.assertEqual(post(b"bad", override={"Content-Length": str(PHOTO_BYTES+1)})[0], 400)
                self.assertEqual(post(b"bad")[0], 400)
                original = cv.resize(self.frames["two-faces"][0], (1600, 1200))
                image = cv.imencode(".png", original)[1].tobytes()
                status, payload = post(image, {"algorithm": "cam02", "synthetic": True})
                self.assertEqual(status, 200)
                initial = json.loads(payload)
                frame = initial["frame"]
                self.assertEqual(initial["calibration"]["reason"], "multiple_supported_targets")
                self.assertEqual((frame["original_size"], frame["work_size"]), ([1600, 1200], [1280, 960]))
                work = base64.b64decode(initial["assets"]["frame_png"].partition(",")[2])
                options = {"algorithm": "cam02", "frame_id": frame["id"], "original_size": frame["original_size"],
                           "work_sha256": frame["work_sha256"],
                           "selection": {"roi_original_px": [[62, 198], [730, 940]]}}
                status, payload = post(work, options, "recalibrate")
                self.assertEqual(status, 200)
                result = json.loads(payload)
                self.assertEqual(result["frame"]["id"], frame["id"])
                self.assertEqual(result["frame"]["work_sha256"], frame["work_sha256"])
                self.assertEqual(result["calibration"]["status"], "calibrated")
                self.assertEqual(result["calibration"]["diagnostics"]["selection"], options["selection"])
                self.assertEqual(post(work, options | {"original_size": [98765, 98765]}, "recalibrate")[0], 400)
                altered = cv.imdecode(np.frombuffer(work, np.uint8), cv.IMREAD_COLOR)
                altered[0, 0, 0] ^= 1
                altered_png = cv.imencode(".png", altered)[1].tobytes()
                self.assertEqual(post(altered_png, options, "recalibrate")[0], 400)
            finally:
                servers[0].shutdown()
                thread.join(5)


@unittest.skipUnless(HAVE_CV, "requires OpenCV and NumPy for independent camera projections")
class StaticMultiviewTests(unittest.TestCase):
    cameras = [(-1.6, .05, 4), (.05, 1.65, 3.8), (1.6, -.35, 4.2), (-.2, -1.6, 4),
               (-1.3, .9, 4.1), (1.35, .9, 4)]
    # Each stationary shaft passes through (x,y,0) with world-space direction (dx,dy,1).
    scene = [((-.31, -.21), (.24, .12)), ((.23, .3), (-.19, -.22)), ((.33, -.23), (-.21, .14)),
             ((-.37, .27), (.18, -.21)), ((.03, .05), (-.25, .17)), ((.11, -.18), (.23, .13))]

    def frame(self, i, scene=None, *, labelled=True, contacts=(), visible=None, camera=None, noise=0.,
              unknown_pose=False, zoom=1., timestamp=None):
        import cv2
        import numpy as np

        scene = self.scene if scene is None else scene
        camera = self.cameras[i % len(self.cameras)] if camera is None else camera
        center = np.array(camera)
        forward = -center / np.linalg.norm(center)
        right = np.cross(forward, [0, 1., 0])
        right /= np.linalg.norm(right)
        down = np.cross(forward, right)
        rotation = np.stack([right, down, forward])
        rng = np.random.default_rng(641+i)

        def image_point(p):
            x, y, z = rotation @ (np.array(p)-center)
            return (np.array([400., 300.]) + np.array([715., 690.])*zoom*[x/z, y/z]
                    + rng.normal(0., noise, 2)).tolist()

        corners = np.float32([[-1,-1], [1,-1], [1,1], [-1,1]])
        pixels = np.float32([image_point([*xy, 0]) for xy in corners])
        image_to_paper = cv2.getPerspectiveTransform(pixels, corners).tolist()
        candidates = []
        for j in reversed(range(len(scene))) if i % 2 else range(len(scene)):
            if visible is not None and j not in visible:
                continue
            (x,y), (dx,dy) = scene[j]
            # Only the middle of a shaft is visible, separated from its paper entry.
            axis = [image_point([x+t*dx, y+t*dy, t]) for t in (.23, 1.10)]
            candidates.append({"id": f"det-{len(candidates)}", "axisImage": axis, "axisSigmaPx": max(.25, noise),
                               "appearanceId": f"color-{j}" if labelled else None,
                               "contactImage": image_point([x,y,0]) if j in contacts else None, "contactSigmaPx": .5})
        return {"frameId": f"f{i}", "contentId": f"pixels-{i}", "sessionId": "s", "targetId": "paper-left",
                "registrationVersion": "marker-v1", "timestamp": i*120 if timestamp is None else timestamp,
                "viewpoint": None if unknown_pose else list(camera),
                "image": {"width": 800, "height": 600, "pixelToPaper": image_to_paper},
                "calibration": {"uncertaintyNormalized": .0012}, "candidates": candidates}

    def session(self, **kw):
        from core import MultiviewSession
        return MultiviewSession("s", "paper-left", "marker-v1", **kw)

    def test_registered_shaft_intersection_with_noise_and_variable_counts(self):
        from math import dist

        for count in (1, 2, 4, 5, 6):
            with self.subTest(count=count):
                scene = self.scene[:count]
                session = self.session(expected_count=3)
                for i in range(4):
                    summary = session.observe(self.frame(i, scene, noise=.13))
                self.assertEqual(len(summary["tracks"]), count)
                self.assertFalse(summary["autoReady"])
                self.assertFalse(summary["unresolved"])
                for row, (truth, _) in zip(summary["tracks"], scene):
                    self.assertEqual(row["status"], "stable", row)
                    self.assertGreaterEqual(row["independentViews"], 3)
                    self.assertLess(dist(row["pointNormalized"], truth), .009)
                    self.assertLessEqual(dist(row["pointNormalized"], truth), row["uncertaintyNormalized"])

    def test_anonymous_crossings_stay_pending_until_independent_third_view(self):
        from math import dist

        session = self.session()
        for i in range(2):
            two = session.observe(self.frame(i, self.scene[:2], labelled=False))
        self.assertEqual(len(two["unresolved"]), 2)
        self.assertTrue(all(row["pointNormalized"] is None for row in two["tracks"]))
        three = session.observe(self.frame(2, self.scene[:2], labelled=False))
        self.assertFalse(three["unresolved"], three)
        self.assertEqual(len(three["tracks"]), 2)
        for row, (truth, _) in zip(three["tracks"], self.scene):
            self.assertEqual(row["status"], "stable")
            self.assertLess(dist(row["pointNormalized"], truth), .002)

    def test_close_distinct_contacts_never_merge_and_disappearance_preserves_identity(self):
        from math import dist

        scene = [((.18,.23), (.02,-.25)), ((.185,.235), (-.21,.19))]
        session = self.session(expected_count=2, developer_auto_ready=True)
        for i, visible in enumerate(({0,1},{1},{0,1},{0,1})):
            s = session.observe(self.frame(i, scene, visible=visible, contacts=visible))
        self.assertEqual(len(s["tracks"]), 2)
        self.assertEqual([len(t["observations"]) for t in s["tracks"]], [3,4])
        for t, (truth, _) in zip(s["tracks"], scene):
            self.assertLess(dist(t["pointNormalized"], truth), .003)
        missing = session.observe(self.frame(4, scene, visible={1}))
        self.assertFalse(missing["autoReady"])

    def test_one_camera_zoom_unknown_pose_and_parallel_axes_do_not_triangulate(self):
        for camera, unknown in ((self.cameras[0], False), (None, True)):
            with self.subTest(camera=camera):
                session = self.session()
                for i in range(4):
                    s = session.observe(self.frame(i, self.scene[:1], camera=camera, unknown_pose=unknown,
                                                   zoom=1 + .04*i))
                self.assertIsNone(s["tracks"][0]["pointNormalized"])
        session = self.session()
        scene = [((0., 0.), (0., 0.))]
        for i, x in enumerate((-1.4,-.9,.9,1.4)):
            s = session.observe(self.frame(i, scene, camera=(x,.002,4)))
        self.assertIsNone(s["tracks"][0]["pointNormalized"])
        self.assertIsNone(s["tracks"][0]["scoreRange"])

    def test_skipped_duplicate_capture_identity_pending_and_manual_review(self):
        session = self.session(expected_count=1, developer_auto_ready=True)
        first = self.frame(0, self.scene[:1])
        original = session.observe(first)
        self.assertFalse(original["autoReady"])
        for key, value in (("targetId","right"), ("sessionId","new-end"), ("registrationVersion","rotate")):
            res = session.observe(self.frame(1, self.scene[:1]) | {key: value})
            self.assertTrue(res["lastFrameStatus"].startswith("mismatched"))
            self.assertEqual(res["tracks"], original["tracks"])
        duplicate = session.observe(self.frame(1, self.scene[:1]) | {"contentId": first["contentId"]})
        self.assertEqual(duplicate["lastFrameStatus"], "duplicate")
        stale = session.observe(self.frame(2, self.scene[:1], timestamp=0))
        self.assertEqual(stale["lastFrameStatus"], "stale")
        self.assertEqual(stale["acceptedFrames"], 1)
        # A strip break and an uncertain extent do not become a direct contact.
        bad = self.frame(3, self.scene[:1])
        bad["candidates"][0].update(ambiguousAxis=True, pointHypothesisNormalized=[0,0], occlusion="crossing")
        unresolved = session.observe(bad)
        self.assertTrue(unresolved["unresolved"])
        self.assertIsNone(unresolved["tracks"][0]["pointNormalized"])
        self.assertFalse(unresolved["autoReady"])
        done = session.finish()
        self.assertTrue(done["manualReviewRequired"])
        self.assertEqual(done["status"], "review")
        self.assertEqual(session.finish(), done)
        self.assertEqual(session.observe(self.frame(4))["acceptedFrames"], 2)

    def test_conditioning_registration_noise_outlier_and_history_bound(self):
        from math import dist

        session = self.session()
        scene = self.scene[:1]
        for i in range(4):
            s = session.observe(self.frame(i, scene, noise=.1))
        outlier = self.frame(4, [((.52, -.65), (.18, .24))])
        dirty = session.observe(outlier)["tracks"][0]
        self.assertLess(dist(dirty["pointNormalized"], scene[0][0]), .01)
        self.assertEqual(dirty["status"], "conflict")
        self.assertIsNone(dirty["scoreRange"])
        for i in range(5, 17):
            s = session.observe(self.frame(i, scene))
        self.assertLess(s["historySize"], s["acceptedFrames"])
        self.assertLessEqual(len(s["tracks"][0]["observations"]), s["historySize"])
        self.assertEqual(s["tracks"][0]["status"], "stable")
        poor = self.session()
        for i in range(3):
            frame = self.frame(i, scene)
            frame["calibration"]["uncertaintyNormalized"] = .15
            s = poor.observe(frame)
        self.assertIsNone(s["tracks"][0]["pointNormalized"])

    def test_direct_or_bounded_evidence_and_opt_in_readiness(self):
        for enabled in (False, True):
            session = self.session(expected_count=1, developer_auto_ready=enabled)
            scene = [((.24, 0.), (.21,.12))]
            for i in range(4):
                s = session.observe(self.frame(i, scene, contacts={0}))
                if i < 2:
                    self.assertFalse(s["autoReady"])
            self.assertEqual(s["autoReady"], enabled, s)
            self.assertEqual(s["tracks"][0]["scoreRange"], [8,8])
            self.assertTrue(s["manualReviewRequired"])
        session = self.session()
        frame = self.frame(0, self.scene[:1], unknown_pose=True)
        frame["candidates"][0].update(axisImage=None, regionNormalized=[.1,.2,.3,.4], pointHypothesisNormalized=[.2,.3])
        row = session.observe(frame)["tracks"][0]
        self.assertEqual(row["regionNormalized"], [.1,.2,.3,.4])
        self.assertIsNone(row["pointNormalized"])


if __name__ == "__main__":
    unittest.main()
