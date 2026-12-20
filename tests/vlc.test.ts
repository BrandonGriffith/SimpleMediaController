import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { buildPlaylist } from '../src/main/vlc.ts';

test('keeps the order and survives unusual characters in names', () => {
  const paths = ['D:\\Music\\Hero’s Journey #1 100%.mp3', 'C:\\日本語\\a b & c.mp4', 'D:\\Music\\plain.mp3'];
  const lines = buildPlaylist(paths).trimEnd().split('\n');
  expect(lines[0]).toBe('#EXTM3U');
  const links = lines.filter((line) => !line.startsWith('#'));
  expect(links.map((link) => fileURLToPath(link))).toEqual(paths);
});
