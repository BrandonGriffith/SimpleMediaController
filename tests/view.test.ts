import { describe, expect, test } from 'vitest';
import type { LibraryItem, LibraryState } from '../src/shared/types.ts';
import {
  arrange, chosenIn, count, countIn, folderName, formatDay, formatDuration, formatSize, gapBeside, groupPlays, lineWith, linesOf, linkCandidates, matcher,
  moveEntries, naturalSort, nextIndex, NOTHING, placesOf, playlistIn, readOptions, readView, rowsIn, rowsToPlay, select, sortRows, type Row, totalLength,
} from '../src/renderer/view.ts';

const item = (id: number, more: Partial<LibraryItem> = {}): LibraryItem => ({
  id, kind: 'music', title: `Song ${id}`, artist: null, album: null, albumArtist: null, track: null, disc: null, duration: null, fileName: `${id}.mp3`, size: id * 1000,
  favorite: false, availability: 'available', addedAt: id, folders: '', ...more,
});
test('reads back the view last open, and anything else is All', () => {
  expect(readView('favorites')).toBe('favorites');
  expect(readView('playlist:12')).toBe('playlist:12');
  for (const saved of [null, '', 'toString', 'playlist:', 'playlist:0', 'playlist:1x', 'settings']) expect(readView(saved)).toBe('all');
});
test('search also looks at the names of the folders a file is in', () => {
  const untagged = item(1, { title: '01 Track', folders: 'Music\\Beatles\\Abbey Road' });
  expect(matcher('beatles abbey')(untagged)).toBe(true);
  expect(matcher('stones')(untagged)).toBe(false);
});

const library = (more: Partial<LibraryState> = {}): LibraryState => ({
  profile: { id: 1, name: 'Mine' }, profiles: [{ id: 1, name: 'Mine' }],
  folders: [], items: [], playlists: [], history: [], olderHistory: false, scanning: false, picturesRound: 0, notice: null, unsupported: { count: 0, paths: [] }, unreadable: { count: 0, paths: [] },
  settings: { hideUnavailable: false, theme: 'dark', playerPath: null }, ...more,
});
const rows = (...items: LibraryItem[]): Row[] => items.map((each) => ({ key: each.id, item: each }));
const ids = (list: readonly Row[]) => list.map((row) => row.item.id);
const keys = (list: readonly Row[]) => list.map((row) => row.key);

test('one chosen song plays first and the rest follow; several chosen play by themselves', () => {
  const shown = rows(item(1), item(2), item(3), item(4));
  expect(ids(rowsToPlay(shown, []))).toEqual([1, 2, 3, 4]);
  expect(ids(rowsToPlay(shown, [shown[2]!]))).toEqual([3, 4, 1, 2]);
  expect(ids(rowsToPlay(shown, [shown[1]!, shown[3]!]))).toEqual([2, 4]);
});

