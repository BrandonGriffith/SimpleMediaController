import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type { DatabaseSync, SQLInputValue as SQLValue } from 'node:sqlite';
import type {
  Availability,
  HistoryEntry,
  LibraryFolder,
  LibraryItem,
  MediaKind,
  Playlist,
  PlaylistEntry,
  PlaylistPlace,
  FileList,
} from '../shared/types.ts';
import { transaction } from './database.ts';
import { readDetails, type Details } from './details.ts';
import { windowsDrives, type Drives } from './drives.ts';
import { fingerprint } from './fingerprint.ts';
import { scanFolder, type FolderScan, type FoundFile } from './scan.ts';
import { sameContent, sketch } from './sketch.ts';

interface FolderRow {
  id: number;
  path: string;
  volume: string;
  active: number;
  online: number;
}
interface LocationRow {
  id: number;
  item_id: number;
  relative_path: string;
  size: number;
  modified_ms: number;
  present: number;
}
interface ItemRow {
  id: number;
  kind: MediaKind;
  title: string;
  artist: string | null;
  album: string | null;
  album_artist: string | null;
  track: number | null;
  disc: number | null;
  duration: number | null;
  file_name: string;
  size: number;
  favorite: number;
  added_at: number;
  online: number | null;
  paths: string | null;
}
interface FreshFile {
  file: FoundFile;
  print: string;
  sketch: Buffer;
  details: Details;
}

/** A tag edit leaves the length alone. A file that was cut short or is still being copied in has another. */
const SAME_LENGTH_SECONDS = 0.1;
const READ_AT_ONCE = 4;
const SAVE_AT_ONCE = 25;
/** A file changed more recently than this may still be being copied in. */
const SETTLE_MS = 1500;
const LONGEST_RETRY_MS = 15_000;
/** A list that was played counts as one. */
const HISTORY_SHOWN = 500;
/** Files looked for at the same time when a list is played. One at a time, a long list took seconds. */
const LOOKING_AT_ONCE = 16;

/** A playlist as it was when it was deleted. */
export interface DeletedPlaylist {
  id: number;
  name: string;
  createdAt: number;
  itemIds: number[];
}

type Row = Record<string, SQLValue>;

/** Everything that was remembered about forgotten items, row by row. */
export interface ForgottenItems {
  items: Row[];
  fingerprints: Row[];
  sketches: Row[];
  locations: Row[];
  playlistItems: Row[];
  history: HistoryLine[];
  /** The last history line left. */
  last: number;
}

/** One row of the history table. */
export interface HistoryLine {
  id: number;
  item_id: number;
  opened_at: number;
  play: number | null;
}
export interface RemovedHistory {
  before: HistoryLine[];
  last: number;
}
/** Keeps the history from slowing everything down when long lists are played often. Older lines are removed. */
const HISTORY_ROWS = 20_000;
/** Lists longer than this lose their oldest lines first, so shuffling a whole library doesn't push out everything else. */
const LONG_LIST = 200;
const LISTED_PATHS = 200;
const LONGEST_NAME = 200;

/** For each item: 1 if a copy can be opened now, 0 if its only copies are offline. Items that are gone have no row. */
const REACHABLE = `SELECT l.item_id, max(f.online) AS online FROM locations l JOIN folders f ON f.id = l.folder_id
  WHERE l.present = 1 AND f.active = 1`;

const isThere = (file: string) => access(file).then(() => true, () => false);

/** Whether the file is still as it was when its folder was listed. */
async function isAsListed(full: string, file: FoundFile): Promise<boolean> {
  const { size, mtimeMs } = await stat(full);
  return size === file.size && Math.trunc(mtimeMs) === file.modifiedMs;
}

/**
 * The names of the folders an item's files are in, from the folder that was added down, for searching.
 * Many files have no tags, and only their folders say who and what they are.
 */
function foldersOf(paths: string | null): string {
  const names = new Set<string>();
  for (const line of paths?.split('\n') ?? []) {
    const [folder = '', relative = ''] = line.split('|');
    const below = path.win32.dirname(relative);
    names.add([path.win32.basename(folder), ...(below === '.' ? [] : [below])].filter(Boolean).join('\\'));
  }
  return [...names].join('\n');
}

const availabilityOf = (online: number | null): Availability =>
  online === null ? 'gone' : online ? 'available' : 'offline';

const confused = () => new Error('Something went wrong. Please try again.');

/** Numbers come from the page, so they are checked before they reach the database. */
function checkIds(ids: unknown): number[] {
  if (!Array.isArray(ids) || !ids.every((id) => Number.isSafeInteger(id))) throw confused();
  return ids;
}

function checkName(name: unknown): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) throw new Error('Please type a name for the playlist.');
  if (trimmed.length > LONGEST_NAME) throw new Error(`That name is too long. Please use ${LONGEST_NAME} characters or fewer.`);
  return trimmed;
}

/**
 * Remembers files by fingerprint instead of by location. Favorites, playlists and history
 * belong to an item; locations only say where copies of it were seen.
 */
export class Library {
  /** Called when a scan of a folder begins, so it can be watched for files that arrive from then on. */
  onScan: (() => void) | null = null;
  /** Called each time a scan has saved some files, with the items it touched. Without them, any item may have changed. */
  onProgress: ((changed?: number[]) => void) | null = null;
  private readonly order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private running: { folderId: number; stop: AbortController } | null = null;
  /** Folders with files that were still changing, and how many scans in a row found some. */
  private readonly unsettled = new Map<number, { tries: number; timer: NodeJS.Timeout }>();
  /** Items whose file now has other contents. */
  private readonly replaced = new Set<number>();
  /** Called with items that were removed because nothing needed them any more. */
  onForgotten: ((itemIds: number[]) => void) | null = null;
  /** Per folder, as of its last scan. */
  private readonly unsupportedIn = new Map<number, string[]>();
  private readonly unreadableIn = new Map<number, string[]>();
  /** How many plays History shows. It grows when older ones are asked for, until the profile is opened again. */
  private historyShown = HISTORY_SHOWN;

