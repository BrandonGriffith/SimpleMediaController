import { parseFile } from 'music-metadata';
import { findTool, mediaInput, runTool } from './ffmpeg.ts';

export interface Details {
  title: string | null;
  artist: string | null;
  album: string | null;
  /** The artist of the whole album, which keeps a compilation together. */
  albumArtist: string | null;
  track: number | null;
  disc: number | null;
  duration: number | null;
}

const counted = (number: number | null | undefined) => (number && Number.isSafeInteger(number) && number > 0 ? number : null);
const usable = (seconds: number | undefined) => (seconds && Number.isFinite(seconds) && seconds > 0 ? seconds : null);

/** Covers formats that music-metadata doesn't know, such as AVI. */
async function probeDuration(file: string): Promise<number | null> {
  const ffprobe = await findTool('ffprobe');
  if (!ffprobe) return null;
  const args = ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nokey=1:noprint_wrappers=1'];
  const answer = await runTool(ffprobe, [...args, ...mediaInput(file)], { timeoutMs: 10_000 });
  return usable(Number.parseFloat(answer?.toString() ?? ''));
}

/** Reads tags and length. A file it doesn't understand just has no details. */
export async function readDetails(file: string): Promise<Details> {
  const details: Details = { title: null, artist: null, album: null, albumArtist: null, track: null, disc: null, duration: null };
  try {
    const { common, format } = await parseFile(file, { skipCovers: true });
    details.title = common.title?.trim() || null;
    details.artist = common.artist?.trim() || null;
    details.album = common.album?.trim() || null;
    details.albumArtist = common.albumArtist?.trim() || null;
    details.track = counted(common.trackNumber);
    details.disc = counted(common.discNumber);
    details.duration = usable(format.duration);
  } catch {
    // Not a format it knows. The length may still be found below.
  }
  details.duration ??= await probeDuration(file);
  return details;
}
