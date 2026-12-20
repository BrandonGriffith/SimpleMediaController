import { stat } from 'node:fs/promises';
import path from 'node:path';

/** How the library finds drives. Tests replace it to imitate drives changing letters. */
export interface Drives {
  rootOf(folder: string): string;
  /** The drive's own serial number, which stays the same when its letter changes. Null if it isn't there. */
  volumeAt(root: string): Promise<string | null>;
  roots(): string[];
}

export const windowsDrives: Drives = {
  rootOf: (folder) => path.parse(folder).root,
  volumeAt: (root) => stat(root, { bigint: true }).then((info) => String(info.dev), () => null),
  roots: () => Array.from({ length: 24 }, (_, n) => `${String.fromCharCode(67 + n)}:\\`),
};