  constructor(
    private readonly db: DatabaseSync,
    private readonly drives: Drives = windowsDrives,
    private readonly settleMs = SETTLE_MS,
  ) {}

  /** Scans run one at a time, so they can't work from each other's half-finished results. */
  private inOrder<Result>(work: () => Promise<Result>): Promise<Result> {
    const result = this.queue.then(() => (this.closed ? Promise.reject(new Error('This profile was closed.')) : work()));
    this.queue = result.catch(() => undefined);
    return result;
  }

  addFolder(folder: string): Promise<number> {
    return this.inOrder(async () => {
      const full = path.resolve(folder);
      const volume = await this.drives.volumeAt(this.drives.rootOf(full));
      if (volume === null || !(await stat(full)).isDirectory()) throw new Error('That folder can’t be reached.');
      const { id } = this.db
        .prepare(
          `INSERT INTO folders (path, volume) VALUES (?, ?)
           ON CONFLICT (path, volume) DO UPDATE SET path = excluded.path, active = 1, online = 1
           RETURNING id`,
        )
        .get(full, volume) as { id: number };
      await this.scan(id);
      return id;
    });
  }

  /** Only hides the folder. What was known about its files is kept. Doesn't wait for scans. */
  async removeFolder(folderId: number): Promise<void> {
    checkIds([folderId]);
    const hide = () => this.db.prepare('UPDATE folders SET active = 0 WHERE id = ?').run(folderId);
    hide();
    if (this.running?.folderId === folderId) this.running.stop.abort();
    // Again in its turn, in case the same folder was already waiting to be added.
    this.inOrder(async () => hide()).catch(() => {});
  }

  /** Shows a removed folder again, and looks through it. */
  restoreFolder(folderId: number): Promise<void> {
    checkIds([folderId]);
    return this.inOrder(async () => {
      const { changes } = this.db.prepare('UPDATE folders SET active = 1 WHERE id = ?').run(folderId);
      if (changes === 0) throw new Error('That folder is no longer in the library.');
      await this.scan(folderId);
    });
  }

  private activeFolders(): number[] {
    const rows = this.db.prepare('SELECT id FROM folders WHERE active = 1').all() as { id: number }[];
    return rows.map((row) => row.id);
  }

  /** Looks through one folder, or all of them. */
  rescan(folderId?: number): Promise<void> {
    return this.inOrder(async () => {
      for (const id of this.activeFolders()) if (folderId === undefined || id === folderId) await this.scan(id);
    });
  }

  /** Notices drives that were unplugged, came back or changed letters. Says whether anything changed. */
  checkDrives(): Promise<boolean> {
    return this.inOrder(async () => {
      const read = (id: number) => this.db.prepare('SELECT * FROM folders WHERE id = ?').get(id) as FolderRow | undefined;
      let changed = false;
      for (const id of this.activeFolders()) {
        const before = read(id);
        // Scanning an earlier folder can remove a duplicate entry.
        if (!before) continue;
        const now = await this.locate(before);
        if (now === null) this.db.prepare('UPDATE folders SET online = 0 WHERE id = ?').run(id);
        else if (!before.online || now !== before.path) await this.scan(id);
        const after = read(id);
        if (after?.online !== before.online || after.path !== before.path) changed = true;
      }
      return changed;
    });
  }

  /** Where the folder is now, following its drive to a new letter. Null if it can't be reached. */
  private async locate(folder: FolderRow): Promise<string | null> {
    const root = this.drives.rootOf(folder.path);
    if ((await this.drives.volumeAt(root)) === folder.volume && (await isThere(folder.path))) return folder.path;
    const inside = path.relative(root, folder.path);
    for (const other of this.drives.roots()) {
      if (other === root || (await this.drives.volumeAt(other)) !== folder.volume) continue;
      const moved = path.join(other, inside);
      if (await isThere(moved)) return moved;
    }
    return null;
  }

  /** Stops what is running, and waits for it, so the database can be closed safely afterwards. */
  async close(): Promise<void> {
    this.closed = true;
    this.running?.stop.abort();
    for (const { timer } of this.unsettled.values()) clearTimeout(timer);
    this.unsettled.clear();
    await this.queue;
  }

  /** Ends quietly, without saving anything more, if the folder is removed meanwhile. */
  private async scan(folderId: number): Promise<void> {
    if (this.closed) return;
    const stop = new AbortController();
    this.running = { folderId, stop };
    this.onScan?.();
    try {
      await this.scanUntil(folderId, stop.signal);
    } finally {
      this.running = null;
    }
  }

