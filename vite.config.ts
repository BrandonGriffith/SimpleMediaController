import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Builds the window's page. scripts/start.mjs builds the rest and runs this.
export default defineConfig({
  root: 'src/renderer',
  plugins: [react()],
  build: { outDir: '../../out/page', emptyOutDir: true, target: 'chrome150', modulePreload: { polyfill: false } },
  test: {
    root: '.',
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // GitHub's shared computers sometimes pause for several seconds. A test that hangs still fails.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
