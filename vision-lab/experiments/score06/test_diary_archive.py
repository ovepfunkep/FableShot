import json
from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

import cv2 as cv
import numpy as np

from diary_archive import load_cases


_PNG = cv.imencode('.png', np.full((32, 48, 3), (10, 20, 30), np.uint8))[1].tobytes()


def _attempt(number, failed=False):
    session = f's{number}'
    frame = f'capture-{number}'
    result = dict(status='registration_failed' if failed else 'ok',
                  proposals=[] if failed else [dict(x=.1, y=-.2)],
                  pending=[] if failed else [dict(x=0, y=0)])
    observation = dict(schemaVersion=1, engineVersion='score06-paper/1', score06=result,
                       sessionId=session, frameId=frame, image=dict(crop=dict(width=48, height=32)))
    return dict(sessionId=session, expectedCount=2, missingFrames=0, observations=[observation],
                frames=[dict(frameId=frame, pngBytes=len(_PNG))])


def _case(case_id):
    target = dict(profileId='wa-indoor-outer-v1', diameterMm=400, shaftDiameterMm=6)
    diary = dict(source='diary', status='recorded', target=target, count=3, total=16,
                 shots=[dict(points=n, point=None) for n in (8, 8, 0)])
    return dict(id=case_id, target=target, actualSeries=diary, reviewStatus='abandoned',
                attempts=[_attempt(4, failed=True), _attempt(1)])


class DiaryArchiveTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)

    def write(self, case, part=1, parts=1, png=_PNG):
        path = self.directory / f'{part}.zip'
        folder = 'cases/' + case['id']
        manifest = dict(schemaVersion=1, product='FableShot Vision', part=part, parts=parts, cases=[case['id']])
        with ZipFile(path, 'w') as archive:
            archive.writestr('manifest.json', json.dumps(manifest))
            archive.writestr(folder + '/case.json', json.dumps(case))
            for attempt in case['attempts']:
                frame = attempt['frames'][0]['frameId']
                archive.writestr(f"{folder}/{attempt['sessionId']}/{frame}.png", png)
        return path

    def test_scores_and_retries_preserved_without_pending_or_automatic_truncation(self):
        case, = load_cases(self.write(_case('a')))
        self.assertEqual(case['scores'], [8, 8, 0])
        self.assertEqual(case['reviewStatus'], 'abandoned')
        first, last = case['frames']
        self.assertEqual((first['id'], first['status'], first['proposals']), ('capture-4', 'registration_failed', []))
        self.assertEqual((last['id'], last['expectedCount']), ('capture-1', 2))
        self.assertEqual(last['proposals'], [dict(x=.1, y=-.2)])
        self.assertEqual(last['image'][0, 0].tolist(), [10, 20, 30])

    def test_parts_are_complete_unique_and_ordered(self):
        first = self.write(_case('a'), 1, 2)
        case = _case('b')
        case['reviewStatus'] = 'committed'
        last = self.write(case, 2, 2)
        self.assertEqual([x['reviewStatus'] for x in load_cases([last, first])], ['abandoned', 'committed'])
        with self.assertRaises(ValueError):
            load_cases([first])
        with self.assertRaises(ValueError):
            load_cases([last, last])
        with self.assertRaises(ValueError):
            load_cases([first, self.write(_case('a'), 2, 2)])

    def test_corruption_does_not_silently_change_the_evaluation_set(self):
        for update in (dict(total=18), dict(status='empty'), dict(target={}), dict(count=1)):
            case = _case('a')
            case['actualSeries'].update(update)
            with self.assertRaises(ValueError):
                load_cases(self.write(case))
        with self.assertRaises(ValueError):
            load_cases(self.write(_case('a'), png=bytes(len(_PNG))))
        case = _case('a')
        case['attempts'][0]['observations'][0]['image']['crop']['height'] += 1
        with self.assertRaises(ValueError):
            load_cases(self.write(case))
