import type { ActionResult } from '../shared/types.ts';

// Pictures already known to be missing, so scrolling back doesn't ask again. Each round of looking again has new keys.
const missing = new Set<string>();

export const isMissing = (key: string) => missing.has(key);
export const markMissing = (key: string) => void missing.add(key);

/** Looks through one folder, or all of them, for new, changed and removed files, and for pictures put beside them. */
export function checkForChanges(run: (action: Promise<ActionResult>) => Promise<boolean>, folderId?: number) {
  return run(window.media.rescan(folderId));
}
