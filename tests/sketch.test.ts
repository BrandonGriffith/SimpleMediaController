import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Crashes } from '../src/main/crashes.ts';
import { sameContent, sketch } from '../src/main/sketch.ts';
import { zoomFor } from '../src/main/zoom.ts';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'smc-sketch-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true });
});
const of = async (data: Buffer, kind: 'music' | 'video' = 'music') => {
  await writeFile(path.join(folder, 'file'), data);
  return sketch(path.join(folder, 'file'), kind);
};
const MB = 1024 * 1024;

test('a song with new tags or a cover is the same, and another song is not', async () => {
  const song = randomBytes(4 * MB);
  const cover = randomBytes(MB);
  const before = await of(song);
  expect(sameContent(before, await of(Buffer.concat([Buffer.from('a longer title'), song])))).toBe(true);
  expect(sameContent(before, await of(Buffer.concat([cover, song])))).toBe(true);
  expect(sameContent(before, await of(Buffer.concat([song, cover])))).toBe(true);
  expect(sameContent(before, await of(randomBytes(4 * MB)))).toBe(false);
  // Two songs from one album share their cover.
  const other = await of(Buffer.concat([cover, randomBytes(4 * MB)]));
  expect(sameContent(await of(Buffer.concat([cover, song])), other)).toBe(false);
});

test('a large video is recognized after its title changes', async () => {
  const video = randomBytes(40 * MB);
  const before = await of(video, 'video');
  expect(sameContent(before, await of(Buffer.concat([Buffer.from('a longer title'), video]), 'video'))).toBe(true);
  expect(sameContent(before, await of(randomBytes(40 * MB), 'video'))).toBe(false);
});

test('tiny and silent files don’t break it', async () => {
  expect(sameContent(await of(Buffer.from('x')), await of(Buffer.from('y')))).toBe(false);
  const silence = await of(Buffer.alloc(MB));
  expect(sameContent(silence, silence)).toBe(true);
});

test('a page that keeps crashing is not reloaded forever', () => {
  const crashes = new Crashes();
  expect([0, 1, 2, 3].map((now) => crashes.shouldReload(now))).toEqual([true, true, true, false]);
  expect(crashes.shouldReload(100_000)).toBe(true);
});

test('only Ctrl with plus, minus or zero changes the size', () => {
  const key = (name: string, more = {}) => ({ type: 'keyDown', key: name, control: true, alt: false, ...more });
  expect(zoomFor(key('='), 0)).toBe(0.5);
  expect(zoomFor(key('-'), 0)).toBe(-0.5);
  expect(zoomFor(key('0'), 2)).toBe(0);
  expect(zoomFor(key('+'), 4)).toBe(4);
  expect(zoomFor(key('c'), 0)).toBeNull();
  expect(zoomFor(key('=', { control: false }), 0)).toBeNull();
  expect(zoomFor(key('=', { type: 'keyUp' }), 0)).toBeNull();
});