  private async scanUntil(folderId: number, signal: AbortSignal): Promise<void> {
    const folder = this.db.prepare('SELECT * FROM folders WHERE id = ? AND active = 1').get(folderId) as FolderRow | undefined;
    if (!folder) return;
    const base = await this.locate(folder);
    let found: FolderScan | null = null;
    if (base) found = await scanFolder(base, signal).catch(() => null);
    if (signal.aborted) return;
    if (!base || !found) {
      // Unplugged or unreachable is not the same as deleted: leave its files alone.
      this.db.prepare('UPDATE folders SET online = 0 WHERE id = ?').run(folderId);
      return;
    }

    this.unsupportedIn.set(folderId, found.unsupported);
    const known = new Map(
      (this.db.prepare('SELECT * FROM locations WHERE folder_id = ?').all(folderId) as unknown as LocationRow[]).map(
        (location) => [location.relative_path.toLowerCase(), location],
      ),
    );
    const unchanged = (file: FoundFile) => {
      const location = known.get(file.relativePath.toLowerCase());
      return location?.size === file.size && location.modified_ms === file.modifiedMs;
    };

    const seen = new Set<string>();
    const back: number[] = [];
    let everything = false;
    transaction(this.db, () => {
      // The drive may have had this letter before. This scan covers the same files, so one entry is enough.
      const merged = this.db.prepare('DELETE FROM folders WHERE path = ? AND volume = ? AND id <> ?').run(base, folder.volume, folderId);
      this.db.prepare('UPDATE folders SET path = ?, online = 1 WHERE id = ?').run(base, folderId);
      // Every file of a folder that was offline, or of the folder it replaced, may look different now.
      everything = merged.changes > 0 || folder.online === 0;
      const markPresent = this.db.prepare('UPDATE locations SET present = 1 WHERE id = ? AND present = 0');
      for (const file of found.files) {
        if (!unchanged(file)) continue;
        const key = file.relativePath.toLowerCase();
        seen.add(key);
        const location = known.get(key)!;
        if (markPresent.run(location.id).changes > 0) back.push(location.item_id);
      }
    });
    if (everything) this.onProgress?.();
    else if (back.length > 0) this.onProgress?.(back);

    const listedAt = Date.now();
    // A time far in the future says nothing about when the file was changed.
    const isRecent = (file: FoundFile) => Math.abs(listedAt - file.modifiedMs) < this.settleMs;
    const unsettled = found.skipped.filter(isRecent).map((file) => file.relativePath);
    const toRead = found.files.filter((file) => !unchanged(file));
    const recent = toRead.filter(isRecent);
    const changed = [...toRead.filter((file) => !isRecent(file)), ...recent];
    let waited = recent.length === 0;
    for (let start = 0; start < changed.length; start += SAVE_AT_ONCE) {
      // Files are read before the transaction, so the database is only locked for the quick part.
      const waiting = changed.slice(start, start + SAVE_AT_ONCE);
      if (!waited && waiting.includes(recent[0]!)) {
        // Long enough to see whether the recent files are still changing.
        await pause(Math.max(0, listedAt + this.settleMs - Date.now()), undefined, { signal }).catch(() => {});
        waited = true;
      }
      const fresh: FreshFile[] = [];
      await Promise.all(
        Array.from({ length: READ_AT_ONCE }, async () => {
          for (let file = waiting.shift(); file && !signal.aborted; file = waiting.shift()) {
            const full = path.join(base, file.relativePath);
            try {
              const read = (await isAsListed(full, file))
                ? { file, print: await fingerprint(full), sketch: await sketch(full, file.kind), details: await readDetails(full) }
                : null;
              if (read && (await isAsListed(full, file))) fresh.push(read);
              else unsettled.push(file.relativePath);
            } catch {
              // A file can be locked while it is copied in.
              (isRecent(file) ? unsettled : found.unreadable).push(file.relativePath);
            }
          }
        }),
      );
      if (signal.aborted) return;
      if (fresh.length === 0) continue;
      const touched = this.saveFiles(folderId, fresh, known);
      for (const { file } of fresh) seen.add(file.relativePath.toLowerCase());
      this.onProgress?.(touched);
      if (signal.aborted) return;
    }

    this.unreadableIn.set(folderId, [...new Set(found.unreadable)]);
    // Last, so a file that only moved within the folder is never shown as gone.
    const unreadable = [...found.unreadable, ...unsettled].map((name) => name.toLowerCase());
    transaction(this.db, () => {
      const markMissing = this.db.prepare('UPDATE locations SET present = 0 WHERE folder_id = ? AND relative_path = ?');
      for (const [key, location] of known) {
        const unsure = unreadable.some((name) => key === name || key.startsWith(name + path.sep));
        if (!seen.has(key) && !unsure) markMissing.run(folderId, location.relative_path);
      }
      // A replaced item may turn out to be one of the files that could not be read yet.
      if (unsettled.length === 0) this.forgetReplaced();
    });
    await this.addSketches(folderId, base, found.files.filter(unchanged), signal);
    this.lookAgain(folderId, unsettled.length > 0);
  }

  /** Files added by an earlier version of the app have no sketch yet. */
  private async addSketches(folderId: number, base: string, files: FoundFile[], signal: AbortSignal): Promise<void> {
    const missing = this.db.prepare(
      `SELECT item_id FROM locations WHERE folder_id = ? AND relative_path = ? COLLATE NOCASE
         AND item_id NOT IN (SELECT item_id FROM sketches)`,
    );
    for (const file of files) {
      if (signal.aborted) return;
      if (!missing.get(folderId, file.relativePath)) continue;
      const full = path.join(base, file.relativePath);
      try {
        const made = await sketch(full, file.kind);
        if (!(await isAsListed(full, file))) continue;
        // Asked again, because the item can be forgotten or linked meanwhile.
        const row = missing.get(folderId, file.relativePath) as { item_id: number } | undefined;
        if (row) this.saveSketch(row.item_id, made);
      } catch {
        // The next scan tries again.
      }
    }
  }

  private saveSketch(itemId: number, made: Buffer): void {
    this.db.prepare('INSERT OR REPLACE INTO sketches (item_id, sketch) VALUES (?, ?)').run(itemId, made);
  }

  /** Clears away items, such as half-copied files, that no file or list refers to any more. */
  private forgetReplaced(): void {
    const forget = this.db.prepare(
      `DELETE FROM items WHERE id = ? AND favorite = 0
         AND NOT EXISTS (SELECT 1 FROM locations WHERE item_id = items.id)
         AND NOT EXISTS (SELECT 1 FROM playlist_items WHERE item_id = items.id)
         AND NOT EXISTS (SELECT 1 FROM history WHERE item_id = items.id)`,
    );
    const forgotten = [...this.replaced].filter((id) => forget.run(id).changes > 0);
    this.replaced.clear();
    if (forgotten.length > 0) this.onForgotten?.(forgotten);
  }

  /** Scans again soon if files were still changing, less and less often while they keep changing. */
  private lookAgain(folderId: number, needed: boolean): void {
    const before = this.unsettled.get(folderId);
    clearTimeout(before?.timer);
    this.unsettled.delete(folderId);
    if (!needed) return;
    const tries = before?.tries ?? 0;
    const timer = setTimeout(
      () => {
        this.rescan(folderId)
          .then(() => this.onProgress?.())
          // The library may have been closed. Otherwise the next scan tries again.
          .catch(() => {});
      },
      Math.min(this.settleMs * 2 ** tries, LONGEST_RETRY_MS),
    );
    this.unsettled.set(folderId, { tries: tries + 1, timer: timer.unref() });
  }

