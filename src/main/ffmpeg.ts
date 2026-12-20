import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Media files can come from anywhere, so ffmpeg is only told about plain media formats. Playlist
 * formats (HLS, concat) are left out, because a file of that kind can point at other files and network addresses.
 */
const MEDIA_FORMATS = [
  'mov', 'matroska', 'avi', 'asf', 'flv', 'live_flv', 'mpeg', 'mpegts', 'mpegvideo', 'm4v', 'h264', 'hevc',
  'mp3', 'flac', 'wav', 'w64', 'ogg', 'aac', 'loas', 'aiff', 'ac3', 'eac3', 'dts', 'dtshd', 'ape', 'wv', 'caf',
  'tta', 'mpc', 'mpc8', 'dsf', 'rm', 'mxf',
].join(',');
const PICTURE_FORMATS = ['jpeg_pipe', 'png_pipe', 'webp_pipe', 'bmp_pipe', 'gif_pipe', 'gif', 'tiff_pipe'].join(',');

/** The "file:" keeps ffmpeg from reading anything else into an unusual name. */
export const mediaInput = (file: string) => [
  '-protocol_whitelist', 'file', '-format_whitelist', MEDIA_FORMATS, '-i', `file:${file}`,
];
/** The picture itself is sent through standard input. */
export const pictureInput = ['-protocol_whitelist', 'pipe', '-format_whitelist', PICTURE_FORMATS, '-i', 'pipe:0'];

/** Looks only in full folder paths, so a program lying in the current folder is never run. */
export async function findOnPath(program: string, searchPath: string): Promise<string | null> {
  for (const entry of searchPath.split(';')) {
    const folder = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!/^([a-z]:[\\/]|\\\\)/i.test(folder)) continue;
    const exe = path.join(folder, `${program}.exe`);
    if (await stat(exe).then((found) => found.isFile(), () => false)) return exe;
  }
  return null;
}

const searches = new Map<string, Promise<string | null>>();

export function findTool(program: 'ffmpeg' | 'ffprobe'): Promise<string | null> {
  let search = searches.get(program);
  if (!search) searches.set(program, (search = findOnPath(program, process.env.PATH ?? '')));
  return search;
}

interface RunOptions {
  timeoutMs: number;
  input?: Uint8Array;
  signal?: AbortSignal;
}

/** Gives what the program wrote, or null if it failed, took too long or was stopped. */
export function runTool(exe: string, args: string[], { timeoutMs, input, signal }: RunOptions): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const child = execFile(
      exe,
      args,
      { windowsHide: true, encoding: 'buffer', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024, signal },
      (error, stdout) => resolve(error ? null : stdout),
    );
    // It may stop reading early. Its exit code already says whether it worked.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}
