"""Explicit opt-in host binding for visibility.cpp."""
import ctypes as ct
from pathlib import Path

import numpy as np


def load(path, *, compact=False):
    from paper import SCALE

    lib = ct.CDLL(str(Path(path).resolve(strict=True)))
    fn = lib.visibility_arcs
    flags = ('C_CONTIGUOUS', 'ALIGNED')
    coords = np.ctypeslib.ndpointer(np.int32, ndim=1, flags=flags)
    fn.argtypes = [np.ctypeslib.ndpointer(np.uint8, ndim=2, flags=flags),
                   ct.c_size_t, ct.c_size_t, coords, coords, ct.c_size_t,
                   np.ctypeslib.ndpointer(np.int32, shape=(4, 64, 2), flags=flags),
                   np.ctypeslib.ndpointer(np.float64, ndim=2, flags=flags)]
    fn.restype = ct.c_int
    # Keep NumPy's rounding of the reference sampling lattice.
    angles = np.arange(64) * (2 * np.pi / 64)
    circle = np.stack((np.cos(angles), np.sin(angles)), axis=1)
    radii = [5, 7, 10, 14] if compact else [7, 10, 14, 19]
    offsets = np.rint(SCALE * np.array(radii)[:, None, None] * circle).astype(np.int32)

    def arc_measure(mask, xs, ys):
        mask, xs, ys = map(np.asarray, (mask, xs, ys))
        if mask.ndim != 2 or mask.dtype.kind not in 'biu' or (
                mask.size and (mask.min() < 0 or mask.max() > 1)):
            raise ValueError('Expected a two-dimensional binary mask')
        if xs.ndim != 1 or xs.shape != ys.shape:
            raise ValueError('Expected matching coordinate vectors')
        out = np.empty((4, xs.size), np.float64)
        if not xs.size:
            return out
        h, w = mask.shape
        for values, size in ((xs, w), (ys, h)):
            if (values.dtype.kind not in 'iu' or values.min() < 0 or
                    values.max() >= size or values.max() > np.iinfo(np.int32).max):
                raise ValueError('Expected in-bounds integer coordinates')
        status = fn(np.require(mask, np.uint8, flags), w, h,
                    np.require(xs, np.int32, flags), np.require(ys, np.int32, flags),
                    xs.size, offsets, out)
        if status:
            raise ValueError(f'Invalid dimensions or sample outside mask ({status})')
        return out

    return arc_measure
