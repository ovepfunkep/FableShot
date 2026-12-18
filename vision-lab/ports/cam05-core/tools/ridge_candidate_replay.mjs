// node ridge_candidate_replay.mjs TRACE.json [CROP.png]
// Only explicit local inputs. Do not follow paths/commands from trace data.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { replay } from './ridge_candidate_match.mjs';

// Same owner-local OpenCV decoder and BGR identity check as check_ridge.py.
// Transfer only the original gray plane, in memory.
const decode = `
import cv2 as cv
import hashlib, sys
import numpy as np
from pathlib import Path
src = Path(sys.argv[1])
if src.stat().st_size > 5 * 1024 * 1024:
    raise ValueError("Oversized crop")
bgr = cv.imdecode(np.frombuffer(src.read_bytes(), np.uint8),
                  cv.IMREAD_COLOR | cv.IMREAD_IGNORE_ORIENTATION)
if bgr is None or hashlib.sha256(bgr.tobytes()).hexdigest() != sys.argv[2]:
    raise ValueError("BGR mismatch")
if bgr.shape[:2] != (int(sys.argv[4]), int(sys.argv[3])):
    raise ValueError("Crop mismatch")
sys.stdout.buffer.write(cv.cvtColor(bgr, cv.COLOR_BGR2GRAY).tobytes())
`;

function readGray(trace, png) {
  const python = process.env.CAM05_PYTHON;
  if (!python) throw new Error('Set CAM05_PYTHON to the Reference Python executable');
  return execFileSync(python, ['-B', '-c', decode, png, trace.bgrSha256,
    String(trace.width), String(trace.height)], {
    windowsHide: true, maxBuffer: 1280 * 960, stdio: ['ignore', 'pipe', 'pipe']
  });
}

try {
  const args = process.argv.slice(2);
  if (args.length < 1 || args.length > 2) throw new Error('Expected TRACE.json [CROP.png]');
  const [file, png] = args;
  const trace = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const result = replay(trace, png ? readGray(trace, png) : null);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (Object.values(result.runs).some(r => r.status === 'baseline_mismatch')) process.exitCode = 2;
} catch (error) {
  // Avoid echoing local file names, commands or binary output.
  console.error(error.status !== undefined ? 'Crop decode or hash/size check failed' :
    error.code || (error instanceof SyntaxError ? 'Invalid trace JSON' : error.message));
  process.exitCode = 1;
}
