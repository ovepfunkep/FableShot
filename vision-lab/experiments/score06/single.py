"""Single-photo runner. Requires only local binaries and the photograph."""
import argparse
from functools import lru_cache, partial
import json
from pathlib import Path
import subprocess
from time import perf_counter

import cv2 as cv
import numpy as np

from native_arc import load
from profile_tone import balance_paper, normalize, power, verify_centres
from stable import analyze

BIN = Path(__file__).resolve().parents[2] / '.cam05-local/deep-score06'


@lru_cache(maxsize=1)
def _compact_arc():
    return load(BIN / 'visibility.dll', compact=True)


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


def recognize(image, arc, *, tone=True, rings=False, shafts_only=False):
    start = perf_counter()
    if rings or shafts_only:
        from paper import arc_measure
        from print_peaks import enough_detail, print_peaks
        from ring_registration import matches_rings, register_outer_rings, register_rings
        from shaft_marks import shaft_marks, torn_print

        balanced = balance_paper(image)
        matrix = register_rings(balanced)
        registration = 'rings' if matrix is not None else 'outer_rings'
        outer = None
        if matrix is None:
            outer = matrix = register_outer_rings(balanced, prefer_complete=shafts_only)
            # A torn sheet may lose an outer contour with a small exposure
            # change. Only use the retry for shafts, after checking the fit
            # against the original colours. Keep the usual fallback intact.
            if matrix is None:
                retry = register_outer_rings(power(balanced, .75), prefer_complete=shafts_only)
                if retry is not None and matches_rings(balanced, retry):
                    matrix = retry
        marks = None
        if matrix is not None and (shafts_only or torn_print(balanced, matrix)):
            registered = perf_counter()
            marks = shaft_marks(balanced, matrix, patterned=shafts_only)
        # A direct shaft experiment must never silently score holes.
        if shafts_only and matrix is None:
            return dict(status='registration_failed', proposals=[], pending=[], manualReview=True,
                        H=None, attempts=[], ms=(perf_counter()-start)*1000)
        if shafts_only:
            marks = marks or []
        if marks is None:
            compact = _compact_arc() if arc is not None else partial(arc_measure, radii=(5, 7, 10, 14))
        if marks is None and registration == 'outer_rings':
            adjusted, h, trials = register(image)
            if h is None:
                # With only one usable calibration retain the wider context.
                matrix, compact = outer, None
            elif outer is not None and enough_detail(outer):
                matrix = outer
            else:
                # The classic fallback can include several sheets or the frame
                # around them. Recheck an overflowing list on one verified face.
                classic = _classic(adjusted, h, trials, start, arc, tone)
                if len(classic['proposals']) <= 6:
                    return classic
                if outer is not None:
                    matrix, registration = outer, 'outer_rings'
                elif matches_rings(balanced, h):
                    matrix, registration = np.asarray(h).reshape(3, 3), 'verified_rings'
                else:
                    # Preserve the evidence without scoring an unverified sheet.
                    return dict(classic, status='check_manually', proposals=[],
                                pending=classic['proposals'] + classic['pending'])
        if matrix is not None:
            if marks is not None:
                accepted, pending = marks, []
                diagnostics = {} if shafts_only else dict(damageAdjusted=True)
            else:
                registered = perf_counter()
                diagnostics = {}
                accepted, pending = print_peaks(balanced, matrix, arc, compact=compact,
                                                outer=registration != 'rings', diagnostics=diagnostics)
            end = perf_counter()
            return dict(status='ok' if accepted else 'check_manually', manualReview=True,
                        H=matrix.reshape(-1).tolist(), proposals=accepted, pending=pending, additional=[],
                        registration=registration, balanced=balanced is not image,
                        wallRegistrationMS=(registered - start) * 1000,
                        paperMS=(end - registered) * 1000, ms=(end - start) * 1000, **diagnostics)
    else:
        adjusted, h, trials = register(image)
    return _classic(adjusted, h, trials, start, arc, tone)


def _classic(adjusted, h, trials, start, arc, tone):
    registered = perf_counter()
    if h is None:
        return dict(status='registration_failed', proposals=[], pending=[], manualReview=True,
                    H=None, attempts=trials, ms=(registered - start) * 1000)
    if tone:
        adjusted, gamma = normalize(adjusted, h)
    row = analyze(adjusted, h, arc)
    accepted = verify_centres(adjusted, h, row) if tone else row['focused']
    pending = [p for p in row['review'] if not any(q['pt'] == p['pt'] for q in accepted)]
    for p in accepted + pending:
        p['scoreAmbiguous'] = p['range'][0] != p['range'][1]
    return dict(status=row['status'] if accepted else 'check_manually', gamma=gamma if tone else 1.,
                proposals=accepted, pending=pending, manualReview=True,
                H=h, attempts=trials, wallRegistrationMS=(registered - start) * 1000,
                paperMS=(perf_counter()-registered)*1000, ms=(perf_counter()-start)*1000)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('photo', type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--no-tone', action='store_true', help='Disable profile-specific tone and centre checks')
    modes.add_argument('--rings', action='store_true', help='Try the experimental colour ring and print fit first')
    modes.add_argument('--shafts', action='store_true', help='Use visible shafts only, including on intact paper')
    opt = parser.parse_args()
    cv.setNumThreads(1)
    photo = cv.imdecode(np.frombuffer(opt.photo.read_bytes(), np.uint8), cv.IMREAD_COLOR)
    if photo is None:
        parser.error('Cannot decode image')
    arc = None if opt.shafts else load(BIN / 'visibility.dll')
    print(json.dumps(recognize(photo, arc, tone=not opt.no_tone, rings=opt.rings, shafts_only=opt.shafts),
                     allow_nan=False, indent=2))
