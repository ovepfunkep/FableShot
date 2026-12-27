import math
import unittest
from unittest.mock import patch

import cv2 as cv
import numpy as np

from print_divider import colour_offset, shaft_divider
from regression import _report_marks, with_profile
from score import paper_mm, proposal
from shaft_edges import (_behind, _broken_core, _cap, _contact, _crossing_end, _edge_traces, _fade,
                         _foreground_edge, _paper_gap, _printed_band, _refine_rim, _same_line,
                         _shared_tip)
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


def worn_centre(shafts):
    """Thirty old holes in a neutral centre, then shafts with painted bands."""
    image = picture(torn=False)
    rng = np.random.default_rng(591)
    cv.circle(image, (500, 500), 79, (62, 61, 57), -1)
    for x, y in rng.integers(443, 558, size=(30, 2)):
        cv.circle(image, (x, y), 10, (207, 219, 224), -1)
        cv.circle(image, (x, y), 8, (9, 8, 7), -1)
    for start, end in shafts:
        direction = np.subtract(end, start)
        normal = np.array([-direction[1], direction[0]]) / np.linalg.norm(direction)

        def pair(t):
            centre = start + t*direction
            half = (13 - 7*t)*normal
            return [centre - half, centre + half]

        for j, colour in enumerate([(30, 26, 23), (179, 96, 10), (67, 69, 75), (20, 22, 22)]):
            corners = pair(j/4) + pair((j+1)/4)[::-1]
            cv.fillConvexPoly(image, np.rint(corners).astype(np.int32), colour)
        cv.circle(image, end, 6, (8, 8, 8), -1)
    return image


class ShaftTests(unittest.TestCase):
    def test_scan_floor_defers_only_to_an_independent_colour_measurement(self):
        image = np.full((1000, 1000, 3), 210, np.uint8)
        axis = np.array([1., 0.])
        dark = _Trace(np.array([0., 500.]), axis, np.array([390., 500.]), 5, 5, 90, False)
        colour = _Trace(np.array([10., 500.]), axis, np.array([395., 500.]), 4, 7, 85, False)
        for width, other, expected in ((5, [], dark), (5, [colour], colour), (6, [colour], dark)):
            dark.base = width
            with (self.subTest(width=width, colour=bool(other)),
                patch('shaft_marks._axes', return_value=[(dark.origin, axis, 990)]),
                patch('shaft_marks._trace', return_value=dark),
                patch('shaft_marks._colour_traces', return_value=other),
                patch('shaft_marks.refine_traces', side_effect=lambda im, h, unit, traces, *a, **k: traces),
                patch('shaft_print.inspect_contacts', side_effect=lambda im, h, unit, marks, *a, **k: marks),
            ):
                mark, = shaft_marks(image, MATRIX, patterned=True, inspect=True)
                np.testing.assert_allclose(mark['pt'], expected.tip)

    def test_striped_shafts_on_a_destroyed_yellow_disk(self):
        middle = [((0, 125), (455, 495)), ((0, 650), (467, 538)), ((999, 380), (560, 459)),
                  ((680, 999), (537, 535)), ((725, 0), (490, 459))]
        for shafts in ([], middle, SHAFTS, inside_frame(8)):
            with self.subTest(count=len(shafts)), patch('print_peaks.print_peaks', side_effect=AssertionError):
                result = recognize(worn_centre(shafts), None, shafts_only=True)
                self.assertEqual(result['registration'], 'outer_rings')
                self.assert_contacts(result['proposals'], shafts, tolerance=10)

    def test_aligned_but_opposing_shafts_are_distinct(self):
        a = _Trace(np.array([0, 50]), np.array([1., 0]), np.array([110, 50]), 5, 10, 70, False)
        b = _Trace(np.array([400, 50]), np.array([-1., 0]), np.array([240, 50]), 5, 10, 70, False)
        self.assertFalse(_same_line(a, b))
        self.assertFalse(_same_line(b, a))

    def test_crossing_needs_a_continuous_path_and_a_rim(self):
        a = _Trace(np.array([0, 50]), np.array([1., 0]), np.array([100., 50]), 5, 10, 70, True)
        b = _Trace(np.array([0, 64]), np.array([1., 0]), np.array([141., 56]), 5, 10, 70, False)
        image = np.full((100, 210, 3), 220, np.uint8)
        image[:, :137] = 62
        _crossing_end(image, a, [b])
        self.assertEqual(a.tip[0], 100)
        image[:, 132:137] = 5
        image[:, 114:121] = 220
        _crossing_end(image, a, [b])
        self.assertEqual(a.tip[0], 100)
        image[:, 114:121] = 62
        _crossing_end(image, a, [b])
        self.assertAlmostEqual(a.tip[0], 132, delta=1)
        self.assertTrue(b.uncertain)

    def test_rings_does_not_run_experimental_edge_extension(self):
        with patch('shaft_marks.refine_traces', side_effect=AssertionError):
            result = recognize(picture(SHAFTS), None, rings=True)
            self.assertEqual(len(result['proposals']), len(SHAFTS))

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


