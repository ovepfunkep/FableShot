"""Single-photo runner. Requires only local binaries and the photograph."""
import argparse
import json
from pathlib import Path
import subprocess
from time import perf_counter

import cv2 as cv
import numpy as np

from native_arc import load
from stable import analyze

BIN = Path(__file__).resolve().parents[2] / '.cam05-local/deep-score06'


def power(image, exponent):
    return cv.LUT(image, np.rint(255 * (np.arange(256) / 255) ** exponent).astype(np.uint8))


def register(image):
    height, width = image.shape[:2]
    attempts = []
    for gamma in (1., 4/3, .75):
        attempt = image if gamma == 1 else power(image, gamma)
        run = subprocess.run([BIN / 'register.exe', str(width), str(height)],
                             input=attempt.tobytes(), capture_output=True, timeout=30)
        if run.returncode:
            raise RuntimeError(f"Geometry helper failed {run.returncode}: {run.stderr[:300]!r}")
        result = json.loads(run.stdout)
        attempts.append(dict(gamma=gamma, ms=result['ms']))
        if result['H'] is not None:
            return attempt, result['H'], attempts
    return None, None, attempts


def recognize(image, arc):
    start = perf_counter()
    adjusted, h, trials = register(image)
    registered = perf_counter()
    if h is None:
        return dict(status='registration_failed', proposals=[], pending=[], manualReview=True,
                    H=None, attempts=trials, ms=(registered - start) * 1000)
    row = analyze(adjusted, h, arc)
    accepted = row['focused']
    pending = [p for p in row['review'] if not any(q['pt'] == p['pt'] for q in accepted)]
    for p in accepted + pending:
        p['scoreAmbiguous'] = p['range'][0] != p['range'][1]
    return dict(status=row['status'] if accepted else 'check_manually',
                proposals=accepted, pending=pending, manualReview=True,
                H=h, attempts=trials, wallRegistrationMS=(registered - start) * 1000,
                paperMS=row['ms'], ms=(perf_counter()-start)*1000)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('photo', type=Path)
    opt = parser.parse_args()
    cv.setNumThreads(1)
    photo = cv.imdecode(np.frombuffer(opt.photo.read_bytes(), np.uint8), cv.IMREAD_COLOR)
    if photo is None:
        parser.error('Cannot decode image')
    print(json.dumps(recognize(photo, load(BIN / 'visibility.dll')), allow_nan=False, indent=2))
