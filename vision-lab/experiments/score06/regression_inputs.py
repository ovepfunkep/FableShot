"""Local image corpus. Archive IDs describe provenance; image hashes identify photos."""
import json
from pathlib import Path
import re
import stat
from zipfile import BadZipFile, ZipFile

from capture import LAB, LOCAL, digest, read, require
from diary_archive import _component, png_bytes, recorded_scores
from diary_positions import diary_points
from target_profile import valid_target as _supported_target

OUTPUT = LOCAL / 'diary-score06'
# Bound the cost of matching user-supplied expectations in an imported file.
# This applies only to the editor, never to the detector or recorded series.
MAX_REVIEW_MARKS = 100


def _plain_entry(path, directory=False):
    # Windows junctions can look like directories even to lstat().
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    if getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return False
    return stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)


def _has_export_manifest(path):
    # A renamed upload may be an unrelated ZIP. Once identified as a diagnostic
    # export it must pass the same checks as a conventionally named archive.
    try:
        with ZipFile(path) as archive:
            if archive.getinfo('manifest.json').file_size > 10 * 1024**2:
                return False
            manifest = json.loads(archive.read('manifest.json'))
    except (BadZipFile, KeyError, ValueError, RuntimeError):
        return False
    return isinstance(manifest, dict) and manifest.get('product') == 'FableShot Vision'


def _archive_rows(path, folder_owner):
    with ZipFile(path) as archive:
        names = archive.namelist()
        require(len(names) == len(set(names)), f'{path.name} — повтор записи ZIP')
        require(sum(entry.file_size for entry in archive.infolist()) <= 160 * 1024**2,
                f'{path.name} — превышен размер архива')
        manifest = json.loads(archive.read('manifest.json'))
        require(isinstance(manifest, dict) and manifest.get('product') == 'FableShot Vision'
                and type(manifest.get('schemaVersion')) is int and manifest['schemaVersion'] == 1,
                f'{path.name} — неподдерживаемый экспорт')
        number, total = manifest.get('part'), manifest.get('parts')
        require(type(number) is int and type(total) is int and 1 <= number <= total <= 500,
                f'{path.name} — неверный номер части')
        cases = manifest.get('cases')
        require(isinstance(cases, list) and cases and all(isinstance(case, str) and case for case in cases)
                and len(set(cases)) == len(cases), f'{path.name} — неверный список серий')
        stem = re.sub(r'-part-\d+-of-\d+(?: \(\d+\))?$', '', path.stem)
        prefix, marker, _ = stem.partition('FableShot-Vision')
        owner = prefix.strip(' _-') if marker else ''
        for case_id in cases:
            folder = 'cases/' + _component(case_id)
            case = json.loads(archive.read(folder + '/case.json'))
            target = case.get('target')
            require(case['id'] == case_id and _supported_target(target),
                    f'{path.name} — проверьте профиль и идентификатор серии')
            actual = case.get('actualSeries') or {}
            diary_target = actual.get('target')
            if diary_target is not None:
                require(_supported_target(diary_target) and diary_target == target,
                        f'{path.name} — профиль в дневнике отличается от профиля снимка')
            status = actual.get('status')
            scores = recorded_scores(case, profile=target) if status == 'recorded' else None
            points = diary_points(actual['shots'], target) if scores is not None else None
            attempts = case['attempts']
            for index, attempt in enumerate(attempts):
                session = _component(attempt['sessionId'])
                observations = {obs['frameId']: obs for obs in attempt['observations']}
                for frame in attempt['frames']:
                    fid = frame['frameId']
                    prefix = f'{folder}/{session}/{_component(fid)}'
                    obs = observations[fid]
                    if 'pngBytes' in frame:
                        raw = png_bytes(archive, prefix + '.png', frame['pngBytes'], obs['image']['crop'])
                    else:
                        raw = archive.read(prefix + '.jpg')
                        require(len(raw) == frame['jpegBytes'] and raw.startswith(b'\xff\xd8'),
                                f'{path.name} — некорректный JPEG')
                    count = attempt.get('expectedCount')
                    yield dict(raw=raw, sha=digest(raw), owner=folder_owner or owner,
                               expectedCount=count if type(count) is int and count > 0 else None,
                               date=case['date'], case=case_id, target=target,
                               capture=fid, source=path.name, engine=obs['engineVersion'],
                               attempt=index + 1, attempts=len(attempts), discarded=case.get('discardedAttempts', 0),
                               final=not attempt.get('missingFrames') and frame == attempt['frames'][-1],
                               diary=scores, diaryPoints=points, state=status, review=case.get('reviewStatus'),
                               missing=attempt.get('missingFrames', 0))


