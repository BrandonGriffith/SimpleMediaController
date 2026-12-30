import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { findTool } from '../src/main/ffmpeg.ts';
import { isCoverName, pickCover, Thumbnails } from '../src/main/thumbnails.ts';

const ffmpeg = await findTool('ffmpeg');

let folder: string;
let cache: string;
let media: string;
let thumbnails: Thumbnails;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'smc-thumbs-'));
  cache = path.join(folder, 'cache');
  media = path.join(folder, 'media');
  await mkdir(media);
  thumbnails = new Thumbnails(cache);
});
afterEach(async () => {
  thumbnails.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const run = (...args: string[]) =>
  execFileSync(ffmpeg!, ['-nostdin', '-loglevel', 'error', ...args], { windowsHide: true });
const picture = (file: string, color: string, size: string) =>
  run('-f', 'lavfi', '-i', `color=${color}:size=${size}`, '-frames:v', '1', '-update', '1', file);

/** The size and average color of a picture. */
function look(file: string) {
  const bytes = run('-i', `file:${file}`, '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1');
  const info = run('-i', `file:${file}`, '-pix_fmt', 'yuv420p', '-f', 'yuv4mpegpipe', 'pipe:1').toString('latin1', 0, 80);
  const [, width, height] = /W(\d+) H(\d+)/.exec(info)!;
  return { width: Number(width), height: Number(height), red: bytes[0]!, green: bytes[1]!, blue: bytes[2]! };
}

const song = (size = 1) => ({ id: 1, kind: 'music' as const, size, duration: 1 });
const video = (duration: number | null = 2) => ({ id: 2, kind: 'video' as const, size: 1, duration });

describe.skipIf(!ffmpeg)('with ffmpeg', () => {
  test('takes a frame from a little way into a video, whatever its name', async () => {
    const file = path.join(media, '-Hero’s #1 100% %d 日本語.mp4');
    const black = 'color=black:size=640x360:rate=10:duration=0.1[a]';
    const lime = 'color=lime:size=640x360:rate=10:duration=1.9[b]';
    run('-f', 'lavfi', '-i', `${black};${lime};[a][b]concat`, '-c:v', 'mpeg4', `file:${file}`);
    const made = await thumbnails.get(video(), file);
    expect(made).toBe(path.join(cache, '2-1.jpg'));
    const seen = look(made!);
    expect(seen).toMatchObject({ width: 320, height: 180 });
    expect(seen.green).toBeGreaterThan(200);
  });

  test('uses the first frame when the length is wrong or unknown', async () => {
    const file = path.join(media, 'short.mp4');
    run('-f', 'lavfi', '-i', 'color=red:size=90x160:rate=10:duration=0.5', '-c:v', 'mpeg4', file);
    expect(look((await thumbnails.get(video(null), file))!)).toMatchObject({ width: 90, height: 160 });
    expect(await thumbnails.get({ ...video(900), id: 3 }, file)).not.toBeNull();
  });

  test('prefers the cover inside a song to the one beside it', async () => {
    const inside = path.join(folder, 'inside.png');
    picture(inside, 'red', '600x600');
    picture(path.join(media, 'Folder.jpg'), 'blue', '400x200');
    const plain = path.join(media, 'plain.mp3');
    const tagged = path.join(media, 'tagged.mp3');
    run('-f', 'lavfi', '-i', 'anullsrc', '-t', '1', plain);
    run('-i', plain, '-i', inside, '-map', '0', '-map', '1', '-c', 'copy', '-disposition:v', 'attached_pic', tagged);

    const fromInside = look((await thumbnails.get(song(), tagged))!);
    expect(fromInside).toMatchObject({ width: 320, height: 320 });
    expect(fromInside.red).toBeGreaterThan(200);
    const fromBeside = look((await thumbnails.get({ ...song(), id: 5 }, plain))!);
    expect(fromBeside).toMatchObject({ width: 320, height: 160 });
    expect(fromBeside.blue).toBeGreaterThan(200);
  });

  test('keeps pictures for when the file is out of reach, and replaces them when it changes', async () => {
    const file = path.join(media, 'song.mp3');
    await writeFile(file, 'not really a song');
    picture(path.join(media, 'cover.png'), 'red', '50x40');
    expect(await thumbnails.get(song(), null)).toBeNull();
    const first = await thumbnails.get(song(), file);
    expect(look(first!)).toMatchObject({ width: 50, height: 40 });
    expect(await thumbnails.get(song(), null)).toBe(first);
    await writeFile(path.join(cache, '11-1.jpg'), 'another item');

    expect(await thumbnails.get(song(2), file)).toBe(path.join(cache, '1-2.jpg'));
    expect((await readdir(cache)).sort()).toEqual(['1-2.jpg', '11-1.jpg']);
  });

  test('replaces the picture of a changed cover after looking again', async () => {
    const file = path.join(media, 'song.mp3');
    const cover = path.join(media, 'cover.jpg');
    await writeFile(file, 'not really a song');
    picture(cover, 'red', '50x40');
    const first = await thumbnails.get(song(), file);
    const madeAt = (await stat(first!)).mtimeMs;
    await wait(20);
    thumbnails.lookAgain();
    expect(await thumbnails.get(song(), file)).toBe(first);
    expect((await stat(first!)).mtimeMs).toBe(madeAt);

    await rm(cover);
    picture(cover, 'blue', '50x40');
    // As if copied from somewhere, which keeps its old date.
    await utimes(cover, new Date(0), new Date(0));
    thumbnails.lookAgain();
    expect(look((await thumbnails.get(song(), file))!).blue).toBeGreaterThan(200);

    // A broken cover doesn't take the picture away.
    await wait(20);
    await writeFile(cover, 'broken');
    thumbnails.lookAgain();
    expect(await thumbnails.get(song(), file)).toBe(first);
    expect(look(first!).blue).toBeGreaterThan(200);
  });

  test('deletes the pictures of forgotten items only', async () => {
    const file = path.join(media, 'clip.mp4');
    run('-f', 'lavfi', '-i', 'color=red:size=64x64:duration=1', file);
    for (const id of [2, 22]) await thumbnails.get({ ...video(1), id }, file);
    await thumbnails.forget([2]);
    expect(await readdir(cache)).toEqual(['22-1.jpg']);
  });

  test('finds pictures saved before it started, reading the folder only once', async () => {
    await mkdir(cache, { recursive: true });
    for (const name of ['3-5.jpg', '33-5.jpg', '4-1.jpg', 'notes.txt']) await writeFile(path.join(cache, name), 'x');
    await thumbnails.forget([3, 4]);
    expect((await readdir(cache)).sort()).toEqual(['33-5.jpg', 'notes.txt']);
  });

  test('deletes pictures of items that no longer exist, but not of newer ones', async () => {
    await mkdir(cache, { recursive: true });
    for (const name of ['1-5.jpg', '2-5.jpg', '3-5.jpg', '9-5.jpg']) await writeFile(path.join(cache, name), 'x');
    await thumbnails.keepOnly([1, 3, 4]);
    expect((await readdir(cache)).sort()).toEqual(['1-5.jpg', '3-5.jpg', '9-5.jpg']);
  });

  test('handles many requests at once, also for the same item', async () => {
    const file = path.join(media, 'song.mp3');
    await writeFile(file, 'x');
    picture(path.join(media, 'cover.jpg'), 'red', '50x40');
    const ids = [1, 1, 1, 2, 3, 4, 5];
    const made = await Promise.all(ids.map((id) => thumbnails.get({ ...song(), id }, file)));
    expect(made).toEqual(ids.map((id) => path.join(cache, `${id}-1.jpg`)));
    expect(await readdir(cache)).toHaveLength(5);
  });

  test('does not follow a playlist that is dressed up as a video', async () => {
    run('-f', 'lavfi', '-i', 'color=red:size=64x48:rate=10:duration=1', '-c:v', 'mpeg2video', path.join(media, 'part.ts'));
    const file = path.join(media, 'trap.mp4');
    await writeFile(file, 'ffconcat version 1.0\nfile part.ts\nduration 1\n');
    expect(await thumbnails.get(video(), file)).toBeNull();
  });

  test('does not retry a file without a picture until the app is started again', async () => {
    const file = path.join(media, 'song.mp3');
    await writeFile(file, 'x');
    expect(await thumbnails.get(song(), file)).toBeNull();
    picture(path.join(media, 'cover.jpg'), 'red', '50x40');
    expect(await thumbnails.get(song(), file)).toBeNull();
    expect(await new Thumbnails(cache).get(song(), file)).not.toBeNull();
  });

  test('never changes the media file, and makes nothing once closed', async () => {
    const file = path.join(media, 'long.mp4');
    run('-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10:duration=3', '-c:v', 'mpeg4', file);
    const before = [await readFile(file), (await stat(file)).mtimeMs];
    expect(await thumbnails.get(video(3), file)).not.toBeNull();
    expect([await readFile(file), (await stat(file)).mtimeMs]).toEqual(before);

    const waiting = [5, 6, 7, 8].map((id) => thumbnails.get({ ...video(3), id }, file));
    thumbnails.close();
    expect(await Promise.all(waiting)).toEqual([null, null, null, null]);
    expect(await readdir(cache)).toEqual(['2-1.jpg']);
  });
});

test('picks the best cover picture beside the music, including those Windows Media Player saves', () => {
  expect(pickCover(['song.mp3', 'AlbumArtSmall.jpg', 'Folder.JPG'])).toBe('Folder.JPG');
  expect(pickCover(['AlbumArtSmall.jpg', 'AlbumArt_{1A2B}_Small.jpg', 'AlbumArt_{1A2B}_Large.jpg'])).toBe('AlbumArt_{1A2B}_Large.jpg');
  expect(pickCover(['AlbumArtSmall.jpg'])).toBe('AlbumArtSmall.jpg');
  expect(pickCover(['photo.jpg', 'song.mp3'])).toBeNull();
  expect(isCoverName('D:\\Music\\Album\\cover.PNG')).toBe(true);
  expect(isCoverName('D:\\Music\\Album\\holiday.jpg')).toBe(false);
});
