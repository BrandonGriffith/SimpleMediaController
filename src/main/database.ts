import { existsSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
  -- Numbers are never reused, so a saved picture can't turn up on a later item.
  CREATE TABLE items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT,
    album TEXT,
    duration REAL,
    file_name TEXT NOT NULL,
    size INTEGER NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL
  );
  -- An item keeps its old fingerprints when its tags are edited, so older copies still match.
  CREATE TABLE fingerprints (
    fingerprint TEXT PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE
  );
  CREATE INDEX fingerprints_by_item ON fingerprints(item_id);
  CREATE TABLE folders (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL COLLATE NOCASE,
    volume TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    online INTEGER NOT NULL DEFAULT 1,
    -- Two drives can take turns using one letter, so a path alone isn't enough.
    UNIQUE (path, volume)
  );
  CREATE TABLE locations (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    relative_path TEXT NOT NULL,
    size INTEGER NOT NULL,
    modified_ms INTEGER NOT NULL,
    present INTEGER NOT NULL DEFAULT 1,
    UNIQUE (folder_id, relative_path)
  );
  CREATE INDEX locations_by_item ON locations(item_id);
  CREATE TABLE playlists (id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE TABLE playlist_items (
    id INTEGER PRIMARY KEY,
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    position INTEGER NOT NULL
  );
  CREATE INDEX playlist_items_in_order ON playlist_items(playlist_id, position);
  CREATE INDEX playlist_items_by_item ON playlist_items(item_id);
  CREATE TABLE history (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    opened_at INTEGER NOT NULL
  );
  CREATE INDEX history_by_item ON history(item_id);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** The sketch tells a tag edit from another recording. Rows with the same play were played as one list. */
const SECOND = `
  CREATE TABLE sketches (
    item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    sketch BLOB NOT NULL
  );
  ALTER TABLE history ADD COLUMN play INTEGER;
  UPDATE history SET play = list.first
    FROM (SELECT opened_at, min(id) AS first FROM history GROUP BY opened_at HAVING count(*) > 1) AS list
    WHERE list.opened_at = history.opened_at;
`;

/** Track and disc numbers keep an album in order. Songs are read again at the next scan to find them. */
const THIRD = `
  ALTER TABLE items ADD COLUMN album_artist TEXT;
  ALTER TABLE items ADD COLUMN track INTEGER;
  ALTER TABLE items ADD COLUMN disc INTEGER;
  UPDATE locations SET modified_ms = -1 WHERE item_id IN (SELECT id FROM items WHERE kind = 'music');
`;

/** Each one brings a library from the version before it to the next. Only ever add to the end. */
const VERSIONS = [SCHEMA, SECOND, THIRD];

export function transaction<Result>(db: DatabaseSync, work: () => Result): Result {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

class DamagedError extends Error {}

/** SQLITE_CORRUPT and SQLITE_NOTADB. Anything else, such as a locked file, is not damage. */
function isDamage(error: unknown): boolean {
  if (error instanceof DamagedError) return true;
  const code = (error as { errcode?: number }).errcode;
  return code !== undefined && [11, 26].includes(code & 0xff);
}

function openChecked(file: string, create = false): DatabaseSync {
  const db = new DatabaseSync(file);
  try {
    const check = db.prepare('PRAGMA integrity_check(1)').get() as { integrity_check: string };
    if (check.integrity_check !== 'ok') throw new DamagedError(check.integrity_check);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;');
    const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version > VERSIONS.length) throw new Error('This library was saved by a newer version of the app.');
    // An emptied file looks like a brand new one. Only a file we are creating may be empty.
    if (version === 0 && !create) throw new DamagedError('The library is empty.');
    if (version < VERSIONS.length) {
      transaction(db, () => {
        for (const step of VERSIONS.slice(version)) db.exec(step);
        db.exec(`PRAGMA user_version = ${VERSIONS.length}`);
      });
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export interface OpenedDatabase {
  db: DatabaseSync;
  notice: string | null;
}

function setAside(file: string): void {
  const aside = file.replace(/\.db$/, ` damaged ${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  // The journal goes too: SQLite would apply a leftover one to whatever file takes this name.
  for (const suffix of ['', '-journal']) if (existsSync(file + suffix)) renameSync(file + suffix, aside + suffix);
}

/** Opens the library. A damaged file is set aside, never overwritten, and a new one is started. */
export function openDatabase(file: string): OpenedDatabase {
  mkdirSync(path.dirname(file), { recursive: true });
  if (!existsSync(file)) {
    // A journal left without its library would be applied to the new one.
    setAside(file);
    return { db: openChecked(file, true), notice: null };
  }
  try {
    return { db: openChecked(file), notice: null };
  } catch (error) {
    if (!isDamage(error)) throw error;
  }
  setAside(file);
  return {
    db: openChecked(file, true),
    notice: 'The library file was damaged, so a new one was started. The damaged file was kept in the profile’s folder.',
  }
}
