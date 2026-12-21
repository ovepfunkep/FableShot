import { useEffect, useRef, useState } from 'react';
import { localFrameUrl } from './adapter.ts';
import { beginDiagnosticCapture, collectVisionDiagnostics } from './diagnostics.ts';
import { isVisionResult, VISION_SCHEMA_VERSION } from './contracts.ts';
import type { Cam05Frame, VisionAbortReason, VisionResult } from './contracts.ts';
import type { VisionSnapshot } from './commit.ts';
import { initialScanProgress, receiveVisionEvent, shouldFinishScan } from './scan.ts';
import type { ScanProgress } from './scan.ts';
import type { VisionAccess } from './useVisionAccess.ts';

type Attempt = {
  id: string;
  start: Promise<void>;
  started: boolean;
  expectedCount: number;
  paper?: boolean;
  result?: Promise<VisionResult>;
  phase: 'scanning' | 'finishing' | 'review';
  progress: ScanProgress;
};

const cameraErrors: Record<VisionAbortReason, string> = {
  closed: '',
  'permission-denied': 'Нет разрешения на камеру. Можно продолжить вручную.',
  background: 'Сканирование приостановлено. Можно продолжить вручную.',
  'camera-unavailable': 'Камера мишени недоступна. Можно продолжить вручную.',
  'camera-error': 'Не удалось получить кадр. Можно продолжить вручную.',
  'analysis-error': 'Не удалось распознать стрелы. Пересними кадр или продолжи вручную.',
  'analysis-cancelled': 'Распознавание отменено.',
};

export const NATIVE_REVIEW_SESSIONS = 2;

export function useVisionScan(access: VisionAccess, snapshot: VisionSnapshot,
  onResult: (result: VisionResult, sessionId: string) => void, restoreReview = false) {
  const { adapter, capabilities } = access;
  const [expected, setExpected] = useState(snapshot.expectedCount);
  const [progress, setProgress] = useState(initialScanProgress);
  const [phase, setPhase] = useState<'scanning' | 'finishing' | 'review' | 'failed'>(restoreReview ? 'review' : 'scanning');
  const [error, setError] = useState('');
  const [closed, setClosed] = useState(false);
  const [frozen, setFrozen] = useState<Cam05Frame>();
  const current = useRef<Attempt | null>(null);
  const retained = useRef(new Set<string>());
  const captures = useRef(new Map<string, Promise<void>>());
  const resultHandler = useRef(onResult);
  useEffect(() => { resultHandler.current = onResult; }, [onResult]);

  function release(sessionId: string) {
    // Keep the native raster alive until its opted-in diagnostic copy settles.
    const pending = captures.current.get(sessionId);
    const dispose = () => adapter.release(sessionId).catch(() => {});
    if (pending) void pending.then(dispose, dispose); else void dispose();
  }

  function stop() {
    const attempt = current.current;
    current.current = null;
    if (!attempt || !attempt.started || attempt.phase === 'review') return;
    // Cancel even while start is pending. A late start must clean up again once it settles.
    void adapter.cancel(attempt.id).catch(() => {});
    void Promise.allSettled([attempt.start, attempt.result]).then(() => adapter.cancel(attempt.id))
      .catch(() => {}).finally(() => release(attempt.id));
  }

  function fail(attempt: Attempt, message: string) {
    if (current.current !== attempt) return;
    stop();
    setError(message);
    setPhase('failed');
  }

  async function finish(attempt = current.current) {
    if (!attempt || current.current !== attempt || attempt.phase !== 'scanning') return;
    attempt.phase = 'finishing';
    setPhase('finishing');
    try {
      await attempt.start;
      if (current.current !== attempt) return;
      attempt.result = adapter.finish(attempt.id);
      const result = await attempt.result;
      if (current.current !== attempt) return;
      if (!isVisionResult(result, attempt.id)) throw new Error('Несовместимый результат Vision.');
      const frames = result.frames.map(frame => {
        const url = localFrameUrl(frame.url, capabilities, window.location.origin);
        if (!url) throw new Error('Кадр проверки недоступен локально.');
        return { ...frame, url };
      });
      if (capabilities.source === 'camera' && !result.observations.some(observation => observation.cam05?.test)) {
        const pending = collectVisionDiagnostics(snapshot, { ...result, frames }, attempt.expectedCount);
        captures.current.set(attempt.id, pending);
        void pending.then(() => captures.current.delete(attempt.id), () => captures.current.delete(attempt.id));
      }
      if (current.current !== attempt) return;
      attempt.phase = 'review';
      retained.current.add(attempt.id);
      if (capabilities.source === 'camera' && retained.current.size > NATIVE_REVIEW_SESSIONS) {
        const oldest = retained.current.values().next().value!;
        retained.current.delete(oldest);
        release(oldest);
      }
      resultHandler.current({ ...result, frames }, attempt.id);
      setPhase('review');
    } catch (cause) {
      fail(attempt, cause instanceof Error ? cause.message : 'Не удалось открыть кадры проверки.');
    }
  }

  function begin(count: number, previousSessionId?: string) {
    stop();
    setError('');
    setClosed(false);
    setFrozen(undefined);
    setExpected(count);
    setPhase('scanning');
    setProgress(initialScanProgress);
    const id = crypto.randomUUID();
    const attempt: Attempt = { id, start: Promise.resolve(), started: false, expectedCount: count, progress: initialScanProgress, phase: 'scanning' };
    current.current = attempt;
    attempt.start = Promise.resolve().then(() => {
      if (current.current !== attempt) return;
      attempt.started = true;
      if (capabilities.source === 'camera') beginDiagnosticCapture(snapshot);
      return adapter.start({ schemaVersion: VISION_SCHEMA_VERSION, sessionId: id, spec: snapshot.spec,
        expectedCount: count, capacity: snapshot.capacity, numberedCount: snapshot.numberedCount, previousSessionId }, event => {
        if (current.current !== attempt || attempt.phase === 'review' ||
            attempt.phase === 'finishing' && event.kind !== 'aborted' && event.kind !== 'finish-request') return;
        const progress = receiveVisionEvent(attempt.progress, id, event, count);
        if (progress === attempt.progress) return;
        attempt.progress = progress;
        setProgress(progress);
        if (event.kind === 'aborted') {
          setClosed(event.reason === 'closed');
          fail(attempt, event.reason === 'analysis-error' && attempt.paper
            ? 'Не удалось обработать кадр. Пересними его или продолжи вручную.' : cameraErrors[event.reason]);
        } else if (event.kind === 'finish-request') {
          attempt.paper = event.cam05?.score06;
          setFrozen(event.cam05);
          void finish(attempt);
        }
        else if (progress.status === 'unavailable') fail(attempt, cameraErrors['camera-unavailable']);
        else if (shouldFinishScan(progress)) void finish(attempt);
      });
    });
    void attempt.start.catch(cause => fail(attempt, cause instanceof Error ? cause.message : 'Не удалось начать сканирование.'));
  }

  useEffect(() => {
    if (!restoreReview) begin(snapshot.expectedCount);
    return () => {
      stop();
      retained.current.forEach(release);
      retained.current.clear();
    };
  }, [adapter, snapshot, restoreReview]);

  return { phase, progress, expected, error, closed, frozen, begin, finish: () => finish() };
}
