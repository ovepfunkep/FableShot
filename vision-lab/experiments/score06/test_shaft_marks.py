import math
import unittest
from unittest.mock import patch

import cv2 as cv
import numpy as np

from print_divider import colour_offset
from regression import _report_marks, with_profile
from score import paper_mm, proposal
from shaft_marks import _Trace, _overlap, shaft_marks, torn_print
from single import recognize
from test_paper import sheet


MATRIX = np.array([[1/400, 0, -1.25], [0, 1/400, -1.25], [0, 0, 1.]])
SHAFTS = [((0, 100), (410, 480)), ((999, 280), (550, 460)), ((999, 830), (493, 530)),
          ((210, 999), (420, 570)), ((501, 0), (480, 380)), ((0, 730), (345, 615))]


DARK = (15, 15, 15)
MIXED = [DARK, DARK, DARK, (230, 230, 230), (35, 215, 35), (30, 165, 245)]


def inside_frame(count):
    def at(radius, angle):
        return tuple(np.rint([500 + radius * math.cos(angle), 500 + radius * math.sin(angle)]).astype(int))
    return [(at(440, angle), at(110, angle+.14)) for angle in .13 + np.arange(count) * math.tau / count]


def picture(shafts=(), torn=True, colours=(DARK,), dark_rim=False):
    image = cv.resize(sheet(), (1000, 1000), interpolation=cv.INTER_NEAREST)
    if torn:
        cv.rectangle(image, (343, 376), (391, 399), (7, 7, 7), -1)
        cv.rectangle(image, (345, 376), (389, 385), (255, 255, 255), -1)
    for i, (origin, end) in enumerate(shafts):
        direction = np.asarray(end) - origin
        normal = np.array([-direction[1], direction[0]]) / np.linalg.norm(direction)
        polygon = [origin-15*normal, origin+15*normal, end+7*normal, end-7*normal]
        colour = colours[i % len(colours)]
        cv.fillConvexPoly(image, np.rint(polygon).astype(np.int32), colour)
        cv.circle(image, end, 7, DARK if dark_rim else colour, -1)
    return image


