import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseFile, selectCover } from 'music-metadata';
import type { MediaKind } from '../shared/types.ts';
import { findTool, mediaInput, pictureInput, runTool } from './ffmpeg.ts';

interface PictureItem {
  id: number;
  kind: MediaKind;
  size: number;
  duration: number | null;
}

const TIMEOUT_MS = 15_000;
const MAX_JOBS = 2;
const MAX_COVER_BYTES = 30 * 1024 * 1024;
const COVER_NAMES = ['cover', 'folder', 'front'].flatMap((name) => ['.jpg', '.jpeg', '.png'].map((ext) => name + ext));
// Windows Media Player saves covers as AlbumArtSmall.jpg and AlbumArt_{…}_Large.jpg, the large one being better.
const PLAYER_COVER = /^albumart.*\.jpe?g$/i;

/** Whether a file of this name may be used as the picture of the music beside it. */
export function isCoverName(file: string): boolean {
  const name = path.basename(file).toLowerCase();
  return COVER_NAMES.includes(name) || PLAYER_COVER.test(name);
}

/** The best cover among the names in a folder, or null. */
export function pickCover(names: string[]): string | null {
  const byName = new Map(names.map((name) => [name.toLowerCase(), name]));
  for (const wanted of COVER_NAMES) if (byName.has(wanted)) return byName.get(wanted)!;
  const player = names.filter((name) => PLAYER_COVER.test(name));
  return player.find((name) => /large\.jpe?g$/i.test(name)) ?? player.find((name) => !/small\.jpe?g$/i.test(name)) ?? player[0] ?? null;
}

// Fits within 320 x 320 without enlarging. "sar" corrects videos whose pixels aren't square.
const SHRINK = 'min(1,320/max(iw*sar,ih))';
const OUTPUT = [
  '-frames:v', '1',
  '-vf', `scale=w='max(1,round(iw*sar*${SHRINK}))':h='max(1,round(ih*${SHRINK}))',setsar=1`,
  '-c:v', 'mjpeg', '-q:v', '4', '-f', 'image2pipe', 'pipe:1',
];
const START = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '2'];

const exists = (file: string) => access(file).then(() => true, () => false);

/** Makes small pictures for the lists, and keeps them in a folder so they also show while a drive is unplugged. */
export class Thumbnails {
  private readonly folder: string;
  private readonly jobs = new Map<string, Promise<string | null>>();
  private readonly withoutPicture = new Set<string>();
  private readonly stop = new AbortController();
  private readonly waiting: (() => void)[] = [];
  private running = 0;
  private lookedAgainAt = 0;
  /** The pictures saved for each item. The folder is read once, as reading it after every picture made adds up. */
  private saved: Promise<Map<number, Set<string>>> | null = null;

  constructor(folder: string) {
    this.folder = folder;
  }

  async get(item: PictureItem, file: string | null): Promise<string | null> {
    const key = `${item.id}-${item.size}`;
    const job = this.jobs.get(key);
    if (job) return job;
    const picture = path.join(this.folder, `${key}.jpg`);
    if (!file) return (await exists(picture)) ? picture : null;
    const started = this.findOrMake(item, file, key, picture)
      .catch(() => null)
      .finally(() => this.jobs.delete(key));
    this.jobs.set(key, started);
    return started;
  }

  /** Tries again for items that had no picture, and notices covers that were replaced since theirs was saved. */
  lookAgain(): void {
    this.lookedAgainAt = Date.now();
    this.withoutPicture.clear();
  }

  /** Deletes the pictures of items that no longer exist. */
  async forget(ids: number[]): Promise<void> {
    await Promise.all(ids.map((id) => this.removeOlder(id, '')));
  }

  /**
   * Deletes pictures of items that no longer exist, such as ones forgotten just before the app was closed.
   * Items are numbered upwards, so pictures of items newer than the list are kept.
   */
  async keepOnly(itemIds: readonly number[]): Promise<void> {
    const known = new Set(itemIds);
    const newest = Math.max(0, ...itemIds);
    const saved = await this.pictures();
    await this.forget([...saved.keys()].filter((id) => id <= newest && !known.has(id)));
  }

  private pictures(): Promise<Map<number, Set<string>>> {
    this.saved ??= readdir(this.folder).then(
      (names) => {
        const byItem = new Map<number, Set<string>>();
        for (const name of names) {
          const id = /^(\d+)-.*\.jpg$/.exec(name)?.[1];
          if (id) byItem.set(Number(id), (byItem.get(Number(id)) ?? new Set()).add(name));
        }
        return byItem;
      },
      () => new Map(),
    );
    return this.saved;
  }

