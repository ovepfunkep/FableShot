"""Score the nominal 400 mm projection with the selected FableShot face."""
from dataclasses import dataclass
import math

from score import grading_radius


@dataclass(frozen=True)
class Face:
    diameters: tuple
    minimum: int = 1
    inner: bool = False
    x: bool = False
    vertical: bool = False
    archived: tuple = ()

    @property
    def outer(self):
        return (11-self.minimum)*20


# The acceptance test compares every zone, diameter and code to web/src/target.ts.
FACES = {
    'practice-full-10-v1': Face(()),
    'wa-outdoor-full-v1': Face((800, 1220), x=True),
    'wa-indoor-outer-v1': Face((400, 600)),
    'wa-indoor-full-x-v1': Face((400,), x=True),
    'wa-indoor-inner-v1': Face((400, 600), inner=True),
    'wa-outdoor-six-v1': Face((800,), 5, x=True, archived=(400,)),
    'wa-indoor-five-outer-v1': Face((400, 600), 6, archived=(1220,)),
    'wa-indoor-five-inner-v1': Face((400, 600), 6, inner=True),
    'wa-indoor-triple-outer-v1': Face((400, 600), 6, vertical=True),
    'wa-indoor-triple-x-v1': Face((400,), 6, x=True, vertical=True),
    'wa-indoor-triple-inner-v1': Face((400, 600), 6, inner=True, vertical=True),
}


def valid_target(spec):
    if not isinstance(spec, dict) or spec.keys() != {'profileId', 'diameterMm', 'shaftDiameterMm'}:
        return False
    name, diameter, shaft = spec['profileId'], spec['diameterMm'], spec['shaftDiameterMm']
    face = FACES.get(name) if isinstance(name, str) else None
    return (face is not None and type(diameter) is int and 0 < diameter < 2**53 and
            (not face.diameters or diameter in face.diameters + face.archived) and
            type(shaft) in (float, int) and 1 <= shaft <= 20)


def hit(radius, face, shaft_radius):
    """Radius and shaft radius are both in nominal mm, including for reduced faces."""
    edge = max(0., radius-shaft_radius)
    if not math.isfinite(radius):
        raise ValueError('Non-finite contact radius')
    if face.x and edge <= 10+2e-7:
        return 10, 'X'
    for score in range(10, face.minimum-1, -1):
        limit = 10 if face.inner and score == 10 else (11-score)*20
        if edge <= limit+2e-7:
            return score, str(score)
    return 0, 'M'


def grade_contact(point, spec, *, minimum=None):
    """Keep the contact in its original projection. Only change the scoring rule."""
    if not valid_target(spec):
        raise ValueError('Invalid target profile or diameter')
    face = FACES[spec['profileId']]
    radius = grading_radius(point)
    shaft = 200*spec['shaftDiameterMm']/spec['diameterMm']
    tolerance = point.get('uncertaintyMm', 5)
    score, code = hit(radius, face, shaft)
    lo, low_code = hit(radius+tolerance, face, shaft)
    hi, high_code = hit(radius-tolerance, face, shaft)
    result = dict(point, score=score, code=code)
    # A marginal 6 or miss is a discrete choice. Never offer intervening
    # non-existent grades such as 1–5 on a five-ring face.
    floor = max(face.minimum, minimum or 1)
    if floor > 1 and lo < floor <= hi:
        result.update(checkOutside=True, positionUncertain=True)
        if score < floor:
            lo = hi = score
        else:
            lo = floor
    if low_code != high_code and 'X' in (low_code, high_code):
        result['checkX'] = True
    result.update(range=[lo, hi], scoreAmbiguous=lo != hi)
    return result
