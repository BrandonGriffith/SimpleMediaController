import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openDatabase } from '../src/main/database.ts';
import type { Drives } from '../src/main/drives.ts';
import { Library } from '../src/main/library.ts';

/** Short, so that scanning files the tests just made isn't slow. */
const SETTLE_MS = 20;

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
  db = openDatabase(at('data', 'library.db')).db;
  library = new Library(db, drives, SETTLE_MS);
});
afterEach(async () => {
  db.close();
  await rm(base, { recursive: true });
});

/** Noise, because real recordings hardly ever repeat themselves. */
function noise(seed: number, length: number): Buffer {
  const sound = Buffer.alloc(length);
  for (let at = 0, state = seed * 7919 + 1; at < length; at += 1) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    sound[at] = state >>> 16;
  }
  return sound;
}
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
  parts.push(chunk('data', noise(seed, 8000 * seconds)));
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
  library.setFavorite([two], true);
  library.recordOpened(two);
  // Uses up the low row numbers, so a playlist entry's number can't be mistaken for an item's.
  library.createPlaylist('Earlier', [two, two, two, two, two]);
  const order = [find('three')!.id, two, find('one')!.id];
  const playlist = library.createPlaylist('Mix', order);
  expect(itemsIn(playlist)).toEqual(order);
  return { folder, two, playlist };
}
const entriesOf = (id: number) => library.playlists().find((playlist) => playlist.id === id)!.entries;
const itemsIn = (id: number) => entriesOf(id).map((entry) => entry.itemId);
const byId = (id: number) => library.items().find((item) => item.id === id);
const playlistNow = (id: number) => itemsIn(id).map((itemId) => `${byId(itemId)!.title}: ${byId(itemId)!.availability}`);
const opened = () => library.history().flatMap((entry) => entry.itemIds);
const whole = ['three: available', 'two: available', 'one: available'];

test('these tests use the database built into Electron', () => {
  expect(process.versions.electron).toBeTruthy();
});

test('reading again only the items a change touched gives the same list as reading them all', async () => {
  const { folder } = await organized();
  await put(at('E', 'Music', 'four.wav'), wav(9));
  await library.rescan();
  const four = find('four')!.id;
  let list = library.items();
  const kept = list.find((item) => item.title === 'one');

  library.setFavorite([four], true);
  list = library.itemsUpdated(list, [four]);
  expect(list).toEqual(library.items());
  // Untouched items stay the same objects.
  expect(list.find((item) => item.title === 'one')).toBe(kept);

  await library.removeFolder(folder);
  list = library.items();
  expect(list.map((item) => item.title)).toContain('four');
  // Gone, and no longer a favorite: nothing needs it in the list any more.
  library.setFavorite([four], false);
  list = library.itemsUpdated(list, [four]);
  expect(list).toEqual(library.items());
  expect(list.map((item) => item.title)).not.toContain('four');
  expect(library.itemsUpdated(list, [999])).toEqual(list);
});

test('a removed folder can be put back', async () => {
  const { folder } = await organized();
  await library.removeFolder(folder);
  await library.restoreFolder(folder);
  expect(library.folders().map((each) => each.id)).toEqual([folder]);
  expect(library.items().every((item) => item.availability === 'available')).toBe(true);
  await expect(library.restoreFolder(999)).rejects.toThrow('no longer in the library');
});

