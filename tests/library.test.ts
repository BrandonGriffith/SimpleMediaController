import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openDatabase } from '../src/main/database.ts';
import type { Drives } from '../src/main/drives.ts';
import { Library } from '../src/main/library.ts';

let base: string;
let db: DatabaseSync;
let library: Library;
/** Pretend drives: folders named E, F and so on, each holding a drive with its own ID. */
let plugged: Map<string, string>;

const drives: Drives = {
  rootOf: (folder) => path.join(base, path.relative(base, folder).split(path.sep)[0]!),
  volumeAt: async (root) => plugged.get(path.basename(root)) ?? null,
  roots: () => ['E', 'F', 'G'].map((letter) => path.join(base, letter)),
};
const at = (...names: string[]) => path.join(base, ...names);

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'smc-library-'));
  plugged = new Map([['E', 'drive-one']]);
  db = openDatabase(at('data', 'library.db'), at('backups')).db;
  library = new Library(db, drives);
});
afterEach(async () => {
  db.close();
  await rm(base, { recursive: true });
});

/** A real WAV file. The seed makes the sound unique; the title is a tag. */
function wav(seed: number, seconds = 1, title?: string): Buffer {
  const chunk = (id: string, data: Buffer) => {
    const header = Buffer.alloc(8);
    header.write(id);
    header.writeUInt32LE(data.length, 4);
    return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
  };
  const format = Buffer.alloc(16);
  format.writeUInt16LE(1, 0);
  format.writeUInt16LE(1, 2);
  format.writeUInt32LE(8000, 4);
  format.writeUInt32LE(8000, 8);
  format.writeUInt16LE(1, 12);
  format.writeUInt16LE(8, 14);
  const parts = [Buffer.from('WAVE'), chunk('fmt ', format)];
  if (title) parts.push(chunk('LIST', Buffer.concat([Buffer.from('INFO'), chunk('INAM', Buffer.from(`${title}\0`))])));
  parts.push(chunk('data', Buffer.alloc(8000 * seconds, seed)));
  return chunk('RIFF', Buffer.concat(parts));
}
async function put(file: string, data: Buffer) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, data);
}
const find = (title: string) => library.items().find((item) => item.title === title);
const titles = () => library.items().map((item) => item.title);
const count = (table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

/** Three songs; "two" is a favorite, in a playlist and in the history. */
async function organized() {
  for (const [seed, name] of ['one', 'two', 'three'].entries()) await put(at('E', 'Music', `${name}.wav`), wav(seed + 1));
  const folder = await library.addFolder(at('E', 'Music'));
  const two = find('two')!.id;
  library.setFavorite(two, true);
  library.recordOpened(two);
  // Uses up the low row numbers, so a playlist entry's number can't be mistaken for an item's.
  library.createPlaylist('Earlier', [two, two, two, two, two]);
  const order = [find('three')!.id, two, find('one')!.id];
  const playlist = library.createPlaylist('Mix', order);
  expect(library.playlistItems(playlist).map((item) => item.id)).toEqual(order);
  return { folder, two, playlist };
}
const playlistNow = (id: number) => library.playlistItems(id).map((item) => `${item.title}: ${item.availability}`);
const whole = ['three: available', 'two: available', 'one: available'];

test('these tests use the database built into Electron', () => {
  expect(process.versions.electron).toBeTruthy();
});

test('removing a folder keeps its favorites, playlists and history, and adding it back restores them', async () => {
  const { folder, two, playlist } = await organized();
  await library.removeFolder(folder);
  expect(library.folders()).toEqual([]);
  expect(library.items()).toMatchObject([{ id: two, favorite: true, availability: 'gone' }]);
  expect(playlistNow(playlist)).toEqual(['three: gone', 'two: gone', 'one: gone']);
  expect(await library.findCopy(two)).toBeNull();

  await library.rescan();
  expect(titles()).toEqual(['two']);

  await library.addFolder(at('E', 'Music'));
  expect(titles()).toEqual(['one', 'three', 'two']);
  expect(find('two')).toMatchObject({ id: two, favorite: true, availability: 'available' });
  expect(playlistNow(playlist)).toEqual(whole);
  expect(library.history()).toEqual([two]);
  expect(count('items')).toBe(3);
});

test('a folder added back under another name, somewhere else, is recognized', async () => {
  const { folder, two, playlist } = await organized();
  await library.removeFolder(folder);
  await mkdir(at('F'));
  plugged.set('F', 'drive-two');
  await rename(at('E', 'Music'), at('F', 'Old songs'));
  await library.addFolder(at('F', 'Old songs'));
  expect(find('two')).toMatchObject({ id: two, favorite: true, availability: 'available' });
  expect(playlistNow(playlist)).toEqual(whole);
  expect(await library.findCopy(two)).toBe(at('F', 'Old songs', 'two.wav'));
});

test('a renamed or moved file is the same item', async () => {
  const { two, playlist } = await organized();
  await mkdir(at('E', 'Music', 'Best'));
  await rename(at('E', 'Music', 'two.wav'), at('E', 'Music', 'Best', 'renamed.wav'));
  await library.rescan();
  expect(find('renamed')).toMatchObject({ id: two, favorite: true, availability: 'available' });
  expect(playlistNow(playlist)).toEqual(['three: available', 'renamed: available', 'one: available']);
  expect(count('items')).toBe(3);
});

test('changing only the capitals in a name keeps one location', async () => {
  const { two } = await organized();
  await put(at('E', 'Music', 'École.wav'), wav(9));
  await library.rescan();
  await rename(at('E', 'Music', 'École.wav'), at('E', 'Music', 'éCOLE.wav'));
  await utimes(at('E', 'Music', 'éCOLE.wav'), 1, 1);
  await rename(at('E', 'Music', 'two.wav'), at('E', 'Music', 'TWO.wav'));
  await library.rescan();
  expect(count('locations')).toBe(4);
  expect(library.items()).toHaveLength(4);
  expect(await library.findCopy(two)).not.toBeNull();
});

test('two files that trade names keep their own favorites', async () => {
  const { two } = await organized();
  await rename(at('E', 'Music', 'two.wav'), at('E', 'Music', 'swap.wav'));
  await rename(at('E', 'Music', 'one.wav'), at('E', 'Music', 'two.wav'));
  await rename(at('E', 'Music', 'swap.wav'), at('E', 'Music', 'one.wav'));
  for (const name of ['one', 'two']) await utimes(at('E', 'Music', `${name}.wav`), 5, 5);
  await library.rescan();
  expect(await library.findCopy(two)).toBe(at('E', 'Music', 'one.wav'));
  expect(library.items().filter((item) => item.favorite).map((item) => item.id)).toEqual([two]);
});

test('the same file in two folders is one item, and either copy can be opened', async () => {
  const { two } = await organized();
  await mkdir(at('E', 'Copies'));
  await copyFile(at('E', 'Music', 'two.wav'), at('E', 'Copies', 'two.wav'));
  await library.addFolder(at('E', 'Copies'));
  expect(count('items')).toBe(3);
  expect(count('locations')).toBe(4);
  await rm(at('E', 'Music', 'two.wav'));
  expect(await library.findCopy(two)).toBe(at('E', 'Copies', 'two.wav'));
  await library.rescan();
  expect(find('two')).toMatchObject({ id: two, availability: 'available' });
});

test('an unplugged drive is offline, not deleted', async () => {
  const { two, playlist } = await organized();
  plugged.clear();
  await library.rescan();
  expect(library.folders()).toMatchObject([{ online: false }]);
  expect(library.items().map((item) => item.availability)).toEqual(['offline', 'offline', 'offline']);
  expect(await library.findCopy(two)).toBeNull();
  plugged.set('E', 'drive-one');
  await library.rescan();
  expect(playlistNow(playlist)).toEqual(whole);
});

test('a drive that returns with another letter is followed', async () => {
  const { folder, two, playlist } = await organized();
  await rename(at('E'), at('G'));
  plugged = new Map([['G', 'drive-one']]);
  await library.rescan();
  expect(library.folders()).toEqual([{ id: folder, path: at('G', 'Music'), online: true }]);
  expect(await library.findCopy(two)).toBe(at('G', 'Music', 'two.wav'));
  expect(playlistNow(playlist)).toEqual(whole);
});

test('a different drive using the old letter is not mistaken for the first', async () => {
  const { two } = await organized();
  await rename(at('E'), at('unplugged'));
  await put(at('E', 'Music', 'other.wav'), wav(7));
  plugged = new Map([['E', 'drive-two']]);
  await library.rescan();
  expect(find('two')).toMatchObject({ availability: 'offline' });
  expect(find('other')).toBeUndefined();

  await library.addFolder(at('E', 'Music'));
  await rename(at('unplugged'), at('F'));
  plugged.set('F', 'drive-one');
  await library.rescan();
  expect(library.folders().map((folder) => folder.path)).toEqual([at('E', 'Music'), at('F', 'Music')]);
  expect(await library.findCopy(two)).toBe(at('F', 'Music', 'two.wav'));
  expect(await library.findCopy(find('other')!.id)).toBe(at('E', 'Music', 'other.wav'));
});

test('two drives that swap letters both stay correct', async () => {
  const { two } = await organized();
  await put(at('F', 'Music', 'other.wav'), wav(7));
  plugged.set('F', 'drive-two');
  await library.addFolder(at('F', 'Music'));
  const other = find('other')!.id;
  await rename(at('E'), at('swap'));
  await rename(at('F'), at('E'));
  await rename(at('swap'), at('F'));
  plugged = new Map([['E', 'drive-two'], ['F', 'drive-one']]);
  await library.rescan();
  expect(await library.findCopy(two)).toBe(at('F', 'Music', 'two.wav'));
  expect(await library.findCopy(other)).toBe(at('E', 'Music', 'other.wav'));
});

test('a drive that goes back to a letter it had before leaves one folder', async () => {
  const { two } = await organized();
  const move = async (from: string, to: string) => {
    await rename(at(from), at(to));
    plugged = new Map([[to, 'drive-one']]);
  };
  await move('E', 'F');
  await library.addFolder(at('F', 'Music'));
  await move('F', 'E');
  await library.rescan();
  expect(library.folders()).toMatchObject([{ path: at('E', 'Music'), online: true }]);
  expect(await library.findCopy(two)).toBe(at('E', 'Music', 'two.wav'));
});

test('editing tags keeps the same item, and older copies still match', async () => {
  const { two } = await organized();
  const original = await readFile(at('E', 'Music', 'two.wav'));
  await put(at('E', 'Music', 'two.wav'), wav(2, 1, 'A better title'));
  await library.rescan();
  expect(find('A better title')).toMatchObject({ id: two, favorite: true, availability: 'available' });
  await put(at('E', 'Backup', 'two.wav'), original);
  await library.addFolder(at('E', 'Backup'));
  expect(count('items')).toBe(3);
});

test('a different file under an old name is a new item, and the old one is remembered', async () => {
  const { two, playlist } = await organized();
  await put(at('E', 'Music', 'two.wav'), wav(8, 3));
  await library.rescan();
  const named = library.items().filter((item) => item.title === 'two');
  expect(named.map(({ favorite, availability }) => ({ favorite, availability }))).toEqual([
    { favorite: true, availability: 'gone' },
    { favorite: false, availability: 'available' },
  ]);
  expect(library.playlistItems(playlist)[1]).toMatchObject({ id: two, availability: 'gone' });
});

test('a playlist keeps the place of a missing file', async () => {
  const { playlist } = await organized();
  const original = await readFile(at('E', 'Music', 'two.wav'));
  await rm(at('E', 'Music', 'two.wav'));
  await library.rescan();
  expect(playlistNow(playlist)).toEqual(['three: available', 'two: gone', 'one: available']);
  await put(at('E', 'Music', 'two.wav'), original);
  await library.rescan();
  expect(playlistNow(playlist)).toEqual(whole);
});

test('everything is still there after closing and reopening', async () => {
  const { two, playlist } = await organized();
  library.setSetting('hideUnavailable', 'yes');
  db.close();
  db = openDatabase(at('data', 'library.db'), at('backups')).db;
  library = new Library(db, drives);
  expect(find('two')).toMatchObject({ id: two, favorite: true });
  expect(playlistNow(playlist)).toEqual(whole);
  expect(library.history()).toEqual([two]);
  expect(library.getSetting('hideUnavailable')).toBe('yes');
});

test('asking for several scans at once adds nothing twice', async () => {
  const { folder } = await organized();
  await Promise.all([library.rescan(), library.addFolder(at('E', 'Music')), library.rescan(), library.addFolder(at('E', 'Music'))]);
  expect(library.folders()).toHaveLength(1);
  expect(library.folders()[0]!.id).toBe(folder);
  expect([count('items'), count('locations')]).toEqual([3, 3]);
});

test('a folder that is not there is refused and not remembered', async () => {
  await expect(library.addFolder(at('E', 'Nothing here'))).rejects.toThrow();
  expect(count('folders')).toBe(0);
});

test('never changes a media file', async () => {
  const { folder } = await organized();
  const look = async () => {
    const names = (await readdir(at('E', 'Music'))).sort();
    return Promise.all(
      names.map(async (name) => {
        const file = at('E', 'Music', name);
        const hash = createHash('sha256').update(await readFile(file)).digest('hex');
        return [name, hash, (await stat(file)).mtimeMs];
      }),
    );
  };
  const before = await look();
  await library.rescan();
  await library.removeFolder(folder);
  await library.addFolder(at('E', 'Music'));
  expect(await look()).toEqual(before);
});
