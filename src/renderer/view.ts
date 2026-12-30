import type { LibraryItem, LibraryState, Playlist, PlaylistEntry, PlaylistPlace } from '../shared/types.ts';

// What each view shows, and how it is written. No React and no window here, so it can be tested alone.

export type ViewId = 'all' | 'music' | 'videos' | 'favorites' | 'recent' | 'history' | `playlist:${number}`;

export const VIEW_TITLES = {
  all: 'All',
  music: 'Music',
  videos: 'Videos',
  favorites: 'Favorites',
  recent: 'Recently added',
  history: 'History',
} as const;

/** The view last chosen, if it is one. A playlist that is gone meanwhile is dealt with where it is shown. */
export function readView(saved: string | null): ViewId {
  if (saved && (Object.hasOwn(VIEW_TITLES, saved) || /^playlist:[1-9]\d{0,15}$/.test(saved))) return saved as ViewId;
  return 'all';
}

/** One line of a view. The key is the entry's in playlists and history, where an item can appear twice. */
export interface Row {
  key: number;
  item: LibraryItem;
  openedAt?: number;
  /** Which entry of the history this belongs to. */
  play?: number;
  /** Set on the line that stands for a whole list that was played. Its item is the first of them. */
  list?: { rows: Row[]; open: boolean };
  /** Belongs to the opened list above it. */
  inside?: boolean;
}

/** The files a line stands for. */
export const rowsOf = (row: Row): Row[] => row.list?.rows ?? [row];

export const isAvailable = (row: Row) => row.item.availability === 'available';

export function playlistIn(state: LibraryState, view: ViewId): Playlist | undefined {
  if (!view.startsWith('playlist:')) return undefined;
  const id = Number(view.slice('playlist:'.length));
  return state.playlists.find((playlist) => playlist.id === id);
}

// Every playlist needs this, and the sidebar counts them all.
const itemMaps = new WeakMap<readonly LibraryItem[], Map<number, LibraryItem>>();
function itemsById(items: readonly LibraryItem[]): Map<number, LibraryItem> {
  let map = itemMaps.get(items);
  if (!map) {
    map = new Map(items.map((item) => [item.id, item]));
    itemMaps.set(items, map);
  }
  return map;
}

/** How long something counts as recently added. */
export const RECENT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export function rowsIn(state: LibraryState, view: ViewId, now = Date.now()): Row[] {
  const itemRows = (keep: (item: LibraryItem) => boolean) => state.items.filter(keep).map((item) => ({ key: item.id, item }));
  const row = (key: number, itemId: number, more?: Partial<Row>): Row[] => {
    const item = itemsById(state.items).get(itemId);
    return item ? [{ key, item, ...more }] : [];
  };
  switch (view) {
    case 'all':
      return itemRows((item) => item.availability !== 'gone');
    case 'recent':
      return itemRows((item) => item.availability !== 'gone' && now - item.addedAt < RECENT_DAYS * DAY_MS);
    case 'music':
      return itemRows((item) => item.availability !== 'gone' && item.kind === 'music');
    case 'videos':
      return itemRows((item) => item.availability !== 'gone' && item.kind === 'video');
    case 'favorites':
      return itemRows((item) => item.favorite);
    case 'history':
      // The database numbers the files of a list one after another, starting with the entry's own number.
      return state.history.flatMap(({ id, itemIds, openedAt }) =>
        itemIds.flatMap((itemId, at) => row(id + at, itemId, { openedAt, play: id })),
      );
    default:
      return (playlistIn(state, view)?.entries ?? []).flatMap((entry) => row(entry.id, entry.itemId));
  }
}

const withoutHidden = (rows: readonly Row[], hideUnavailable: boolean) => (hideUnavailable ? rows.filter(isAvailable) : rows);

/** How many rows a view shows before any search. */
export const countIn = (state: LibraryState, view: ViewId) =>
  withoutHidden(rowsIn(state, view), state.settings.hideUnavailable).length;

/** Puts each list that was played on one line, followed by its files if it is opened. */
export function groupPlays(rows: readonly Row[], open: ReadonlySet<number>): Row[] {
  const result: Row[] = [];
  for (let start = 0, end = 0; start < rows.length; start = end) {
    const first = rows[start]!;
    end = start + 1;
    while (end < rows.length && rows[end]!.play === first.play) end += 1;
    const { play } = first;
    if (play === undefined || end - start === 1) {
      result.push(...rows.slice(start, end));
      continue;
    }
    const list = { rows: rows.slice(start, end), open: open.has(play) };
    // Below zero, so it can't be mistaken for a file's own key.
    result.push({ ...first, key: -play, list });
    if (list.open) result.push(...list.rows.map((row) => ({ ...row, inside: true })));
  }
  return result;
}