test('removing a folder keeps its favorites, playlists and history, and adding it back restores them', async () => {
  const { folder, two, playlist } = await organized();
  await library.removeFolder(folder);
  expect(library.folders()).toEqual([]);
  expect(library.items().map(({ title, favorite, availability }) => [title, favorite, availability])).toEqual([
    ['one', false, 'gone'],
    ['three', false, 'gone'],
    ['two', true, 'gone'],
  ]);
  expect(opened()).toEqual([two]);
  expect(playlistNow(playlist)).toEqual(['three: gone', 'two: gone', 'one: gone']);
  expect(await library.findCopy(two)).toBeNull();

  await library.rescan();
  await library.rescan(folder);
  expect(library.items().map((item) => item.availability)).toEqual(['gone', 'gone', 'gone']);

  await library.addFolder(at('E', 'Music'));
  expect(titles()).toEqual(['one', 'three', 'two']);
  expect(find('two')).toMatchObject({ id: two, favorite: true, availability: 'available' });
  expect(playlistNow(playlist)).toEqual(whole);
  expect(opened()).toEqual([two]);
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

test('a different song of the same length never takes over a favorite', async () => {
  const { two } = await organized();
  await rename(at('E', 'Music', 'two.wav'), at('E', 'Music', 'two old.wav'));
  await put(at('E', 'Music', 'two.wav'), wav(99));
  await library.rescan();
  expect(library.items()).toHaveLength(4);
  expect(path.basename((await library.findCopy(two))!)).toBe('two old.wav');
  expect(library.items().filter((item) => item.favorite).map((item) => item.id)).toEqual([two]);

  await put(at('E', 'Music', 'two old.wav'), wav(98));
  await library.rescan();
  expect(byId(two)).toMatchObject({ favorite: true, availability: 'gone' });
});

test('files from an earlier version get a sketch, so editing their tags still works', async () => {
  const { two } = await organized();
  db.exec('DELETE FROM sketches');
  await library.rescan();
  expect(count('sketches')).toBe(3);
  await put(at('E', 'Music', 'two.wav'), wav(2, 1, 'A better title'));
  await library.rescan();
  expect(find('A better title')).toMatchObject({ id: two, favorite: true });
});

test('names media files it doesn’t list', async () => {
  await put(at('E', 'Music', 'Books', 'story.aax'), Buffer.from('x'));
  await put(at('E', 'Music', 'notes.txt'), Buffer.from('x'));
  const folder = await library.addFolder(at('E', 'Music'));
  expect(library.unsupported()).toEqual({ count: 1, paths: [at('E', 'Music', 'Books', 'story.aax')] });
  await library.removeFolder(folder);
  expect(library.unsupported().count).toBe(0);
});

test('names files and folders Windows won’t let it read, until they can be read', async () => {
  await organized();
  const locked = at('E', 'Music', 'locked.wav');
  const folder = at('E', 'Music', 'Private');
  await put(locked, wav(7));
  await put(path.join(folder, 'inner.wav'), wav(8));
  const deny = (target: string, rights: string) => execFileSync('icacls', [target, '/deny', `${os.userInfo().username}:${rights}`]);
  const allow = (target: string) => execFileSync('icacls', [target, '/remove:d', os.userInfo().username]);
  deny(locked, '(R)');
  deny(folder, '(OI)(CI)(R)');
  try {
    await library.rescan();
    expect(library.unreadable()).toEqual({ count: 2, paths: [locked, folder] });
    expect(titles()).not.toContain('locked');
  } finally {
    allow(locked);
    allow(folder);
  }
  await library.rescan();
  expect(library.unreadable().count).toBe(0);
  expect(titles()).toEqual(expect.arrayContaining(['locked', 'inner']));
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
  expect(itemsIn(playlist)[1]).toBe(two);
  expect(byId(two)).toMatchObject({ availability: 'gone' });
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
  db = openDatabase(at('data', 'library.db')).db;
  library = new Library(db, drives, SETTLE_MS);
  expect(find('two')).toMatchObject({ id: two, favorite: true });
  expect(playlistNow(playlist)).toEqual(whole);
  expect(opened()).toEqual([two]);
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

test('items that are gone are listed only if a favorite, playlist or the history needs them', async () => {
  for (const [seed, name] of ['plain', 'loved', 'listed', 'opened'].entries()) await put(at('E', 'Music', `${name}.wav`), wav(seed + 1));
  const folder = await library.addFolder(at('E', 'Music'));
  library.setFavorite([find('loved')!.id], true);
  library.createPlaylist('Mix', [find('listed')!.id]);
  library.recordOpened(find('opened')!.id);
  await library.removeFolder(folder);
  expect(titles()).toEqual(['listed', 'loved', 'opened']);
  library.clearHistory();
  expect(library.history()).toEqual([]);
  expect(titles()).toEqual(['listed', 'loved']);
});

test('items have their length and when they were added', async () => {
  const before = Date.now();
  await put(at('E', 'Music', 'long.wav'), wav(1, 3));
  await library.addFolder(at('E', 'Music'));
  const { id, size, duration, addedAt } = find('long')!;
  expect(duration).toBeCloseTo(3);
  expect(addedAt).toBeGreaterThanOrEqual(before);
  expect(addedAt).toBeLessThanOrEqual(Date.now());
  expect(library.pictureInfo(id)).toEqual({ id, kind: 'music', size, duration });
  expect(library.pictureInfo(999)).toBeNull();
  expect(library.pictureInfo('1' as never)).toBeNull();
});

/** Songs named 10 to 59: enough for two batches. */
async function fifty() {
  for (let n = 10; n < 60; n += 1) await put(at('E', 'Music', `${n}.wav`), wav(n));
}
/** Makes the next scan read all fifty again. */
async function touchFifty() {
  for (let n = 10; n < 60; n += 1) await utimes(at('E', 'Music', `${n}.wav`), 5, 5);
}

test('files appear in batches while a scan is still going', async () => {
  await fifty();
  await put(at('E', 'Music', 'last.wav'), wav(99));
  const seen: number[] = [];
  library.onProgress = () => {
    expect(db.isTransaction).toBe(false);
    seen.push(library.items().length);
  };
  await library.addFolder(at('E', 'Music'));
  expect(seen).toEqual([25, 50, 51]);
  await library.rescan();
  expect(seen).toHaveLength(3);
});

test('a file moved during a big change is never shown as gone', async () => {
  const { two } = await organized();
  await fifty();
  await rename(at('E', 'Music', 'two.wav'), at('E', 'Music', 'zz.wav'));
  const during: (string | undefined)[] = [];
  library.onProgress = () => during.push(byId(two)?.availability);
  await library.rescan();
  expect(during).toEqual(['available', 'available', 'available']);
  expect(await library.findCopy(two)).toBe(at('E', 'Music', 'zz.wav'));
});

test('trading names works even when the two files are saved in different batches', async () => {
  await fifty();
  await library.addFolder(at('E', 'Music'));
  const [first, last] = [find('10')!.id, find('59')!.id];
  await rename(at('E', 'Music', '10.wav'), at('E', 'Music', 'swap.wav'));
  await rename(at('E', 'Music', '59.wav'), at('E', 'Music', '10.wav'));
  await rename(at('E', 'Music', 'swap.wav'), at('E', 'Music', '59.wav'));
  await touchFifty();
  await library.rescan();
  expect(await library.findCopy(first)).toBe(at('E', 'Music', '59.wav'));
  expect(await library.findCopy(last)).toBe(at('E', 'Music', '10.wav'));
  expect([count('items'), count('locations')]).toEqual([50, 50]);
});

test('closing the library during a scan keeps whole batches and marks nothing missing', async () => {
  const { two } = await organized();
  await fifty();
  await rm(at('E', 'Music', 'two.wav'));
  library.onProgress = () => db.close();
  const scans = await Promise.allSettled([library.rescan(), library.rescan(), library.checkDrives()]);
  expect(scans.map((scan) => scan.status)).toEqual(['rejected', 'rejected', 'rejected']);

  db = openDatabase(at('data', 'library.db')).db;
  library = new Library(db, drives, SETTLE_MS);
  expect([count('items'), count('locations')]).toEqual([28, 28]);
  expect(byId(two)).toMatchObject({ favorite: true, availability: 'available' });
  await library.rescan();
  expect([count('items'), count('locations')]).toEqual([53, 53]);
  expect(byId(two)).toMatchObject({ favorite: true, availability: 'gone' });
});

test('forgetting items during a scan that is finding them again does no harm', async () => {
  await fifty();
  await library.addFolder(at('E', 'Music'));
  library.createPlaylist('All', library.items().map((item) => item.id));
  await rename(at('E', 'Music'), at('E', 'away'));
  await mkdir(at('E', 'Music'));
  await library.rescan();
  expect(library.items().map((item) => item.availability)).toEqual(Array(50).fill('gone'));
  await rm(at('E', 'Music'), { recursive: true });
  await rename(at('E', 'away'), at('E', 'Music'));
  await touchFifty();
  await rm(at('E', 'Music', '35.wav'));
  library.onProgress = () => {
    library.onProgress = null;
    library.forgetItems(library.items().filter((item) => item.availability === 'gone').map((item) => item.id));
  };
  await library.rescan();
  expect(library.items().map((item) => item.availability)).toEqual(Array(49).fill('available'));
  expect([count('items'), count('locations'), count('playlist_items')]).toEqual([49, 49, 25]);
});

test('one folder can be scanned alone', async () => {
  const { folder } = await organized();
  await put(at('E', 'Other', 'four.wav'), wav(4));
  await library.addFolder(at('E', 'Other'));
  await put(at('E', 'Music', 'five.wav'), wav(5));
  await put(at('E', 'Other', 'six.wav'), wav(6));
  await library.rescan(folder);
  expect(titles()).toEqual(['five', 'four', 'one', 'three', 'two']);
});

test('checking drives notices one that was unplugged and one that came back', async () => {
  const { two } = await organized();
  expect(await library.checkDrives()).toBe(false);

  plugged.clear();
  expect(await library.checkDrives()).toBe(true);
  expect(byId(two)).toMatchObject({ availability: 'offline' });
  expect(await library.checkDrives()).toBe(false);

  await put(at('E', 'Music', 'new.wav'), wav(9));
  plugged.set('E', 'drive-one');
  expect(await library.checkDrives()).toBe(true);
  expect(byId(two)).toMatchObject({ availability: 'available' });
  expect(find('new')).toBeDefined();
  expect(await library.checkDrives()).toBe(false);
});

test('checking drives follows one to a new letter, and leaves removed folders alone', async () => {
  const { folder, two } = await organized();
  await rename(at('E'), at('G'));
  plugged = new Map([['G', 'drive-one']]);
  expect(await library.checkDrives()).toBe(true);
  expect(await library.findCopy(two)).toBe(at('G', 'Music', 'two.wav'));
  await library.removeFolder(folder);
  plugged.clear();
  expect(await library.checkDrives()).toBe(false);
});

test('favorites can be set for several items at once', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  library.setFavorite([one, find('three')!.id], true);
  expect(library.items().map((item) => item.favorite)).toEqual([true, true, true]);
  library.setFavorite([one, two], false);
  expect(library.items().filter((item) => item.favorite).map((item) => item.title)).toEqual(['three']);
});

test('playlists can be created, renamed, added to and deleted', async () => {
  const { two, playlist } = await organized();
  const one = find('one')!.id;
  const tenth = library.createPlaylist('  Mix 10 ', []);
  const second = library.createPlaylist('mix 2', []);
  expect(library.playlists().map((each) => each.name)).toEqual(['Earlier', 'Mix', 'mix 2', 'Mix 10']);

  library.addToPlaylist(second, [two, one, two]);
  library.addToPlaylist(second, [one]);
  expect(itemsIn(second)).toEqual([two, one, two, one]);
  library.renamePlaylist(second, ' Best ');
  expect(library.playlists().map((each) => each.name)).toEqual(['Best', 'Earlier', 'Mix', 'Mix 10']);

  library.deletePlaylist(second);
  expect(library.playlists().map((each) => each.id)).not.toContain(second);
  expect(itemsIn(tenth)).toEqual([]);
  expect(playlistNow(playlist)).toEqual(whole);
  expect(count('items')).toBe(3);
});

test('removing one copy of a repeated song leaves the others, and new ones still go last', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  const list = library.createPlaylist('Repeats', [two, one, two]);
  const [first, middle, last] = entriesOf(list).map((entry) => entry.id);
  library.removeFromPlaylist(list, [first!]);
  expect(entriesOf(list)).toEqual([{ id: middle, itemId: one }, { id: last, itemId: two }]);
  library.addToPlaylist(list, [one]);
  expect(itemsIn(list)).toEqual([one, two, one]);

  const other = library.createPlaylist('Other', [two]);
  library.removeFromPlaylist(other, [middle!]);
  expect(itemsIn(list)).toEqual([one, two, one]);
});

test('reordering takes exactly the current entries', async () => {
  const { two, playlist } = await organized();
  const list = library.createPlaylist('Repeats', [two, find('one')!.id, two]);
  const [a, b, c] = entriesOf(list).map((entry) => entry.id) as [number, number, number];
  library.reorderPlaylist(list, [c, a, b]);
  expect(entriesOf(list).map((entry) => entry.id)).toEqual([c, a, b]);
  const foreign = entriesOf(playlist)[0]!.id;
  for (const wrong of [[c, a], [c, a, a], [c, a, b, b], [c, a, foreign], []]) {
    expect(() => library.reorderPlaylist(list, wrong)).toThrow('has changed');
  }
  expect(entriesOf(list).map((entry) => entry.id)).toEqual([c, a, b]);
});

test('bad names, unknown numbers and wrong types are refused and change nothing', async () => {
  const { two, playlist } = await organized();
  const everything = () => JSON.stringify([library.folders(), library.items(), library.playlists(), library.history()]);
  const before = everything();
  const bad = (value: unknown) => value as never;
  for (const name of ['', '   ', 'x'.repeat(201), bad(null), bad(5)]) {
    expect(() => library.createPlaylist(name, [])).toThrow(/name/);
    expect(() => library.renamePlaylist(playlist, name)).toThrow(/name/);
  }
  expect(() => library.renamePlaylist(999, 'New')).toThrow('no longer exists');
  expect(() => library.deletePlaylist(999)).toThrow('no longer exists');
  expect(() => library.addToPlaylist(999, [two])).toThrow('no longer exists');
  expect(() => library.removeFromPlaylist(999, [])).toThrow('no longer exists');
  expect(() => library.reorderPlaylist(999, [])).toThrow('no longer exists');
  expect(() => library.createPlaylist('New', [two, 999])).toThrow('no longer in the library');
  expect(() => library.addToPlaylist(playlist, [two, 999])).toThrow('no longer in the library');
  expect(() => library.recordOpened(999)).toThrow('no longer in the library');
  expect(() => library.recordOpened([two, 999])).toThrow('no longer in the library');
  expect(() => library.restoreToPlaylist(999, [])).toThrow('no longer exists');
  expect(() => library.restoreToPlaylist(playlist, [{ itemId: two, at: 0 }, { itemId: 999, at: 1 }])).toThrow('no longer in the library');
  for (const places of [bad(null), [bad(null)], [bad({ itemId: two })], [{ itemId: two, at: -1 }], [{ itemId: two, at: 0.5 }]]) {
    expect(() => library.restoreToPlaylist(playlist, places)).toThrow('Please try again');
  }
  expect(() => library.setFavorite([two], bad('no'))).toThrow('Please try again');
  for (const ids of [bad('1'), bad(null), bad({ length: 1 }), [bad('1')], [1.5], [NaN], [bad(null)], [bad([1])]]) {
    expect(() => library.setFavorite(ids, false)).toThrow('Please try again');
    expect(() => library.createPlaylist('New', ids)).toThrow('Please try again');
    expect(() => library.addToPlaylist(playlist, ids)).toThrow('Please try again');
    expect(() => library.removeFromPlaylist(playlist, ids)).toThrow('Please try again');
    expect(() => library.reorderPlaylist(playlist, ids)).toThrow('Please try again');
    expect(() => library.forgetItems(ids)).toThrow('Please try again');
    expect(() => library.recordOpened(ids)).toThrow('Please try again');
    expect(() => library.deletePlaylist(bad(ids))).toThrow('Please try again');
    expect(() => library.linkItems(bad(ids), two)).toThrow('Please try again');
    await expect(library.findCopy(bad(ids))).rejects.toThrow('Please try again');
    await expect(library.removeFolder(bad(ids))).rejects.toThrow('Please try again');
  }
  expect(everything()).toBe(before);
});

test('the history is newest first and can be limited', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  library.recordOpened(one);
  library.recordOpened(two);
  expect(opened()).toEqual([two, one, two]);
  expect(library.history(2).map((entry) => entry.itemIds)).toEqual([[two], [one]]);
  expect(library.history()[0]!.openedAt).toBeGreaterThan(0);
  expect(library.historyPage(2).older).toBe(true);
  expect(library.historyPage(3).older).toBe(false);
});

test('older plays are shown when asked for, and the items they need come with them', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  library.recordOpened(one);
  for (let times = 0; times < 500; times += 1) library.recordOpened(two);
  expect(library.historyPage()).toMatchObject({ older: true });
  expect(library.history()).toHaveLength(500);
  expect(opened()).not.toContain(one);
  library.showOlderHistory();
  expect(library.historyPage()).toMatchObject({ older: false });
  expect(opened()).toContain(one);
  // Nothing more to show, so it stays as it is.
  library.showOlderHistory();
  expect(library.history()).toHaveLength(502);
});

