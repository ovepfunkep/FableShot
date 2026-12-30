import unittest

import cv2 as cv
import numpy as np

from geometry import check_rings
from ring_registration import (refine_projection, register_alternate, register_outer_rings,
                               register_rings, select_full)
from test_geometry import printed_face


class RegisterRings(unittest.TestCase):
    def test_projection_refinement_must_recover_visible_arcs(self):
        image, truth = printed_face()
        aligned = refine_projection(image, truth)
        np.testing.assert_array_equal(aligned, truth)
        # A projective skew hides part of the outer colour transitions.
        skew = np.array([[1., 0, 0], [0, 1., 0], [.13, 0, 1.]]) @ truth
        before = check_rings(image, skew)
        after = check_rings(image, refine_projection(image, skew))
        self.assertGreater(after['samples'], before['samples'])
        self.assertLess(after['medianMM'], before['medianMM'])
        self.assertLess(after['p95MM'], before['p95MM'])

    def test_alternate_distinguishes_spot_from_full_and_cropped_face(self):
        image, _ = printed_face()
        matrix, spot = register_alternate(cv.resize(image, (190, 340)))
        self.assertIsNotNone(matrix)
        self.assertFalse(spot)
        self.assertFalse(register_alternate(image[240:660, 240:660])[1])
        y, x = np.ogrid[-450:450, -450:450]
        image[x*x + y*y > 200**2] = 236
        matrix, spot = register_alternate(image)
        self.assertTrue(spot)
        self.assertAlmostEqual(np.linalg.norm(matrix[:2, :2] @ [200, 0]), .5, delta=.01)
        self.assertIsNone(register_alternate(np.hstack((image, image)))[0])

    def test_nearest_spot_with_and_without_clipped_neighbour_gold(self):
        image, _ = printed_face()
        y, x = np.ogrid[-450:450, -450:450]
        image[x*x + y*y > 200**2] = 236
        strip = image[210:690, 210:690]
        for frame, center in ((np.vstack((strip, strip[:280])), 240),
                              (np.vstack((strip, strip[:380])), 240),
                              (np.vstack((strip[-280:], strip)), 520)):
            matrix, spot = register_alternate(frame)
            self.assertTrue(spot)
            self.assertLess(np.linalg.norm((matrix @ [240, center, 1])[:2]), .01)

    def assert_radial_accuracy(self, image, truth):
        fitted = register_rings(image)
        self.assertIsNotNone(fitted)
        # Check every scoring radius against the known warp. The printed
        # circles alone cannot supply an absolute angle around the centre.
        angles = np.deg2rad(np.arange(360))
        directions = np.column_stack((np.cos(angles), np.sin(angles)))
        radii = np.linspace(0.1, 1, 10)
        pixels = cv.perspectiveTransform(directions[:, None] * radii[:, None], np.linalg.inv(truth))
        visible = ((pixels >= 0) & (pixels < image.shape[1::-1])).all(axis=-1)
        recovered = cv.perspectiveTransform(pixels, fitted)
        error_mm = 200 * np.abs(np.linalg.norm(recovered, axis=-1) - radii)
        self.assertLess(np.percentile(error_mm[visible], 95), 2)

    def test_frontal(self):
        image, truth = printed_face()
        self.assert_radial_accuracy(image, truth)

    def test_skewed_crop_with_gaps(self):
        image, truth = printed_face()
        warp = np.array([[0.90, 0.06, 30], [-0.08, 0.97, 60], [0.00015, -0.00008, 1]])
        projected = cv.warpPerspective(image, warp, (650, 900))
        dim = cv.convertScaleAbs(projected, alpha=0.68, beta=8)
        cv.rectangle(dim, (360, 0), (380, 860), (8, 8, 8), -1)
        cv.rectangle(dim, (530, 200), (600, 700), (12, 15, 12), -1)
        self.assert_radial_accuracy(dim, truth @ np.linalg.inv(warp))

    def test_incomplete_colour_pattern(self):
        blank = np.full((600, 600, 3), 225, dtype=np.uint8)
        self.assertIsNone(register_rings(blank))
        self.assertIsNone(register_outer_rings(blank))
        cv.circle(blank, (300, 300), 150, (38, 44, 215), -1)
        cv.circle(blank, (300, 300), 75, (25, 197, 237), -1)
        self.assertIsNone(register_rings(blank))
        self.assertIsNone(register_outer_rings(blank))

    def test_occluded_yellow_disk_preserves_outer_transitions(self):
        image, truth = printed_face()
        cv.circle(image, (450, 450), 95, (130, 130, 130), -1)
        self.assertIsNone(register_rings(image))
        fitted = register_outer_rings(image)
        self.assertIsNotNone(fitted)
        sample = np.array([[[450., 450.], [610., 450.], [450., 690.], [130., 450.]]])
        estimated = np.linalg.norm(cv.perspectiveTransform(sample, fitted), axis=2)
        expected = np.linalg.norm(cv.perspectiveTransform(sample, truth), axis=2)
        np.testing.assert_allclose(estimated, expected, atol=2 / 200)

    def test_two_visible_faces_are_ambiguous(self):
        image, _ = printed_face()
        self.assertIsNone(register_outer_rings(np.hstack((image, image))))
        self.assertIsNone(register_outer_rings(np.hstack((image, image)), prefer_complete=True))

    def test_nearest_face_beats_a_clipped_neighbour_before_shaft_detection(self):
        image, truth = printed_face()
        # A clipped neighbour at the bottom still has its whole ten ring.
        frame = np.vstack((np.full_like(image[:500], 230), image, image[:510]))
        clipped = truth @ np.array([[1., 0, 0], [0, 1., -1400], [0, 0, 1.]])
        recovered = select_full(frame, clipped)
        self.assertIsNotNone(recovered)
        centre = cv.perspectiveTransform(np.array([[[450., 950.]]]), recovered)
        self.assertLess(np.linalg.norm(centre)*200, 2)
        self.assertIs(select_full(frame, recovered), recovered)
        middle = select_full(np.vstack((image, image, image)), truth)
        self.assertLess(np.linalg.norm((middle @ [450, 1350, 1])[:2]), .01)

    def test_larger_yellow_region_does_not_override_pixel_distance(self):
        image, _ = printed_face()
        frame = np.full((900, 2000, 3), 240, np.uint8)
        frame[:, :900] = image
        frame[150:750, 900:1500] = cv.resize(image, (600, 600))
        first = register_rings(frame)
        self.assertIsNotNone(first)
        selected = select_full(frame, first)
        self.assertLess(np.linalg.norm((selected @ [1200, 450, 1])[:2]), .01)

    def test_off_centre_crop_with_two_visible_yellow_disks(self):
        image, _ = printed_face()
        frame = np.vstack((image[-460:], image))
        self.assertIsNone(register_outer_rings(frame))
        matrix = register_outer_rings(frame, prefer_complete=True)
        self.assertIsNotNone(matrix)
        centre = cv.perspectiveTransform(np.array([[[450., 910.]]]), matrix)
        self.assertLess(np.linalg.norm(centre) * 200, 2)
        competing = np.vstack((image[-530:], image))
        selected = register_outer_rings(competing, prefer_complete=True)
        self.assertLess(np.linalg.norm((selected @ [450, 980, 1])[:2]), .01)

    def test_invalid_images(self):
        for image in (np.zeros((20, 20), np.uint8), np.zeros((0, 0, 3), np.uint8),
                      np.zeros((20, 20, 3), np.float32)):
            with self.assertRaises(ValueError):
                register_rings(image)


if __name__ == '__main__':
    unittest.main()
