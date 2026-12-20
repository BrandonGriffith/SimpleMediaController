// Runs the app from this folder: builds it into out/, then opens Electron.
// The page is loaded from files, not from a local web server: web filters such as
// AdGuard add their own scripts to pages served over http.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { electronPath } from './electron-path.mjs';

// Checked first, so a missing program file stops everything before the build.
const electron = electronPath();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

await Promise.all([
  buildForElectron('src/main/main.ts', 'main.mjs', 'es'),
  // A sandboxed preload script has to be CommonJS.
  buildForElectron('src/main/preload.ts', 'preload.cjs', 'cjs'),
  build({ configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn' }),
]);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const app = spawn(electron, ['.', ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit' });
app.on('error', (error) => {
  console.error('Could not start Electron:', error.message);
  process.exitCode = 1;
});
app.on('exit', (code) => process.exit(code ?? 0));
