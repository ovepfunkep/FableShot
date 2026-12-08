import type { VisionCapabilities } from './contracts.ts';

export const CAPACITOR_FILE_PREFIX = '/_capacitor_file_';

export function localFrameUrl(value: string, source: VisionCapabilities, origin: string): string | null {
  if (source.available && source.source === 'replay' && value.startsWith('data:image/svg+xml,')) return value;
  try {
    const url = new URL(value, origin);
    if (source.available && source.source === 'camera') {
      return url.origin === origin && (url.protocol === 'https:' || url.protocol === 'http:') &&
        url.pathname.startsWith(`${CAPACITOR_FILE_PREFIX}/`) && !url.search && !url.hash && !url.username && !url.password
        ? url.href : null;
    }
    return url.origin === origin && (url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'blob:')
      ? url.href : null;
  } catch {
    return null;
  }
}