/** The files that are selected, by themselves or with the list they are in. Only counts what is on screen. */
export function chosenIn(lines: readonly Row[], keys: ReadonlySet<number>): Row[] {
  const chosen = lines.filter((row) => keys.has(row.key)).flatMap(rowsOf);
  return [...new Map(chosen.map((row) => [row.key, row])).values()];
}

/** What Play sends: several chosen rows, or else everything shown, beginning with the one that is chosen. */
export function rowsToPlay(shown: readonly Row[], chosen: readonly Row[]): readonly Row[] {
  if (chosen.length > 1) return chosen;
  const start = Math.max(0, shown.findIndex((row) => row.key === chosen[0]?.key));
  return [...shown.slice(start), ...shown.slice(0, start)];
}

// Search

// Letters that don't come apart into a plain letter and an accent.
const PLAIN: Record<string, string> = { ø: 'o', ł: 'l', đ: 'd', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i', '’': "'", '‘': "'" };

export function plain(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[øłđßæœı’‘]/g, (letter) => PLAIN[letter]!);
}

const searchTexts = new WeakMap<LibraryItem, string>();
function searchText(item: LibraryItem): string {
  let text = searchTexts.get(item);
  if (text === undefined) {
    text = plain([item.title, item.artist, item.albumArtist, item.album, item.fileName, item.folders].filter(Boolean).join('\n'));
    searchTexts.set(item, text);
  }
  return text;
}

/** Every word must be somewhere in the title, artist, album, file name or the names of its folders. */
export function matcher(search: string): (item: LibraryItem) => boolean {
  const words = plain(search).split(/\s+/).filter(Boolean);
  return (item) => words.every((word) => searchText(item).includes(word));
}

// Sorting

export type SortKey = 'order' | 'opened' | 'title' | 'artist' | 'album' | 'duration' | 'size' | 'added';
export interface Sort {
  key: SortKey;
  descending: boolean;
}
export type SortGroup = 'library' | 'recent' | 'history' | 'playlist';

export const SORT_LABELS: Record<SortKey, string> = {
  order: 'Playlist order',
  opened: 'Time opened',
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  duration: 'Length',
  size: 'Size',
  added: 'Date added',
};
const COMMON_SORTS: SortKey[] = ['title', 'artist', 'album', 'duration', 'size', 'added'];

export function sortGroup(view: ViewId): SortGroup {
  if (view === 'recent' || view === 'history') return view;
  return view.startsWith('playlist:') ? 'playlist' : 'library';
}

export function sortKeys(group: SortGroup): SortKey[] {
  if (group === 'playlist') return ['order', ...COMMON_SORTS];
  return group === 'history' ? ['opened', ...COMMON_SORTS] : COMMON_SORTS;
}

/** Names start at A. Numbers and dates start with the longest, largest or newest. */
export const naturalSort = (key: SortKey): Sort => ({
  key,
  descending: key === 'opened' || key === 'duration' || key === 'size' || key === 'added',
});

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byText = (a: string, b: string) => collator.compare(a, b);
const byNumber = (a: number, b: number) => a - b;

export function sortRows(rows: readonly Row[], { key, descending }: Sort): Row[] {
  if (key === 'order') return [...rows];
  const sign = descending ? -1 : 1;
  // Items without a value go last, whichever way the list runs.
  const by = <T>(read: (row: Row) => T | null | undefined, compare: (a: T, b: T) => number, direction = sign) => (a: Row, b: Row) => {
    const first = read(a) ?? null;
    const second = read(b) ?? null;
    if (first === null || second === null) return Number(first === null) - Number(second === null);
    return compare(first, second) * direction;
  };
  const title = by((row) => row.item.title, byText, 1);
  // Within an album: disc, then track. File names often start with the track number, for songs without one.
  const inAlbum = [
    by((row) => row.item.disc, byNumber, 1),
    by((row) => row.item.track, byNumber, 1),
    by((row) => row.item.fileName, byText, 1),
  ];
  // The album's own artist keeps a compilation together, where each song has another artist.
  const albumArtist = by((row) => row.item.albumArtist || null, byText, 1);
  const album = by((row) => row.item.album || null, byText, 1);
  const orders: Record<Exclude<SortKey, 'order'>, ((a: Row, b: Row) => number)[]> = {
    opened: [by((row) => row.openedAt, byNumber)],
    title: [by((row) => row.item.title, byText)],
    artist: [by((row) => row.item.albumArtist || row.item.artist || null, byText), album, ...inAlbum],
    album: [by((row) => row.item.album || null, byText), albumArtist, ...inAlbum],
    duration: [by((row) => row.item.duration, byNumber), title],
    size: [by((row) => row.item.size, byNumber), title],
    added: [by((row) => row.item.addedAt, byNumber), title],
  };
  const steps = orders[key];
  return [...rows].sort((a, b) => {
    for (const step of steps) {
      const result = step(a, b);
      if (result) return result;
    }
    return 0;
  });
}

