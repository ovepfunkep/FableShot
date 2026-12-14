"""Check whether reducing the context around crowded paper marks helps."""
from math import dist
import cv2 as cv

from capture import OUT, decode, read, require, save
from single import load, recognize


if __name__ == '__main__':
    cv.setNumThreads(1)
    small = load(OUT / 'visibility.dll', compact=True)
    broad = read(OUT / 'benchmark-tone.json')
    outputs = []
    for item, runs in zip(read(OUT / 'inputs.json')['frames'], broad, strict=True):
        n = item['frame']
        photo = decode((OUT / f'frames/{n}.png').read_bytes())
        result = recognize(photo, small)
        require(result['H'] == runs[0]['H'], 'Geometry changed')
        other = runs[0]['proposals']
        added = [m for m in result['proposals'] if all(dist(p['xy'], m['xy']) > 10 for p in other)]
        outputs.append(dict(small=result['proposals'], union=other + added, ms=result['ms']))
    save(OUT / 'scale.json', outputs)
    from audit import baseline, calculate, summarize
    frames = baseline()
    for f, row, runs in zip(frames, outputs, broad, strict=True):
        for k in ('small', 'union'):
            ms = row['ms'] + (runs[0]['ms'] if k == 'union' else 0)
            f['results'][k] = calculate(row[k], f['truth'], ms)
    save(OUT / 'scale-metrics.json', dict(summary=summarize(frames), frames=frames))
