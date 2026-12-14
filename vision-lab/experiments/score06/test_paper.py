import unittest

import cv2 as cv
import numpy as np

from paper import arc_measure, analyze, surface

H = np.array([[1 / 200, 0, -1.25], [0, 1 / 200, -1.25], [0, 0, 1]])


def sheet():
    img = np.full((500, 500, 3), 220, np.uint8)
    for i, bgr in enumerate([(120, 120, 120), (230, 160, 30), (40, 45, 205), (32, 215, 232)]):
        cv.circle(img, (250, 250), (4 - i) * 40, bgr, -1)
    for r in range(20, 201, 20):
        cv.circle(img, (250, 250), r, (25, 25, 25), 1)
    return img


class SurfaceTests(unittest.TestCase):
    def test_isolated_defect_and_print_do_not_count(self):
        image = sheet()
        cv.circle(image, (250, 220), 4, (5, 5, 5), -1)
        result = analyze(image, H)
        self.assertEqual(result['strong'], [])
        self.assertTrue(result['compact'])

    def test_illumination(self):
        im = sheet()
        a = surface(im, H)[0]
        b = surface(im // 2, H)[0]
        self.assertLess(float(np.median(np.abs(a - b))), .01)
        self.assertIsNone(surface(im * 0, H))
        self.assertIsNone(surface(im[:50], H))

    def test_visibility_independent_of_quarter_turn(self):
        mask = np.zeros((121, 121), np.uint8)
        mask[54:80, 60:] = 1
        center = np.array([60])
        a = arc_measure(mask, center, center)
        self.assertGreater(float(a.min()), .5)
        np.testing.assert_allclose(a, arc_measure(np.rot90(mask), center, center))
