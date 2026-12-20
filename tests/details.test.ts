import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { readDetails } from '../src/main/details.ts';
import { findOnPath, findTool } from '../src/main/ffmpeg.ts';

const ffmpeg = await findTool('ffmpeg');
const ffprobe = await findTool('ffprobe');

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'smc-details-'));
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const make = (file: string, ...args: string[]) =>
  execFileSync(ffmpeg!, ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', ...args, `file:${file}`], { windowsHide: true });

test.skipIf(!ffmpeg)('reads the tags and length of a song', async () => {
  const file = path.join(folder, 'song.mp3');
  make(file, '-i', 'anullsrc', '-t', '1', '-metadata', 'title= Quiet ', '-metadata', 'artist=Nobody');
  const details = await readDetails(file);
  expect(details).toMatchObject({ title: 'Quiet', artist: 'Nobody', album: null });
  expect(details.duration).toBeCloseTo(1, 0);
});

test.skipIf(!ffmpeg)('reads the track and disc numbers and the album artist', async () => {
  const file = path.join(folder, 'track.mp3');
  make(file, '-i', 'anullsrc', '-t', '1', '-metadata', 'track=3/12', '-metadata', 'disc=2', '-metadata', 'album_artist=Various Artists');
  expect(await readDetails(file)).toMatchObject({ track: 3, disc: 2, albumArtist: 'Various Artists' });
  const untagged = path.join(folder, 'untagged.mp3');
  make(untagged, '-i', 'anullsrc', '-t', '1');
  expect(await readDetails(untagged)).toMatchObject({ track: null, disc: null, albumArtist: null });
});

test.skipIf(!ffmpeg || !ffprobe)('finds the length of a video that only ffprobe understands', async () => {
  const file = path.join(folder, '-Hero’s #1 100% %d 日本語.avi');
  make(file, '-i', 'color=red:size=64x48:rate=10', '-t', '2', '-c:v', 'mpeg4');
  expect((await readDetails(file)).duration).toBeCloseTo(2, 1);
});

test('gives empty details for a missing or damaged file', async () => {
  const nothing = { title: null, artist: null, album: null, albumArtist: null, track: null, disc: null, duration: null };
  const file = path.join(folder, 'broken.mp4');
  await writeFile(file, 'not a video');
  expect(await readDetails(file)).toEqual(nothing);
  expect(await readDetails(path.join(folder, 'missing.mp3'))).toEqual(nothing);
});

test.skipIf(!ffmpeg || !ffprobe)('ignores a playlist that is dressed up as a video', async () => {
  make(path.join(folder, 'part.ts'), '-i', 'color=red:size=64x48:rate=10', '-t', '1', '-c:v', 'mpeg2video');
  const file = path.join(folder, 'trap.mp4');
  await writeFile(file, 'ffconcat version 1.0\nfile part.ts\nduration 1\n');
  expect((await readDetails(file)).duration).toBeNull();
});

test('looks for programs only in full folder paths', async () => {
  const tools = path.join(folder, 'tools');
  await mkdir(path.join(folder, 'folder', 'thing.exe'), { recursive: true });
  await mkdir(tools);
  await writeFile(path.join(tools, 'thing.exe'), '');
  expect(await findOnPath('thing', `.;;${path.join(folder, 'folder')}`)).toBeNull();
  // A real program, but named from the current folder.
  const relative = path.join('node_modules', 'electron', 'dist');
  expect(await findOnPath('electron', path.resolve(relative))).not.toBeNull();
  expect(await findOnPath('electron', relative)).toBeNull();
  expect(await findOnPath('thing', `.;"${tools}"`)).toBe(path.join(tools, 'thing.exe'));
});
