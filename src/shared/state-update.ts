import type { LibraryItem, LibraryState } from './types.ts';

/** A state as the app remembers sending it: each part and each item as text, to tell what changed. */
export interface SentState {
  version: number;
  parts: Map<string, string>;
  items: Map<number, string>;
  /** The items themselves. One that is still the same object hasn't changed, so it needn't be compared. */
  objects: Map<number, LibraryItem>;
  order: string;
}

/** Everything, for a page that has nothing yet or has lost track. */
export interface FullState {
  version: number;
  state: LibraryState;
}

/** Only what changed since version `from`. */
export interface StateChange {
  version: number;
  from: number;
  changed: Partial<Omit<LibraryState, 'items'>>;
  /** New or changed items. */
  items: LibraryItem[];
  removed: number[];
  /** Every item's number in order, when the order changed. */
  order?: number[];
}

export type StateUpdate = FullState | StateChange;

export function remember(state: LibraryState, version: number, before: SentState | null = null): SentState {
  const parts = new Map<string, string>();
  for (const [key, value] of Object.entries(state)) if (key !== 'items') parts.set(key, JSON.stringify(value));
  const textOf = (item: LibraryItem) =>
    before?.objects.get(item.id) === item ? before.items.get(item.id)! : JSON.stringify(item);
  return {
    version,
    parts,
    items: new Map(state.items.map((item) => [item.id, textOf(item)])),
    objects: new Map(state.items.map((item) => [item.id, item])),
    order: state.items.map((item) => item.id).join(),
  };
}

/** Answers the update to send, and what the page will have once it has it. */
export function makeUpdate(before: SentState | null, state: LibraryState): { update: StateUpdate; sent: SentState } {
  const version = (before?.version ?? 0) + 1;
  const sent = remember(state, version, before);
  if (!before) return { update: { version, state }, sent };
  const changed: Record<string, unknown> = {};
  for (const [key, text] of sent.parts) if (before.parts.get(key) !== text) changed[key] = state[key as keyof LibraryState];
  const update: StateChange = {
    version,
    from: before.version,
    changed,
    items: state.items.filter((item) => before.items.get(item.id) !== sent.items.get(item.id)),
    removed: [...before.items.keys()].filter((id) => !sent.items.has(id)),
  };
  if (sent.order !== before.order) update.order = state.items.map((item) => item.id);
  return { update, sent };
}

/**
 * Applies an update to what the page has. Items that didn't change stay the same objects, so nothing
 * has to be worked out again for them. Answers null if the update doesn't follow on from it.
 */
export function applyUpdate(current: FullState | null, update: StateUpdate): FullState | null {
  if (!('from' in update)) return update;
  if (!current || current.version !== update.from) return null;
  const items = new Map(current.state.items.map((item) => [item.id, item]));
  for (const id of update.removed) items.delete(id);
  for (const item of update.items) items.set(item.id, item);
  const order = update.order ?? current.state.items.map((item) => item.id).filter((id) => items.has(id));
  return {
    version: update.version,
    state: { ...current.state, ...update.changed, items: order.map((id) => items.get(id)!) },
  };
}
