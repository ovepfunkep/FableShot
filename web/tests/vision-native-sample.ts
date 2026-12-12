import type { Candidate, VisionResult } from '../src/vision/contracts.ts';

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

export function cam05Capture(sessionId = sampleSession, requestId = '9007199254740993', empty = false): VisionResult {
  const { observations: [frame] } = nativeAxisCapture(sessionId);
  const frameId = `capture-${requestId}`;
  const visible = { x: 320.5, y: 239.5 };
  const axis = [{ x: 290.5, y: 320.5 }, visible] as const;
  const crossingRegion = [{ x: 340, y: 290 }, { x: 345, y: 290 }, { x: 345, y: 295 }];
  const candidates: Candidate[] = empty ? [] : [
    { id: 'visible', axis, edgeSupport: [], point: { x: 0, y: 0 }, region: null, uncertaintyRadius: .02,
      ending: 'visible-contact', occlusion: 'clear',
      cam05: { state: 'visible', contact: visible, region: null, scoreRange: [10, 10], scoreBasis: null } },
    { id: 'crossing', axis: [{ x: 400, y: 340 }, crossingRegion[0]], edgeSupport: [], point: null, region: null,
      uncertaintyRadius: null, ending: 'interrupted', occlusion: 'occluded',
      cam05: { state: 'crossing', contact: null, region: crossingRegion, scoreRange: [8, 9], scoreBasis: 'occlusion_location' } },
    { id: 'bundle', axis: [{ x: 250, y: 400 }, { x: 330, y: 280 }], edgeSupport: [], point: null, region: null,
      uncertaintyRadius: null, ending: 'unknown', occlusion: 'unknown',
      cam05: { state: 'bundle', contact: null, region: null, scoreRange: null, scoreBasis: null } },
  ];
  return {
    schemaVersion: 1, sessionId,
    observations: [{ ...frame, frameId, engineVersion: 'cam05-test-only/1.0.0', candidates,
      image: { ...frame.image, originalToPaper: [0,-1,239.5, 1,0,-320.5, 0,0,180] },
      cam05: { requestId, test: true, scoringEligible: true,
        unassigned: empty ? [] : [{ id: 'unassigned', point: { x: 350.5, y: 170.5 }, scoreRange: [8, 9] }] } }],
    frames: [{ frameId, url: `file://${sampleCache}/${sessionId}/capture.png` }],
    tracks: candidates.map(({ id, point, region, uncertaintyRadius }) => ({
      id: `${sessionId}/${frameId}/${id}`, bestFrameId: frameId, state: 'provisional', point, region, uncertaintyRadius,
      observations: [{ frameId, candidateId: id }],
    })),
  };
}
