import unittest
from unittest.mock import patch

import cv2 as cv
import numpy as np

from paper import GRID, HALF, RADIUS, SCALE, SIDE
from print_peaks import (_black_print, _boundary_centre, _consensus, _island_centre, _isolated_defect, _nearby_marks,
                         _neighbour_hint, _obscured, _recover_distinct_patch, _select,
                         _shadow_centre, _supported_centre, _visible_ink_gap, enough_detail, print_peaks)
from profile_tone import balance_paper
from score import proposal
from single import BIN, load, recognize
from test_paper import sheet


class PrintPeakTests(unittest.TestCase):
    def test_shadow_refinement_follows_connected_ink_and_rejects_voids(self):
        matrix = np.linalg.inv(GRID)
        # Rotate the construction and use a different colour boundary.
        for ring, direction, colour in [(40, (1, 0), (12, 14, 86)), (80, (0, 1), (86, 47, 17))]:
            with self.subTest(ring=ring):
                anchor = tuple(HALF + np.array(direction) * ((ring + 2)*SCALE))
                centre = tuple(HALF + np.array(direction) * ((ring + 9)*SCALE))
                point = proposal(matrix, anchor, 'first')
                image = np.full((SIDE, SIDE, 3), 220, np.uint8)
                image[RADIUS > ring] = colour
                cv.circle(image, anchor, 4, (4, 4, 4), -1)
                cv.circle(image, centre, 7, (4, 4, 4), -1)

                def candidate():
                    light = image.max(axis=2).astype(np.float32) / 220
                    return _shadow_centre(image, light, .35, point)

                # A separate old spot cannot pull the first one across a line.
                self.assertIsNone(candidate())
                cv.line(image, anchor, centre, (4, 4, 4), 3)
                np.testing.assert_allclose(candidate(), centre, atol=1)
                saved = image.copy()
                image[image.max(axis=2) == 86] = (85, 85, 85)
                self.assertIsNone(candidate())
                image[:] = saved
                image[image.max(axis=2) == 86] = np.asarray(colour) * 2
                self.assertIsNone(candidate())
                image[:] = saved
                cv.circle(image, centre, 11, (4, 4, 4), -1)
                self.assertIsNone(candidate())

    def test_shaded_grade_changes_only_with_a_free_centre(self):
        matrix = np.linalg.inv(GRID)
        image = np.full((SIDE, SIDE, 3), 220, np.uint8)
        image[(RADIUS > 120) & (RADIUS <= 160)] = 77
        start = (HALF - 42*SCALE, HALF)
        finish = (HALF - 49*SCALE, HALF)
        cv.circle(image, start, 26, (12, 14, 86), -1)
        cv.circle(image, start, 4, (4, 4, 4), -1)
        cv.circle(image, finish, 7, (4, 4, 4), -1)
        cv.line(image, start, finish, (4, 4, 4), 3)
        for occupied in (True, False):
            with self.subTest(occupied=occupied):
                first = dict(proposal(matrix, start, 'first'), uncertaintyMm=5, scoreAmbiguous=True)
                accepted = [first]
                if occupied:
                    accepted.append(dict(proposal(matrix, (HALF - 55*SCALE, HALF), 'other'),
                                         uncertaintyMm=5))
                with patch('print_peaks._select', return_value=(accepted, [])), \
                        patch('print_peaks._black_print', return_value=[]), \
                        patch('print_peaks._evidence', return_value=np.zeros_like(RADIUS)):
                    points, _ = print_peaks(image, matrix, None)
                self.assertEqual(len(points), len(accepted))
                self.assertEqual(points[0]['uncertaintyMm'], 5)
                if occupied:
                    self.assertEqual(points[0]['score'], 9)
                    np.testing.assert_allclose(points[0]['pt'], start, atol=1)
                else:
                    self.assertEqual(points[0]['score'], 8)
                    self.assertEqual(points[0]['range'], [8, 8])
                    self.assertFalse(points[0]['scoreAmbiguous'])
                    np.testing.assert_allclose(points[0]['pt'], finish, atol=1)

    def test_torn_print_replaces_the_obscured_result_before_review(self):
        matrix = np.linalg.inv(GRID)
        image = np.full((SIDE, SIDE, 3), 220, np.uint8)
        image[(RADIUS > 120) & (RADIUS <= 160)] = 73
        cv.circle(image, (HALF, HALF), 16*SCALE, (8, 8, 8), -1)
        centre = (HALF + 24*SCALE, HALF)
        lost = dict(proposal(matrix, [HALF, HALF], 'obscured'), positionUncertain=True)
        close = proposal(matrix, centre, 'deferred')
        far = proposal(matrix, [HALF + 56*SCALE, HALF], 'unrelated')
        # Supply a first pass that landed in the void. Recovery must rely on
        # the image, and its result must not also appear as a deferred mark.
        with patch('ring_registration.register_rings', return_value=matrix), \
                patch('print_peaks._evidence', return_value=np.zeros_like(RADIUS)), \
                patch('print_peaks._black_print', return_value=[]), \
                patch('print_peaks._select', return_value=([lost], [close, far])):
            empty = recognize(image, None, rings=True)
            self.assertEqual(empty['status'], 'check_manually')
            self.assertTrue(empty['damageAdjusted'])
            self.assertEqual(empty['proposals'], [])
            self.assertEqual(empty['additional'], [])
            cv.circle(image, centre, 4*SCALE, (24, 24, 24), -1)
            cv.circle(image, centre, 2*SCALE, (200, 200, 200), -1)
            result = recognize(image, None, rings=True)
            self.assertEqual(result['status'], 'ok')
            self.assertTrue(result['damageAdjusted'])
            self.assertNotIn('damageReview', result)
            self.assertTrue(result['manualReview'])
            self.assertEqual(result['pending'], [far])
            self.assertEqual(result['additional'], [])
            mark, = result['proposals']
            self.assertTrue(mark['positionUncertain'])
            np.testing.assert_allclose(mark['xy'], [24, 0], atol=.5)
            self.assertEqual(mark['range'], [9, 10])
            # Direct callers without a diagnostics object see the same list.
            self.assertEqual(print_peaks(image, matrix, None), ([mark], [far]))

    def test_island_needs_a_connected_stable_midtone_patch(self):
        light = np.ones((SIDE, SIDE), np.float32)
        cv.circle(light, (HALF, HALF), 9, .16, -1)
        cv.circle(light, (HALF+18, HALF), 10, .48, -1)
        light[:, HALF+9] = 1
        self.assertIsNone(_island_centre(light, .32, [0, 0]))
        cv.line(light, (HALF+9, HALF-3), (HALF+9, HALF+3), .48, 1)
        centre = _island_centre(light, .32, [0, 0])
        np.testing.assert_allclose(centre, [HALF+18, HALF], atol=2)
        light[light == .48] = .61
        self.assertIsNone(_island_centre(light, .32, [0, 0]))

    def test_small_pale_defect_is_rejected_only_when_isolated(self):
        area = np.ones((41, 41), np.float32)
        cv.circle(area, (20, 20), 5, .42, -1)
        cv.circle(area, (20, 20), 3, .18, -1)
        self.assertTrue(_isolated_defect(area))
        area[17:24, :19] = .45
        self.assertFalse(_isolated_defect(area))

    def test_tear_moves_only_to_the_connected_wider_region(self):
        light = np.ones((SIDE, SIDE), np.float32)
        cv.circle(light, (HALF, HALF), 4, .11, -1)
        cv.circle(light, (HALF+24, HALF), 7, .11, -1)
        self.assertIsNone(_supported_centre(light, [0, 0]))
        cv.line(light, (HALF, HALF), (HALF+24, HALF), .52, 2)
        self.assertIsNone(_supported_centre(light, [0, 0]))
        cv.line(light, (HALF, HALF), (HALF+24, HALF), .11, 2)
        np.testing.assert_allclose(_supported_centre(light, [0, 0]), [HALF+24, HALF], atol=2)
        self.assertIsNone(_supported_centre(light, [12, 0]))

    def test_rounding_needs_a_clear_contrast_peak_at_the_boundary(self):
        light = np.ones((SIDE, SIDE), np.float32)
        self.assertIsNone(_boundary_centre(light, [23, 0]))
        centre = (HALF+23*SCALE-2, HALF)
        cv.circle(light, centre, 6, .08, -1)
        np.testing.assert_array_equal(_boundary_centre(light, [23, 0]), centre)
        self.assertIsNone(_boundary_centre(light, [22, 0]))

    def test_connected_pair_needs_independent_print_before_replacement(self):
        field = np.zeros((SIDE, SIDE), np.float32)
        light = np.ones_like(field)
        accepted = [dict(xy=[x, 0], uncertaintyMm=3.5) for x in (-75, -45, -15, 15, 45, 75)]
        for i, point in enumerate(accepted):
            x = HALF + SCALE * point['xy'][0]
            cv.circle(field, (x, HALF), 6, .56 if i == 1 else .82, -1)
            cv.circle(light, (x, HALF), 6, .1, -1)
        cv.line(light, (HALF-75*SCALE, HALF), (HALF-45*SCALE, HALF), .1, 2)
        matrix = np.linalg.inv(GRID)
        original = [dict(p) for p in accepted]
        _recover_distinct_patch(field, light, .35, original, matrix, np.eye(3))
        self.assertTrue(original[1]['positionUncertain'])
        self.assertEqual(original[1]['xy'], [-45, 0])
        cv.circle(field, (HALF, HALF+80), 6, .66, -1)
        cv.circle(light, (HALF, HALF+80), 7, .12, -1)
        _recover_distinct_patch(field, light, .35, accepted, matrix, np.eye(3))
        np.testing.assert_allclose(accepted[1]['xy'], [0, 40], atol=1)
        self.assertEqual(len(accepted), 6)
        self.assertEqual(accepted[0]['xy'], [-75, 0])

    def test_flat_black_surround_cannot_confirm_a_shallow_split(self):
        light = np.ones((SIDE, SIDE), np.float32)
        samples = [((46, 34), .72)]
        with patch('print_split._neighbour_at_level', return_value=samples):
            cv.circle(light, (HALF+12, HALF), 12, .1, -1)
            self.assertIsNone(_neighbour_hint(light, .4, dict(xy=[0, 0])))
            light.fill(1)
            cv.circle(light, (HALF+12, HALF), 5, .1, -1)
            self.assertIsNotNone(_neighbour_hint(light, .4, dict(xy=[0, 0])))

    def test_partial_rim_cannot_displace_a_clear_dip_at_another_mark(self):
        light = np.ones((SIDE, SIDE), np.float32)
        accepted = [dict(xy=[0, 0]), dict(xy=[50, 0])]
        for offset in (0, 12, 100, 112):
            cv.circle(light, (HALF+offset, HALF), 7, .07, -1)
        # A long run of weak splits and a short but well-separated pair.
        first = [[((46, 34), .82)]] * 12 + [[]] * 3
        second = [[((46, 34), .40)]] * 5 + [[]] * 10
        with patch('print_split._neighbour_at_level', side_effect=first+second):
            hints = _nearby_marks(light, .4, np.linalg.inv(GRID), np.eye(3), accepted)
        self.assertEqual(len(hints), 1)
        np.testing.assert_allclose(hints[0]['xy'], [56, 0], atol=.5)

    def test_nearby_mark_counts_once_and_preserves_its_grade_range(self):
        image = np.full((SIDE, SIDE, 3), 220, np.uint8)
        image[(RADIUS > 120) & (RADIUS <= 160)] = 73
        matrix = np.linalg.inv(GRID)
        for offset, grade, bounds in [(64, 7, [7, 8]), (34, 9, [9, 9])]:
            with self.subTest(offset=offset):
                first = proposal(matrix, [HALF + (offset-7)*SCALE, HALF], 'first')
                close = proposal(matrix, [HALF + (offset+4)*SCALE, HALF], 'duplicate')
                far = proposal(matrix, [HALF + 94*SCALE, HALF], 'unrelated')
                centre = (HALF + offset*SCALE, HALF)
                with patch('ring_registration.register_rings', return_value=matrix), \
                        patch('print_peaks._evidence', return_value=np.zeros_like(RADIUS)), \
                        patch('print_peaks._select', return_value=([first], [close, far])), \
                        patch('print_peaks._black_print', return_value=[]), \
                        patch('print_peaks._neighbour_hint', return_value=(1, centre)):
                    result = recognize(image, None, rings=True)
                original, nearby = result['proposals']
                self.assertEqual(original, first)
                self.assertEqual(nearby['reason'], 'nearby')
                self.assertEqual(nearby['score'], grade)
                self.assertEqual(nearby['range'], bounds)
                self.assertEqual(nearby['scoreAmbiguous'], bounds[0] != bounds[1])
                self.assertNotIn('question', nearby)
                self.assertNotIn('choices', nearby)
                self.assertEqual(result['pending'], [far])
                self.assertEqual(result['additional'], [])
                self.assertNotIn('damageAdjusted', result)

    def test_isolated_dark_spot_must_remain_separate_at_both_thresholds(self):
        area = np.full((41, 41), .95, np.float32)
        cv.circle(area, (20, 20), 6, .01, -1)
        self.assertTrue(_isolated_defect(area))
        area[17:24, :19] = .45
        self.assertFalse(_isolated_defect(area))
        area.fill(.95)
        cv.circle(area, (20, 20), 9, .45, -1)
        cv.circle(area, (20, 20), 6, .01, -1)
        self.assertFalse(_isolated_defect(area))

    def test_lifted_blacks_only_obscure_a_mostly_clipped_region(self):
        area = np.full((61, 61), .98, np.float32)
        area[:, :29] = .05
        self.assertTrue(_obscured(area, 30, 30, .30))
        area[:, 29:] = .42
        self.assertFalse(_obscured(area, 30, 30, .30))

    def test_black_print_pass_requires_both_correct_band_and_dark_centre(self):
        layer = np.zeros((SIDE, SIDE), np.float32)
        light = np.random.default_rng(42).uniform(.12, 1.15, layer.shape).astype(np.float32)
        for offset, tone in [(140, .08), (-140, .16), (90, .08)]:
            centre = (HALF + offset * SCALE, HALF)
            cv.circle(layer, centre, 8, .83, -1)
            cv.circle(light, centre, 7, tone, -1)
        with patch('print_peaks._layer', return_value=layer):
            marks = _black_print(light, None, .4, None, np.linalg.inv(GRID), np.eye(3))
        self.assertEqual(len(marks), 1)
        np.testing.assert_allclose(marks[0]['xy'], [140, 0], atol=1)

    def test_stable_double_peak_returns_one_distinct_mark_within_capacity(self):
        light = np.ones((SIDE, SIDE), np.float32)
        cv.circle(light, (HALF, HALF), 7, .07, -1)
        cv.circle(light, (HALF+12, HALF), 7, .07, -1)
        accepted = [dict(xy=[0, 0])]
        def hints(marks):
            return _nearby_marks(light, .4, np.linalg.inv(GRID), np.eye(3), marks)
        result = hints(accepted)
        self.assertEqual(len(accepted), 1)
        self.assertEqual([p['reason'] for p in result], ['nearby'])
        self.assertNotIn('question', result[0])
        self.assertNotIn('choices', result[0])
        self.assertEqual(result[0]['score'], 10)
        self.assertFalse(result[0]['scoreAmbiguous'])
        self.assertEqual(result[0]['range'], [10, 10])
        np.testing.assert_allclose(result[0]['xy'], [6, 0], atol=.5)
        self.assertEqual(hints(accepted + [dict(xy=[6, 0])]), [])
        self.assertEqual(hints(accepted * 6), [])

    def test_only_one_neighbour_fills_the_last_slot(self):
        light = np.ones_like(RADIUS)
        accepted = [dict(xy=[x, 0]) for x in (-60, -30, 0, 30, 60)]
        candidates = [(1, (HALF - 54*SCALE, HALF)), (2, (HALF - 24*SCALE, HALF))]
        with patch('print_peaks._neighbour_hint', side_effect=candidates+[None]*3):
            marks = _nearby_marks(light, .4, np.linalg.inv(GRID), np.eye(3), accepted)
        self.assertEqual(len(accepted + marks), 6)
        np.testing.assert_allclose(marks[0]['xy'], [-24, 0], atol=.5)

    def test_recovered_pair_does_not_trigger_a_second_split_of_the_same_patch(self):
        light = np.ones((SIDE, SIDE), np.float32)
        accepted = [dict(xy=[x, 0]) for x in (0, 6, 18, 40)]
        args = light, .4, np.linalg.inv(GRID), np.eye(3), accepted
        # A nearby independent patch can also point back into the resolved
        # pair. Only the distant fourth patch has another distinct mark.
        def candidate(light, dark, point):
            x = point['xy'][0]
            offset = {0: -6, 6: 12, 18: 12, 40: 46}[x]
            return 1, (HALF + offset*SCALE, HALF)

        with patch('print_peaks._neighbour_hint', side_effect=candidate):
            hints = _nearby_marks(*args, after_damage=True)
            self.assertEqual(len(hints), 1)
            np.testing.assert_allclose(hints[0]['xy'], [46, 0], atol=.5)
            self.assertEqual(len(_nearby_marks(*args)), 2)

    def test_single_plateau_separate_spots_and_transient_splits_are_ignored(self):
        for spacing, radius, tone in [(0, 7, .07), (12, 5, .07), (12, 7, .21), (12, 7, None)]:
            with self.subTest(spacing=spacing, radius=radius, tone=tone):
                light = np.ones((SIDE, SIDE), np.float32)
                cv.circle(light, (HALF, HALF), radius, .07, -1)
                if tone is None:
                    cv.line(light, (HALF, HALF), (HALF+spacing, HALF), .07, 2*radius)
                else:
                    cv.circle(light, (HALF+spacing, HALF), radius, tone, -1)
                self.assertIsNone(_neighbour_hint(light, .4, dict(xy=[0, 0])))

    def test_compact_mode_requires_detail_on_both_axes(self):
        scale = np.linalg.inv(GRID)
        self.assertTrue(enough_detail(scale))
        scale[0, 0] *= 2
        self.assertFalse(enough_detail(scale))

    def test_single_tone_outlier_cannot_create_a_mark(self):
        weak = np.zeros((3, 3), np.float32)
        one = weak.copy()
        one[0, 0] = .96
        one[1, 1] = .77
        two = weak.copy()
        two[1, 1] = .70
        with patch('print_peaks._evidence', side_effect=[one, weak, two]):
            field = _consensus(weak, weak, .4, None)
        np.testing.assert_array_equal(field, two)

    def test_consensus_prefers_the_darker_of_equally_supported_peaks(self):
        field = np.zeros((SIDE, SIDE), np.float32)
        field[450, 445] = field[450, 455] = .72
        light = np.random.default_rng(42).uniform(.1, .8, field.shape).astype(np.float32)
        light[450, 445], light[450, 455] = .45, .05
        accepted, _ = _select(field, light, np.linalg.inv(GRID), np.eye(3), consensus_dark=.3)
        self.assertEqual([p['pt'] for p in accepted], [[455, 450]])

    def test_white_balance_and_insufficient_white(self):
        image = sheet()
        warm = np.clip(image * np.float32([.85, 1, 1.08]), 0, 255).astype(np.uint8)
        balanced = balance_paper(warm)
        np.testing.assert_allclose(balanced[10, 10], image[10, 10], atol=1)
        np.testing.assert_array_equal(balance_paper(image), image)
        dark = image // 4
        np.testing.assert_array_equal(balance_paper(dark), dark)

    def test_questions_depend_on_visible_print_and_distance_to_line(self):
        rng = np.random.default_rng(42)
        field = np.zeros((SIDE, SIDE), np.float32)
        light = rng.uniform(.10, 1.30, field.shape).astype(np.float32)
        # The boundary for 9 vs 8 is 43 mm. At 2 samples/mm these peaks are
        # 4 and 2.5 mm beyond it respectively.
        field[450, 544] = field[450, 359] = .90
        accepted, _ = _select(field, light, np.linalg.inv(GRID), np.eye(3))
        ordered = sorted(accepted, key=lambda p: p['pt'][0])
        self.assertEqual([p['score'] for p in ordered], [8, 8])
        self.assertEqual([p['range'] for p in ordered], [[8, 9], [8, 8]])
        self.assertEqual([p['scoreAmbiguous'] for p in ordered], [True, False])
        obscured = rng.uniform(.05, .86, field.shape).astype(np.float32)
        accepted, _ = _select(field, obscured, np.linalg.inv(GRID), np.eye(3))
        self.assertEqual([p['range'] for p in accepted], [[8, 9], [8, 9]])

    def test_only_intact_ink_on_both_sides_resolves_a_colour_boundary(self):
        red, yellow, blue = (40, 45, 205), (32, 215, 232), (230, 160, 30)
        raster = np.full((SIDE, SIDE, 3), blue, np.uint8)
        raster[RADIUS <= 80] = red
        raster[RADIUS <= 40] = yellow
        east = dict(score=8, range=[8, 9], xy=[45, 0])
        north = dict(score=6, range=[6, 7], xy=[0, -85])
        self.assertTrue(_visible_ink_gap(raster, east))
        self.assertTrue(_visible_ink_gap(raster, north))
        self.assertFalse(_visible_ink_gap(raster, dict(east, range=[7, 8])))
        self.assertFalse(_visible_ink_gap(raster, dict(score=5, range=[5, 6], xy=[105, 0])))
        raster[HALF, HALF+41*SCALE] = 0  # Break the strip along the radial centre.
        self.assertFalse(_visible_ink_gap(raster, east))
        raster[RADIUS <= 80] = blue  # No change in hue at the predicted boundary.
        self.assertFalse(_visible_ink_gap(raster, north))

    def test_broad_clipped_region_is_deferred_to_manual_review(self):
        field = np.zeros((SIDE, SIDE), np.float32)
        field[450, 450] = .94
        light = np.random.default_rng(77).uniform(.05, 1.1, field.shape).astype(np.float32)
        light[425:476, 425:451] = .01
        accepted, pending = _select(field, light, np.linalg.inv(GRID), np.eye(3))
        self.assertEqual(accepted, [])
        self.assertEqual([p['pt'] for p in pending], [[450, 450]])

    def test_weak_peak_requires_local_detail_and_spatial_support(self):
        field = np.zeros((SIDE, SIDE), np.float32)
        light = np.random.default_rng(19).uniform(.05, 1.2, field.shape).astype(np.float32)
        # Equal peak amplitudes, but only one has both a dark core and a
        # neighbourhood of agreeing samples.
        for u in (350, 450, 550):
            cv.circle(field, (u, 450), 10 if u != 550 else 1, .62, -1)
            cv.circle(light, (u, 450), 6, .08, -1)
        light[430:471, 330:371] = .08
        accepted, _ = _select(field, light, np.linalg.inv(GRID), np.eye(3))
        self.assertEqual(len(accepted), 1)
        np.testing.assert_allclose(accepted[0]['pt'], [450, 450], atol=1)

    def test_smooth_shadow_cannot_displace_supported_compact_peak(self):
        field = np.zeros((SIDE, SIDE), np.float32)
        light = np.random.default_rng(17).uniform(.08, 1.2, field.shape).astype(np.float32)
        cv.circle(field, (360, 450), 10, .81, -1)
        light[430:471, 340:381] = np.linspace(.05, .16, 41)
        cv.circle(field, (450, 450), 9, .56, -1)
        cv.circle(light, (450, 450), 6, .06, -1)
        accepted, _ = _select(field, light, np.linalg.inv(GRID), np.eye(3), consensus_dark=.3)
        self.assertEqual(len(accepted), 1)
        np.testing.assert_allclose(accepted[0]['pt'], [450, 450], atol=1)

    def test_weak_plateau_does_not_hide_peak_and_capacity_is_bounded(self):
        field = np.zeros((SIDE, SIDE), np.float32)
        field[440:455, 440:455] = .62
        field[448, 463] = .90
        light = np.random.default_rng(42).uniform(.1, .8, field.shape).astype(np.float32)
        matrix = np.linalg.inv(GRID)
        accepted, pending = _select(field, light, matrix, np.eye(3))
        self.assertEqual(len(accepted), 1)
        self.assertEqual(accepted[0]['pt'], [463, 448])
        self.assertEqual(accepted[0]['score'], 10)
        self.assertEqual(pending, [])
        field.fill(0)
        field[448, 300:601:50] = .90
        accepted, pending = _select(field, light, matrix, np.eye(3))
        self.assertEqual((len(accepted), len(pending)), (6, 1))

    def test_worn_sheet_is_not_a_recorded_miss(self):
        image = sheet()
        for centre in np.random.default_rng(42).integers(140, 365, (40, 2)):
            cv.circle(image, tuple(centre), 4, (0, 0, 0), -1)
        result = recognize(image, None, rings=True)
        self.assertEqual(result['registration'], 'rings')
        self.assertTrue(result['manualReview'])
        self.assertEqual(result['status'], 'check_manually')
        self.assertEqual(result['proposals'], [])

    @unittest.skipUnless((BIN / 'register.exe').exists(), 'Build the native probes')
    def test_registration_failure_falls_back_to_classic(self):
        image = np.zeros_like(sheet())
        result = recognize(image, load(BIN / 'visibility.dll'), rings=True)
        self.assertEqual(result['status'], 'registration_failed')
        self.assertEqual(result['proposals'], [])
        self.assertEqual(len(result['attempts']), 3)
