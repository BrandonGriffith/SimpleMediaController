// Runs the app from this folder: builds it into out/, then opens Electron.
// The page is loaded from files, not from a local web server: web filters such as
// AdGuard add their own scripts to pages served over http.
import { spawn } from 'node:child_process';
import { buildApp, root } from './build-app.mjs';
import { electronPath } from './electron-path.mjs';

// Checked first, so a missing program file stops everything before the build.
const electron = electronPath();

await buildApp();

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const app = spawn(electron, ['.', ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit' });
app.on('error', (error) => {
  console.error('Could not start Electron:', error.message);
  process.exitCode = 1;
});
app.on('exit', (code) => process.exit(code ?? 0));
