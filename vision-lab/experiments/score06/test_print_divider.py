import unittest

import numpy as np

from paper import HALF, RADIUS, SIDE
from print_divider import shaft_divider, sloping_divider, visible_divider


def printed_line(radius=60, contrast=.6):
    return np.float32(1 - contrast * np.exp(-.5 * ((RADIUS - radius) / .32) ** 2))


def mark(**changes):
    return dict(dict(score=8, range=[7, 8], xy=[61.5, 0]), **changes)


class PrintDividerTests(unittest.TestCase):
    def test_large_ten_ring_shift_needs_most_of_the_circle_and_is_bounded(self):
        y, x = np.indices((400, 400))
        h = np.array([[1/800, 0, -.25], [0, 1/800, -.25], [0, 0, 1.]])
        distance = np.hypot(x-218, y-200)/4
        ink = np.uint8(220-160*np.exp(-.5*((distance-20)/.3)**2))
        image = np.repeat(ink[:, :, None], 3, axis=2)
        self.assertEqual(sloping_divider(image, h, [25, 0]), 4)
        image[200:, 190:] = 20
        image[:150, :200] = 20
        self.assertEqual(sloping_divider(image, h, [25, 0]), 0)

    def test_submillimetre_shift_needs_matching_long_arcs(self):
        y, x = np.indices((600, 600))
        h = np.array([[1/800, 0, -.375], [0, 1/800, -.375], [0, 0, 1.]])
        distance = np.hypot(x-300, y-300)/4
        ink = np.uint8(220-160*np.exp(-.5*((distance-60.5)/.3)**2))
        image = np.repeat(ink[:, :, None], 3, axis=2)
        self.assertEqual(shaft_divider(image, h, [63.1, 0], 3.5), (.5, 2.))
        image[300:] = np.roll(image[300:], 1, axis=1)
        self.assertEqual(shaft_divider(image, h, [63.1, 0], 3.5)[0], 0.)

    def test_ten_ring_shift_follows_the_ray_and_requires_distributed_ink(self):
        y, x = np.indices((400, 400))
        h = np.array([[1/800, 0, -.25], [0, 1/800, -.25], [0, 0, 1.]])
        distance = np.hypot(x-208, y-200)/4
        ink = np.uint8(220-160*np.exp(-.5*((distance-20)/.3)**2))
        image = np.repeat(ink[:, :, None], 3, axis=2)
        image[140:215, 190:] = 10
        self.assertAlmostEqual(sloping_divider(image, h, [27, 0]), 2, delta=.25)
        self.assertAlmostEqual(sloping_divider(image, h, [-27, 0]), -2, delta=.25)
        image[:, :210] = 220
        self.assertEqual(sloping_divider(image, h, [27, 0]), 0)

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
