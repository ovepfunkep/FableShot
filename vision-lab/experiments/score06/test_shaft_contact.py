import math
import unittest

import cv2 as cv
import numpy as np

from print_divider import shaft_divider, sloping_divider
from shaft_contact import refined_contact
from shaft_edges import Trace
from shaft_marks import _contact
from test_geometry import printed_face


class ContactTest(unittest.TestCase):
    def setUp(self):
        self.image = np.full((180, 400, 3), 205, np.uint8)
        self.trace = Trace(np.array([0., 90.]), np.array([1., 0.]),
                           np.array([300., 90.]), 8, 14, 110, False)

    def test_strict_fade_uses_whole_five_pixel_sums(self):
        samples = np.arange(0, 100, 2)
        for level in (118, 121):
            sums = np.full(len(samples), level)
            sums[29:31] -= 75
            self.assertAlmostEqual(_contact(sums, samples, 30, 8)[0], 64-1.15*8)
            sums[29] -= 1
            self.assertEqual(_contact(sums, samples, 30, 8)[0], 58)

    def test_uncertain_axis_needs_texture_across_its_core_to_stop_early(self):
        self.trace.uncertain = True
        self.image[82:99, :250] = 12
        self.image[82:99, 250:320] = 70
        self.assertIsNone(refined_contact(self.image, self.trace, 2))
        y, x = np.indices((17, 70))
        self.image[82:99, 250:320] = (5+100*((x//2+y//2) % 2))[:, :, None]
        self.assertLess(math.dist(refined_contact(self.image, self.trace, 2), (242, 90)), 3)
        self.image[82:99, :245] = 85
        self.assertIsNone(refined_contact(self.image, self.trace, 2))

    def test_one_side_under_torn_paper_requires_a_continuous_flank(self):
        self.image[82:99, :310] = 20
        self.image[92:98, 310:324] = 18
        self.assertLess(math.dist(refined_contact(self.image, self.trace, 2), (312, 90)), 1)
        self.image[92:98, 314:316] = 210
        self.assertIsNone(refined_contact(self.image, self.trace, 2))

    def test_lit_shaft_with_axial_shadow_requires_a_coherent_dark_rim(self):
        self.image[82:99, :300] = 72
        self.image[82:99, 300:303] = 15
        self.image[88:93, 303:316] = 85
        self.assertLess(math.dist(refined_contact(self.image, self.trace, 2), (292, 90)), 2)
        self.image[94:99, 300:303] = 72
        self.assertIsNone(refined_contact(self.image, self.trace, 2))

    def test_dark_rim_requires_a_clean_transition_across_the_core(self):
        cv.line(self.image, (0, 90), (300, 90), (16, 16, 16), 15)
        self.assertIsNone(refined_contact(self.image, self.trace, 2.5))
        cv.circle(self.image, (305, 90), 8, (2, 2, 2), -1)
        self.image[83:98, :303] = 16
        point = refined_contact(self.image, self.trace, 2.5)
        self.assertLess(math.dist(point, (305, 90)), 2)
        self.image[90:98, 312:345] = 12
        self.assertIsNone(refined_contact(self.image, self.trace, 2.5))

    def test_tear_needs_irregular_texture_and_loss_of_both_sides(self):
        cv.line(self.image, (0, 90), (244, 90), (4, 4, 4), 15)
        self.image[70:111, 253:301] = 20
        self.assertIsNone(refined_contact(self.image, self.trace, 2.5))
        self.image[70:111, 253:301] = np.tile([33, 40, 84, 18], 12)[None, :, None]
        point = refined_contact(self.image, self.trace, 2.5)
        self.assertLess(math.dist(point, (244, 90)), 3)
        self.image[:80] = 205
        self.assertIsNone(refined_contact(self.image, self.trace, 2.5))

    def test_dark_opening_requires_a_lit_body_and_a_hidden_flank(self):
        self.image[82:99, :285] = 30
        self.image[82:99, 285:311] = 4
        self.assertIsNone(refined_contact(self.image, self.trace, 2.5))
        self.image[70:82, 285:311] = 15
        point = refined_contact(self.image, self.trace, 2.5)
        self.assertLess(math.dist(point, (285, 90)), 2)
        self.image[82:99, :285] = 4
        self.assertIsNone(refined_contact(self.image, self.trace, 2.5))

    def test_short_tear_needs_backing_across_the_whole_core(self):
        self.image[82:99, :296] = 32
        self.image[82:99, 296:316] = 3
        np.testing.assert_allclose(refined_contact(self.image, self.trace, 2.5), [296, 90])
        self.image[91:96, 296:316] = 30
        self.assertIsNone(refined_contact(self.image, self.trace, 2.5))

    def test_blue_boundary_needs_both_flanks_and_a_resolved_tip(self):
        image, matrix = printed_face()
        cv.circle(image, (450, 450), 242, (60, 60, 60), -1)
        cv.circle(image, (450, 450), 236, (220, 130, 25), -1, cv.LINE_AA)
        move, tolerance = shaft_divider(image, matrix, [122., 0], 3.5)
        self.assertAlmostEqual(move, -2, delta=.55)
        self.assertEqual(tolerance, 3.5)
        self.assertEqual(shaft_divider(image, matrix, [122., 0], 5), (0., 5))
        image[450:] = 10
        self.assertEqual(shaft_divider(image, matrix, [122., 0], 3.5), (0., 3.5))
        cropped = np.full_like(image[:, :686], (212, 137, 19))
        self.assertEqual(shaft_divider(cropped, matrix, [122., 0], 3.5), (0., 3.5))

    def test_damaged_colour_arc_requires_support_on_both_sides(self):
        image, matrix = printed_face()
        y, x = np.ogrid[-450:450, -450:450]
        # A displaced gold disk and a tear through the two nearest arcs.
        image[np.hypot(x, y) < 100] = (38, 44, 215)
        image[np.hypot(x+6, y) <= 80] = (25, 197, 237)
        image[420:480, 480:570] = 8
        move, tolerance = shaft_divider(image, matrix, [41., 0], 3.5)
        self.assertAlmostEqual(move, -3, delta=.55)
        self.assertEqual(tolerance, 3.5)
        image[:450, 480:570] = 8
        self.assertEqual(shaft_divider(image, matrix, [41., 0], 3.5), (0., 3.5))

    def test_local_slope_requires_print_on_both_sides_of_the_gap(self):
        image, matrix = printed_face()
        y, x = np.ogrid[-450:450, -450:450]
        arc = np.arctan2(y, x)*60
        distance = np.hypot(x, y)/2 - (60 - 1.6 + .05*arc)
        light = (205 - 150*np.exp(-.5*(distance/.35)**2)).astype(np.uint8)
        image[:] = light[:, :, None]
        image[420:460] = 10
        self.assertAlmostEqual(sloping_divider(image, matrix, [62.5, 0]), -1.6, delta=.25)
        image[:450] = 205
        self.assertEqual(sloping_divider(image, matrix, [62.5, 0]), 0.)
        image[:450] = np.roll(light, -12, axis=1)[:450, :, None]
        self.assertEqual(sloping_divider(image, matrix, [62.5, 0]), 0.)
