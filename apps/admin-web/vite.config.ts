import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const pkg = (p: string) => fileURLToPath(new URL(`../../packages/${p}/src/index.ts`, import.meta.url));

// The API port comes from the root .env (PORT), so the proxy follows whatever port the API listens on.
const rootEnv = loadEnv('', fileURLToPath(new URL('../..', import.meta.url)), '');
const apiTarget = process.env.VITE_API_PROXY ?? rootEnv.VITE_API_PROXY ?? `http://localhost:${rootEnv.PORT || 3000}`;

/**
 * Development only. The session lives in module-level singletons (the zustand stores and the API client's access
 * token). After one of them changes, files transformed later import it as `auth.ts?t=…` while files cached earlier
 * still import plain `auth.ts`: the browser then runs two copies, and part of the app reads a signed-out copy (empty
 * menu, sign-out or sign-in doing nothing). Drop every cached transform so all importers agree, and reload the page.
 */
const reloadOnSessionModules: Plugin = {
  name: 'cssl-reload-on-session-modules',
  apply: 'serve',
  handleHotUpdate({ file, server }) {
    if (/\/src\/(stores\/[^/]+|lib\/api)\.ts$/.test(file.replace(/\\/g, '/'))) {
      server.moduleGraph.invalidateAll();
      server.ws.send({ type: 'full-reload' });
      return [];
    }
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), reloadOnSessionModules],
  resolve: {
    alias: {
      '@cssl/i18n': pkg('i18n'),
      '@cssl/shared-types': pkg('shared-types'),
      '@cssl/shared-validation': pkg('shared-validation'),
    },
  },
  server: {
    port: 5173,
    // Same-origin API in development so the httpOnly refresh cookie works (SameSite=Strict).
    proxy: { '/api': { target: apiTarget, changeOrigin: false } },
  },
  build: { sourcemap: true, chunkSizeWarningLimit: 1500 },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
