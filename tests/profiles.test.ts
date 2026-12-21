import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openDatabase } from '../src/main/database.ts';
import type { Drives } from '../src/main/drives.ts';
import { Library } from '../src/main/library.ts';
import { FIRST_NAME, folderNameFor, Profiles } from '../src/main/profiles.ts';

let base: string;
let data: string;
let profiles: Profiles;
const at = (...names: string[]) => path.join(base, ...names);
const put = (file: string, text = 'made up') => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const remove = (target: string) => rmSync(target, { recursive: true, force: true });
const names = () => profiles.list().map((profile) => profile.name);
const folders = () => readdirSync(at('data', 'profiles')).sort();
const drives: Drives = { roots: () => ['E:\\'], rootOf: () => 'E:\\', volumeAt: async () => 'drive-one' };

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'smc-profiles-'));
  data = at('data');
  profiles = new Profiles(data);
  profiles.prepare(data);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a new install has no profiles until one is made', () => {
  expect(profiles.list()).toEqual([]);
  expect(profiles.last()).toBeNull();
  const made = profiles.create('  Kids  ');
  expect(made.name).toBe('Kids');
  expect(profiles.last()).toEqual(made);
});

test('names are checked, and two profiles can’t share one', async () => {
  const one = profiles.create('Mine');
  expect(() => profiles.create('mine')).toThrow('already a profile');
  expect(() => profiles.create('   ')).toThrow('type a name');
  expect(() => profiles.create('x'.repeat(61))).toThrow('too long');
  profiles.create('Yours');
  await expect(profiles.rename(one.id, 'YOURS')).rejects.toThrow('already a profile');
  await profiles.rename(one.id, 'MINE');
  expect(names()).toEqual(['MINE', 'Yours']);
});

test('each profile’s folder has its name', async () => {
  const kids = profiles.create('Kids');
  profiles.create('Road trip');
  expect(folders()).toEqual(['Kids', 'Road trip']);
  expect(profiles.folderOf(kids.id)).toBe(at('data', 'profiles', 'Kids'));

  // Renaming renames the folder, with what was in it.
  put(path.join(profiles.folderOf(kids.id), 'library.db'));
  let released = 0;
  await profiles.rename(kids.id, 'Children', async () => void released++);
  expect(released).toBe(1);
  expect(folders()).toEqual(['Children', 'Road trip']);
  expect(existsSync(at('data', 'profiles', 'Children', 'library.db'))).toBe(true);
  expect(profiles.list().find((profile) => profile.id === kids.id)?.name).toBe('Children');

  // A change only Windows can't see in a folder name still renames it, and nothing needs closing when it stays.
  await profiles.rename(kids.id, 'children', async () => void released++);
  expect(folders()).toEqual(['Road trip', 'children']);
  await profiles.rename(kids.id, 'children  ', async () => void released++);
  expect(released).toBe(2);
});

test('names Windows doesn’t allow for a folder still get a folder of their own', () => {
  expect(folderNameFor('AC/DC: Live?')).toBe('AC_DC_ Live_');
  expect(folderNameFor('...hidden. ')).toBe('hidden');
  expect(folderNameFor('con')).toBe('con_');
  expect(folderNameFor('Nul.txt')).toBe('Nul.txt_');
  expect(folderNameFor('Console')).toBe('Console');
  expect(folderNameFor('???')).toBe('___');
  expect(folderNameFor('.')).toBe('Profile');

  const one = profiles.create('a:b');
  const two = profiles.create('a?b');
  expect(folders()).toEqual(['a_b', 'a_b (2)']);
  expect(profiles.folderOf(one.id)).not.toBe(profiles.folderOf(two.id));
  expect(names()).toEqual(['a:b', 'a?b']);
});

test('deleting a profile deletes its folder, and nothing of the others', async () => {
  const one = profiles.create('One');
  const two = profiles.create('Two');
  put(path.join(profiles.folderOf(one.id), 'library.db'));
  put(path.join(profiles.folderOf(one.id), 'thumbnails', '1-100.jpg'));
  put(path.join(profiles.folderOf(two.id), 'library.db'));
  profiles.setLast(one.id);

  await profiles.delete(one.id);
  expect(names()).toEqual(['Two']);
  expect(folders()).toEqual(['Two']);
  expect(existsSync(path.join(profiles.folderOf(two.id), 'library.db'))).toBe(true);
  // The one used last is gone, so another opens.
  expect(profiles.last()).toEqual(two);
  await expect(profiles.delete(one.id)).rejects.toThrow('no longer exists');
  // Its name can be used again, by a new profile that starts empty.
  const again = profiles.create('One');
  expect(again.id).toBe(two.id + 1);
  expect(readdirSync(profiles.folderOf(again.id))).toEqual(['profile.json']);
});

test('a new profile never gets the number of a deleted one', async () => {
  const one = profiles.create('One');
  await profiles.delete(one.id);
  expect(profiles.create('Again').id).toBe(one.id + 1);
  // Even if the list of what was used is lost, while a deletion is unfinished.
  remove(at('data', 'profiles.json'));
  mkdirSync(at('data', 'profiles', '.deleting 7'));
  expect(profiles.create('Third').id).toBe(8);
});

test('a deletion that stopped halfway is finished when the app starts', () => {
  const keep = profiles.create('Keep');
  put(at('data', 'profiles', '.deleting 5', 'library.db'));
  put(at('data', 'profiles', '6.deleting', 'library.db'));
  new Profiles(data).prepare(data);
  expect(folders()).toEqual(['Keep']);
  expect(names()).toEqual([keep.name]);
});

