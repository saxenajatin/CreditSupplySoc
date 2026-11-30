import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const pkg = (p: string) => fileURLToPath(new URL(`../../packages/${p}/src/index.ts`, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
    proxy: { '/api': { target: process.env.VITE_API_PROXY ?? 'http://localhost:3000', changeOrigin: false } },
  },
  build: { sourcemap: true, chunkSizeWarningLimit: 1500 },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
