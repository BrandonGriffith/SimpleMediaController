import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openWithArguments } from '../src/main/open-with.ts';
import { buildPlaylist, playerArguments, playlistFileName, playPlaylist, readPlaylist, shuffled } from '../src/main/vlc.ts';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'smc-player-'));
  // The playlist is written to the temp folder, where the real app may have its own.
  vi.stubEnv('TEMP', folder);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('keeps the order and survives unusual characters in names', () => {
  const paths = ['D:\\Music\\Hero’s Journey #1 100%.mp3', 'C:\\日本語\\a b & c.mp4', 'D:\\Music\\plain.mp3'];
  const lines = buildPlaylist(paths).trimEnd().split('\n');
  expect(lines[0]).toBe('#EXTM3U');
  const links = lines.filter((line) => !line.startsWith('#'));
  expect(links.map((link) => fileURLToPath(link))).toEqual(paths);
});

test('a playlist to keep has plain paths, and a file name Windows allows', () => {
  const paths = ['D:\\Music\\Hero’s Journey #1 100%.mp3', 'C:\\日本語\\a b & c.mp4'];
  expect(buildPlaylist(paths, true)).toBe(
    '#EXTM3U\r\n#EXTINF:-1,Hero’s Journey #1 100%\r\nD:\\Music\\Hero’s Journey #1 100%.mp3\r\n#EXTINF:-1,a b & c\r\nC:\\日本語\\a b & c.mp4\r\n',
  );
  expect(playlistFileName('Road trip: 2026/27?')).toBe('Road trip_ 2026_27_.m3u8');
  expect(playlistFileName('Ends with dots...')).toBe('Ends with dots.m3u8');
  expect(playlistFileName('***'.replace(/\*/g, '.'))).toBe('Playlist.m3u8');
});

test('players are told each song’s artist, title and length', () => {
  const tracks = [
    { file: 'D:\\Music\\01 x.mp3', title: 'Intro', artist: 'Band', duration: 61.6 },
    { file: 'D:\\Music\\02 y.mp3', title: 'Two\nlines', artist: null, duration: null },
    { file: 'D:\\Music\\03 z.mp3', title: ' ', artist: ' ', duration: 0 },
  ];
  const info = buildPlaylist(tracks, true).split('\r\n').filter((line) => line.startsWith('#EXTINF'));
  expect(info).toEqual(['#EXTINF:62,Band - Intro', '#EXTINF:-1,Two lines', '#EXTINF:-1,03 z']);
});

test('reads the files a playlist file names, however they are written', () => {
  const file = 'D:\\Lists\\road trip.m3u';
  const text = '\uFEFF#EXTM3U\r\n#EXTINF:62,Band - Intro\r\nE:\\Music\\01 x.mp3\r\n\r\n  sub\\02 y.flac  \n..\\Other\\03 z.mp3\n'
    + 'file:///E:/Music/04%20w%C3%A9.mp3\nhttps://radio.example/stream\n';
  expect(readPlaylist(new TextEncoder().encode(text), file)).toEqual([
    'E:\\Music\\01 x.mp3',
    'D:\\Lists\\sub\\02 y.flac',
    'D:\\Other\\03 z.mp3',
    'E:\\Music\\04 wé.mp3',
  ]);
  // An older file in the Windows character set.
  expect(readPlaylist(Uint8Array.from([...'Caf'].map((c) => c.charCodeAt(0)).concat(0xe9, 0x2e, 0x6d, 0x70, 0x33)), file)).toEqual([
    'D:\\Lists\\Café.mp3',
  ]);
});

test('gives its options to VLC only', () => {
  expect(playerArguments('C:\\Program Files\\VideoLAN\\VLC\\VLC.EXE', 'list.m3u8', false)).toEqual([
    '--no-one-instance', '--no-repeat', '--no-random', '--no-loop', 'list.m3u8',
  ]);
  expect(playerArguments('C:\\VLC\\vlc.exe', 'list.m3u8', true)).toContain('--loop');
  expect(playerArguments('C:\\vlc.exe\\other.exe', 'list.m3u8', true)).toEqual(['list.m3u8']);
});

test('writes the playlist, and reports a player that is no longer there', async () => {
  await expect(playPlaylist(path.join(folder, 'missing.exe'), ['D:\\a.mp3'])).rejects.toMatchObject({ code: 'ENOENT' });
  const playlist = await readFile(path.join(folder, 'SimpleMediaController', 'now-playing.m3u8'), 'utf8');
  expect(playlist).toContain('file:///D:/a.mp3');
});

test('shuffles into a new list with the same things in it', () => {
  const list = Object.freeze(Array.from({ length: 200 }, (_, n) => n));
  const mixed = shuffled(list);
  expect(mixed).not.toEqual(list);
  expect([...mixed].sort((a, b) => a - b)).toEqual(list);
  expect(shuffled([])).toEqual([]);
});

test('hands "Open with" the path as it is, and refuses names that could end it early', () => {
  const file = 'D:\\My  Music\\Hero’s #1 100% 日本語.mp3';
  expect(openWithArguments(file)).toEqual(['shell32.dll,OpenAs_RunDLL', file]);
  for (const bad of ['D:\\a".mp3', 'D:\\a\nb.mp3', 'D:\\a\rb.mp3', 'song.mp3']) {
    expect(() => openWithArguments(bad)).toThrow('can’t open a file');
  }
});
