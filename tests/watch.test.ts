import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FolderWatcher } from '../src/main/watch.ts';

const QUIET_MS = 200;
/** Long enough for a change to have been reported, if it was going to be. */
const LONG_ENOUGH = 700;

let folder: string;
let one: string;
let two: string;
let changes: number[];
let watcher: FolderWatcher;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'smc-watch-'));
  one = path.join(folder, 'one');
  two = path.join(folder, 'two');
  await mkdir(path.join(one, 'sub'), { recursive: true });
  await mkdir(two);
  changes = [];
  watcher = new FolderWatcher((id) => changes.push(id), QUIET_MS, 10_000, 300);
});
afterEach(async () => {
  await watcher.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const reported = (...ids: number[]) =>
  vi.waitFor(() => expect([...new Set(changes)].sort()).toEqual(ids), { timeout: 5000, interval: 25 });

/** Watching starts in the background, so this keeps making changes until one is noticed. */
async function ready(...folders: [id: number, path: string][]) {
  for (const [id, place] of folders) {
    for (let tries = 0; tries < 20 && !changes.includes(id); tries++) {
      await writeFile(path.join(place, 'ready.mp3'), 'x'.repeat(tries + 1));
      await wait(QUIET_MS + 150);
    }
    expect(changes).toContain(id);
  }
  await wait(LONG_ENOUGH);
  changes.length = 0;
}

test('reports several changes in one folder once, after things go quiet', async () => {
  watcher.watch([{ id: 1, path: one }, { id: 2, path: two }]);
  await ready([1, one], [2, two]);
  await Promise.all([1, 2, 3, 4, 5].map((n) => writeFile(path.join(one, 'sub', `${n} #日本語.mp3`), 'x')));
  await reported(1);
  await wait(LONG_ENOUGH);
  expect(changes).toEqual([1]);
});

test('reports now and then while changes never stop', async () => {
  await watcher.close();
  watcher = new FolderWatcher((id) => changes.push(id), 60_000, 300);
  watcher.watch([{ id: 1, path: one }]);
  await ready([1, one]);
  await writeFile(path.join(one, 'a.mp3'), 'x');
  await reported(1);
});

test('leaves unchanged folders alone, and stops watching removed ones', async () => {
  watcher.watch([{ id: 1, path: one }, { id: 2, path: two }]);
  await ready([1, one], [2, two]);
  watcher.watch([{ id: 2, path: two }]);
  await writeFile(path.join(one, 'a.mp3'), 'x');
  // Noticed straight away, so this one was never restarted.
  await writeFile(path.join(two, 'a.mp3'), 'x');
  await reported(2);
  await wait(LONG_ENOUGH);
  expect(changes).toEqual([2]);
});

test('ignores the folders that are never scanned', async () => {
  await mkdir(path.join(one, 'node_modules'));
  watcher.watch([{ id: 1, path: one }]);
  await ready([1, one]);
  await writeFile(path.join(one, 'node_modules', 'a.mp3'), 'x');
  await wait(LONG_ENOUGH);
  expect(changes).toEqual([]);
});

test('survives a folder that is missing or goes away, and can watch it again', { timeout: 20_000 }, async () => {
  const gone = path.join(folder, 'gone');
  watcher.watch([{ id: 1, path: one }, { id: 3, path: gone }]);
  await ready([1, one]);
  await rename(one, gone);
  await reported(1);
  await wait(LONG_ENOUGH);

  await mkdir(one);
  changes.length = 0;
  watcher.watch([{ id: 1, path: one }, { id: 3, path: gone }]);
  await ready([1, one], [3, gone]);
  await rm(gone, { recursive: true });
  await reported(3);
});

test('reports nothing after it is closed', async () => {
  watcher.watch([{ id: 1, path: one }]);
  await ready([1, one]);
  await writeFile(path.join(one, 'a.mp3'), 'x');
  await watcher.close();
  watcher.watch([{ id: 2, path: two }]);
  await writeFile(path.join(two, 'a.mp3'), 'x');
  await wait(LONG_ENOUGH);
  expect(changes).toEqual([]);
});

test('says when a cover picture is put in a folder, without looking through the folder again', { timeout: 20_000 }, async () => {
  let pictures = 0;
  watcher.onPicture = () => (pictures += 1);
  watcher.watch([{ id: 1, path: one }]);
  await ready([1, one]);
  await writeFile(path.join(one, 'sub', 'Cover.jpg'), 'x');
  await writeFile(path.join(one, 'sub', 'Cover.jpg'), 'xy');
  await writeFile(path.join(one, 'photo.jpg'), 'x');
  await vi.waitFor(() => expect(pictures).toBe(1), { timeout: 5000, interval: 25 });
  await wait(LONG_ENOUGH);
  expect(pictures).toBe(1);
  expect(changes).toEqual([]);
});

test('reports only media files and folders', { timeout: 20_000 }, async () => {
  await writeFile(path.join(one, 'sub', 'song.mp3'), 'x');
  watcher.watch([{ id: 1, path: one }]);
  await ready([1, one]);
  await writeFile(path.join(one, 'notes.txt'), 'x');
  await writeFile(path.join(one, 'notes.txt'), 'more');
  await rm(path.join(one, 'notes.txt'));
  await wait(LONG_ENOUGH);
  expect(changes).toEqual([]);

  const changesAfter = async (work: Promise<unknown>) => {
    await work;
    await reported(1);
    await wait(LONG_ENOUGH);
    changes.length = 0;
  };
  await changesAfter(rename(path.join(one, 'sub'), path.join(one, 'renamed')));
  await changesAfter(rename(path.join(one, 'renamed'), path.join(two, 'moved out')));
  await changesAfter(rename(path.join(two, 'moved out'), path.join(one, 'moved in')));
  await changesAfter(rm(path.join(one, 'moved in'), { recursive: true }));
});
