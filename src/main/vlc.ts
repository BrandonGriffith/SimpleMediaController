import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Addresses are written as file:// links, so any character in a name survives. */
export function buildPlaylist(paths: string[]): string {
  const lines = paths.flatMap((file) => [
    `#EXTINF:-1,${path.basename(file, path.extname(file)).replace(/[\r\n]+/g, ' ')}`,
    pathToFileURL(file).href,
  ]);
  return ['#EXTM3U', ...lines, ''].join('\n');
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(() => true, () => false);
}

export async function findVlc(): Promise<string | null> {
  const folders: string[] = [];
  for (const key of ['HKLM\\SOFTWARE\\VideoLAN\\VLC', 'HKLM\\SOFTWARE\\WOW6432Node\\VideoLAN\\VLC']) {
    try {
      const { stdout } = await run('reg.exe', ['query', key, '/v', 'InstallDir'], { windowsHide: true });
      const found = /InstallDir\s+REG_SZ\s+(.+)/.exec(stdout)?.[1]?.trim();
      if (found) folders.push(found);
    } catch {
      // Not registered there; try the next place.
    }
  }
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (base) folders.push(path.join(base, 'VideoLAN', 'VLC'));
  }
  for (const folder of folders) {
    const exe = path.join(folder, 'vlc.exe');
    if (await exists(exe)) return exe;
  }
  return null;
}

/**
 * VLC remembers "repeat one" and shuffle, and either would break a playlist's order.
 * These apply to this VLC window only. It has to be a separate window, because one that
 * is already open would ignore them.
 */
const VLC_OPTIONS = ['--no-one-instance', '--no-repeat', '--no-loop', '--no-random'];

let playlistWindow: ChildProcess | null = null;

export async function playInVlc(vlc: string, paths: string[]): Promise<void> {
  const folder = path.join(os.tmpdir(), 'SimpleMediaController');
  await mkdir(folder, { recursive: true });
  const playlist = path.join(folder, 'now-playing.m3u8');
  await writeFile(playlist, buildPlaylist(paths), 'utf8');

  await new Promise<void>((resolve, reject) => {
    // Replaces the last playlist, so two don't play over each other.
    playlistWindow?.kill();
    const child = spawn(vlc, [...VLC_OPTIONS, playlist], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('exit', () => {
      if (playlistWindow === child) playlistWindow = null;
    });
    child.once('spawn', () => {
      playlistWindow = child;
      child.unref();
      resolve();
    });
  });
}
