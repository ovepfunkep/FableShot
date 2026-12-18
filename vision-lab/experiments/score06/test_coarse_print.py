import unittest
from unittest.mock import patch

import cv2 as cv
import numpy as np

from coarse_print import supported_print, verified_peaks
from paper import GRID, HALF, SCALE, SIDE
from print_peaks import _CONTRAST, _same_patch, print_peaks
from single import recognize
from test_paper import H, sheet


class CoarsePrintTests(unittest.TestCase):
    def setUp(self):
        self.raster = cv.warpPerspective(sheet(), GRID @ H, (SIDE, SIDE))
        self.border = np.full((SIDE, SIDE), 20., np.float32)
        self.light = self.raster.max(axis=2) / np.float32(230)
        self.field = np.zeros_like(self.light)

    def verify(self, *points):
        return verified_peaks([dict(xy=p) for p in points], self.field, self.raster,
                              self.light, self.border, .5, np.linalg.inv(GRID),
                              np.eye(3), _CONTRAST, _same_patch, black_value=120)

    def test_paper_at_the_outer_edge_is_valid_but_missing_pixels_are_not(self):
        x = HALF + 195 * SCALE
        self.assertTrue(supported_print(self.raster, self.border, x, HALF, coarse=True))
        self.border[:, x:] = 0
        self.assertFalse(supported_print(self.raster, self.border, x, HALF, coarse=True))

    def test_peaks_require_the_expected_colour_even_on_a_strong_edge(self):
        for x in (HALF - 55*SCALE, HALF + 55*SCALE):
            cv.circle(self.light, (x, HALF), 6, .05, -1)
            cv.circle(self.field, (x, HALF), 5, .86, -1)
        self.raster[:, :HALF] = (220, 220, 220)
        accepted, pending = self.verify((-55, 0), (55, 0))
        self.assertEqual(len(accepted), 1)
        np.testing.assert_allclose(accepted[0]['xy'], [55, 0], atol=.5)
        self.assertEqual(pending, [])

    def test_bright_neutral_print_must_agree_with_the_sheets_black_band(self):
        x = HALF + 140 * SCALE
        self.raster[:, x-30:x+31] = (165, 165, 165)
        self.assertTrue(supported_print(self.raster, self.border, x, HALF, black_value=145))
        self.assertFalse(supported_print(self.raster, self.border, x, HALF, black_value=65))
        self.raster[:, x-30:x+31] = (32, 90, 165)
        self.assertFalse(supported_print(self.raster, self.border, x, HALF, black_value=145))

    def test_dark_core_needs_surrounding_black_print(self):
        x = HALF + 130*SCALE
        cv.circle(self.light, (x, HALF), 6, .02, -1)
        self.assertEqual([p['score'] for p in self.verify()[0]], [4])
        self.light[:, x-30:x+31] = .94
        cv.circle(self.light, (x, HALF), 6, .02, -1)
        self.assertEqual(self.verify()[0], [])

    def test_one_connected_patch_only_supplies_one_score(self):
        left, right = HALF - 12*SCALE, HALF + 12*SCALE
        for x in (left, right):
            cv.circle(self.light, (x, HALF), 6, .06, -1)
            cv.circle(self.field, (x, HALF), 5, .85, -1)
        points = [(-12, 0), (12, 0)]
        self.assertEqual(len(self.verify(*points)[0]), 2)
        cv.line(self.light, (left, HALF), (right, HALF), .2, 4)
        accepted, pending = self.verify(*points)
        self.assertEqual((len(accepted), len(pending)), (1, 1))

    def test_black_print_does_not_merge_independent_marks_under_bright_light(self):
        for value in (120, 160):
            with self.subTest(value=value):
                image = sheet()
                image[image == 120] = value
                for y in (238, 262):
                    cv.circle(image, (382, y), 3, (3, 3, 3), -1)
                accepted, pending = print_peaks(image, H, None, outer=True)
                self.assertEqual(sorted(p['score'] for p in accepted), [4, 4])
                self.assertEqual(pending, [])
                np.testing.assert_allclose(sorted(p['pt'] for p in accepted),
                                           [[382, 238], [382, 262]], atol=1)

    def test_overflow_reuses_only_an_audited_projection(self):
        original = dict(proposals=[{}] * 8, pending=[dict(score=5)])
        with patch('ring_registration.register_rings', return_value=None), \
                patch('ring_registration.register_outer_rings', return_value=None), \
                patch('single.register', return_value=(sheet(), H.ravel().tolist(), [])), \
                patch('single._classic', return_value=original), \
                patch('print_peaks.print_peaks', return_value=([], [])):
            self.assertEqual(recognize(sheet(), None, rings=True)['registration'], 'verified_rings')
            unverified = recognize(np.full_like(sheet(), 220), None, rings=True)
            self.assertEqual(unverified['status'], 'check_manually')
            self.assertEqual(unverified['proposals'], [])
            self.assertEqual(unverified['pending'], original['proposals'] + original['pending'])
            self.assertIs(recognize(sheet(), None), original)
            original['proposals'] = original['proposals'][:6]
            self.assertIs(recognize(sheet(), None, rings=True), original)
