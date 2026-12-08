import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

const apiPort = Number(process.env.ACEDECK_PORT) || 3069;

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: '@',
        replacement: fileURLToPath(new URL('./src', import.meta.url)),
      },
      // Redirect server/fetch-polyfill.mjs (Node-only) to CapacitorHttp adapter in frontend/Android bundle
      {
        find: /^\.\/fetch-polyfill\.mjs$/,
        replacement: fileURLToPath(new URL('./src/native/nativeFetch.ts', import.meta.url)),
      },
    ],
  },
  server: {
    proxy: {
      '/api': `http://127.0.0.1:${apiPort}`,
    },
  },
});