describe('what each view shows', () => {
  const state = library({
    items: [
      item(1, { favorite: true }),
      item(2, { kind: 'video', availability: 'offline' }),
      item(3, { favorite: true, availability: 'gone' }),
      item(4, { availability: 'gone' }),
    ],
    playlists: [{ id: 7, name: 'Trip', entries: [{ id: 70, itemId: 4 }, { id: 71, itemId: 1 }, { id: 72, itemId: 1 }] }],
    history: [
      { id: 91, itemIds: [1], openedAt: 20 }, { id: 90, itemIds: [4], openedAt: 10 }, { id: 89, itemIds: [99], openedAt: 5 },
    ],
  });

  test('gone items are only in favorites, playlists and history', () => {
    expect(ids(rowsIn(state, 'all'))).toEqual([1, 2]);
    expect(ids(rowsIn(state, 'recent', 100))).toEqual([1, 2]);
    expect(ids(rowsIn(state, 'music'))).toEqual([1]);
    expect(ids(rowsIn(state, 'videos'))).toEqual([2]);
    expect(ids(rowsIn(state, 'favorites'))).toEqual([1, 3]);
    expect(ids(rowsIn(state, 'history'))).toEqual([1, 4]);
    expect(ids(rowsIn(state, 'playlist:7'))).toEqual([4, 1, 1]);
  });

  test('playlists and history use the entry, so the same item can appear twice', () => {
    expect(keys(rowsIn(state, 'playlist:7'))).toEqual([70, 71, 72]);
    expect(rowsIn(state, 'history')[0]).toMatchObject({ key: 91, openedAt: 20 });
  });

  test('a played list is one line in the history until it is opened', () => {
    const played = library({
      items: [item(1), item(2, { availability: 'gone' }), item(3)],
      history: [{ id: 20, itemIds: [3], openedAt: 9 }, { id: 10, itemIds: [1, 2, 1], openedAt: 5 }],
    });
    const { shown } = arrange(rowsIn(played, 'history'), '', naturalSort('opened'), false);
    expect(ids(shown)).toEqual([3, 1, 2, 1]);
    const closed = groupPlays(shown, new Set());
    expect(keys(closed)).toEqual([20, -10]);
    expect(closed[1]!.list).toMatchObject({ open: false });
    const open = groupPlays(shown, new Set([10]));
    expect(keys(open)).toEqual([20, -10, 10, 11, 12]);

    expect(keys(chosenIn(closed, new Set([-10])))).toEqual([10, 11, 12]);
    // A file that was selected before its list was closed is out of sight.
    expect(chosenIn(closed, new Set([11]))).toEqual([]);
    expect(keys(chosenIn(open, new Set([-10, 11])))).toEqual([10, 11, 12]);

    const hidden = arrange(rowsIn(played, 'history'), '', naturalSort('opened'), true).shown;
    expect(groupPlays(hidden, new Set())[1]!.list!.rows).toHaveLength(2);
  });

  test('a playlist that no longer exists is empty', () => {
    expect(playlistIn(state, 'playlist:8')).toBeUndefined();
    expect(rowsIn(state, 'playlist:8')).toEqual([]);
  });

  test('hiding unavailable items counts them, and they still count when shown', () => {
    const list = rowsIn(state, 'playlist:7');
    const hidden = arrange(list, '', naturalSort('order'), true);
    expect(keys(hidden.shown)).toEqual([71, 72]);
    expect(hidden.unavailable).toBe(1);
    const shown = arrange(list, '', naturalSort('order'), false);
    expect(keys(shown.shown)).toEqual([70, 71, 72]);
    expect(shown.unavailable).toBe(1);
  });

  test.each([false, true])('the sidebar counts what each view shows (hiding: %s)', (hideUnavailable) => {
    const now = { ...state, settings: { ...state.settings, hideUnavailable } };
    const views = ['all', 'music', 'videos', 'favorites', 'playlist:7'] as const;
    const counts = views.map((view) => countIn(now, view));
    expect(counts).toEqual(hideUnavailable ? [1, 1, 0, 1, 2] : [2, 1, 1, 2, 3]);
    expect(counts).toEqual(views.map((view) => arrange(rowsIn(now, view), '', naturalSort('title'), hideUnavailable).shown.length));
  });
});

describe('search', () => {
  const song = item(1, { title: 'Déjà Vu', artist: 'Beyoncé', album: 'B’Day', fileName: '02 track.mp3' });
  test.each(['deja', 'BEYONCE vu', "b'day", 'track 02', '  ', 'déjà  beyoncé'])('finds it with %j', (search) => {
    expect(matcher(search)(song)).toBe(true);
  });
  test('every word must match', () => expect(matcher('deja adele')(song)).toBe(false));
  test('letters that are not accents still match', () => {
    expect(matcher('sigur ros')(item(2, { artist: 'Sigur Rós' }))).toBe(true);
    expect(matcher('mo')(item(3, { artist: 'MØ', title: '', fileName: '' }))).toBe(true);
  });
});

