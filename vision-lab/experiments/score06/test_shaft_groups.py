import math
import unittest

import cv2 as cv
import numpy as np

from shaft_edges import Trace, _from_black
from shaft_groups import duplicate_fit, is_vane, neighbours
from shaft_guides import Guide, _ends
from shaft_marks import _visible_miss
from shaft_print import _fragment_pair
from test_geometry import printed_face


def shaft(start, end, width=6, base=11, support=140):
    start, end = np.array(start, float), np.array(end, float)
    return Trace(start, (end-start)/math.dist(start, end), end, width, base, support, True)


def draw(image, t):
    side = t.axis[::-1]*[1, -1]
    outline = [t.origin-t.base*side, t.tip-t.width*side,
               t.tip+t.width*side, t.origin+t.base*side]
    cv.fillConvexPoly(image, np.rint(outline).astype(np.int32), (18, 18, 18))
    cv.circle(image, tuple(t.tip.astype(int)), t.width, (18, 18, 18), -1)


class ShaftGroupsTest(unittest.TestCase):
    def setUp(self):
        self.image = np.full((480, 560, 3), 218, np.uint8)
        self.matrix = np.array([[1/400, 0, -.7], [0, 1/400, -.6], [0, 0, 1]])

    def test_only_a_weak_fit_inside_the_entire_taper_is_a_duplicate(self):
        strong = shaft((50, 200), (330, 200))
        weak = shaft((50, 207), (330, 202), 3, 12, 40)
        self.assertTrue(duplicate_fit(weak, strong))
        self.assertFalse(duplicate_fit(shaft((50, 218), (330, 202), 3, 12, 40), strong))
        weak.support = 120
        self.assertFalse(duplicate_fit(weak, strong))

    def test_middle_requires_a_solid_shaft_with_a_visible_end(self):
        sides = [shaft((70, 220+sign*24), (350, 220+sign*12)) for sign in (-1, 1)]
        for t in sides:
            draw(self.image, t)
        self.assertEqual(list(neighbours(self.image, self.matrix, 2, sides)), [])
        cv.line(self.image, (70, 220), (350, 220), (20, 20, 20), 2)
        self.assertEqual(list(neighbours(self.image, self.matrix, 2, sides)), [])
        middle = shaft((70, 220), (350, 220))
        draw(self.image, middle)
        tip, = neighbours(self.image, self.matrix, 2, sides)
        self.assertLess(math.dist(tip, middle.tip), 5)
        self.assertEqual(list(neighbours(self.image, self.matrix, 2, sides+[middle])), [])
        self.assertEqual(list(neighbours(self.image[:, :357], self.matrix, 2, sides)), [])
        cv.line(self.image, (350, 220), (450, 220), (20, 20, 20), 12)
        self.assertEqual(list(neighbours(self.image, self.matrix, 2, sides)), [])

    def test_vane_requires_a_bright_nock_and_both_dark_wings(self):
        long = shaft((60, 200), (400, 200))
        short = shaft((60, 224), (160, 215), 7, 16, 30)
        self.image[210:225, 95:164] = 15
        self.assertFalse(is_vane(self.image, 2, short, long))
        self.image[175:191, 95:164] = 15
        self.assertTrue(is_vane(self.image, 2, short, long))
        self.image[194:207, 60:87] = 25
        self.assertFalse(is_vane(self.image, 2, short, long))

    def test_corner_needs_a_continuous_shaft_ending_on_white_paper(self):
        image = np.full((500, 500, 3), 220, np.uint8)
        matrix = np.array([[1/200, 0, -1.25], [0, 1/200, -1.25], [0, 0, 1]])
        def contacts():
            return [q for q in _ends(image, matrix, 1, np.array([388., 80.]),
                                     np.array([1., 0.]), 50, 3) if q.dark_span]
        cv.line(image, (170, 80), (415, 80), (20, 20, 20), 6)
        found, = contacts()
        self.assertLess(math.dist(found.tip, (415, 80)), 4)
        image[:, 360:370] = 220
        self.assertEqual(contacts(), [])
        cv.line(image, (170, 80), (415, 80), (20, 20, 20), 6)
        image[68:75, 385:420] = 35
        self.assertEqual(contacts(), [])

    def test_opposite_segments_need_a_shared_start_and_unbroken_dark_centre(self):
        guide = Guide(np.array([10., 50.]), np.array([310., 50.]), np.array([1., 0.]), 2)
        marks = [dict(pt=[x, 50.]) for x in (245, 70)]
        starts = [np.array([x, 50.]) for x in (155, 150)]
        self.assertIsNone(_fragment_pair(marks, starts, guide, 1))
        guide.dark_span = True
        self.assertEqual(_fragment_pair(marks, starts, guide, 1), (0, 1, True))
        starts[0][0] += 20
        self.assertIsNone(_fragment_pair(marks, starts, guide, 1))

    def test_outer_side_needs_a_separate_core_and_two_width_samples(self):
        known = [shaft((50, y), (330, y)) for y in (200, 370)]
        for t in known:
            draw(self.image, t)
        extra = shaft((50, 225), (330, 217))
        draw(self.image, extra)
        self.assertEqual(list(neighbours(self.image, self.matrix, 2, known[:1])), [])
        tip, = neighbours(self.image, self.matrix, 2, known)
        self.assertLess(math.dist(tip, extra.tip), 5)
        self.assertEqual(list(neighbours(self.image, self.matrix, 2, known+[extra])), [])
        cv.line(self.image, (50, 213), (330, 209), (18, 18, 18), 12)
        self.assertEqual(list(neighbours(self.image, self.matrix, 2, known)), [])

    def test_white_margin_needs_paper_beyond_and_on_both_sides(self):
        t = shaft((0, 130), (200, 130))
        self.assertFalse(_visible_miss(self.image, t, 2))
        draw(self.image, t)
        self.assertTrue(_visible_miss(self.image, t, 2))
        self.assertFalse(_visible_miss(self.image[:, :210], t, 2))
        self.assertFalse(_visible_miss(self.image, shaft((140, 130), (200, 130)), 2))
        self.image[145:155, 150:190] = 45
        self.assertFalse(_visible_miss(self.image, t, 2))
        self.image[145:155, 150:190] = 218
        cv.line(self.image, (200, 130), (300, 130), (18, 18, 18), 12)
        self.assertFalse(_visible_miss(self.image, t, 2))

    def test_cropped_shaft_must_reach_paper_on_blue(self):
        image, matrix = printed_face()
        matrix = matrix @ np.array([[1, 0, 140], [0, 1, 0], [0, 0, 1]])
        image = image[:, 140:].copy()
        t = shaft((0, 450), (130, 450))
        self.assertFalse(_from_black(image, matrix, 2, t))
        draw(image, t)
        self.assertTrue(_from_black(image, matrix, 2, t))
        self.assertFalse(_from_black(image, matrix, 2, shaft((20, 450), (130, 450))))
        cv.line(image, (130, 450), (180, 450), (18, 18, 18), 12)
        self.assertFalse(_from_black(image, matrix, 2, t))