test('copies of many items are found at once, in the order asked', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  await rm(at('E', 'Music', 'two.wav'));
  expect(await library.findCopies([one, 999, two, one])).toEqual([at('E', 'Music', 'one.wav'), null, null, at('E', 'Music', 'one.wav')]);
  expect(await library.findCopies([one], () => false)).toEqual([null]);
});

test('two playlists can’t share a name, whatever the capitals', async () => {
  await organized();
  const best = library.createPlaylist('Best', []);
  expect(() => library.createPlaylist(' BEST ', [])).toThrow('already a playlist called “Best”');
  const other = library.createPlaylist('Other', []);
  expect(() => library.renamePlaylist(other, 'best')).toThrow('already a playlist called “Best”');
  library.renamePlaylist(best, 'BEST');
  expect(library.playlists().map((each) => each.name)).toContain('BEST');
});

test('a playlist is read in order for saving, and a missing one is refused', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  const mix = library.createPlaylist('Saved', [two, one, two]);
  expect(library.playlistContents(mix)).toEqual({ name: 'Saved', itemIds: [two, one, two] });
  expect(() => library.playlistContents(9999)).toThrow('no longer exists');
});

test('a deleted playlist comes back as it was, under its old number if it is free', async () => {
  const { playlist } = await organized();
  const before = entriesOf(playlist).map((entry) => entry.itemId);
  const saved = library.deletePlaylist(playlist);
  expect(library.playlists().map((each) => each.name)).toEqual(['Earlier']);
  expect(library.restorePlaylist(saved)).toBe(playlist);
  expect(itemsIn(playlist)).toEqual(before);

  const again = library.deletePlaylist(playlist);
  const taken = library.createPlaylist('Taken', []);
  expect(taken).toBe(playlist);
  const putBack = library.restorePlaylist(again);
  expect(putBack).not.toBe(playlist);
  expect(itemsIn(putBack)).toEqual(before);
  // Forgotten meanwhile, so it is left out.
  expect(library.restorePlaylist({ ...again, itemIds: [...before, 999] })).toBeGreaterThan(putBack);
  // Its name was taken by then.
  expect(library.playlists().map((each) => each.name).sort()).toEqual(['Earlier', 'Mix', 'Mix 2', 'Taken']);
});

