import ctypes as c
import json
from pathlib import Path
import struct
import subprocess
import sys

root = Path(sys.argv[1])
executable = root / "cam05_replay.exe"

def array(kind, data):
    return (kind * len(data))(*data)

def function(library, name, result, *args):
    wrapper = getattr(c.CDLL(str(root / library)), name)
    wrapper.argtypes = args
    wrapper.restype = result
    return wrapper

def compare(stage, actual, expected, field, kind):
    if actual == expected:
        return
    size = struct.calcsize(kind)
    if len(actual) != len(expected):
        raise AssertionError(f"{stage}.{field}: native bytes {len(actual)} != reference {len(expected)}")
    for pos in range(0, len(expected), size):
        if actual[pos:pos+size] != expected[pos:pos+size]:
            raise AssertionError(f"{stage}.{field}[{pos // size}]: {struct.unpack_from(kind, actual, pos)} != {struct.unpack_from(kind, expected, pos)}")

def run(name, payload):
    packet = root / (name + ".in")
    output = root / (name + ".out")
    packet.write_bytes(payload)
    subprocess.run([executable, "kernel", name, packet, output], check=True)
    return output.read_bytes()

I, F, D, P = c.c_int32, c.c_float, c.c_double, c.POINTER
rows, width, first, count = 1102, 9, 3, 3
radii = array(I, [3, 2, 1])
lab = array(F, [float((k * 73 + k // 17) % 253) / 3.0 for k in range(rows * width * 3)])
strength, chosen = (F * (rows * count))(), (F * (rows * count))()
strip = function("strips.dll", "strip", None, P(F), I, I, I, I, P(I), I, P(F), P(F))
strip(lab, rows, width, first, count, radii, len(radii), strength, chosen)
actual = run("strip", struct.pack("<5i", rows, width, first, count, len(radii)) + bytes(lab) + bytes(radii))
compare("strip", actual[:len(bytes(strength))], bytes(strength), "strength", "<f")
compare("strip", actual[len(bytes(strength)):], bytes(chosen), "chosen", "<f")
print("strip against untouched Reference C: strength and chosen bitwise equal")

width, height = 100, 40
count = width * height
gray = array(F, [240] * count)
dark = array(F, [0] * count)
rings = array(D, [.5] * count)
fg = array(D, [0.] * count)
for x in range(22, width):
    k = 15 * width + x
    gray[k], dark[k], fg[k] = 60, 180, 180
xy = array(D, [coord for x in range(2, 98) for coord in (x, 15)])
length = len(xy) // 2
params = [22., 15., 1., 0., 3., 100., 0., 15.]
scratch, hits, merits = (D * (4 * length))(), (I * length)(), (D * length)()
track = function("track_kernel.dll", "track", I, P(F), P(D), P(D), P(D), I, I, I,
                 *([D] * 8), P(D), P(I), P(D))
n = track(gray, rings, fg, xy, length, width, height, *params, scratch, hits, merits)
actual = run("track", struct.pack("<3i", width, height, length) + bytes(gray) + bytes(rings)
             + bytes(fg) + bytes(xy) + struct.pack("<8d", *params))
compare("track", actual[:4], struct.pack("<i", n), "return", "<i")
compare("track", actual[4:4+4*n], struct.pack("<" + "i"*n, *hits[:n]), "indices", "<i")
compare("track", actual[4+4*n:], struct.pack("<" + "d"*n, *merits[:n]), "merits", "<d")
print("track against untouched Reference C: return, indices and merits bitwise equal")

points = array(I, [coord for y in range(10, 25) for x in range(width) for coord in (x, y)])
length = len(points) // 2
values = (F * length)()
caps = function("contact_kernel.dll", "caps", None, P(F), P(F), I, I, P(I), I, D, D, D, P(F))
caps(gray, dark, width, height, points, length, 1., 0., .5, values)
actual = run("caps", struct.pack("<3i", width, height, length) + bytes(gray) + bytes(dark)
             + bytes(points) + struct.pack("<3d", 1., 0., .5))
compare("caps", actual, bytes(values), "scores", "<f")
print("caps against untouched Reference C: scores bitwise equal")

# A short, flat seven-row band produces a plateau at the saturated merit.
# Keep the actual C scores (including rejected pixels) for the ordering test.
for y in range(10, 17):
    for x in range(22, width):
        gray[y * width + x], dark[y * width + x] = 60, 180
caps(gray, dark, width, height, points, length, 1., 0., 7.5, values)
actual = run("caps", struct.pack("<3i", width, height, length) + bytes(gray) + bytes(dark)
             + bytes(points) + struct.pack("<3d", 1., 0., 7.5))
compare("caps.band", actual, bytes(values), "scores", "<f")
band = list(values)
assert sum(value >= 0 for value in band) == 126

for stride in (96, 125):
    source = root / ("frame-" + str(stride) + ".raw")
    source.write_bytes(bytes((32 - 1) * stride + 96))
    actual = subprocess.check_output([executable, "frame", "32", "32", str(stride), source])
    reply = json.loads(actual)
    assert reply["status"] == "internal_error" and reply["reason"] == "checkpoint_opencv_disabled"
    assert reply["candidates"] == [] and reply["image"] == {"width": 32, "height": 32}
    assert reply["timingsMs"]["total"] >= 0
print("raw host replay: packed and strided ABI reply verified")

def cap_order(scores):
    payload = struct.pack("<i", len(scores)) + bytes(array(F, scores))
    return run("cap-order", payload)


cap_cases = (
    ("empty", []),
    ("filtered", [-1, 80, -1, 75]),
    ("distinct", list(reversed(range(64)))),
    ("alternating", [80, 120] * 10),
    ("cutoff", [-1, 120, 80, 120] * 17),
    ("band", band),
)
for n in (15, 16, 17, 31, 32, 33, 63, 64, 65, 127, 128, 129, 255, 256):
    cap_cases += ((f"flat-{n}", [170.25] * n),
                  (f"mixed-{n}", [v for i in range(n) for v in (-1, (i * 13 + i // 7) % 5)]))

for label, scores in cap_cases + (("large", [80, 120] * 144),):
    selected = cap_order(scores)
    indices = [i for i, in struct.iter_unpack("<i", selected)]
    valid = [i for i, value in enumerate(scores) if value >= 0]
    assert len(set(indices)) == len(indices) and set(indices) <= set(valid), label
    assert [scores[i] for i in indices] == sorted(scores[i] for i in valid)[-16:], label
    if len(valid) > 256:
        assert indices == sorted(valid, key=scores.__getitem__)[-16:], label
print("inspect: cap eligibility, cardinality, merits and large-packet fallback verified")

if "--cap-order" in sys.argv[2:] or "--probe-order" in sys.argv[2:]:
    import numpy as np

    if "--cap-order" in sys.argv[2:] and np.__version__ != "2.2.6":
        raise SystemExit(f"Reference cap-order check requires NumPy 2.2.6; found {np.__version__}")
    features = np._core._multiarray_umath.__cpu_features__
    print(f"inspect cap order with NumPy {np.__version__}, "
          f"enabled: {[k for k in ('AVX2', 'FMA3', 'AVX512F') if features.get(k)]}", flush=True)
    failures = []
    for label, scores in cap_cases:
        values = np.asarray(scores, dtype=np.float32)
        valid = np.flatnonzero(values >= 0)
        expected = valid[np.argsort(values[valid])[-16:]].astype("<i4")
        if label in ("alternating", "cutoff"):
            partition = valid[np.argpartition(values[valid], -16)[-16:]]
            print(f"{label} argsort={expected.tolist()} argpartition={partition.tolist()}")
        if label == "band":
            old = valid[np.argsort(values[valid], kind="stable")[-16:]]
            for name, order in (("argsort", expected), ("index", old)):
                winner = order[np.argmax(values[order])]
                print(f"caps.band {name}: top16[0]={order[0]}, first maximum at "
                      f"{points[2*winner:2*winner+2]}, merit={values[winner]}")
        try:
            compare(f"inspect.{label}", cap_order(scores), expected.tobytes(), "top16", "<i")
        except AssertionError as error:
            failures.append(str(error))
        else:
            print(f"inspect.{label}: {len(expected)} indices match")
    if "--probe-order" in sys.argv[2:]:
        # Deliberately outside the proposed network contract. Full contacts
        # replay still checks every packet regardless of eligible count.
        values = np.arange(257, dtype=np.float32) % 2
        expected = np.argsort(values)[-16:]
        actual = np.frombuffer(cap_order(values), "<i4")
        print(f"inspect.large-257: outside network, ordered match={np.array_equal(actual, expected)}, "
              f"overlap={len(set(actual) & set(expected))}/16")
    if failures:
        raise SystemExit("\n".join(failures))
