"""Check the first differing field in owner-local Reference trace stages."""
import argparse
import ast
from collections import Counter
from contextlib import ExitStack
import ctypes
from dataclasses import fields, is_dataclass
from itertools import zip_longest
import json
import math
from pathlib import Path
import struct
import subprocess
import sys
from unittest.mock import patch

import numpy as np


def traced_value(directory, stage):
    prefix = directory / f"{stage}-0001"
    return traced_record(prefix)


def traced_record(prefix):
    metadata = json.loads(prefix.with_suffix(".json").read_bytes())
    if not prefix.with_suffix(".npz").is_file():
        return metadata
    with np.load(prefix.with_suffix(".npz"), allow_pickle=False) as arrays:
        def unpack(value):
            if isinstance(value, dict):
                if "array" in value:
                    return arrays[value["array"]]
                return {key: unpack(item) for key, item in value.items()}
            if isinstance(value, list):
                return [unpack(item) for item in value]
            return value
        return unpack(metadata)


def compare(stage, field, raw, expected, dtype):
    expected = np.ascontiguousarray(expected, dtype=dtype)
    if len(raw) != expected.nbytes:
        raise ValueError(f"{stage}.{field}: {len(raw)} bytes, expected {expected.nbytes}")
    actual = np.frombuffer(raw, dtype=dtype)
    width = expected.dtype.itemsize
    changed = np.flatnonzero(np.any(
        actual.view(np.uint8).reshape(-1, width) != expected.reshape(-1).view(np.uint8).reshape(-1, width),
        axis=1))
    if len(changed):
        i = int(changed[0])
        position = tuple(int(axis) for axis in np.unravel_index(i, expected.shape))
        raise ValueError(f"{stage}.{field}{position}: native={actual[i]!r}, reference={expected.flat[i]!r}")


def run_kernel(replay, scratch, name, sample):
    stage = f"{name}_sample#1"
    args = sample["inputs"]
    output = sample["outputs"]

    def i(index):
        return struct.pack("<i", args[str(index)])

    def doubles(*indices):
        return struct.pack("<" + "d" * len(indices), *(args[str(index)] for index in indices))

    def packed(index, dtype):
        return np.ascontiguousarray(args[str(index)], dtype=dtype).tobytes()

    if name == "strip":
        packet = b"".join(i(index) for index in (1, 2, 3, 4, 6))
        packet += packed(0, "<f4") + packed(5, "<i4")
        fields = [("strength", "<f4"), ("chosen", "<f4")]
    elif name == "track":
        packet = i(5) + i(6) + i(4)
        packet += packed(0, "<f4") + b"".join(packed(index, "<f8") for index in (1, 2, 3))
        packet += doubles(*range(7, 15))
        fields = [("indices", "<i4"), ("merits", "<f8")]
    else:
        packet = i(2) + i(3) + i(5)
        packet += packed(0, "<f4") + packed(1, "<f4") + packed(4, "<i4") + doubles(6, 7, 8)
        fields = [("scores", "<f4")]

    input_path = scratch / f"{name}.in"
    output_path = scratch / f"{name}.out"
    input_path.write_bytes(packet)
    subprocess.run([replay, "kernel", name, input_path, output_path], check=True)
    data = output_path.read_bytes()
    if name == "track":
        if len(data) < 4:
            raise ValueError(f"{stage}.return: missing track count")
        count, = struct.unpack_from("<i", data)
        if count != sample["return"]:
            raise ValueError(f"{stage}.return: native={count}, reference={sample['return']}")
        data = data[4:]
    offset = 0
    for field, dtype in fields:
        size = np.asarray(output[field]).size * np.dtype(dtype).itemsize
        compare(stage, field, data[offset:offset + size], output[field], dtype)
        offset += size
    if offset != len(data):
        raise ValueError(f"{stage}: unexpected trailing bytes")


def check_kernels(args):
    for name in ("strip", "track", "caps"):
        for i, trace in enumerate(args.traces):
            prefix = trace / f"{name}_sample-0001.npz"
            if prefix.is_file():
                run_kernel(args.replay, args.scratch, name, traced_value(trace, f"{name}_sample"))
                print(f"{name}_sample#1: bitwise match (trace argument {i + 1})")
                break
        else:
            raise ValueError(f"{name}_sample#1: missing in all supplied traces")


