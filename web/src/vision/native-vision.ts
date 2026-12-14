import { CAPACITOR_FILE_PREFIX, localFrameUrl } from './adapter.ts';
import { isVisionEvent, isVisionResult, supportsScore06Profile, VISION_SCHEMA_VERSION } from './contracts.ts';
import type { Cam05Frame, VisionAdapter, VisionContext, VisionResult } from './contracts.ts';

type Session = { sessionId: string };
type Listener = { remove(): Promise<void> };
export interface NativeVisionBridge {
  capabilities(): Promise<{ schemaVersion: number; available: boolean }>;
  addListener(name: 'visionEvent', callback: (value: unknown) => void): Promise<Listener>;
  start(context: VisionContext): Promise<void>;
  finish(session: Session): Promise<unknown>;
  cancel(session: Session): Promise<void>;
  release(session: Session): Promise<void>;
}

const camera = { available: true, source: 'camera' } as const;
const aborted = () => new Error('Сканирование завершено.');
const hasNativeSchema = (value: unknown): boolean => value !== null && typeof value === 'object' &&
  'schemaVersion' in value && value.schemaVersion === VISION_SCHEMA_VERSION;
type Attempt = {
  id: string;
  controller: AbortController;
  stopped: Promise<never>;
  listener?: Listener;
  start?: Promise<void>;
  finish?: Promise<VisionResult>;
  frozen?: Cam05Frame;
  shaftDiameterMm: number;
  paperProfile: boolean;
  sent: boolean;
  terminal: boolean;
};

export function createNativeVision(bridge: NativeVisionBridge, platform: {
  available(): boolean;
  convertFileSrc(path: string): string;
  origin(): string;
}): VisionAdapter {
  let active: Attempt | undefined;

  function detach(attempt: Attempt) {
    const listener = attempt.listener;
    attempt.listener = undefined;
    if (listener) void listener.remove().catch(() => {});
  }

  async function cancel(sessionId: string) {
    if (active?.id === sessionId) {
      const attempt = active;
      active = undefined;
      attempt.controller.abort(aborted());
      detach(attempt);
      if (!attempt.sent) return;
    }
    if (platform.available()) await bridge.cancel({ sessionId });
  }

  return {
    async capabilities() {
      if (!platform.available()) return { available: false };
      const result = await bridge.capabilities();
      return result?.schemaVersion === VISION_SCHEMA_VERSION && result.available === true ? camera : { available: false };
    },
    async start(context, emit) {
      if (!platform.available()) throw new Error('Камера мишени недоступна.');
      if (active) throw new Error('Сканирование уже открыто.');
      const controller = new AbortController();
      const { signal } = controller;
      const stopped = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      const attempt: Attempt = { id: context.sessionId, controller, stopped, sent: false, terminal: false,
        shaftDiameterMm: context.spec.shaftDiameterMm,
        paperProfile: supportsScore06Profile(context.spec) };
      active = attempt;
      let sequence = -1;
      let requested = false;
      const listenAndStart = async () => {
        const listener = await bridge.addListener('visionEvent', value => {
          if (active !== attempt || !attempt.sent || attempt.terminal || !hasNativeSchema(value) || !isVisionEvent(value, attempt.id) || value.sequence <= sequence) return;
          sequence = value.sequence;
          attempt.terminal = value.kind === 'aborted' || value.kind === 'status' && value.status === 'unavailable';
          if (value.kind === 'finish-request') {
            if (requested) return;
            requested = true;
            attempt.frozen = value.cam05;
          }
          emit(value);
        });
        if (signal.aborted) { await listener.remove(); return; }
        attempt.listener = listener;
        attempt.sent = true;
        await bridge.start(context);
        if (signal.aborted) await bridge.cancel({ sessionId: attempt.id });
      };
      attempt.start = Promise.race([listenAndStart(), stopped]);
      try { await attempt.start; }
      catch (error) {
        if (active === attempt) { active = undefined; detach(attempt); }
        throw error;
      }
    },
    finish(sessionId) {
      const attempt = active;
      if (!attempt || attempt.id !== sessionId || attempt.terminal) return Promise.reject(aborted());
      attempt.finish ??= (async () => {
        try {
          await attempt.start;
          if (active !== attempt || attempt.terminal) throw aborted();
          const value = await Promise.race([bridge.finish({ sessionId }), attempt.stopped]);
          if (active !== attempt || attempt.terminal) throw aborted();
          if (!isVisionResult(value, sessionId)) throw new Error('Несовместимый результат Vision.');
          const observation = value.observations.find(frame => frame.cam05 || frame.score06);
          if (observation?.cam05 && attempt.shaftDiameterMm !== 6) throw new Error('CAM-05 поддерживает только древко 6 мм.');
          if (observation?.score06 && !attempt.paperProfile) throw new Error('Для этой мишени отметь попадания вручную.');
          const frozen = attempt.frozen;
          if (observation?.frameId !== frozen?.frameId || !!observation?.score06 !== !!frozen?.score06 ||
              (observation?.score06 ?? observation?.cam05)?.requestId !== frozen?.requestId ||
              (observation?.score06 ? false : observation?.cam05?.test) !== frozen?.test)
            throw new Error('Результат не соответствует зафиксированному кадру.');
          return { ...value, frames: value.frames.map(frame => ({ ...frame,
            url: convertNativeFrame(frame.url, sessionId, !!frozen, platform),
          })) };
        } finally {
          if (active === attempt) { active = undefined; detach(attempt); }
        }
      })();
      return attempt.finish;
    },
    cancel,
    async release(sessionId) {
      if (active?.id === sessionId) await cancel(sessionId);
      if (platform.available()) await bridge.release({ sessionId });
    },
  };
}

function convertNativeFrame(value: string, sessionId: string, cam05: boolean, platform: {
  convertFileSrc(path: string): string;
  origin(): string;
}) {
  const path = value.startsWith('file:///') ? value.slice('file://'.length) : '';
  const segments = path.split('/').slice(1);
  if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(sessionId) && segments.every(segment => /^[A-Za-z0-9._-]+$/.test(segment) &&
      segment !== '.' && segment !== '..') && path.endsWith(`/cache/fableshot-vision/${sessionId}/capture.${cam05 ? 'png' : 'jpg'}`)) {
    const url = localFrameUrl(platform.convertFileSrc(value), camera, platform.origin());
    if (url && new URL(url).pathname === `${CAPACITOR_FILE_PREFIX}${path}`) return url;
  }
  throw new Error('Кадр проверки недоступен локально.');
}
