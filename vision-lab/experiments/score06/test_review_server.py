from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
import json
from pathlib import Path
import tempfile
from threading import Event, Thread
import unittest
from unittest.mock import Mock
from urllib.parse import urlsplit

from review_server import create_server
from test_review_import import file_data, image_bytes, large_archive_bytes
from regression_inputs import collect


FIRST = 'a' * 64
SECOND = 'b' * 64


class ReviewServerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.report = root / 'index.html'
        self.report.write_text('<html><body>Синтетический отчёт</body></html>', encoding='utf-8')
        self.review = root / 'FableShot-Score06-labels.json'
        self.initial = dict(schema='score06-labels/2', scores={FIRST: [3, 3]},
                            comments={FIRST: 'Первый вариант'}, removed={FIRST: True})
        self.review.write_text(json.dumps(self.initial), encoding='utf-8')
        self.importer = Mock(return_value=dict(added=1, ordinals=[2], duplicates=0))
        server = create_server(self.report, self.review, importer=self.importer)
        self.addCleanup(server.server_close)
        self.address = server.server_address
        self.assertEqual(self.address[0], '127.0.0.1')
        self.origin = f'http://127.0.0.1:{self.address[1]}'
        self.prefix = urlsplit(server.url).path
        self.assertEqual(server.url, self.origin + self.prefix)
        self.assertRegex(self.prefix, r'^/[^/]+/$')
        self.endpoint = self.prefix + 'review'
        thread = Thread(target=server.serve_forever, kwargs={'poll_interval': .02}, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.shutdown)

    def request(self, path, status=200, *, headers=None, payload=None, timeout=3):
        connection = HTTPConnection(*self.address, timeout=timeout)
        try:
            body = json.dumps(payload, ensure_ascii=False).encode('utf-8') if payload is not None else None
            connection.request('POST' if body is not None else 'GET', path, body=body, headers=headers or {})
            response = connection.getresponse()
            content = response.read()
            self.assertEqual(response.status, status, content[:250])
            return content
        finally:
            connection.close()

    def current(self):
        return json.loads(self.request(self.endpoint))

    def upload(self, payload, status=200, **headers):
        headers = {'Content-Type': 'application/json', 'Origin': self.origin, **headers}
        return json.loads(self.request(self.prefix + 'import', status, headers=headers, payload=payload))

    def test_import_needs_local_origin_current_revision_and_valid_content(self):
        original = self.current()
        payload = dict(owner='', revision=original['revision'], files=[file_data('item.png', image_bytes())])
        self.request(self.prefix + 'import', 404)
        self.upload(payload, 403, Origin='https://invalid.example')
        self.upload(payload, 403, Host='invalid.example')
        self.assertIn('error', self.upload(payload, 415, **{'Content-Type': 'application/octet-stream'}))
        self.assertIn('error', self.upload(payload, 413, **{'Content-Length': str(224 * 1024**2 + 1)}))
        self.assertIn('error', self.upload(dict(payload, files=[]), 400))
        self.assertIn('error', self.upload(dict(payload, path='other'), 400))
        self.assertIn('error', self.upload(dict(payload, revision='a'*64), 409))
        self.importer.assert_not_called()
        self.assertEqual(self.upload(payload), self.importer.return_value)
        self.importer.assert_called_once()
        self.assertEqual(self.current(), original)
        self.assertEqual(set(self.report.parent.iterdir()), {self.report, self.review})

    def test_form_upload_budget_matches_server(self):
        import re
        template = Path(__file__).with_name('regression.html').read_text(encoding='utf-8')
        match = re.search(r'const large = sum\(selection\.map\(f => f\.size\)\) > (\d+)\*1024\*1024', template)
        self.assertIsNotNone(match)
        limit = int(match.group(1)) * 1024**2
        self.assertGreaterEqual(limit, 160 * 1024**2)
        self.assertLess(4 * ((limit + 2) // 3) + 1024**2, 224 * 1024**2)
        self.assertLess(60 * 1024**2, limit)

    def test_single_zip_over_47_mib_reaches_real_local_importer(self):
        original = self.current()
        raw, ids = large_archive_bytes()
        self.assertGreater(len(raw), 47 * 1024**2)
        self.assertLess(len(raw), 160 * 1024**2)

        def finish(*, batch):
            self.assertEqual((batch / 'large.zip').stat().st_size, len(raw))
            empty = batch / '.unused'
            images, archives, duplicates = collect(empty, empty, empty, extra=(batch,))
            self.assertEqual((len(images), archives, duplicates), (len(ids), 1, 0))
            self.assertEqual({row['case'] for row in images}, set(ids))
            self.assertTrue(all(row['diary'] == [8, 8, 0] for row in images))
            return dict(added=len(ids), ordinals=list(range(1, len(ids) + 1)), duplicates=0)

        self.importer.side_effect = finish
        payload = dict(owner='', revision=original['revision'], files=[file_data('large.zip', raw)])
        result = json.loads(self.request(self.prefix + 'import', payload=payload, timeout=60,
                            headers={'Content-Type': 'application/json', 'Origin': self.origin}))
        self.assertEqual(result['added'], len(ids))
        self.importer.assert_called_once()
        self.assertEqual(self.current(), original)
        self.assertEqual(set(self.report.parent.iterdir()), {self.report, self.review})

    def test_failures_do_not_expose_paths_or_lock_out_retry(self):
        payload = dict(owner='', revision=self.current()['revision'], files=[file_data('item.png', image_bytes())])
        for error, status in [(ValueError('private-path'), 400), (OSError('private-path'), 500)]:
            self.importer.side_effect = error
            result = self.upload(payload, status)
            self.assertNotIn('private-path', result['error'])
        self.importer.side_effect = None
        self.assertEqual(self.upload(payload), self.importer.return_value)

    def test_second_import_cannot_race_publication(self):
        started, release = Event(), Event()
        payload = dict(owner='', revision=self.current()['revision'], files=[file_data('img.png', image_bytes())])

        def wait(*, batch):
            started.set()
            release.wait(2)
            return self.importer.return_value

        self.importer.side_effect = wait
        with ThreadPoolExecutor(max_workers=1) as pool:
            first = pool.submit(self.upload, payload)
            try:
                self.assertTrue(started.wait(1))
                self.assertIn('error', self.upload(payload, 409))
                self.assertEqual(self.current()['revision'], payload['revision'])
            finally:
                release.set()
            self.assertEqual(first.result(), self.importer.return_value)
        self.importer.assert_called_once()

    def save(self, data, revision, status=200):
        return self.request(self.endpoint, status, payload=dict(data=data, revision=revision),
                            headers={'Content-Type': 'application/json', 'Origin': self.origin})

    def test_saves_and_resets_in_one_file(self):
        self.assertIn('Синтетический отчёт', self.request(self.prefix).decode('utf-8'))
        before = self.current()
        self.assertEqual(before['data'], self.initial)
        self.assertRegex(before['revision'], r'^[0-9a-f]{64}$')
        after = dict(schema='score06-labels/2',
                     scores={FIRST: None, SECOND: dict(required=[[3, 4], 5], optional=[0])},
                     comments={FIRST: None, SECOND: 'Второй вариант\nс уточнением'},
                     removed={FIRST: False, SECOND: True})
        revision = json.loads(self.save(after, before['revision']))['revision']
        self.assertNotEqual(revision, before['revision'])
        # Null clears an override. The working document contains only active values.
        cleared = dict(after, scores={SECOND: after['scores'][SECOND]},
                       comments={SECOND: after['comments'][SECOND]})
        self.assertEqual(self.current(), dict(data=cleared, revision=revision))
        self.assertEqual(json.loads(self.review.read_bytes()), cleared)
        again = dict(cleared, scores={FIRST: [], SECOND: [0]})
        latest = json.loads(self.save(again, revision))['revision']
        self.assertEqual(self.current(), dict(data=again, revision=latest))
        self.assertEqual(json.loads(self.review.read_bytes()), again)
        self.assertEqual(list(self.review.parent.glob('*.json')), [self.review])

    def test_stale_tab_cannot_overwrite_another_save(self):
        revision = self.current()['revision']
        update = dict(self.initial, scores={FIRST: [4]})
        self.save(update, revision)
        stored = self.review.read_bytes()
        self.save(dict(self.initial, scores={FIRST: [1]}), revision, status=409)
        self.assertEqual(self.review.read_bytes(), stored)
        self.assertEqual(self.current()['data'], update)

    def test_rejects_bad_fields_without_replacing_the_file(self):
        revision = self.current()['revision']
        stored = self.review.read_bytes()
        invalid = [dict(schema='other'), dict(scores={FIRST: [11]}),
                   dict(scores={SECOND: dict(required=[[6, 3]], optional=[])}),
                   dict(scores={'bad-key': [0]}), dict(removed={FIRST: 1}),
                   dict(comments={FIRST: False})]
        for changes in invalid:
            with self.subTest(changes=changes):
                self.save(dict(self.initial, **changes), revision, status=400)
                self.assertEqual(self.review.read_bytes(), stored)

    def test_post_requires_local_origin(self):
        payload = dict(data=dict(self.initial, scores={FIRST: []}), revision=self.current()['revision'])
        stored = self.review.read_bytes()
        for origin in (None, 'https://other.invalid'):
            with self.subTest(origin=origin):
                headers = {'Content-Type': 'application/json'}
                if origin:
                    headers['Origin'] = origin
                self.request(self.endpoint, 403, headers=headers, payload=payload)
                self.assertEqual(self.review.read_bytes(), stored)

    def test_only_serves_report_and_review_under_the_session_path(self):
        for path in ('/', '/review', self.prefix + self.review.name, self.prefix + 'unknown'):
            with self.subTest(path=path):
                self.request(path, 404)
        self.request(self.endpoint, 403, headers={'Host': 'other.invalid'})
