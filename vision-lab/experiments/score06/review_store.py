"""Single local Score06 review document shared by report tabs and concurrent launches."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import tempfile

from capture import digest, require
from regression_inputs import OUTPUT, merge_review, read_review

REVIEW_PATH = OUTPUT / 'FableShot-Score06-labels.json'
_SCHEMA = 'score06-labels/2'


class ReviewConflict(Exception):
    """The client edited a version that has since been replaced or removed."""


@contextmanager
def _lock(path):
    # Lock a stable identity across atomic file replacements. The OS releases
    # the lock if the process exits, without a persistent lock file.
    if os.name != 'nt':
        import fcntl
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            fcntl.flock(directory, fcntl.LOCK_EX)
            yield
        finally:
            os.close(directory)
        return

    import ctypes
    from ctypes import wintypes as win
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    api.CreateMutexW.argtypes = [win.LPVOID, win.BOOL, win.LPCWSTR]
    api.CreateMutexW.restype = win.HANDLE
    api.WaitForSingleObject.argtypes = [win.HANDLE, win.DWORD]
    api.WaitForSingleObject.restype = win.DWORD
    api.ReleaseMutex.argtypes = api.CloseHandle.argtypes = [win.HANDLE]
    name = 'Local\\FableShotScore06-' + digest(os.fsencode(os.path.normcase(path.resolve())))
    handle = api.CreateMutexW(None, False, name)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        result = api.WaitForSingleObject(handle, 10000)
        if result == 0x102:  # WAIT_TIMEOUT
            raise TimeoutError('Файл разметки занят. Повторите сохранение.')
        if result not in (0, 0x80):  # WAIT_OBJECT_0 or WAIT_ABANDONED
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            yield
        finally:
            api.ReleaseMutex(handle)
    finally:
        api.CloseHandle(handle)


def _apply(document, edits):
    require(isinstance(edits, dict) and edits.get('schema') == _SCHEMA
            and edits.keys() <= document.keys() | {'statuses'}, 'Неверный формат разметки Score06')
    statuses = document.setdefault('statuses', {})
    merge_review(edits, REVIEW_PATH.name, document['scores'], document['removed'], document['comments'], statuses)
    if not statuses:
        del document['statuses']


def _decode(raw):
    document = dict(schema=_SCHEMA, scores={}, removed={}, comments={})
    _apply(document, json.loads(raw))
    return document


def _check_revision(path, revision):
    try:
        raw = path.read_bytes()
    except FileNotFoundError as exc:
        raise ReviewConflict('Файл разметки удалён.') from exc
    if digest(raw) != revision:
        raise ReviewConflict('Разметка уже изменена. Обновите отчёт.')
    return raw


def _publish(path, document, revision=None):
    raw = (json.dumps(document, indent=2, ensure_ascii=False, allow_nan=False) + '\n').encode('utf-8')
    temp = tempfile.NamedTemporaryFile(dir=path.parent, suffix='.tmp', delete=False)
    try:
        with temp:
            temp.write(raw)
            temp.flush()
            os.fsync(temp.fileno())
        if revision is not None:
            # Also catch an external editor saving while the temporary file was written.
            _check_revision(path, revision)
            os.replace(temp.name, path)
        elif os.name == 'nt':
            os.rename(temp.name, path)  # On Windows this fails if the destination now exists.
        else:
            os.link(temp.name, path)
    finally:
        Path(temp.name).unlink(missing_ok=True)
    return digest(raw)


def load_review(path=REVIEW_PATH, downloads=None, inbox=None) -> tuple[dict, str]:
    """Import legacy exports only on first use. Never fall back on a damaged document."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with _lock(path):
        require(not path.is_symlink(), 'Ссылка вместо файла разметки')
        if not path.exists():
            statuses = {}
            scores, removed, comments = read_review(Path(downloads) if downloads else Path.home() / 'Downloads',
                                                    Path(inbox) if inbox else OUTPUT / 'input', statuses=statuses)
            document = dict(schema=_SCHEMA, scores=scores, removed=removed, comments=comments)
            if statuses:
                document['statuses'] = statuses
            try:
                return document, _publish(path, document)
            except FileExistsError:
                # Another application created the working file during import.
                if path.is_symlink():
                    raise ValueError('Ссылка вместо файла разметки')
        raw = path.read_bytes()
        return _decode(raw), digest(raw)


def write_review(data, revision, path=REVIEW_PATH) -> str:
    """Merge explicit changes only. A null score, comment or status resets that field."""
    path = Path(path)
    if not path.parent.exists():
        raise ReviewConflict('Папка разметки удалена.')
    with _lock(path):
        require(not path.is_symlink(), 'Ссылка вместо файла разметки')
        document = _decode(_check_revision(path, revision))
        _apply(document, data)
        return _publish(path, document, revision)


def mark_for_review(shas, revision, path=REVIEW_PATH) -> str:
    """Flag selected existing comments after a fix, using the revision that was reviewed."""
    changes = dict(schema=_SCHEMA, scores={}, statuses=dict.fromkeys(shas, 'review'))
    return write_review(changes, revision, path)
