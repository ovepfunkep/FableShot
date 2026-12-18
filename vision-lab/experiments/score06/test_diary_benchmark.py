import unittest

from diary_benchmark import benchmark, compare


class DiaryBenchmarkTests(unittest.TestCase):
    def test_duplicates_misses_and_equal_totals(self):
        self.assertTrue(compare([7, 9, 7], [7, 7, 9])['exact'])
        self.assertEqual(compare([7, 9], [7, 7, 9])['matches'], 2)
        same_total = compare([7, 9], [8, 8])
        self.assertEqual(same_total['delta'], 0)
        self.assertFalse(same_total['exact'])
        self.assertEqual(same_total['matches'], 0)
        missing_zero = compare([], [0])
        self.assertEqual(missing_zero['missing'], [0])
        self.assertFalse(missing_zero['exact'])
        self.assertEqual(compare([7, 7, 7], [7])['extra'], [7, 7])

    def test_last_attempt_wins_even_if_earlier_was_perfect(self):
        def frame(name):
            return dict(id=name, image=object(), status='ok', expectedCount=1,
                        proposals=[dict(x=.115, y=0)])

        first, last = frame('first'), frame('last')
        cases = [dict(reviewStatus='abandoned', scores=[10, 10], frames=[first, last])]
        calls = []

        def infer(image):
            calls.append(image)
            if image is first['image']:
                return dict(status='ok', proposals=[dict(score=10)] * 2)
            return dict(status='registration_failed', proposals=[], pending=[dict(score=10)])

        result = benchmark(cases, infer)
        self.assertEqual(calls, [first['image'], last['image']])
        self.assertTrue(result['attempts'][0]['experiment']['exact'])
        totals = result['lastPerSeries']
        self.assertEqual(totals['archive']['matches'], 1)
        self.assertEqual(totals['experiment']['matches'], 0)
        self.assertEqual(totals['experiment']['missing'], 2)
        self.assertEqual(totals['experiment']['registered'], 0)
        self.assertEqual(totals, result['abandonedOnly'])
        self.assertIsNone(totals['experiment']['precision'])
