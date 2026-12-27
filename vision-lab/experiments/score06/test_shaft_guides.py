import math
import unittest

import cv2 as cv
import numpy as np

from score import paper_mm, proposal
from shaft_edges import Trace
from print_divider import white_divider
from shaft_guides import Guide, _ends, crossed_ends, guides, hidden_continuation
from shaft_nocks import _bundle, paired_contacts, short_contacts
from shaft_print import _black_arc, _false_branch, _joins_trace, _merge_guide
from test_geometry import printed_face


def small_face():
    image, matrix = printed_face()
    return cv.resize(image, (450, 450)), matrix @ np.diag([2., 2., 1.])


class GuideTest(unittest.TestCase):
    def test_light_guide_on_white_needs_a_narrow_core_at_the_contact(self):
        image, matrix = small_face()
        image[:] = 230
        image[222:229, :60] = 120

        def contacts():
            return [q for q in _ends(image, matrix, 1, np.array([30., 225.]),
                                     np.array([1., 0.]), 46, 3) if not q.fragment]

        self.assertTrue(contacts())
        # Wide shade keeps the distant edges and the brightness step.
        image[219:232, 46:60] = 120
        self.assertFalse(contacts())
        image[219:232, :60] = 120
        self.assertTrue(contacts())

    def test_clipped_shaft_needs_a_similar_neighbour_and_a_visible_end(self):
        image, matrix = small_face()
        image[210:241, 23:40] = 15  # dark tape hides the sides
        cv.line(image, (0, 225), (45, 225), (10, 10, 10), 5)
        axis = np.array([1., 0.])
        neighbour = Trace(np.array([0., 190.]), axis, np.array([78., 190.]), 3, 5, 90, False)

        def contacts(known):
            return list(_ends(image, matrix, 1, np.array([15., 225.]), axis, 20, 3, known))

        self.assertEqual(contacts([]), [])
        found, = contacts([neighbour])
        self.assertLess(math.dist(found.tip, (45, 225)), 2)
        neighbour.axis = -axis
        self.assertEqual(contacts([neighbour]), [])
        neighbour.axis = axis
        image[210:241, 40:70] = 15
        self.assertEqual(contacts([neighbour]), [])

    def test_short_extension_requires_two_pairs_straddling_the_apparent_tip(self):
        image = np.full((100, 210, 3), 220, np.uint8)
        cv.line(image, (0, 50), (165, 50), (30, 30, 30), 6)
        axis = np.array([1., 0.])
        trace = Trace(np.array([0., 50.]), axis, np.array([125., 50.]), 3, 5, 80, True)
        parts = [Guide(np.array([x, 50.]), np.array([165., 50.]), axis, 1, True)
                 for x in (10, 80)]
        np.testing.assert_allclose(hidden_continuation(image, trace, parts, 1), [165, 50])
        parts[1].origin[0] = 135
        self.assertIsNone(hidden_continuation(image, trace, parts, 1))
        parts[1].origin[0] = 80
        image[:, 143:150] = 220
        self.assertIsNone(hidden_continuation(image, trace, parts, 1))
        image[:, 143:150] = 30
        image[:, 123:129] = 220
        self.assertIsNone(hidden_continuation(image, trace, parts, 1))

    def test_faint_white_divider_must_agree_on_both_arcs(self):
        image, matrix = small_face()
        y, x = np.ogrid[-225:225, -225:225]
        r = np.hypot(x, y)
        line = (240 - 36*np.exp(-.5*((r-183)/1.1)**2)).astype(np.uint8)
        image[:] = line[:, :, None]
        self.assertAlmostEqual(white_divider(image, matrix, [183, 0]), 3., delta=.5)
        image[225:] = 240
        self.assertEqual(white_divider(image, matrix, [183, 0]), 0.)
        image[225:] = np.roll(line, -5, axis=1)[225:, :, None]
        self.assertEqual(white_divider(image, matrix, [183, 0]), 0.)

    def test_reject_black_chord_only_if_the_edge_is_unbroken(self):
        image, matrix = small_face()
        trace = Trace(np.array([190., 380.]), np.array([1., 0.]), np.array([260., 380.]), 3, 8, 40, True)
        self.assertTrue(_black_arc(image, matrix, trace))
        cv.line(image, (215, 384), (260, 387), (10, 10, 10), 6)
        self.assertFalse(_black_arc(image, matrix, trace))

    def test_reverse_fit_requires_two_independently_visible_junctions(self):
        weak = Trace(np.array([180., 100.]), np.array([-1., 0.]), np.array([100., 100.]), 3, 4, 0, True)
        long = Trace(np.array([200., 20.]), np.array([0., 1.]), np.array([200., 190.]), 3, 5, 95, False)
        front = Guide(np.array([135., 102.]), np.array([202., 102.]), np.array([1., 0.]), 1., True)
        rear = Guide(np.array([131., 20.]), np.array([131., 104.]), np.array([0., 1.]), 1., True)
        self.assertIsNone(crossed_ends(weak, [weak, long], [front], 1))
        self.assertIsNone(crossed_ends(weak, [weak], [front, rear], 1))
        result = crossed_ends(weak, [weak, long], [front, rear], 1)
        np.testing.assert_allclose(result[:2], [[200., 100.], [131., 100.]])
        rear.tip += [0., 16.]
        self.assertIsNone(crossed_ends(weak, [weak, long], [front, rear], 1))

    def test_a_real_paper_gap_prevents_joining_distant_fragments(self):
        image = np.full((100, 350, 3), 220, np.uint8)
        axis = np.array([1., 0.])
        trace = Trace(np.array([0., 50.]), axis, np.array([100., 50.]), 3, 5, 85, False)
        parts = [Guide(np.array([x, 50.]), np.array([300., 50.]), axis, 1., True) for x in (180, 250)]
        cv.line(image, (0, 50), (300, 50), (20, 20, 20), 6)
        self.assertIsNone(hidden_continuation(image, trace, parts[:1], 1))
        np.testing.assert_allclose(hidden_continuation(image, trace, parts, 1), [300., 50.])
        image[:, 104:180] = 220
        self.assertIsNone(hidden_continuation(image, trace, parts, 1))

    def test_paired_edges_survive_the_contrast_flip_on_black(self):
        image, matrix = small_face()
        self.assertEqual(guides(image, matrix, 1)[0], [])
        cv.line(image, (449, 225), (278, 225), (100, 94, 83), 5, cv.LINE_AA)
        found, _ = guides(image, matrix, 1)
        self.assertTrue(found)
        self.assertLess(math.dist(found[0].tip, [278, 225]), 4)
        marks = [proposal(matrix, [385, 225], '')]
        origins = [np.array(paper_mm(matrix, [449, 225]))]
        for guide in found:
            _merge_guide(marks, origins, guide, image, matrix, 1, np.linalg.inv(matrix))
        self.assertEqual(len(marks), 1)
        self.assertLess(math.dist(marks[0]['pt'], [278, 225]), 4)
        self.assertTrue(marks[0]['positionUncertain'])

    def test_two_segments_along_one_guide_and_a_separate_arrow(self):
        image, matrix = small_face()
        guide = Guide(np.array([440., 225.]), np.array([270., 225.]), np.array([-1., 0.]), 1.8)
        for offset in (0, 10):
            marks = [dict(proposal(matrix, [x, y], ''), positionUncertain=True)
                     for x, y in ((275, 225), (330, 225+offset), (120, 225))]
            origins = [np.array(paper_mm(matrix, pt)) for pt in ((380, 225), (440, 225+offset), (0, 225))]
            _merge_guide(marks, origins, guide, image, matrix, 1, np.linalg.inv(matrix))
            self.assertEqual(len(marks), 3 if offset else 2)
            self.assertEqual(marks[-1]['pt'], [120, 225])
            self.assertEqual(len(origins), len(marks))

    def test_only_join_a_continuation_that_reaches_the_other_start(self):
        def trace(x, y, end):
            return Trace(np.array([x, y]), np.array([1., 0.]), np.array([end, y]), 3, 5, 50, True)
        first = trace(0, 50, 80)
        self.assertTrue(_joins_trace(first, [132, 50], trace(130, 50, 190)))
        self.assertFalse(_joins_trace(first, [132, 50], trace(130, 57, 190)))
        self.assertFalse(_joins_trace(first, [132, 50], trace(150, 50, 190)))

    def test_shadow_fit_needs_a_missing_core_before_a_shared_dark_tip(self):
        image = np.full((220, 280, 3), 210, np.uint8)
        long = Trace(np.array([0., 100.]), np.array([1., 0.]), np.array([260., 100.]), 4, 8, 150, False)
        short = Trace(np.array([150., 122.]), np.array([.98, -.2]), np.array([260., 100.]), 4, 13, 30, True)
        cv.line(image, (0, 100), (260, 100), (10, 10, 10), 12)
        self.assertTrue(_false_branch(image, short, long))
        cv.line(image, (150, 122), (260, 100), (10, 10, 10), 6)
        self.assertFalse(_false_branch(image, short, long))


