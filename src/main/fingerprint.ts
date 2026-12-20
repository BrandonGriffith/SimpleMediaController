import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

const SAMPLE = 64 * 1024;
const SAMPLES = 16;

/** Identifies a file by its size and 16 samples spread from its first byte to its last. */
export async function fingerprint(file: string): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const hash = createHash('sha256');
    const read = async (start: number, length: number) => {
      const buffer = Buffer.alloc(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await handle.read(buffer, done, length - done, start + done);
        if (bytesRead === 0) throw new Error('The file changed while it was being read.');
        done += bytesRead;
      }
      hash.update(buffer);
    };
    if (size <= SAMPLE * SAMPLES) await read(0, size);
    else for (let n = 0; n < SAMPLES; n += 1) await read(Math.floor(((size - SAMPLE) * n) / (SAMPLES - 1)), SAMPLE);
    return `1:${size}:${hash.digest('hex')}`;
  } finally {
    await handle.close();
  }
}
