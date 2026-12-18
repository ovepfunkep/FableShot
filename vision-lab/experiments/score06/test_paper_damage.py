"""Position-only validation on artificial cutouts, without passing their masks."""
import unittest

import cv2 as cv
import numpy as np

from damage_cases import cases
from metrics import evaluate
from paper import GRID, HALF, SCALE, SIDE
from paper_damage import damage_review, missing_print


def _review(light, border):
    raster = np.uint8(np.repeat(light[:, :, None], 3, axis=2) * 200)
    return damage_review(raster, light, border, .35, np.linalg.inv(GRID), [])


def _within_two_mm(centres, proposals):
    expected = [dict(xy=(np.asarray(pt) - HALF) / SCALE, precision='exact', target=[0, 10])
                for pt in centres]
    return len(evaluate(proposals, expected, gate=2)['pairs'])


class PaperDamageTests(unittest.TestCase):
    def test_synthetic_cutouts_only_use_visible_paper(self):
        hits = total = empty = count = 0
        missed = []
        for case in cases():
            count += 1
            light = case['light'] / np.median(case['light'])
            points = _review(light, np.full_like(light, 16))
            centres = case['centres']
            total += len(centres)
            self.assertIsInstance(points, list, case['name'])
            if not centres:
                empty += 1
                self.assertEqual(points, [], case['name'])
                continue
            for p in points:
                self.assertIs(p['positionUncertain'], True, case['name'])
                self.assertTrue(np.isfinite(p['xy']).all(), case['name'])
            matches = _within_two_mm(centres, points)
            self.assertEqual(len(points), matches, case['name'])
            if matches < len(centres):
                missed.append(case['name'])
            hits += matches
        self.assertEqual((count, total, empty), (42, 36, 12))
        self.assertGreaterEqual(hits, 28, missed)

    def test_only_reconsiders_obscured_results_and_keeps_source_intact(self):
        light = np.ones((SIDE, SIDE), np.float32)
        cv.circle(light, (HALF, HALF), 18 * SCALE, .04, -1)
        border = np.full_like(light, 16)
        raster = np.uint8(np.repeat(light[:, :, None], 3, axis=2) * 200)
        args = raster, light, border, .35, np.linalg.inv(GRID)
        outside = dict(xy=[50, 0], score=8)
        obscured = dict(xy=[0, 0], score=10)
        self.assertIsNone(damage_review(*args, [outside]))
        self.assertEqual(damage_review(*args, [obscured]), [])
        self.assertEqual(damage_review(*args, [outside, obscured]),
                         [dict(outside, positionUncertain=True)])
        self.assertNotIn('positionUncertain', outside)
        self.assertNotIn('positionUncertain', obscured)

    def test_light_island_with_a_dark_rim_survives(self):
        light = np.ones((SIDE, SIDE), np.float32)
        cv.circle(light, (HALF, HALF), 16 * SCALE, .04, -1)
        centre = (HALF + 24*SCALE, HALF)
        cv.circle(light, centre, 4*SCALE, .12, -1)
        cv.circle(light, centre, 2*SCALE, .9, -1)
        points = _review(light, np.full_like(light, 16))
        self.assertEqual(_within_two_mm([centre], points), 1)
        self.assertEqual(len(points), 1)

    def test_recovery_keeps_the_six_mark_limit_including_preserved_points(self):
        light = np.ones((SIDE, SIDE), np.float32)
        cv.circle(light, (HALF, HALF), 16*SCALE, .04, -1)
        for angle in np.linspace(0, 2*np.pi, 8, endpoint=False):
            centre = np.rint(HALF + 24*SCALE*np.array([np.cos(angle), np.sin(angle)])).astype(int)
            cv.circle(light, tuple(centre), 4*SCALE, .12, -1)
            cv.circle(light, tuple(centre), 2*SCALE, .9, -1)
        raster = np.uint8(np.repeat(light[:, :, None], 3, axis=2) * 200)
        marks = damage_review(raster, light, np.full_like(light, 16), .35, np.linalg.inv(GRID),
                              [dict(xy=[50, 0], score=8), dict(xy=[0, 0], score=10)])
        self.assertEqual(len(marks), 6)
        self.assertEqual(marks[0]['xy'], [50, 0])
        self.assertTrue(all(23 <= np.linalg.norm(p['xy']) <= 25 for p in marks[1:]))

    def test_clean_paper_and_small_spot_have_no_large_cutout(self):
        light = np.ones((SIDE, SIDE), np.float32)
        border = np.full_like(light, 16)
        self.assertIsNone(_review(light, border))
        cv.circle(light, (HALF, HALF), 3 * SCALE, .04, -1)
        self.assertIsNone(_review(light, border))

    def test_smooth_cutout_needs_a_visible_mark_and_valid_pixels(self):
        light = np.ones((SIDE, SIDE), np.float32)
        cv.ellipse(light, (HALF, HALF), (52, 40), 27, 0, 360, .04, -1)
        border = np.full_like(light, 16)
        mask = missing_print(light, border, .35)
        self.assertEqual(mask.dtype, np.uint8)
        self.assertEqual(mask.shape, light.shape)
        self.assertEqual(set(np.unique(mask)), {0, 1})
        self.assertEqual(mask[HALF, HALF], 1)
        self.assertEqual(_review(light, border), [])
        cv.circle(border, (HALF, HALF), 90, 0, -1)
        self.assertFalse(missing_print(light, border, .35).any())
        self.assertIsNone(_review(light, border))
