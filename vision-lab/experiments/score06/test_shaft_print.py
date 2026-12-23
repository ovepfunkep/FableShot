import math
import unittest

import cv2 as cv
import numpy as np

from score import proposal
from shaft_edges import Trace
from shaft_print import _hole_on_black, _merge, _Stroke, _through_black, inspect_contacts
from single import recognize
from test_geometry import printed_face


class ShaftPrintTest(unittest.TestCase):
    def test_shortening_a_trace_needs_blank_ink_a_puncture_and_two_visible_sides(self):
        image, matrix = printed_face()
        trace = Trace(np.array([300., 450.]), np.array([-1., 0.]), np.array([184., 450.]),
                      6, 9, 80, True)
        # Apparent contact at 133 mm, actual contact on the edge of blue.
        cv.circle(image, (210, 450), 5, (3, 3, 3), -1)
        self.assertIsNone(_hole_on_black(image, matrix, 2, trace))
        cv.line(image, (210, 450), (300, 450), (24, 24, 24), 10)
        self.assertIsNone(_hole_on_black(image, matrix, 2, trace))
        cv.circle(image, (210, 450), 5, (3, 3, 3), -1)
        tip = _hole_on_black(image, matrix, 2, trace)
        self.assertIsNotNone(tip)
        self.assertLess(math.dist(tip, (210, 450)), 6)
        cv.line(image, (184, 450), (210, 450), (9, 9, 9), 9)
        self.assertIsNone(_hole_on_black(image, matrix, 2, trace))

    def test_black_transition_needs_a_continuous_shaft_and_a_visible_end(self):
        image, matrix = printed_face()
        trace = Trace(np.array([30., 450.]), np.array([1., 0.]), np.array([130., 450.]),
                      6, 8, 90, True)
        cv.line(image, (30, 450), (130, 450), (10, 10, 10), 11)
        cv.circle(image, (270, 450), 6, (10, 10, 10), -1)
        self.assertIsNone(_through_black(image, matrix, 2, trace))
        cv.line(image, (130, 450), (270, 450), (10, 10, 10), 11)
        pt = _through_black(image, matrix, 2, trace)
        self.assertLess(math.dist(pt, [270, 450]), 6)
        self.assertIsNone(_through_black(image[:, :250].copy(), matrix, 2, trace))

    def test_puncture_before_blue_is_distinct_from_the_colour_transition(self):
        image, matrix = printed_face()
        trace = Trace(np.array([30., 450.]), np.array([1., 0.]), np.array([130., 450.]),
                      6, 8, 90, True)
        cv.line(image, (30, 450), (196, 450), (16, 16, 16), 11)
        boundary = _through_black(image, matrix, 2, trace)
        cv.circle(image, (196, 450), 5, (2, 2, 2), -1)
        contact = _through_black(image, matrix, 2, trace)
        self.assertLess(contact[0], boundary[0])
        self.assertLess(math.dist(contact, (196, 450)), 6)

    def test_reverse_fit_needs_evidence_past_the_suspected_nock(self):
        image, matrix = printed_face()
        marks = [proposal(matrix, [650, 450], '')]
        origins = [np.array([0., 0.])]
        def add(axis, length):
            stroke = _Stroke(np.array([0., 0.]), np.array(axis), length, 110)
            _merge(marks, origins, stroke, image, matrix, np.linalg.inv(matrix))
        add([1., 0.], 101)
        self.assertEqual(marks[0]['pt'], [650, 450])
        add([1., 0.], 140)
        self.assertEqual(len(marks), 1)
        self.assertTrue(marks[0]['positionUncertain'])
        np.testing.assert_allclose(marks[0]['pt'], [450, 450])
        add([1., 0.], 140)
        self.assertEqual(len(marks), 1)

    def test_crossing_keeps_independent_contacts(self):
        image, matrix = printed_face()
        marks = [proposal(matrix, [650, 420], '')]
        origins = [np.array([100., 90.])]
        stroke = _Stroke(np.array([0., 0.]), np.array([1., 0.]), 150, 100)
        _merge(marks, origins, stroke, image, matrix, np.linalg.inv(matrix))
        self.assertEqual(len(marks), 2)
        self.assertEqual(marks[0]['pt'], [650, 420])

    def test_only_discard_a_weak_reverse_fragment_inside_an_entering_shaft(self):
        image, matrix = printed_face()
        def contacts(start, end, uncertain=True):
            def trace(a, b, support, weak):
                a, b = np.array(a, float), np.array(b, float)
                return Trace(a, (b-a) / math.dist(a, b), b, 6, 8, support, weak)
            traces = [trace(start, end, 48, uncertain), trace([690, 450], [310, 450], 130, False)]
            marks = [proposal(matrix, t.tip.tolist(), '') for t in traces]
            return inspect_contacts(image, matrix, 2, marks, traces, spot=True)
        result = contacts([330, 442], [580, 451])
        self.assertEqual([q['pt'] for q in result], [[310, 450]])
        self.assertEqual(len(contacts([330, 442], [580, 451], False)), 2)
        self.assertEqual(len(contacts([330, 470], [580, 470])), 2)
        self.assertEqual(len(contacts([210, 450], [580, 450])), 2)

    def test_holes_are_not_shafts_and_spot_uses_a_shorter_blue_band(self):
        image, _ = printed_face()
        y, x = np.ogrid[-450:450, -450:450]
        image[x*x+y*y > 200**2] = 236
        for x in range(330, 500, 40):
            cv.circle(image, (x, 434), 6, (2, 2, 2), -1)
        blank = recognize(image, None, shafts_only=True, inspect_shafts=True)
        self.assertEqual(blank['registration'], 'spot')
        self.assertEqual(blank['status'], 'check_manually')
        self.assertEqual(blank['proposals'], [])
        cv.fillConvexPoly(image, np.array([[430, 899], [461, 899], [454, 530], [442, 530]]), (15, 15, 15))
        cv.circle(image, (448, 530), 6, (15, 15, 15), -1)
        result = recognize(image, None, shafts_only=True, inspect_shafts=True)
        self.assertEqual(result['registration'], 'spot')
        self.assertEqual(len(result['proposals']), 1)
        self.assertLess(math.dist(result['proposals'][0]['xy'], [-1, 40]), 5)

    def test_spot_rim_is_checked_without_inventing_scores_below_six(self):
        image, matrix = printed_face()
        marks = [proposal(matrix, [650, 450], ''), proposal(matrix, [690, 450], '')]
        result = inspect_contacts(image, matrix, 2, marks, [], spot=True)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]['range'], [6, 6])
        self.assertTrue(result[0]['positionUncertain'])
        self.assertTrue(result[0]['checkOutside'])

    def test_checks_cannot_enable_hole_scoring(self):
        blank = np.full((300, 300, 3), 225, dtype=np.uint8)
        with self.assertRaises(ValueError):
            recognize(blank, None, rings=True, inspect_shafts=True)
        result = recognize(blank, None, shafts_only=True, inspect_shafts=True)
        self.assertEqual(result['status'], 'registration_failed')
        self.assertEqual(result['proposals'], [])


if __name__ == '__main__':
    unittest.main()
