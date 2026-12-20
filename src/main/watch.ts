import { stat } from 'node:fs/promises';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { isMediaName, isSkippedFolder, isUnsupportedName } from './scan.ts';
import { isCoverName } from './thumbnails.ts';

const SETTLED_MS = 60_000;

interface Watched {
  path: string;
  startedAt: number;
  /** Which folder on the drive this is, whatever it is called now. */
  identity: string;
  watcher: FSWatcher | null;
}

async function identify(folder: string): Promise<string | null> {
  const found = await stat(folder, { bigint: true }).catch(() => null);
  return found?.isDirectory() ? `${found.dev}:${found.ino}` : null;
}

interface Pending {
  since: number;
  timer: NodeJS.Timeout;
}

/**
 * Says when music, videos or subfolders changed in a folder. Windows watches each folder with everything in it through a
 * single handle. Folders can still be renamed or deleted, but "Safely remove" for a USB drive may say
 * the drive is in use until the app closes or the drive's folders are removed from the app.
 */
export class FolderWatcher {
  private readonly onChange: (folderId: number) => void;
  private readonly quietMs: number;
  private readonly longestWaitMs: number;
  private readonly watched = new Map<number, Watched>();
  private readonly pending = new Map<number, Pending>();
  private readonly stopping = new Set<Promise<void>>();
  private readonly checks: NodeJS.Timeout;
  private checking = false;
  private closed = false;
  /** A cover picture came, changed or went. Called once things are quiet again. */
  onPicture: (() => void) | null = null;
  private pictureTimer: NodeJS.Timeout | undefined;

  constructor(onChange: (folderId: number) => void, quietMs = 1500, longestWaitMs = 10_000, checkMs = 5000) {
    this.onChange = onChange;
    this.quietMs = quietMs;
    this.longestWaitMs = longestWaitMs;
    this.checks = setInterval(() => void this.checkFolders(), checkMs).unref();
  }

  /** Takes the full list each time. Folders that are already being watched are left alone. */
  watch(folders: { id: number; path: string }[]): void {
    if (this.closed) return;
    const wanted = new Map(folders.map((folder) => [folder.id, folder.path]));
    for (const [id, entry] of this.watched) {
      if (wanted.get(id) === entry.path) continue;
      this.drop(id, entry);
      this.forget(id);
    }
    for (const [id, folder] of wanted) {
      if (!this.watched.has(id)) void this.start(id, folder);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.checks);
    clearTimeout(this.pictureTimer);
    for (const [id, entry] of this.watched) this.drop(id, entry);
    for (const id of [...this.pending.keys()]) this.forget(id);
    await Promise.all(this.stopping);
  }

  /**
   * Windows doesn't say when a watched folder is itself renamed or moved, and the watcher
   * would go along with it. So this looks whether each one is still in its place.
   */
  private async checkFolders(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    for (const [id, entry] of [...this.watched]) {
      if (!entry.watcher || (await identify(entry.path)) === entry.identity) continue;
      if (this.watched.get(id) !== entry) continue;
      this.drop(id, entry);
      this.changed(id);
    }
    this.checking = false;
  }

  private async start(id: number, folder: string): Promise<void> {
    const entry: Watched = { path: folder, startedAt: Date.now(), identity: '', watcher: null };
    this.watched.set(id, entry);
    // Given a missing folder, chokidar would watch the folder above it instead.
    const identity = await identify(folder);
    if (this.watched.get(id) !== entry) return;
    if (!identity) return this.drop(id, entry);
    entry.identity = identity;
    try {
      entry.watcher = watch(folder, {
        ignoreInitial: true,
        followSymlinks: false,
        ignored: (file) => path.relative(folder, file).split(path.sep).some(isSkippedFolder),
      });
    } catch {
      return this.drop(id, entry);
    }
    entry.watcher.on('all', (event, changed) => {
      if (this.watched.get(id) !== entry) return;
      // The folder itself is gone, and the watcher would hold on to the one above it.
      if (event === 'unlinkDir' && path.relative(folder, changed) === '') this.drop(id, entry);
      if (event === 'addDir' || event === 'unlinkDir' || isMediaName(changed) || isUnsupportedName(changed)) this.changed(id);
      else if (isCoverName(changed)) this.pictureChanged();
    });
    entry.watcher.on('error', (error) => {
      if (this.watched.get(id) !== entry || isOnlyInside(folder, error)) return;
      this.drop(id, entry);
      // A rescan shows what happened and starts watching again. A folder that fails
      // straight away is left alone, or it would be scanned over and over.
      if (Date.now() - entry.startedAt > SETTLED_MS) this.changed(id);
    });
  }

  private drop(id: number, entry: Watched): void {
    if (this.watched.get(id) === entry) this.watched.delete(id);
    if (!entry.watcher) return;
    const stopping: Promise<void> = entry.watcher
      .close()
      .catch(() => {})
      .finally(() => this.stopping.delete(stopping));
    this.stopping.add(stopping);
  }

  private changed(id: number): void {
    const now = Date.now();
    const since = this.pending.get(id)?.since ?? now;
    this.forget(id);
    const wait = Math.max(0, Math.min(this.quietMs, since + this.longestWaitMs - now));
    const timer = setTimeout(() => {
      this.pending.delete(id);
      this.onChange(id);
    }, wait);
    this.pending.set(id, { since, timer });
  }

  private pictureChanged(): void {
    clearTimeout(this.pictureTimer);
    // A picture being copied in is written in several steps.
    this.pictureTimer = setTimeout(() => !this.closed && this.onPicture?.(), this.quietMs);
  }

  private forget(id: number): void {
    clearTimeout(this.pending.get(id)?.timer);
    this.pending.delete(id);
  }
}

/** One locked subfolder is no reason to stop watching the rest. */
function isOnlyInside(folder: string, error: unknown): boolean {
  const { path: where, syscall } = error as NodeJS.ErrnoException;
  if (!where || syscall === 'watch') return false;
  const relative = path.relative(folder, where);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