test('adding to a playlist can leave out what is already in it, and say what was added', async () => {
  const { playlist, two } = await organized();
  const one = find('one')!.id;
  const before = itemsIn(playlist);
  const { entryIds, skipped } = library.addToPlaylist(playlist, [one, two, one], true);
  expect(skipped).toBe(before.includes(one) ? 3 : 2);
  expect(itemsIn(playlist)).toEqual(before.includes(one) ? before : [...before, one]);
  library.removeFromPlaylist(playlist, entryIds);
  expect(itemsIn(playlist)).toEqual(before);
  // Without it, as when making a playlist, everything is added.
  expect(library.addToPlaylist(playlist, [two]).entryIds).toHaveLength(1);
});

test('finds the items at paths from a playlist file, and a free name for it', async () => {
  const { playlist } = await organized();
  const one = find('one')!;
  const [folder] = library.folders();
  const there = path.join(folder!.path, one.fileName);
  expect(library.itemsAtPaths([there.toUpperCase(), path.join(folder!.path, 'nothing.mp3')])).toEqual([one.id, null]);
  const name = library.playlists().find((each) => each.id === playlist)!.name;
  expect(library.freePlaylistName('Brand new')).toBe('Brand new');
  expect(library.freePlaylistName(name.toUpperCase())).toBe(`${name.toUpperCase()} 2`);
});