def _attempt_order(row):
    # A later export may have dropped early attempts under the diagnostic size limit.
    return (row['discarded'] + row['attempt'], row['discarded'] + row['attempts'])


def _merge_photo(old, new):
    if old['diary'] and new['diary']:
        require(sorted(old['diary']) == sorted(new['diary']), 'Два разных результата дневника для одного снимка')
    if old['case'] == new['case']:
        require(old.get('target') == new.get('target'), 'Разные профили одного снимка в экспортах серии')
        # A retry can contain exactly the same bytes. Retain the last complete occurrence
        # and a recorded answer even when only one copy has the diary attached.
        if (new['final'], _attempt_order(new)) > (old['final'], _attempt_order(old)):
            old, new = new, old
        # Coordinates and scores must come from the same snapshot and shot order.
        if new['diary'] and (not old['diary'] or
                             sum(map(bool, new['diaryPoints'])) > sum(map(bool, old['diaryPoints']))):
            old.update(diary=new['diary'], diaryPoints=new['diaryPoints'], state=new['state'], review=new['review'])
    elif not old['diary'] and new['diary']:
        return new
    if new['owner'] and not old['owner']:
        old.update(owner=new['owner'], source=new['source'])
    return old


def _folder_owner(directory):
    if not re.fullmatch(r'batch-[0-9a-f]{32}', directory.name):
        return directory.name
    metadata = directory / 'owner.json'
    require(_plain_entry(metadata), f'{directory.name} — отсутствует имя владельца')
    owner = read(metadata)
    require(isinstance(owner, str), f'{directory.name} — неверное имя владельца')
    return owner.strip()


def _select_final(images):
    # Select once across all exports of a series, including non-overlapping snapshots.
    latest = {}
    for row in images.values():
        if row['final']:
            case = row['case']
            latest[case] = max(latest.get(case, row), row, key=_attempt_order)
    for row in images.values():
        row['final'] = latest.get(row['case']) is row


def merge_import(previous, incoming):
    """Update the source index using only the submitted batch, without reading past ZIPs."""
    images = {p['sha']: dict(p) for p in previous}
    for photo in incoming:
        old = images.get(photo['sha'])
        merged = _merge_photo(old, photo) if old else photo
        images[photo['sha']] = dict(merged, raw=photo['raw'])
    _select_final(images)
    return list(images.values())


def collect(downloads, lab=LAB, inbox=OUTPUT / 'input', extra=(), *, allowed=None):
    archives = []
    if _plain_entry(downloads, directory=True):
        for directory in (downloads, downloads / 'Mobile Devices', downloads / 'Telegram Desktop'):
            if _plain_entry(directory, directory=True):
                archives.extend((p, '') for p in sorted(directory.glob('*FableShot-Vision*.zip')) if _plain_entry(p))
    sources = []
    if _plain_entry(inbox, directory=True):
        sources.append((inbox, ''))
        sources.extend((p, _folder_owner(p)) for p in sorted(inbox.iterdir()) if _plain_entry(p, directory=True))
    sources.extend((p, _folder_owner(p)) for p in extra if _plain_entry(p, directory=True))
    for directory, owner in sources:
        for path in sorted(directory.iterdir()):
            if path.suffix.lower() == '.zip' and _plain_entry(path):
                if 'FableShot-Vision' in path.name or _has_export_manifest(path):
                    archives.append((path, owner))
    images = {}
    duplicates = 0
    for archive, owner in archives:
        for row in _archive_rows(archive, owner):
            if allowed is not None and row['sha'] not in allowed:
                continue
            old = images.get(row['sha'])
            if old:
                duplicates += 1
                row = _merge_photo(old, row)
            images[row['sha']] = row
    _select_final(images)
    for directory, owner in [(lab, ''), *sources]:
        if not _plain_entry(directory, directory=True):
            continue
        for path in sorted(directory.iterdir()):
            if path.suffix.lower() not in {'.png', '.jpg', '.jpeg'} or not _plain_entry(path):
                continue
            raw = path.read_bytes()
            sha = digest(raw)
            if allowed is not None and sha not in allowed:
                continue
            if sha in images:
                duplicates += 1
                if owner and not images[sha]['owner']:
                    images[sha]['owner'] = owner
                continue
            images[sha] = dict(raw=raw, sha=sha, owner=owner, source=path.name, capture=path.stem,
                               date='', case=sha, attempt=1, attempts=1, final=True, state=None,
                               diary=None, diaryPoints=None, review=None, engine=None, missing=0, discarded=0)
    require(images, 'Не найдено фотографий для проверки')
    return list(images.values()), len(archives), duplicates