describe('sorting', () => {
  test('titles ignore case and count numbers as numbers', () => {
    const list = rows(item(1, { title: 'Part 10' }), item(2, { title: 'part 2' }), item(3, { title: 'Éclair' }));
    expect(ids(sortRows(list, { key: 'title', descending: false }))).toEqual([3, 2, 1]);
    expect(ids(sortRows(list, { key: 'title', descending: true }))).toEqual([1, 2, 3]);
  });
  test('missing values go last in both directions', () => {
    const list = rows(item(1), item(2, { duration: 5 }), item(3, { duration: 9 }));
    expect(ids(sortRows(list, { key: 'duration', descending: false }))).toEqual([2, 3, 1]);
    expect(ids(sortRows(list, { key: 'duration', descending: true }))).toEqual([3, 2, 1]);
  });
  test('an artist’s songs stay in album and track order', () => {
    const by = (id: number, artist: string, album: string, fileName: string) => item(id, { artist, album, fileName });
    const list = rows(by(1, 'B', 'Y', '10 a.mp3'), by(2, 'B', 'Y', '2 z.mp3'), by(3, 'B', 'X', '1.mp3'), by(4, 'A', 'Z', '1.mp3'));
    expect(ids(sortRows(list, { key: 'artist', descending: false }))).toEqual([4, 3, 2, 1]);
  });
  test('an album goes by disc and track number, and by file name only for songs without one', () => {
    const song = (id: number, disc: number | null, track: number | null, fileName: string) =>
      item(id, { album: 'Live', disc, track, fileName });
    const list = rows(song(1, 2, 1, 'a.mp3'), song(2, 1, 2, 'Intro.mp3'), song(3, 1, 1, 'Bonus.mp3'), song(4, null, null, '0.mp3'));
    expect(ids(sortRows(list, { key: 'album', descending: false }))).toEqual([3, 2, 1, 4]);
  });
  test('a compilation stays together, sorted by its album artist', () => {
    const song = (id: number, artist: string, track: number, albumArtist: string | null = 'Various Artists') =>
      item(id, { artist, albumArtist, album: 'Hits', track });
    const list = rows(song(1, 'Zed', 1), song(2, 'Abba', 3), song(3, 'Moby', 2), song(4, 'Wire', 1, null));
    expect(ids(sortRows(list, { key: 'artist', descending: false }))).toEqual([1, 3, 2, 4]);
    // Two albums with one name, by different artists, don't get mixed up.
    const twins = rows(item(5, { album: 'Hits', albumArtist: 'B', track: 1 }), item(6, { album: 'Hits', albumArtist: 'A', track: 2 }));
    expect(ids(sortRows(twins, { key: 'album', descending: false }))).toEqual([6, 5]);
    expect(matcher('various')(list[0]!.item)).toBe(true);
  });
  test('recently added only goes back 30 days', () => {
    const day = 24 * 60 * 60 * 1000;
    const now = 100 * day;
    const added = library({ items: [item(1, { addedAt: now - 31 * day }), item(2, { addedAt: now - 29 * day }), item(3, { addedAt: now })] });
    expect(ids(rowsIn(added, 'recent', now))).toEqual([2, 3]);
    expect(ids(rowsIn(added, 'all', now))).toEqual([1, 2, 3]);
  });
  test('recently added starts with the newest', () => {
    expect(ids(sortRows(rows(item(1), item(3), item(2)), naturalSort('added')))).toEqual([3, 2, 1]);
  });
  test('leaves the original list alone', () => {
    const list = rows(item(2), item(1));
    sortRows(list, naturalSort('title'));
    expect(ids(list)).toEqual([2, 1]);
  });
});

