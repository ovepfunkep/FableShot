"""FableShot command line and loopback-only browser lab."""

import argparse
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
from threading import Condition, Lock, Thread
from time import perf_counter
from urllib.parse import parse_qs, urlsplit


from core import (ALGORITHMS, ARC_ALGORITHMS, IMAGE_PLANE_ALGORITHMS, LOCAL_ANALYSIS_ALGORITHMS, RASTER_ALGORITHMS,
                  TRUTH_BYTES, compare_truth)


def dumps(value):
    return json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False)


def media_result(path, timestamp, expected, shaft_mm, marker, synthetic, algorithm="cam01", selection=None,
                 cam08_manifest=None, scan_session=None):
    from vision import analyze, read_media

    started = perf_counter()
    image, frame = read_media(path, timestamp, identify=True)
    frame["media_name"] = Path(path).name
    return image, analyze(image, frame, expected, shaft_mm, marker, synthetic, started=started,
                          algorithm=algorithm, selection=selection, cam08_manifest=cam08_manifest, scan_session=scan_session)


def write_png(path, image):
    import cv2 as cv

    ok, encoded = cv.imencode(".png", image)
    if not ok:
        raise ValueError("Could not encode PNG output")
    path.write_bytes(encoded.tobytes())


def overlay(result, original_image=None):
    import cv2 as cv
    import numpy as np

    from core import original_to_work
    from vision import UNIT, transform

    data = base64.b64decode(result["assets"]["frame_png"].split(",", 1)[1])
    image = cv.imdecode(np.frombuffer(data, np.uint8), cv.IMREAD_COLOR) if original_image is None else original_image.copy()
    calibration = result["calibration"]
    uses_arcs = result.get("algorithm") in ARC_ALGORITHMS
    uses_tracks = result.get("algorithm") in IMAGE_PLANE_ALGORITHMS
    if calibration["status"] == "calibrated":
        key = "work_to_normalized" if original_image is None else "original_to_normalized"
        inverse = np.linalg.inv(calibration[key])
        observed = [] if uses_arcs else calibration["observed_color_boundary_radii"]
        for i in range(1, 11):
            radius = i / 10
            ring = np.rint(transform(inverse, UNIT * radius)).astype(np.int32)
            color = (90, 225, 205) if radius in observed else (165, 165, 165)
            if uses_arcs:
                for start in range(0, len(ring), 4):
                    cv.line(image, tuple(ring[start]), tuple(ring[start + 2]), color, 1, cv.LINE_AA)
            else:
                cv.polylines(image, [ring], True, color, 1, cv.LINE_AA)
        center = transform(inverse, [[0, 0]])[0]
        cv.drawMarker(image, tuple(np.rint(center).astype(int)), (90, 225, 205), cv.MARKER_CROSS, 15, 2)

    frame = result["frame"]

    def location(point):
        mapped = original_to_work(point["original_px"], frame["original_size"], image.shape[1::-1])
        return tuple(round(value) for value in mapped)

    hypotheses = calibration.get("diagnostics", {}).get("hypotheses", [])
    for model in hypotheses[:1] if calibration["status"] == "calibrated" else hypotheses:
        for ring in model["rings"]:
            for point in ring["points_original_px"]:
                cv.circle(image, location({"original_px": point}), 1, (90, 225, 205), -1)
    for index, candidate in enumerate(result["candidates"], 1):
        a, b = map(location, candidate["shaft_ends"])
        color = (226, 189, 79) if uses_tracks and candidate["entry"] is None else (70, 193, 252)
        path = candidate.get("path_evidence")
        if path is None:
            cv.line(image, a, b, color, 2, cv.LINE_AA)
        else:
            for first, last in path["observed_original_px"]:
                cv.line(image, location({"original_px": first}), location({"original_px": last}), color, 2, cv.LINE_AA)
            for (first, last), state in zip(path["gaps_original_px"], path["gap_states"]):
                first, last = map(np.asarray, (first, last))
                steps = max(2, round(np.linalg.norm(last - first) / 5))
                points = [location({"original_px": point}) for point in np.linspace(first, last, steps)]
                gap_color = (222, 150, 200) if state == "occluded" else (255, 223, 185)
                for start, stop in zip(points[::2], points[1::2]):
                    cv.line(image, start, stop, gap_color, 1, cv.LINE_AA)
            if candidate.get("anchor_original_px") is not None:
                a = location({"original_px": candidate["anchor_original_px"]})
                cv.circle(image, a, 3, color, 1, cv.LINE_AA)
            region = candidate.get("contact_interval") or candidate.get("contact_localization")
            if region and "bounds_original_px" in region:
                bounds = np.array([location({"original_px": p}) for p in region["bounds_original_px"]], np.int32)
                cv.polylines(image, [bounds], True, (222, 150, 200), 1, cv.LINE_AA)
        if uses_tracks:
            cv.putText(image, f"T{index}", a, cv.FONT_HERSHEY_SIMPLEX, .43, color, 1, cv.LINE_AA)
            for alt in candidate["entry_alternatives"]:
                cv.drawMarker(image, location(alt), (230, 150, 219), cv.MARKER_DIAMOND, 10, 1, cv.LINE_AA)
        if result.get("algorithm") in ("cam09", "cam10"):
            cv.putText(image, f"T{index}", a, cv.FONT_HERSHEY_SIMPLEX, .43, color, 1, cv.LINE_AA)
            region = candidate.get("contact_localization")
            if region:
                bounds = np.array([location({"original_px": p}) for p in region["bounds_original_px"]], np.int32)
                cv.polylines(image, [bounds], True, (222, 150, 200), 1, cv.LINE_AA)
        if candidate["entry"] is not None:
            cv.circle(image, location(candidate["entry"]), 6, (70, 193, 252), 2, cv.LINE_AA)
    label = ("SYNTHETIC | " if result["data_kind"] == "synthetic" else "") + result["status"]
    cv.putText(image, label, (8, 24), cv.FONT_HERSHEY_SIMPLEX, .55, (0, 0, 0), 4, cv.LINE_AA)
    cv.putText(image, label, (8, 24), cv.FONT_HERSHEY_SIMPLEX, .55, (255, 255, 255), 1, cv.LINE_AA)
    return image


