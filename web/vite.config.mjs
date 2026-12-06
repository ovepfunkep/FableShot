import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const demoOrigin = 'http://fableshot.localhost:5173';
const shortcutHosts = new Set(['localhost:5173', '127.0.0.1:5173']);
const demoPolicy = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "connect-src 'self' ws://fableshot.localhost:5173",
  "worker-src 'self' blob:", "object-src 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

export default defineConfig(({ command, mode }) => ({
  base: './',
  plugins: [react(), ...(command === 'serve' && mode === 'demo' ? [{
    name: 'fableshot-demo-origin',
    configureServer(server) {
      if (server.config.isProduction) throw new Error('The FableShot demo requires Vite development mode.');
      server.middlewares.use((request, response, next) => {
        const address = server.httpServer?.address();
        const correctBind = address && typeof address !== 'string' && address.address === '127.0.0.1' && address.port === 5173;
        if (correctBind && shortcutHosts.has(request.headers.host) && (request.method === 'GET' || request.method === 'HEAD')) {
          response.writeHead(302, { Location: demoOrigin + '/', 'Cache-Control': 'no-store' });
          response.end();
          return;
        }
        if (!correctBind || request.headers.host !== new URL(demoOrigin).host) {
          response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          response.end('Запусти npm run dev:demo и открой ' + demoOrigin + '/');
          return;
        }
        response.setHeader('Content-Security-Policy', demoPolicy);
        next();
      });
    },
  }] : [])],
  ...(mode === 'demo' ? { envDir: false, envPrefix: [] } : {}),
}));
