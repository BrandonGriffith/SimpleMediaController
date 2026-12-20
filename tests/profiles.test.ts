import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { backUp, openDatabase } from '../src/main/database.ts';
import type { Drives } from '../src/main/drives.ts';
import { Library } from '../src/main/library.ts';
import { FIRST_NAME, Profiles } from '../src/main/profiles.ts';

let base: string;
let data: string;
let backups: string;
let profiles: Profiles;
const at = (...names: string[]) => path.join(base, ...names);
const put = (file: string, text = 'made up') => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const remove = (target: string) => rmSync(target, { recursive: true, force: true });
const names = () => profiles.list().map((profile) => profile.name);
const drives: Drives = { roots: () => ['E:\\'], rootOf: () => 'E:\\', volumeAt: async () => 'drive-one' };

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'smc-profiles-'));
  data = at('data');
  backups = at('backups');
  profiles = new Profiles(data, backups);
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

test('names are checked, and two profiles can’t share one', () => {
  const one = profiles.create('Mine');
  expect(() => profiles.create('mine')).toThrow('already a profile');
  expect(() => profiles.create('   ')).toThrow('type a name');
  expect(() => profiles.create('x'.repeat(61))).toThrow('too long');
  profiles.create('Yours');
  expect(() => profiles.rename(one.id, 'YOURS')).toThrow('already a profile');
  profiles.rename(one.id, 'MINE');
  expect(names()).toEqual(['MINE', 'Yours']);
});

test('deleting a profile deletes its folder and its backups, and nothing of the others', async () => {
  const one = profiles.create('One');
  const two = profiles.create('Two');
  put(path.join(profiles.folderOf(one.id), 'library.db'));
  put(path.join(profiles.folderOf(one.id), 'thumbnails', '1-100.jpg'));
  put(path.join(profiles.backupsOf(one.id), 'library 2026-12-01.db'));
  put(path.join(profiles.folderOf(two.id), 'library.db'));
  put(path.join(profiles.backupsOf(two.id), 'library 2026-12-01.db'));
  profiles.setLast(one.id);

  await profiles.delete(one.id);
  expect(names()).toEqual(['Two']);
  expect(existsSync(profiles.folderOf(one.id))).toBe(false);
  expect(existsSync(profiles.backupsOf(one.id))).toBe(false);
  expect(readdirSync(at('data', 'profiles'))).toEqual([String(two.id)]);
  expect(existsSync(path.join(profiles.backupsOf(two.id), 'library 2026-12-01.db'))).toBe(true);
  // The one used last is gone, so another opens.
  expect(profiles.last()).toEqual(two);
  await expect(profiles.delete(one.id)).rejects.toThrow('no longer exists');
});

test('a new profile never gets the number of a deleted one, so it can’t find anything that was left behind', async () => {
  const one = profiles.create('One');
  await profiles.delete(one.id);
  expect(profiles.create('Again').id).toBe(one.id + 1);
  // Even if the list of what was used is lost, and a backup folder survived somehow.
  remove(at('data', 'profiles.json'));
  put(path.join(backups, '7', 'library 2026-12-01.db'));
  expect(profiles.create('Third').id).toBe(8);
});

test('a deletion that stopped halfway is finished when the app starts', () => {
  const keep = profiles.create('Keep');
  put(at('data', 'profiles', '5.deleting', 'library.db'));
  put(path.join(backups, '5', 'library 2026-12-01.db'));
  new Profiles(data, backups).prepare(data);
  expect(existsSync(at('data', 'profiles', '5.deleting'))).toBe(false);
  expect(existsSync(path.join(backups, '5'))).toBe(false);
  expect(names()).toEqual([keep.name]);
});

test('a profile that was never finished being made isn’t shown', () => {
  mkdirSync(at('data', 'profiles', '3'));
  expect(profiles.list()).toEqual([]);
  expect(profiles.create('Next').id).toBe(4);
});

test('the library from before profiles moves into the first profile, with nothing left behind', () => {
  remove(data);
  put(at('data', 'library.db'), 'library');
  put(at('data', 'library damaged 2026-11-30T10-00-00-000Z.db'), 'damaged');
  put(at('data', 'thumbnails', '4-900.jpg'), 'picture');
  put(at('data', 'window', 'Preferences'), 'window');
  put(path.join(backups, 'library 2026-12-01.db'), 'backup');
  put(path.join(backups, 'notes.txt'), 'not ours');

  profiles.prepare(data);
  const [first] = profiles.list();
  expect(first).toEqual({ id: 1, name: FIRST_NAME });
  expect(profiles.last()).toEqual(first);
  const folder = profiles.folderOf(1);
  expect(readdirSync(folder).sort()).toEqual(['library damaged 2026-11-30T10-00-00-000Z.db', 'library.db', 'profile.json', 'thumbnails']);
  expect(readdirSync(path.join(folder, 'thumbnails'))).toEqual(['4-900.jpg']);
  expect(readdirSync(profiles.backupsOf(1))).toEqual(['library 2026-12-01.db']);
  expect(readdirSync(data).sort()).toEqual(['profiles', 'profiles.json', 'window']);
  expect(readdirSync(backups).sort()).toEqual(['1', 'notes.txt']);

  // Starting again changes nothing.
  profiles.prepare(data);
  expect(profiles.list()).toEqual([first]);
});

test('a move from before profiles that stopped halfway is finished', () => {
  remove(data);
  put(at('data', 'profiles', '1', 'thumbnails', '4-900.jpg'));
  put(path.join(backups, '1', 'library 2026-12-01.db'));
  put(at('data', 'library.db'), 'library');
  profiles.prepare(data);
  expect(profiles.list()).toEqual([{ id: 1, name: FIRST_NAME }]);
  expect(existsSync(at('data', 'library.db'))).toBe(false);
  expect(existsSync(path.join(profiles.folderOf(1), 'library.db'))).toBe(true);
});

test('the window’s place is shared, but nothing of a library is', () => {
  profiles.saveWindowPlace('{"width":900,"height":600,"maximized":false}');
  expect(new Profiles(data, backups).windowPlace()).toBe('{"width":900,"height":600,"maximized":false}');
});

test('each profile has its own library and backups, and deleting one leaves the other working', async () => {
  const music = at('E', 'Music');
  put(path.join(music, 'song.mp3'));
  const open = (id: number) => openDatabase(path.join(profiles.folderOf(id), 'library.db'), profiles.backupsOf(id)).db;
  const one = profiles.create('One');
  const two = profiles.create('Two');

  const first = open(one.id);
  const library = new Library(first, { ...drives, rootOf: () => at('E') });
  await library.addFolder(music);
  library.createPlaylist('Trip', []);
  expect(backUp(first, profiles.backupsOf(one.id))).toBe(true);
  await library.close();
  first.close();

  const second = open(two.id);
  const other = new Library(second, drives);
  expect([other.folders(), other.playlists(), other.items()]).toEqual([[], [], []]);
  second.close();

  await profiles.delete(one.id);
  expect(existsSync(profiles.backupsOf(one.id))).toBe(false);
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
  const db = openDatabase(path.join(profiles.folderOf(id), 'library.db'), profiles.backupsOf(id)).db;
  const library = new Library(db, { ...drives, rootOf: () => at('E') });
  const adding = library.addFolder(music).catch(() => 'stopped');
  await library.close();
  await adding;
  await expect(library.rescan()).rejects.toThrow('closed');
  // Safe to close now: nothing is still writing.
  db.close();
});