describe('remembered choices', () => {
  test.each([null, 'not json', '4', '{"sorts":{"library":{"key":"order"}}}', '{"sorts":null}'])('%j gives the usual ones', (saved) => {
    expect(readOptions(saved)).toEqual(readOptions(null));
    expect(readOptions(saved).sorts.library.key).toBe('title');
  });
  test('come back as they were saved', () => {
    const options = readOptions(null);
    options.layout = 'grid';
    expect(readOptions(JSON.stringify({ layout: 'big' })).layout).toBe('big');
    expect(readOptions(JSON.stringify({ layout: 'huge' })).layout).toBe('list');
    options.sorts.history = { key: 'size', descending: false };
    expect(readOptions(JSON.stringify(options))).toEqual(options);
  });
});

describe('lines and arrow keys', () => {
  const list = rows(...[1, 2, 3, 4, 5, 6].map((id) => item(id)));
  const lines = linesOf(list, 3, (row) => (row.key <= 4 ? 'Today' : 'Yesterday'));

  test('a new heading starts a new line', () => {
    expect(lines.map((line) => ('rows' in line ? keys(line.rows) : line.heading))).toEqual([
      'Today', [1, 2, 3], [4], 'Yesterday', [5, 6],
    ]);
    expect(lineWith(lines, 4)).toBe(4);
    expect(linesOf([], 3)).toEqual([]);
  });
  test('up and down skip headings and keep the column', () => {
    const go = (from: number, key: string, page = 2) => nextIndex(lines, 6, from, key, page);
    expect(go(2, 'ArrowDown')).toBe(3);
    expect(go(3, 'ArrowDown')).toBe(4);
    expect(go(5, 'ArrowUp')).toBe(3);
    expect(go(1, 'ArrowUp')).toBe(1);
    expect(go(1, 'PageDown')).toBe(5);
    expect(go(0, 'End')).toBe(5);
    expect(go(5, 'ArrowRight')).toBe(5);
    expect(go(-1, 'ArrowDown')).toBe(0);
    expect(nextIndex([], 0, -1, 'ArrowDown', 1)).toBe(-1);
  });
});

describe('selecting', () => {
  const list = rows(...[1, 2, 3, 4].map((id) => item(id)));
  test('click, Ctrl-click and Shift-click', () => {
    const one = select(NOTHING, list, 1);
    expect([...one.keys]).toEqual([2]);
    const range = select(one, list, 3, { extend: true });
    expect([...range.keys]).toEqual([2, 3, 4]);
    expect([...select(range, list, 0, { extend: true }).keys]).toEqual([1, 2]);
    const less = select(range, list, 2, { toggle: true });
    expect([...less.keys]).toEqual([2, 4]);
    expect([...select(less, list, 0, { toggle: true, extend: true }).keys].sort()).toEqual([1, 2, 3, 4]);
  });
  test('a row that is not there changes nothing', () => expect(select(NOTHING, list, 9)).toBe(NOTHING));
});

describe('places to put removed entries back', () => {
  const entries = [{ id: 70, itemId: 4 }, { id: 71, itemId: 1 }, { id: 72, itemId: 1 }, { id: 73, itemId: 5 }];
  test('count every entry, and tell repeats of an item apart', () => {
    expect(placesOf(entries, new Set([72]))).toEqual([{ itemId: 1, at: 2 }]);
  });
  test('are in playlist order, however the entries were chosen', () => {
    expect(placesOf(entries, new Set([73, 70]))).toEqual([{ itemId: 4, at: 0 }, { itemId: 5, at: 3 }]);
  });
  test('leave out entries that are already gone', () => expect(placesOf(entries, new Set([99]))).toEqual([]));
});

