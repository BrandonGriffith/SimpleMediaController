import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { backUp, backupFile, backupsIn, hasBackupOf, openDatabase, restoreBackup, saveCopy, transaction } from '../src/main/database.ts';

let base: string;
let file: string;
let backups: string;
let open: DatabaseSync[];

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'smc-database-'));
  file = path.join(base, 'library.db');
  backups = path.join(base, 'backups');
  open = [];
});
afterEach(async () => {
  for (const db of open) if (db.isOpen) db.close();
  await rm(base, { recursive: true });
});

function start() {
  const opened = openDatabase(file, backups);
  open.push(opened.db);
  return opened;
}
const addFolder = (db: DatabaseSync, name: string) =>
  db.prepare("INSERT INTO folders (path, volume) VALUES (?, 'v')").run(name);
const folders = (db: DatabaseSync) =>
  (db.prepare('SELECT path FROM folders ORDER BY id').all() as { path: string }[]).map((row) => row.path);

/** A library with one folder, backed up on the given days, then closed. */
function backedUp(...days: string[]) {
  const { db } = start();
  for (const day of days) {
    addFolder(db, day);
    backUp(db, backups, new Date(`${day}T12:00:00`));
  }
  db.close();
}

test('a chosen backup replaces the library, and only a good one', async () => {
  backedUp('2026-03-01', '2026-03-02');
  expect(backupsIn(backups).map((backup) => backup.date)).toEqual(['2026-03-02', '2026-03-01']);
  for (const wrong of ['../library', '2026-03-03', 'nope', 7]) expect(() => backupFile(backups, wrong)).toThrow('no longer exists');

  await writeFile(`${file}-journal`, 'left over');
  restoreBackup(file, backupFile(backups, '2026-03-01'));
  expect(existsSync(`${file}-journal`)).toBe(false);
  expect(folders(start().db)).toEqual(['2026-03-01']);
  open.pop()!.close();

  await writeFile(path.join(backups, 'library 2026-03-02.db'), 'not a library');
  expect(() => restoreBackup(file, backupFile(backups, '2026-03-02'))).toThrow('can’t be used');
  expect(folders(start().db)).toEqual(['2026-03-01']);
  expect(existsSync(`${file}.restoring`)).toBe(false);
});

test('whether a day’s backup was saved', () => {
  const { db } = start();
  addFolder(db, 'one');
  const day = new Date('2026-04-02T09:00:00');
  expect(hasBackupOf(backups, day)).toBe(false);
  backUp(db, backups, day);
  expect(hasBackupOf(backups, day)).toBe(true);
  expect(hasBackupOf(backups, new Date('2026-04-03T09:00:00'))).toBe(false);
});

test('a saved copy can be put back, which undoes a restore', () => {
  const { db } = start();
  addFolder(db, 'before');
  backUp(db, backups, new Date('2026-04-01T12:00:00'));
  addFolder(db, 'after');
  const copy = path.join(path.dirname(file), 'library before restore.db');
  saveCopy(db, copy);
  db.close();
  restoreBackup(file, backupFile(backups, '2026-04-01'));
  expect(folders(start().db)).toEqual(['before']);
  for (const each of open) if (each.isOpen) each.close();
  restoreBackup(file, copy);
  expect(folders(start().db)).toEqual(['before', 'after']);
});

test('a restored backup carries on numbering items from the library, and names the items it dropped', () => {
  const { db } = start();
  addFolder(db, 'one');
  const add = db.prepare("INSERT INTO items (kind, title, file_name, size, added_at) VALUES ('music', ?, 'x', 1, 0) RETURNING id");
  const first = (add.get('first') as { id: number }).id;
  backUp(db, backups, new Date('2026-04-01T12:00:00'));
  const later = [(add.get('second') as { id: number }).id, (add.get('third') as { id: number }).id];
  db.prepare('DELETE FROM items WHERE id = ?').run(later[1]!);
  db.close();

  expect(restoreBackup(file, backupFile(backups, '2026-04-01'))).toEqual([later[0]]);
  const restored = start().db;
  const next = (restored.prepare("INSERT INTO items (kind, title, file_name, size, added_at) VALUES ('music', 'new', 'x', 1, 0) RETURNING id").get() as { id: number }).id;
  expect(next).toBeGreaterThan(later[1]!);
  expect(first).toBeLessThan(later[0]!);
});