class ShaftTests(unittest.TestCase):
    def test_only_concentrated_damage_in_colour_counts(self):
        image = picture(torn=False)
        self.assertFalse(torn_print(image, MATRIX))
        self.assertFalse(torn_print(np.zeros_like(image), MATRIX))
        for x in range(310, 701, 60):
            cv.circle(image, (x, 510), 7, (0, 0, 0), -1)
            cv.circle(image, (x, 519), 3, (240, 240, 240), -1)
        self.assertFalse(torn_print(image, MATRIX))
        self.assertTrue(torn_print(picture(), MATRIX))

    def test_holes_without_shafts_retain_print_analysis(self):
        self.assertIsNone(shaft_marks(picture(), MATRIX))
        with patch('ring_registration.register_rings', return_value=MATRIX), \
                patch('print_peaks.print_peaks', return_value=([], [])) as fallback:
            result = recognize(picture(), None, rings=True)
            self.assertEqual(result['status'], 'check_manually')
            fallback.assert_called_once()

    def test_single_frame_different_counts_and_sensor_scales(self):
        for count, scale in ((1, 1), (2, 1), (3, 1), (4, 2), (5, 1), (6, 1)):
            with self.subTest(count=count, scale=scale):
                image = cv.resize(picture(SHAFTS[:count]), None, fx=scale, fy=scale)
                matrix = MATRIX @ np.array([[1/scale, 0, .5/scale-.5],
                                            [0, 1/scale, .5/scale-.5], [0, 0, 1]])
                marks = shaft_marks(image, matrix)
                self.assertEqual(len(marks), count)
                for _, expected in SHAFTS[:count]:
                    distances = [math.dist(paper_mm(MATRIX, expected), p['xy']) for p in marks]
                    self.assertLess(min(distances), 3)
                    marks.pop(int(np.argmin(distances)))

    def assert_contacts(self, marks, shafts, tolerance=3):
        remaining = list(marks or [])
        self.assertEqual(len(remaining), len(shafts))
        for _, point in shafts:
            distances = [math.dist(paper_mm(MATRIX, point), q['xy']) for q in remaining]
            self.assertLess(min(distances), tolerance)
            remaining.pop(int(np.argmin(distances)))

    def test_mixed_colours_and_reversed_contrast_with_or_without_a_dark_rim(self):
        for colours in (MIXED, [(235, 235, 235)], [(20, 20, 245)]):
            for rim in (True, False):
                with self.subTest(colours=colours, rim=rim):
                    image = picture(SHAFTS, colours=colours, dark_rim=rim)
                    self.assert_contacts(shaft_marks(image, MATRIX), SHAFTS, tolerance=4)

    def test_different_target_sizes_on_the_same_sensor(self):
        shafts = inside_frame(8)
        image = picture(shafts, torn=False, colours=MIXED)
        for zoom in (.45, .8, 1., 1.35):
            with self.subTest(zoom=zoom):
                transform = np.array([[zoom, 0, 500*(1-zoom)], [0, zoom, 500*(1-zoom)], [0, 0, 1.]])
                framed = cv.warpPerspective(image, transform, (1000, 1000), borderMode=cv.BORDER_REPLICATE)
                self.assert_contacts(shaft_marks(framed, MATRIX @ np.linalg.inv(transform)), shafts)

    def test_unclipped_shaft_groups_are_not_limited_to_a_training_end(self):
        for count in (1, 2, 7, 8, 10):
            with self.subTest(count=count):
                shafts = inside_frame(count)
                image = picture(shafts, torn=False, colours=MIXED)
                with patch('print_peaks.print_peaks', side_effect=AssertionError):
                    result = recognize(image, None, shafts_only=True)
                self.assertTrue(result['manualReview'])
                self.assertEqual(result['status'], 'ok')
                self.assert_contacts(result['proposals'], shafts, tolerance=4)
                self.assertTrue(all(p['reason'] == 'shaft' for p in result['proposals']))

    def test_worn_sheet_report_uses_shaft_group_of_any_size_without_adding_holes(self):
        for shafts in (inside_frame(1), SHAFTS, inside_frame(8)):
            with self.subTest(count=len(shafts)), patch('print_peaks.print_peaks', side_effect=AssertionError):
                result = recognize(picture(shafts, colours=MIXED), None, rings=True)
                self.assertTrue(result['damageAdjusted'])
                self.assertEqual(result['pending'], [])
                self.assert_contacts(result['proposals'], shafts, tolerance=4)

    def test_shaft_only_never_falls_through_to_holes_or_classic(self):
        with patch('single.register', side_effect=AssertionError), \
                patch('print_peaks.print_peaks', side_effect=AssertionError):
            for img, status in ((picture(), 'check_manually'), (np.zeros_like(picture()), 'registration_failed')):
                result = recognize(img, None, shafts_only=True)
                self.assertEqual(result['status'], status)
                self.assertEqual(result['proposals'], [])

    def test_interior_stripe_without_direction_is_not_a_contact(self):
        image = picture(torn=False)
        cv.rectangle(image, (220, 416), (680, 431), (40, 200, 30), -1)
        self.assertIsNone(shaft_marks(image, MATRIX))

    def test_torn_sheet_uses_contacts_without_old_holes_or_duplicates(self):
        result = recognize(picture(SHAFTS[:4]), None, rings=True)
        self.assertTrue(result['manualReview'])
        self.assertTrue(result['damageAdjusted'])
        self.assertEqual(result['pending'], [])
        self.assertEqual(sorted(p['score'] for p in result['proposals']), [8, 8, 9, 10])
        self.assertEqual([p['reason'] for p in _report_marks(result['proposals'], 6)], ['shaft'] * 4)

    def test_rejected_exposure_retry_preserves_original_failure(self):
        with patch('ring_registration.register_rings', return_value=None), \
                patch('ring_registration.register_outer_rings', side_effect=[None, MATRIX]), \
                patch('ring_registration.matches_rings', return_value=False), \
                patch('single.register', return_value=(None, None, [])):
            result = recognize(picture(SHAFTS), None, rings=True)
            self.assertEqual(result['status'], 'registration_failed')
            self.assertIsNone(result['H'])

    def test_a_single_shadow_cannot_split_a_wide_outline(self):
        light = np.full((120, 400), 190, np.uint8)
        trace = _Trace(np.array([0, 60]), np.array([1., 0.]), np.array([320, 60]), 7., 32., 80, False)
        light[69:81, 316:325] = 15
        self.assertIsNone(_overlap(light, trace))
        light[69:81, 300:309] = 15
        point = _overlap(light, trace)
        self.assertLess(math.dist(point, [304, 65]), 4)
        light[69:81, 308:317] = 15
        self.assertIsNone(_overlap(light, trace))
        trace.base = 15.
        light[69:81, 309:316] = 190
        self.assertIsNone(_overlap(light, trace))


class ColourBoundaryTests(unittest.TestCase):
    def test_local_offset_changes_contact_without_moving_the_mark(self):
        image = picture(torn=False)
        y, x = np.ogrid[-500:500, -500:500]
        radius = np.hypot(x, y) / 2
        for edge in (37.5, 40, 42.5):
            image[radius < 59] = (40, 45, 205)
            image[radius < edge] = (32, 215, 232)
            shift = colour_offset(image, MATRIX, [41, 0])
            self.assertAlmostEqual(shift, edge-40, delta=.25)
            mark = proposal(MATRIX, [582, 500], '', uncertainty=3.5, ring_offset=shift)
            np.testing.assert_allclose(mark['xy'], [41, 0])
            self.assertEqual(mark['score'], 8 if edge < 40 else 9)
            if edge < 40:
                self.assertEqual(mark['range'], [8, 9])
                self.assertEqual(with_profile(mark, 5)['score'], 8)
                self.assertEqual(with_profile(mark, 9)['score'], 9)
        image[:500] = 0
        self.assertEqual(colour_offset(image, MATRIX, [41, 0]), 0)

    def test_inconsistent_sides_and_unrelated_rings_do_not_shift_scores(self):
        image = picture(torn=False)
        cv.circle(image, (500, 500), 85, (32, 215, 232), -1)
        image[:500] = picture(torn=False)[:500]
        self.assertEqual(colour_offset(image, MATRIX, [41, 0]), 0)
        self.assertEqual(colour_offset(image, MATRIX, [62, 0]), 0)
        self.assertEqual(colour_offset(image, MATRIX, [0, 0]), 0)
