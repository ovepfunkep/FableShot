"""Build synthetic, profile-specific inputs for replay-host.ps1 -Profiles."""
import json
from pathlib import Path
import sys

lab = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(lab / "experiments/score06"))
from test_target_profile import profile_cases, sheet, target
from target_profile import FACES


def generate():
    root = lab / ".cam05-local/score06-profiles"
    root.mkdir(exist_ok=True, parents=True)
    rows = []
    for n, (spec, face, image, codes) in enumerate(profile_cases(), 1):
        height, width = image.shape[:2]
        image.tofile(root / f"{n}.bgr")
        rows.append(dict(ordinal=n, width=width, height=height, target=spec,
                         margin=200*spec["shaftDiameterMm"]/spec["diameterMm"],
                         vertical=face.vertical, rim=face.outer, inner=face.inner, codes=codes,
                         contacts=[[240+60*i, 240+480*i] for i in range(3)] if face.vertical else [[419, 450]]))
    for name, diameter, image, status in (
        ("wa-outdoor-full-v1", 1220, sheet(200, arrows=False), "check_manually"),
        ("wa-indoor-triple-inner-v1", 600, sheet(100, True, False), "check_manually"),
        ("wa-outdoor-six-v1", 800, sheet(120, arrows=False), "check_manually"),
        ("wa-indoor-triple-x-v1", 400, sheet(100, True)[:960], "registration_failed"),
        ("wa-indoor-five-outer-v1", 400, sheet(100, True), "registration_failed"),
        ("wa-indoor-five-outer-v1", 600, sheet(120), "registration_failed"),
        ("wa-outdoor-six-v1", 800, sheet(100), "registration_failed"),
        ("wa-indoor-outer-v1", 400, sheet(100, True), "registration_failed"),
    ):
        n = len(rows)+1
        face = FACES[name]
        image.tofile(root / f"{n}.bgr")
        rows.append(dict(ordinal=n, width=image.shape[1], height=image.shape[0], target=target(name, diameter),
                         margin=1200/diameter, vertical=face.vertical, rim=face.outer, inner=face.inner,
                         contacts=[], codes=[], status=status))
    (root / "baseline.json").write_text(json.dumps(dict(rows=rows)), encoding="utf-8")


if __name__ == "__main__":
    generate()