class ShortContactTest(unittest.TestCase):
    def test_two_highlights_require_a_common_shaft_and_cannot_duplicate_it(self):
        image, matrix = small_face()
        empty = image.copy()
        cv.line(image, (350, 225), (233, 225), (22, 17, 21), 5, cv.LINE_AA)
        for frame in image, empty:
            for x in (350, 365):
                cv.circle(frame, (x, 225), 5, (255, 255, 255), -1)
        self.assertEqual(list(paired_contacts(empty, matrix, 1, [])), [])
        tip, = paired_contacts(image, matrix, 1, [])
        self.assertLess(math.dist(tip, (233, 225)), 4)
        known = Trace(np.array([365., 225.]), np.array([-1., 0.]), tip, 3, 6, 90, False)
        self.assertEqual(list(paired_contacts(image, matrix, 1, [known])), [])

    def test_measured_fan_and_nocks_without_shafts(self):
        image, matrix = small_face()
        marks = image.copy()
        expected = []
        for pos in [(225, 110), (337, 225), (225, 340), (110, 225)]:
            end = tuple((v+450)//3 for v in pos)
            expected.append(end)
            cv.line(image, pos, end, (22, 20, 20), 5, cv.LINE_AA)
            for frame in image, marks:
                cv.circle(frame, pos, 5, (255, 255, 255), -1)
        self.assertEqual(short_contacts(marks, matrix, 1), [])
        found = short_contacts(image, matrix, 1)
        self.assertEqual(len(found), len(expected))
        for end in expected:
            self.assertLess(min(math.dist(end, pt) for _, pt in found), 4)

    def test_parallel_highlights_cannot_vote_for_multiple_arrows(self):
        groups = [np.array([[20., y, 100., y, 2.]]) for y in range(0, 121, 40)]
        self.assertEqual(_bundle(groups, 1.), [])


if __name__ == '__main__':
    unittest.main()
