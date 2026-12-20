import type { ActionResult, UndoResult } from '../shared/types.ts';
import type { AppContextValue } from './app-context.ts';

/**
 * Does something without asking first, then says so with an Undo button, if it can be undone.
 * done may be worked out once it is known what happened. Answers whether it worked.
 */
export async function withUndo(
  { run, say }: Pick<AppContextValue, 'run' | 'say'>,
  action: Promise<UndoResult | ActionResult>,
  done: string | (() => string),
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
  const message = typeof done === 'string' ? done : done();
  if (!token) say(message);
  else {
    say(message, async () => {
      if (await run(window.media.undo(token))) say(undone);
    });
  }
  return true;
}
