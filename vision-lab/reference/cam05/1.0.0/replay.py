"""Reproduce the directed benchmark. All per-image outputs are local."""
import argparse
from contextlib import ExitStack
from dataclasses import fields, is_dataclass
from hashlib import sha256
import json
from pathlib import Path
import sys
from time import perf_counter
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "native")]
import cv2 as cv
import numpy as np
import bundle_review as br
import calibration02
import cam05_strip
import fast
import shafts03
import vision


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                      allow_nan=False).encode("utf-8")


class Trace:
    def __init__(self, path):
        self.path = path
        self.counts = {}
        self.records = []

    def store(self, stage, value):
        number = self.counts.get(stage, 0) + 1
        self.counts[stage] = number
        prefix = f"{stage}-{number:04d}"
        arrays = {}

        def pack(obj):
            if isinstance(obj, np.ndarray):
                key = f"a{len(arrays)}"
                arrays[key] = obj
                return {"array": key, "dtype": obj.dtype.str, "shape": list(obj.shape),
                        "sha256": sha256(obj.tobytes(order="C")).hexdigest()}
            if isinstance(obj, np.generic):
                return pack(obj.item())
            if is_dataclass(obj):
                return {f.name: pack(getattr(obj, f.name)) for f in fields(obj)}
            if isinstance(obj, (tuple, list)): return [pack(item) for item in obj]
            if isinstance(obj, dict): return {str(k):pack(v) for k,v in obj.items()}
            if isinstance(obj, float) and not np.isfinite(obj): return str(obj)
            return obj

        data = canonical(pack(value))
        (self.path / (prefix + ".json")).write_bytes(data)
        if arrays: np.savez(self.path / (prefix + ".npz"), **arrays)
        self.records.append({"stage":stage,"call":number,"file":prefix+".json",
                             "digest":sha256(data).hexdigest()})

    def watch(self, stack, module, name, generator=False):
        original = getattr(module, name)
        def wrapped(*args, **kwargs):
            result = original(*args, **kwargs)
            if generator: result = list(result)
            self.store(name, result)
            return iter(result) if generator else result
        stack.enter_context(patch.object(module, name, wrapped))

    def install(self, stack):
        for module, names in [
            (calibration02, "color_masks transitions seed_models fit calibrate"),
            (shafts03, "tail_seeds compact_collar collar_seeds tail_spine fit_seed_ray detect_shafts detect_arrow_objects localize_native_contacts"),
            (cam05_strip, "last_strip_break"),
            (br, "paired_axes tracks inspect reconcile")]:
            for name in names.split(): self.watch(stack, module, name)
        self.watch(stack, shafts03, "directions_from_seed", generator=True)

    def kernel(self, stack, library, name, input_indices, outputs):
        invoke = getattr(library, name)
        checks = []
        def capture(*args):
            ret = invoke(*args)
            arrays = {key:np.asarray(args[i])[:ret] if name=="track" else np.asarray(args[i])
                      for key,i in outputs.items()}
            if not checks:
                self.store(name+"_sample",{"inputs":{i:args[i] for i in input_indices},
                                          "outputs":arrays,"return":ret})
            checks.append(sha256(b"".join(arr.tobytes() for arr in arrays.values())).hexdigest())
            return ret
        stack.enter_context(patch.object(library,name,capture))
        stack.callback(lambda:self.store(name+"_calls",checks))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("photo", type=Path)
    parser.add_argument("output", type=Path, help="new directory outside the package")
    parser.add_argument("--trace", action="store_true")
    parser.add_argument("--expect",type=Path,help="local previous result with mode and candidates")
    args = parser.parse_args()
    output = args.output.resolve()
    if output.is_relative_to(ROOT): parser.error("Choose a private output outside the reference")
    output.mkdir(parents=True,exist_ok=False)
    cv.setNumThreads(1)
    cv.ocl.setUseOpenCL(False)
    trace = Trace(output)
    with ExitStack() as stack:
        fast.install(stack)
        fast.install_strips(stack)
        fast.install_tracks(stack)
        fast.install_directed(stack)
        stack.enter_context(patch.object(shafts03,"detect_shafts",lambda *a:([],{
            "line_proposals":0,"supported_fragments":0,"rejection_events":{}})))
        # Dynamic speed functions have their own globals. Observe maps there
        # before wrapping the outer functions.
        if args.trace:
            trace.kernel(stack,fast.lib,"caps",range(9),{"scores":9})
            strip_lib=inspect_closure(shafts03.strip_response,"compiled")
            trace.kernel(stack,strip_lib,"strip",range(7),{"strength":7,"chosen":8})
            trace.kernel(stack,br.tracks.__globals__["compiled"],"track",range(15),
                         {"indices":16,"merits":17})
            for func in (br.tracks,br.inspect):
                scope=func.__globals__
                original=scope["paper_maps"]
                def maps(*a, _original=original):
                    result=_original(*a)
                    trace.store("paper_maps",result)
                    return result
                stack.enter_context(patch.dict(scope,{"paper_maps":maps}))
            trace.install(stack)
        base_analyze=br.analyze
        calibration={}
        def analyze(*a,**kw):
            result=base_analyze(*a,**kw)
            calibration.update(result["calibration"])
            if args.trace:
                # Exclude non-repeatable timing measurements from stage identity.
                trace.store("analyze",{k:v for k,v in result.items() if k not in ("timing_ms","assets")})
            return result
        stack.enter_context(patch.object(br,"analyze",analyze))
        start=perf_counter()
        image,frame=vision.read_media(args.photo,0)
        if args.trace: trace.store("decode",image)
        mode,rows=br.review_photo(image,frame)
        duration=perf_counter()-start
    result={"mode":mode,"candidates":rows}
    payload=canonical(result)
    (output/"result.json").write_bytes(payload)
    (output/"calibration.json").write_bytes(canonical(calibration))
    if args.expect:
        old=json.loads(args.expect.read_text(encoding="utf-8-sig"))
        if mode!=old["mode"] or rows!=old["candidates"]:
            raise RuntimeError("Result differs from supplied pre-package observation")
    info={"photo_sha256":sha256(args.photo.read_bytes()).hexdigest(),"size":list(image.shape[1::-1]),
          "mode":mode,"count":len(rows),"result_sha256":sha256(payload).hexdigest(),
          "trace":args.trace,"seconds":duration,"stages":trace.counts}
    (output/"index.json").write_bytes(canonical({"run":info,"records":trace.records}))
    print(json.dumps(info))

def inspect_closure(function,name):
    import inspect
    return inspect.getclosurevars(function).nonlocals[name]

if __name__=="__main__": main()
