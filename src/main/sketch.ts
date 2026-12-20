import { open } from 'node:fs/promises';
import type { MediaKind } from '../shared/types.ts';

/** How many of the smallest hashes are kept. */
const KEPT = 256;
/** Each hash covers this many bytes. */
const REACH = 32;
const WINDOWS = 32;
/** Music up to 64 MB is read whole. Videos are sampled, because tags barely move their contents. */
const WINDOW_BYTES: Record<MediaKind, number> = { music: 2 * 1024 * 1024, video: 512 * 1024 };
/** Unrelated files have almost nothing in common. Adding a large cover picture to a song leaves well over this. */
const SAME_CONTENT = 0.3;

/** A fixed random number for every byte value. Changing these would make saved sketches useless. */
const MIX = new Int32Array(256);
for (let n = 0, state = 0x9e3779b9; n < MIX.length; n += 1) {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  MIX[n] = state;
}

/**
 * Describes what is in a file so that two files can be compared even if bytes were added or removed,
 * as editing tags does. Every run of 32 bytes is hashed, and the smallest hashes are kept (MinHash).
 */
export async function sketch(file: string, kind: MediaKind): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const smallest = new Set<number>();
    let limit = 2 ** 31;
    const cut = () => {
      const sorted = [...smallest].sort((a, b) => a - b);
      for (const hash of sorted.splice(KEPT)) smallest.delete(hash);
      if (sorted.length === KEPT) limit = sorted[KEPT - 1]!;
    };

    const buffer = Buffer.alloc(Math.min(size, WINDOW_BYTES[kind]));
    const windows = Math.min(WINDOWS, Math.ceil(size / Math.max(1, buffer.length)));
    for (let n = 0; n < windows; n += 1) {
      const start = windows === 1 ? 0 : Math.floor(((size - buffer.length) * n) / (windows - 1));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      let hash = 0;
      let last = limit;
      for (let at = 0; at < bytesRead; at += 1) {
        hash = ((hash << 1) + MIX[buffer[at]!]!) | 0;
        if (hash >= limit || hash === last || at < REACH - 1) continue;
        last = hash;
        smallest.add(hash);
        if (smallest.size >= KEPT * 4) cut();
      }
    }
    cut();
    return Buffer.from(Int32Array.from(smallest).sort().buffer);
  } finally {
    await handle.close();
  }
}

const hashesIn = (saved: Uint8Array) => {
  const bytes = Buffer.from(saved);
  return Array.from({ length: Math.floor(bytes.length / 4) }, (_, n) => bytes.readInt32LE(n * 4));
};

/** Whether two sketches are of the same recording. */
export function sameContent(a: Uint8Array, b: Uint8Array): boolean {
  const first = new Set(hashesIn(a));
  const second = new Set(hashesIn(b));
  const smallest = [...new Set([...first, ...second])].sort((x, y) => x - y).slice(0, KEPT);
  const shared = smallest.filter((hash) => first.has(hash) && second.has(hash)).length;
  return smallest.length > 0 && shared / smallest.length >= SAME_CONTENT;
}
