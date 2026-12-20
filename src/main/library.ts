import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Availability, LibraryFolder, LibraryItem, MediaKind } from '../shared/types.ts';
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
  file_name: string;
  size: number;
  favorite: number;
  available: number;
  offline: number;
}

/** A tag edit leaves the length alone. A different song almost never has the same one. */
const SAME_LENGTH_SECONDS = 0.1;
const READ_AT_ONCE = 4;

const isThere = (file: string) => access(file).then(() => true, () => false);

/**
 * Remembers files by fingerprint instead of by location. Favorites, playlists and history
 * belong to an item; locations only say where copies of it were seen.
 */
export class Library {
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
      this.db.prepare('UPDATE folders SET active = 0 WHERE id = ?').run(folderId);
    });
  }

  rescan(): Promise<void> {
    return this.inOrder(async () => {
      const folders = this.db.prepare('SELECT id FROM folders WHERE active = 1').all() as { id: number }[];
      for (const { id } of folders) await this.scan(id);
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

    // Read new and changed files first, so the database is only locked for the quick part.
    const fresh: { file: FoundFile; print: string; details: Details }[] = [];
    const waiting = found.files.filter((file) => !unchanged(file));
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

    transaction(this.db, () => {
      // The drive may have had this letter before. This scan covers the same files, so one entry is enough.
      this.db.prepare('DELETE FROM folders WHERE path = ? AND volume = ? AND id <> ?').run(base, folder.volume, folderId);
      this.db.prepare('UPDATE folders SET path = ?, online = 1 WHERE id = ?').run(base, folderId);

      const seen = new Set<string>();
      const markPresent = this.db.prepare('UPDATE locations SET present = 1 WHERE id = ?');
      for (const file of found.files) {
        if (!unchanged(file)) continue;
        seen.add(file.relativePath.toLowerCase());
        markPresent.run(known.get(file.relativePath.toLowerCase())!.id);
      }
      const addLocation = this.db.prepare(
        'INSERT INTO locations (item_id, relative_path, size, modified_ms, folder_id) VALUES (?, ?, ?, ?, ?)',
      );
      const updateLocation = this.db.prepare(
        'UPDATE locations SET item_id = ?, relative_path = ?, size = ?, modified_ms = ?, present = 1 WHERE id = ?',
      );
      for (const { file, print, details } of fresh) {
        const key = file.relativePath.toLowerCase();
        seen.add(key);
        const before = known.get(key);
        const values = [this.identify(file, print, details, before?.item_id), file.relativePath, file.size, file.modifiedMs];
        if (before) updateLocation.run(...values, before.id);
        else addLocation.run(...values, folderId);
      }
      const unreadable = found.unreadable.map((name) => name.toLowerCase());
      const markMissing = this.db.prepare('UPDATE locations SET present = 0 WHERE id = ?');
      for (const [key, location] of known) {
        const unsure = unreadable.some((name) => key === name || key.startsWith(name + path.sep));
        if (!seen.has(key) && !unsure) markMissing.run(location.id);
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

  private query(where: string, ...values: number[]): LibraryItem[] {
    const rows = this.db
      .prepare(
        `SELECT item.* FROM (
           SELECT items.*,
             EXISTS (SELECT 1 FROM locations l JOIN folders f ON f.id = l.folder_id
                     WHERE l.item_id = items.id AND l.present = 1 AND f.active = 1 AND f.online = 1) AS available,
             EXISTS (SELECT 1 FROM locations l JOIN folders f ON f.id = l.folder_id
                     WHERE l.item_id = items.id AND l.present = 1 AND f.active = 1 AND f.online = 0) AS offline
           FROM items
         ) AS item ${where}`,
      )
      .all(...values) as unknown as ItemRow[];
    return rows.map((row) => {
      const availability: Availability = row.available ? 'available' : row.offline ? 'offline' : 'gone';
      const { id, kind, title, artist, album, size } = row;
      return { id, kind, title, artist, album, fileName: row.file_name, size, favorite: row.favorite === 1, availability };
    });
  }

  /** Everything in the library, plus favorites that are gone. */
  items(): LibraryItem[] {
    const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    return this.query('WHERE available OR offline OR favorite').sort((a, b) => order.compare(a.title, b.title) || a.id - b.id);
  }

  setFavorite(itemId: number, favorite: boolean): void {
    this.db.prepare('UPDATE items SET favorite = ? WHERE id = ?').run(favorite ? 1 : 0, itemId);
  }

  /** A copy of the item that can be opened right now, or null. */
  async findCopy(itemId: number): Promise<string | null> {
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
    this.db.prepare('INSERT INTO history (item_id, opened_at) VALUES (?, ?)').run(itemId, Date.now());
  }

  history(): number[] {
    const rows = this.db.prepare('SELECT item_id FROM history ORDER BY id DESC').all() as { item_id: number }[];
    return rows.map((row) => row.item_id);
  }

  createPlaylist(name: string, itemIds: number[]): number {
    return transaction(this.db, () => {
      const { id } = this.db
        .prepare('INSERT INTO playlists (name, created_at) VALUES (?, ?) RETURNING id')
        .get(name, Date.now()) as { id: number };
      const add = this.db.prepare('INSERT INTO playlist_items (playlist_id, item_id, position) VALUES (?, ?, ?)');
      itemIds.forEach((itemId, position) => add.run(id, itemId, position));
      return id;
    });
  }

  playlistItems(playlistId: number): LibraryItem[] {
    return this.query(
      'JOIN playlist_items entry ON entry.item_id = item.id WHERE entry.playlist_id = ? ORDER BY entry.position',
      playlistId,
    );
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
  }
}
