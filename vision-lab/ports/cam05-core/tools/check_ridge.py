"""Optional owner-local cross-check of native tracks/caps with Reference 1.0.0."""
import hashlib
import json
from pathlib import Path
import sys

import cv2 as cv
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "reference/cam05/1.0.0/src"))
from bundle_review import reconcile


def check(image, run):
    # Hold the hypotheses and calibration fixed to isolate the last two stages.
    cal = {"original_to_normalized": np.array(run["matrix"]).reshape(3, 3),
           "uncertainty_normalized": run["uncertainty"]}
    tracks = [(m, np.array(p, float), np.array(b, float), d, np.array(v, float))
              for m, p, b, d, v in run["tracks"]]
    caps = [(rank, np.array(p), np.array(v, float), d, np.array(b, float))
            for rank, p, v, d, b in run["caps"]]
    reference = reconcile(image, cal, tracks, caps)
    matches = len(reference) == len(run["final"]) and all(
        a["state"] == b["state"] and np.allclose(a["border"], b["border"], rtol=0, atol=1e-7)
        and np.allclose(a["end"], b["end"], rtol=0, atol=1e-7)
        for a, b in zip(reference, run["final"]))
    # With one track, the reference returns the actual winner before overlap.
    # Removing that cap and rerunning reveals the next choice under the same cost.
    def winner(track, excluded=None):
        subset = [cap for i, cap in enumerate(caps) if i != excluded]
        row, = reconcile(image, cal, [track], subset)
        if row["state"] == "visible":
            return next(i for i, cap in enumerate(caps) if np.array_equal(cap[1], row["end"]))
        return None

    choices = []
    for i, track in enumerate(tracks):
        first = winner(track)
        second = winner(track, first) if first is not None else None
        choices.append({"track": i, "beforeOverlap": first, "withoutWinner": second})
    return {"matchesFinalGeometry": matches, "choices": choices,
            "final": [{k: row[k] for k in ("border", "end", "state")} for row in reference]}


if __name__ == "__main__":
    packet = json.load(sys.stdin)
    image = cv.imdecode(np.frombuffer(Path(sys.argv[1]).read_bytes(), np.uint8),
                        cv.IMREAD_COLOR | cv.IMREAD_IGNORE_ORIENTATION)
    if image is None or hashlib.sha256(image.tobytes()).hexdigest() != packet["bgrSha256"]:
        raise ValueError("Reference decoder BGR mismatch")
    json.dump(check(image, packet["run"]), sys.stdout, allow_nan=False)
