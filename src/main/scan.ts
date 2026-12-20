import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { MediaKind } from '../shared/types.ts';

export interface FoundFile {
  relativePath: string;
  kind: MediaKind;
  size: number;
  modifiedMs: number;
}

export interface FolderScan {
  files: FoundFile[];
  /** Relative paths that could not be read. Nothing under them may be treated as deleted. */
  unreadable: string[];
}

const MUSIC = ['.mp3', '.flac', '.m4a', '.wav', '.ogg', '.oga', '.opus', '.wma', '.aac', '.aif', '.aiff'];
const VIDEO = ['.mp4', '.mkv', '.webm', '.avi', '.mov', '.wmv', '.m4v', '.mpg', '.mpeg', '.flv', '.3gp', '.ts', '.m2ts', '.mts'];
const KINDS = new Map<string, MediaKind>([
  ...MUSIC.map((ext) => [ext, 'music'] as const),
  ...VIDEO.map((ext) => [ext, 'video'] as const),
]);
/** These extensions are also used by TypeScript code, so the contents decide. */
const CHECK_CONTENTS = new Set(['.ts', '.mts']);
const SKIP_FOLDERS = new Set(['$recycle.bin', 'system volume information', 'node_modules', '.git']);

/** MPEG transport streams repeat the byte 0x47 every 188 bytes (192 in the Blu-ray variant). */
export async function isTransportStream(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(600);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const matches = (start: number, step: number) =>
      [0, 1, 2].every((n) => start + n * step < bytesRead && buffer[start + n * step] === 0x47);
    return matches(0, 188) || matches(4, 192);
  } finally {
    await handle.close();
  }
}

/** Lists the music and videos under a folder. Only reads; links to other folders are not followed. */
export async function scanFolder(folder: string): Promise<FolderScan> {
  const files: FoundFile[] = [];
  const unreadable: string[] = [];
  const pending = [folder];

  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (current === folder) throw error;
      unreadable.push(path.relative(folder, current));
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_FOLDERS.has(entry.name.toLowerCase())) pending.push(full);
        continue;
      }
      const extension = path.extname(entry.name).toLowerCase();
      const kind = KINDS.get(extension);
      if (!entry.isFile() || !kind) continue;
      try {
        if (CHECK_CONTENTS.has(extension) && !(await isTransportStream(full))) continue;
        const { size, mtimeMs } = await stat(full);
        // Empty files are all identical, so they can't be told apart.
        if (size === 0) continue;
        files.push({ relativePath: path.relative(folder, full), kind, size, modifiedMs: Math.trunc(mtimeMs) });
      } catch {
        unreadable.push(path.relative(folder, full));
      }
    }
  }

  return { files, unreadable };
}