def synthetic_image(scene, cv):
    if scene == "empty":
        return np.full((32, 32, 3), 221, np.uint8)
    image = np.full((271, 1600, 3), 221, np.uint8)
    centers = [(500, 135), (1100, 135)] if scene == "multiple" else [(800, 135)]
    for center in centers:
        for radius, color in [(128, (225, 225, 225)), (102, (44, 44, 44)), (77, (210, 135, 32)),
                              (51, (45, 50, 212)), (26, (30, 210, 225))]:
            cv.circle(image, center, radius, color, cv.FILLED)
    if scene == "directed":
        cv.ellipse(image, (533, 134), (48, 17), 0, 0, 360, (50, 37, 140), cv.FILLED)
        cv.line(image, (577, 134), (785, 134), (70, 66, 61), 27)
        cv.line(image, (577, 134), (785, 134), (218, 214, 208), 7)
        cv.circle(image, (566, 134), 9, (250, 244, 224), cv.FILLED)
    if scene == "ridge":
        cv.line(image, (830, 143), (1599, 222), (32, 32, 32), 7)
    return image


def calibration_value(matrix, data, original, work):
    value = {"status": data["status"], "reason": data.get("reason"),
             "hypotheses": data["diagnostics"]["hypotheses"]}
    if matrix is not None:
        sx, sy = [w / o for w, o in zip(work, original)]
        original_to_work = np.array([[sx, 0, (sx - 1) / 2], [0, sy, (sy - 1) / 2], [0, 0, 1]])
        value.update(work_to_normalized=matrix.ravel().tolist(),
                     normalized_to_work=np.linalg.inv(matrix).ravel().tolist(),
                     original_to_normalized=(matrix @ original_to_work).ravel().tolist(),
                     quality=data["quality"], scoring_eligible=data["scoring_eligible"],
                     uncertainty_normalized=data["uncertainty_normalized"])
    return value


def reference_registration(module, working, original, work, trace):
    events = []
    calls = Counter()

    def store(name, result):
        calls[name] += 1
        # Use the saved effective replay values for the stages it records.
        if trace and name in ("seed_models", "fit", "calibrate"):
            result = traced_record(trace / f"{name}-{calls[name]:04d}")
        if name == "seed_models":
            result = [seed.ravel().tolist() for seed in result]
        elif name == "gather":
            result = [[[sector, points.astype(np.int64).tolist()] for sector, points in ring]
                      for ring in result]
        elif name == "fit" and result is not None:
            result = result.ravel().tolist()
        elif name == "calibrate":
            result = calibration_value(*result, original, work)
        events.append({"stage": name, "call": calls[name], "value": result})

    with ExitStack() as stack:
        for name in ("seed_models", "gather", "fit", "inspect"):
            original_function = getattr(module, name)

            def watched(*args, _function=original_function, _stage=name, **kwargs):
                result = _function(*args, **kwargs)
                store(_stage, result)
                return result

            stack.enter_context(patch.object(module, name, watched))
        store("calibrate", module.calibrate(working, None, original, None))
    return events


def stage_comparator(directed=False):
    first_float = None

    def check(field, actual, expected):
        nonlocal first_float
        if isinstance(expected, dict) and isinstance(actual, dict):
            if actual.keys() != expected.keys():
                raise ValueError(f"{field}: different keys {actual.keys() ^ expected.keys()}")
            for key, value in expected.items():
                check(f"{field}.{key}", actual[key], value)
        elif isinstance(expected, list) and isinstance(actual, list):
            if len(actual) != len(expected):
                raise ValueError(f"{field}: {len(actual)} elements, expected {len(expected)}")
            for i, (got, want) in enumerate(zip(actual, expected)):
                check(f"{field}[{i}]", got, want)
        elif isinstance(expected, (float, np.floating)) and type(actual) in (float, int):
            leaf = field.rsplit(".", 1)[-1]
            if leaf == "radius" or leaf.startswith("color_support["):
                threshold = 0.
            elif directed and field.startswith(("tail_seeds#", "compact_collar#", "tail_spine#")) and leaf.startswith("center["):
                threshold = 0.
            elif directed:
                threshold = 1e-8 + 1e-7 * abs(expected)
            else:
                threshold = 1e-9 + 1e-8 * abs(expected)
            if not math.isfinite(actual) or abs(actual - expected) > threshold:
                raise ValueError(f"{field}: native={actual!r}, reference={expected!r}")
            if first_float is None and struct.pack("<d", actual) != struct.pack("<d", expected):
                first_float = field
                print(f"first different float bits within numeric tolerance: {field}: "
                      f"native={actual!r}, reference={expected!r}", flush=True)
        elif actual != expected or (type(expected) in (int, bool) and type(actual) is not type(expected)):
            raise ValueError(f"{field}: native={actual!r}, reference={expected!r}")

    return check