  /** Stops making pictures, and waits until none is being saved. */
  async close(): Promise<void> {
    this.stop.abort();
    for (const next of this.waiting.splice(0)) next();
    await Promise.allSettled([...this.jobs.values()]);
  }

  private async findOrMake(item: PictureItem, file: string, key: string, picture: string): Promise<string | null> {
    const saved = await stat(picture).catch(() => null);
    const outdated =
      saved && item.kind === 'music' && saved.mtimeMs < this.lookedAgainAt && (await this.coverChanged(file, saved.mtimeMs));
    if (saved && !outdated) return picture;
    // An outdated picture is still better than none.
    const fallback = saved ? picture : null;
    if (this.withoutPicture.has(key) || this.stop.signal.aborted) return fallback;

    if (this.running >= MAX_JOBS) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.running += 1;
    try {
      if (this.stop.signal.aborted) return fallback;
      const jpeg = item.kind === 'music' ? await this.fromMusic(file) : await this.fromVideo(file, item.duration);
      if (this.stop.signal.aborted) return fallback;
      if (!jpeg) {
        // If the drive was unplugged meanwhile, it is worth trying again later.
        if (await exists(file)) this.withoutPicture.add(key);
        return fallback;
      }
      await mkdir(this.folder, { recursive: true });
      const partial = path.join(this.folder, `${key}.partial`);
      await writeFile(partial, jpeg);
      await rename(partial, picture);
      const saved = await this.pictures();
      const name = path.basename(picture);
      saved.set(item.id, (saved.get(item.id) ?? new Set()).add(name));
      await this.removeOlder(item.id, name);
      return picture;
    } finally {
      // Hands this place straight to the next in line, if there is one.
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }

  private async removeOlder(id: number, current: string): Promise<void> {
    const saved = await this.pictures();
    const older = [...(saved.get(id) ?? [])].filter((name) => name !== current);
    if (older.length === 0) return;
    for (const name of older) saved.get(id)!.delete(name);
    if (saved.get(id)!.size === 0) saved.delete(id);
    await Promise.all(older.map((name) => rm(path.join(this.folder, name), { force: true }).catch(() => {})));
  }

  private async coverBeside(file: string): Promise<string | null> {
    const folder = path.dirname(file);
    const name = pickCover(await readdir(folder).catch(() => []));
    return name && path.join(folder, name);
  }

  /** A copied file keeps its old date, so when it arrived in its place counts too. */
  private async coverChanged(file: string, since: number): Promise<boolean> {
    const cover = await this.coverBeside(file);
    const found = cover && (await stat(cover).catch(() => null));
    return Boolean(found && Math.max(found.mtimeMs, found.ctimeMs) > since);
  }

  private async fromMusic(file: string): Promise<Buffer | null> {
    const embedded = await parseFile(file).then(({ common }) => selectCover(common.picture)?.data, () => undefined);
    const picture = embedded && (await this.shrink(embedded));
    if (picture) return picture;
    const cover = await this.coverBeside(file);
    if (!cover) return null;
    const usable = await stat(cover).then((found) => found.isFile() && found.size <= MAX_COVER_BYTES, () => false);
    return (usable && (await this.shrink(await readFile(cover)))) || null;
  }

  private shrink(cover: Uint8Array): Promise<Buffer | null> {
    return this.ffmpeg([...pictureInput, ...OUTPUT], cover);
  }

  private async fromVideo(file: string, duration: number | null): Promise<Buffer | null> {
    const frameAt = (seconds: number) =>
      this.ffmpeg(['-ss', seconds.toFixed(3), ...mediaInput(file), '-map', '0:V:0', ...OUTPUT]);
    // Many videos start black, so a frame from a little way in comes first.
    return (await frameAt(duration ? duration / 10 : 5)) ?? (await frameAt(0));
  }

  private async ffmpeg(args: string[], input?: Uint8Array): Promise<Buffer | null> {
    const exe = await findTool('ffmpeg');
    if (!exe || this.stop.signal.aborted) return null;
    const made = await runTool(exe, [...START, ...args], { timeoutMs: TIMEOUT_MS, input, signal: this.stop.signal });
    // Asking for a frame past the end "works" but gives nothing.
    return made?.length ? made : null;
  }
}
