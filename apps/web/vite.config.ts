// Vite builds the dashboard into apps/server/web-dist, which the server serves (index.html for
// every page route, files under /assets). "npm run dev:web" serves it with hot reload on
// http://127.0.0.1:5173 and forwards /api to a running office (default http://127.0.0.1:4417; set
// DEIR_OFFICE_URL for another one). In local mode open http://127.0.0.1:5173/?token=<the office's token>.
// pwa.ts adds the manifest, the icons and the service worker to the build (not to the dev server).
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { pwa } from './pwa';

const office = process.env.DEIR_OFFICE_URL ?? 'http://127.0.0.1:4417';

export default defineConfig({
  plugins: [react(), tailwindcss(), pwa()],
  base: '/',
  publicDir: false,
  build: {
    outDir: fileURLToPath(new URL('../server/web-dist', import.meta.url)),
    emptyOutDir: true,
    assetsDir: 'assets',
    // Fonts and icons stay files (no data: URLs), so the office's Content-Security-Policy can stay "self".
    assetsInlineLimit: 0,
    sourcemap: false,
    // The 3D office (three.js) is large by nature; split it off in its own chunk when it arrives.
    chunkSizeWarningLimit: 900,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: office,
        changeOrigin: true,
        configure: (proxy) => {
          // The office accepts writes only from its own origin; through this dev proxy the browser's
          // origin is the Vite server, so present the office's own origin instead (dev only).
          proxy.on('proxyReq', (req) => {
            if (req.getHeader('origin')) req.setHeader('origin', office);
          });
        },
      },
    },
  },
});
