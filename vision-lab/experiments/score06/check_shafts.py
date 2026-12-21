"""Reproducible shaft-only evaluation. All 30 images are synthetic, in memory."""
import argparse
import math

import cv2 as cv
import numpy as np

from metrics import evaluate, stats
from profile_tone import power
from score import grade, paper_mm
from single import recognize
from test_shaft_marks import MATRIX, picture


def scene(seed, count):
    rng = np.random.default_rng(seed)
    black = (21, 19, 18)
    palette = [black, (228, 233, 238), (192, 48, 37), (31, 177, 35), (30, 155, 220),
               (168, 65, 194), (90, 74, 45)]
    image = picture(torn=seed % 2 == 0)
    hits = []
    angle = rng.uniform(-math.pi, math.pi)
    for k in range(count):
        theta = angle + k * 2 * math.pi / count + rng.uniform(-.08, .08)
        origin = np.array([500, 500]) + rng.uniform(393, 537) * np.array([math.cos(theta), math.sin(theta)])
        theta += rng.uniform(-.16, .16)
        tip = np.array([500, 500]) + rng.uniform(80, 184) * np.array([math.cos(theta), math.sin(theta)])
        normal = np.array([tip[1]-origin[1], origin[0]-tip[0]])
        normal /= np.linalg.norm(normal)
        radius = rng.uniform(5.5, 8.5)
        rear = radius * rng.uniform(1.6, 2.4)
        colour = palette[(seed + 3*k) % len(palette)]
        polygon = [origin-rear*normal, origin+rear*normal, tip+radius*normal, tip-radius*normal]
        cv.fillConvexPoly(image, np.rint(polygon).astype(np.int32), colour, lineType=cv.LINE_AA)
        rim = black if rng.random() < .5 else colour
        cv.circle(image, tuple(tip.round().astype(int)), round(radius), rim, -1, cv.LINE_AA)
        xy = paper_mm(MATRIX, tip)
        # Keep the lab's nominal 6 mm scoring profile, even when the rendered
        # edge width varies. The truth is the unrounded centre on the sheet.
        hits.append(dict(xy=xy, target=[grade(math.hypot(*xy))]*2, precision='exact'))
    corners = np.float32([[0, 0], [999, 0], [999, 999], [0, 999]])
    zoom = rng.uniform(.52, 1.12)
    target = 500 + (corners-500) * zoom + rng.uniform(-39, 39, (4, 2))
    warp = cv.getPerspectiveTransform(corners, np.float32(target))
    framed = cv.warpPerspective(image, warp, (1000, 1000), borderValue=(174, 183, 187))
    framed = cv.GaussianBlur(framed, (5, 5), rng.uniform(.5, 1.3))
    framed = power(framed, rng.uniform(.86, 1.18))
    ok, jpeg = cv.imencode('.jpg', framed, [cv.IMWRITE_JPEG_QUALITY, int(rng.integers(77, 96))])
    if not ok:
        raise RuntimeError('Synthetic JPEG encoding failed')
    return cv.imdecode(jpeg, cv.IMREAD_COLOR), MATRIX @ np.linalg.inv(warp), hits


def main(*, inspect_shafts=False):
    cv.setNumThreads(1)
    records = []
    covered = complete = 0
    elapsed = []
    for index in range(30):
        image, truth_matrix, hits = scene(18122026 + index, 1 + index % 10)
        result = recognize(image, None, shafts_only=True, inspect_shafts=inspect_shafts)
        elapsed.append(result['ms'])
        # Use the known projection only for spatial evaluation. Scores and
        # questions must come from the detector's own independently fitted H.
        pred = [dict(p, xy=paper_mm(truth_matrix, p['pt'])) for p in result['proposals']]
        record = evaluate(pred, hits, gate=10)
        records.append(record)
        complete += int(not record['fp'] and not record['fn'])
        for pair in record['pairs']:
            low, high = pred[pair['pred']]['range']
            covered += int(low <= hits[pair['truth']]['target'][0] <= high)
    print('All contacts on', complete, 'of', len(records), 'synthetic images')
    print(stats(records))
    print('Nominal score within proposed range:', covered)
    print('ms per photo (mean, min, max):', *(round(v, 1) for v in (np.mean(elapsed), min(elapsed), max(elapsed))))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inspect-shafts', action='store_true', help='Enable the additional contact checks')
    main(inspect_shafts=parser.parse_args().inspect_shafts)
