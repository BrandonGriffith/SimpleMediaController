import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** A file to play, with what the player should call it. */
export interface Track {
  file: string;
  title?: string | null;
  artist?: string | null;
  /** Seconds. */
  duration?: number | null;
}

/** "Artist - Title" as players show it, or the file's name when its tags say nothing. */
function labelOf({ file, title, artist }: Track): string {
  const name = title?.trim() || path.basename(file, path.extname(file));
  return (artist?.trim() ? `${artist.trim()} - ${name}` : name).replace(/[\r\n]+/g, ' ');
}

/**
 * Addresses are written as file:// links, so any character in a name survives.
 * A playlist the user keeps has plain paths instead, which more players understand.
 * Windows names can't hold line breaks, so a path can't break the file. Tags can, so they are flattened.
 */
export function buildPlaylist(tracks: (string | Track)[], plainPaths = false): string {
  const lines = tracks.flatMap((each) => {
    const track = typeof each === 'string' ? { file: each } : each;
    const seconds = track.duration && Number.isFinite(track.duration) ? Math.max(1, Math.round(track.duration)) : -1;
    return [`#EXTINF:${seconds},${labelOf(track)}`, plainPaths ? track.file : pathToFileURL(track.file).href];
  });
  return ['#EXTM3U', ...lines, ''].join(plainPaths ? '\r\n' : '\n');
}

/**
 * The files a playlist file names, in order, as full paths. Lines may be paths, relative to the playlist's folder,
 * or file addresses. Web addresses and comments are left out.
 */
export function readPlaylist(contents: Uint8Array, playlistFile: string): string[] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(contents);
  } catch {
    // Older .m3u files are often written in the Windows character set.
    text = new TextDecoder('windows-1252').decode(contents);
  }
  const folder = path.dirname(playlistFile);
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .flatMap((line) => {
      if (!line || line.startsWith('#')) return [];
      if (/^file:/i.test(line)) {
        try {
          return [fileURLToPath(line)];
        } catch {
          return [];
        }
      }
      // Web addresses, but not drive letters such as C:.
      if (/^[a-z][a-z0-9+.-]+:/i.test(line) && !/^[a-z]:[\\/]/i.test(line)) return [];
      return [path.win32.resolve(folder, line)];
    });
}

/** A file name made from a playlist's name, without the characters Windows doesn't allow. */
export function playlistFileName(name: string): string {
  const safe = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
  return `${safe || 'Playlist'}.m3u8`;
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
const VLC_OPTIONS = ['--no-one-instance', '--no-repeat', '--no-random'];

let playlistWindow: ChildProcess | null = null;

const isVlc = (player: string) => path.win32.basename(player).toLowerCase() === 'vlc.exe';

/** Other players get only the playlist file, because they have their own options. */
export function playerArguments(player: string, playlist: string, loop: boolean): string[] {
  return isVlc(player) ? [...VLC_OPTIONS, loop ? '--loop' : '--no-loop', playlist] : [playlist];
}

export async function playPlaylist(player: string, files: (string | Track)[], loop = false): Promise<void> {
  const folder = path.join(os.tmpdir(), 'SimpleMediaController');
  await mkdir(folder, { recursive: true });
  const playlist = path.join(folder, 'now-playing.m3u8');
  await writeFile(playlist, buildPlaylist(files), 'utf8');

  await new Promise<void>((resolve, reject) => {
    // Replaces the last playlist, so two don't play over each other.
    if (isVlc(player)) playlistWindow?.kill();
    const child = spawn(player, playerArguments(player, playlist, loop), { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('exit', () => {
      if (playlistWindow === child) playlistWindow = null;
    });
    child.once('spawn', () => {
      if (isVlc(player)) playlistWindow = child;
      child.unref();
      resolve();
    });
  });
}

/** A new list in random order. */
export function shuffled<T>(list: readonly T[]): T[] {
  const result = [...list];
  for (let last = result.length - 1; last > 0; last--) {
    const pick = Math.floor(Math.random() * (last + 1));
    [result[last], result[pick]] = [result[pick]!, result[last]!];
  }
  return result;
}