def reviewed_photos(downloads):
    # Reuse the verified pixel labels, ranges and calibration of the earlier
    # six-photo benchmark. Photo identity is independent of capture numbering.
    source = downloads / 'FableShot-review-answers.json'
    if not source.exists():
        return {}
    answers = read(source)
    require(answers['schema'] == 'fableshot-manual-six/1', 'Неизвестный формат разметки фото')
    camera = LOCAL / 'review-score-01/metrics.json'
    verified = {}
    if camera.exists():
        previous = read(camera)
        if previous['answerHash'] == digest(source.read_bytes()):
            verified = {frame['sha256']: frame for frame in previous['frames']}
    labels = {}
    for frame in answers['frames']:
        if not frame['reviewed']:
            continue
        key = frame['sha256']
        reviewed = verified.get(key)
        if reviewed:
            points = reviewed['truth']
            require([hit['pt'] for hit in points] == [hit['point'] for hit in frame['hits']],
                    'Изменилась привязка разметки')
            labels[key] = dict(hits=points, H=reviewed['calibration']['H'])
        else:
            points = [dict(pt=h['point'], target=h['score'], precision=h['precision']) for h in frame['hits']]
            labels[key] = dict(hits=points, H=None)
    return labels


def _is_score(value):
    return type(value) is int and 0 <= value <= 10


def _valid_answer(scores, extended):
    # [] confirms a blank photo, [0] records one miss.
    if isinstance(scores, list):
        return len(scores) <= (MAX_REVIEW_MARKS if extended else 6) and all(_is_score(value) for value in scores)
    if not extended or not isinstance(scores, dict) or scores.keys() != {'required', 'optional'}:
        return False
    required, optional = scores['required'], scores['optional']
    if (not isinstance(required, list) or not isinstance(optional, list)
            or not 1 <= len(required) + len(optional) <= MAX_REVIEW_MARKS):
        return False
    for value in required + optional:
        if _is_score(value):
            continue
        if not (isinstance(value, list) and len(value) == 2 and all(_is_score(n) for n in value)
                and value[0] <= value[1]):
            return False
    return True


def merge_review(data, name, labels, removed, comments, statuses=None):
    """Apply one export or edit to in-memory maps, preserving unrelated photo IDs."""
    require(isinstance(data, dict) and data.get('schema') in ('score06-labels/1', 'score06-labels/2')
            and isinstance(data.get('scores'), dict), f'{name} — неизвестный формат оценок')
    extended = data['schema'] == 'score06-labels/2'
    flags = data.get('removed', {})
    notes = data.get('comments', {}) if extended else {}
    changes = data.get('statuses', {}) if extended else {}
    require(isinstance(flags, dict), f'{name} — неверный формат корзины')
    require(isinstance(notes, dict), f'{name} — неверный формат комментариев')
    require(isinstance(changes, dict), f'{name} — неверный формат статусов')
    if statuses is None:
        statuses = {}
    for fields in (data['scores'], flags, notes, changes):
        require(all(isinstance(sha, str) and re.fullmatch('[a-f0-9]{64}', sha) for sha in fields),
                'Неверный хеш фото')
    for sha, scores in data['scores'].items():
        if scores is None:
            labels.pop(sha, None)
            continue
        require(_valid_answer(scores, extended), f'{name} — неверные очки')
        labels[sha] = scores
    for sha, flag in flags.items():
        require(isinstance(flag, bool), f'{name} — неверный признак удаления фото')
        removed[sha] = flag
    for sha, note in notes.items():
        require(note is None or isinstance(note, str) and len(note) <= 4000,
                f'{name} — неверный комментарий к фото')
        if note is None or not note.strip():
            comments.pop(sha, None)
            statuses.pop(sha, None)
        else:
            comments[sha] = note
    for sha, status in changes.items():
        if status is None:
            statuses.pop(sha, None)
            continue
        require(status in ('review', 'fixed', 'unfixed'), f'{name} — неверный статус комментария')
        require(sha in comments, f'{name} — нет комментария для статуса')
        statuses[sha] = status


def read_review(downloads, inbox=OUTPUT / 'input', *, statuses=None) -> tuple[dict, dict, dict]:
    files = [p for folder in (downloads, inbox) for p in folder.glob('FableShot-Score06-labels*.json')]
    labels = {}
    removed = {}
    comments = {}
    if statuses is None:
        statuses = {}
    for path in sorted(files, key=lambda p: (p.stat().st_mtime_ns, p.name)):
        merge_review(read(path), path.name, labels, removed, comments, statuses)
    return labels, removed, comments


def read_edits(downloads, inbox=OUTPUT / 'input') -> tuple[dict, dict]:
    return read_review(downloads, inbox)[:2]


def manual_scores(downloads, inbox=OUTPUT / 'input'):
    return read_edits(downloads, inbox)[0]
