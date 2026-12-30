import type { AppContextValue } from './app-context.ts';
import { count } from './view.ts';

/** Sends a list to the player, and says if some of it couldn't be reached. Answers whether it worked. */
export async function playItems(
  { run, say }: Pick<AppContextValue, 'run' | 'say'>,
  itemIds: number[],
  shuffle: boolean,
  keepFirst = false,
): Promise<boolean> {
  let left = 0;
  const worked = await run(
    window.media.playList(itemIds, shuffle, keepFirst).then((result) => {
      if (result.ok) left = result.left;
      return result;
    }),
  );
  if (worked && left) {
    const playing = itemIds.length - left;
    say(`Playing ${count(playing, 'file')}. ${count(left, 'file')} that can’t be reached ${left === 1 ? 'was' : 'were'} left out.`);
  }
  return worked;
}
