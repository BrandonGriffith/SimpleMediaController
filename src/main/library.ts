import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  Availability,
  HistoryEntry,
  LibraryFolder,
  LibraryItem,
  MediaKind,
  Playlist,
  PlaylistEntry,
} from '../shared/types.ts';
import { transaction } from './database.ts';
import { readDetails, type Details } from './details.ts';
import { windowsDrives, type Drives } from './drives.ts';
import { fingerprint } from './fingerprint.ts';
import { scanFolder, type FolderScan, type FoundFile } from './scan.ts';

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
  duration: number | null;
  file_name: string;
  size: number;
  favorite: number;
  added_at: number;
  online: number | null;
}
interface FreshFile {
  file: FoundFile;
  print: string;
  details: Details;
}

/** A tag edit leaves the length alone. A different song almost never has the same one. */
const SAME_LENGTH_SECONDS = 0.1;
const READ_AT_ONCE = 4;
const SAVE_AT_ONCE = 25;
const HISTORY_SHOWN = 500;
const LONGEST_NAME = 200;

/** For each item: 1 if a copy can be opened now, 0 if its only copies are offline. Items that are gone have no row. */
const REACHABLE = `SELECT l.item_id, max(f.online) AS online FROM locations l JOIN folders f ON f.id = l.folder_id
  WHERE l.present = 1 AND f.active = 1`;

