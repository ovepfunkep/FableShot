from base64 import b64encode
from io import BytesIO
import json
import random
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from zipfile import ZIP_DEFLATED, ZipFile

from PIL import Image

from capture import digest
from regression_inputs import collect
from review_import import import_files, InvalidUpload
from review_store import ReviewConflict
from test_diary_archive import _case, _PNG


def image_bytes(kind='PNG', size=(40, 32)):
    buf = BytesIO()
    Image.new('RGB', size, 'white').save(buf, format=kind)
    return buf.getvalue()


def archive_bytes(raw):
    buf = BytesIO()
    case = dict(_case('example'), date='2026-01-01')
    case['attempts'] = case['attempts'][:1]
    with ZipFile(buf, 'w', compression=ZIP_DEFLATED) as z:
        z.writestr('manifest.json', json.dumps(dict(product='FableShot Vision', schemaVersion=1,
                                                    cases=['example'], part=1, parts=1)))
        z.writestr('cases/example/case.json', json.dumps(case))
        z.writestr('cases/example/s4/capture-4.png', raw)
    return buf.getvalue()


def large_archive_bytes():
    """One realistic, incompressible ZIP over the former 47 MiB upload threshold."""
    width, height, count = 704, 1280, 20
    rng = random.Random(20261218)
    buf = BytesIO()
    ids = [f'large-{index}' for index in range(count)]
    with ZipFile(buf, 'w') as archive:
        archive.writestr('manifest.json', json.dumps(dict(product='FableShot Vision', schemaVersion=1,
                                                          cases=ids, part=1, parts=1)))
        for case_id in ids:
            case = dict(_case(case_id), date='2026-01-01')
            case['attempts'] = case['attempts'][:1]
            attempt = case['attempts'][0]
            attempt['observations'][0]['image']['crop'] = dict(width=width, height=height)
            frame = attempt['frames'][0]
            image = BytesIO()
            Image.frombytes('RGB', (width, height), rng.randbytes(width * height * 3)).save(image, 'PNG', compress_level=0)
            raw = image.getvalue()
            frame['pngBytes'] = len(raw)
            folder = 'cases/' + case_id
            archive.writestr(folder + '/case.json', json.dumps(case))
            archive.writestr(f"{folder}/{attempt['sessionId']}/{frame['frameId']}.png", raw)
    return buf.getvalue(), ids


def file_data(name, raw):
    return dict(name=name, data=b64encode(raw).decode('ascii'))


class ImportTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.review = self.root / 'labels.json'
        self.review.write_bytes(b'{}')
        self.revision = digest(self.review.read_bytes())
        self.png = image_bytes()
        self.upload = dict(owner='  Имя ', files=[file_data('кадр.PNG', self.png)], revision=self.revision)
        self.runner = Mock()

    def tearDown(self):
        self.assertEqual(list(self.root.iterdir()), [self.review])
        self.assertEqual(self.review.read_bytes(), b'{}')

    def test_batch_in_private_staging_area(self):
        items = {'Кадр.PNG': _PNG, '1.jpg': image_bytes('JPEG'), 'Подборка.zip': archive_bytes(_PNG)}
        outcome = dict(added=2, duplicates=1, ordinals=[1, 2])

        def finish(*, batch):
            self.assertEqual(batch.parent.parent, self.root)
            self.assertRegex(batch.name, r'^batch-[0-9a-f]{32}$')
            self.assertEqual(json.loads((batch / 'owner.json').read_text(encoding='utf-8')), 'Имя')
            for name, raw in items.items():
                self.assertEqual((batch / name).read_bytes(), raw)
            empty = batch / '.unused'
            photos, archives, duplicates = collect(empty, empty, empty, extra=(batch,))
            self.assertEqual((len(photos), archives, duplicates), (2, 1, 1))
            self.assertEqual({photo['owner'] for photo in photos}, {'Имя'})
            self.assertEqual({photo['sha'] for photo in photos}, {digest(_PNG), digest(items['1.jpg'])})
            return outcome

        self.upload['files'] = [file_data(name, raw) for name, raw in items.items()]
        self.assertEqual(import_files(self.review, self.upload, finish), outcome)

    def test_no_default_runner_for_other_paths(self):
        with self.assertRaises(InvalidUpload):
            import_files(self.review, self.upload)

    def test_stale_revision_and_failed_runner(self):
        with self.assertRaises(ReviewConflict):
            import_files(self.review, dict(self.upload, revision='a'*64), self.runner)
        self.runner.assert_not_called()
        self.runner.side_effect = OSError('File unavailable')
        with self.assertRaises(OSError):
            import_files(self.review, self.upload, self.runner)
        self.runner.assert_called_once()

    def test_reject_unsafe_names_and_collisions_before_calling_runner(self):
        for name in ('', 'bad\n.png', '../other.png', r'..\other.png', 'D:other.png', 'CON.png',
                     'LPT1.png', 'stream:other.png', 'file.exe', 'file.png.', 'file.png ', 'Кадр.png'):
            with self.subTest(name=name), self.assertRaises(InvalidUpload):
                upload = dict(self.upload, files=self.upload['files'] + [file_data(name, self.png)])
                import_files(self.review, upload, self.runner)
        self.runner.assert_not_called()

    def test_malformed_and_empty_requests(self):
        for fields in (dict(owner=None), dict(owner='a'*81), dict(owner='a\nb'), dict(files=[]),
                       dict(files=[1]), dict(files=[dict(name='pic.jpg', data='%%%')])):
            with self.subTest(fields=fields), self.assertRaises(InvalidUpload):
                import_files(self.review, dict(self.upload, **fields), self.runner)
        self.runner.assert_not_called()

    def test_bad_image_or_zip_rejects_entire_batch(self):
        for name, raw in [('a.jpeg', self.png), ('a.jpg', b'bad'), ('a.png', self.png[:32]),
                          ('a.zip', b'bad'), ('a.zip', archive_bytes(b'bad')),
                          ('a.zip', archive_bytes(bytes(10 * 1024**2)))]:
            with self.subTest(name=name, size=len(raw)), self.assertRaises(InvalidUpload):
                files = self.upload['files'] + [file_data(name, raw)]
                import_files(self.review, dict(self.upload, files=files), self.runner)
        self.runner.assert_not_called()

    def test_large_dimensions_rejected_before_decode(self):
        raw = image_bytes(size=(8193, 32))
        for name, data in [('img.png', raw), ('photo.zip', archive_bytes(raw))]:
            with patch('PIL.PngImagePlugin.PngImageFile.load') as load:
                with self.assertRaisesRegex(InvalidUpload, '8192'):
                    import_files(self.review, dict(self.upload, files=[file_data(name, data)]), self.runner)
                load.assert_not_called()
        self.runner.assert_not_called()
