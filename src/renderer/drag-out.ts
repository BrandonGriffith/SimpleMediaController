import type { ActionResult } from '../shared/types.ts';

// While files are dragged out of the app, the window mustn't take them for folders being dropped in.
let outgoing = false;
export const isDraggingOut = () => outgoing;

/** Hands the files to Windows, as if dragged from File Explorer. It answers once they are dropped. */
export async function dragOut(itemIds: number[], run: (action: Promise<ActionResult>) => Promise<boolean>) {
  outgoing = true;
  try {
    await run(window.media.dragFiles(itemIds));
  } finally {
    outgoing = false;
  }
}