def serve(port, scratch, algorithm="cam02"):
    import cv2 as cv

    from contact03 import ContactScan
    from vision import (PHOTO, PHOTO_BYTES, VIDEO, VIDEO_BYTES, WORK_EDGE, analyze, error_result,
                        preview_frame, read_media, read_photo, work_fingerprint)

    static = {
        "/": ("lab.html", "text/html; charset=utf-8"),
        "/lab.js": ("lab.js", "text/javascript; charset=utf-8"),
        "/lab.css": ("lab.css", "text/css; charset=utf-8"),
    }
    directory = Path(__file__).resolve().parent
    analysis_slot = Lock()
    comparison_slot = Lock()
    scan_session = None

    class LabHandler(BaseHTTPRequestHandler):
        def setup(self):
            self.request.settimeout(20)
            super().setup()

        def log_message(self, *_):
            pass

        def respond(self, code, body, content_type="application/json; charset=utf-8"):
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy",
                             "default-src 'none'; script-src 'self'; style-src 'self'; "
                             "img-src data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.headers.get("Host") != host:
                self.respond(403, b"{}")
                return
            entry = static.get(self.path)
            if entry is None:
                self.respond(404, b"{}")
                return
            file, mime = entry
            self.respond(200, (directory / file).read_bytes(), mime)

        def do_POST(self):
            comparison = self.path == "/api/compare-truth"
            content_type = "application/json" if comparison else "application/octet-stream"
            if (self.headers.get("Host") != host or self.headers.get("Origin") != f"http://{host}"
                    or self.headers.get("Content-Type") != content_type):
                self.respond(403, b"{}")
                return
            slot = comparison_slot if comparison else analysis_slot
            if not slot.acquire(blocking=False):
                self.respond(409, dumps(error_result("Another frame is being processed")).encode("utf-8"))
                return
            try:
                if comparison:
                    self.process_comparison()
                else:
                    self.process_frame()
            finally:
                slot.release()

        def body_length(self):
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                raise ValueError("Expected a single Content-Length")
            return int(self.headers["Content-Length"])

        def process_comparison(self):
            try:
                length = self.body_length()
                if not 0 < length <= 2 * TRUTH_BYTES:
                    raise ValueError("Пакет сравнения превышает 4 МиБ.")
                payload = json.loads(self.rfile.read(length))
                if not isinstance(payload, dict) or set(payload) - {"truth", "prediction", "overrides"}:
                    raise ValueError("Некорректный пакет сравнения.")
                report = compare_truth(payload["truth"], payload["prediction"], overrides=payload.get("overrides"))
                self.respond(200, dumps(report).encode("utf-8"))
            except (KeyError, ValueError, RecursionError) as error:
                self.respond(400, dumps(error_result(str(error)[:350])).encode("utf-8"))

        def process_frame(self):
            nonlocal scan_session

            try:
                route = urlsplit(self.path)
                preview = route.path == "/api/preview"
                if not preview and route.path not in ("/api/analyze", "/api/recalibrate"):
                    self.respond(404, b"{}")
                    return
                query = parse_qs(route.query, max_num_fields=4)
                if set(query) != {"options"} or len(query["options"]) != 1:
                    raise ValueError("Expected one options object")
                options = json.loads(query["options"][0])
                if not isinstance(options, dict):
                    raise ValueError("Invalid analysis options")
                length = self.body_length()
                suffix = options.get("suffix", ".png")
                if suffix not in PHOTO | VIDEO or route.path == "/api/recalibrate" and suffix != ".png":
                    raise ValueError("Unsupported media format")
                if not 0 < length <= (PHOTO_BYTES if suffix in PHOTO else VIDEO_BYTES):
                    raise ValueError("Media exceeds size limit or is empty")
                started = perf_counter()
                timestamp = float(options.get("timestamp", 0))
                params = (options.get("expected"), float(options.get("shaft_mm", 6)),
                          options.get("marker"), options.get("synthetic") is True)
                processing = {"algorithm": options.get("algorithm", algorithm),
                              "selection": options.get("selection")}
                if not preview and processing["algorithm"] not in (*ALGORITHMS, "cam09"):
                    raise ValueError("Unknown browser analysis algorithm")
                scan_id = options.get("scan_id")
                if scan_id is not None:
                    import re

                    if (route.path != "/api/analyze" or processing["algorithm"] != "cam09"
                            or not isinstance(scan_id, str) or not re.fullmatch(r"[a-f0-9-]{36}", scan_id)
                            or params[2] is not None or processing["selection"] is not None):
                        raise ValueError("Invalid CAM09 scan request")
                    if scan_session is None or scan_session.series != scan_id:
                        scan_session = ContactScan(scan_id, params[1], params[3])
                    if scan_session.shaft_mm != params[1] or scan_session.synthetic != params[3]:
                        raise ValueError("Начните новую серию после изменения диаметра или типа кадра.")
                    processing["scan_session"] = scan_session
                if suffix in PHOTO:
                    data = self.rfile.read(length)
                    if len(data) != length:
                        raise ValueError("Incomplete photo")
                    if timestamp:
                        raise ValueError("Timestamp applies to video only")
                    image, orientation = read_photo(data)
                    frame = {"kind": "photo", "index": 0, "exif_orientation_applied": orientation}
                    original = None
                    if route.path == "/api/recalibrate":
                        original = options["original_size"]
                        frame_id = options["frame_id"]
                        if (not isinstance(original, list) or len(original) != 2 or
                                any(type(value) is not int for value in original) or
                                not isinstance(frame_id, str) or len(frame_id) != 64 or
                                any(ch not in "0123456789abcdef" for ch in frame_id)):
                            raise ValueError("Invalid imported frame metadata")
                        if min(original) < 32 or max(original) > 8192:
                            raise ValueError("Invalid original size")
                        scale = min(1.0, WORK_EDGE / max(original))
                        if [round(value * scale) for value in original] != list(image.shape[1::-1]):
                            raise ValueError("Original and working frame dimensions disagree")
                        fingerprint = options.get("work_sha256")
                        if fingerprint is not None and (not isinstance(fingerprint, str) or
                                                        fingerprint != work_fingerprint(image)):
                            raise ValueError("Working pixels differ from the selected frame")
                        frame["id"] = frame_id
                    if route.path != "/api/recalibrate":
                        frame["media_sha256"] = hashlib.sha256(data).hexdigest()
                    result = preview_frame(image, frame) if preview else analyze(
                        image, frame, *params, started=started, original_size=original, **processing)
                else:
                    with tempfile.TemporaryDirectory(prefix="vision-lab-", dir=scratch) as temporary:
                        file = Path(temporary) / ("clip" + suffix)
                        with file.open("wb") as target:
                            remaining = length
                            while remaining:
                                chunk = self.rfile.read(min(1024**2, remaining))
                                if not chunk:
                                    raise ValueError("Incomplete video")
                                target.write(chunk)
                                remaining -= len(chunk)
                        if preview:
                            image, frame = read_media(file, timestamp, identify=True)
                            result = preview_frame(image, frame)
                        else:
                            _, result = media_result(file, timestamp, *params, **processing)
                            result["frame"].pop("media_name", None)
                    if not preview:
                        result["timing_ms"]["request_total"] = round((perf_counter() - started) * 1000, 2)
                payload = dumps(result).encode("utf-8")
            except (KeyError, TypeError, ValueError, OverflowError, cv.error) as error:
                self.respond(400, dumps(error_result(str(error)[:350])).encode("utf-8"))
                return
            except OSError:
                self.respond(400, dumps(error_result("Local media I/O failed")).encode("utf-8"))
                return
            self.respond(200, payload)

    with ThreadingHTTPServer(("127.0.0.1", port), LabHandler) as server:
        host = f"127.0.0.1:{server.server_port}"
        print(f"Vision Lab http://{host}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def reconcile_manifest(path, algorithm="cam05"):
    from contact03 import reconcile_views, registered_view
    from core import score
    from vision import analyze, read_media, work_fingerprint

    document = load_small_json(path)
    if (not isinstance(document, dict) or document.get("same_series_verified") is not True
            or not isinstance(document.get("views"), list) or not 2 <= len(document["views"]) <= 6):
        raise ValueError("Label two to six distinct views of the same physical series and confirm the series")
    independent = document.get("independent_viewpoints_verified") is True
    if algorithm == "cam10" and not independent:
        raise ValueError("CAM10 requires independent_viewpoints_verified for distinct physical viewpoints")
    shaft_mm = float(document.get("shaft_diameter_mm", 6))
    score([0, 0], shaft_mm)
    synthetic = document.get("synthetic") is True
    prepared = []
    for view in document["views"]:
        name = view["id"]
        media_path = Path(view["media_path"])
        if (not isinstance(name, str) or not name.strip() or len(name) > 80
                or media_path.anchor or ".." in media_path.parts or ":" in str(media_path)):
            raise ValueError("Use unique view IDs and manifest-relative local media paths")
        source = (path.parent / media_path).resolve()
        if not source.is_relative_to(path.parent.resolve()):
            raise ValueError("View media must resolve inside the manifest directory")
        prepared.append((name, view, source))
    if len({name for name, _, _ in prepared}) != len(prepared):
        raise ValueError("View IDs must be unique")
    views = []
    for name, view, source in prepared:
        timestamp = float(view.get("timestamp_s", 0))
        image, frame = read_media(source, timestamp)
        result = analyze(image, frame, shaft_mm=shaft_mm, marker=view["marker"], selection=view.get("selection"),
                         synthetic=synthetic, assets=False, algorithm=algorithm)
        views.append(registered_view(result, name, work_fingerprint(image), view["check_image_original_px"],
                                     document["check_target_normalized"], float(document["check_uncertainty_normalized"])))
    return reconcile_views(document["physical_series_id"], views, shaft_mm, synthetic, algorithm,
                           independent_viewpoints=independent)


def scan_media(paths, series, shaft_mm, synthetic, interval, max_frames):
    from math import isfinite

    from contact03 import ContactScan
    from vision import VIDEO, analyze, read_media

    if not isfinite(interval) or interval < .2:
        raise ValueError("Scan interval must be at least 0.2 seconds")
    if not 1 <= max_frames <= 32 or len(paths) > max_frames:
        raise ValueError("Scan accepts at most 32 sampled frames")
    if any(str(path).startswith(("\\\\", "//")) for path in paths):
        raise ValueError("Network and device paths are unsupported")
    if len(paths) > 1 and any(path.suffix.lower() in VIDEO for path in paths):
        raise ValueError("Provide one video or a sequence of photos from the same series")
    session = ContactScan(series, shaft_mm, synthetic)
    frames = []
    timestamp = 0.
    while len(frames) < max_frames:
        path = paths[0] if paths[0].suffix.lower() in VIDEO else paths[len(frames)]
        started = perf_counter()
        image, frame = read_media(path, timestamp)
        frame["media_name"] = path.name
        result = analyze(image, frame, shaft_mm=shaft_mm, synthetic=synthetic, assets=False,
                         algorithm="cam09", started=started, scan_session=session)
        scan = result["scan"]
        frames.append({"frame": result["frame"], "timing_ms": result["timing_ms"],
                       "registration_status": scan["registration_status"], "counts": scan["counts"],
                       "frame_candidates": len(result["candidates"]),
                       "contact_timing_ms": result.get("contact_diagnostics", {}).get("timing_ms")})
        if frame["kind"] == "video":
            timestamp = max(timestamp + interval, (frame["index"] + 1.001) / frame["nominal_fps"])
            if timestamp >= frame["nominal_duration_s"]:
                break
        elif len(frames) == len(paths):
            break
    return {"schema_version": 1, "algorithm": "cam09", "data_kind": result["data_kind"],
            "frames": frames, "scan": scan}


class LatestFrameWorker:
    """Single-consumer mailbox. Submit transfers ownership of a decoded frame to this scan."""

    def __init__(self, session_id, process, on_result):
        self.session_id = session_id
        self.process = process
        self.on_result = on_result
        self.condition = Condition()
        self.pending = None
        self.active = self.closed = self.cancelled = False
        self.newest = -1
        self.replaced = 0
        self.error = None
        self.worker = Thread(target=self._run, name="selected-frame-analysis")
        self.worker.start()

    def submit(self, session_id, timestamp, payload):
        from math import isfinite

        with self.condition:
            if self.closed or session_id != self.session_id:
                return False
            if type(timestamp) not in (int, float) or not isfinite(timestamp) or timestamp < 0:
                raise ValueError("Invalid capture timestamp")
            if timestamp <= self.newest:
                return False
            self.newest = timestamp
            self.replaced += int(self.pending is not None)
            self.pending = timestamp, payload
            self.condition.notify_all()
            return True

    def _run(self):
        while True:
            with self.condition:
                self.condition.wait_for(lambda: self.pending is not None or self.closed)
                if self.pending is None:
                    return
                timestamp, payload = self.pending
                self.pending = None
                self.active = True
            try:
                result = self.process(timestamp, payload)
                with self.condition:
                    publish = not self.cancelled
                if publish:
                    self.on_result(result)
            except Exception as error:
                with self.condition:
                    self.error = error
                    self.closed = True
                    self.pending = None
            finally:
                del payload
                with self.condition:
                    self.active = False
                    self.condition.notify_all()

    def wait_idle(self):
        with self.condition:
            self.condition.wait_for(lambda: not self.active and self.pending is None)
            if self.error is not None:
                raise self.error

    def close(self, *, cancel=False):
        with self.condition:
            self.closed = True
            if cancel:
                self.cancelled = True
                self.pending = None
            self.condition.notify_all()
        self.worker.join()
        if self.error is not None:
            raise self.error


def replay_scan(document, directory):
    """Replay selected captures or versioned observations in acquisition order, with no diary side effects."""
    from vision import SelectedFrameAnalyzer, read_media

    if not isinstance(document, dict) or document.get("schemaVersion") != 1:
        raise ValueError("Expected scan replay version 1")
    context = document.get("context")
    frames = document.get("frames")
    if not isinstance(context, dict) or not isinstance(frames, list) or not 1 <= len(frames) <= 32:
        raise ValueError("Replay requires scan context and 1–32 supplied frames")
    if len(frames) > 1 and context.get("sameSeriesVerified") is not True:
        raise ValueError("Multi-frame replay requires one verified unchanged physical series")
    analyzer = SelectedFrameAnalyzer(context["sessionId"], context["targetId"], context["registrationVersion"],
                                     algorithm=context.get("algorithm", "cam05"), shaft_mm=context.get("shaftMm", 6),
                                     synthetic=context.get("synthetic") is True, expected_count=context.get("expectedCount"))
    events = []
    def process(timestamp, payload):
        frame_id = payload.get("frameId")
        if "observation" in payload:
            packet = payload["observation"]
            if packet["timestamp"] != timestamp or frame_id != packet["frameId"]:
                raise ValueError("Frame envelope and observation identity disagree")
            state = analyzer.tracker.observe(packet)
            return {"status": state["lastFrameStatus"], "frameId": frame_id, "timestamp": timestamp,
                    "observation": packet}
        if "media" not in payload:
            if not isinstance(payload.get("status"), str) or payload["status"] == "accepted":
                raise ValueError("Expected a capture, observation or skipped-frame receipt")
            return {k: payload[k] for k in ("frameId", "timestamp", "status")}
        media = Path(payload["media"])
        if media.anchor or ".." in media.parts or ":" in str(media):
            raise ValueError("Replay captures require manifest-relative local paths")
        path = (directory / media).resolve()
        if not path.is_relative_to(directory.resolve()):
            raise ValueError("Capture resolves outside the manifest directory")
        image, frame = read_media(path, payload.get("mediaTimestampS", 0))
        return analyzer.process(image, frame, timestamp, frame_id=frame_id, marker=payload.get("marker"),
                                checks=payload.get("registrationChecks"), camera_matrix=payload.get("rectifiedIntrinsics"),
                                motion_blur_px=payload.get("motionBlurPx"), context=payload.get("context", context))

    if not all(isinstance(item, dict) for item in frames) or (
            any("media" in item for item in frames) and any("observation" in item for item in frames)):
        raise ValueError("Use either local captures or saved observations throughout a replay")
    worker = LatestFrameWorker(context["sessionId"], process, events.append)
    try:
        for item in frames:
            if worker.submit(context["sessionId"], item["timestamp"], item):
                # The input is already selected. Reproduce each event independently of host CPU speed.
                worker.wait_idle()
            else:
                events.append({"status": "stale_frame", "frameId": item.get("frameId"), "timestamp": item["timestamp"]})
    finally:
        worker.close()
    return {"schemaVersion": 1, "kind": "fableshot-scan-replay", "context": context,
            "frames": events, "summary": analyzer.tracker.finish()}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("analyze", help="Analyze and export one local frame")
    run.add_argument("input", type=Path)
    run.add_argument("--timestamp", type=float, default=0.0)
    run.add_argument("--expected", type=int, choices=range(7))
    run.add_argument("--shaft-mm", type=float, default=6)
    run.add_argument("--marker", type=Path)
    run.add_argument("--selection", type=Path, help="ROI JSON in original pixels for arc calibration")
    run.add_argument("--algorithm", choices=LOCAL_ANALYSIS_ALGORITHMS, default="cam02")
    run.add_argument("--cam08-manifest", type=Path, help="Explicit local metadata for CAM08 ONNX preflight")
    run.add_argument("--synthetic", action="store_true")
    run.add_argument("--json", type=Path, help="Defaults to stdout")
    run.add_argument("--frame-out", type=Path, help="Decoded display-oriented original PNG")
    run.add_argument("--overlay-out", type=Path, help="Overlay PNG, original size for CAM-06, CAM-07, CAM-09 and CAM-10")
    scan = commands.add_parser("scan", help="Sample one local video or a sequence of photos of one unchanged series")
    scan.add_argument("inputs", nargs="+", type=Path)
    scan.add_argument("--series", required=True, help="Identity of this physical target and unchanged arrow series")
    scan.add_argument("--shaft-mm", type=float, default=6)
    scan.add_argument("--interval", type=float, default=.75, help="Interval between video frame samples in seconds")
    scan.add_argument("--max-frames", type=int, default=12)
    scan.add_argument("--synthetic", action="store_true")
    observation = commands.add_parser("observe", help="Export one local still as an asset-free scan replay")
    observation.add_argument("input", type=Path)
    observation.add_argument("--session", required=True)
    observation.add_argument("--target", required=True)
    observation.add_argument("--algorithm", choices=("cam05", "cam10"), default="cam05")
    observation.add_argument("--shaft-mm", type=float, default=6)
    observation.add_argument("--synthetic", action="store_true")
    replay = commands.add_parser("replay", help="Process a local capture manifest or replay saved observations")
    replay.add_argument("manifest", type=Path)
    for subcommand in (observation, replay):
        subcommand.add_argument("--json", type=Path, help="Local report path, defaults to stdout")
    lab = commands.add_parser("serve", help="Start browser lab on 127.0.0.1")
    lab.add_argument("--port", type=int, default=8765, choices=range(1024, 65536), metavar="1024–65535")
    lab.add_argument("--scratch", type=Path, help="Existing private directory for transient video files")
    lab.add_argument("--algorithm", choices=(*ALGORITHMS, "cam09"), default="cam02", help="Default API algorithm")
    synth = commands.add_parser("fixtures", help="Generate explicitly synthetic development fixtures")
    synth.add_argument("directory", type=Path)
    synth.add_argument("--suite", choices=(*RASTER_ALGORITHMS, "scan-projections"), default="cam01")
    benchmark = commands.add_parser("benchmark", help="Evaluate a local dataset manifest")
    benchmark.add_argument("manifest", type=Path)
    benchmark.add_argument("--split", required=True, choices=["dev", "held-out"])
    benchmark.add_argument("--tolerance-px", type=float, default=12)
    comparison = commands.add_parser("compare", help="Evaluate algorithms on the same manifest")
    comparison.add_argument("manifest", type=Path)
    comparison.add_argument("--split", required=True, choices=["dev", "held-out"])
    comparison.add_argument("--tolerance-px", type=float, default=12)
    comparison.add_argument("--algorithms", nargs="+", choices=RASTER_ALGORITHMS, default=ALGORITHMS[:2],
                            help="Algorithms to compare (default: cam01 cam02)")
    multiview = commands.add_parser("reconcile", help="Compare independently registered views of one series")
    multiview.add_argument("manifest", type=Path)
    multiview.add_argument("--algorithm", choices=("cam05", "cam06", "cam10"), default="cam05")
    evaluation = commands.add_parser("evaluate-truth", help="Evaluate a saved prediction against independent manual truth")
    evaluation.add_argument("truth", type=Path)
    evaluation.add_argument("prediction", type=Path)
    evaluation.add_argument("--overrides", type=Path, help="Optional JSON array of human associations from the comparison report")
    evaluation.add_argument("--nock-gate-px", type=float, default=12)
    evaluation.add_argument("--shaft-tolerance-px", type=float, default=6)
    evaluation.add_argument("--ambiguity-margin-px", type=float, default=2)
    options = parser.parse_args(argv)
    try:
        for value in vars(options).values():
            if isinstance(value, Path) and str(value).startswith(("\\\\", "//")):
                raise ValueError("Network and device paths are unsupported")
        if options.command == "serve":
            serve(options.port, options.scratch, options.algorithm)
        elif options.command == "fixtures":
            if options.suite == "scan-projections":
                from fixtures03 import generate_scan_replay as generate
            elif options.suite == "cam10":
                from fixtures03 import generate_line_views as generate
            elif options.suite in (*IMAGE_PLANE_ALGORITHMS, "cam09"):
                from fixtures03 import generate
            elif options.suite == "cam02":
                from benchmark02 import generate
            else:
                from fixtures import generate
            if options.suite in ("cam05", "cam06", "cam07", "cam09"):
                print(generate(options.directory, suite=options.suite))
            else:
                print(generate(options.directory))
        elif options.command in ("replay", "observe"):
            source = options.input if options.command == "observe" else options.manifest
            if options.json and (options.json.suffix.lower() != ".json" or options.json.resolve() == source.resolve()):
                raise ValueError("Use a report .json path distinct from the scan input")
            if options.command == "observe":
                from vision import PHOTO

                if source.suffix.lower() not in PHOTO:
                    raise ValueError("Observe expects one independent local still")
                document = {"schemaVersion": 1, "context": {"sessionId": options.session, "targetId": options.target,
                            "registrationVersion": "paper-v1", "algorithm": options.algorithm,
                            "shaftMm": options.shaft_mm, "synthetic": options.synthetic},
                            "frames": [{"media": source.name, "timestamp": 0}]}
            else:
                document = read_evaluation_json(source, 8 * 1024**2)
            try:
                output = dumps(replay_scan(document, source.parent)) + "\n"
            except (KeyError, TypeError) as error:
                raise ValueError(f"Invalid scan replay field {error}") from error
            if options.json:
                options.json.write_text(output, encoding="utf-8")
            else:
                print(output, end="")
        elif options.command == "benchmark":
            from fixtures import benchmark_manifest
            print(dumps(benchmark_manifest(options.manifest, options.split, options.tolerance_px)))
        elif options.command == "scan":
            print(dumps(scan_media(options.inputs, options.series, options.shaft_mm, options.synthetic,
                                   options.interval, options.max_frames)))
        elif options.command == "reconcile":
            try:
                print(dumps(reconcile_manifest(options.manifest, options.algorithm)))
            except (KeyError, TypeError) as error:
                raise ValueError("Invalid same-series view manifest") from error
        elif options.command == "compare":
            from benchmark02 import compare
            print(dumps(compare(options.manifest, options.split, options.tolerance_px, options.algorithms)))
        elif options.command == "evaluate-truth":
            truth = read_evaluation_json(options.truth, TRUTH_BYTES)
            prediction = read_evaluation_json(options.prediction, 24 * 1024**2)
            overrides = read_evaluation_json(options.overrides, TRUTH_BYTES) if options.overrides else None
            print(dumps(compare_truth(truth, prediction, overrides=overrides, nock_gate=options.nock_gate_px,
                                      shaft_tolerance=options.shaft_tolerance_px, ambiguity_margin=options.ambiguity_margin_px)))
        else:
            import cv2 as cv

            from vision import error_result

            try:
                if options.cam08_manifest is not None and options.algorithm != "cam08":
                    raise ValueError("--cam08-manifest requires --algorithm cam08")
                if options.algorithm == "cam08" and options.json is not None and options.json.suffix.lower() != ".json":
                    parser.error("Use a .json output path for the CAM08 report")
                marker, selection = (load_small_json(path) for path in (options.marker, options.selection))
                paths = [path.resolve() for path in (options.input, options.marker, options.selection, options.json,
                                                    options.frame_out, options.overlay_out) if path]
                if options.cam08_manifest is not None:
                    paths.append(options.cam08_manifest.absolute())
                if len(paths) != len(set(paths)):
                    parser.error("Use distinct input, configuration and output paths")
                image, result = media_result(options.input, options.timestamp, options.expected,
                                             options.shaft_mm, marker, options.synthetic,
                                             options.algorithm, selection, options.cam08_manifest)
                if options.frame_out and result["status"] != "model_unavailable":
                    write_png(options.frame_out, image)
                if options.overlay_out and result["status"] != "model_unavailable":
                    write_png(options.overlay_out, overlay(
                        result, image if options.algorithm in ("cam06", "cam07", "cam09", "cam10") else None))
            except (OSError, ValueError, cv.error) as error:
                result = error_result(str(error))
            output = dumps(result) + "\n"
            if options.json:
                options.json.write_text(output, encoding="utf-8")
            else:
                print(output, end="")
            return 2 if result["status"] in ("error", "model_unavailable") else 0
    except ModuleNotFoundError as error:
        parser.exit(2, f"Missing dependency {error.name}. See requirements.txt and README.md.\n")
    except (OSError, ValueError) as error:
        parser.exit(2, f"{error}\n")
    return 0


def load_small_json(path):
    if path is None:
        return None
    with path.open("rb") as source:
        data = source.read(8193)
    if len(data) > 8192:
        raise ValueError("Marker or selection exceeds 8 KiB")
    return json.loads(data)


def read_evaluation_json(path, limit):
    with path.open("rb") as source:
        body = source.read(limit + 1)
    if len(body) > limit:
        raise ValueError(f"JSON exceeds {limit // 1024**2} MiB")
    try:
        return json.loads(body)
    except RecursionError as error:
        raise ValueError("JSON nesting exceeds the supported depth") from error


if __name__ == "__main__":
    raise SystemExit(main())
