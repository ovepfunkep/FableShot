import { isVisionEvent } from './contracts.ts';
import type { VisionProgress } from './contracts.ts';

export type ScanProgress = {
  sequence: number;
  status: 'starting' | 'scanning' | 'unavailable';
  progress: VisionProgress | null;
  ready: boolean;
};

export const initialScanProgress: ScanProgress = { sequence: -1, status: 'starting', progress: null, ready: false };
export const AUTO_FINISH_VISION = false;

export function receiveVisionEvent(previous: ScanProgress, sessionId: string, value: unknown, expected: number): ScanProgress {
  if (!isVisionEvent(value, sessionId) || value.sequence <= previous.sequence || previous.status === 'unavailable') return previous;
  if (value.kind === 'status') return { ...initialScanProgress, sequence: value.sequence, status: value.status };
  if (value.kind === 'aborted') return { ...initialScanProgress, sequence: value.sequence, status: 'unavailable' };
  if (value.kind === 'finish-request') return { ...previous, sequence: value.sequence };
  const eligible = (progress: VisionProgress) => progress.registrationFresh && progress.independentViews >= 2 &&
    progress.conflicts === 0 && progress.stable === expected && progress.proposals === expected;
  const before = previous.progress;
  const ready = eligible(value) && !!before && eligible(before) && value.trackSetId === before.trackSetId &&
    (previous.ready || value.verifiedOnAdditionalView && value.independentViews > before.independentViews);
  return { sequence: value.sequence, status: 'scanning', progress: value, ready };
}

export function shouldFinishScan(progress: ScanProgress, autoFinish = AUTO_FINISH_VISION) {
  return autoFinish && progress.ready;
}
