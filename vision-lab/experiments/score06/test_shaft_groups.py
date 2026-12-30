import math
import unittest
from unittest.mock import patch

import cv2 as cv
import numpy as np

from shaft_edges import Trace, _backstop_miss, _faint_contacts, _from_black, _rim_contacts
from shaft_groups import (_clipped_neighbour, _crossed_neighbour, _exposed_core, _overlaid_neighbour,
                          _short_neighbour, _touching_pair, duplicate_fit, is_vane, joined_tips,
                          neighbours, reversed_group)
from shaft_guides import Guide, _ends
from shaft_marks import _visible_miss
from shaft_print import (_cast_shadow, _fragment_pair, _ink_chord, _merge_guide, _paper_gap,
                         _printed_shadow, _rear_piece, _reverse_contact)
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
    def test_clipped_side_on_black_needs_a_cap_and_two_exposed_flanks(self):
        image = np.full_like(self.image, 70)
        h = self.matrix.copy()
        h[0, 2] = -1
        edge = np.array([[[0., 233.], [120., 233.]]])
        image[233:248, :180] = 18
        chosen = []
        _rim_contacts(image, h, 2, edge, chosen)
        self.assertFalse(chosen)
        image[233:248, 128:] = 70
        image[248:, :128] = 18
        _rim_contacts(image, h, 2, edge, chosen)
        self.assertFalse(chosen)
        image[248:, :128] = 70
        _rim_contacts(image, h, 2, edge, chosen)
        _rim_contacts(image, h, 2, edge, chosen)
        self.assertEqual(len(chosen), 1)
        self.assertLess(math.dist(chosen[0].tip, (120, 240)), 2)
        self.assertTrue(chosen[0].uncertain)

    def test_side_cannot_truncate_an_unbroken_centre_line(self):
        image = np.full_like(self.image, 70)
        image[233:248, :128] = 18
        h = self.matrix.copy()
        h[0, 2] = -1
        edge = np.array([[[0., 233.], [120., 233.]]])
        known = shaft((0, 235), (160, 235), width=7)
        image[234:237, :160] = 18
        _rim_contacts(image, h, 2, edge, [known])
        self.assertEqual(known.tip[0], 160)
        image[234:237, 128:] = 70
        _rim_contacts(image, h, 2, edge, [known])
        self.assertAlmostEqual(known.tip[0], 120)

    def test_short_neighbour_requires_separation_before_overlap(self):
        known = shaft((500, 240), (80, 240))
        normal = np.array([0., 1.])
        self.image[235:246, 80:] = 20
        self.image[247:258, 116:] = 18
        tip, _ = _short_neighbour(self.image, 2, known, normal)
        self.assertLess(math.dist(tip, (122, 252)), 4)
        self.image[246, 116:] = 18
        self.assertIsNone(_short_neighbour(self.image, 2, known, normal))

    def test_reversed_group_needs_an_independent_direction_and_continuation(self):
        weak = shaft((80, 240), (300, 240))
        other = shaft((500, 225), (100, 225))
        self.image[234:247, 126:] = 15
        self.assertFalse(reversed_group(self.image, 2, weak, [weak]))
        tips = reversed_group(self.image, 2, weak, [weak, other])
        self.assertEqual(len(tips), 1)
        self.assertLess(math.dist(tips[0], (132, 240)), 1)
        self.image[:, 308:] = 200
        self.assertFalse(reversed_group(self.image, 2, weak, [weak, other]))

    def test_two_reversed_ends_need_a_visible_seam(self):
        weak = shaft((80, 240), (300, 240), width=10, base=16)
        tracks = [weak, shaft((500, 210), (100, 210))]
        self.image[226:239, 100:] = 15
        self.image[242:255, 110:] = 15
        tips = reversed_group(self.image, 2, weak, tracks)
        self.assertEqual(len(tips), 2)
        self.assertGreater(math.dist(*tips), 16)
        self.image[239:242, 110:] = 15
        self.assertFalse(reversed_group(self.image, 2, weak, tracks))

    def setUp(self):
        self.image = np.full((480, 560, 3), 218, np.uint8)
        self.matrix = np.array([[1/400, 0, -.7], [0, 1/400, -.6], [0, 0, 1]])

    def test_distant_shadow_can_run_away_from_a_stronger_contact(self):
        strong = shaft((0, 200), (280, 200))
        stripe = shaft((280, 200), (280, 420), support=58)
        self.image[:305] = (65, 92, 228)
        self.image[305:] = (230, 160, 30)
        self.image[:, 275:286] //= 3
        draw(self.image, strong)

        def suppressed():
            return _printed_shadow(self.image, self.matrix, 1.5, stripe, [stripe, strong])

        self.assertTrue(suppressed())
        stripe.support = strong.support
        self.assertFalse(suppressed())
        stripe.support = 58
        draw(self.image, stripe)
        self.assertFalse(suppressed())

    def test_wide_rear_fragment_needs_a_guide_to_the_same_tip(self):
        rear = shaft((15, 110), (140, 110), base=16)
        front = shaft((144, 110), (330, 110))
        guide = Guide(rear.origin, front.tip, front.axis, 2)
        self.assertTrue(_rear_piece(rear, [rear, front], [guide], 1))
        self.assertFalse(_rear_piece(rear, [rear, front], [], 1))
        neighbour = shaft((144, 119), (330, 119))
        self.assertFalse(_rear_piece(rear, [rear, neighbour], [guide], 1))
        self.assertFalse(_rear_piece(rear, [rear, neighbour],
                                     [Guide(neighbour.origin, neighbour.tip, front.axis, 2)], 1))

    def test_guide_cannot_extend_a_tip_across_exposed_ink(self):
        guide = Guide(np.array([20., 240.]), np.array([400., 240.]), np.array([1., 0.]), 2)
        marks = [dict(pt=[280., 240.], xy=[0., 0.])]
        origins = [np.array([-130., 0.])]
        self.image[:] = 22
        self.image[:, 306:340] = (30, 75, 234)
        _merge_guide(marks, origins, guide, self.image, self.matrix, 2, np.linalg.inv(self.matrix))
        self.assertEqual([q['pt'] for q in marks], [[280., 240.]])
        self.image[:] = 22
        _merge_guide(marks, origins, guide, self.image, self.matrix, 2, np.linalg.inv(self.matrix))
        self.assertEqual([q['pt'] for q in marks], [[400., 240.]])

    def test_crossed_neighbour_requires_opposite_edges_and_an_unbroken_core(self):
        front = shaft((0, 240), (430, 240), 7, 15)
        rear = shaft((0, 312), (405, 224), 7, 15)
        draw(self.image, front)
        self.assertIsNone(_crossed_neighbour(self.image, 2, front))
        draw(self.image, rear)
        contact, _ = _crossed_neighbour(self.image, 2, front)
        self.assertLess(math.dist(contact, rear.tip), 4)
        self.image[:, 305:323] = 218
        self.assertIsNone(_crossed_neighbour(self.image, 2, front))

    def test_touching_pair_needs_two_cores_separated_farther_back(self):
        known = shaft((0, 200), (360, 200), 6, 10)
        pair = [shaft((0, 173), (430, 179), 7, 9), shaft((0, 150), (420, 167), 7, 9)]
        for t in [known, *pair]:
            draw(self.image, t)
        tips = list(neighbours(self.image, self.matrix, 2, [known]))
        self.assertEqual(len(tips), 2)
        for tip, t in zip(tips, pair):
            self.assertLess(math.dist(tip, t.tip), 2)
        self.image[155:173, :360] = 18
        self.assertFalse(_touching_pair(self.image, 2, known, np.array([0., -1.])))

    def test_group_tear_requires_dark_material_beside_the_fading_core(self):
        tip, body, side = np.array([128., 200.]), np.array([320., 200.]), np.array([0., 1.])
        self.image[192:209, 120:321] = 40
        self.image[192:209, 120:138] = 4
        np.testing.assert_allclose(_exposed_core(self.image, tip, body, 8, side), tip)
        self.image[209:216, 125:151] = 4
        np.testing.assert_allclose(_exposed_core(self.image, tip, body, 8, side), [138, 200])
        self.image[209:216, 151:321] = 4
        np.testing.assert_allclose(_exposed_core(self.image, tip, body, 8, side), tip)

    def test_same_paper_hue_distinguishes_a_cast_shadow_from_another_shaft(self):
        known = shaft((0, 200), (280, 200))
        shadow = shaft((280, 360), (280, 200), support=55)
        self.image[:] = (60, 120, 230)
        self.image[202:361, 272:289] = (10, 70, 180)
        draw(self.image, known)
        self.assertTrue(_cast_shadow(self.image, 2, shadow, known))
        self.image[220:235, 272:289] = (180, 70, 10)
        self.assertFalse(_cast_shadow(self.image, 2, shadow, known))
        draw(self.image, shadow)
        self.assertFalse(_cast_shadow(self.image, 2, shadow, known))

    def test_strong_shadow_must_follow_both_inks_and_share_a_darker_contact(self):
        known = shaft((0, 200), (280, 200))
        stripe = shaft((280, 479), (280, 200), support=190)
        self.image[:340] = (70, 90, 230)
        self.image[340:] = (230, 160, 30)
        self.image[:, 274:287] //= 5
        draw(self.image, known)

        def shadow(anchor):
            return _printed_shadow(self.image, self.matrix, 2, stripe, [stripe, anchor])

        self.assertTrue(shadow(known))
        # A visible end of its own must survive, even with the same stripe.
        self.assertFalse(shadow(shaft((0, 200), (255, 200))))
        self.image[340:, 274:287] = (14, 18, 46)
        self.assertFalse(shadow(known))
        draw(self.image, stripe)
        self.assertFalse(shadow(known))

    def test_shadow_lost_at_black_band_requires_alignment_and_shading_on_both_inks(self):
        h = np.array([[1/400, 0, -1.], [0, 1/400, -.6], [0, 0, 1.]])
        known = shaft((330, 40), (330, 240))
        interrupted = shaft((0, 240), (96, 240))
        self.image[:, 80:160] = 85
        self.image[234:247, :80] = 160
        self.image[234:247, 80:160] = 45
        draw(self.image, known)

        def shadow(anchor):
            return _printed_shadow(self.image, h, 2, interrupted, [interrupted, anchor])

        self.assertTrue(shadow(known))
        self.assertFalse(shadow(shaft((330, 40), (330, 200))))
        self.image[234:247, 80:160] = 85
        self.assertFalse(shadow(known))

    def test_only_a_cropped_band_with_an_unbroken_ink_flank_is_a_chord(self):
        h = np.array([[1/400, 0, -.15], [0, 1/400, -.97], [0, 0, 1.]])
        self.image[100:300] = 60
        clipped = shaft((0, 106), (105, 106))
        self.assertTrue(_ink_chord(self.image, h, clipped))
        self.assertFalse(_ink_chord(self.image, h, shaft((20, 106), (110, 106))))
        draw(self.image, clipped)
        self.assertFalse(_ink_chord(self.image, h, clipped))

    def test_reversed_clipped_tip_requires_visible_paper_and_continuous_body(self):
        reverse = shaft((300, 180), (0, 180), 7, 10)
        real = shaft((0, 180), (190, 180), 7, 10)
        draw(self.image, real)
        self.assertLess(math.dist(_reverse_contact(self.image, 2, reverse), real.tip), 2)
        self.image[170:190, 30:40] = 218
        self.assertIsNone(_reverse_contact(self.image, 2, reverse))
        draw(self.image, reverse)
        self.assertIsNone(_reverse_contact(self.image, 2, reverse))

    def test_strip_of_paper_requires_two_long_dark_neighbours(self):
        sides = [shaft((0, y), (250, y)) for y in (180, 220)]
        for t in sides:
            draw(self.image, t)
        candidate = shaft((0, 200), (105, 200))
        self.assertFalse(_paper_gap(self.image, 2, candidate, sides[:1]))
        self.assertTrue(_paper_gap(self.image, 2, candidate, sides))
        # A false taper can run into one of the true contacts at its far end.
        self.assertTrue(_paper_gap(self.image, 2, shaft((0, 200), (250, 200)), sides))
        draw(self.image, candidate)
        self.assertFalse(_paper_gap(self.image, 2, candidate, sides))

    def test_reverse_fit_requires_puncture_and_continuation(self):
        stripe = shaft((150, 200), (280, 200), 4, 8)
        self.image[192:209, 150:379] = 80
        self.assertIsNone(_reverse_contact(self.image, 2, stripe))
        cv.circle(self.image, (150, 200), 4, (10, 10, 10), -1)
        self.assertIsNotNone(_reverse_contact(self.image, 2, stripe))
        self.assertIsNone(_reverse_contact(self.image[:, :310], 2, stripe))
        self.image[:, 290:] = 220
        self.assertIsNone(_reverse_contact(self.image, 2, stripe))

    def test_clipped_neighbour_needs_seam_and_visible_paper(self):
        long = shaft((0, 200), (260, 200), 6, 8)
        short = shaft((0, 214), (90, 214), 6, 6)
        for t in (long, short):
            draw(self.image, t)
        def find(image):
            return _clipped_neighbour(image, 2, long, np.array([0., 1.]), 3)
        self.image[207:209, :90] = 80
        self.assertLess(math.dist(find(self.image)[0], short.tip), 4)
        self.assertIsNone(find(self.image[:, :96]))
        self.image[200:214, :90] = 18
        self.assertIsNone(find(self.image))

    def test_close_tips_need_a_visible_seam_that_disappears_at_contact(self):
        a = shaft((0, 200), (200, 200), 6, 6)
        b = shaft((0, 216), (200, 216), 6, 6)
        draw(self.image, a)
        draw(self.image, b)
        self.assertFalse(joined_tips(self.image, 2, a, b))
        self.image[200:217, 192:201] = 26
        self.assertTrue(joined_tips(self.image, 2, a, b))
        self.image[200:217, :201] = 26
        self.assertFalse(joined_tips(self.image, 2, a, b))

    def test_partial_overlap_needs_a_step_and_separate_cores(self):
        long = shaft((0, 200), (480, 200), 6, 20)
        def find():
            return _overlaid_neighbour(self.image, 2, long, np.array([0., 1.]), 3)
        self.image[194:207, :481] = 24
        self.image[206:215, :320] = 24
        self.assertIsNone(find())
        self.image[205:208, :300] = 60
        self.assertLess(math.dist(find()[0], (314, 209)), 3)
        self.image[206:215, 320:481] = 24
        self.assertIsNone(find())

    def test_black_ink_needs_puncture_and_flat_paper_beyond(self):
        t = shaft((35, 240), (200, 240), 6, 10)
        matrix = self.matrix.copy()
        matrix[0, 2] = -1.2
        pairs = tuple(np.array([x]) for x in (t.origin, t.tip, t.base, t.width, t.support))
        def found():
            with patch('shaft_edges._tapers', return_value=pairs):
                return list(_faint_contacts(self.image, matrix, 2))
        self.image[:] = 65
        draw(self.image, t)
        self.image[self.image == 18] = 28
        self.assertFalse(found())
        cv.circle(self.image, (200, 240), 6, (5, 5, 5), -1)
        self.assertTrue(found())
        # Many stronger fits of the same bright contact cannot displace
        # the weaker, independent hit on black.
        other = shaft((35, 100), (200, 100), 6, 10)
        self.image[:150] = 220
        draw(self.image, other)
        pairs = tuple(np.array([a]*60+[b]) for a, b in zip(
            (other.origin, other.tip, other.base, other.width, other.support),
            (t.origin, t.tip, t.base, t.width, t.support)))
        self.assertEqual({round(q.tip[1]) for q in found()}, {100, 240})
        self.image[238:243, 207:] = 15
        self.assertEqual({round(q.tip[1]) for q in found()}, {100})

    def test_only_a_weak_fit_inside_the_entire_taper_is_a_duplicate(self):
        strong = shaft((50, 200), (330, 200))
        weak = shaft((50, 207), (330, 202), 3, 12, 40)
        self.assertTrue(duplicate_fit(weak, strong))
        self.assertFalse(duplicate_fit(shaft((50, 218), (330, 202), 3, 12, 40), strong))
        weak.support = 120
        self.assertFalse(duplicate_fit(weak, strong))

    def test_early_stop_must_cover_the_shaft_and_stay_inside_its_tip(self):
        strong = shaft((50, 200), (330, 200))
        self.assertTrue(duplicate_fit(shaft((60, 193), (321, 205), 3, 12, 40), strong))
        for start, end in [((60, 193), (339, 205)), ((60, 193), (321, 210)),
                           ((60, 193), (318, 200)), ((180, 193), (321, 205))]:
            self.assertFalse(duplicate_fit(shaft(start, end, 3, 12, 40), strong))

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

    def test_backstop_needs_texture_both_sides_and_a_return_to_paper(self):
        t = shaft((0, 130), (220, 130), support=100)
        rng = np.random.default_rng(42)
        self.image[:] = rng.integers(30, 140, self.image.shape[:2], dtype=np.uint8)[:, :, None]
        draw(self.image, t)
        self.assertFalse(_backstop_miss(self.image, 2, t))
        self.image[:, 280:] = 220
        self.assertTrue(_backstop_miss(self.image, 2, t))
        self.image[:120, :220] = 45
        self.assertFalse(_backstop_miss(self.image, 2, t))

    def test_parallel_shaft_can_end_farther_back_if_its_body_is_visible(self):
        known = [shaft((25, y), (400, y)) for y in (200, 370)]
        for t in known:
            draw(self.image, t)
        extra = shaft((25, 229), (326, 220))
        draw(self.image, extra)
        tip, = neighbours(self.image, self.matrix, 2, known)
        self.assertLess(math.dist(tip, extra.tip), 5)
        self.image[212:250, :290] = 218
        self.assertEqual(list(neighbours(self.image, self.matrix, 2, known)), [])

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