/** What is left after searching, hiding and sorting. `unavailable` counts matches, whether hidden or not. */
export function arrange(rows: readonly Row[], search: string, sort: Sort, hideUnavailable: boolean) {
  const matches = matcher(search);
  const found = search.trim() ? rows.filter((row) => matches(row.item)) : rows;
  return {
    shown: sortRows(withoutHidden(found, hideUnavailable), sort),
    unavailable: found.filter((row) => !isAvailable(row)).length,
  };
}

// Remembered choices

/** Big is pictures twice the size. */
export type Layout = 'list' | 'grid' | 'big';
export interface Options {
  layout: Layout;
  sorts: Record<SortGroup, Sort>;
}

/** Reads saved choices, and uses the usual ones for anything missing or not understood. */
export function readOptions(saved: string | null): Options {
  const options: Options = {
    layout: 'list',
    sorts: {
      library: naturalSort('title'),
      recent: naturalSort('added'),
      history: naturalSort('opened'),
      playlist: naturalSort('order'),
    },
  };
  try {
    const found = JSON.parse(saved ?? 'null') as Partial<Options> | null;
    if (found?.layout === 'grid' || found?.layout === 'big') options.layout = found.layout;
    for (const group of Object.keys(options.sorts) as SortGroup[]) {
      const sort = found?.sorts?.[group];
      if (sort && sortKeys(group).includes(sort.key)) {
        options.sorts[group] = { key: sort.key, descending: sort.descending === true };
      }
    }
  } catch {
    // Not worth a message: the usual choices work.
  }
  return options;
}

// Lines on screen: a heading, or as many rows as fit side by side

export type Line = { heading: string } | { start: number; rows: Row[] };

export function linesOf(rows: readonly Row[], columns: number, headingOf?: (row: Row) => string): Line[] {
  const lines: Line[] = [];
  let heading: string | undefined;
  let start = 0;
  while (start < rows.length) {
    const next = headingOf?.(rows[start]!);
    if (next !== undefined && next !== heading) lines.push({ heading: next });
    heading = next;
    let end = start + 1;
    while (end < rows.length && end - start < columns && headingOf?.(rows[end]!) === heading) end += 1;
    lines.push({ start, rows: rows.slice(start, end) });
    start = end;
  }
  return lines;
}

export const lineWith = (lines: readonly Line[], index: number) =>
  lines.findIndex((line) => 'rows' in line && index >= line.start && index < line.start + line.rows.length);

/** The row an arrow key leads to. Up and down keep the column where they can. */
export function nextIndex(lines: readonly Line[], count: number, index: number, key: string, page: number): number {
  if (count === 0) return -1;
  if (index < 0) return key === 'End' ? count - 1 : 0;
  const last = count - 1;
  if (key === 'Home') return 0;
  if (key === 'End') return last;
  if (key === 'ArrowLeft') return Math.max(0, index - 1);
  if (key === 'ArrowRight') return Math.min(last, index + 1);
  const step = key === 'ArrowUp' || key === 'PageUp' ? -1 : 1;
  let steps = key.startsWith('Page') ? Math.max(1, page) : 1;
  let at = lineWith(lines, index);
  const from = lines[at];
  let result = index;
  if (!from || !('rows' in from)) return index;
  const column = index - from.start;
  while (steps > 0) {
    at += step;
    const line = lines[at];
    if (!line) break;
    if (!('rows' in line)) continue;
    result = line.start + Math.min(column, line.rows.length - 1);
    steps -= 1;
  }
  return result;
}

// Selecting

export interface Selection {
  keys: ReadonlySet<number>;
  /** Where a Shift-click starts from. */
  anchor: number | null;
  /** Where the arrow keys are. */
  cursor: number | null;
}
export const NOTHING: Selection = { keys: new Set(), anchor: null, cursor: null };

