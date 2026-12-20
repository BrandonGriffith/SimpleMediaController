// Finds Electron's program file without ever downloading it. Importing the "electron"
// package downloads a missing file by itself, skipping the checks described in PLAN.md.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** The program file in an installed "electron" package. Throws if it is missing or another version. */
export function findElectron(folder) {
  const read = (file) => {
    try {
      return readFileSync(path.join(folder, file), 'utf8').trim();
    } catch {
      return '';
    }
  };
  const wanted = read('package.json') && JSON.parse(read('package.json')).version;
  if (!wanted) throw new Error("The app's packages aren't installed. See README.md.");
  const program = path.join(folder, 'dist', read('path.txt') || 'electron.exe');
  const found = read('dist/version').replace(/^v/, '');
  if (!existsSync(program) || !found) {
    throw new Error(`Electron's program file is missing. It isn't downloaded automatically: see README.md for how to get version ${wanted} safely.`);
  }
  if (found !== wanted) {
    throw new Error(`Electron's program file is version ${found}, but the app needs ${wanted}. See README.md.`);
  }
  return program;
}

/** Same, for this project. Stops with a plain message instead of an error trace. */
export function electronPath() {
  try {
    return findElectron(path.resolve(import.meta.dirname, '../node_modules/electron'));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
