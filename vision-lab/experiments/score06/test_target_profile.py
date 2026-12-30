"""Profile checks against the application catalogue and synthetic paper."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest

import cv2 as cv
import numpy as np

from diary_positions import compare_positions, diary_points
from ring_registration import register_reduced
from single import recognize
from target_profile import FACES, grade_contact, hit, valid_target
from test_geometry import printed_face


def target(name, diameter=400, shaft=6):
    return dict(profileId=name, diameterMm=diameter, shaftDiameterMm=shaft)


def sheet(outer, vertical=False, arrows=True, width=11, offset=23):
    image, _ = printed_face()
    y, x = np.ogrid[-450:450, -450:450]
    if outer < 200:
        image[x*x+y*y > (2*outer)**2] = 236
    if vertical:
        image = np.vstack([image[210:690, 210:690]]*3)
        if arrows:
            for i in range(3):
                cv.line(image, (0, 130+i*480), (240+60*i, 240+i*480), (10, 10, 10), width)
    elif arrows:
        cv.line(image, (0, 270), (450-offset, 450), (15, 15, 15), width)
    return image


def profile_cases():
    # Nominal diameter spans 800 pixels, even on a reduced face.
    for name, face in FACES.items():
        spec = target(name, face.diameters[-1] if face.diameters else 525)
        width = round(800*spec['shaftDiameterMm']/spec['diameterMm'])
        photo = sheet(face.outer, face.vertical, width=width, offset=31)
        expected = (['X' if face.x else '10', '9', '8'] if face.vertical
                    else ['9' if face.inner else '10'])
        yield spec, face, photo, expected


class ProfileTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "Requires Node with TypeScript support")
    def test_application_parity(self):
        script = """
import {TARGET_PROFILES, scorePoint} from './web/src/target.ts';
let checks=[];
for (const p of TARGET_PROFILES) {
  const diameters = [...p.diameters, ...p.archiveDiameters ?? []];
  for (const d of diameters.length ? diameters : [375,1000]) for (const shaft of [1,6.2,20]) {
    const spec = {profileId:p.id, diameterMm:d, shaftDiameterMm:shaft};
    for (const zone of p.zones) for (const step of [-.00001,0,.00001]) {
      const r = zone.outerRadius + shaft/d + step;
      checks.push([spec, !!p.vertical, r*200, scorePoint({x:r,y:0},spec)]);
    }
  }
}
console.log(JSON.stringify(checks));
"""
        data = json.loads(subprocess.check_output(
            ["node", "--input-type=module", "-e", script], cwd=Path(__file__).resolve().parents[3]))
        self.assertEqual({row[0]["profileId"] for row in data}, set(FACES))
        for spec, vertical, radius, expected in data:
            self.assertTrue(valid_target(spec))
            face = FACES[spec['profileId']]
            self.assertEqual(vertical, face.vertical)
            self.assertEqual(hit(radius, face, 200*spec['shaftDiameterMm']/spec['diameterMm']),
                             (expected['points'], expected['code']), (spec, radius))

    def test_realistic_shaft_widths(self):
        for spec, face, image, expected in profile_cases():
            with self.subTest(target=spec['profileId']):
                result = recognize(image, None, shafts_only=True, inspect_shafts=True, target=spec)
                self.assertEqual([p['code'] for p in result['proposals']], expected)
                if face.vertical:
                    self.assertEqual([p['spot'] for p in result['proposals']], [0, 1, 2])

    def test_no_shafts_on_empty_print(self):
        for name, d in [('wa-outdoor-full-v1', 1220), ('wa-outdoor-six-v1', 800),
                        ('wa-indoor-triple-inner-v1', 600)]:
            face = FACES[name]
            result = recognize(sheet(face.outer, face.vertical, arrows=False), None, shafts_only=True,
                               inspect_shafts=True, target=target(name, d))
            self.assertEqual(result['status'], 'check_manually')
            self.assertEqual(result['proposals'], [])

    def test_questions_are_discrete(self):
        mark = grade_contact(dict(xy=[13, 0]), target('wa-indoor-full-x-v1'))
        self.assertTrue(mark['checkX'])
        self.assertEqual(mark['range'], [10, 10])
        mark = grade_contact(dict(xy=[102, 0]), target('wa-indoor-five-inner-v1'))
        self.assertTrue(mark['checkOutside'])
        self.assertEqual(mark['range'], [6, 6])
        self.assertEqual(grade_contact(dict(xy=[18, 0]), target('wa-indoor-inner-v1'))['score'], 9)

    def test_three_local_faces(self):
        photo = sheet(100, vertical=True)
        result = recognize(photo, None, shafts_only=True, target=target('wa-indoor-triple-x-v1'))
        self.assertEqual([(p['spot'], p['code']) for p in result['proposals']], [(0, 'X'), (1, '9'), (2, '8')])
        self.assertEqual(len(result['spotMatrices']), 3)
        self.assertIsNone(register_reduced(photo[:960], 100, True))
        self.assertIsNone(register_reduced(photo, 100))
        self.assertIsNone(register_reduced(np.rot90(photo), 100, True))

    def test_outer_colour_transition(self):
        for outer in (100, 120):
            photo = sheet(outer)
            self.assertIsNotNone(register_reduced(photo, outer))
            self.assertIsNone(register_reduced(photo, 220-outer))
            self.assertIsNone(register_reduced(sheet(200), outer))

    def test_nearest_full_face_does_not_depend_on_which_one_has_arrows(self):
        blank, occupied = sheet(200, arrows=False), sheet(200)
        padding = np.full_like(blank[:, :240], 240)
        for left, right, count in [(blank, occupied, 1), (occupied, blank, 0)]:
            frame = np.hstack((left, right, padding))
            found = recognize(frame, None, shafts_only=True, inspect_shafts=True,
                              target=target('wa-indoor-full-x-v1'))
            h = np.asarray(found['H']).reshape(3, 3)
            self.assertLess(np.linalg.norm((h @ [1350, 450, 1])[:2]), .01)
            self.assertEqual(len(found['proposals']), count)

    def test_nearest_column_keeps_all_three_spots(self):
        column = sheet(100, vertical=True, arrows=False)
        frame = np.hstack((column, column, np.full_like(column[:, :240], 240)))
        strip = register_reduced(frame, 100, True)
        self.assertEqual(len(strip), 3)
        for i, h in enumerate(strip):
            self.assertLess(np.linalg.norm((h @ [720, 240+480*i, 1])[:2]), .01)
        self.assertIsNone(register_reduced(np.hstack((column, column)), 100, True))

    def test_nearest_single_reduced_face(self):
        for rim in (100, 120):
            image = sheet(rim, arrows=False)
            frame = np.hstack((image, image[:, :700]))
            h, = register_reduced(frame, rim)
            self.assertLess(np.linalg.norm((h @ [450, 450, 1])[:2]), .01)

    def test_real_mm_and_spot_identity_even_in_cached_results(self):
        spec = target('wa-indoor-triple-inner-v1', 600)
        shots = [dict(point=dict(x=.1, y=0), spot=0), dict(point=dict(x=.1, y=0))]
        points = diary_points(shots, spec)
        self.assertIsNone(points[1])
        h = np.eye(3).reshape(-1).tolist()
        data = dict(H=h, spotMatrices=[h]*3, proposals=[dict(pt=[.1, 0], spot=1), dict(pt=[.13, 0], spot=0)])
        result = compare_positions(dict(target=spec, diaryPoints=points), data)
        self.assertEqual(result['unmatchedPred'], [0])
        self.assertAlmostEqual(result['meanMM'], 9)
