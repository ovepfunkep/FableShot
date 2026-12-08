import { Capacitor, registerPlugin } from '@capacitor/core';
import { createNativeVision } from './native-vision.ts';
import type { NativeVisionBridge } from './native-vision.ts';

const name = 'FableShotVision';
const bridge = registerPlugin<NativeVisionBridge>(name);
export const cameraVision = createNativeVision(bridge, {
  available: () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable(name),
  convertFileSrc: path => Capacitor.convertFileSrc(path),
  origin: () => window.location.origin,
});
