"""Small stage inputs for the unmodified Reference reconcile, no labelled photos."""
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from check_ridge import check


class RidgeReconcile(unittest.TestCase):
    def setUp(self):
        self.image = np.full((180, 180, 3), 210, np.uint8)
        self.run = {
            "matrix": [.005, 0, -.45, 0, .005, -.45, 0, 0, 1], "uncertainty": .01,
            "tracks": [[60, [50, 50], [160, 50], 4, [1, 0]]],
            "caps": [[90, [40, 50], [1, 0], 4, [160, 50]]],
            "final": [{"border": [160, 50], "end": [40, 50], "state": "visible"}],
        }

    def test_shared_initial_ends_hide_both_axes(self):
        # Same geometry as the PowerShell trace fixture. Each cap wins alone.
        self.run["tracks"].append([50, [51, 50], [51, 140], 4, [0, 1]])
        self.run["caps"].append([85, [51, 40], [0, 1], 4, [51, 140]])
        self.run["final"][0]["state"] = "visible_unassigned"
        self.run["final"].insert(0, {"border": [51, 140], "end": [51, 40], "state": "visible_unassigned"})
        result = check(self.image, self.run)
        self.assertTrue(result["matchesFinalGeometry"])
        self.assertEqual([0, 1], [c["beforeOverlap"] for c in result["choices"]])

    def test_nearby_cap_can_fail_direction(self):
        self.run["caps"][0][1:3] = [[51, 50], [0, 1]]
        self.run["final"][0].update(end=[50, 50], state="uncertain")
        result = check(self.image, self.run)
        self.assertTrue(result["matchesFinalGeometry"])
        self.assertIsNone(result["choices"][0]["beforeOverlap"])

    def test_support_length_can_outweigh_higher_rank(self):
        # A ten-pixel continuation supplies 10*45 more contrast. The local
        # cap at the raw endpoint has a 20*8 rank advantage.
        self.run["caps"].insert(0, [110, [50, 50], [1, 0], 4, [160, 50]])
        self.assertEqual(0, check(self.image, self.run)["choices"][0]["beforeOverlap"])
        self.image[50, 40:161] = 20
        result = check(self.image, self.run)
        self.assertTrue(result["matchesFinalGeometry"])
        self.assertEqual([{"track": 0, "beforeOverlap": 1, "withoutWinner": 0}], result["choices"])


if __name__ == "__main__":
    unittest.main()
