import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from regression import (MODES, _replay, frame_numbers, partition, process_photo, publish, recognize_modes,
                        render, score_row, totals, with_profile)
from regression_inputs import merge_import
from score_expectations import compare_expectations


# One pixel corresponds to one millimetre in these synthetic labels.
SCALE = [.005, 0, 0, 0, .005, 0, 0, 0, 1]


def photo(sha, diary=None, final=True):
    return dict(sha=sha, diary=diary, final=final, raw=b'private', case='series')


def output(*marks, pending=()):
    return dict(status='ok', ms=1.2, H=SCALE, pending=list(pending),
                proposals=[dict(pt=[x, 0], score=score) for x, score in marks])


def failed():
    return dict(status='registration_failed', ms=1, H=None, pending=[], proposals=[])


class RegressionTests(unittest.TestCase):
    def replay_pair(self, manual, shaft_score, *, quick=True, cached=True):
        photos = [dict(photo(name, [9]), ordinal=i, raw=name) for i, name in enumerate(('a', 'b'), 1)]
        outputs = {key: output((1, 9)) for key in MODES}
        saved = {p['sha']: dict(score_row(p, {}, {}, {}, outputs), width=12, height=10)
                 for p in photos} if cached else {}
        with patch('regression.decode') as decode, patch('regression.load'), \
                patch('regression.recognize', return_value=output((1, shaft_score))) as shafts, \
                patch('regression.recognize_modes', return_value=outputs) as full:
            decode.return_value.shape = (10, 12, 3)
            rows = _replay(photos, saved, {}, {}, manual, quick=quick)
            self.assertEqual([r['sha'] for r in rows], ['a', 'b'])
            for call in shafts.call_args_list:
                self.assertEqual(call.kwargs, dict(shafts_only=True, inspect_shafts=True))
            return rows, shafts.call_count, full.call_count

    def test_quick_uses_current_answers_and_stops_on_a_mismatch(self):
        rows, quick, full = self.replay_pair({'b': [8]}, 7)
        self.assertEqual((quick, full), (1, 0))
        self.assertEqual(rows[1]['shafts']['scores'], [7])
        self.assertEqual(rows[1]['original']['shafts']['scores'], [7])
        self.assertEqual(rows[1]['rings']['scores'], [9])

    def test_last_fix_triggers_one_full_run_even_if_it_reveals_a_regression(self):
        rows, quick, full = self.replay_pair({'b': [8]}, 8)
        self.assertEqual((quick, full), (1, 2))
        self.assertFalse(rows[1]['shafts']['exact'])
        self.assertEqual(self.replay_pair({}, 7)[1:], (0, 2))

    def test_import_never_triggers_full_and_uncached_run_processes_each_once(self):
        self.assertEqual(self.replay_pair({}, 7, quick=False)[1:], (0, 0))
        self.assertEqual(self.replay_pair({}, 7, quick=False, cached=False)[1:], (0, 2))

    def test_import_only_runs_new_photos_and_refreshes_manual_comparison(self):
        source = photo('old', [9])
        outputs = {key: output((1, 9)) for key in MODES}
        prior = dict(score_row(source, {}, {}, {'old': [8]}, outputs), width=12, height=10)
        with patch('regression.decode') as decode, patch('regression.recognize_modes', return_value=outputs) as run:
            decode.return_value.shape = (10, 12, 3)
            for expected in ({'old': [9]}, {}):
                row = process_photo(source, None, {}, {}, expected, prior)
                self.assertTrue(row['shafts']['exact'])
                self.assertEqual(row['kind'], 'manual' if expected else 'diary')
            self.assertFalse(prior['shafts']['exact'])
            decode.assert_not_called()
            run.assert_not_called()
            process_photo(photo('new'), None, {}, {}, {})
            decode.assert_called_once()
            run.assert_called_once()

    def test_import_merges_a_duplicate_and_updates_the_final_attempt(self):
        first = dict(photo('a'), owner='', attempt=1, attempts=1, discarded=0)
        latest = dict(first, sha='b', attempt=2, attempts=2)
        rows = merge_import([first], [dict(first), latest])
        self.assertEqual([(r['sha'], r['final']) for r in rows], [('a', False), ('b', True)])
        self.assertTrue(first['final'])

    def test_explicit_shafts_mode_is_independent_and_reported(self):
        image = object()
        results = [output((12, 9)), failed(), output((12, 10))]
        with patch('regression.recognize', side_effect=results) as infer:
            outputs = recognize_modes(image, None)
        self.assertEqual(list(outputs), ['rings', 'classic', 'shafts'])
        self.assertEqual([call.kwargs for call in infer.call_args_list], [
            dict(rings=True), dict(rings=False),
            dict(shafts_only=True, inspect_shafts=True)])
        row = score_row(photo('new', [10]), {}, {}, {}, outputs)
        self.assertFalse(row['rings']['exact'])
        self.assertTrue(row['shafts']['exact'])
        self.assertEqual(totals([row])['diary']['shafts']['exact'], 1)

    def test_times_include_unlabelled_failed_and_nonfinal_photos_once_per_mode(self):
        unknown = score_row(photo('unknown'), {}, {}, {},
                            dict(rings=dict(failed(), ms=91), classic=dict(output(), ms=3)))
        early = score_row(photo('early', [9], final=False), {}, {}, {},
                          dict(rings=dict(output(), ms=0), classic=dict(failed(), ms=14)))
        edited = score_row(photo('edited', [8]), {}, {}, {'edited': [9]},
                           dict(rings=dict(output(), ms=10), classic=dict(output(), ms=7)))
        self.assertEqual(totals([unknown, early, edited])['timingMs'], {
            'rings': dict(mean=33.7, min=0, max=91, successMean=None),
            'classic': dict(mean=8, min=3, max=14, successMean=None),
        })
        self.assertEqual(totals([unknown])['timingMs']['rings'], dict(mean=91, min=91, max=91, successMean=None))
        self.assertEqual(totals([])['timingMs'], {})
        for row in (early, edited):
            row['rings']['scores'] = [0]
        self.assertEqual(totals([unknown, early, edited])['timingMs']['rings']['successMean'], 5)

    def test_paper_correction_is_the_primary_result_for_all_references(self):
        frame = photo('tear', [9])
        rings = output((22, 10))
        rings.update(damageAdjusted=True)
        rings['proposals'][0].update(range=[9, 10], positionUncertain=True)
        row = score_row(frame, {}, {}, {'tear': [10]}, dict(rings=rings, classic=failed()))
        for result in (row, row['original']):
            self.assertTrue(result['rings']['damageAdjusted'])
            self.assertNotIn('damageReview', result['rings'])
            self.assertTrue(result['rings']['proposals'][0]['positionUncertain'])
            self.assertEqual(result['rings']['scores'], [10])
            self.assertEqual(result['rings']['ranges'], [[9, 10]])
        self.assertTrue(row['rings']['exact'])
        self.assertFalse(row['original']['rings']['exact'])
        self.assertNotIn('damageAdjusted', row['classic'])

    def test_neighbour_is_scored_once_and_matched_to_optional_range(self):
        rings = output((12, 10), (63, 7))
        neighbour = rings['proposals'][1]
        neighbour.update(reason='nearby', range=[7, 8])
        manual = {'range': dict(required=[10], optional=[[7, 8]])}
        row = score_row(photo('range', [10, 7]), {}, {}, manual, dict(rings=rings, classic=failed()))
        result = row['rings']
        self.assertEqual(result['scores'], [7, 10])
        self.assertEqual(result['ranges'], [[7, 8], [10, 10]])
        self.assertEqual(result['optionalMatches'], 1)
        self.assertTrue(result['exact'])
        self.assertEqual(row['original']['rings']['matches'], 2)
        self.assertNotIn('nearby', result)
        self.assertNotIn('withQuestions', result)
        self.assertEqual(result['proposals'][1]['reason'], 'nearby')
        stats = totals([row])['manual']['rings']
        self.assertEqual(stats['predicted'], 2)
        self.assertEqual(stats['optionalMatches'], 1)
        self.assertEqual(stats['withQuestions'], dict(matches=1, optionalMatches=1, exact=1))
        neighbour['range'] = [7, 7]
        changed = score_row(photo('range'), {}, {}, manual, dict(rings=rings, classic=failed()))
        self.assertFalse(changed['rings']['exact'])
        self.assertEqual(changed['rings']['rangeIssues'][0]['expected'], [7, 8])
        self.assertEqual(totals([changed])['manual']['rings']['rangeIssues'], 1)

    def test_grade_clarification_keeps_fixed_neighbour_and_mark_count(self):
        rings = output((35, 9), (34, 9))
        rings['proposals'][0].update(range=[8, 9])
        rings['proposals'][1].update(reason='nearby', range=[9, 9])
        row = score_row(photo('pair'), {}, {}, {'pair': [8, 9]}, dict(rings=rings, classic=failed()))
        result = row['rings']
        self.assertEqual(result['scores'], [9, 9])
        self.assertEqual(result['ranges'], [[9, 9], [8, 9]])
        self.assertEqual(result['extraIndices'], [1])
        self.assertEqual(result['matches'], 1)
        self.assertEqual(result['delta'], 1)
        actual = result['withQuestions']
        self.assertEqual(actual['matches'], 2)
        self.assertTrue(actual['exact'])
        self.assertEqual(actual['answers'], [dict(index=1, slot=0, score=8)])
        # Neither an answer nor an extra grade should create another point.
        single = compare_expectations([7], [7, 8], [], [[7, 8]], allow_answers=True)
        self.assertEqual(single['matches'], 1)
        self.assertFalse(single['exact'])
        self.assertEqual(compare_expectations([9], [0], [], [[9, 9]], allow_answers=True)['matches'], 0)

    def test_diagnostic_positions_do_not_change_manual_scores_or_expose_raw_diary_points(self):
        frame = dict(photo('positions', [9]), diaryPoints=[[.1, 0]])
        rings = output((40, 9))
        rings['proposals'][0]['positionUncertain'] = True
        result = score_row(frame, {}, {}, {'positions': [9]}, dict(rings=rings, classic=failed()))
        self.assertNotIn('diaryPoints', result)
        self.assertTrue(result['rings']['exact'])
        self.assertTrue(result['rings']['proposals'][0]['positionUncertain'])
        self.assertEqual(result['rings']['positions']['unmatchedDiary'], [0])
        self.assertEqual(result['original']['rings']['positions'], result['rings']['positions'])
        self.assertIsNone(result['classic']['positions'])

    def test_profile_changes_line_touch_without_changing_original_predictions(self):
        prediction = dict(xy=[42.9, 0], score=9, range=[8, 9], uncertaintyMm=0)
        self.assertEqual(with_profile(prediction, 6), prediction)
        adjusted = with_profile(prediction, 5.6)
        self.assertEqual(adjusted['score'], 8)
        self.assertEqual(adjusted['range'], [8, 8])
        self.assertEqual(prediction['score'], 9)

    def test_spot_uses_exported_shaft_width_without_adding_a_five(self):
        source = dict(photo('spot', [6]), target=dict(shaftDiameterMm=5))
        raw = dict(output(), registration='spot', proposals=[
            dict(pt=[x, 0], xy=[x, 0], score=6, range=[6, 6]) for x in (100, 103)])
        row = score_row(source, {}, {}, {}, {'shafts': raw})['shafts']
        self.assertEqual(row['scores'], [6])
        self.assertEqual(row['ranges'], [[6, 6]])
        self.assertEqual(row['pending'], 1)
        self.assertTrue(row['proposals'][0]['positionUncertain'])
        self.assertEqual(len(raw['proposals']), 2)

    def test_failed_html_publication_keeps_previous_report_and_rolls_back_import(self):
        with tempfile.TemporaryDirectory() as root:
            output = Path(root)
            (output / 'input').mkdir()
            incoming = output / 'upload'
            incoming.mkdir()
            previous = output / 'regression.json'
            previous.write_text('old')
            (output / 'index.html').mkdir()  # A file cannot replace the directory.
            with patch('regression.OUTPUT', output), self.assertRaises(OSError):
                publish({'rows': []}, [], incoming)
            self.assertEqual(previous.read_text(), 'old')
            self.assertTrue(incoming.is_dir())
            self.assertEqual(list((output / 'input').iterdir()), [])

    def test_import_preserves_numbers_including_absent_and_trashed_photos(self):
        previous = dict(rows=[dict(sha='known', ordinal=1)], trash=[dict(sha='deleted', ordinal=2)])
        photos = [photo('new'), photo('known')]
        numbers = frame_numbers(photos, previous)
        active, _ = partition(photos, {}, numbers)
        self.assertEqual([(p['ordinal'], p['sha']) for p in active], [(1, 'known'), (3, 'new')])
        more = frame_numbers([photo('deleted'), photo('another')], dict(frameNumbers=numbers))
        self.assertEqual(more, {'known': 1, 'deleted': 2, 'new': 3, 'another': 4})

    def test_neighbour_counts_in_original_and_manual_results_without_duplicate(self):
        rings = output((35, 9), (34, 9), pending=[dict(pt=[30, 2])])
        rings['proposals'][1].update(reason='nearby', range=[9, 9])
        row = score_row(photo('pair', [9]), {}, {}, {'pair': [9, 9]}, dict(rings=rings, classic=failed()))
        self.assertEqual(row['original']['rings']['extra'], [9])
        self.assertEqual(row['rings']['scores'], [9, 9])
        self.assertTrue(row['rings']['exact'])
        self.assertEqual(row['rings']['pending'], 1)
        self.assertEqual(row['rings']['delta'], 0)
        self.assertNotIn('nearby', row['classic'])

    def test_removed_photo_keeps_its_number_but_no_image_or_replacement_attempt(self):
        samples = [dict(photo(key, final=key != 'first'), owner='', date='', source='data.zip', capture=key)
                   for key in ('first', 'last', 'other')]
        active, trash = partition(samples, {'last': True, 'other': False})
        self.assertEqual([r['ordinal'] for r in active], [1, 3])
        self.assertFalse(active[0]['final'])
        self.assertEqual([r['ordinal'] for r in trash], [2])
        self.assertNotIn('raw', trash[0])
        self.assertNotIn('diary', trash[0])
        self.assertEqual(partition(samples, {r['sha']: True for r in samples})[0], [])

    def test_only_final_attempt_counts_even_when_it_failed(self):
        diary = [2, 0, 2]
        perfect = output((170, 2), (210, 0), (175, 2))
        first = score_row(photo('first', diary, final=False), {}, {}, {},
                          dict(rings=perfect, classic=perfect))
        last = score_row(photo('last', diary), {}, {}, {},
                         dict(rings=failed(), classic=output((170, 2), pending=perfect['proposals'])))
        self.assertTrue(first['rings']['exact'])
        self.assertEqual(last['expected'], [0, 2, 2])
        self.assertEqual(last['rings']['missing'], [0, 2, 2])
        self.assertEqual(last['classic']['missing'], [0, 2])
        self.assertEqual(last['classic']['pending'], 3)
        self.assertNotIn('raw', last)
        self.assertNotIn('case', last)
        summary = totals([first, last])['diary']
        self.assertEqual(summary['rings']['series'], 1)
        self.assertEqual(summary['rings']['registered'], 0)
        self.assertEqual(summary['rings']['matches'], 0)
        self.assertIsNone(summary['rings']['precision'])
        self.assertEqual(summary['classic']['matches'], 1)
        self.assertEqual(summary['classic']['predicted'], 1)

    def test_manual_override_keeps_final_diary_comparison_and_reset_restores_it(self):
        outputs = dict(rings=output((110, 5)), classic=output((170, 2)))
        first = score_row(photo('first', [2], final=False), {}, {}, {}, outputs)
        last = photo('last', [2])
        edited = score_row(last, {}, {}, {'last': [5]}, outputs)
        self.assertEqual(edited['kind'], 'manual')
        self.assertEqual(edited['original']['kind'], 'diary')
        self.assertEqual(edited['original']['expected'], [2])
        self.assertTrue(edited['rings']['exact'])
        self.assertFalse(edited['original']['rings']['exact'])
        self.assertTrue(edited['original']['classic']['exact'])
        self.assertFalse(edited['classic']['exact'])
        summary = totals([first, edited])
        self.assertEqual(summary['manual']['rings']['exact'], 1)
        self.assertEqual(summary['diary']['rings']['series'], 0)
        self.assertEqual(summary['allDiary']['rings']['series'], 1)
        self.assertEqual(summary['allDiary']['classic']['exact'], 1)
        reset = score_row(last, {}, {}, {}, outputs)
        for field in ('kind', 'expected', 'rings', 'classic'):
            self.assertEqual(reset[field], edited['original'][field])
        restored = totals([first, reset])
        self.assertEqual(restored['manual']['rings']['series'], 0)
        self.assertEqual(restored['diary'], summary['allDiary'])

    def test_manual_overrides_points_without_mixing_assignment_and_scores(self):
        labels = {'marked': dict(H=SCALE, hits=[dict(pt=[50, 0], target=[8, 8], precision='exact')])}
        outputs = dict(rings=output((110, 5)), classic=output((50, 8)))
        edited = score_row(photo('marked'), labels, {}, {'marked': [5]}, outputs)
        self.assertEqual(edited['points'], labels['marked']['hits'])
        self.assertEqual(edited['original']['kind'], 'points')
        self.assertEqual(edited['original']['rings']['fn'], [0])
        self.assertEqual(edited['original']['classic']['matches'], 1)
        self.assertNotIn('pairs', edited['classic'])
        self.assertEqual(edited['classic']['missing'], [5])
        self.assertTrue(edited['rings']['exact'])
        self.assertEqual(totals([edited])['points']['classic']['tp'], 0)
        reset = score_row(photo('marked'), labels, {}, {}, outputs)
        self.assertEqual(reset['classic'], edited['original']['classic'])
        self.assertEqual(totals([reset])['points']['classic']['tp'], 1)

    def test_empty_manual_reference_differs_from_zero_and_no_override(self):
        sample = photo('blank')
        outputs = dict(rings=output(), classic=output((210, 0)))
        empty = score_row(sample, {}, {'blank': [4]}, {'blank': []}, outputs)
        self.assertEqual(empty['original']['kind'], 'owner')
        self.assertEqual(empty['original']['expected'], [4])
        self.assertEqual(empty['kind'], 'manual')
        self.assertEqual(empty['expected'], [])
        self.assertTrue(empty['rings']['exact'])
        self.assertEqual(empty['classic']['extra'], [0])
        self.assertEqual(totals([empty])['manual']['rings']['exact'], 1)
        zero = score_row(sample, {}, {}, {'blank': [0]}, outputs)
        self.assertEqual(zero['rings']['missing'], [0])
        self.assertTrue(zero['classic']['exact'])
        self.assertEqual(zero['original']['kind'], 'unknown')
        self.assertIsNone(zero['original']['expected'])
        self.assertNotIn('matches', zero['original']['rings'])

    def test_manual_updates_and_unlabelled_photos(self):
        outputs = dict(rings=output((110, 5)), classic=failed())
        owner = score_row(photo('owner'), {}, {'owner': [5]}, {}, outputs)
        single = photo('single')
        before = score_row(single, {}, {}, {}, outputs)
        self.assertIsNone(before['expected'])
        self.assertNotIn('matches', before['rings'])
        self.assertEqual(before['rings']['scores'], [5])
        self.assertEqual(totals([before])['unknown'], 1)
        added = score_row(single, {}, {}, {'single': [4]}, outputs)
        self.assertFalse(added['rings']['exact'])
        updated = score_row(single, {}, {}, {'single': [5]}, outputs)
        self.assertTrue(updated['rings']['exact'])
        summary = totals([owner, updated])
        self.assertEqual(summary['singles']['rings']['series'], 2)
        self.assertEqual(summary['manual']['rings']['series'], 1)
        self.assertEqual(summary['singles']['rings']['exact'], 2)
        self.assertEqual(summary['singles']['classic']['missing'], 2)
        self.assertEqual(summary['diary']['rings']['series'], 0)
        self.assertEqual(summary['unknown'], 0)
        self.assertEqual(score_row(single, {}, {}, {}, outputs)['kind'], 'unknown')

    def test_overlapping_ranges_prioritize_required_then_optional_then_specificity(self):
        result = compare_expectations([6, 5], [[5, 6], [3, 5]], [5], [[5, 6], [3, 5]])
        self.assertEqual(result['matches'], 2)
        self.assertEqual(result['optionalMatches'], 0)
        self.assertTrue(result['exact'])
        self.assertIsNone(result['delta'])
        bonus = compare_expectations([6, 5], [[5, 6]], [5], [[5, 6], None])
        self.assertEqual(bonus['matches'], 1)
        self.assertEqual(bonus['optionalScores'], [5])
        self.assertTrue(bonus['exact'])
        narrow = compare_expectations([5], [[2, 7], [5, 6], 5], [5])
        self.assertEqual(narrow['missing'], [[2, 7], [5, 6]])
        self.assertEqual(narrow['optionalScores'], [])
        self.assertFalse(narrow['exact'])

    def test_strict_range_requires_both_bounds_and_a_nominal_score_inside(self):
        for ranges, actual in [(None, [6, 6]), ([None], [6, 6]), ([[6, 7]], [6, 7]), ([[4, 6]], [4, 6])]:
            with self.subTest(ranges=ranges):
                result = compare_expectations([6], [[5, 6]], [], ranges)
                self.assertEqual(result['matches'], 0)
                self.assertFalse(result['exact'])
                self.assertEqual(result['missing'], [])
                self.assertEqual(result['extra'], [])
                self.assertEqual(len(result['rangeIssues']), 1)
                issue = result['rangeIssues'][0]
                self.assertEqual((issue['score'], issue['expected'], issue['actual']), (6, [5, 6], actual))
                self.assertEqual((issue['slot'], issue['index']), (0, 0))
                self.assertFalse(issue['optional'])
        for score in (5, 6):
            self.assertTrue(compare_expectations([score], [[5, 6]], [], [[5, 6]])['exact'])
        outside = compare_expectations([4], [[5, 6]], [], [[5, 6]])
        self.assertEqual(outside['matches'], 0)
        self.assertFalse(outside['exact'])
        self.assertTrue(compare_expectations([6], [6], [], [[5, 6]])['exact'])

    def test_large_multiset_keeps_duplicates_and_late_clarification_slots_distinct(self):
        expected = [8] * 32 + [[8, 9]]
        scores = [8] * 33 + [9]
        result = compare_expectations(scores, expected, [9])
        self.assertEqual((result['matches'], result['optionalIndices']), (32, [33]))
        self.assertEqual(result['rangeIssues'][0]['slot'], 32)
        self.assertEqual(result['rangeIssues'][0]['index'], 32)
        self.assertFalse(result['exact'])
        ranges = [None] * 32 + [[8, 9], None]
        self.assertTrue(compare_expectations(scores, expected, [9], ranges)['exact'])

    def test_optional_range_may_be_absent_but_must_match_if_present(self):
        absent = compare_expectations([], [], [[5, 6]])
        self.assertTrue(absent['exact'])
        self.assertEqual(absent['rangeIssues'], [])
        single = compare_expectations([6], [], [[5, 6]])
        self.assertFalse(single['exact'])
        self.assertEqual(single['optionalMatches'], 0)
        self.assertEqual(single['optionalScores'], [])
        self.assertEqual(single['extra'], [])
        self.assertEqual(single['missing'], [])
        self.assertEqual(len(single['rangeIssues']), 1)
        self.assertTrue(single['rangeIssues'][0]['optional'])
        required = compare_expectations([6], [6], [[5, 6]], [[5, 6]])
        self.assertTrue(required['exact'])
        self.assertEqual(required['matches'], 1)
        self.assertEqual(required['optionalMatches'], 0)
        self.assertEqual(required['rangeIssues'], [])

    def test_range_duplicates_are_paired_once_even_when_the_nominals_are_identical(self):
        ranges = [[5, 6], [6, 7]]
        result = compare_expectations([6, 6], [[6, 7], [5, 6]], [], ranges)
        self.assertTrue(result['exact'])
        self.assertEqual(result['matches'], 2)
        self.assertEqual(result['rangeIssues'], [])
        repeated = compare_expectations([6, 6], [[5, 6], [5, 6]], [], ranges)
        self.assertEqual(repeated['matches'], 1)
        self.assertEqual(len(repeated['rangeIssues']), 1)
        self.assertEqual(repeated['rangeIssues'][0]['actual'], [6, 7])
        self.assertEqual(repeated['extra'], [])
        self.assertEqual(repeated['missing'], [])
        self.assertFalse(repeated['exact'])

    def test_row_keeps_ranges_aligned_and_separates_uncertainty_from_missing_scores(self):
        edit = dict(required=[[6, 7], [5, 6], [8, 9]], optional=[[2, 3]])
        rings = output((35, 9), (95, 6), (160, 3), (85, 6))
        rings['proposals'][0].update(range=[8, 9], scoreAmbiguous=False)
        rings['proposals'][1].update(range=[5, 6])
        rings['proposals'][2].update(range=[2, 3], scoreAmbiguous=False)
        rings['proposals'][3].update(range=[6, 7], scoreAmbiguous=True)
        row = score_row(photo('ranges'), {}, {}, {'ranges': edit}, dict(rings=rings, classic=failed()))
        result = row['rings']
        self.assertEqual(result['scores'], [3, 6, 6, 9])
        self.assertEqual(result['ranges'], [[3, 3], [5, 6], [6, 7], [9, 9]])
        self.assertEqual(result['proposals'][1]['range'], [5, 6])
        self.assertEqual(result['proposals'][3]['range'], [6, 7])
        self.assertEqual(result['matches'], 2)
        self.assertEqual(result['missing'], [])
        self.assertEqual(result['extra'], [])
        self.assertCountEqual([(i['score'], i['optional']) for i in result['rangeIssues']],
                              [(9, False), (3, True)])
        summary = totals([row])
        for group in ('manual', 'singles'):
            self.assertEqual(summary[group]['rings']['rangeIssues'], 2)
            self.assertEqual(summary[group]['rings']['extra'], 0)
            self.assertEqual(summary[group]['rings']['missing'], 0)
            self.assertEqual(summary[group]['classic']['rangeIssues'], 0)
            self.assertEqual(summary[group]['classic']['missing'], 3)

    def test_duplicates_and_optional_zero_each_consume_one_result(self):
        result = compare_expectations([3, 3, 0, 3, 3], [3, 3], [[0, 1], 3],
                                      [None, None, [0, 1], None, None])
        self.assertEqual(result['matches'], 2)
        self.assertEqual(result['optionalMatches'], 2)
        self.assertEqual(result['optionalScores'], [0, 3])
        self.assertEqual(result['extra'], [3])
        self.assertFalse(result['exact'])
        self.assertIsNone(result['delta'])
        empty = compare_expectations([], [], [[0, 1]])
        self.assertTrue(empty['exact'])
        self.assertIsNone(empty['delta'])
        self.assertEqual(compare_expectations([4, 8], [8, 2], [])['delta'], 2)
        self.assertIsNone(compare_expectations([4], [[4, 5]], [])['delta'])

    def test_range_edits_keep_input_order_and_distinct_summary_rates(self):
        edit = dict(required=[7, [1, 3]], optional=[[4, 5], 0])
        outputs = dict(rings=output((65, 7), (110, 5), (10, 10)), classic=failed())
        outputs['rings']['proposals'][1]['range'] = [4, 5]
        edited = score_row(photo('edited', [6]), {}, {}, {'edited': edit}, outputs)
        self.assertEqual(edited['expected'], edit['required'])
        self.assertEqual(edited['optional'], edit['optional'])
        self.assertEqual(edited['original']['expected'], [6])
        self.assertEqual(edited['original']['rings']['delta'], 16)
        self.assertEqual(edited['rings']['missing'], [[1, 3]])
        self.assertEqual(edited['rings']['extra'], [10])
        self.assertEqual(edited['rings']['optionalScores'], [5])
        single = score_row(photo('owner'), {}, {'owner': [7]}, {}, outputs)
        summary = totals([edited, single])
        manual = summary['manual']['rings']
        self.assertEqual((manual['optionalMatches'], manual['optionalExpected']), (1, 2))
        self.assertEqual((manual['matches'], manual['expected'], manual['extra']), (1, 2, 1))
        self.assertEqual(manual['precision'], 2 / 3)
        self.assertEqual(manual['recall'], 1 / 2)
        self.assertAlmostEqual(manual['f1'], 4 / 7)
        singles = summary['singles']['rings']
        self.assertEqual((singles['optionalMatches'], singles['optionalExpected']), (1, 2))
        self.assertEqual((singles['matches'], singles['expected'], singles['extra']), (2, 3, 3))
        self.assertEqual(singles['precision'], 3 / 6)
        self.assertIsNone(singles['meanAbsoluteTotalError'])
        self.assertIsNone(manual['meanAbsoluteTotalError'])
        self.assertEqual(summary['allDiary']['rings']['meanAbsoluteTotalError'], 16)

    def test_optional_only_and_exact_manual_sums(self):
        outputs = dict(rings=output((110, 5)), classic=failed())
        bonus = dict(required=[], optional=[5])
        row = score_row(photo('edited'), {}, {}, {'edited': bonus}, outputs)
        summary = totals([row])['manual']['rings']
        self.assertEqual(summary['precision'], 1)
        self.assertEqual(summary['extra'], 0)
        self.assertIsNone(summary['recall'])
        self.assertIsNone(summary['f1'])
        fixed = dict(required=[5, 2], optional=[])
        first = score_row(photo('one'), {}, {}, {'one': fixed}, outputs)
        last = score_row(photo('two'), {}, {}, {'two': [3, 1]}, outputs)
        self.assertEqual(first['expected'], [5, 2])
        self.assertEqual(last['expected'], [1, 3])
        self.assertEqual(totals([first, last])['manual']['rings']['meanAbsoluteTotalError'], 1.5)

    def test_interval_requires_both_nearby_position_and_correct_score(self):
        labels = {'marked': dict(H=SCALE, hits=[
            dict(pt=[0, 0], target=[9, 10], precision='approximate'),
            dict(pt=[50, 0], target=[8, 8], precision='exact'),
        ])}
        outputs = dict(rings=output((10, 10), (50, 8)), classic=output((11, 10), (50, 7)))
        row = score_row(photo('marked'), labels, {}, {}, outputs)
        self.assertTrue(row['rings']['exact'])
        self.assertFalse(row['classic']['exact'])
        self.assertEqual(row['classic']['matches'], 0)
        summary = totals([row])['points']
        self.assertEqual(summary['rings']['within'], 2)
        self.assertEqual(summary['rings']['approxTP'], 1)
        self.assertEqual(summary['classic']['tp'], 1)
        self.assertEqual(summary['classic']['fn'], 1)
        self.assertEqual(summary['classic']['fp'], 1)
        self.assertEqual(summary['classic']['correctExactScores'], 0)

    def test_missing_label_scale_uses_same_available_projection_on_failure(self):
        hit = dict(pt=[100, 0], target=[6, 6], precision='exact')
        labels = {'marked': dict(H=None, hits=[hit])}
        outputs = dict(rings=output((94, 6)), classic=failed())
        row = score_row(photo('marked'), labels, {}, {}, outputs)
        self.assertTrue(row['estimatedScale'])
        self.assertAlmostEqual(row['rings']['pairs'][0]['mm'], 6)
        self.assertEqual(row['classic']['fn'], [0])
        self.assertFalse(row['classic']['exact'])

    def test_report_source_cannot_end_embedded_script(self):
        source = 'Фото </script><script>alert(1)</script>.zip'
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'index.html'
            with patch.object(Path, 'read_text', return_value='__REPORT__'):
                render(dict(rows=[dict(source=source)]), [], path)
            data = path.read_text(encoding='utf-8')
        self.assertNotIn('</script>', data)
        self.assertEqual(json.loads(data)['rows'][0]['source'], source)
