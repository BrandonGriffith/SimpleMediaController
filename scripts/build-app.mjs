// Builds the app into out/: the main process, the preload script and the window's page.
// Used by start.mjs to run it and by dist.mjs to package it.
import path from 'node:path';
import { build } from 'vite';

export const root = path.resolve(import.meta.dirname, '..');

function buildForElectron(entry, fileName, format) {
  return build({
    configFile: false,
    root,
    logLevel: 'warn',
    build: {
      ssr: entry,
      outDir: 'out/main',
      emptyOutDir: false,
      target: 'node24',
      rolldownOptions: { external: ['electron'], output: { format, entryFileNames: fileName } },
    },
  });
}

export async function buildApp() {
  await Promise.all([
    buildForElectron('src/main/main.ts', 'main.mjs', 'es'),
    // A sandboxed preload script has to be CommonJS.
    buildForElectron('src/main/preload.ts', 'preload.cjs', 'cjs'),
    build({ configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn' }),
  ]);
}
