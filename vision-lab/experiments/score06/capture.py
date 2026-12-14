"""Local-only import and raw scoring. No access to reviewed positions during inference."""
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import time
import zipfile

import cv2 as cv
import numpy as np

LAB = Path(__file__).resolve().parents[2]
LOCAL = LAB / '.cam05-local'
OUT = LOCAL / 'deep-score06'
EXE = OUT / 'cam05_replay.exe'


def require(ok, label):
    if not ok:
        raise ValueError(label)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2) + '\n', encoding='utf8')
    tmp.replace(path)


def reference():
    folder = LAB / 'reference/cam05/1.0.0'
    checks = (folder / 'SHA256SUMS').read_text(encoding='utf-8-sig').splitlines()
    for line in checks:
        h, name = line.split(maxsplit=1)
        raw = (folder / name).read_bytes()
        require(h in (digest(raw), digest(raw.replace(b'\r\n', b'\n'))), name)
    return len(checks)


def decode(raw):
    im = cv.imdecode(np.frombuffer(raw, np.uint8), cv.IMREAD_COLOR | cv.IMREAD_IGNORE_ORIENTATION)
    require(im is not None, 'PNG decode failed')
    return im


def replay(im):
    h, w = im.shape[:2]
    # The legacy replay CLI accepts narrow paths. Supply an ASCII relative path.
    with tempfile.TemporaryDirectory() as work:
        (Path(work) / 'input.bgr').write_bytes(im.tobytes())
        t = time.perf_counter()
        run = subprocess.run([EXE, 'frame', str(w), str(h), str(w * 3), 'input.bgr'],
                             cwd=work, capture_output=True, timeout=100, check=True)
        elapsed = (time.perf_counter() - t) * 1000
    return dict(raw=json.loads(run.stdout), wallMS=elapsed, sha=digest(run.stdout))


def capture(downloads):
    # The export manifest provides image identifiers only. No known counts are inputs.
    frames = read(LOCAL / 'parity03-1213/report.json')['frames']
    expected = {f['pngSha256']: f for f in frames}
    export = sorted((downloads / 'Mobile Devices').glob('FableShot-Vision-*-part-*-of-*.zip'))
    photos = {}
    manifest = dict(referenceFiles=reference(), exe=digest(EXE.read_bytes()),
                    numpy=np.__version__, opencv=cv.__version__, exports=[], frames=[])
    for path in export:
        used = False
        with zipfile.ZipFile(path) as z:
            for info in z.infolist():
                if not info.filename.endswith('.png'):
                    continue
                raw = z.read(info)
                sha = digest(raw)
                if sha in expected:
                    require(sha not in photos, 'Duplicate original')
                    photos[sha] = raw
                    used = True
        if used:
            manifest['exports'].append(digest(path.read_bytes()))
    require(photos.keys() == expected.keys() and photos, 'Missing original photos')
    (OUT / 'frames').mkdir(parents=True, exist_ok=True)
    for f in frames:
        n = f['frame']
        raw = photos[f['pngSha256']]
        im = decode(raw)
        require(digest(im.tobytes()) == f['bgrSha256'], 'Decoded pixels mismatch')
        (OUT / f'frames/{n}.png').write_bytes(raw)
        res = replay(im)
        save(OUT / f'runs/base/{n}.json', res)
        manifest['frames'].append(dict(frame=n, png=f['pngSha256'], bgr=f['bgrSha256'], abi=res['sha']))
        print(n, res['raw']['timingsMs'], flush=True)
    save(OUT / 'inputs.json', manifest)


if __name__ == '__main__':
    capture(Path.home() / 'Downloads')