def check_stage_file(path, events, check, before=None):
    with path.open(encoding="utf-8") as stream:
        for native, reference in zip_longest(map(json.loads, stream), events):
            native_id = (native["stage"], native["call"]) if native else None
            reference_id = (reference["stage"], reference["call"]) if reference else None
            if native_id != reference_id:
                raise ValueError(f"stage/call: native={native_id}, reference={reference_id}")
            stage, call = reference_id
            if before is not None:
                before(stage, call)
            field = f"{stage}#{call}"
            if "failure" in native:
                field += f" ({native['failure']})"
            check(field, native["value"], reference["value"])


def check_registration(stage_dir, events, reply):
    check = stage_comparator()
    check_stage_file(stage_dir / "registration.jsonl", events, check)
    calibration = events[-1]["value"]
    accepted = calibration["status"] == "calibrated"
    if not accepted:
        check("ABI.status", reply["status"], "unregistered")
        check("ABI.reason", reply["reason"], calibration["reason"])
        check("ABI.mode", reply["mode"], None)
        check("ABI.candidates", reply["candidates"], [])
    for actual, expected in (("H", "original_to_normalized"), ("quality", "quality"),
                             ("uncertaintyR", "uncertainty_normalized")):
        check(f"ABI.calibration.{actual}", reply["calibration"][actual], calibration.get(expected))
    check("ABI.calibration.scoringEligible", reply["calibration"]["scoringEligible"], accepted)
    print(f"registration: {len(events)} calls, {calibration['status']}")


def plain_value(value):
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, np.generic):
        return value.item()
    if is_dataclass(value):
        return {field.name: plain_value(getattr(value, field.name)) for field in fields(value)}
    if isinstance(value, dict):
        return {key: plain_value(item) for key, item in value.items()}
    if isinstance(value, (tuple, list)):
        return [plain_value(item) for item in value]
    return value


DIRECTED_STAGES = {"tail_seeds", "compact_collar", "tail_spine", "collar_seeds",
                   "directions_from_seed", "fit_seed_ray"}


class AxesReady(Exception):
    pass


def reference_directed(working, matrix, strip_library, image=None, calibration=None):
    import shafts03

    counts = Counter()
    events = []
    tips = {}

    def store(stage, value):
        counts[stage] += 1
        events.append({"stage": stage, "call": counts[stage], "value": plain_value(value)})

    library = ctypes.CDLL(str(strip_library))
    packed_float = np.ctypeslib.ndpointer(dtype=np.float32, flags="C_CONTIGUOUS")
    packed_int = np.ctypeslib.ndpointer(dtype=np.int32, flags="C_CONTIGUOUS")
    library.strip.argtypes = [packed_float, *([ctypes.c_int] * 4),
                              packed_int, ctypes.c_int, packed_float, packed_float]
    library.strip.restype = None
    fallback = shafts03.strip_response

    def strip(colors, offsets, radii):
        if not isinstance(offsets, slice) or colors.ndim != 3:
            return fallback(colors, offsets, radii)
        count = offsets.stop - offsets.start
        strength = np.empty((len(colors), count), np.float32)
        chosen = np.empty_like(strength)
        library.strip(np.ascontiguousarray(colors), len(colors), colors.shape[1], offsets.start,
                      count, np.array(radii, np.int32), len(radii), strength, chosen)
        return strength, chosen

    def watch(name, function):
        def wrapped(*args):
            if name == "directions_from_seed":
                result = list(function(*args)) if args[2].direction_support > 0 else []
                store(name, result)
                return iter(result)
            result = function(*args)
            store(name, result)
            return result
        return wrapped

    visible_tip = shafts03.visible_object_tip

    def remember_tip(lab, transform, track, direction):
        result = visible_tip(lab, transform, track, direction)
        if result is not None:
            # Keep the track alive so a later rejected proposal cannot reuse its identity.
            tips[id(track)] = (track, result[1])
        return result

    assign = shafts03.assign_fragments

    def capture_axes(objects):
        rows = []
        assigned = list(assign(objects))
        for (rank, seed, track, direction), (_, exclusive, ambiguous) in zip(objects, assigned, strict=True):
            indices = {id(part): i for i, part in enumerate(track.parts)}
            rows.append({"seed": seed, "ray": (rank, track, direction),
                         "tip": tips.get(id(track), (None, None))[1],
                         "exclusive": [indices[id(part)] for part in exclusive],
                         "ambiguous": [indices[id(part)] for part in ambiguous]})
        store("directed_axes", rows)
        if image is None:
            raise AxesReady
        return iter(assigned)

    with ExitStack() as stack:
        # EFFECTIVE tail_seeds uses pool.map, which preserves the original scale order.
        # The sequential Reference function computes and concatenates the same four layers.
        stack.enter_context(patch.object(shafts03, "strip_response", strip))
        stack.enter_context(patch.object(shafts03, "detect_shafts", lambda *args: (
            [], {"line_proposals": 0, "supported_fragments": 0, "rejection_events": {}})))
        stack.enter_context(patch.object(shafts03, "visible_object_tip", remember_tip))
        stack.enter_context(patch.object(shafts03, "assign_fragments", capture_axes))
        for name in sorted(DIRECTED_STAGES):
            stack.enter_context(patch.object(shafts03, name, watch(name, getattr(shafts03, name))))
        if image is None:
            try:
                shafts03.detect_arrow_objects(working, matrix)
            except AxesReady:
                return events
        else:
            import cam05_strip
            import vision

            detect = shafts03.detect_arrow_objects

            def working_contacts(*args):
                rows, diagnostic = detect(*args)
                store("working_contacts", [
                    {"ends": track.ends, "point": point,
                     "overlap": (evidence.get("occlusion") or {}).get("corners_work_px"),
                     "reason": evidence["end_reasons"][1]}
                    for track, _, point, _, evidence in rows
                ])
                return rows, diagnostic

            for name in ("object_contact", "localize_native_contacts"):
                stack.enter_context(patch.object(shafts03, name, watch(name, getattr(shafts03, name))))
            stack.enter_context(patch.object(shafts03, "detect_arrow_objects", working_contacts))
            stack.enter_context(patch.object(cam05_strip, "last_strip_break",
                                             watch("last_strip_break", cam05_strip.last_strip_break)))
            original = image.shape[1::-1]
            work = working.shape[1::-1]
            candidates, diagnostic = vision.image_plane_candidates(
                working, matrix, original, work, calibration, 6, "cam05", image)
            return events, candidates, diagnostic["anchored_axes"]
    raise ValueError("Reference directed_axes did not run")


