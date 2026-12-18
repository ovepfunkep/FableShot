import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from regression_inputs import read_review
from review_store import load_review, mark_for_review, ReviewConflict, write_review


class StoreTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.downloads, self.inbox = root / 'downloads', root / 'input'
        self.downloads.mkdir()
        self.path = root / 'out' / 'FableShot-Score06-labels.json'
        self.old = self.downloads / self.path.name
        self.first = 'a' * 64
        self.other = 'b' * 64
        self.old.write_text(json.dumps(dict(schema='score06-labels/1',
                                            scores={self.first: [3], self.other: [1]})))

    def read(self):
        return load_review(self.path, self.downloads, self.inbox)

    def test_import_only_once_and_preserve_unrelated_answers(self):
        initial, revision = self.read()
        self.assertEqual(initial['scores'][self.first], [3])
        self.old.write_text('broken export')
        edits = dict(schema='score06-labels/2', scores={self.first: None}, comments={self.first: 'Текст'})
        latest = write_review(edits, revision, self.path)
        self.assertEqual(self.read(), (dict(schema='score06-labels/2', scores={self.other: [1]},
                                            comments=edits['comments'], removed={}), latest))
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])

    def test_import_and_update_only_the_selected_comment_status(self):
        source = dict(schema='score06-labels/2', scores={self.other: [6]}, removed={self.first: False},
                      comments={self.first: 'Первое замечание', self.other: 'Другое замечание'},
                      statuses={self.first: 'unfixed', self.other: 'fixed'})
        self.old.write_text(json.dumps(source))
        self.assertEqual(read_review(self.downloads, self.inbox),
                         (source['scores'], source['removed'], source['comments']))
        imported, revision = self.read()
        self.assertEqual(imported, source)
        next_revision = mark_for_review([self.first], revision, self.path)
        expected = dict(source, statuses={self.first: 'review', self.other: 'fixed'})
        self.assertEqual(self.read(), (expected, next_revision))
        # A client that doesn't know about statuses can still edit the comment.
        legacy = dict(schema=source['schema'], scores={}, comments={self.first: 'Уточнение'})
        latest = write_review(legacy, next_revision, self.path)
        expected['comments'][self.first] = 'Уточнение'
        self.assertEqual(self.read(), (expected, latest))
        with self.assertRaises(ReviewConflict):
            mark_for_review([self.other], next_revision, self.path)
        self.assertEqual(self.read(), (expected, latest))
        verdict = dict(legacy, statuses={self.first: 'fixed', self.other: 'unfixed'})
        latest = write_review(verdict, latest, self.path)
        self.assertEqual(self.read(), (dict(expected, statuses=verdict['statuses']), latest))
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])

    def test_clear_status_or_comment_and_omit_empty_status_map(self):
        initial, revision = self.read()
        changes = dict(schema=initial['schema'], scores={}, comments={self.first: 'Один', self.other: 'Два'},
                       statuses={self.first: 'fixed', self.other: 'review'})
        revision = write_review(changes, revision, self.path)
        reset = dict(schema=initial['schema'], scores={}, statuses={self.first: None})
        revision = write_review(reset, revision, self.path)
        self.assertEqual(self.read()[0]['statuses'], {self.other: 'review'})
        revision = write_review(dict(reset, comments={self.other: '  '}), revision, self.path)
        expected = dict(initial, comments={self.first: 'Один'})
        self.assertEqual(self.read(), (expected, revision))
        self.assertEqual(json.loads(self.path.read_bytes()), expected)
        revision = mark_for_review([self.first], revision, self.path)
        revision = write_review(dict(schema=initial['schema'], scores={}, comments={self.first: None}),
                                revision, self.path)
        self.assertEqual(self.read(), (initial, revision))

    def test_invalid_or_orphaned_status_does_not_change_any_record(self):
        initial, revision = self.read()
        edits = dict(schema=initial['schema'], scores={}, comments={self.first: 'Текст'})
        revision = write_review(edits, revision, self.path)
        saved = self.path.read_bytes()
        with self.assertRaises(ValueError):
            mark_for_review([self.first, self.other], revision, self.path)
        for invalid in [None, [], {'bad-key': 'fixed'}, {self.other: 'fixed'},
                        {self.first: 'done'}, {self.first: []}, {self.first: False}]:
            with self.subTest(statuses=invalid), self.assertRaises(ValueError):
                write_review(dict(edits, statuses=invalid), revision, self.path)
        with self.assertRaises(ValueError):
            write_review(dict(edits, comments={self.first: None}, statuses={self.first: 'fixed'}),
                         revision, self.path)
        self.assertEqual(self.path.read_bytes(), saved)

    def test_damaged_file_is_not_replaced_by_an_old_export(self):
        self.read()
        self.path.write_bytes(b'{')
        with self.assertRaises(ValueError):
            self.read()
        self.assertEqual(self.path.read_bytes(), b'{')

    def test_aborted_write_preserves_previous_file(self):
        initial, revision = self.read()
        with patch('review_store.os.replace', side_effect=OSError('disk error')):
            with self.assertRaises(OSError):
                write_review(dict(initial, scores={self.first: []}), revision, self.path)
        self.assertEqual(self.read(), (initial, revision))
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])

    def test_concurrent_writers_only_one_succeeds(self):
        initial, revision = self.read()

        def attempt(score):
            try:
                write_review(dict(initial, scores={self.first: [score]}), revision, self.path)
                return score
            except ReviewConflict:
                return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            winners = [score for score in pool.map(attempt, (4, 5)) if score is not None]
        self.assertEqual(len(winners), 1)
        self.assertEqual(self.read()[0]['scores'][self.first], winners)

    def test_removed_document_cannot_be_recreated_by_stale_post(self):
        initial, revision = self.read()
        self.path.unlink()
        with self.assertRaises(ReviewConflict):
            write_review(initial, revision, self.path)
        self.assertFalse(self.path.exists())
