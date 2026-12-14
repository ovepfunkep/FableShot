"""Host-only comparison. Never reads photos or writes experiment outputs."""
import argparse
import json
from pathlib import Path
import subprocess

import cv2 as cv
import numpy as np

import single
from profile_tone import power
from test_paper import sheet


def cases():
    image = sheet()
    yield 'blank', image * 0
    for name in ('print', 'worn', 'patch'):
        if name == 'worn':
            for p in [(153, 170), (290, 223), (196, 254), (281, 381)]:
                cv.circle(image, p, 4, (5, 2, 0), -1)
        if name == 'patch':
            cv.rectangle(image, (260, 260), (290, 266), (15, 15, 15), -1)
        for gamma in (.75, 1, 4 / 3):
            yield f'{name}-{gamma:g}', power(image, gamma)


def compare(probe, binaries):
    cv.setNumThreads(1)
    single.BIN = binaries
    arc = single.load(binaries / 'visibility.dll')
    for name, image in cases():
        expected = single.recognize(image, arc)
        run = subprocess.run([probe], input=image.tobytes(), stdout=subprocess.PIPE, check=True, timeout=60)
        actual = json.loads(run.stdout)
        if (actual['manualReview'] is not True or actual['status'] != expected['status'] or
                actual['attempts'] != len(expected['attempts'])):
            raise AssertionError(f'{name}: status, manual review or attempts differ')
        if expected['H'] is None:
            if actual['H'] is not None:
                raise AssertionError(f'{name}: unexpected registration')
        else:
            np.testing.assert_allclose(actual['H'], expected['H'], rtol=0, atol=1e-10, err_msg=name)
        for group in ('proposals', 'pending'):
            xy = [item['xy'] for item in expected[group]]
            np.testing.assert_allclose(actual[group], xy, rtol=0, atol=1e-7, err_msg=f'{name} {group}')
        print(name, actual['status'], len(actual['proposals']), len(actual['pending']))


if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('probe', type=Path)
    args.add_argument('binaries', type=Path)
    options = args.parse_args()
    compare(options.probe.resolve(strict=True), options.binaries.resolve(strict=True))
