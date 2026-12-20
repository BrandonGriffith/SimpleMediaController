import { parseFile } from 'music-metadata';

export interface Details {
  title: string | null;
  artist: string | null;
  album: string | null;
  duration: number | null;
}

/** Reads tags and length. A file it doesn't understand just has no details. */
export async function readDetails(file: string): Promise<Details> {
  try {
    const { common, format } = await parseFile(file, { skipCovers: true });
    return {
      title: common.title?.trim() || null,
      artist: common.artist?.trim() || null,
      album: common.album?.trim() || null,
      duration: format.duration && Number.isFinite(format.duration) ? format.duration : null,
    };
  } catch {
    return { title: null, artist: null, album: null, duration: null };
  }
}
