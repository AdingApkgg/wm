import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  /* workspace packages are TS source, so point at them directly instead of pre-bundling */
  resolve: {
    alias: [
      { find: /^@wmai\/gameplay$/, replacement: r('../../packages/gameplay/src/index.ts') },
      { find: /^@wmai\/audio$/, replacement: r('../../packages/audio/src/index.ts') },
      { find: /^@wmai\/chart-engine$/, replacement: r('../../packages/chart-engine/index.ts') },
      { find: /^@wmai\/chart-engine\//, replacement: `${r('../../packages/chart-engine')}/` },
    ],
  },
  server: { port: Number(process.env.PORT) || 3000, host: true },
});