class ShaftEdgeTests(unittest.TestCase):
    @staticmethod
    def horizontal():
        return _Trace(np.array([0., 100.]), np.array([1., 0.]), np.array([360., 100.]),
                      7., 14., 170, False)

    def test_short_clipped_shaft_needs_taper_and_contact_on_paper(self):
        shafts = [((0, 500), (110, 500))]
        marks = shaft_marks(picture(shafts, torn=False), MATRIX, patterned=True)
        self.assertEqual(len(marks), 1)
        self.assertLess(math.dist(marks[0]['xy'], paper_mm(MATRIX, shafts[0][1])), 4)
        self.assertTrue(marks[0]['positionUncertain'])
        self.assertIsNone(shaft_marks(picture(torn=False), MATRIX, patterned=True))

    def test_long_pair_on_black_with_only_one_lit_flank(self):
        image = np.full((200, 450, 3), 200, np.uint8)
        image[:100, :360] = 17
        polygon = np.array([[0, 86], [360, 93], [360, 107], [0, 114]])
        cv.fillConvexPoly(image, polygon, (45,)*3)
        cv.circle(image, (360, 100), 7, (45,)*3, -1)
        trace = self.horizontal()
        segments = np.empty((0, 2, 2))
        _, found = _contact(image, 2, trace, shadow_segments=segments)
        self.assertTrue(found.uncertain)
        self.assertLess(math.dist(found.tip, trace.tip), 5)
        image[100:, :360] = 17
        self.assertIsNone(_contact(image, 2, trace, shadow_segments=segments))

    def test_crossing_limits_the_visible_end_unless_paper_intervenes(self):
        crossing = _Trace(np.array([381., 0.]), np.array([0., 1.]), np.array([381., 175.]),
                          7., 7., 80, False)
        image = np.full((200, 460, 3), 190, np.uint8)
        image[93:108, :375] = 30
        image[:175, 374:389] = 50
        shaft = self.horizontal()
        _foreground_edge(image, shaft, [shaft, crossing])
        np.testing.assert_allclose(shaft.tip, [374, 100])
        self.assertTrue(shaft.uncertain)
        image[:, 364:371] = 190
        shaft = self.horizontal()
        _foreground_edge(image, shaft, [shaft, crossing])
        np.testing.assert_allclose(shaft.tip, [360, 100])

    def test_rounded_end_requires_a_consistent_arc(self):
        image = np.full((200, 460, 3), 195, np.uint8)
        cv.rectangle(image, (300, 93), (363, 107), (15,)*3, -1)
        cv.circle(image, (363, 100), 7, (15,)*3, -1)
        shaft = self.horizontal()
        _cap(image, shaft)
        self.assertLess(360, shaft.tip[0])
        self.assertLess(shaft.tip[0], 363)
        image[100:107, 365:400] = 10
        shaft = self.horizontal()
        _cap(image, shaft)
        np.testing.assert_allclose(shaft.tip, [360, 100])

    def test_rounded_end_includes_the_last_admissible_sample(self):
        # A slight tilt puts the central chord exactly at the median.
        across = np.arange(-6, 7)/8
        cap = np.sqrt(1-across**2) + .15*across
        for shift, expected in ((.85, .85), (.90, 0.)):
            shaft = self.horizontal()
            edge = np.rint(20*(.5+shift+cap))
            samples = np.uint8(np.arange(65)[:, None] >= edge)*200
            with patch('shaft_edges.cv.remap', return_value=samples[:, :, None]):
                _cap(None, shaft)
            self.assertAlmostEqual(shaft.tip[0], 360+.5*expected*shaft.width)

    def test_reflection_fade_is_bounded_by_independent_sides(self):
        image = np.full((200, 460, 3), 95, np.uint8)
        image[:, 371:378] = 12
        shaft, measured = self.horizontal(), self.horizontal()
        self.assertFalse(_fade(image, shaft, measured))
        measured.tip[0] += 15
        self.assertTrue(_fade(image, shaft, measured))
        self.assertLess(360, shaft.tip[0])
        self.assertLess(shaft.tip[0], 371)
        self.assertTrue(shaft.uncertain)

    def test_dark_on_black_needs_a_real_end_after_contrast_recovery(self):
        image = np.full((200, 460, 3), 44, np.uint8)
        polygon = np.array([[0, 86], [360, 93], [360, 107], [0, 114]])
        cv.fillConvexPoly(image, polygon, (18,)*3)
        cv.circle(image, (360, 100), 7, (10,)*3, -1)
        trace = self.horizontal()
        self.assertIsNone(_contact(image, 2, trace))
        segments = np.empty((0, 2, 2))
        _, found = _contact(image, 2, trace, shadow_segments=segments)
        self.assertTrue(found.uncertain)
        self.assertLess(math.dist(found.tip, trace.tip), 5)
        image[:] = 44
        self.assertIsNone(_contact(image, 2, trace, shadow_segments=segments))

    def test_ring_band_and_tangent_shaft_at_the_same_position(self):
        tangent = _Trace(np.array([800., 425.]), np.array([0., 1.]), np.array([800., 575.]),
                         19., 21., 70, False)
        self.assertTrue(_printed_band(MATRIX, tangent))
        tangent.width, tangent.base = 6., 10.
        self.assertFalse(_printed_band(MATRIX, tangent))

    def test_failed_pair_does_not_hide_a_different_end_along_the_same_axis(self):
        bad, good = self.horizontal(), self.horizontal()
        bad.tip[0] = 220
        bad.support = 50
        matrix = np.array([[1/400, 0, -.5], [0, 1/400, -.25], [0, 0, 1.]])
        with patch('shaft_edges._pairs', return_value=[bad, good, good]), \
                patch('shaft_edges._contact', side_effect=[None, (2., good)]) as contact:
            found = _edge_traces(np.zeros((200, 460, 3), np.uint8), matrix, 2, np.empty((0, 2, 2)))
        self.assertEqual(contact.call_count, 2)
        self.assertEqual(len(found), 1)
        self.assertIs(found[0], good)

    def test_rear_shaft_needs_separation_and_its_own_contact(self):
        image = np.full((200, 420, 3), 195, np.uint8)
        shaft = self.horizontal()
        segments = np.array([[[10., 82.], [336., 79.]]])
        cv.fillConvexPoly(image, np.array([[10, 82], [336, 79], [336, 93], [10, 109]]), (5,)*3)
        cv.circle(image, (336, 86), 7, (5,)*3, -1)
        for colour in (5, 36):
            cv.fillConvexPoly(image, np.array([[0, 86], [360, 93], [360, 107], [0, 114]]), (colour,)*3)
            cv.circle(image, (360, 100), 7, (colour,)*3, -1)
            rear = _behind(image, 2, segments, shaft)
            if colour == 5:
                self.assertIsNone(rear)
            else:
                self.assertTrue(rear.uncertain)
                self.assertLess(math.dist(rear.tip, [336, 86]), 3)
        image[78:93, 330:] = 5
        self.assertIsNone(_behind(image, 2, segments, shaft))

    def test_fading_reflection_requires_two_visible_flanks(self):
        image = np.full((200, 460, 3), 195, np.uint8)
        image[93:108, :360] = 50
        image[93:108, 360:381] = 5
        shaft = self.horizontal()
        _refine_rim(image, shaft)
        self.assertLess(math.dist(shaft.tip, [374, 100]), 2)
        self.assertTrue(shaft.uncertain)
        image[80:94, 340:381] = 18
        shaft = self.horizontal()
        _refine_rim(image, shaft)
        np.testing.assert_array_equal(shaft.tip, [360, 100])

    def test_lit_gap_separates_dark_shaft_and_old_hole(self):
        image = np.full((200, 460, 3), 125, np.uint8)
        image[93:108, :368] = 9
        shaft, hole = self.horizontal(), self.horizontal()
        hole.tip[0] = 396
        image[93:108, 389:404] = 9
        self.assertTrue(_paper_gap(image, shaft, hole))
        image[93:108, 365:396] = 9
        self.assertFalse(_paper_gap(image, shaft, hole))

    def test_rim_is_stable_across_small_brightness_changes(self):
        for level in (88, 92):
            image = np.full((200, 460, 3), 195, np.uint8)
            image[93:108, :360] = 50
            image[93:108, 360:378] = 5
            image[93:108, 378:381] = level
            image[87:93, 355:362] = level
            shaft = self.horizontal()
            self.assertTrue(_refine_rim(image, shaft))
            self.assertAlmostEqual(shaft.tip[0], 374, delta=2)

    def test_paper_gap_and_thin_axial_tear_stop_at_the_first_contact(self):
        for tear in (False, True):
            image = np.full((200, 460, 3), 195, np.uint8)
            image[93:108, :330] = 4
            cv.circle(image, (330, 100), 7, (4,)*3, -1)
            if tear:
                image[99:102, 330:368] = 4
            else:
                cv.circle(image, (360, 100), 7, (4,)*3, -1)
            shaft = self.horizontal()
            _broken_core(image, shaft)
            self.assertLess(math.dist(shaft.tip, [330, 100]), 2)
            self.assertTrue(shaft.uncertain)

    def test_a_painted_stripe_or_glint_is_not_a_paper_gap(self):
        for width in (2, 12):
            image = np.full((200, 460, 3), 175, np.uint8)
            image[93:108, :368] = 5
            image[93:108, 330:330+width] = (20, 35, 245)
            shaft = self.horizontal()
            _broken_core(image, shaft)
            np.testing.assert_array_equal(shaft.tip, [360, 100])
            self.assertFalse(shaft.uncertain)

    def test_shaded_gap_needs_a_lit_flank_and_a_dark_rim(self):
        image = np.full((200, 460, 3), 95, np.uint8)
        image[93:108, :342] = 28
        image[93:108, 354:368] = 12
        shaft = self.horizontal()
        _broken_core(image, shaft)
        self.assertFalse(shaft.uncertain)
        image[:96, 342:354] = 190
        _broken_core(image, shaft)
        self.assertTrue(shaft.uncertain)
        self.assertAlmostEqual(shaft.tip[0], 335, delta=2)

    def test_weak_taper_needs_its_own_tip_or_compatible_sides(self):
        first, weak = self.horizontal(), self.horizontal()
        weak.tip += [-10, 4]
        self.assertFalse(_shared_tip(weak, first))
        weak.base = 32
        self.assertTrue(_shared_tip(weak, first))
        weak.tip[1] += 4
        self.assertFalse(_shared_tip(weak, first))


