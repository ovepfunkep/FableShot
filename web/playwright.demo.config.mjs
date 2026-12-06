import { defineConfig } from '@playwright/test';

const browser = process.env.FABLE_BROWSER ?? 'chrome';

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/demo.smoke.ts',
  use: {
    baseURL: 'http://fableshot.localhost:5173/',
    ...(browser === 'webkit' ? { browserName: 'webkit' } : { channel: browser }),
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
  webServer: [
    { command: 'npm run dev', port: 5173 },
    { command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5174 --strictPort', url: 'http://localhost:5174/' },
  ],
});