test('single lines can be removed from the history and put back, with what was opened since kept', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  library.recordOpened([one, two, one]);
  const plays = () => library.history().map((entry) => entry.itemIds);
  const before = plays();
  const list = library.history()[0]!;
  // The middle song of the list, and a place that isn't there.
  const middle = library.removeFromHistory([{ play: list.id, at: 1 }, { play: list.id, at: 9 }]);
  expect(plays()[0]).toEqual([one, one]);
  expect(() => library.removeFromHistory([{ play: 12345, at: 0 }])).toThrow('no longer in the history');
  library.putBackHistory(middle);
  expect(plays()).toEqual(before);
  // The newest line is removed, so the next one opened takes its number. That one is kept.
  const last = library.history()[0]!;
  const newest = library.removeFromHistory([{ play: last.id, at: 2 }]);
  library.recordOpened(two);
  library.putBackHistory(newest);
  expect(plays()).toEqual([[two], ...before]);
});

test('cleared history comes back before what was opened since, with played lists whole', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  const three = find('three')!.id;
  library.recordOpened([one, three]);
  const before = library.history().map((entry) => entry.itemIds);
  const cleared = library.clearHistory();
  expect(library.history()).toEqual([]);
  library.recordOpened(three);
  library.restoreHistory(cleared);
  expect(library.history().map((entry) => entry.itemIds)).toEqual([[three], ...before]);
  expect(before).toEqual([[one, three], [two]]);
});

test('history lines that could never be shown are removed', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  library.recordOpened(Array.from({ length: 20_003 }, () => one));
  expect(count('history')).toBe(20_000);
  library.recordOpened(two);
  expect(count('history')).toBe(20_000);
  expect(opened()[0]).toBe(two);
  // The long list was shortened, not the older line from organized().
  expect(library.history().map((entry) => entry.itemIds.length)).toEqual([1, 19_998, 1]);
  // Without long lists, the oldest lines go.
  library.clearHistory();
  library.recordOpened(one);
  for (let times = 0; times < 200; times += 1) library.recordOpened(Array.from({ length: 100 }, () => two));
  expect(count('history')).toBe(20_000);
  expect(db.prepare('SELECT count(*) AS n FROM history WHERE item_id = ?').get(one)).toEqual({ n: 0 });
});

