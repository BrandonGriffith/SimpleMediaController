import { expect, test } from 'vitest';
import { applyUpdate, makeUpdate, type FullState, type SentState } from '../src/shared/state-update.ts';
import type { LibraryItem, LibraryState } from '../src/shared/types.ts';

const item = (id: number, title = `song ${id}`, favorite = false) => ({ id, title, favorite }) as unknown as LibraryItem;
const library = (items: LibraryItem[], scanning = false) =>
  ({ profile: null, profiles: [], folders: [], items, playlists: [], history: [], scanning, notice: null }) as unknown as LibraryState;

test('only what changed is sent, and the page ends up with the same as the app', () => {
  let sent: SentState | null = null;
  let page: FullState | null = null;
  const send = (state: LibraryState) => {
    const made = makeUpdate(sent, state);
    sent = made.sent;
    page = applyUpdate(page, made.update);
    expect(page?.state).toEqual(state);
    return made.update;
  };

  send(library([item(1), item(2), item(3)]));
  const kept = page!.state.items[0];
  const starred = send(library([item(1), item(2, 'song 2', true), item(3)]));
  expect(starred).toMatchObject({ changed: {}, items: [item(2, 'song 2', true)], removed: [] });
  expect(starred).not.toHaveProperty('order');
  expect(page!.state.items[0]).toBe(kept);

  expect(send(library([item(1), item(2, 'song 2', true), item(3)], true))).toMatchObject({ changed: { scanning: true }, items: [] });
  expect(send(library([item(4), item(1), item(3)]))).toMatchObject({ items: [item(4)], removed: [2], order: [4, 1, 3] });
  send(library([]));
  send(library([item(5), item(6)]));
});

test('an item that is still the same object is taken as unchanged, without comparing it', () => {
  const kept = item(1);
  const first = makeUpdate(null, library([kept, item(2)]));
  // Changed behind its back: the same object means the same item, as the app never changes one it sent.
  (kept as { title: string }).title = 'renamed';
  const second = makeUpdate(first.sent, library([kept, item(2, 'other')]));
  expect(second.update).toMatchObject({ items: [item(2, 'other')], removed: [] });
});

test('an update that doesn’t follow on from what the page has is refused', () => {
  const first = makeUpdate(null, library([item(1)]));
  const second = makeUpdate(first.sent, library([item(1), item(2)]));
  const third = makeUpdate(second.sent, library([item(2)]));
  const page = applyUpdate(null, first.update);
  expect(applyUpdate(page, third.update)).toBeNull();
  expect(applyUpdate(null, second.update)).toBeNull();
});
