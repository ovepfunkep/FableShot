import unittest

import cv2 as cv
import numpy as np

from profile_tone import normalize, power
from single import BIN, load, recognize
from test_paper import sheet, H


class ToneTests(unittest.TestCase):
    def test_monotonic_and_clamped(self):
        image = sheet()
        self.assertAlmostEqual(normalize(image * 0, H)[1], 1)
        self.assertAlmostEqual(normalize(power(image, 3), H)[1], .75)
        self.assertAlmostEqual(normalize(power(image, .3), H)[1], 4/3)

    @unittest.skipUnless((BIN / 'register.exe').exists(), 'Build the native probes')
    def test_end_to_end_negative(self):
        arc = load(BIN / 'visibility.dll')
        image = sheet()
        blank = recognize(image * 0, arc)
        self.assertEqual((blank['status'], blank['proposals']), ('registration_failed', []))
        self.assertEqual(len(blank['attempts']), 3)
        for worn in (False, True):
            if worn:
                for p in [(153, 170), (290, 223), (196, 254), (281, 381)]:
                    cv.circle(image, p, 4, (5, 2, 0), -1)
            for gamma in (.75, 1, 4/3):
                result = recognize(power(image, gamma), arc)
                self.assertIsNotNone(result['H'])
                self.assertEqual(result['proposals'], [])
                self.assertTrue(result['manualReview'])