def directed_events(args, working, calibration):
    if calibration["status"] != "calibrated":
        return []
    matrix = np.asarray(calibration["work_to_normalized"]).reshape(3, 3)
    computed = reference_directed(working, matrix, args.reference_strip)
    if args.trace is None:
        return computed
    index = json.loads((args.trace / "index.json").read_bytes())
    events = []
    for record in index["records"]:
        if record["stage"] in DIRECTED_STAGES:
            value = traced_record((args.trace / record["file"]).with_suffix(""))
            events.append({"stage": record["stage"], "call": record["call"], "value": plain_value(value)})
    _, diagnostic = traced_value(args.trace, "detect_arrow_objects")
    axes = computed[-1]
    if len(axes["value"]) != diagnostic["anchored_axes"]:
        raise ValueError("directed_axes#1: re-run Reference count differs from the verified trace")
    return events + [axes]


def audit_cap_order(packets, calibration, accepted):
    """Isolate tie order on the very same Reference kernel outputs."""
    radius = np.median(np.linalg.norm(np.array(calibration["outline_original_px"]) -
                                     calibration["center_original_px"], axis=1))
    proposals, legacy = [], []
    first = True
    for call, (points, direction, diameter, values, outer, top) in enumerate(packets, 1):
        valid = np.flatnonzero(values >= 0)
        old = valid[np.argsort(values[valid], kind="stable")[-16:]]
        if first and not np.array_equal(old, top):
            i = int(np.flatnonzero(old != top)[0])
            print(f"first legacy difference caps#{call}.top16[{i}], valid={len(valid)}, "
                  f"overlap={len(set(old) & set(top))}/{len(top)}")
            for label, selection in (("Reference", top), ("index", old)):
                j = selection[i]
                print(f"  {label}: index={j} xy={points[j].tolist()} merit={values[j]}")
            first = False
        for order, output in ((top, proposals), (old, legacy)):
            output.extend((float(values[j]), points[j], direction, diameter, outer, call, int(j)) for j in order)

    def suppress(rows):
        kept = []
        for row in sorted(rows, key=lambda item: -item[0]):
            _, p, v, d, outer, _, _ = row
            if any(np.linalg.norm(p - q[1]) < 2 * max(d, q[3]) for q in kept):
                continue
            if abs((outer - p) @ np.array([-v[1], v[0]])) <= max(3 * d, .12 * radius):
                kept.append(row)
        return kept

    current, old = suppress(proposals), suppress(legacy)
    if plain_value([row[:5] for row in current]) != plain_value(accepted):
        raise ValueError("audit suppression does not reproduce Reference inspect")
    for i, (a, b) in enumerate(zip_longest(current, old)):
        if a is None or b is None or a[-2:] != b[-2:]:
            print(f"first accepted proposal difference inspect#1[{i}]")
            for label, row in (("Reference", a), ("index", b)):
                if row is not None:
                    print(f"  {label}: caps#{row[5]} index={row[6]} xy={row[1].tolist()} merit={row[0]}")
            break
    return [row[:5] for row in old]


