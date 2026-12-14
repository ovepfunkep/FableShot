import unittest

import numpy as np
from stable import analyze, assess
from test_paper import sheet, H
from paper import HALF, SIDE, SCALE


class StabilityTests(unittest.TestCase):
    def test_bad_palette_and_print_only(self):
        image = sheet()
        self.assertEqual(analyze(image * 0, H)['status'], 'no_palette')
        self.assertEqual(analyze(image, H)['focused'], [])

    def test_local_colour_split_needs_independent_evidence(self):
        image = np.full((SIDE, SIDE, 3), 150, np.uint8)
        gradient = np.full((SIDE, SIDE), .2)
        main = dict(xy=[0, 0], pt=[250, 250], quality=.8, area=250, arcs=[.8]*4)
        adj = dict(xy=[11, 0], pt=[261, 250], quality=.7, area=250, arcs=[.3, .3, .9, .9])
        layers = [[main, adj]] * 3
        self.assertEqual(len(assess(H, layers, (image, gradient))['separate']), 1)
        x = HALF + 11 * SCALE
        image[HALF-3:HALF+4, x-3:x+4] = 50
        self.assertEqual(len(assess(H, layers, (image, gradient))['separate']), 2)
        self.assertEqual(len(assess(H, [*layers[:2], [main]], (image, gradient))['separate']), 1)
        self.assertEqual(assess(H, layers, (image, gradient * 0))['separate'], [])
        np.testing.assert_allclose(assess(H, layers, (image, gradient))['focused'][0]['xy'], [11, 0])
