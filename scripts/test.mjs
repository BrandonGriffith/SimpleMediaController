// Runs the tests inside Electron, because the database is the one built into Electron.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { electronPath } from './electron-path.mjs';

const root = path.resolve(import.meta.dirname, '..');
const vitest = path.join(root, 'node_modules/vitest/vitest.mjs');
const tests = spawn(electronPath(), [vitest, 'run', ...process.argv.slice(2)], {
  cwd: root,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: 'inherit',
});
tests.on('error', (error) => {
  console.error('Could not start the tests:', error.message);
  process.exitCode = 1;
});
tests.on('exit', (code) => process.exit(code ?? 1));