  /** Answers the items it added or changed, and the ones whose file now belongs to another. */
  private saveFiles(folderId: number, files: FreshFile[], known: Map<string, LocationRow>): number[] {
    const touched = new Set<number>();
    transaction(this.db, () => {
      // Looked up again because items can be forgotten or linked while files are being read.
      // By path, because SQLite gives the row numbers of deleted locations to new ones.
      const locationAt = this.db.prepare('SELECT id, item_id FROM locations WHERE folder_id = ? AND relative_path = ?');
      const addLocation = this.db.prepare(
        'INSERT INTO locations (item_id, relative_path, size, modified_ms, folder_id) VALUES (?, ?, ?, ?, ?)',
      );
      const updateLocation = this.db.prepare(
        'UPDATE locations SET item_id = ?, relative_path = ?, size = ?, modified_ms = ?, present = 1 WHERE id = ?',
      );
      for (const fresh of files) {
        const { file } = fresh;
        const name = known.get(file.relativePath.toLowerCase())?.relative_path;
        const before =
          name === undefined ? undefined : (locationAt.get(folderId, name) as { id: number; item_id: number } | undefined);
        const itemId = this.identify(fresh, before?.item_id);
        touched.add(itemId);
        if (before) touched.add(before.item_id);
        if (before && before.item_id !== itemId) this.replaced.add(before.item_id);
        const values = [itemId, file.relativePath, file.size, file.modifiedMs];
        if (before) updateLocation.run(...values, before.id);
        else addLocation.run(...values, folderId);
      }
    });
    return [...touched];
  }

  /** Finds the item a file belongs to, or creates one. */
  private identify({ file, print, sketch: made, details }: FreshFile, itemHereBefore: number | undefined): number {
    const name = path.basename(file.relativePath);
    const title = details.title ?? path.basename(name, path.extname(name));
    const values = [
      title, details.artist, details.album, details.albumArtist, details.track, details.disc, details.duration, name, file.size,
    ] as const;

    const match = this.db.prepare('SELECT item_id FROM fingerprints WHERE fingerprint = ?').get(print) as
      | { item_id: number }
      | undefined;
    let itemId = match?.item_id;

    if (itemId === undefined && itemHereBefore !== undefined && details.duration !== null) {
      const before = this.db
        .prepare('SELECT duration, sketch FROM items LEFT JOIN sketches ON item_id = items.id WHERE items.id = ?')
        .get(itemHereBefore) as { duration: number | null; sketch: Uint8Array | null };
      const sameLength = before.duration !== null && Math.abs(before.duration - details.duration) <= SAME_LENGTH_SECONDS;
      // Without a sketch there is no telling, and a favorite on the wrong song is worse than one to link by hand.
      if (sameLength && before.sketch && sameContent(before.sketch, made)) itemId = itemHereBefore;
    }
    if (itemId === undefined) {
      const created = this.db
        .prepare(
          `INSERT INTO items (title, artist, album, album_artist, track, disc, duration, file_name, size, kind, added_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        )
        .get(...values, file.kind, Date.now()) as { id: number };
      itemId = created.id;
    } else {
      this.db
        .prepare(
          `UPDATE items SET title = ?, artist = ?, album = ?, album_artist = ?, track = ?, disc = ?, duration = ?, file_name = ?, size = ?
           WHERE id = ?`,
        )
        .run(...values, itemId);
    }
    this.db.prepare('INSERT OR IGNORE INTO fingerprints (fingerprint, item_id) VALUES (?, ?)').run(print, itemId);
    this.saveSketch(itemId, made);
    return itemId;
  }

  folders(): LibraryFolder[] {
    const rows = this.db.prepare('SELECT * FROM folders WHERE active = 1 ORDER BY path').all() as unknown as FolderRow[];
    return rows.map((row) => ({ id: row.id, path: row.path, online: row.online === 1 }));
  }

  unsupported(): FileList {
    return this.listed(this.unsupportedIn);
  }

  /** Files and folders that couldn't be read at the last scan. */
  unreadable(): FileList {
    return this.listed(this.unreadableIn);
  }

  /** Only for folders that are in the library and can be reached now. */
  private listed(byFolder: Map<number, string[]>): FileList {
    const paths = this.folders()
      .filter((folder) => folder.online)
      .flatMap((folder) => (byFolder.get(folder.id) ?? []).map((name) => path.join(folder.path, name)));
    const all = [...new Set(paths)].sort(this.order.compare);
    return { count: all.length, paths: all.slice(0, LISTED_PATHS) };
  }

  /**
   * Everything in the library, plus whatever favorites, playlists and the history shown refer to.
   * Given item numbers, only those of them that belong in the list. Takes the history shown, if it was just read.
   */
  items(only?: number[], history = this.history()): LibraryItem[] {
    if (only) checkIds(only);
    const shown = JSON.stringify([...new Set(history.flatMap((entry) => entry.itemIds))]);
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT items.*, (SELECT max(f.online) FROM locations l JOIN folders f ON f.id = l.folder_id
                            WHERE l.item_id = items.id AND l.present = 1 AND f.active = 1) AS online,
                  (SELECT group_concat(f.path || '|' || l.relative_path, char(10)) FROM locations l
                     JOIN folders f ON f.id = l.folder_id WHERE l.item_id = items.id AND f.active = 1) AS paths
           FROM items ${only ? 'WHERE items.id IN (SELECT value FROM json_each(?))' : ''}
         ) AS shown
         WHERE shown.online IS NOT NULL OR shown.favorite = 1
           OR EXISTS (SELECT 1 FROM playlist_items p WHERE p.item_id = shown.id)
           OR shown.id IN (SELECT value FROM json_each(?))`,
      )
      .all(...(only ? [JSON.stringify(only), shown] : [shown])) as unknown as ItemRow[];
    return this.sorted(rows.map(({ id, kind, title, artist, album, duration, size, ...row }) => ({
        id,
        kind,
        title,
        artist,
        album,
        albumArtist: row.album_artist,
        track: row.track,
        disc: row.disc,
        duration,
        fileName: row.file_name,
        size,
        favorite: row.favorite === 1,
        availability: availabilityOf(row.online),
        addedAt: row.added_at,
        folders: foldersOf(row.paths),
      })));
  }

  /**
   * The list from items(), with the given items read again. Reading all of a big library takes a while,
   * so a change that touched a few items only reads those.
   */
  itemsUpdated(previous: readonly LibraryItem[], changed: number[], history?: HistoryEntry[]): LibraryItem[] {
    if (changed.length === 0) return [...previous];
    const again = new Set(changed);
    return this.sorted([...previous.filter((item) => !again.has(item.id)), ...this.items([...again], history)]);
  }

  private sorted(items: LibraryItem[]): LibraryItem[] {
    return items.sort((a, b) => this.order.compare(a.title, b.title) || a.id - b.id);
  }

  /** The item's kind and whether it can be opened. Refuses one that doesn't exist. */
  private look(itemId: number): { kind: MediaKind; availability: Availability } {
    const row = this.db
      .prepare(`SELECT kind, (SELECT online FROM (${REACHABLE} AND l.item_id = items.id)) AS online FROM items WHERE id = ?`)
      .get(itemId) as { kind: MediaKind; online: number | null } | undefined;
    if (!row) throw new Error('That item is no longer in the library.');
    return { kind: row.kind, availability: availabilityOf(row.online) };
  }

  /** What a player is told about each item, in the order asked. Unknown items say nothing. */
  tracksOf(itemIds: number[]): { title: string | null; artist: string | null; duration: number | null }[] {
    checkIds(itemIds);
    const rows = this.db
      .prepare('SELECT id, title, artist, duration FROM items WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(itemIds)) as { id: number; title: string; artist: string | null; duration: number | null }[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    return itemIds.map((id) => {
      const row = byId.get(id);
      return { title: row?.title ?? null, artist: row?.artist ?? null, duration: row?.duration ?? null };
    });
  }