test('only items that are gone can be forgotten, all or none', async () => {
  const { folder, two, playlist } = await organized();
  const one = find('one')!.id;
  await rm(at('E', 'Music', 'two.wav'));
  await library.rescan();
  expect(() => library.forgetItems([two, one])).toThrow('Only items that are gone');
  expect(byId(two)).toMatchObject({ favorite: true, availability: 'gone' });

  library.forgetItems([two, two]);
  expect(byId(two)).toBeUndefined();
  expect(playlistNow(playlist)).toEqual(['three: available', 'one: available']);
  expect(library.history()).toEqual([]);
  expect([count('items'), count('locations'), count('fingerprints')]).toEqual([2, 2, 2]);

  plugged.clear();
  await library.checkDrives();
  expect(() => library.forgetItems([one])).toThrow('Only items that are gone');

  plugged.set('E', 'drive-one');
  await library.removeFolder(folder);
  library.forgetItems([one]);
  await library.addFolder(at('E', 'Music'));
  expect(titles()).toEqual(['one', 'three']);
  expect(playlistNow(playlist)).toEqual(['three: available']);
});

test('forgetting can be undone, and leaves alone what changed meanwhile', async () => {
  const { folder, two, playlist } = await organized();
  const one = find('one')!.id;
  library.recordOpened([one, two]);
  library.recordOpened(one);
  const historyBefore = library.history();
  await rm(at('E', 'Music', 'two.wav'));
  await library.rescan();
  const counts = () => ['items', 'locations', 'fingerprints', 'sketches', 'playlist_items', 'history'].map(count);
  const before = counts();

  const saved = library.forgetItems([two]);
  expect(byId(two)).toBeUndefined();
  library.restoreForgotten(saved);
  expect(counts()).toEqual(before);
  expect(byId(two)).toMatchObject({ favorite: true, availability: 'gone' });
  expect(playlistNow(playlist)).toEqual(['three: available', 'two: gone', 'one: available']);
  expect(library.history()).toEqual(historyBefore.map((entry, at) => ({ ...entry, id: library.history()[at]!.id })));

  // The playlist and the folder were removed since: the rest still comes back.
  const again = library.forgetItems([two]);
  library.deletePlaylist(playlist);
  await library.removeFolder(folder);
  library.restoreForgotten(again);
  expect(byId(two)).toMatchObject({ favorite: true, availability: 'gone' });
  // Only its places in the playlist that is still there came back.
  expect(library.playlists().map((each) => [each.name, each.entries.length])).toEqual([['Earlier', 5]]);
});

test('undoing a forget keeps lists played since apart', async () => {
  const { two } = await organized();
  const [one, three] = [find('one')!.id, find('three')!.id];
  library.recordOpened([two, two]);
  await rm(at('E', 'Music', 'two.wav'));
  await library.rescan();
  const saved = library.forgetItems([two]);
  // Takes the line numbers that were just freed.
  library.recordOpened([one, three, one]);
  library.restoreForgotten(saved);
  expect(library.history().map((entry) => entry.itemIds)).toEqual([[one, three, one], [two, two], [two]]);
});

test('says when a scan begins, before any file is read', async () => {
  await put(at('E', 'Music', 'one.wav'), wav(1));
  const seen: string[] = [];
  library.onScan = () => seen.push(`scan of ${library.folders().map((folder) => path.basename(folder.path)).join()}`);
  library.onProgress = () => seen.push('files');
  await library.addFolder(at('E', 'Music'));
  expect(seen).toEqual(['scan of Music', 'files']);
});

test('an item names the folders its files are in, for searching', async () => {
  await put(at('E', 'Music', 'Beatles', 'Abbey Road', '01.wav'), wav(5));
  await put(at('E', 'Music', 'loose.wav'), wav(6));
  await library.addFolder(at('E', 'Music'));
  expect(find('01')!.folders).toBe(path.join('Music', 'Beatles', 'Abbey Road'));
  expect(find('loose')!.folders).toBe('Music');
});

test('a scan says which items it saved', async () => {
  for (const [seed, name] of ['one', 'two'].entries()) await put(at('E', 'Music', `${name}.wav`), wav(seed + 1));
  const told: (number[] | undefined)[] = [];
  library.onProgress = (changed) => told.push(changed);
  await library.addFolder(at('E', 'Music'));
  expect(told.flatMap((ids) => ids ?? []).sort()).toEqual(library.items().map((item) => item.id).sort());
  expect(told.every(Array.isArray)).toBe(true);

  // A drive that comes back changes every item on it.
  told.length = 0;
  plugged.clear();
  await library.checkDrives();
  plugged.set('E', 'drive-one');
  await library.checkDrives();
  expect(told).toContain(undefined);
  library.onProgress = null;
});

test('linking gives everything remembered to the available item', async () => {
  const { two, playlist } = await organized();
  const original = await readFile(at('E', 'Music', 'two.wav'));
  await rm(at('E', 'Music', 'two.wav'));
  await put(at('E', 'Music', 'converted.wav'), wav(9, 4));
  await library.rescan();
  const converted = find('converted')!.id;
  db.prepare('UPDATE items SET added_at = 1000 WHERE id = ?').run(two);

  library.linkItems(two, converted);
  expect(byId(two)).toBeUndefined();
  expect(byId(converted)).toMatchObject({ title: 'converted', favorite: true, availability: 'available', addedAt: 1000 });
  expect(playlistNow(playlist)).toEqual(['three: available', 'converted: available', 'one: available']);
  expect(opened()).toEqual([converted]);

  // The old file is now known as another copy of the same item.
  await put(at('E', 'Music', 'old copy.wav'), original);
  await library.rescan();
  expect(count('items')).toBe(3);
  await rm(at('E', 'Music', 'converted.wav'));
  expect(await library.findCopy(converted)).toBe(at('E', 'Music', 'old copy.wav'));
});