describe('reordering', () => {
  const move = (all: number[], shown: number[], moving: number[], gap: number) => moveEntries(all, shown, new Set(moving), gap);
  test('moves one or several to a gap', () => {
    expect(move([1, 2, 3, 4], [1, 2, 3, 4], [1], 3)).toEqual([2, 3, 1, 4]);
    expect(move([1, 2, 3, 4], [1, 2, 3, 4], [4], 0)).toEqual([4, 1, 2, 3]);
    expect(move([1, 2, 3, 4], [1, 2, 3, 4], [1, 3], 4)).toEqual([2, 4, 1, 3]);
  });
  test('keeps every hidden entry, beside the shown one before it', () => {
    expect(move([1, 9, 2, 3, 8], [1, 2, 3], [3], 1)).toEqual([1, 3, 9, 2, 8]);
    expect(move([1, 9, 2, 8], [1, 2], [1], 2)).toEqual([9, 2, 1, 8]);
    expect(move([9, 1, 2], [1, 2], [2], 0)).toEqual([9, 2, 1]);
  });
  test('dropping something where it was changes nothing, even beside hidden entries', () => {
    expect(move([1, 9, 2, 3], [1, 2, 3], [2], 1)).toEqual([1, 9, 2, 3]);
    expect(move([1, 9, 2, 3], [1, 2, 3], [2], 2)).toEqual([1, 9, 2, 3]);
    expect(move([9, 1], [1], [1], 0)).toEqual([9, 1]);
  });
  test('one place up or down', () => {
    const shown = [1, 2, 3, 4];
    const step = (moving: number[], by: -1 | 1) => move(shown, shown, moving, gapBeside(shown, new Set(moving), by));
    expect(step([3], -1)).toEqual([1, 3, 2, 4]);
    expect(step([2, 3], 1)).toEqual([1, 4, 2, 3]);
    expect(step([1], -1)).toEqual(shown);
    expect(step([4], 1)).toEqual(shown);
  });
});

test('link suggestions are available, of the same kind, and start with the likeliest', () => {
  const missing = item(1, { title: 'Hello', fileName: 'hello.mp3', duration: 100, availability: 'gone' });
  const items = [
    missing,
    item(2, { title: 'A' }),
    item(3, { title: 'Other', duration: 101 }),
    item(4, { title: 'hello', fileName: 'hello.flac' }),
    item(5, { title: 'Hello', kind: 'video' }),
    item(6, { title: 'Hello', availability: 'offline' }),
  ];
  expect(linkCandidates(items, missing, '').map(({ id }) => id)).toEqual([4, 3, 2]);
  expect(linkCandidates(items, missing, 'oth').map(({ id }) => id)).toEqual([3]);
});

test('lengths, sizes, counts and names', () => {
  expect([null, 0, 59.6, 61, 3661].map(formatDuration)).toEqual(['', '0:00', '1:00', '1:01', '1:01:01']);
  expect([0, 2048, 5 * 1024 ** 2, 3 * 1024 ** 3].map(formatSize)).toEqual(['1 KB', '2 KB', '5.0 MB', '3.00 GB']);
  expect([count(1), count(2)]).toEqual(['1 item', '2 items']);
  expect(['D:\\Music\\Rock', 'D:\\', '\\\\nas\\films\\'].map(folderName)).toEqual(['Rock', 'D:', 'films']);
});

test('days are named by the calendar, not by hours passed', () => {
  const now = new Date(2026, 2, 1, 0, 30).getTime();
  expect(formatDay(new Date(2026, 2, 1, 0, 5).getTime(), now)).toBe('Today');
  expect(formatDay(new Date(2026, 1, 28, 23, 50).getTime(), now)).toBe('Yesterday');
  expect(formatDay(new Date(2026, 1, 27, 12).getTime(), now)).toContain('27');
  expect(formatDay(new Date(2025, 1, 27, 12).getTime(), now)).toContain('2025');
});

test('the total time is in hours and minutes, and unknown lengths count as nothing', () => {
  expect(totalLength([])).toBe('');
  expect(totalLength([{ duration: null }])).toBe('');
  expect(totalLength([{ duration: 5 }, { duration: null }])).toBe('1 min');
  expect(totalLength([{ duration: 1500 }, { duration: 1380 }])).toBe('48 min');
  expect(totalLength([{ duration: 7 * 3600 + 12 * 60 }, { duration: Number.NaN }])).toBe('7 h 12 min');
});