def check_cap_packets(stage_dir, audit):
    gray, dark, packets = audit
    compare("caps", "gray", (stage_dir / "ridge-gray.f32").read_bytes(), gray, "<f4")
    compare("caps", "dark", (stage_dir / "ridge-soft-dark.f32").read_bytes(), dark, "<f4")
    check = stage_comparator(directed=True)
    counts = []
    with (stage_dir / "caps.bin").open("rb") as stream:
        for call, (points, direction, diameter, values, _, top) in enumerate(packets, 1):
            stage = f"caps#{call}"
            header = stream.read(32)
            if len(header) != 32:
                raise ValueError(f"{stage}: missing packet header")
            n, k, vx, vy, flank = struct.unpack("<II3d", header)
            check(stage + ".count", n, len(points))
            check(stage + ".direction", [vx, vy], direction.tolist())
            check(stage + ".flank", flank, diameter * .5 + 1.6)
            compare(stage, "xy", stream.read(n * 8), points, "<i4")
            compare(stage, "merits", stream.read(n * 4), values, "<f4")
            check(stage + ".selected", k, len(top))
            compare(stage, "top16", stream.read(k * 4), top, "<i4")
            counts.append(int(np.count_nonzero(values >= 0)))
        if stream.read(1):
            raise ValueError("caps: unexpected trailing packet")
    print(f"caps: gray/dark, xy, merits and ordered top16 bitwise equal, valid per call={counts}")


def effective_ridge(args, image, calibration, cv):
    import bundle_review
    import contact_review

    if np.__version__ != "2.2.6":
        raise ValueError(f"effective inspect uses NumPy 2.2.6 argsort; found {np.__version__}")

    f32 = np.ctypeslib.ndpointer(dtype=np.float32, flags="C_CONTIGUOUS")
    f64 = np.ctypeslib.ndpointer(dtype=np.float64, flags="C_CONTIGUOUS")
    i32 = np.ctypeslib.ndpointer(dtype=np.int32, flags="C_CONTIGUOUS")
    c_int, c_double = ctypes.c_int, ctypes.c_double
    contact = ctypes.CDLL(str(args.reference_caps))
    contact.caps.argtypes = [f32, f32, c_int, c_int, i32, c_int, c_double, c_double, c_double, f32]
    contact.caps.restype = None
    compiled = ctypes.CDLL(str(args.reference_track))
    compiled.track.argtypes = [f32, f64, f64, f64, *([c_int] * 3), *([c_double] * 8), f64, i32, f64]
    compiled.track.restype = c_int

    packets = []

    def watched_seeds():
        nonlocal outer
        for seed in seeds:
            outer = np.array(seed["shaft_ends"][0]["original_px"])
            yield seed

    def kernel(gray, dark, points, direction, diameter):
        values = np.empty(len(points), np.float32)
        contact.caps(gray, dark, gray.shape[1], gray.shape[0], np.ascontiguousarray(points, dtype=np.int32),
                     len(points), *direction, diameter * .5 + 1.6, values)
        if args.audit_caps:
            valid = np.flatnonzero(values >= 0)
            top = valid[np.argsort(values[valid])[-16:]]
            packets.append((points, direction, diameter, values, outer, top))
            args.cap_packets = gray, dark, packets
        return values

    path = args.reference / "EFFECTIVE.txt"
    module = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    module.body = [node for node in module.body if isinstance(node, ast.FunctionDef) and node.name in ("tracks", "inspect")]
    scope = dict(cv=cv, np=np, paper_maps=contact_review.paper_maps, kernel=kernel, compiled=compiled)
    exec(compile(module, str(path), "exec"), scope)
    seeds = bundle_review.paired_axes(image, calibration)
    rows = scope["tracks"](image, calibration, seeds, "soft")
    outer = None
    caps = scope["inspect"](image, calibration, watched_seeds() if args.audit_caps else seeds, "soft")
    candidates = bundle_review.reconcile(image, calibration, rows, caps)
    if args.audit_caps:
        if not packets:
            raise ValueError("no synthetic ridge caps calls")
        legacy = audit_cap_order(packets, calibration, caps)
        previous = bundle_review.reconcile(image, calibration, rows, legacy)
        for label, result in (("Reference", candidates), ("index", previous)):
            print(label, "reconcile (end, range)", plain_value([(c["end"], c["range"]) for c in result]))
    return {"paired_axes": seeds, "tracks": rows, "inspect": caps, "reconcile": candidates}


