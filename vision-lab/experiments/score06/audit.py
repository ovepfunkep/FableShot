"""Score AFTER inference. Read annotations only on this side of the experiment."""
import math
from pathlib import Path
from statistics import median

import numpy as np

from capture import LOCAL, OUT, decode, digest, read, require, save
from geometry import check_rings
from metrics import evaluate, stats
from score import paper_mm, proposal, scored


def annotations():
    review = read(LOCAL / 'review-score-01/metrics.json')
    answers = (Path.home() / 'Downloads/FableShot-review-answers.json').read_bytes()
    require(digest(answers) == review['answerHash'], 'Review file mismatch')
    import json
    original = json.loads(answers)['frames']
    for src, old in zip(original, review['frames'], strict=True):
        require(src['reviewed'] and src['sha256'] == old['sha256'], 'Wrong photo')
        for a, b in zip(src['hits'], old['truth'], strict=True):
            require(a['point'] == b['pt'] and a['precision'] == b['precision'], 'Label drift')
            lo, hi = b['target']
            require(a['score'] == [lo, hi] or (lo == hi and f'= {lo}' in a['note']),
                    'Undocumented score override')
    return review


def calculate(pred, truth, ms):
    result = {}
    for gate in (5, 10, 15):
        entry = evaluate(pred, truth, gate)
        entry['stats'] = dict(**stats([entry]), ms=ms)
        result[str(gate)] = entry
    return dict(pred=pred, byGate=result)


def summarize(frames):
    summary = {}
    for key in frames[0]['results']:
        summary[key] = {}
        for gate in ('5', '10', '15'):
            records = [f['results'][key]['byGate'][gate] for f in frames]
            times = [r['stats']['ms'] for r in records if r['stats']['ms'] is not None]
            summary[key][gate] = dict(**stats(records), ms=median(times) if times else None)
        v = summary[key]['10']
        print(key, v['tp'], v['fp'], v['fn'], 'score', v['within'],
              [(r['results'][key]['byGate']['10']['stats']['tp'],
                r['results'][key]['byGate']['10']['stats']['fp']) for r in frames])
    return summary


def baseline():
    source = read(OUT / 'inputs.json')
    review = annotations()
    archived = read(LOCAL / 'real-optimize-04/metrics.json')['frames']
    historical = read(LOCAL / 'parity03-1213/report.json')['frames']
    require(digest((LOCAL / 'parity03-1213/report.json').read_bytes()) == review['reportHash'],
            'Historical control changed')
    frames = []
    for f, old, prior, history in zip(source['frames'], review['frames'], archived, historical, strict=True):
        n = f['frame']
        png = (OUT / f'frames/{n}.png').read_bytes()
        require(f['png'] == digest(png) == old['sha256'] == history['pngSha256'], 'Input drift')
        run = read(OUT / f'runs/base/{n}.json')
        raw = run['raw']
        h = raw['calibration']['H']
        require(raw['calibration']['scoringEligible'] and run['sha'] == f['abi'], 'Replay failed')
        require(np.allclose(h, old['calibration']['H'], rtol=0, atol=1e-10), 'Geometry drift')
        current = scored(raw, h)
        for a, b in zip(current, old['results']['base-local']['pred'], strict=True):
            require(math.dist(a['pt'], b['pt']) < 1e-6 and a['direct'] == (b['state'] == 'visible')
                    and a['score'] == b['score'], 'Native control drift')
        geo = check_rings(decode(png), h)
        print(n, geo['samples'], geo['medianMM'], geo['p95MM'])
        truth = []
        for t, d in zip(old['truth'], prior['details'], strict=True):
            xy = paper_mm(h, t['pt'])
            require(math.dist(xy, [200 * v for v in t['xy']]) < 1e-5, 'Projection drift')
            truth.append(dict(pt=t['pt'], xy=xy, target=t['target'], precision=t['precision'],
                              diagnosis='Контроль, 10 мм · ' + d['control'] + '.'))
        auto = [p for p in current if p['direct']]
        pooled = [proposal(h, p['pt'], 'Архивное глобальное сопоставление')
                  for p in old['results']['base-global']['pred'] if p['state'] == 'visible']
        results = dict(base=calculate(auto, truth, run['wallMS']),
                       archive=calculate(pooled, truth, None),
                       hints=calculate(current, truth, run['wallMS']))
        for i in results['base']['byGate']['10']['fp']:
            p = auto[i]
            offset = min(math.dist(p['xy'], t['xy']) for t in truth)
            p['note'] += f' · без пары, ближайшая метка в {offset:.1f} мм'
        chosen = [dict(pt=c['end'], note=c['state'])
                  for c in history['variants']['base-local']['assignments']]
        frames.append(dict(frame=n, image=f'frames/{n}.png', **raw['image'], H=h, geometry=geo,
                           native=raw['timingsMs'], truth=truth, results=results,
                           stages={'Выбор CAM-05 · архив': chosen, 'Все координаты CAM-05': current}))
    return frames


if __name__ == '__main__':
    data = baseline()
    save(OUT / 'baseline.json', dict(summary=summarize(data), frames=data))
