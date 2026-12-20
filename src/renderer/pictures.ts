import type { ActionResult } from '../shared/types.ts';

// Pictures already known to be missing, so scrolling back doesn't ask again.
const missing = new Set<string>();
// Goes up each time missing pictures are looked for again, so they are asked for afresh.
let round = 0;
const listeners = new Set<() => void>();

export const isMissing = (key: string) => missing.has(key);
export const markMissing = (key: string) => void missing.add(key);
export const pictureRound = () => round;
export function onPictureRound(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** After looking for changes: a cover picture may have been put in a folder since. */
export function lookForPicturesAgain() {
  missing.clear();
  round += 1;
  for (const listener of listeners) listener();
}

/** Looks through one folder, or all of them, for new, changed and removed files, and for pictures put beside them. */
export function checkForChanges(run: (action: Promise<ActionResult>) => Promise<boolean>, folderId?: number) {
  const asked = run(window.media.rescan(folderId));
  lookForPicturesAgain();
  return asked;
}