test('a change that fails halfway is undone completely', () => {
  const { db } = start();
  expect(() =>
    transaction(db, () => {
      addFolder(db, 'half');
      throw new Error('stop');
    }),
  ).toThrow('stop');
  expect(folders(db)).toEqual([]);
});

test('a crash in the middle of a save loses only that save', async () => {
  const { db } = start();
  addFolder(db, 'kept');
  db.close();

  // Another program starts a big save, gets part of it onto the disk, and is killed.
  const script = path.join(base, 'crash.mjs');
  await writeFile(
    script,
    `import { DatabaseSync } from 'node:sqlite';
     const db = new DatabaseSync(process.argv[2]);
     db.exec('PRAGMA cache_size = 1; BEGIN IMMEDIATE');
     db.exec("UPDATE folders SET path = 'broken'");
     const add = db.prepare("INSERT INTO folders (path, volume) VALUES (?, 'v')");
     for (let n = 0; n < 20000; n += 1) add.run('half-saved ' + n);
     console.log('ready');
     setInterval(() => {}, 1000);`,
  );
  const child = spawn(process.execPath, [script, file], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  await new Promise<void>((resolve, reject) => {
    child.stdout.once('data', () => resolve());
    child.once('exit', () => reject(new Error('The crash script stopped early.')));
  });
  const gone = new Promise((resolve) => child.once('close', resolve));
  child.kill('SIGKILL');
  await gone;
  expect(existsSync(`${file}-journal`)).toBe(true);
  expect((await readFile(file)).includes('half-saved')).toBe(true);

  const { db: after, notice } = start();
  expect(folders(after)).toEqual(['kept']);
  expect(notice).toBeNull();
});

test.each([
  ['overwritten with junk', () => Buffer.from('not a database '.repeat(500))],
  ['emptied', () => Buffer.alloc(0)],
  ['cut short', (data: Buffer) => data.subarray(0, data.length / 2)],
  ['scrambled in the middle', (data: Buffer) => Buffer.from(data).fill(0xff, 4096, data.length - 4096)],
])('a file that was %s is set aside and the newest backup is used', async (_name, damage) => {
  backedUp('2026-01-01', '2026-01-02');
  const damaged = damage(await readFile(file));
  await writeFile(file, damaged);

  const { db, notice } = start();
  expect(folders(db)).toEqual(['2026-01-01', '2026-01-02']);
  expect(notice).toContain('2026-01-02');
  const kept = (await readdir(base)).filter((name) => name.startsWith('library damaged'));
  expect(kept).toHaveLength(1);
  expect((await readFile(path.join(base, kept[0]!))).equals(damaged)).toBe(true);
});

test('a damaged backup is passed over for an older good one', async () => {
  backedUp('2026-01-01', '2026-01-02');
  await writeFile(file, 'junk'.repeat(2000));
  await writeFile(path.join(backups, 'library 2026-01-02.db'), 'junk'.repeat(2000));
  const { db, notice } = start();
  expect(folders(db)).toEqual(['2026-01-01']);
  expect(notice).toContain('2026-01-01');
});

test('a damaged file with no backup is kept, and the user is told', async () => {
  await writeFile(file, 'junk'.repeat(2000));
  const { db, notice } = start();
  expect(folders(db)).toEqual([]);
  expect(notice).toContain('no backup');
  expect((await readdir(base)).some((name) => name.startsWith('library damaged'))).toBe(true);
});

test('a missing file is restored, and a leftover journal can’t spoil it', async () => {
  backedUp('2026-01-01');
  await rm(file);
  await writeFile(`${file}-journal`, 'left over');
  const { db, notice } = start();
  expect(folders(db)).toEqual(['2026-01-01']);
  expect(notice).toContain('missing');
  expect(existsSync(`${file}-journal`)).toBe(false);
});

test('a library from the first version is brought up to date and keeps everything', () => {
  const { db } = start();
  db.exec(`
    DROP TABLE sketches;
    ALTER TABLE history DROP COLUMN play;
    ALTER TABLE items DROP COLUMN album_artist;
    ALTER TABLE items DROP COLUMN track;
    ALTER TABLE items DROP COLUMN disc;
    PRAGMA user_version = 1;
    INSERT INTO items (id, kind, title, file_name, size, added_at) VALUES (1, 'music', 'a', 'a.mp3', 1, 1), (2, 'music', 'b', 'b.mp3', 1, 1);
    INSERT INTO history (id, item_id, opened_at) VALUES (1, 1, 5), (2, 1, 9), (3, 2, 9), (4, 2, 12);`);
  db.close();
  const { db: after, notice } = start();
  expect(notice).toBeNull();
  expect(after.prepare('SELECT id, play FROM history ORDER BY id').all().map((row) => [row.id, row.play])).toEqual([
    [1, null], [2, 2], [3, 2], [4, null],
  ]);
  expect(after.prepare('SELECT count(*) AS n FROM sketches').get()).toEqual({ n: 0 });
});

test('songs from before track numbers are read again at the next scan, and videos are not', () => {
  const { db } = start();
  db.exec(`
    ALTER TABLE items DROP COLUMN album_artist;
    ALTER TABLE items DROP COLUMN track;
    ALTER TABLE items DROP COLUMN disc;
    PRAGMA user_version = 2;
    INSERT INTO items (id, kind, title, file_name, size, added_at) VALUES (1, 'music', 'a', 'a.mp3', 1, 1), (2, 'video', 'b', 'b.mp4', 1, 1);
    INSERT INTO folders (id, path, volume) VALUES (1, 'D:\\Media', 'x');
    INSERT INTO locations (item_id, folder_id, relative_path, size, modified_ms) VALUES (1, 1, 'a.mp3', 1, 50), (2, 1, 'b.mp4', 1, 50);`);
  db.close();
  const { db: after, notice } = start();
  expect(notice).toBeNull();
  expect(after.prepare('SELECT item_id, modified_ms FROM locations ORDER BY item_id').all().map((row) => [row.item_id, row.modified_ms])).toEqual([
    [1, -1], [2, 50],
  ]);
  expect(after.prepare('SELECT album_artist, track, disc FROM items WHERE id = 1').get()).toEqual({ album_artist: null, track: null, disc: null });
});

test('a library from a newer version is left alone', async () => {
  const { db } = start();
  db.exec('PRAGMA user_version = 99');
  db.close();
  const before = await readFile(file);
  expect(() => start()).toThrow('newer version');
  expect((await readFile(file)).equals(before)).toBe(true);
});

test('keeps the newest 14 daily backups and leaves other files alone', async () => {
  const days = Array.from({ length: 16 }, (_, n) => `2026-01-${String(n + 1).padStart(2, '0')}`);
  backedUp(days[0]!);
  await writeFile(path.join(backups, 'my notes.txt'), 'mine');
  const { db } = start();
  for (const day of days) backUp(db, backups, new Date(`${day}T12:00:00`));
  const names = (await readdir(backups)).sort();
  expect(names).toEqual([...days.slice(2).map((day) => `library ${day}.db`), 'my notes.txt']);
});

test('an empty library never replaces a backup', async () => {
  backedUp('2026-01-01');
  const empty = openDatabase(path.join(base, 'empty.db'), path.join(base, 'none')).db;
  open.push(empty);
  expect(backUp(empty, backups, new Date('2026-01-01T12:00:00'))).toBe(false);
  expect(await readdir(backups)).toEqual(['library 2026-01-01.db']);
});
