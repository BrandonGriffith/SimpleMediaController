import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openDatabase, transaction } from '../src/main/database.ts';

let base: string;
let file: string;
let open: DatabaseSync[];

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'smc-database-'));
  file = path.join(base, 'library.db');
  open = [];
});
afterEach(async () => {
  for (const db of open) if (db.isOpen) db.close();
  await rm(base, { recursive: true });
});

function start() {
  const opened = openDatabase(file);
  open.push(opened.db);
  return opened;
}
const addFolder = (db: DatabaseSync, name: string) =>
  db.prepare("INSERT INTO folders (path, volume) VALUES (?, 'v')").run(name);
const folders = (db: DatabaseSync) =>
  (db.prepare('SELECT path FROM folders ORDER BY id').all() as { path: string }[]).map((row) => row.path);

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
])('a file that was %s is kept aside, never overwritten, and a new library is started', async (_name, damage) => {
  const { db: first } = start();
  addFolder(first, 'one');
  first.close();
  const damaged = damage(await readFile(file));
  await writeFile(file, damaged);

  const { db, notice } = start();
  expect(folders(db)).toEqual([]);
  expect(notice).toContain('damaged');
  const kept = (await readdir(base)).filter((name) => name.startsWith('library damaged'));
  expect(kept).toHaveLength(1);
  expect((await readFile(path.join(base, kept[0]!))).equals(damaged)).toBe(true);
});

test('a leftover journal can’t spoil a new library', async () => {
  await writeFile(`${file}-journal`, 'left over');
  const { db, notice } = start();
  expect(folders(db)).toEqual([]);
  expect(notice).toBeNull();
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
