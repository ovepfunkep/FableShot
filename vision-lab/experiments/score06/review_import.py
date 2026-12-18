"""Validate a local upload as one batch before adding it to the private corpus."""
from base64 import b64decode
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PureWindowsPath
import re
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile
from zlib import error as ZlibError

from PIL import Image

from review_store import REVIEW_PATH, ReviewConflict, _check_revision


_FORMATS = {'.png': 'PNG', '.jpeg': 'JPEG', '.jpg': 'JPEG'}
_CONTROL = re.compile(r'[\x00-\x1f\x7f\ud800-\udfff\u202a-\u202e\u2066-\u2069]')


class InvalidUpload(ValueError):
    """Only these messages are safe to display in the browser."""


def _image(raw, suffix):
    try:
        with Image.open(BytesIO(raw), formats=[_FORMATS[suffix]]) as image:
            w, h = image.size
            if min(w, h) < 32 or max(w, h) > 8192 or w * h > 16_000_000:
                raise InvalidUpload('Нужны фото от 32 до 8192 пикселей по каждой стороне и до 16 Мп.')
            if getattr(image, 'is_animated', False):
                raise InvalidUpload('Выберите отдельное фото без анимации.')
            image.load()
    except InvalidUpload:
        raise
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError, ZlibError) as exc:
        raise InvalidUpload('Не удалось прочитать фото. Проверьте формат и целостность файла.') from exc


def _archive(raw):
    # Read in memory, never extract file paths supplied by the diagnostic ZIP.
    try:
        with ZipFile(BytesIO(raw)) as archive:
            entries = archive.infolist()
            if sum(item.file_size for item in entries) > 160 * 1024**2:
                raise InvalidUpload('Распакованный размер ZIP превышает 160 МБ.')
            manifest = json.loads(archive.read('manifest.json'))
            if not isinstance(manifest, dict) or manifest.get('product') != 'FableShot Vision':
                raise InvalidUpload('Выберите ZIP с диагностикой FableShot Vision.')
            for item in entries:
                suffix = Path(item.filename).suffix.lower()
                if suffix in _FORMATS:
                    _image(archive.read(item), suffix)
    except InvalidUpload:
        raise
    except (BadZipFile, KeyError, ValueError, RuntimeError, EOFError, OSError, ZlibError) as exc:
        raise InvalidUpload('Проверьте целостность ZIP и наличие манифеста FableShot Vision.') from exc


def _stage(batch, owner, files):
    if not isinstance(owner, str) or len(owner) > 80 or _CONTROL.search(owner):
        raise InvalidUpload('Введите имя длиной до 80 символов или оставьте поле пустым.')
    if not isinstance(files, list) or not files:
        raise InvalidUpload('Выберите ZIP, JPG или PNG.')
    names = set()
    fingerprint = []
    for item in files:
        if not isinstance(item, dict) or item.keys() != {'name', 'data'} or not isinstance(item['data'], str):
            raise InvalidUpload('Не удалось прочитать список файлов.')
        name = item['name']
        if (not isinstance(name, str) or not 1 <= len(name) <= 180 or name != name.strip()
                or _CONTROL.search(name) or re.search(r'[<>:"/\\|?*]', name)
                or PureWindowsPath(name).is_reserved()):
            raise InvalidUpload('Проверьте имена файлов. Выберите сами файлы без пути к папке.')
        suffix = Path(name).suffix.lower()
        if suffix not in _FORMATS and suffix != '.zip':
            raise InvalidUpload('Поддерживаются только ZIP, JPG, JPEG и PNG.')
        if name.casefold() in names:
            raise InvalidUpload('В подборке повторяются имена файлов. Переименуйте один из них.')
        names.add(name.casefold())
        try:
            raw = b64decode(item['data'], validate=True)
        except ValueError as exc:
            raise InvalidUpload('Не удалось прочитать данные файла.') from exc
        try:
            if suffix == '.zip':
                _archive(raw)
            else:
                _image(raw, suffix)
        except InvalidUpload as exc:
            raise InvalidUpload(f'{name}: {exc}') from exc
        with (batch / name).open('xb') as stream:
            stream.write(raw)
        fingerprint.append((name, sha256(raw).hexdigest()))
    (batch / 'owner.json').write_text(json.dumps(owner.strip(), ensure_ascii=False), encoding='utf-8')
    packed = json.dumps([owner.strip(), sorted(fingerprint)]).encode('utf-8')
    return 'batch-' + sha256(packed).hexdigest()[:32]


def import_files(review_path, update, importer=None):
    if importer is None:
        if review_path != REVIEW_PATH:
            raise InvalidUpload('Добавление доступно только в рабочем редакторе.')
        from regression import run as importer
    if review_path.is_symlink() or not review_path.is_file():
        raise ReviewConflict('Разметка недоступна.')
    _check_revision(review_path, update['revision'])
    with TemporaryDirectory(dir=review_path.parent) as temp:
        batch = Path(temp) / 'upload'
        batch.mkdir()
        name = _stage(batch, update['owner'], update['files'])
        batch = batch.rename(Path(temp) / name)
        _check_revision(review_path, update['revision'])
        # The runner moves the batch into input/ only after a successful pass.
        return importer(batch=batch)
