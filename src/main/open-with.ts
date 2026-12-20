import { spawn } from 'node:child_process';
import path from 'node:path';

/**
 * Windows takes everything after the first space as the path, exactly as written.
 * Quotes would become part of the name, so none are added.
 */
export function openWithArguments(file: string): string[] {
  if (/["\r\n\0]/.test(file) || !path.win32.isAbsolute(file)) throw new Error('Windows can’t open a file with that name.');
  return ['shell32.dll,OpenAs_RunDLL', file];
}

/** Shows the Windows "Open with" window. */
export async function openWith(file: string): Promise<void> {
  const args = openWithArguments(file);
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe');
  await new Promise<void>((resolve, reject) => {
    const child = spawn(exe, args, { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' });
    child.once('error', () => reject(new Error('Windows could not show the “Open with” window.')));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
