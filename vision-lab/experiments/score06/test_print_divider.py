import unittest

import numpy as np

from paper import HALF, RADIUS, SIDE
from print_divider import visible_divider


def printed_line(radius=60, contrast=.6):
    return np.float32(1 - contrast * np.exp(-.5 * ((RADIUS - radius) / .32) ** 2))


def mark(**changes):
    return dict(dict(score=8, range=[7, 8], xy=[61.5, 0]), **changes)


class PrintDividerTests(unittest.TestCase):
    def test_either_uninterrupted_arc_is_sufficient(self):
        for half in (slice(None, HALF), slice(HALF, None)):
            light = printed_line()
            light[half] = 0
            self.assertTrue(visible_divider(light, mark()))
        self.assertTrue(visible_divider(printed_line(100), mark(score=6, range=[5, 6], xy=[0, -101])))

    def test_neither_broken_nor_displaced_print_resolves_a_question(self):
        light = printed_line()
        light[HALF-12] = 1
        light[HALF+12] = 1
        self.assertTrue(visible_divider(light, mark()))
        light[HALF-15:HALF-12] = 1
        light[HALF+12:HALF+15] = 1
        self.assertFalse(visible_divider(light, mark()))
        self.assertFalse(visible_divider(printed_line(61), mark()))
        self.assertFalse(visible_divider(printed_line(contrast=.05), mark()))
        self.assertFalse(visible_divider(np.ones((SIDE, SIDE), np.float32), mark()))
        self.assertFalse(visible_divider(printed_line() * .25, mark()))

    def test_position_uncertainty_and_close_or_different_boundaries_are_preserved(self):
        light = printed_line()
        for point in (mark(positionUncertain=True), mark(xy=[62, 0]), mark(xy=[62.8, 0]),
                      mark(score=7, xy=[64, 0]), mark(range=[8, 8]), mark(range=[8, 9])):
            with self.subTest(point=point):
                self.assertFalse(visible_divider(light, point))
        self.assertFalse(visible_divider(printed_line(80), mark(score=7, range=[6, 7], xy=[81, 0])))