test('an offline item can be linked, and the other item’s own favorite and earlier date are kept', async () => {
  await organized();
  const one = find('one')!.id;
  await put(at('F', 'Music', 'other.wav'), wav(9, 4));
  plugged.set('F', 'drive-two');
  await library.addFolder(at('F', 'Music'));
  const other = find('other')!.id;
  library.setFavorite([other], true);
  db.prepare('UPDATE items SET added_at = 500 WHERE id = ?').run(other);
  plugged.delete('E');
  await library.checkDrives();
  library.linkItems(one, other);
  expect(byId(other)).toMatchObject({ favorite: true, addedAt: 500 });

  plugged.set('E', 'drive-one');
  await library.checkDrives();
  expect(count('items')).toBe(3);
  await rm(at('F', 'Music', 'other.wav'));
  expect(await library.findCopy(other)).toBe(at('E', 'Music', 'one.wav'));
});

test('links that make no sense are refused and change nothing', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  expect(() => library.linkItems(one, two)).toThrow('still available');
  await rm(at('E', 'Music', 'two.wav'));
  await rm(at('E', 'Music', 'three.wav'));
  await library.rescan();
  const three = find('three')!.id;
  expect(() => library.linkItems(two, two)).toThrow('two different');
  expect(() => library.linkItems(two, three)).toThrow('that is available');
  expect(() => library.linkItems(two, 999)).toThrow('no longer in the library');
  db.prepare("UPDATE items SET kind = 'video' WHERE id = ?").run(one);
  expect(() => library.linkItems(two, one)).toThrow('Music can only');
  expect(byId(two)).toMatchObject({ favorite: true, availability: 'gone' });
  expect(byId(one)).toMatchObject({ favorite: false });
});

test('stays quick with 5000 items', () => {
  db.exec(`
    BEGIN;
    INSERT INTO folders (id, path, volume) VALUES (1, 'one', 'v'), (2, 'two', 'v');
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
      INSERT INTO items (id, kind, title, file_name, size, added_at)
      SELECT i, 'music', 'Song ' || (i * 7919 % 5000), 'song.mp3', i, i FROM n;
    INSERT INTO locations (item_id, folder_id, relative_path, size, modified_ms)
      SELECT items.id, folders.id, 'song ' || items.id, items.size, 1 FROM items, folders;
    INSERT INTO playlists (id, name, created_at) VALUES (1, 'Everything', 1);
    INSERT INTO playlist_items (playlist_id, item_id, position) SELECT 1, id, id FROM items;
    INSERT INTO history (item_id, opened_at) SELECT id, id FROM items;
    COMMIT;`);
  const time = (work: () => void) => {
    const started = performance.now();
    work();
    return Math.round(performance.now() - started);
  };
  const took = {
    items: time(() => expect(library.items()).toHaveLength(5000)),
    playlists: time(() => expect(library.playlists()[0]!.entries).toHaveLength(5000)),
    history: time(() => expect(library.history()).toHaveLength(500)),
  };
  if (process.env.SMC_SHOW_TIMES) console.log('Milliseconds:', took);
  expect(took.items + took.playlists + took.history).toBeLessThan(1000);
});

test('the number of a forgotten item is never given to another', async () => {
  const { folder } = await organized();
  const newest = Math.max(...library.items().map((item) => item.id));
  await library.removeFolder(folder);
  library.forgetItems([newest]);
  await put(at('E', 'More', 'new.wav'), wav(20));
  await library.addFolder(at('E', 'More'));
  expect(find('new')!.id).toBeGreaterThan(newest);
});

test('a list that is played is recorded in order, at one time', async () => {
  const { two } = await organized();
  const one = find('one')!.id;
  library.clearHistory();
  library.recordOpened([one, two, one]);
  library.recordOpened([]);
  expect(opened()).toEqual([one, two, one]);
  expect(library.history()).toHaveLength(1);
  // Long lists don't push out what was opened before them.
  library.clearHistory();
  library.recordOpened(two);
  for (let n = 0; n < 3; n += 1) library.recordOpened(Array.from({ length: 200 }, () => one));
  expect(library.history().map((entry) => entry.itemIds.length)).toEqual([200, 200, 200, 1]);
});

test('entries removed from a playlist can be put back where they were', async () => {
  const { two, playlist } = await organized();
  const [three, one] = [find('three')!.id, find('one')!.id];
  library.addToPlaylist(playlist, [two, three]);
  const before = itemsIn(playlist);
  const entries = entriesOf(playlist);
  library.removeFromPlaylist(playlist, [0, 1, 4].map((n) => entries[n]!.id));
  expect(itemsIn(playlist)).toEqual([one, two]);
  library.restoreToPlaylist(playlist, [4, 0, 1].map((at) => ({ itemId: before[at]!, at })));
  expect(itemsIn(playlist)).toEqual(before);

  library.restoreToPlaylist(playlist, [{ itemId: one, at: 100 }]);
  library.addToPlaylist(playlist, [two]);
  expect(itemsIn(playlist)).toEqual([...before, one, two]);
});

