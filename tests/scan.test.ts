import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { isMediaName, scanFolder } from '../src/main/scan.ts';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'smc-scan-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true });
});

const put = async (name: string, data: string | Buffer = 'x') => {
  const file = path.join(folder, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, data);
};
const names = async () => (await scanFolder(folder)).files.map((file) => file.relativePath);

test('finds music and videos in subfolders and ignores everything else', async () => {
  await put('song.MP3');
  await put('notes.txt');
  await put('Shows/Season 1/Hero’s Journey #1 100%.mkv');
  const { files, unreadable } = await scanFolder(folder);
  expect(unreadable).toEqual([]);
  expect(files.map(({ relativePath, kind }) => ({ relativePath, kind }))).toEqual([
    { relativePath: 'song.MP3', kind: 'music' },
    { relativePath: path.join('Shows', 'Season 1', 'Hero’s Journey #1 100%.mkv'), kind: 'video' },
  ]);
});

test('lists .ts videos but not TypeScript code', async () => {
  const stream = Buffer.alloc(188 * 4);
  for (let at = 0; at < stream.length; at += 188) stream[at] = 0x47;
  await put('recording.ts', stream);
  await put('code.ts', 'export const answer = 42;\n'.repeat(40));
  await put('empty.ts', '');
  expect(await names()).toEqual(['recording.ts']);
});

test('lists less common kinds, and names the ones it leaves out', async () => {
  const listed = ['a.m4b', 'a.mka', 'a.ape', 'a.wv', 'a.ogv', 'a.vob', 'a.m2v', 'a.divx', 'a.3g2', 'a.mpe', 'a.asf', 'a.ac3'];
  for (const name of [...listed, 'book.aax', 'tune.MID']) await put(name);
  await put('sound.dts', Buffer.from('7ffe800100', 'hex'));
  await put('board.dts', '/dts-v1/;');
  const { files, unsupported } = await scanFolder(folder);
  expect(files.map((file) => file.relativePath).sort()).toEqual([...listed, 'sound.dts'].sort());
  expect(unsupported.sort()).toEqual(['book.aax', 'tune.MID']);
});

test('does not follow a link back to the same folder', async () => {
  await put('song.mp3');
  await symlink(folder, path.join(folder, 'loop'), 'junction');
  expect(await names()).toEqual(['song.mp3']);
});

test('reports a folder that is not there', async () => {
  await expect(scanFolder(path.join(folder, 'missing'))).rejects.toThrow();
});

test('lists files that hold nothing yet separately', async () => {
  await put('song.mp3', '');
  await put('code.ts', 'export const answer = 42;');
  const { files, skipped } = await scanFolder(folder);
  expect(files).toEqual([]);
  expect(skipped.map((file) => file.relativePath).sort()).toEqual(['code.ts', 'song.mp3']);
});

test('can be stopped', async () => {
  await put('song.mp3');
  await expect(scanFolder(folder, AbortSignal.abort())).rejects.toThrow();
});

test('knows media files by name', () => {
  expect(['a.MP3', 'b.mkv', 'c.txt', 'mp3', 'd.mp3.part'].map(isMediaName)).toEqual([true, true, false, false, false]);
});
