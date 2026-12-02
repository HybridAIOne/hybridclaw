import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: '/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1000,
    // The console CSP has no font-src, so a font inlined as a data: URL is blocked.
    assetsInlineLimit: (filePath) =>
      /\.(woff2?|ttf|otf)$/.test(filePath) ? false : undefined,
  },
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 4173,
    proxy: {
      // ws:true lets the voice and admin-terminal websockets reach the
      // gateway from the standalone Vite dev server.
      '/api': { target: 'http://127.0.0.1:9090', ws: true },
      '/health': 'http://127.0.0.1:9090',
    },
  },
});