def contact_events(args, image, working, calibration, cv):
    if calibration["status"] != "calibrated":
        return [], None, []
    import vision

    matrix = np.asarray(calibration["work_to_normalized"]).reshape(3, 3)
    inverse = np.asarray(calibration["normalized_to_work"]).reshape(3, 3)
    original, work = image.shape[1::-1], working.shape[1::-1]
    native_cal = dict(calibration, original_to_normalized=np.asarray(calibration["original_to_normalized"]).reshape(3, 3),
                      center_original_px=vision.work_to_original(vision.transform(inverse, [[0, 0]])[0], original, work),
                      outline_original_px=[vision.work_to_original(point, original, work)
                                           for point in vision.transform(inverse, vision.UNIT)])
    events, candidates, anchored = reference_directed(working, matrix, args.reference_strip, image, native_cal)
    mode = "original" if anchored else "ridge"
    if args.trace:
        records = json.loads((args.trace / "index.json").read_bytes())["records"]
        captured = {(record["stage"], record["call"]): record for record in records}
        for event in events:
            key = event["stage"], event["call"]
            if key in captured:
                event["value"] = plain_value(traced_record(args.trace / captured[key]["file"]))
        snapshot = json.loads((args.trace / "result.json").read_bytes())
        if snapshot["mode"] != mode:
            raise ValueError(f"Reference rerun mode {mode} differs from verified trace {snapshot['mode']}")
        candidates = snapshot["candidates"]
    if mode == "ridge":
        ridge = ({stage: traced_value(args.trace, stage) for stage in ("paired_axes", "tracks", "inspect", "reconcile")}
                 if args.trace else effective_ridge(args, image, native_cal, cv))
        events.extend({"stage": stage, "call": 1, "value": plain_value(value)} for stage, value in ridge.items())
        candidates = plain_value(ridge["reconcile"])
    return events, mode, candidates


def check_ridge_maps(args, image, calibration, stage_dir):
    import contact_review

    if args.trace:
        rings, dark, foreign = traced_value(args.trace, "paper_maps")
    else:
        rings, dark, foreign = contact_review.paper_maps(image, {
            "original_to_normalized": np.asarray(calibration["original_to_normalized"]).reshape(3, 3)
        })
    soft = np.maximum(dark, .8 * foreign)
    for name, reference, dtype in (("ridge-rings.f64", rings, "<f8"),
                                   ("ridge-evidence.f64", soft, "<f8"),
                                   ("ridge-soft-dark.f32", soft, "<f4")):
        expected = np.asarray(reference, dtype=dtype).ravel()
        actual = np.fromfile(stage_dir / name, dtype=dtype)
        if actual.shape != expected.shape:
            raise ValueError(f"paper_maps#1 {name}: {actual.size} pixels, expected {expected.size}")
        same = np.isclose(actual, expected, rtol=1e-7, atol=1e-8, equal_nan=True)
        if not same.all():
            i = int(np.argmin(same))
            y, x = divmod(i, image.shape[1])
            raise ValueError(f"paper_maps#1 {name}[{y},{x}]: native={actual[i]!r}, reference={expected[i]!r}")
        bits = "<u8" if dtype == "<f8" else "<u4"
        differing = actual.view(bits) != expected.view(bits)
        if differing.any():
            i = int(np.argmax(differing))
            y, x = divmod(i, image.shape[1])
            print(f"paper_maps#1 {name}[{y},{x}]: first different bits within numeric tolerance", flush=True)


