export const DEMO_ORIGIN = 'http://fableshot.localhost:5173';

export function isDemoLocation(dev: boolean, mode: string, origin: string): boolean {
  return dev && mode === 'demo' && origin === DEMO_ORIGIN;
}

export const demoMode = !!import.meta.env?.DEV &&
  isDemoLocation(import.meta.env.DEV, import.meta.env.MODE, window.location.origin);