const isThere = (file: string) => access(file).then(() => true, () => false);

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
  /** Called each time a scan has saved some files. */
  onProgress: (() => void) | null = null;
  private readonly order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: DatabaseSync,
    private readonly drives: Drives = windowsDrives,
  ) {}

  /** Scans run one at a time, so they can't work from each other's half-finished results. */
  private inOrder<Result>(work: () => Promise<Result>): Promise<Result> {
    const result = this.queue.then(work);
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

  /** Only hides the folder. What was known about its files is kept. */
  removeFolder(folderId: number): Promise<void> {
    return this.inOrder(async () => {
      checkIds([folderId]);
      this.db.prepare('UPDATE folders SET active = 0 WHERE id = ?').run(folderId);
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

  private async scan(folderId: number): Promise<void> {
    const folder = this.db.prepare('SELECT * FROM folders WHERE id = ?').get(folderId) as FolderRow | undefined;
    if (!folder) return;
    const base = await this.locate(folder);
    let found: FolderScan | null = null;
    if (base) found = await scanFolder(base).catch(() => null);
    if (!base || !found) {
      // Unplugged or unreachable is not the same as deleted: leave its files alone.
      this.db.prepare('UPDATE folders SET online = 0 WHERE id = ?').run(folderId);
      return;
    }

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
    transaction(this.db, () => {
      // The drive may have had this letter before. This scan covers the same files, so one entry is enough.
      this.db.prepare('DELETE FROM folders WHERE path = ? AND volume = ? AND id <> ?').run(base, folder.volume, folderId);
      this.db.prepare('UPDATE folders SET path = ?, online = 1 WHERE id = ?').run(base, folderId);
      const markPresent = this.db.prepare('UPDATE locations SET present = 1 WHERE id = ?');
      for (const file of found.files) {
        if (!unchanged(file)) continue;
        const key = file.relativePath.toLowerCase();
        seen.add(key);
        markPresent.run(known.get(key)!.id);
      }
    });

    const changed = found.files.filter((file) => !unchanged(file));
    for (let start = 0; start < changed.length; start += SAVE_AT_ONCE) {
      // Files are read before the transaction, so the database is only locked for the quick part.
      const waiting = changed.slice(start, start + SAVE_AT_ONCE);
      const fresh: FreshFile[] = [];
      await Promise.all(
        Array.from({ length: READ_AT_ONCE }, async () => {
          for (let file = waiting.shift(); file; file = waiting.shift()) {
            const full = path.join(base, file.relativePath);
            try {
              fresh.push({ file, print: await fingerprint(full), details: await readDetails(full) });
            } catch {
              found.unreadable.push(file.relativePath);
            }
          }
        }),
      );
      if (fresh.length === 0) continue;
      this.saveFiles(folderId, fresh, known);
      for (const { file } of fresh) seen.add(file.relativePath.toLowerCase());
      this.onProgress?.();
    }

    // Last, so a file that only moved within the folder is never shown as gone.
    const unreadable = found.unreadable.map((name) => name.toLowerCase());
    transaction(this.db, () => {
      const markMissing = this.db.prepare('UPDATE locations SET present = 0 WHERE folder_id = ? AND relative_path = ?');
      for (const [key, location] of known) {
        const unsure = unreadable.some((name) => key === name || key.startsWith(name + path.sep));
        if (!seen.has(key) && !unsure) markMissing.run(folderId, location.relative_path);
      }
    });
  }

  private saveFiles(folderId: number, files: FreshFile[], known: Map<string, LocationRow>): void {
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
      for (const { file, print, details } of files) {
        const name = known.get(file.relativePath.toLowerCase())?.relative_path;
        const before =
          name === undefined ? undefined : (locationAt.get(folderId, name) as { id: number; item_id: number } | undefined);
        const values = [this.identify(file, print, details, before?.item_id), file.relativePath, file.size, file.modifiedMs];
        if (before) updateLocation.run(...values, before.id);
        else addLocation.run(...values, folderId);
      }
    });
  }

  /** Finds the item a file belongs to, or creates one. */
  private identify(file: FoundFile, print: string, details: Details, itemHereBefore: number | undefined): number {
    const name = path.basename(file.relativePath);
    const title = details.title ?? path.basename(name, path.extname(name));
    const values = [title, details.artist, details.album, details.duration, name, file.size] as const;

    const match = this.db.prepare('SELECT item_id FROM fingerprints WHERE fingerprint = ?').get(print) as
      | { item_id: number }
      | undefined;
    let itemId = match?.item_id;

    if (itemId === undefined && itemHereBefore !== undefined && details.duration !== null) {
      const before = this.db.prepare('SELECT duration FROM items WHERE id = ?').get(itemHereBefore) as {
        duration: number | null;
      };
      if (before.duration !== null && Math.abs(before.duration - details.duration) <= SAME_LENGTH_SECONDS) {
        itemId = itemHereBefore;
      }
    }
    if (itemId === undefined) {
      const created = this.db
        .prepare(
          `INSERT INTO items (title, artist, album, duration, file_name, size, kind, added_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        )
        .get(...values, file.kind, Date.now()) as { id: number };
      itemId = created.id;
    } else {
      this.db
        .prepare('UPDATE items SET title = ?, artist = ?, album = ?, duration = ?, file_name = ?, size = ? WHERE id = ?')
        .run(...values, itemId);
    }
    this.db.prepare('INSERT OR IGNORE INTO fingerprints (fingerprint, item_id) VALUES (?, ?)').run(print, itemId);
    return itemId;
  }

  folders(): LibraryFolder[] {
    const rows = this.db.prepare('SELECT * FROM folders WHERE active = 1 ORDER BY path').all() as unknown as FolderRow[];
    return rows.map((row) => ({ id: row.id, path: row.path, online: row.online === 1 }));
  }

  /** Everything in the library, plus whatever favorites, playlists and the history shown refer to. */
  items(): LibraryItem[] {
    const rows = this.db
      .prepare(
        `WITH reachable AS (${REACHABLE} GROUP BY l.item_id)
         SELECT items.*, reachable.online FROM items LEFT JOIN reachable ON reachable.item_id = items.id
         WHERE reachable.online IS NOT NULL OR favorite = 1
           OR items.id IN (SELECT item_id FROM playlist_items)
           OR items.id IN (SELECT item_id FROM (SELECT item_id FROM history ORDER BY id DESC LIMIT ?))`,
      )
      .all(HISTORY_SHOWN) as unknown as ItemRow[];
    return rows
      .map(({ id, kind, title, artist, album, duration, size, ...row }) => ({
        id,
        kind,
        title,
        artist,
        album,
        duration,
        fileName: row.file_name,
        size,
        favorite: row.favorite === 1,
        availability: availabilityOf(row.online),
        addedAt: row.added_at,
      }))
      .sort((a, b) => this.order.compare(a.title, b.title) || a.id - b.id);
  }

  /** The item's kind and whether it can be opened. Refuses one that doesn't exist. */
  private look(itemId: number): { kind: MediaKind; availability: Availability } {
    const row = this.db
      .prepare(`SELECT kind, (SELECT online FROM (${REACHABLE} AND l.item_id = items.id)) AS online FROM items WHERE id = ?`)
      .get(itemId) as { kind: MediaKind; online: number | null } | undefined;
    if (!row) throw new Error('That item is no longer in the library.');
    return { kind: row.kind, availability: availabilityOf(row.online) };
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

  /** Permanently forgets items that are gone, with their favorites, playlist places and history. All or none. */
  forgetItems(itemIds: number[]): void {
    const ids = new Set(checkIds(itemIds));
    transaction(this.db, () => {
      const forget = this.db.prepare('DELETE FROM items WHERE id = ?');
      for (const id of ids) {
        if (this.look(id).availability !== 'gone') throw new Error('Only items that are gone can be forgotten.');
        forget.run(id);
      }
    });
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
    checkIds([itemId]);
    const rows = this.db
      .prepare(
        `SELECT f.path AS folder, l.relative_path AS relative FROM locations l JOIN folders f ON f.id = l.folder_id
         WHERE l.item_id = ? AND l.present = 1 AND f.active = 1 AND f.online = 1 ORDER BY l.id`,
      )
      .all(itemId) as { folder: string; relative: string }[];
    for (const row of rows) {
      const file = path.join(row.folder, row.relative);
      if (await isThere(file)) return file;
    }
    return null;
  }

  recordOpened(itemId: number): void {
    checkIds([itemId]);
    this.look(itemId);
    this.db.prepare('INSERT INTO history (item_id, opened_at) VALUES (?, ?)').run(itemId, Date.now());
  }

  /** Newest first. */
  history(limit = HISTORY_SHOWN): HistoryEntry[] {
    const rows = this.db.prepare('SELECT id, item_id, opened_at FROM history ORDER BY id DESC LIMIT ?').all(limit) as {
      id: number;
      item_id: number;
      opened_at: number;
    }[];
    return rows.map((row) => ({ id: row.id, itemId: row.item_id, openedAt: row.opened_at }));
  }

  clearHistory(): void {
    this.db.prepare('DELETE FROM history').run();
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
      this.db.prepare('UPDATE playlists SET name = ? WHERE id = ?').run(checked, playlistId);
    });
  }

  /** Deletes only the list. The items in it stay. */
  deletePlaylist(playlistId: number): void {
    this.changePlaylist(playlistId, () => {
      this.db.prepare('DELETE FROM playlists WHERE id = ?').run(playlistId);
    });
  }

  addToPlaylist(playlistId: number, itemIds: number[]): void {
    checkIds(itemIds);
    this.changePlaylist(playlistId, () => this.append(playlistId, itemIds));
  }

  removeFromPlaylist(playlistId: number, entryIds: number[]): void {
    checkIds(entryIds);
    this.changePlaylist(playlistId, () => {
      const remove = this.db.prepare('DELETE FROM playlist_items WHERE id = ? AND playlist_id = ?');
      for (const id of entryIds) remove.run(id, playlistId);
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
      const move = this.db.prepare('UPDATE playlist_items SET position = ? WHERE id = ?');
      entryIds.forEach((id, position) => move.run(position, id));
    });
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

  private append(playlistId: number, itemIds: number[]): void {
    const { next } = this.db
      .prepare('SELECT coalesce(max(position) + 1, 0) AS next FROM playlist_items WHERE playlist_id = ?')
      .get(playlistId) as { next: number };
    const add = this.db.prepare('INSERT INTO playlist_items (playlist_id, item_id, position) VALUES (?, ?, ?)');
    itemIds.forEach((itemId, n) => {
      this.look(itemId);
      add.run(playlistId, itemId, next + n);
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
