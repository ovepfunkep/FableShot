import itertools
import math
import random
import unittest

from metrics import evaluate, stats


def offer(x, score=8, y=0):
    return {"xy": [x, y], "score": score}


def label(x, lo=8, hi=8, precision="exact", y=0):
    return {"xy": [x, y], "target": [lo, hi], "precision": precision}


class MetricsTest(unittest.TestCase):
    def test_cardinality_precedes_distance(self):
        # Taking the zero-error pair would leave only one match.
        result = evaluate([offer(0), offer(-10)], [label(0), label(10)])
        self.assertEqual([(p["pred"], p["truth"]) for p in result["pairs"]], [(0, 1), (1, 0)])
        self.assertEqual(result["fp"], [])
        self.assertEqual(result["fn"], [])

    def test_minimum_distance_beats_score_agreement(self):
        result = evaluate([offer(4, 9), offer(1, 8)], [label(0, 9, 9), label(5)])
        self.assertEqual([p["mm"] for p in result["pairs"]], [1, 1])
        self.assertEqual(stats([result])["within"], 0)

    def test_duplicates_and_boundary(self):
        result = evaluate([offer(6, y=8), offer(6, y=8), offer(40.00001)], [label(0), label(30)])
        self.assertEqual(len(result["fp"]), 2)
        self.assertIn(2, result["fp"])
        self.assertEqual(result["fn"], [1])
        self.assertEqual(stats([result])["p95MM"], 10)
        self.assertEqual(len(evaluate([offer(1)], [label(1), label(1)], 0)["pairs"]), 1)

    def test_empty_and_unmatched(self):
        neither = stats([evaluate([], [])])
        for key in ("precision", "recall", "f1", "meanMM", "medianMM", "p95MM"):
            self.assertIsNone(neither[key])
        missing = stats([evaluate([], [label(0)])])
        self.assertIsNone(missing["precision"])
        self.assertEqual(missing["recall"], 0)
        extra = stats([evaluate([offer(0)], [])])
        self.assertIsNone(extra["recall"])
        self.assertEqual(extra["precision"], 0)
        self.assertEqual(stats([evaluate([offer(11)], [label(0)])])["f1"], 0)

    def test_pooled_rates_and_independent_uncertainty(self):
        a = evaluate([offer(0, 7), offer(23), offer(49, 7), offer(80)],
                     [label(0, 7, 8), label(20, precision="approximate"), label(40)])
        b = evaluate([], [label(0), label(20)])
        pooled = stats(iter([a, b]))
        self.assertEqual((pooled["tp"], pooled["fp"], pooled["fn"]), (3, 1, 2))
        self.assertEqual(pooled["precision"], 3 / 4)
        self.assertEqual(pooled["recall"], 3 / 5)
        self.assertEqual(pooled["f1"], 6 / 9)
        self.assertEqual(pooled["meanMM"], 4)
        self.assertEqual(pooled["medianMM"], 3)
        self.assertAlmostEqual(pooled["p95MM"], 8.4)
        self.assertEqual(pooled["within"], 2)
        self.assertEqual(pooled["exactScores"], 2)
        self.assertEqual(pooled["correctExactScores"], 1)
        self.assertEqual(pooled["approxTP"], 1)

    def test_invalid_inputs(self):
        for gate in (-1, math.inf, math.nan):
            with self.assertRaises(ValueError):
                evaluate([], [], gate)
        with self.assertRaises(ValueError):
            evaluate([offer(math.nan)], [])

    def test_random_small_sets_agree_with_exhaustive_search(self):
        rng = random.Random(631)
        for _ in range(100):
            pred = [offer(rng.randrange(20), y=rng.randrange(20)) for _ in range(rng.randrange(5))]
            truth = [label(rng.randrange(20), y=rng.randrange(20)) for _ in range(rng.randrange(5))]
            result = evaluate(pred, truth)
            best = (0, 0)
            for k in range(1, min(len(pred), len(truth)) + 1):
                for chosen in itertools.combinations(pred, k):
                    for assigned in itertools.permutations(truth, k):
                        errors = [math.dist(a["xy"], b["xy"]) for a, b in zip(chosen, assigned)]
                        if max(errors) <= 10:
                            best = min(best, (-k, sum(errors)))
            self.assertEqual(len(result["pairs"]), -best[0])
            self.assertAlmostEqual(sum(p["mm"] for p in result["pairs"]), best[1])


if __name__ == "__main__":
    unittest.main()
