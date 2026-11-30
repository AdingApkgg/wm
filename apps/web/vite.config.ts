import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/* The workspace packages are TS source, so they are aliased straight to their entry points. Tests
   import them through these aliases rather than an absolute `/@fs/...` path, which would only
   resolve on the machine the repo was cloned to. */
const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const apiProxy = { '/api': { target: process.env.WMAI_API_ORIGIN || 'http://127.0.0.1:3102' } };

export default defineConfig({
  plugins: [react()],
  /* workspace packages are TS source, so point at them directly instead of pre-bundling */
  resolve: {
    alias: [
      { find: /^@wmai\/gameplay$/, replacement: r('../../packages/gameplay/src/index.ts') },
      { find: /^@wmai\/audio$/, replacement: r('../../packages/audio/src/index.ts') },
      { find: /^@wmai\/chart-engine$/, replacement: r('../../packages/chart-engine/index.ts') },
      { find: /^@wmai\/chart-engine\//, replacement: `${r('../../packages/chart-engine')}/` },
    ],
  },
  server: {
    port: Number(process.env.PORT) || 3000,
    host: true,
    proxy: apiProxy,
    /* tunneled origins (cloudflared) are not localhost, so vite has to be told they are ours;
       leading dot = any subdomain, and preview needs its own copy (astro server.allowedHosts spec) */
    allowedHosts: ['.trycloudflare.com', '.saop.cc', 'localhost'],
  },
  preview: {
    proxy: apiProxy,
    allowedHosts: ['.trycloudflare.com', '.saop.cc', 'localhost'],
  },
});