  /** What is needed to show an item's picture. */
  pictureInfo(itemId: number): { id: number; kind: MediaKind; size: number; duration: number | null } | null {
    if (!Number.isSafeInteger(itemId)) return null;
    const row = this.db.prepare('SELECT id, kind, size, duration FROM items WHERE id = ?').get(itemId) as
      | { id: number; kind: MediaKind; size: number; duration: number | null }
      | undefined;
    return row ?? null;
  }

  setFavorite(itemIds: number[], favorite: boolean): void {
    checkIds(itemIds);
    if (typeof favorite !== 'boolean') throw confused();
    transaction(this.db, () => {
      const set = this.db.prepare('UPDATE items SET favorite = ? WHERE id = ?');
      for (const id of itemIds) set.run(favorite ? 1 : 0, id);
    });
  }

  /**
   * Forgets items that are gone, with their favorites, playlist places and history. All or none.
   * Answers everything that was remembered about them, for restoreForgotten.
   */
  forgetItems(itemIds: number[]): ForgottenItems {
    const ids = [...new Set(checkIds(itemIds))];
    return transaction(this.db, () => {
      for (const id of ids) {
        if (this.look(id).availability !== 'gone') throw new Error('Only items that are gone can be forgotten.');
      }
      const list = JSON.stringify(ids);
      const rowsOf = (table: string, column = 'item_id') =>
        this.db.prepare(`SELECT * FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(list) as Row[];
      const saved = {
        items: rowsOf('items', 'id'),
        fingerprints: rowsOf('fingerprints'),
        sketches: rowsOf('sketches'),
        locations: rowsOf('locations'),
        playlistItems: rowsOf('playlist_items'),
        history: rowsOf('history') as unknown as HistoryLine[],
      };
      this.db.prepare('DELETE FROM items WHERE id IN (SELECT value FROM json_each(?))').run(list);
      return { ...saved, last: this.lastHistoryLine() };
    });
  }

  /**
   * Undoes forgetItems. Whatever has changed since stays as it is: a file another item has now, a playlist or a
   * folder that was removed meanwhile.
   */
  restoreForgotten(saved: ForgottenItems): void {
    transaction(this.db, () => {
      const put = (table: string, rows: Row[], keep: (row: Row) => boolean = () => true, without?: string) => {
        for (const row of rows.filter(keep)) {
          const columns = Object.keys(row).filter((column) => column !== without);
          this.db
            .prepare(`INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
            .run(...columns.map((column) => row[column]!));
        }
      };
      const there = (table: string) => {
        const find = this.db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`);
        return (id: SQLValue) => find.get(id) !== undefined;
      };
      put('items', saved.items);
      put('fingerprints', saved.fingerprints);
      put('sketches', saved.sketches);
      // Row numbers of locations aren't used anywhere else, and a new one may have taken the old number.
      const folder = there('folders');
      put('locations', saved.locations, (row) => folder(row.folder_id!), 'id');
      const playlist = there('playlists');
      const entry = there('playlist_items');
      for (const row of saved.playlistItems.filter((each) => playlist(each.playlist_id!))) {
        put('playlist_items', [row], () => true, entry(row.id!) ? 'id' : undefined);
      }
      // Back in their places among the lines that were left. Lines opened since may have the old numbers again.
      const now = this.db.prepare('SELECT id, item_id, opened_at, play FROM history ORDER BY id').all() as unknown as HistoryLine[];
      const left = now.filter((line) => line.id <= saved.last);
      this.rewriteHistory([[...left, ...saved.history].sort((a, b) => a.id - b.id), now.slice(left.length)]);
    });
  }

  /** Every item's number, including items that are gone. */
  itemIds(): number[] {
    return (this.db.prepare('SELECT id FROM items').all() as { id: number }[]).map((row) => row.id);
  }

  /** Gives everything remembered about an unavailable item to one that is available. */
  linkItems(unavailableId: number, availableId: number): void {
    checkIds([unavailableId, availableId]);
    if (unavailableId === availableId) throw new Error('Please choose two different items.');
    transaction(this.db, () => {
      const from = this.look(unavailableId);
      const to = this.look(availableId);
      if (from.availability === 'available') throw new Error('The first item is still available, so it can’t be linked.');
      if (to.availability !== 'available') throw new Error('Please choose an item that is available.');
      if (from.kind !== to.kind) throw new Error('Music can only be linked to music, and a video to a video.');
      this.db
        .prepare(
          `UPDATE items SET favorite = max(items.favorite, old.favorite), added_at = min(items.added_at, old.added_at)
           FROM (SELECT favorite, added_at FROM items WHERE id = ?) AS old WHERE items.id = ?`,
        )
        .run(unavailableId, availableId);
      for (const table of ['playlist_items', 'history', 'fingerprints', 'locations']) {
        this.db.prepare(`UPDATE ${table} SET item_id = ? WHERE item_id = ?`).run(availableId, unavailableId);
      }
      this.db.prepare('DELETE FROM items WHERE id = ?').run(unavailableId);
    });
  }

  /** A copy of the item that can be opened right now, or null. */
  async findCopy(itemId: number): Promise<string | null> {
    return (await this.findCopies([itemId]))[0]!;
  }

  /**
   * For each item, a copy that can be opened right now, or null. The library is read once, before anything
   * is awaited, and several files are looked at at once. It stops looking once keepLooking says to.
   */
  async findCopies(itemIds: number[], keepLooking: () => boolean = () => true): Promise<(string | null)[]> {
    checkIds(itemIds);
    const rows = this.db
      .prepare(
        `SELECT l.item_id AS item, f.path AS folder, l.relative_path AS relative FROM locations l JOIN folders f ON f.id = l.folder_id
         WHERE l.item_id IN (SELECT value FROM json_each(?)) AND l.present = 1 AND f.active = 1 AND f.online = 1 ORDER BY l.id`,
      )
      .all(JSON.stringify([...new Set(itemIds)])) as { item: number; folder: string; relative: string }[];
    const places = new Map<number, string[]>();
    for (const row of rows) {
      const list = places.get(row.item) ?? [];
      if (list.length === 0) places.set(row.item, list);
      list.push(path.join(row.folder, row.relative));
    }
    const found = new Map<number, string>();
    const waiting = [...places];
    const look = async () => {
      for (let next = waiting.shift(); next && keepLooking(); next = waiting.shift()) {
        const [item, files] = next;
        for (const file of files) {
          if (!(await isThere(file))) continue;
          found.set(item, file);
          break;
        }
      }
    };
    await Promise.all(Array.from({ length: LOOKING_AT_ONCE }, look));
    return itemIds.map((id) => found.get(id) ?? null);
  }

  /** Takes one item, or a list in the order it is played. All or none. */
  recordOpened(itemIds: number | number[]): void {
    const ids = checkIds(Array.isArray(itemIds) ? itemIds : [itemIds]);
    const now = Date.now();
    transaction(this.db, () => {
      const add = this.db.prepare('INSERT INTO history (item_id, opened_at, play) VALUES (?, ?, ?) RETURNING id');
      const known = this.db.prepare('SELECT 1 FROM items WHERE id = ?');
      let play: number | null = null;
      for (const id of ids) {
        if (!known.get(id)) throw new Error('That item is no longer in the library.');
        const added = add.get(id, now, play) as { id: number };
        play ??= added.id;
      }
      // Older lines could never be shown, and would keep forgotten files from being cleaned up.
      this.trimHistory();
    });
  }

  /** Newest first. */
  history(limit = this.historyShown): HistoryEntry[] {
    return this.historyPage(limit).entries;
  }

  /** The plays shown, newest first, and whether there are older ones. */
  historyPage(limit = this.historyShown): { entries: HistoryEntry[]; older: boolean } {
    const rows = this.db
      .prepare('SELECT coalesce(play, id) AS play, item_id, opened_at FROM history ORDER BY id DESC LIMIT ?')
      .all(HISTORY_ROWS) as { play: number; item_id: number; opened_at: number }[];
    const entries: HistoryEntry[] = [];
    let older = false;
    for (const row of rows) {
      const last = entries.at(-1);
      if (last?.id === row.play) last.itemIds.push(row.item_id);
      else if (entries.length === limit) {
        older = true;
        break;
      } else entries.push({ id: row.play, itemIds: [row.item_id], openedAt: row.opened_at });
    }
    // The rows came newest first, so each list was read backwards.
    for (const entry of entries) entry.itemIds.reverse();
    return { entries, older };
  }

  /** Shows more of the older plays in History. */
  showOlderHistory(): void {
    if (this.historyPage().older) this.historyShown += HISTORY_SHOWN;
  }

  /** Answers the lines that were removed, for restoreHistory. */
  clearHistory(): HistoryLine[] {
    return transaction(this.db, () => {
      const lines = this.db.prepare('SELECT id, item_id, opened_at, play FROM history ORDER BY id').all() as unknown as HistoryLine[];
      this.db.prepare('DELETE FROM history').run();
      return lines;
    });
  }

  /**
   * Removes single lines, each named by its play and its place in that play.
   * Answers the history as it was, and the last line left, for putBackHistory.
   */
  removeFromHistory(places: { play: number; at: number }[]): RemovedHistory {
    if (!Array.isArray(places)) throw new Error('Please try again.');
    return transaction(this.db, () => {
      const before = this.db.prepare('SELECT id, item_id, opened_at, play FROM history ORDER BY id').all() as unknown as HistoryLine[];
      const plays = new Map<number, HistoryLine[]>();
      for (const line of before) {
        const play = line.play ?? line.id;
        const lines = plays.get(play);
        if (lines) lines.push(line);
        else plays.set(play, [line]);
      }
      const doomed = new Set<number>();
      for (const place of places) {
        const line = Number.isSafeInteger(place?.play) && Number.isSafeInteger(place?.at) ? plays.get(place.play)?.[place.at] : undefined;
        if (line) doomed.add(line.id);
      }
      if (doomed.size === 0) throw new Error('Those are no longer in the history.');
      this.db.prepare('DELETE FROM history WHERE id IN (SELECT value FROM json_each(?))').run(JSON.stringify([...doomed]));
      return { before, last: this.lastHistoryLine() };
    });
  }

  private lastHistoryLine(): number {
    return (this.db.prepare('SELECT coalesce(max(id), 0) AS last FROM history').get() as { last: number }).last;
  }

  /** Undoes removeFromHistory, keeping whatever was opened since after it. */
  putBackHistory({ before, last }: RemovedHistory): void {
    transaction(this.db, () => {
      // New lines are numbered on from the last one left.
      const since = this.db.prepare('SELECT id, item_id, opened_at, play FROM history WHERE id > ? ORDER BY id').all(last) as unknown as HistoryLine[];
      this.rewriteHistory([before, since]);
    });
  }

  /**
   * Puts cleared lines back before anything opened since. The order is in the line numbers, so all of them are
   * numbered again, and each played list keeps pointing at its first line.
   */
  restoreHistory(cleared: HistoryLine[]): void {
    transaction(this.db, () => {
      const since = this.db.prepare('SELECT id, item_id, opened_at, play FROM history ORDER BY id').all() as unknown as HistoryLine[];
      // Lines opened since the history was cleared may have the old numbers again, so each group keeps its own.
      this.rewriteHistory([cleared, since]);
    });
  }

  /** Writes the history again from these groups of lines, oldest first. */
  private rewriteHistory(groups: HistoryLine[][]): void {
    this.db.prepare('DELETE FROM history').run();
    const add = this.db.prepare('INSERT INTO history (item_id, opened_at, play) VALUES (?, ?, ?) RETURNING id');
    for (const lines of groups) {
      const renumbered = new Map<number, number>();
      for (const line of lines) {
        if (!this.exists(line.item_id)) continue;
        const first = line.play === null ? undefined : renumbered.get(line.play);
        const { id } = add.get(line.item_id, line.opened_at, first ?? null) as { id: number };
        renumbered.set(line.id, id);
        // The list's first line is gone, so this one starts it now.
        if (line.play !== null && first === undefined) renumbered.set(line.play, id);
      }
    }
    this.trimHistory();
  }

  private trimHistory(): void {
    const { lines } = this.db.prepare('SELECT count(*) AS lines FROM history').get() as { lines: number };
    if (lines <= HISTORY_ROWS) return;
    this.db
      .prepare(
        `DELETE FROM history WHERE id IN (
           SELECT id FROM history WHERE coalesce(play, id) IN (SELECT play FROM history GROUP BY play HAVING count(*) >= ?)
           ORDER BY id LIMIT ?)`,
      )
      .run(LONG_LIST, lines - HISTORY_ROWS);
    // Without enough long lists, whatever is oldest goes.
    this.db
      .prepare('DELETE FROM history WHERE id <= (SELECT id FROM history ORDER BY id DESC LIMIT 1 OFFSET ?)')
      .run(HISTORY_ROWS);
  }

  playlists(): Playlist[] {
    const entries = new Map<number, PlaylistEntry[]>();
    const rows = this.db
      .prepare('SELECT id, playlist_id, item_id FROM playlist_items ORDER BY playlist_id, position')
      .all() as { id: number; playlist_id: number; item_id: number }[];
    for (const row of rows) {
      const list = entries.get(row.playlist_id) ?? [];
      if (list.length === 0) entries.set(row.playlist_id, list);
      list.push({ id: row.id, itemId: row.item_id });
    }
    const playlists = this.db.prepare('SELECT id, name FROM playlists').all() as { id: number; name: string }[];
    return playlists
      .map(({ id, name }) => ({ id, name, entries: entries.get(id) ?? [] }))
      .sort((a, b) => this.order.compare(a.name, b.name) || a.id - b.id);
  }

  createPlaylist(name: string, itemIds: number[]): number {
    const checked = checkName(name);
    checkIds(itemIds);
    return transaction(this.db, () => {
      this.refuseTakenName(checked);
      const { id } = this.db
        .prepare('INSERT INTO playlists (name, created_at) VALUES (?, ?) RETURNING id')
        .get(checked, Date.now()) as { id: number };
      this.append(id, itemIds);
      return id;
    });
  }

  renamePlaylist(playlistId: number, name: string): void {
    const checked = checkName(name);
    this.changePlaylist(playlistId, () => {
      this.refuseTakenName(checked, playlistId);
      this.db.prepare('UPDATE playlists SET name = ? WHERE id = ?').run(checked, playlistId);
    });
  }

  /**
   * Two playlists with one name couldn't be told apart in "Add to playlist".
   * Capitals and spaces at the ends don't make a name different. A playlist may keep its own name.
   */
  private refuseTakenName(name: string, playlistId?: number): void {
    const others = this.db.prepare('SELECT id, name FROM playlists').all() as { id: number; name: string }[];
    const same = (other: string) => other.trim().localeCompare(name, undefined, { sensitivity: 'accent' }) === 0;
    const taken = others.find((other) => other.id !== playlistId && same(other.name));
    if (taken) throw new Error(`There is already a playlist called “${taken.name}”. Please choose another name.`);
  }

  /** For each path, the item found there, or null. Capitals don't matter, as on Windows. */
  itemsAtPaths(paths: string[]): (number | null)[] {
    const rows = this.db
      .prepare(
        `SELECT l.item_id AS item, f.path AS folder, l.relative_path AS relative, l.present AS present FROM locations l
         JOIN folders f ON f.id = l.folder_id WHERE f.active = 1 ORDER BY l.present`,
      )
      .all() as { item: number; folder: string; relative: string; present: number }[];
    // A copy that is there now wins over one that was there before, so it comes last.
    const byPath = new Map(rows.map((row) => [path.join(row.folder, row.relative).toLowerCase(), row.item]));
    return paths.map((each) => byPath.get(path.resolve(each).toLowerCase()) ?? null);
  }

  /** This name, or with a number after it if a playlist already has it. */
  freePlaylistName(name: string): string {
    const base = checkName(name);
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? base : `${base} ${n}`;
      try {
        this.refuseTakenName(candidate);
        return candidate;
      } catch {
        // Taken; try the next number.
      }
    }
  }

  /** A playlist's name and its items in order, for saving it as a file. */
  playlistContents(playlistId: number): { name: string; itemIds: number[] } {
    checkIds([playlistId]);
    const found = this.db.prepare('SELECT name FROM playlists WHERE id = ?').get(playlistId) as { name: string } | undefined;
    if (!found) throw new Error('That playlist no longer exists.');
    const rows = this.db
      .prepare('SELECT item_id FROM playlist_items WHERE playlist_id = ? ORDER BY position')
      .all(playlistId) as { item_id: number }[];
    return { name: found.name, itemIds: rows.map((row) => row.item_id) };
  }

  /** Deletes only the list. The items in it stay. Answers what restorePlaylist needs to put it back. */
  deletePlaylist(playlistId: number): DeletedPlaylist {
    let saved: DeletedPlaylist | null = null;
    this.changePlaylist(playlistId, () => {
      const { name, created_at: createdAt } = this.db
        .prepare('SELECT name, created_at FROM playlists WHERE id = ?')
        .get(playlistId) as { name: string; created_at: number };
      const rows = this.db
        .prepare('SELECT item_id FROM playlist_items WHERE playlist_id = ? ORDER BY position')
        .all(playlistId) as { item_id: number }[];
      saved = { id: playlistId, name, createdAt, itemIds: rows.map((row) => row.item_id) };
      this.db.prepare('DELETE FROM playlists WHERE id = ?').run(playlistId);
    });
    return saved!;
  }

  /** Puts back a deleted playlist, under its old number and name unless another list has them now. Answers its number. */
  restorePlaylist(saved: DeletedPlaylist): number {
    return transaction(this.db, () => {
      const taken = this.db.prepare('SELECT 1 FROM playlists WHERE id = ?').get(saved.id);
      const { id } = this.db
        .prepare('INSERT INTO playlists (id, name, created_at) VALUES (?, ?, ?) RETURNING id')
        .get(taken ? null : saved.id, this.freePlaylistName(saved.name), saved.createdAt) as { id: number };
      // An item forgotten since then can't come back.
      this.append(id, saved.itemIds.filter((itemId) => this.exists(itemId)));
      return id;
    });
  }

  private exists(itemId: number): boolean {
    return this.db.prepare('SELECT 1 FROM items WHERE id = ?').get(itemId) !== undefined;
  }

  /**
   * Adds items at the end. With skipPresent, items already in the playlist, or chosen twice, are left out.
   * Answers the new entries, for removeFromPlaylist, and how many were left out.
   */
  addToPlaylist(playlistId: number, itemIds: number[], skipPresent = false): { entryIds: number[]; skipped: number } {
    checkIds(itemIds);
    let entryIds: number[] = [];
    let adding = itemIds;
    this.changePlaylist(playlistId, () => {
      if (skipPresent) {
        const rows = this.db.prepare('SELECT item_id AS id FROM playlist_items WHERE playlist_id = ?').all(playlistId) as { id: number }[];
        const present = new Set(rows.map((row) => row.id));
        adding = [...new Set(itemIds)].filter((id) => !present.has(id));
      }
      entryIds = this.append(playlistId, adding);
    });
    return { entryIds, skipped: itemIds.length - adding.length };
  }

  removeFromPlaylist(playlistId: number, entryIds: number[]): void {
    checkIds(entryIds);
    this.changePlaylist(playlistId, () => {
      const remove = this.db.prepare('DELETE FROM playlist_items WHERE id = ? AND playlist_id = ?');
      for (const id of entryIds) remove.run(id, playlistId);
    });
  }

  /** Undoes a removal. Each place is where the item was in the list before anything was removed. */
  restoreToPlaylist(playlistId: number, places: PlaylistPlace[]): void {
    if (!Array.isArray(places)) throw confused();
    checkIds(places.flatMap((place) => [place?.itemId, place?.at]));
    if (places.some((place) => place.at < 0)) throw confused();
    this.changePlaylist(playlistId, () => {
      const rows = this.db
        .prepare('SELECT id FROM playlist_items WHERE playlist_id = ? ORDER BY position')
        .all(playlistId) as { id: number }[];
      const order = rows.map((row) => row.id);
      const add = this.db.prepare('INSERT INTO playlist_items (playlist_id, item_id, position) VALUES (?, ?, 0) RETURNING id');
      for (const { itemId, at } of [...places].sort((a, b) => a.at - b.at)) {
        this.look(itemId);
        order.splice(at, 0, (add.get(playlistId, itemId) as { id: number }).id);
      }
      this.arrange(order);
    });
  }

  /** Takes every entry of the playlist, in the new order. */
  reorderPlaylist(playlistId: number, entryIds: number[]): void {
    const given = new Set(checkIds(entryIds));
    this.changePlaylist(playlistId, () => {
      const current = this.db.prepare('SELECT id FROM playlist_items WHERE playlist_id = ?').all(playlistId) as { id: number }[];
      if (entryIds.length !== current.length || !current.every(({ id }) => given.has(id))) {
        throw new Error('That playlist has changed. Please try again.');
      }
      this.arrange(entryIds);
    });
  }

  private arrange(entryIds: number[]): void {
    const move = this.db.prepare('UPDATE playlist_items SET position = ? WHERE id = ?');
    entryIds.forEach((id, position) => move.run(position, id));
  }

  private changePlaylist(playlistId: number, work: () => void): void {
    checkIds([playlistId]);
    transaction(this.db, () => {
      if (!this.db.prepare('SELECT 1 FROM playlists WHERE id = ?').get(playlistId)) {
        throw new Error('That playlist no longer exists.');
      }
      work();
    });
  }

  private append(playlistId: number, itemIds: number[]): number[] {
    const { next } = this.db
      .prepare('SELECT coalesce(max(position) + 1, 0) AS next FROM playlist_items WHERE playlist_id = ?')
      .get(playlistId) as { next: number };
    const add = this.db.prepare('INSERT INTO playlist_items (playlist_id, item_id, position) VALUES (?, ?, ?) RETURNING id');
    return itemIds.map((itemId, n) => {
      this.look(itemId);
      return (add.get(playlistId, itemId, next + n) as { id: number }).id;
    });
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
  }
}