export function select(
  selection: Selection,
  rows: readonly Row[],
  index: number,
  { toggle = false, extend = false }: { toggle?: boolean; extend?: boolean } = {},
): Selection {
  const key = rows[index]?.key;
  if (key === undefined) return selection;
  if (extend) {
    const from = Math.max(0, rows.findIndex((row) => row.key === (selection.anchor ?? key)));
    const range = rows.slice(Math.min(from, index), Math.max(from, index) + 1).map((row) => row.key);
    return { keys: new Set(toggle ? [...selection.keys, ...range] : range), anchor: rows[from]!.key, cursor: key };
  }
  if (!toggle) return { keys: new Set([key]), anchor: key, cursor: key };
  const keys = new Set(selection.keys);
  if (!keys.delete(key)) keys.add(key);
  return { keys, anchor: key, cursor: key };
}

// Changing a playlist

/** Where the chosen entries are in the whole playlist, so a removal can be undone. */
export const placesOf = (entries: readonly PlaylistEntry[], chosen: ReadonlySet<number>): PlaylistPlace[] =>
  entries.flatMap(({ id, itemId }, at) => (chosen.has(id) ? [{ itemId, at }] : []));

/**
 * Every entry in its new order after moving some to a gap between the shown ones (0 is before the first).
 * Entries that aren't shown stay next to the shown entry before them.
 */
export function moveEntries(all: readonly number[], shown: readonly number[], moving: ReadonlySet<number>, gap: number): number[] {
  const moved = shown.filter((id) => moving.has(id));
  const before = shown.slice(0, gap).filter((id) => !moving.has(id));
  const after = shown.slice(gap).filter((id) => !moving.has(id));
  if ([...before, ...moved, ...after].every((id, at) => id === shown[at])) return [...all];
  const isMoved = new Set(moved);
  const rest = all.filter((id) => !isMoved.has(id));
  const previous = before.at(-1);
  const at = previous !== undefined ? rest.indexOf(previous) + 1 : after[0] !== undefined ? rest.indexOf(after[0]) : 0;
  return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

/** The gap that moves the chosen entries one place up or down. */
export function gapBeside(shown: readonly number[], moving: ReadonlySet<number>, step: -1 | 1): number {
  const places = shown.flatMap((id, at) => (moving.has(id) ? [at] : []));
  if (places.length === 0) return 0;
  return step < 0 ? Math.max(0, places[0]! - 1) : Math.min(shown.length, places.at(-1)! + 2);
}

// "This is the same as..."

/** Available items of the same kind, the likeliest first. */
export function linkCandidates(items: readonly LibraryItem[], missing: LibraryItem, search: string): LibraryItem[] {
  const matches = matcher(search);
  const fileName = plain(missing.fileName);
  const title = plain(missing.title);
  const score = (item: LibraryItem) =>
    (plain(item.fileName) === fileName ? 4 : 0) +
    (plain(item.title) === title ? 3 : 0) +
    (item.duration !== null && missing.duration !== null && Math.abs(item.duration - missing.duration) < 2 ? 2 : 0);
  return items
    .filter((item) => item.id !== missing.id && item.availability === 'available' && item.kind === missing.kind && matches(item))
    .map((item) => ({ item, score: score(item) }))
    .sort((a, b) => b.score - a.score || byText(a.item.title, b.item.title))
    .map(({ item }) => item);
}

// Text

export const UNAVAILABLE = { offline: 'Offline', gone: 'Not in library' } as const;

export function count(number: number, one = 'item', many = `${one}s`): string {
  return `${number.toLocaleString()} ${number === 1 ? one : many}`;
}

/** How long the items take to play, such as "7 h 12 min". Lengths that aren't known count as nothing. */
export function totalLength(items: readonly { duration: number | null }[]): string {
  const seconds = items.reduce((sum, item) => sum + (item.duration !== null && Number.isFinite(item.duration) ? item.duration : 0), 0);
  if (seconds <= 0) return '';
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours.toLocaleString()} h ${minutes % 60} min` : `${minutes} min`;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '';
  const whole = Math.round(seconds);
  const two = (number: number) => String(number).padStart(2, '0');
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  return hours ? `${hours}:${two(minutes)}:${two(whole % 60)}` : `${minutes}:${two(whole % 60)}`;
}

// Making these is slow, and a day is written for every history entry.
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const shortDate = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const dayThisYear = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const dayOtherYear = new Intl.DateTimeFormat(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

export const formatTime = (time: number) => clock.format(time);
export const formatDate = (time: number) => shortDate.format(time);

export function formatDay(time: number, now: number): string {
  const day = new Date(time);
  const today = new Date(now);
  const isDaysAgo = (days: number) =>
    day.toDateString() === new Date(today.getFullYear(), today.getMonth(), today.getDate() - days).toDateString();
  if (isDaysAgo(0)) return 'Today';
  if (isDaysAgo(1)) return 'Yesterday';
  return (day.getFullYear() === today.getFullYear() ? dayThisYear : dayOtherYear).format(day);
}

export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}