def check_contact_abi(reply, mode, candidates, stages, calibration):
    from core import project

    check = stage_comparator(directed=True)
    check("ABI.mode", reply["mode"], mode)
    check("ABI.status", reply["status"], "ok" if mode else "unregistered")
    check("ABI.candidates.length", len(reply["candidates"]), len(candidates))
    ridge_tracks = next((event["value"] for event in stages if event["stage"] == "tracks"), [])
    uncertainty = calibration.get("uncertainty_normalized")
    for i, (actual, expected) in enumerate(zip(reply["candidates"], candidates, strict=True), 1):
        prefix = f"ABI.candidates[{i - 1}]"
        if mode == "original":
            entry = expected["entry"]
            axis = [end["original_px"] for end in expected["shaft_ends"]]
            diagnostics = expected["shaft_diagnostics"]
            state = diagnostics["entry_state"]
            score = (expected["predicted_score"] or {}).get("points")
            bounds = expected["predicted_score_range"]
            score_range = [bounds["min"], bounds["max"]] if bounds["status"] == "bounded" else None
            point = entry["original_px"] if entry else None
            region = (expected["contact_localization"] or {}).get("bounds_original_px")
            check(f"{prefix}.regionPx", actual["regionPx"], plain_value(region))
            check(f"{prefix}.pointPaper", actual["pointPaper"], plain_value(entry["normalized"] if entry else None))
            check(f"{prefix}.uncertaintyR", actual["uncertaintyR"], uncertainty if entry else None)
            check(f"{prefix}.scoreBasis", actual["scoreBasis"], diagnostics["entry_reason"] if entry else None)
            review = diagnostics["contact_review"]
            measured_edges = review[0].get("paired_edges_original_px") if entry and review else None
            check(f"{prefix}.edgeSupportPx", actual["edgeSupportPx"],
                  plain_value(measured_edges or expected["fragments_original_px"]))
        else:
            axis = [expected["border"], expected["end"]]
            state = expected["state"]
            score = expected["estimated_score"]
            limits = expected["range"]
            score_range = [limits[0], limits[-1]] if limits else None
            point = expected["end"] if state in ("visible", "visible_unassigned", "crossing") else None
            check(f"{prefix}.regionPx", actual["regionPx"], None)
            if point is None:
                check(f"{prefix}.pointPaper", actual["pointPaper"], None)
                check(f"{prefix}.uncertaintyR", actual["uncertaintyR"], None)
                check(f"{prefix}.scoreBasis", actual["scoreBasis"], None)
            else:
                matrix = np.asarray(calibration["original_to_normalized"]).reshape(3, 3)
                paper = project(matrix, point)
                check(f"{prefix}.pointPaper", actual["pointPaper"], plain_value(paper))
                widths = {row[3] for row in ridge_tracks if row[2] == expected["border"]}
                if len(widths) != 1:
                    raise ValueError(f"{prefix}.uncertaintyR: cannot recover a unique Reference track width")
                width = next(iter(widths))
                offset = project(matrix, (point[0] + width * .5, point[1]))
                delta = uncertainty + math.dist(paper, offset)
                check(f"{prefix}.uncertaintyR", actual["uncertaintyR"], delta)
                basis = "occlusion_location" if state == "crossing" else "visible_contact"
                check(f"{prefix}.scoreBasis", actual["scoreBasis"], basis)
        for name, value in (("id", i), ("axisPx", axis), ("contactState", state), ("contactPx", point),
                            ("score", score), ("scoreRange", score_range)):
            check(f"{prefix}.{name}", actual[name], plain_value(value))


