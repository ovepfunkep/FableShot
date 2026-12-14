import os
import unittest
from pathlib import Path

import numpy as np

import native_arc
from paper import arc_measure


class NativeArcTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        default = Path(__file__).resolve().parents[2] / '.cam05-local/deep-score06/visibility.dll'
        if 'SCORE06_VISIBILITY_LIB' not in os.environ and not default.exists():
            raise unittest.SkipTest('Build visibility.cpp or set SCORE06_VISIBILITY_LIB')
        cls.native = staticmethod(native_arc.load(os.getenv('SCORE06_VISIBILITY_LIB', default)))

    def test_exact_parity_across_densities_and_strides(self):
        rng = np.random.default_rng(42)
        xs = rng.integers(38, 156 - 38, 4096)[::2]
        ys = rng.integers(38, 120 - 38, 4096)[::-2]
        for density in (0, .015, .1, .5, .99, 1):
            mask = (rng.random((156, 120)) < density).T[::-1]
            got = self.native(mask, xs, ys)
            self.assertEqual(got.dtype, np.float64)
            np.testing.assert_array_equal(got, arc_measure(mask, xs, ys))

    def test_circular_run_and_missing_context(self):
        mask = np.zeros((77, 77), np.uint8)
        point = np.array([38])
        mask[38 + 14, 38] = 1
        np.testing.assert_array_equal(self.native(mask, point, point), np.zeros((4, 1)))
        mask[38, 38 - 14] = 1
        arcs = self.native(mask, point, point)
        self.assertEqual(arcs[0, 0], 47 / 64)
        np.testing.assert_array_equal(arcs, arc_measure(mask, point, point))
        self.assertEqual(self.native(mask, [], []).shape, (4, 0))

    def test_reject_bad_inputs_before_invalid_access(self):
        mask = np.zeros((77, 77), np.uint8)
        for x, y in (([37], [38]), ([38], [39]), ([-1], [38]), ([2**32+38], [38]),
                     ([38.5], [38]), ([38], []), ([[38]], [[38]])):
            with self.assertRaises(ValueError):
                self.native(mask, x, y)
        for bad in (mask[0], mask + 2, np.zeros((0, 0), np.uint8)):
            with self.assertRaises(ValueError):
                self.native(bad, [38], [38])


if __name__ == '__main__':
    unittest.main()
