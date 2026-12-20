import type { ActionResult, UndoResult } from '../shared/types.ts';
import type { AppContextValue } from './app-context.ts';

/**
 * Does something without asking first, then says so with an Undo button, if it can be undone.
 * Answers whether it worked.
 */
export async function withUndo(
  { run, say }: Pick<AppContextValue, 'run' | 'say'>,
  action: Promise<UndoResult | ActionResult>,
  done: string,
  undone: string,
): Promise<boolean> {
  let token = 0;
  const worked = await run(
    action.then((result) => {
      if (result.ok && 'undo' in result) token = result.undo;
      return result;
    }),
  );
  if (!worked) return false;
  if (!token) say(done);
  else {
    say(done, async () => {
      if (await run(window.media.undo(token))) say(undone);
    });
  }
  return true;
}
