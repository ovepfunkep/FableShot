import unittest

import numpy as np

from augment import VIEWS, render
from consensus import modes
from score import grade, project, proposal

H = np.diag([1 / 200, 1 / 200, 1])


class VoteTest(unittest.TestCase):
    def test_one_vote_per_view(self):
        points = [dict(**proposal(H, [x, 0], ''), view=k, direct=True)
                  for x, k in [(10, 'a'), (10, 'a'), (12, 'b'), (40, 'b')]]
        r = modes(points, H)
        self.assertEqual([(p['pt'][0], p['votes']) for p in r], [(11, 2), (40, 1)])
        self.assertEqual(modes([], H), [])

    def test_transforms(self):
        im = np.zeros((128, 80, 3), np.uint8)
        im[52:57, 34:39] = 255
        for key in VIEWS:
            out, inv = render(im, key)
            y, x = np.where(out[:, :, 0] > 128)
            np.testing.assert_allclose(project(inv, [x.mean(), y.mean()]), [36, 54], atol=.6)

    def test_line_cut(self):
        self.assertEqual([grade(r) for r in (0, 23, 23.001, 203, 203.001)], [10, 10, 9, 1, 0])
