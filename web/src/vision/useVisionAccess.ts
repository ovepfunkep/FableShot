import { useEffect, useState } from 'react';
import type { VisionAdapter, VisionCapabilities, VisionContext, VisionResult } from './contracts.ts';

const replayEnabled = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visionReplay') === '1';
const cameraBuild = import.meta.env.VITE_FABLESHOT_VISION === '1';
export type VisionAccess = { adapter: VisionAdapter; capabilities: Extract<VisionCapabilities, { available: true }>; preview?: (context: VisionContext) => VisionResult };

export function useVisionAccess() {
  const [access, setAccess] = useState<VisionAccess | null>(null);
  useEffect(() => {
    if (!replayEnabled && !cameraBuild) return;
    let active = true;
    void (async () => {
      const replay = replayEnabled ? await import('./replay.ts') : null;
      const adapter = replay ? replay.createReplayAdapter() : (await import('./native-vision-bridge.ts')).cameraVision;
      const capabilities = await adapter.capabilities();
      if (active && capabilities.available) setAccess({ adapter, capabilities, preview: replay?.replayResult });
    })().catch(() => { if (active) setAccess(null); });
    return () => { active = false; };
  }, []);
  return access;
}
