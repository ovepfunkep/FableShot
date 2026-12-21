import json
import os
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import cv2 as cv
import numpy as np

from capture import digest
from diary_archive import load_cases
from regression_inputs import MAX_REVIEW_MARKS, collect, manual_scores, read_edits, read_review, reviewed_photos
from test_diary_archive import _case, _PNG


def _png(level):
    return cv.imencode('.png', np.full((32, 48, 3), level, np.uint8))[1].tobytes()


class RegressionInputsTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.downloads = Path(directory.name)
        self.inbox = self.downloads / 'input'
        self.inbox.mkdir()
        self.lab = self.downloads / 'lab'

    def export(self, name, case, images, parts=1, part=1):
        path = self.downloads / name
        path.parent.mkdir(exist_ok=True)
        case['date'] = '2000-01-01'
        case['attempts'] = case['attempts'][:len(images)]
        folder = 'cases/' + case['id']
        manifest = dict(schemaVersion=1, product='FableShot Vision', part=part, parts=parts, cases=[case['id']])
        with ZipFile(path, 'w') as archive:
            archive.writestr('manifest.json', json.dumps(manifest))
            for attempt, png in zip(case['attempts'], images, strict=True):
                frame = attempt['frames'][0]
                frame['pngBytes'] = len(png)
                archive.writestr(f"{folder}/{attempt['sessionId']}/{frame['frameId']}.png", png)
            archive.writestr(folder + '/case.json', json.dumps(case))

    def collect(self):
        return collect(self.downloads, self.lab, self.inbox)

    def test_owner_folders_import_one_level_and_label_anonymous_duplicates(self):
        self.export('FableShot-Vision-test.zip', _case('series'), [_PNG])
        owner = self.inbox / 'Группа А'
        owner.mkdir()
        (owner / 'same.PNG').write_bytes(_PNG)
        for i, extension in enumerate(('JPG', 'Jpeg'), 1):
            image = cv.imencode('.jpg', np.full((32, 48, 3), 60 * i, np.uint8))[1]
            (owner / ('sample.' + extension)).write_bytes(image.tobytes())
        (owner / 'nested').mkdir()
        (owner / 'nested/photo.png').write_bytes(_png(55))
        self.export('input/Группа А/nested/hidden.zip', _case('hidden'), [_png(10)])
        rows, archives, duplicates = self.collect()
        self.assertEqual((len(rows), archives, duplicates), (3, 1, 1))
        self.assertEqual({row['owner'] for row in rows}, {'Группа А'})
        self.assertEqual(rows[0]['diary'], [8, 8, 0])

    def test_renamed_diagnostic_zip_is_specific_to_input(self):
        self.export('ordinary.zip', _case('outside'), [_PNG])
        self.export('input/обычный.ZIP', _case('plain'), [_png(10)])
        self.export('input/A/файл.zip', _case('named'), [_png(20)])
        self.export('input/B FableShot-Vision-test.zip', _case('prefix'), [_png(30)])
        with ZipFile(self.inbox / 'other.zip', 'w') as archive:
            archive.writestr('manifest.json', json.dumps(dict(product='other')))
        (self.inbox / 'broken.zip').write_bytes(b'not a zip')
        rows, archives, _ = self.collect()
        self.assertEqual(archives, 3)
        self.assertEqual({r['case']: r['owner'] for r in rows}, {'plain': '', 'named': 'A', 'prefix': 'B'})

    def test_arbitrary_parts_import_independently(self):
        self.export('input/A/first.zip', _case('one'), [_PNG], parts=2)
        self.assertEqual(len(self.collect()[0]), 1)
        self.export('input/B/second.zip', _case('two'), [_png(10)], parts=2, part=2)
        self.assertEqual(self.collect()[1:], (2, 0))
        self.export('input/A/second.zip', _case('two'), [_png(10)], parts=2, part=2)
        self.assertEqual(self.collect()[1:], (3, 1))

    def test_batch_preview_uses_owner_metadata_without_changing_normal_collection(self):
        self.export('FableShot-Vision-test.zip', _case('same'), [_PNG])
        batch = self.downloads / ('batch-' + 'a' * 32)
        self.export(batch / 'копия.zip', _case('same'), [_PNG])
        (batch / 'owner.json').write_text(json.dumps('Тест А'), encoding='utf-8')
        anonymous = self.inbox / ('batch-' + 'b' * 32)
        anonymous.mkdir()
        (anonymous / 'owner.json').write_text('""', encoding='utf-8')
        (anonymous / 'image.png').write_bytes(_png(99))
        rows, archives, duplicates = collect(self.downloads, self.lab, self.inbox, extra=[batch])
        self.assertEqual((archives, duplicates), (2, 1))
        self.assertEqual([r['owner'] for r in rows], ['Тест А', ''])
        self.assertEqual([r['owner'] for r in self.collect()[0]], ['', ''])
        missing = self.downloads / 'missing'
        rows, archives, duplicates = collect(downloads=missing, lab=missing, inbox=missing, extra=(batch,))
        self.assertEqual((len(rows), archives, duplicates), (1, 1, 0))
        self.assertEqual(rows[0]['owner'], 'Тест А')

    def test_linked_files_and_junctions_are_skipped(self):
        (self.inbox / 'regular.png').write_bytes(_PNG)
        self.export('input/junction/photo.zip', _case('ignored'), [_png(22)])
        (self.inbox / 'linked.png').write_bytes(_png(55))
        actual = Path.lstat

        def metadata(path):
            info = actual(path)
            if path.name in ('junction', 'linked.png'):
                return SimpleNamespace(st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT, st_mode=info.st_mode)
            return info

        with patch.object(Path, 'lstat', metadata):
            rows, archives, _ = self.collect()
        self.assertEqual((len(rows), archives), (1, 0))

    def test_import_keeps_profile_variants_but_standalone_benchmark_is_strict(self):
        name = 'FableShot-Vision-test.zip'
        for value in (1, 4.5, 20):
            with self.subTest(value=value):
                case = _case('series')
                case['target']['shaftDiameterMm'] = value
                self.export(name, case, [_PNG])
                rows, _, _ = self.collect()
                self.assertEqual(rows[0]['target'], case['target'])
                self.assertEqual(rows[0]['diary'], [8, 8, 0])
                with self.assertRaisesRegex(ValueError, 'target profile'):
                    load_cases(self.downloads / name)

    def test_full_x_face_import_preserves_profile_and_ten_point_x(self):
        case = _case('series')
        case['target']['profileId'] = 'wa-indoor-full-x-v1'
        case['actualSeries']['shots'][0].update(points=10, code='X')
        case['actualSeries']['total'] = 18
        self.export('FableShot-Vision-test.zip', case, [_PNG])
        rows, _, _ = self.collect()
        self.assertEqual(rows[0]['target'], case['target'])
        self.assertEqual(rows[0]['diary'], [10, 8, 0])
        case['actualSeries']['target'] = dict(case['target'], profileId='wa-indoor-outer-v1')
        self.export('FableShot-Vision-test.zip', case, [_PNG])
        with self.assertRaises(ValueError):
            self.collect()

    def test_all_profiles_from_diagnostic_zips(self):
        from target_profile import FACES
        for profile, face in FACES.items():
            case = _case('series')
            case['target'].update(profileId=profile, diameterMm=face.diameters[-1] if face.diameters else 525)
            if face.vertical:
                case['actualSeries']['shots'][0].update(spot=2, point=dict(x=.1, y=0))
            self.export('FableShot-Vision-test.zip', case, [_PNG])
            rows, _, _ = self.collect()
            self.assertEqual(rows[0]['target'], case['target'])
            if face.vertical:
                self.assertEqual(rows[0]['diaryPoints'][0], [.1, 0., 2])

    def test_profile_variants_require_a_valid_number_and_the_same_sheet(self):
        invalid = [dict(shaftDiameterMm=v) for v in (None, True, '4.5', .99, 20.1, float('nan'), float('inf'))]
        invalid.extend([dict(profileId='other'), dict(diameterMm=601), dict(unknown=1)])
        for changes in invalid:
            with self.subTest(changes=changes):
                case = _case('series')
                case['target'].update(changes)
                self.export('FableShot-Vision-test.zip', case, [_PNG])
                with self.assertRaises(ValueError):
                    self.collect()

    def test_variant_and_diary_must_agree_even_at_numeric_boundary(self):
        for value, recorded in ((4.5, 6), (1, True)):
            with self.subTest(value=value, recorded=recorded):
                case = _case('series')
                case['target']['shaftDiameterMm'] = value
                case['actualSeries']['target'] = dict(case['target'], shaftDiameterMm=recorded)
                self.export('FableShot-Vision-test.zip', case, [_PNG])
                with self.assertRaises(ValueError):
                    self.collect()

    def test_conflicting_profile_in_duplicate_export_cannot_supply_diary(self):
        first = _case('series')
        del first['actualSeries']
        self.export('FableShot-Vision-a.zip', first, [_PNG])
        latest = _case('series')
        latest['target']['shaftDiameterMm'] = 4.5
        self.export('FableShot-Vision-b.zip', latest, [_PNG])
        with self.assertRaises(ValueError):
            self.collect()

    def test_duplicates_keep_recorded_scores_and_attempt_order(self):
        first = _case('series')
        del first['actualSeries']
        self.export('FableShot-Vision-old.zip', first, [_PNG])
        self.export('Mobile Devices/FableShot-Vision-new.zip', _case('series'), [_PNG, _png(45)])
        (self.inbox / 'copy.png').write_bytes(_PNG)
        rows, archives, duplicates = self.collect()
        self.assertEqual((len(rows), archives, duplicates), (2, 2, 2))
        ordered = sorted(rows, key=lambda row: row['attempt'])
        self.assertEqual([(r['capture'], r['final']) for r in ordered], [('capture-4', False), ('capture-1', True)])
        self.assertTrue(all(r['diary'] == [8, 8, 0] and r['attempts'] == 2 for r in ordered))

    def test_diary_coordinates_retain_indices_and_ignore_malformed_values(self):
        for invalid in [None, {}, 2, dict(x=True, y=.1), dict(x='2', y=.2), dict(x=.1, y=[2]),
                        dict(x=float('inf'), y=.1), dict(x=1, y=1), dict(x=10**400, y=0)]:
            with self.subTest(invalid=invalid):
                case = _case('series')
                shots = case['actualSeries']['shots']
                shots[0]['point'] = invalid
                shots[1]['point'] = dict(x=.25, y=-.125)
                del shots[2]['point']
                self.export('FableShot-Vision-test.zip', case, [_PNG])
                row = self.collect()[0][0]
                self.assertEqual(row['diary'], [8, 8, 0])
                self.assertEqual(row['diaryPoints'], [None, [.25, -.125], None])

    def test_duplicate_photo_uses_one_snapshot_for_points_and_score_order(self):
        self.export('FableShot-Vision-a.zip', _case('series'), [_PNG])
        second = _case('series')
        shots = second['actualSeries']['shots']
        shots.reverse()
        shots[1]['point'] = shots[2]['point'] = dict(x=.125, y=-.25)
        self.export('FableShot-Vision-b.zip', second, [_PNG])
        rows, _, duplicates = self.collect()
        self.assertEqual(duplicates, 1)
        self.assertEqual(rows[0]['diary'], [0, 8, 8])
        self.assertEqual(rows[0]['diaryPoints'], [None, [.125, -.25], [.125, -.25]])

    def test_removed_and_missing_diary_keep_distinct_photos_without_scores(self):
        removed = _case('a')
        removed['target']['shaftDiameterMm'] = 4.5
        removed['actualSeries'].update(status='removed', count=0, total=0, shots=[], target=None)
        self.export('FableShot-Vision-a.zip', removed, [_PNG])
        unknown = _case('b')
        del unknown['actualSeries']
        self.export('Telegram Desktop/FableShot-Vision-b.zip', unknown, [_png(10)])
        rows, _, duplicates = self.collect()
        self.assertEqual(duplicates, 0)
        self.assertEqual(next(r for r in rows if r['case'] == 'a')['target'], removed['target'])
        self.assertEqual({r['case']: (r['state'], r['diary']) for r in rows},
                         {'a': ('removed', None), 'b': (None, None)})
        self.assertTrue(all(r['diaryPoints'] is None for r in rows))

    def test_longer_export_supersedes_earlier_final_with_reordered_scores(self):
        self.export('FableShot-Vision-a.zip', _case('series'), [_PNG])
        latest = _case('series')
        latest['actualSeries']['shots'].reverse()
        self.export('FableShot-Vision-b.zip', latest, [_PNG, _png(45)])
        rows, _, duplicates = self.collect()
        self.assertEqual((len(rows), duplicates), (2, 1))
        self.assertEqual([r['capture'] for r in rows if r['final']], ['capture-1'])
        self.assertTrue(all(r['attempts'] == 2 for r in rows))

    def test_repeated_image_retains_last_attempt(self):
        self.export('FableShot-Vision-a.zip', _case('series'), [_PNG, _PNG])
        rows, _, duplicates = self.collect()
        row, = rows
        self.assertEqual((duplicates, row['capture'], row['attempt'], row['final']), (1, 'capture-1', 2, True))

    def test_discarded_attempts_and_missing_frames_use_last_complete_photo(self):
        later = _case('series')
        later['discardedAttempts'] = 1
        later['attempts'][-1]['missingFrames'] = 1
        self.export('FableShot-Vision-latest.zip', later, [_png(40), _png(70)])
        self.export('FableShot-Vision-old.zip', _case('series'), [_PNG])
        rows, _, _ = self.collect()
        self.assertEqual([r['sha'] for r in rows if r['final']], [digest(_png(40))])

    def test_incomplete_export_imported(self):
        self.export('FableShot-Vision-part-1-of-2.zip', _case('series'), [_PNG], parts=2)
        self.assertEqual(len(self.collect()[0]), 1)

    def test_conflicting_diary_scores_for_same_image_rejected(self):
        self.export('FableShot-Vision-a.zip', _case('a'), [_PNG])
        other = _case('b')
        other['actualSeries']['shots'][0]['points'] = 7
        other['actualSeries']['total'] = 15
        self.export('FableShot-Vision-b.zip', other, [_PNG])
        with self.assertRaises(ValueError):
            self.collect()

    def test_latest_manual_changes_override_and_clear_specific_scores(self):
        first, second, third = (digest(_png(i)) for i in range(3))
        older = self.downloads / 'FableShot-Score06-labels-z.json'
        newer = self.inbox / 'FableShot-Score06-labels-a.json'
        older.write_text(json.dumps(dict(schema='score06-labels/1', scores={first: [4], second: [3], third: [1]})))
        newer.write_text(json.dumps(dict(schema='score06-labels/1', scores={first: [0, 10, 10], second: None})))
        os.utime(older, (1000000000, 1000000000))
        self.assertEqual(manual_scores(self.downloads, self.inbox), {first: [0, 10, 10], third: [1]})

    def test_empty_photo_zero_score_and_reset_are_distinct(self):
        blank, zero, cleared = (digest(_png(i)) for i in range(3))
        older = self.downloads / 'FableShot-Score06-labels-old.json'
        newer = self.inbox / 'FableShot-Score06-labels-new.json'
        previous = {blank: [5], zero: [], cleared: []}
        edits = {blank: [], zero: [0], cleared: None}
        older.write_text(json.dumps(dict(schema='score06-labels/1', scores=previous)))
        newer.write_text(json.dumps(dict(schema='score06-labels/1', scores=edits)))
        os.utime(older, (1000000000, 1000000000))
        self.assertEqual(read_edits(self.downloads, self.inbox), ({blank: [], zero: [0]}, {}))

    def test_invalid_manual_scores_rejected(self):
        path = self.inbox / 'FableShot-Score06-labels.json'
        sha = digest(_PNG)
        for key, scores in [('bad', [1]), (sha, ''), (sha, [0] * 7), (sha, [True]), (sha, [-1]), (sha, [11])]:
            with self.subTest(key=key, scores=scores):
                path.write_text(json.dumps(dict(schema='score06-labels/1', scores={key: scores})))
                with self.assertRaises(ValueError):
                    manual_scores(self.downloads, self.inbox)

    def test_long_photo_answers_and_import_guard(self):
        sha = digest(_PNG)
        path = self.inbox / 'FableShot-Score06-labels.json'
        for answer in ([8] * 8, dict(required=[8] * 7, optional=[[8, 9]]), [7] * MAX_REVIEW_MARKS):
            path.write_text(json.dumps(dict(schema='score06-labels/2', scores={sha: answer})))
            self.assertEqual(manual_scores(self.downloads, self.inbox), {sha: answer})
        path.write_text(json.dumps(dict(schema='score06-labels/2', scores={sha: [8] * (MAX_REVIEW_MARKS+1)})))
        with self.assertRaises(ValueError):
            manual_scores(self.downloads, self.inbox)

    def test_ranges_optional_marks_and_comments_round_trip(self):
        first, second, blank, zero = (digest(_png(i)) for i in range(4))
        scores = {first: dict(required=[[6, 8], 7, 7, [0, 0]], optional=[10, [2, 4]]),
                  second: dict(required=[], optional=[[0, 10]]), blank: [], zero: [0]}
        comments = {first: '  Разметка\n<пример>  ', second: 'я' * 4000}
        removed = {blank: False, second: True}
        path = self.inbox / 'FableShot-Score06-labels.json'
        path.write_text(json.dumps(dict(schema='score06-labels/2', scores=scores, comments=comments, removed=removed)))
        self.assertEqual(read_review(self.downloads, self.inbox), (scores, removed, comments))
        self.assertEqual(read_edits(self.downloads, self.inbox), (scores, removed))
        self.assertEqual(manual_scores(self.downloads, self.inbox), scores)

    def test_legacy_replacement_and_comment_resets_are_independent(self):
        keys = [digest(_png(i)) for i in range(4)]
        first, second, third, fourth = keys
        initial = self.downloads / 'FableShot-Score06-labels-a.json'
        legacy = self.inbox / 'FableShot-Score06-labels-b.json'
        latest = self.downloads / 'FableShot-Score06-labels-c.json'
        scores = {first: dict(required=[8], optional=[7]), second: [3]}
        initial.write_text(json.dumps(dict(schema='score06-labels/2', scores=scores, comments=dict.fromkeys(keys, 'a'))))
        legacy.write_text(json.dumps(dict(schema='score06-labels/1', scores={first: [5, 5]})))
        latest.write_text(json.dumps(dict(schema='score06-labels/2', scores={second: None},
                                          comments={second: None, third: '', fourth: ' \t\n'})))
        os.utime(initial, (1000000000, 1000000000))
        os.utime(legacy, (1000000010, 1000000010))
        self.assertEqual(read_review(self.downloads, self.inbox), ({first: [5, 5]}, {}, {first: 'a'}))

    def test_invalid_structured_answers_rejected(self):
        sha = digest(_PNG)
        path = self.inbox / 'FableShot-Score06-labels.json'
        invalid = [dict(required=[1]), dict(optional=[1]), dict(required=[], optional=[]),
                   dict(required=[1], optional=None), dict(required=[1] * MAX_REVIEW_MARKS, optional=[2]),
                   [[3, 5]]]
        for mark in (True, [True, 5], [2, 1], [-1, 0], [1, 11], [1, 2, 3], [5], '1', 1.5):
            invalid.append(dict(required=[5], optional=[mark]))
        for answer in invalid:
            with self.subTest(answer=answer):
                path.write_text(json.dumps(dict(schema='score06-labels/2', scores={sha: answer})))
                with self.assertRaises(ValueError):
                    read_review(self.downloads, self.inbox)
        path.write_text(json.dumps(dict(schema='score06-labels/1', scores={sha: dict(required=[5], optional=[])})))
        with self.assertRaises(ValueError):
            read_review(self.downloads, self.inbox)

    def test_invalid_comments_rejected(self):
        sha = digest(_PNG)
        path = self.inbox / 'FableShot-Score06-labels.json'
        for notes in ([], {'bad': 'text'}, {sha: False}, {sha: 'x' * 4001}):
            with self.subTest(notes=notes):
                path.write_text(json.dumps(dict(schema='score06-labels/2', scores={}, comments=notes)))
                with self.assertRaises(ValueError):
                    read_review(self.downloads, self.inbox)

    def test_trash_and_restore_preserve_scores_and_other_trash_flags(self):
        first, second = digest(_PNG), digest(_png(8))
        older = self.downloads / 'FableShot-Score06-labels-z.json'
        newer = self.inbox / 'FableShot-Score06-labels-a.json'
        scores = {first: [4, 4], second: [0]}
        older.write_text(json.dumps(dict(schema='score06-labels/1', scores=scores,
                                         removed={first: True, second: True})))
        os.utime(older, (1000000000, 1000000000))
        self.assertEqual(read_edits(self.downloads, self.inbox), (scores, {first: True, second: True}))
        newer.write_text(json.dumps(dict(schema='score06-labels/1', scores={}, removed={first: False})))
        self.assertEqual(read_edits(self.downloads, self.inbox), (scores, {first: False, second: True}))
        self.assertEqual(manual_scores(self.downloads, self.inbox), scores)

    def test_invalid_trash_flags_rejected(self):
        path = self.inbox / 'FableShot-Score06-labels.json'
        sha = digest(_PNG)
        for removed in ([], {'bad': True}, {sha: 1}, {sha: 'false'}, {sha: None}):
            with self.subTest(removed=removed):
                path.write_text(json.dumps(dict(schema='score06-labels/1', scores={}, removed=removed)))
                with self.assertRaises(ValueError):
                    read_edits(self.downloads, self.inbox)

    def test_review_uses_only_reviewed_photos_and_preserves_intervals(self):
        key = digest(_PNG)
        hit = dict(point=[11, 12], score=[6, 7], precision='approximate')
        frames = [dict(sha256=key, reviewed=True, hits=[hit]), dict(sha256=digest(_png(8)), reviewed=False, hits=[])]
        answers = self.downloads / 'FableShot-review-answers.json'
        answers.write_text(json.dumps(dict(schema='fableshot-manual-six/1', frames=frames)))
        with patch('regression_inputs.LOCAL', self.lab):
            labels = reviewed_photos(self.downloads)
        self.assertEqual(labels, {key: dict(H=None, hits=[dict(pt=[11, 12], target=[6, 7], precision='approximate')])})
