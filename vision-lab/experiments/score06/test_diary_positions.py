import json
import unittest

from diary_positions import compare_positions


_H = [.005, 0, -.5, 0, .005, -.5, 0, 0, 1]


class DiaryPositionTests(unittest.TestCase):
    def test_missing_points_or_invalid_registration_do_not_create_errors(self):
        for photo in [{}, dict(diaryPoints=None), dict(diaryPoints=[None, ['bad', 0], [1, 2]])]:
            self.assertIsNone(compare_positions(photo, dict(H=_H)))
        photo = dict(diaryPoints=[[0, 0]])
        for matrix in [None, [], [0]*9, [float('nan')]*9, ['bad']*9]:
            self.assertIsNone(compare_positions(photo, dict(H=matrix, proposals=[dict(xy=[0, 0])])))
        self.assertIsNone(compare_positions(photo, dict(H=_H, status='registration_failed')))

    def test_positions_ignore_scores_retain_original_indices_and_use_millimetres(self):
        photo = dict(diaryPoints=[None, [.1, -.1], [0, 0], [0, .4]], diary=[0, 5, 10, 5])
        output = dict(H=_H, proposals=[dict(pt=[103, 104], score=5), dict(xy=[20, -20], score=10),
                                       dict(xy=[0, 90.01], score=5)])
        result = compare_positions(photo, output)
        self.assertEqual([(p['pred'], p['diary']) for p in result['pairs']], [(1, 1), (0, 2)])
        self.assertAlmostEqual(result['meanMM'], 2.5)
        self.assertEqual(result['unmatchedPred'], [2])
        self.assertEqual(result['unmatchedDiary'], [3])
        self.assertEqual(json.loads(json.dumps(result, allow_nan=False)), result)

    def test_maximum_cardinality_beats_local_nearest_and_gate_is_inclusive(self):
        # The first prediction is closest to the only label reachable by the second one.
        photo = dict(diaryPoints=[[0, 0], [.05, 0]])
        output = dict(H=_H, proposals=[dict(xy=[1, 0]), dict(xy=[-10, 0])])
        result = compare_positions(photo, output)
        self.assertEqual(result['pairs'], [dict(pred=1, diary=0, mm=10), dict(pred=0, diary=1, mm=9)])
        self.assertEqual(result['unmatchedPred'], [])
        self.assertEqual(result['unmatchedDiary'], [])
        self.assertEqual(result['meanMM'], 9.5)

    def test_minimum_total_distance_breaks_ties_in_cardinality(self):
        photo = dict(diaryPoints=[[0, 0], [.04, 0]])
        proposals = [dict(xy=[7, 0]), dict(xy=[2, 0])]
        result = compare_positions(photo, dict(H=_H, proposals=proposals))
        self.assertEqual(result['meanMM'], 1.5)

    def test_duplicates_and_empty_proposals_are_not_collapsed(self):
        photo = dict(diaryPoints=[[0, 0], None, [0, 0]])
        empty = compare_positions(photo, dict(H=_H, proposals=[]))
        self.assertEqual(empty['unmatchedDiary'], [0, 2])
        self.assertIsNone(empty['meanMM'])
        result = compare_positions(photo, dict(H=_H, proposals=[dict(xy=[0, 0]), dict(pt=[float('inf'), 0])]))
        self.assertEqual(len(result['pairs']), 1)
        self.assertEqual(result['unmatchedPred'], [1])
        self.assertEqual(sorted([result['pairs'][0]['diary'], *result['unmatchedDiary']]), [0, 2])
