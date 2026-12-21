"""Read-only comparison of the Android probe against saved Lab shaft measurements."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys

import cv2 as cv
import numpy as np

LAB = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(LAB / 'experiments/score06'))
from capture import decode, read
from regression_inputs import OUTPUT, collect
from single import recognize
from target_profile import FACES


def compare(reference, reply):
    """Match ordered camera contacts, including duplicate scores and manual questions."""
    layout = reference.get('registration', 'classic')
    if reply['registration'] != ('outer_rings' if layout == 'alternate_rings' else layout):
        return 'layout'
    if not reference.get('profileMismatch') and reply['status'] != reference['status']:
        return 'status'
    if reply['pending'] or reply['pendingDetails'] or reference['pending']:
        return 'unexpected reserve marks'
    marks = reference['proposals']
    if not len(marks) == len(reply['proposals']) == len(reply['details']):
        return 'count'
    for key in ('H', 'spotMatrices'):
        a, b = reference.get(key), reply.get(key)
        if (a is None) != (b is None) or (a is not None and not np.allclose(a, b, atol=1e-10, rtol=0)):
            return key
    matrices = reply.get('spotMatrices', [reply['H']])
    for i, (mark, xy, info) in enumerate(zip(marks, reply['proposals'], reply['details'])):
        if info.get('spot') != mark.get('spot'):
            return f'spot {i}'
        inv = np.linalg.inv(np.array(matrices[info.get('spot', 0)]).reshape(3, 3))
        p = inv @ [xy[0]/200, xy[1]/200, 1.]
        if np.linalg.norm(p[:2]/p[2] - mark['pt']) > 1e-5:
            return f'position {i}'
        if info['positionUncertain'] != mark.get('positionUncertain', False):
            return f'uncertainty {i}'
        bounds = list(info['range'])
        # Android encodes the outside choice as [0, floor]. Lab keeps the
        # printed grade and exposes the miss as a separate checkOutside flag.
        if layout in ('spot', 'triple', 'six'):
            floor = 5 if layout == 'six' else 6
            outside = bounds == [0, floor]
            if outside != mark.get('checkOutside', False):
                return f'outside {i}'
            if outside:
                bounds[0] = floor
        if mark['score'] != info['score'] or mark['range'] != bounds:
            return f'grade or question {i}'
    return None


def replay(probe, row, photo):
    image = decode(photo['raw'])
    height, width = image.shape[:2]
    spec = photo.get('target') or {}
    face = FACES.get(spec.get('profileId'))
    margin = 200*spec.get('shaftDiameterMm', 6)/spec.get('diameterMm', 400)
    saved = row['shafts']
    layout = saved['registration']
    printed = layout if layout in ('spot', 'six', 'triple') else 'full'
    selected = ('triple' if face.vertical else 'six' if face.outer == 120 else
                'spot' if face.outer == 100 else 'full') if face else printed

    def native(shape):
        command = [probe, str(width), str(height), shape, str(margin)]
        if face and face.inner:
            command.append('inner')
        return json.loads(subprocess.check_output(command, input=image.tobytes(), timeout=90))

    mismatch = face is not None and selected != printed and saved['H'] is not None
    if mismatch:
        # First enforce the actual training settings. Only the second, explicitly
        # diagnostic pass uses the print geometry recorded by the Lab.
        rejected = native(selected)
        if rejected['status'] != 'registration_failed' or rejected['proposals']:
            raise AssertionError(f"{row['ordinal']}: incompatible print accepted")
    reply = native(printed if mismatch else selected)
    reason = compare(saved, reply)
    reference = saved
    if reason:
        # A saved row can predate a numerical tie-break. Recheck only that
        # difference on the original BGR, without touching the user's report.
        reference = recognize(image, None, shafts_only=True, inspect_shafts=True, target=spec or None)
        error = compare(reference, reply)
        if error:
            raise AssertionError(f"{row['ordinal']}: {error} (cache: {reason})")
        print(f"{row['ordinal']}: refreshed {reason}", flush=True)
    return len(reference['proposals']), mismatch, bool(reason), reply['status']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('probe', type=Path)
    parser.add_argument('--jobs', type=int, default=2)
    parser.add_argument('--frames', type=int, nargs='+')
    args = parser.parse_args()
    cv.setNumThreads(1)
    probe = args.probe.resolve(strict=True)
    rows = read(OUTPUT/'regression.json')['rows']
    if args.frames:
        rows = [r for r in rows if r['ordinal'] in args.frames]
        if len(rows) != len(set(args.frames)):
            parser.error('Frame missing from active report')
    if not rows:
        parser.error('Empty report')
    photos = {p['sha']: p for p in collect(Path.home()/'Downloads', allowed={r['sha'] for r in rows})[0]}
    with ThreadPoolExecutor(args.jobs) as pool:
        results = list(pool.map(lambda row: replay(probe, row, photos[row['sha']]), rows))
    counts, mismatches, refreshed, status = zip(*results)
    print(dict(frames=len(rows), contacts=sum(counts), mismatchedProfiles=sum(mismatches),
               refreshed=sum(refreshed), failedRegistration=status.count('registration_failed'),
               empty=status.count('check_manually')))


if __name__ == '__main__':
    main()