class ColourBoundaryTests(unittest.TestCase):
    def test_two_arcs_can_correct_a_grade_without_moving_the_shaft(self):
        image = np.full((1000, 1000, 3), (40, 45, 205), np.uint8)
        cv.circle(image, (500, 500), 115, (15,)*3, 1, cv.LINE_AA)
        xy = [62.5, 0]
        offset, tolerance = shaft_divider(image, MATRIX, xy, 3.5)
        self.assertAlmostEqual(offset, -2.5, delta=.25)
        mark = proposal(MATRIX, [625, 500], '', uncertainty=tolerance, ring_offset=offset)
        np.testing.assert_allclose(mark['xy'], xy)
        self.assertEqual(mark['score'], 7)
        self.assertEqual(shaft_divider(image, MATRIX, xy, 5)[1], 5)
        self.assertEqual(colour_offset(image, MATRIX, xy), 0)

    def test_interrupted_line_only_supports_a_question(self):
        image = np.full((1000, 1000, 3), 200, np.uint8)
        cv.circle(image, (500, 500), 114, (10,)*3, 1, cv.LINE_AA)
        image[520:] = 200
        offset, tolerance = shaft_divider(image, MATRIX, [58, 0], 3.5)
        self.assertEqual(offset, 0)
        mark = proposal(MATRIX, [616, 500], '', uncertainty=tolerance, ring_offset=offset)
        self.assertEqual((mark['score'], mark['range']), (8, [7, 8]))
        image[500:] = 200
        self.assertEqual(shaft_divider(image, MATRIX, [58, 0], 3.5), (0, 3.5))
        cv.ellipse(image, (500, 500), (126, 126), 0, 0, 180, (10,)*3, 1, cv.LINE_AA)
        self.assertEqual(shaft_divider(image, MATRIX, [58, 0], 3.5), (0, 3.5))

    def test_white_divider_on_black_and_no_evidence(self):
        image = np.full((1000, 1000, 3), 48, np.uint8)
        self.assertEqual(shaft_divider(image, MATRIX, [142, 0], 3.5), (0, 3.5))
        cv.circle(image, (500, 500), 284, (245,)*3, 1, cv.LINE_AA)
        offset, tolerance = shaft_divider(image, MATRIX, [142, 0], 3.5)
        self.assertAlmostEqual(offset, 2, delta=.25)
        self.assertEqual(tolerance, 2)

    def test_disagreeing_arcs_do_not_narrow_the_question(self):
        image = np.full((1000, 1000, 3), 200, np.uint8)
        for radius, angle in ((122, 0), (119, 180)):
            cv.ellipse(image, (500, 500), (radius, radius), 0, angle, angle+180,
                       (15,)*3, 1, cv.LINE_AA)
        self.assertEqual(shaft_divider(image, MATRIX, [65.5, 0], 3.5), (0, 3.5))

    def test_only_visible_ink_gap_resolves_an_outside_shaft(self):
        image = np.full((1000, 1000, 3), (40, 45, 205), np.uint8)
        cv.circle(image, (500, 500), 80, (32, 215, 232), -1)
        self.assertEqual(shaft_divider(image, MATRIX, [46, 0], 3.5), (0, 2))
        image[496:505, 578:600] = 0
        self.assertEqual(shaft_divider(image, MATRIX, [46, 0], 3.5), (0, 3.5))
        self.assertEqual(shaft_divider(image, MATRIX, [46, 0], 5), (0, 5))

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
