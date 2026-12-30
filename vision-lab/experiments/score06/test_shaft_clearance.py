import unittest
from types import SimpleNamespace

import numpy as np

from score import project, proposal
from shaft_clearance import measured_boundary, verified_tolerance


def contact(x, *, radius=60, shift=0, angle=0, unit=4, tip=3, ink=True):
    """A dark shaft entering from below, drawn on the actual curved print."""
    y, u = np.ogrid[-120:121, -120:121]
    px, py = radius+u/unit, y/unit
    r = np.hypot(px, py)
    dx = px-x
    cross = dx*np.cos(angle)-py*np.sin(angle)
    along = dx*np.sin(angle)+py*np.cos(angle)
    colour = (30, 45, 205) if radius < 100 else (215, 136, 32)
    image = np.full((241, 241, 3), colour, np.uint8)
    if ink:
        if radius == 40:
            image[:] = (48, 34, 205)
            image[r < radius+shift] = (20, 203, 234)
        if radius == 80:
            image[r > radius+shift] = (215, 136, 32)
        image[abs(r-radius-shift) <= .3] = 62
    shaft = cross**2 + np.minimum(along, 0)**2 <= tip**2
    image[shaft] = 24
    matrix = np.array([[1/unit, 0, radius-120/unit], [0, 1/unit, -120/unit],
                       [0, 0, 200.]])
    return image, matrix


def tolerance(scene, x, *, margin=3, offset=0, unit=4, uncertain=False, outer=200):
    image, matrix = scene
    return verified_tolerance(image, matrix, unit, [x, 0], margin, offset,
                              5 if uncertain else 3.5, uncertain, outer)


class ShaftClearanceTests(unittest.TestCase):
    def measure(self, scene, x, angle=0, margin=3):
        image, matrix = scene
        pt = project(np.linalg.inv(matrix), [x/200, 0])
        trace = SimpleNamespace(tip=np.array(pt), axis=-np.array([np.sin(angle), np.cos(angle)]))
        mark = proposal(matrix, pt, '', uncertainty=3.5)
        mark['uncertaintyMm'] = 3.5
        result = measured_boundary(image, matrix, 4, mark, trace, margin)
        if result is None:
            return None
        point, offset = result
        updated = proposal(matrix, point, '', uncertainty=3.5, ring_offset=offset)
        self.assertEqual(updated['range'], mark['range'])
        return updated

    def test_primary_uses_sharp_lip_but_keeps_both_grades(self):
        scene = contact(62.25)
        self.assertEqual(self.measure(scene, 64)['score'], 8)
        self.assertIsNone(self.measure(scene, 64, angle=np.pi/2))
        self.assertIsNone(self.measure(scene, 64, margin=1))
        self.assertIsNone(self.measure(contact(66), 64))

    def test_oblique_corner_needs_a_printed_line_and_a_supported_edge(self):
        scene = contact(62.5, angle=.52)
        self.assertEqual(self.measure(scene, 65, angle=.52)['score'], 8)
        self.assertIsNone(self.measure(contact(62.5, angle=.52, ink=False), 65, angle=.52))
        self.assertIsNone(self.measure(contact(65, angle=.52), 65, angle=.52))

    def test_bent_gold_edge_changes_the_grade_without_moving_the_tip(self):
        scene = contact(43.6, radius=40, shift=1.5)
        corrected = self.measure(scene, 43.6)
        self.assertEqual(corrected['score'], 9)
        self.assertAlmostEqual(corrected['xy'][0], 43.6)
        self.assertIsNone(self.measure(contact(43.6, radius=40, ink=False), 43.6))

    def test_both_a_line_and_a_colour_transition_can_confirm_either_grade(self):
        for r in (60, 80, 100):
            with self.subTest(radius=r):
                inside = contact(r+.5, radius=r)
                outside = contact(r+6, radius=r)
                self.assertEqual(tolerance(inside, r+.5), 1)
                self.assertEqual(tolerance(outside, r+6), .25)

    def test_slanted_shaft_does_not_certify_an_occluded_gap(self):
        for r in (60, 80):
            with self.subTest(radius=r):
                oblique = contact(r+.5, radius=r, angle=.5)
                self.assertEqual(tolerance(oblique, r+.5), 1)
                occluded = contact(r+6, radius=r, angle=-np.pi/2)
                self.assertEqual(tolerance(occluded, r+6), 3.5)

    def test_tangency_tiny_gap_and_wrong_ink_do_not_resolve_a_question(self):
        # A shifted centre can suggest a clear grade even at tangency.
        self.assertEqual(tolerance(contact(63), 61.5), 3.5)
        self.assertEqual(tolerance(contact(83.5, radius=80), 85), 3.5)
        image, matrix = contact(86, radius=80)
        image[114:127, 123:129] = 235  # exposed white fibres
        self.assertEqual(tolerance((image, matrix), 86), 3.5)
        self.assertEqual(tolerance(contact(61, ink=False), 61), 3.5)

    def test_a_tear_or_a_shadow_cannot_extend_the_contact(self):
        image, matrix = contact(63)
        image[119:122, 102:125] = 15
        self.assertEqual(tolerance((image, matrix), 61), 3.5)
        self.assertEqual(tolerance(contact(61, tip=8), 61), 3.5)
        image, matrix = contact(61)
        image[image[:, :, 2] == 24] = (26, 38, 118)
        self.assertEqual(tolerance((image, matrix), 61), 3.5)

    def test_either_visible_side_is_enough_but_conflicting_arcs_are_not(self):
        image, matrix = contact(61)
        self.assertEqual(tolerance((image[::-1].copy(), matrix), 61), 1)
        # Expose an arc on the other side, displaced by a fold.
        second, _ = contact(61, shift=3)
        image[138:] = second[::-1][138:]
        self.assertEqual(tolerance((image, matrix), 61), 3.5)

    def test_position_uncertainty_remains_separate_from_a_visible_gap(self):
        self.assertEqual(tolerance(contact(61), 61, uncertain=True), 5)
        self.assertEqual(tolerance(contact(66), 66, uncertain=True), .25)
        self.assertEqual(tolerance(contact(66, unit=2), 66, unit=2, uncertain=True), 5)

    def test_respect_projected_diameter_offset_and_outer_edge(self):
        inside = contact(61)
        self.assertEqual(tolerance(inside, 61, margin=2), 3.5)
        self.assertEqual(tolerance(inside, 61, offset=-2), 3.5)
        self.assertEqual(tolerance(inside, 61, unit=1), 3.5)
        self.assertEqual(tolerance(contact(101, radius=100), 101, outer=100), 3.5)
        image, matrix = inside
        self.assertEqual(tolerance((image[:, :135], matrix), 61), 3.5)
