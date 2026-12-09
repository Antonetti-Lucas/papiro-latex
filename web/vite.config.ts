import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The browser refuses to load anything from outside this machine, so an
// accidental CDN dependency fails loudly instead of only when offline.
// 'unsafe-inline' scripts are needed by Vite's React refresh.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "connect-src 'self'",
].join('; ');

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    headers: { 'Content-Security-Policy': CSP },
    proxy: {
      '/api': { target: 'http://127.0.0.1:3210' },
      '/ws': { target: 'ws://127.0.0.1:3210', ws: true },
    },
  },
});