test('a profile that was never finished being made isn’t shown', () => {
  mkdirSync(at('data', 'profiles', 'Half'));
  expect(profiles.list()).toEqual([]);
  expect(profiles.create('Half').name).toBe('Half');
  expect(folders()).toEqual(['Half', 'Half (2)']);
});

test('folders from when they were named by number get their profile’s name, and keep everything', () => {
  put(at('data', 'profiles', '1', 'profile.json'), JSON.stringify({ name: 'Mine' }));
  put(at('data', 'profiles', '1', 'library.db'), 'library');
  put(at('data', 'profiles', '4', 'profile.json'), JSON.stringify({ name: 'Kids: shows' }));
  writeFileSync(at('data', 'profiles.json'), JSON.stringify({ last: 4, nextId: 5, window: null }));

  // A number alone still finds them, until the app starts.
  expect(profiles.list()).toEqual([{ id: 4, name: 'Kids: shows' }, { id: 1, name: 'Mine' }]);
  profiles.prepare(data);
  expect(folders()).toEqual(['Kids_ shows', 'Mine']);
  expect(profiles.list()).toEqual([{ id: 4, name: 'Kids: shows' }, { id: 1, name: 'Mine' }]);
  expect(readFileSync(at('data', 'profiles', 'Mine', 'library.db'), 'utf8')).toBe('library');
  expect(profiles.last()).toEqual({ id: 4, name: 'Kids: shows' });
  expect(profiles.create('New').id).toBe(5);
  // Starting again changes nothing.
  profiles.prepare(data);
  expect(folders()).toEqual(['Kids_ shows', 'Mine', 'New']);
});

test('the library from before profiles moves into the first profile, with nothing left behind', () => {
  remove(data);
  put(at('data', 'library.db'), 'library');
  put(at('data', 'library damaged 2026-11-30T10-00-00-000Z.db'), 'damaged');
  put(at('data', 'thumbnails', '4-900.jpg'), 'picture');
  put(at('data', 'window', 'Preferences'), 'window');

  profiles.prepare(data);
  const [first] = profiles.list();
  expect(first).toEqual({ id: 1, name: FIRST_NAME });
  expect(profiles.last()).toEqual(first);
  const folder = profiles.folderOf(1);
  expect(folder).toBe(at('data', 'profiles', FIRST_NAME));
  expect(readdirSync(folder).sort()).toEqual(['library damaged 2026-11-30T10-00-00-000Z.db', 'library.db', 'profile.json', 'thumbnails']);
  expect(readdirSync(path.join(folder, 'thumbnails'))).toEqual(['4-900.jpg']);
  expect(readdirSync(data).sort()).toEqual(['profiles', 'profiles.json', 'window']);

  // Starting again changes nothing.
  profiles.prepare(data);
  expect(profiles.list()).toEqual([first]);
});

test('a move from before profiles that stopped halfway is finished', () => {
  remove(data);
  put(at('data', 'profiles', FIRST_NAME, 'thumbnails', '4-900.jpg'));
  put(at('data', 'library.db'), 'library');
  profiles.prepare(data);
  expect(profiles.list()).toEqual([{ id: 1, name: FIRST_NAME }]);
  expect(existsSync(at('data', 'library.db'))).toBe(false);
  expect(existsSync(path.join(profiles.folderOf(1), 'library.db'))).toBe(true);
  expect(existsSync(path.join(profiles.folderOf(1), 'thumbnails', '4-900.jpg'))).toBe(true);
});

test('the window’s place is shared, but nothing of a library is', () => {
  profiles.saveWindowPlace('{"width":900,"height":600,"maximized":false}');
  expect(new Profiles(data).windowPlace()).toBe('{"width":900,"height":600,"maximized":false}');
});

test('each profile has its own library, and deleting one leaves the other working', async () => {
  const music = at('E', 'Music');
  put(path.join(music, 'song.mp3'));
  const open = (id: number) => openDatabase(path.join(profiles.folderOf(id), 'library.db')).db;
  const one = profiles.create('One');
  const two = profiles.create('Two');

  const first = open(one.id);
  const library = new Library(first, { ...drives, rootOf: () => at('E') });
  await library.addFolder(music);
  library.createPlaylist('Trip', []);
  await library.close();
  first.close();

  const second = open(two.id);
  const other = new Library(second, drives);
  expect([other.folders(), other.playlists(), other.items()]).toEqual([[], [], []]);
  second.close();

  await profiles.delete(one.id);
  // The media itself is never touched.
  expect(existsSync(path.join(music, 'song.mp3'))).toBe(true);
  const again = open(two.id);
  expect(new Library(again, drives).folders()).toEqual([]);
  again.close();
});

test('a closed library stops scanning and refuses more work', async () => {
  const music = at('E', 'Music');
  for (let song = 0; song < 30; song++) put(path.join(music, `${song}.mp3`), `song ${song}`);
  const id = profiles.create('One').id;
  const db = openDatabase(path.join(profiles.folderOf(id), 'library.db')).db;
  const library = new Library(db, { ...drives, rootOf: () => at('E') });
  const adding = library.addFolder(music).catch(() => 'stopped');
  await library.close();
  await adding;
  await expect(library.rescan()).rejects.toThrow('closed');
  // Safe to close now: nothing is still writing.
  db.close();
});
