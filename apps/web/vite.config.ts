import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API_TARGET = process.env.JARVIS_API_URL ?? 'http://127.0.0.1:4310';
const WEB_PORT = Number(process.env.JARVIS_WEB_PORT ?? 5173);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    host: 'localhost',
    port: WEB_PORT,
    strictPort: true,
    proxy: {
      // The API is same-origin from the browser's point of view; no CORS needed.
      // `ws` carries F.R.I.D.A.Y.'s terminal sockets.
      '/api': { target: API_TARGET, ws: true },
    },
  },
  optimizeDeps: {
    // These load their WebAssembly with `new URL('x.wasm', import.meta.url)`, which
    // pre-bundling would break: serve them as they are (Java formatter extension).
    exclude: ['prettier-plugin-java', 'web-tree-sitter'],
  },
  build: {
    sourcemap: true,
    target: 'es2023',
  },
});
