import json
import unittest

import cv2 as cv
import numpy as np

from geometry import check_rings


def printed_face():
    # 2 px/mm, with a 1 mm black outline between neighbouring colours.
    bgr = np.full((900, 900, 3), 236, np.uint8)
    for radius, colour in [(160, (38, 40, 35)), (120, (195, 142, 25)),
                           (80, (38, 44, 215)), (40, (25, 197, 237))]:
        cv.circle(bgr, (450, 450), 2 * radius, colour, -1, cv.LINE_AA)
        cv.circle(bgr, (450, 450), 2 * radius, (35, 35, 35), 2, cv.LINE_AA)
    H = np.array([[1 / 400, 0, -450 / 400], [0, 1 / 400, -450 / 400], [0, 0, 1]])
    return bgr, H


class RingAudit(unittest.TestCase):
    def test_perspective_and_exposure(self):
        image, H = printed_face()
        warp = np.array([[0.90, 0.06, 30], [-0.08, 0.97, 60], [0.00015, -0.00008, 1]])
        projected = cv.warpPerspective(image, warp, (900, 900))
        dim = cv.convertScaleAbs(projected, alpha=0.68, beta=8)
        report = check_rings(dim, H @ np.linalg.inv(warp))
        json.dumps(report, allow_nan=False)
        self.assertEqual(report["attempted"], 720)
        self.assertGreater(report["coverage"], 0.95)
        self.assertLess(report["p95MM"], 1.5)
        self.assertEqual([r["radiusMM"] for r in report["details"]], [40, 80, 120, 160])

    def test_shifted_origin_is_not_refitted(self):
        image, H = printed_face()
        H[0, 2] += 6 / 200
        report = check_rings(image, H)
        self.assertGreater(report["coverage"], 0.95)
        self.assertAlmostEqual(report["medianMM"], 6 / np.sqrt(2), delta=0.7)
        self.assertAlmostEqual(report["p95MM"], 6, delta=1)

    def test_missing_half_lowers_coverage(self):
        image, H = printed_face()
        report = check_rings(image[:, :450], H)
        self.assertAlmostEqual(report["coverage"], 0.50, delta=0.02)
        self.assertLess(report["medianMM"], 1)

    def test_blank_and_bad_matrix(self):
        image, H = printed_face()
        report = check_rings(np.zeros_like(image), H)
        self.assertEqual(report["samples"], 0)
        self.assertIsNone(report["p95MM"])
        self.assertIsNone(report["medianMM"])
        with self.assertRaises(ValueError):
            check_rings(image, np.zeros_like(H))


if __name__ == "__main__":
    unittest.main()
