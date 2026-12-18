"""Read a complete local Score06 diagnostic export for retrospective evaluation."""
import json
import math
from pathlib import Path
import struct
from urllib.parse import quote
from zipfile import ZipFile

from capture import decode, require


_PROFILE = dict(profileId='wa-indoor-outer-v1', diameterMm=400, shaftDiameterMm=6)


def _component(value):
    # Same escaping as diagnosticZip in web/src/vision/diagnostics.ts.
    require(isinstance(value, str) and value, 'Invalid export identifier')
    return quote(value, safe="!'()*").replace('.', '%2E')


def png_bytes(archive, name, size, crop):
    require(0 < size <= 5 * 1024**2 and archive.getinfo(name).file_size == size,
            'Missing or inconsistent PNG size')
    raw = archive.read(name)
    require(raw.startswith(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR') and len(raw) >= 24, 'Expected PNG')
    width, height = struct.unpack_from('>II', raw, 16)
    # Check before decoding, using the same raster limits as cam05-core/src/input.hpp.
    require(32 <= min(width, height) and max(width, height) <= 8192 and width * height <= 16_000_000
            and (width, height) == (crop['width'], crop['height']), 'Invalid PNG dimensions')
    return raw


def _frame(archive, folder, attempt):
    require(attempt['missingFrames'] == 0 and len(attempt['frames']) == len(attempt['observations']) == 1,
            'Expected one complete Score06 frame per attempt')
    obs = attempt['observations'][0]
    saved = attempt['frames'][0]
    session = attempt['sessionId']
    frame = obs['frameId']
    require(obs['engineVersion'] == 'score06-paper/1' and obs['schemaVersion'] == 1
            and obs['sessionId'] == session and saved['frameId'] == frame, 'Inconsistent Score06 frame')
    result = obs['score06']
    points = result['proposals']
    require(isinstance(points, list) and all(type(p[k]) in (int, float) and math.isfinite(p[k])
                                             for p in points for k in ('x', 'y')), 'Invalid proposals')
    status = result['status']
    valid_statuses = ('ok',) if points else ('check_manually', 'registration_failed')
    require(status in valid_statuses, 'Inconsistent Score06 status')
    count = attempt['expectedCount']
    require(type(count) is int and count > 0, 'Invalid expected count')
    name = f'{folder}/{_component(session)}/{_component(frame)}.png'
    image = decode(png_bytes(archive, name, saved['pngBytes'], obs['image']['crop']))
    return dict(id=frame, image=image, proposals=points, status=status, expectedCount=count)


def recorded_scores(item, *, profile=_PROFILE):
    actual = item.get('actualSeries')
    require(actual and actual['source'] == 'diary' and actual['status'] == 'recorded',
            'Missing recorded diary series')
    require(item['target'] == actual.get('target') == profile, 'Unsupported or changed target profile')
    scores = [shot['points'] for shot in actual['shots']]
    require(scores and all(type(n) is int and 0 <= n <= 10 for n in scores)
            and len(scores) == actual['count'] and sum(scores) == actual['total'], 'Invalid diary scores')
    return scores


def _case(archive, case_id):
    folder = 'cases/' + _component(case_id)
    item = json.loads(archive.read(folder + '/case.json'))
    attempts = item['attempts']
    require(item['id'] == case_id and isinstance(attempts, list) and attempts, 'Missing or inconsistent case')
    sessions = [attempt['sessionId'] for attempt in attempts]
    require(len(sessions) == len(set(sessions)), 'Duplicate attempt')
    scores = recorded_scores(item)
    review = item.get('reviewStatus', 'unreviewed')
    require(review in ('committed', 'abandoned', 'unreviewed'), 'Invalid review status')
    frames = [_frame(archive, folder, attempt) for attempt in attempts]
    return dict(scores=scores, reviewStatus=review, frames=frames)


def load_cases(paths):
    """Keep diary labels per series. Preserve retries, even when the review was abandoned."""
    if isinstance(paths, (str, Path)):
        paths = [paths]
    paths = list(paths)
    require(paths, 'Provide all parts of one diagnostic export')
    parts = {}
    seen = set()
    for path in paths:
        with ZipFile(path) as archive:
            names = archive.namelist()
            require(len(names) == len(set(names)), 'Duplicate ZIP entry')
            require(sum(entry.file_size for entry in archive.infolist()) <= 10 * 1024**2,
                    'Oversized diagnostic part')
            try:
                manifest = json.loads(archive.read('manifest.json'))
                part = manifest['part']
                require(manifest['schemaVersion'] == 1 and manifest['product'] == 'FableShot Vision'
                        and manifest['parts'] == len(paths) and type(part) is int and 1 <= part <= len(paths)
                        and part not in parts, 'Incomplete or duplicate diagnostic parts')
                ids = manifest['cases']
                require(isinstance(ids, list) and ids and len(ids) == len(set(ids)) and seen.isdisjoint(ids),
                        'Empty or duplicate cases')
                seen.update(ids)
                parts[part] = [_case(archive, case_id) for case_id in ids]
            except (KeyError, TypeError, IndexError, AttributeError) as exc:
                raise ValueError(f'Invalid diagnostic part {Path(path).name}: {exc}') from exc
    return [case for part in sorted(parts) for case in parts[part]]