test('a file that is still being copied in is added once, when it is finished', async () => {
  await organized();
  // Longer than a slow disk may pause between two writes. In the app, the folder watcher covers longer pauses.
  library = new Library(db, drives, 400);
  const whole = wav(9, 5);
  const file = at('E', 'Music', 'slow.wav');
  await put(file, whole.subarray(0, 1000));
  let copying = true;
  const copy = async () => {
    for (let size = 1100; copying; size += 100) await writeFile(file, whole.subarray(0, size));
    await writeFile(file, whole);
  };
  const copied = copy();
  await library.rescan();
  expect(find('slow')).toBeUndefined();
  copying = false;
  await copied;

  // Nothing asks for another scan.
  await vi.waitFor(() => expect(find('slow')).toMatchObject({ size: whole.length, availability: 'available' }), { timeout: 10_000 });
  expect([count('items'), count('locations')]).toEqual([4, 4]);
});

test('a file that was empty at first is picked up without being asked', async () => {
  const { two } = await organized();
  const original = await readFile(at('E', 'Music', 'two.wav'));
  await put(at('E', 'Music', 'two.wav'), Buffer.alloc(0));
  const soon = new Date(Date.now() + 10);
  await utimes(at('E', 'Music', 'two.wav'), soon, soon);
  const slower = new Library(db, drives, 500);
  await slower.rescan();
  expect(byId(two)).toMatchObject({ availability: 'available' });
  await put(at('E', 'Music', 'two.wav'), original);
  await put(at('E', 'Music', 'new.wav'), wav(9));
  await vi.waitFor(() => expect(find('new')).toBeDefined(), { timeout: 10_000 });
  expect(await library.findCopy(two)).not.toBeNull();
});

test('half of a file that was saved as an item is cleared away once the rest arrives', async () => {
  await organized();
  const file = at('E', 'Music', 'slow.wav');
  await put(file, wav(9, 5).subarray(0, 9000));
  const forgotten: number[] = [];
  library.onForgotten = (ids) => forgotten.push(...ids);
  await library.rescan();
  const half = find('slow')!.id;
  await put(file, wav(9, 5));
  await library.rescan();
  expect(find('slow')!.id).toBeGreaterThan(half);
  expect([count('items'), count('locations'), count('fingerprints')]).toEqual([4, 4, 4]);
  // So its small picture can be deleted too.
  expect(forgotten).toEqual([half]);
});

test('replaced files are kept if a playlist, the history or another copy needs them', async () => {
  await organized();
  library.clearHistory();
  for (const [seed, name] of ['opened', 'copied', 'plain'].entries()) await put(at('E', 'More', `${name}.wav`), wav(seed + 20));
  await put(at('E', 'More', 'copy.wav'), wav(21));
  await library.addFolder(at('E', 'More'));
  library.recordOpened(find('opened')!.id);
  expect(count('items')).toBe(6);
  for (const [seed, name] of ['opened', 'copied', 'plain'].entries()) await put(at('E', 'More', `${name}.wav`), wav(seed + 30, 4));
  await put(at('E', 'Music', 'one.wav'), wav(40, 4));
  await library.rescan();
  // Four new ones, and only "plain" is forgotten.
  expect(count('items')).toBe(9);
});

test('a file dated in the future is added straight away', async () => {
  await put(at('E', 'Music', 'future.wav'), wav(1));
  const later = new Date(Date.now() + 1e9);
  await utimes(at('E', 'Music', 'future.wav'), later, later);
  library = new Library(db, drives, 60_000);
  await library.addFolder(at('E', 'Music'));
  expect(titles()).toEqual(['future']);
});

test('removing a folder stops its scan, and other folders are still scanned', async () => {
  const { folder, two } = await organized();
  await put(at('E', 'Other', 'four.wav'), wav(70));
  const other = await library.addFolder(at('E', 'Other'));
  await fifty();
  await rm(at('E', 'Music', 'two.wav'));
  await put(at('E', 'Other', 'five.wav'), wav(71));
  let removed: Promise<void> | undefined;
  library.onProgress = () => {
    removed ??= wait(1).then(() => library.removeFolder(folder));
  };
  const scans = [library.rescan(folder), library.rescan(folder), library.rescan(other)];
  expect(await Promise.all(scans)).toEqual([undefined, undefined, undefined]);
  await removed;
  expect(library.folders().map(({ id }) => id)).toEqual([other]);
  expect(find('five')).toBeDefined();
  // The first batch was kept, and the missing file was not marked: the scan never finished.
  expect(count('locations')).toBe(3 + 25 + 2);
  expect(db.prepare('SELECT count(*) AS n FROM locations WHERE present = 0').get()).toEqual({ n: 0 });

  library.onProgress = null;
  await library.addFolder(at('E', 'Music'));
  expect(count('locations')).toBe(3 + 50 + 2);
  expect(byId(two)).toMatchObject({ favorite: true, availability: 'gone' });
});

test('a folder can be removed while it is being added, without waiting for recent files', async () => {
  await put(at('E', 'Music', 'one.wav'), wav(1));
  library = new Library(db, drives, 60_000);
  const added = library.addFolder(at('E', 'Music'));
  await vi.waitFor(() => expect(library.folders()).toHaveLength(1), { timeout: 10_000 });
  await library.removeFolder(library.folders()[0]!.id);
  expect(library.folders()).toEqual([]);
  expect(await added).toEqual(expect.any(Number));
  expect([count('items'), library.folders().length]).toEqual([0, 0]);
});

test('a folder removed while it waits to be added again stays removed', async () => {
  const { folder } = await organized();
  const added = library.addFolder(at('E', 'Music'));
  await library.removeFolder(folder);
  await added;
  await library.rescan();
  expect(library.folders()).toEqual([]);
});