def check_preprocess(args, calibration02, image, scratch, cv, expected_status=None):
    height, width = image.shape[:2]
    scale = min(1., 1280 / max(width, height))
    work = (round(width * scale), round(height * scale))
    working = cv.resize(image, work, interpolation=cv.INTER_AREA) if scale < 1 else image
    masks = traced_value(args.trace, "color_masks") if args.trace else calibration02.color_masks(working)
    transitions = (traced_value(args.trace, "transitions") if args.trace
                   else calibration02.transitions(masks))
    samples = [calibration02.as_points(m) for m in transitions]
    expected = [
        ("work", [("work-0001.bgr", working)], "u1"),
        ("color_masks", [(f"color_masks-0001-a{i}.raw", mask) for i, mask in enumerate(masks)], "u1"),
        ("transitions", [(f"transitions-0001-a{i}.raw", mask) for i, mask in enumerate(transitions)], "u1"),
        ("boundary_samples", [
            (f"boundary_samples-0001-a{i}.raw", points[::max(1, (len(points) + 8499) // 8500)])
            for i, points in enumerate(samples)
        ], "<f8"),
    ]
    events = None
    if args.mode in ("registration", "directed", "contacts"):
        events = reference_registration(calibration02, working, (width, height), work, args.trace)
        actual_status = events[-1]["value"]["reason"] or "calibrated"
        if expected_status and actual_status != expected_status:
            raise ValueError(f"synthetic Reference outcome: expected {expected_status}, got {actual_status}")
    stage_events = None
    if args.mode == "directed":
        stage_events = directed_events(args, working, events[-1]["value"])
    elif args.mode == "contacts":
        stage_events, mode, candidates = contact_events(args, image, working, events[-1]["value"], cv)
    option = {"directed": "--directed-stages", "contacts": "--contact-stages"}.get(args.mode, "--stages")
    if args.audit_caps:
        if mode != "ridge":
            raise ValueError("synthetic cap audit requires the ridge branch")
        option = "--cap-stages"
    differences = []
    for padding in (0, 29):
        stride = width * 3 + padding
        source = scratch / f"bgr-{padding}.raw"
        with source.open("wb") as stream:
            for y, row in enumerate(image):
                stream.write(row.tobytes())
                if y < height - 1:
                    stream.write(bytes([173]) * padding)
        stage_dir = scratch / f"stages-{padding}"
        run = subprocess.run([args.replay, "frame", str(width), str(height), str(stride),
                              source, option, stage_dir], capture_output=True)
        if run.returncode:
            raise ValueError(f"native replay (padding {padding}): {run.stderr.decode(errors='replace').strip()}")
        for stage, files, dtype in expected:
            for i, (filename, reference) in enumerate(files):
                compare(stage + "#1", f"a{i}", (stage_dir / filename).read_bytes(), reference, dtype)
            print(f"{stage}#1: bitwise match (row padding {padding})")
        reply = json.loads(run.stdout)
        if events is not None:
            check_registration(stage_dir, events, reply)
        if stage_events is not None:
            def before(stage, call):
                if stage == "tracks" and call == 1:
                    check_ridge_maps(args, image, events[-1]["value"], stage_dir)
                if args.audit_caps and stage == "inspect" and call == 1:
                    check_cap_packets(stage_dir, args.cap_packets)

            try:
                check_stage_file(stage_dir / "directed.jsonl", stage_events, stage_comparator(directed=True), before)
            except ValueError as error:
                differences.append(f"padding {padding}: {error}")
            else:
                fit_calls = sum(item["stage"] == "fit_seed_ray" for item in stage_events)
                axes = next((len(item["value"]) for item in stage_events if item["stage"] == "directed_axes"), 0)
                print(f"{args.mode}: {len(stage_events)} calls, {fit_calls} ray fits, {axes} selected axes (row padding {padding})")
        if args.mode == "contacts":
            try:
                check_contact_abi(reply, mode, candidates, stage_events, events[-1]["value"])
            except ValueError as error:
                differences.append(f"ABI padding {padding}: {error}")
            else:
                print(f"ABI: mode={mode}, {len(candidates)} candidates (row padding {padding})")
    if differences:
        raise ValueError("\n".join(differences))


def check_frames(args):
    import cv2 as cv

    cv.setNumThreads(1)
    cv.ocl.setUseOpenCL(False)
    sys.path.insert(0, str(args.reference / "src"))
    import calibration02

    if args.trace:
        check_preprocess(args, calibration02, traced_value(args.trace, "decode"), args.scratch, cv)
        return
    cases = {"single": "calibrated", "empty": "no_supported_arc_model", "multiple": "multiple_supported_targets"}
    if args.mode == "directed":
        cases = {"directed": "calibrated", "empty": "no_supported_arc_model"}
    if args.mode == "contacts":
        cases = {"directed": "calibrated", "ridge": "calibrated", "empty": "no_supported_arc_model"}
        if args.audit_caps:
            cases = {"ridge": "calibrated"}
    for scene, outcome in cases.items():
        if args.mode == "preprocess" and scene != "single":
            continue
        scratch = args.scratch / scene
        scratch.mkdir()
        print(f"synthetic {scene}", flush=True)
        check_preprocess(args, calibration02, synthetic_image(scene, cv), scratch, cv, outcome)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    kernels = modes.add_parser("kernels")
    kernels.add_argument("traces", type=Path, nargs="+")
    preprocess = modes.add_parser("preprocess")
    registration = modes.add_parser("registration")
    directed = modes.add_parser("directed")
    contacts = modes.add_parser("contacts")
    parser.set_defaults(audit_caps=False)
    contacts.add_argument("--audit-caps", action="store_true", help="compare synthetic ridge packets before suppression")
    for mode in (directed, contacts):
        mode.add_argument("--reference-strip", type=Path, required=True,
                          help="Reference native/strips.c compiled as a local shared library")
    contacts.add_argument("--reference-caps", type=Path, help="Reference contact_kernel shared library for synthetic ridge")
    contacts.add_argument("--reference-track", type=Path, help="Reference track_kernel shared library for synthetic ridge")
    for mode in (preprocess, registration, directed, contacts):
        mode.add_argument("--reference", type=Path, required=True)
        mode.add_argument("--trace", type=Path)
    for mode in (kernels, preprocess, registration, directed, contacts):
        mode.add_argument("--replay", type=Path, required=True)
        mode.add_argument("--scratch", type=Path, required=True, help="new directory under task TEMP/cache")
    args = parser.parse_args()
    if args.audit_caps and args.trace:
        parser.error("--audit-caps is for the synthetic ridge only")
    args.replay = args.replay.resolve(strict=True)
    if args.mode in ("directed", "contacts"):
        args.reference_strip = args.reference_strip.resolve(strict=True)
    if args.mode == "contacts" and args.trace is None:
        if not (args.reference_caps and args.reference_track):
            parser.error("synthetic contacts requires --reference-caps and --reference-track")
        args.reference_caps = args.reference_caps.resolve(strict=True)
        args.reference_track = args.reference_track.resolve(strict=True)
    args.scratch.mkdir()
    try:
        if args.mode == "kernels":
            check_kernels(args)
        else:
            check_frames(args)
    except (ImportError, ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        print(f"first difference or blocked stage: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
