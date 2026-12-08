import type { VisionResult } from '../src/vision/contracts.ts';

export const sampleSession = '47d5219a-67dd-423b-9ba9-a80be1114034';
export const sampleCache = '/data/user/0/app.fableshot.android.webpilot/cache/fableshot-vision';

export function nativeCapture(sessionId = sampleSession): VisionResult {
  return {
    schemaVersion: 1, sessionId,
    observations: [{
      schemaVersion: 1, engineVersion: 'camera-capture-v1', sessionId, frameId: 'capture',
      registrationVersion: 0, timestamp: 120,
      image: { width: 640, height: 480, orientation: 90, crop: { x: 20, y: 30, width: 440, height: 580 }, originalToPaper: null },
      calibration: { quality: 'unregistered', uncertaintyRadius: null }, candidates: [], timingsMs: {},
    }],
    frames: [{ frameId: 'capture', url: `file://${sampleCache}/${sessionId}/capture.jpg` }], tracks: [],
  };
}

export function nativeAxisCapture(sessionId = sampleSession): VisionResult {
  const result = nativeCapture(sessionId);
  const frame = result.observations[0];
  const unknown = { point: null, region: null, uncertaintyRadius: null };
  return { ...result, observations: [{ ...frame, engineVersion: 'wa-frontal-nv21-v1', registrationVersion: 1,
    image: { ...frame.image, originalToPaper: [0,-1,240, 1,0,-320, 0,0,180] },
    calibration: { quality: 'usable', uncertaintyRadius: .03 },
    candidates: [{ ...unknown, id: 'axis-0', axis: [{ x: 320, y: 240 }, { x: 322, y: 280 }],
      edgeSupport: [], ending: 'unknown', occlusion: 'unknown' }] }],
    tracks: [{ ...unknown, id: sessionId + '/axis-0', bestFrameId: 'capture', state: 'provisional',
      observations: [{ frameId: 'capture', candidateId: 'axis-0' }] }] };
}
