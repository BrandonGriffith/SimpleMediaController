import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from './app-context.ts';
import { dragOut } from './drag-out.ts';
import { checkForChanges } from './pictures.ts';
import { playItems } from './play.ts';
import { Icon } from './Icons.tsx';
import { withUndo } from './undo.ts';
import { MediaList } from './MediaList.tsx';
import type { MenuEntry } from './Menu.tsx';
import { askForNewPlaylist, playlistMenu } from './playlists.tsx';
import { SameAsDialog } from './SameAsDialog.tsx';
import { SkippedDialog } from './SkippedDialog.tsx';
import {
  arrange, chosenIn, count, formatDate, formatDay, formatTime, gapBeside, groupPlays, isAvailable, moveEntries, naturalSort, NOTHING, placesOf, playlistIn, rowsToPlay,
  rowsIn, rowsOf, SORT_LABELS, sortGroup, sortKeys, totalLength, VIEW_TITLES, type Layout, type Options, type Row, type Sort, type SortKey, type ViewId,
} from './view.ts';

const LAYOUTS: [Layout, string][] = [['list', 'List'], ['grid', 'Pictures'], ['big', 'Big pictures']];

const EMPTY: Record<keyof typeof VIEW_TITLES | 'playlist', [title: string, hint: string]> = {
  all: ['Nothing here yet', 'No music or videos were found in your folders.'],
  music: ['No music yet', 'Music in your folders shows up here.'],
  videos: ['No videos yet', 'Videos in your folders show up here.'],
  favorites: ['No favorites yet', 'Click the star beside a song or video to keep it here.'],
  recent: ['Nothing here yet', 'Music and videos added in the last 30 days show up here.'],
  history: ['Nothing opened yet', 'Songs and videos you open from this app are listed here.'],
  playlist: ['This playlist is empty', 'Right-click a song or video and choose Add to playlist.'],
};

interface LibraryViewProps {
  view: ViewId;
  options: Options;
  onOptions: (options: Options) => void;
}

export function LibraryView({ view, options, onOptions }: LibraryViewProps) {
  const app = useApp();
  const { state, run, say, showMenu, showDialog } = app;
  const [search, setSearch] = useState('');
  const words = useDeferredValue(search);
  const [selection, setSelection] = useState(NOTHING);
  const searchBox = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const playlist = playlistIn(state, view);
  const group = sortGroup(view);
  const sort = options.sorts[group];
  const hide = state.settings.hideUnavailable;
  const title = playlist?.name ?? VIEW_TITLES[view as keyof typeof VIEW_TITLES];

  const rows = useMemo(() => rowsIn(state, view), [state, view]);
  const { shown, unavailable } = useMemo(() => arrange(rows, words, sort, hide), [rows, words, sort, hide]);
  const wide = useMemo(() => rows.length > 0 && rows.every((row) => row.item.kind === 'video'), [rows]);
  const byDay = view === 'history' && sort.key === 'opened';
  const searching = words.trim() !== '';
  const skipped = state.unsupported.count + state.unreadable.count;
  const [openLists, setOpenLists] = useState<ReadonlySet<number>>(new Set());
  // A search looks for single files, so then they are listed one by one.
  const lines = useMemo(() => (byDay && !searching ? groupPlays(shown, openLists) : shown), [byDay, searching, shown, openLists]);
  // Only what is on screen counts as selected, so nothing out of sight is changed by accident.
  const chosen = useMemo(() => chosenIn(lines, selection.keys), [lines, selection.keys]);
  const shownLength = useMemo(() => totalLength(shown.map((row) => row.item)), [shown]);
  const chosenLength = useMemo(() => totalLength(chosen.map((row) => row.item)), [chosen]);

  const headingOf = useMemo(() => {
    const now = Date.now();
    return byDay ? (row: Row) => formatDay(row.openedAt!, now) : undefined;
  }, [byDay, lines]);
  const whenOf = useCallback(
    (row: Row) => {
      if (row.openedAt !== undefined) return byDay ? formatTime(row.openedAt) : `${formatDate(row.openedAt)}, ${formatTime(row.openedAt)}`;
      return view === 'recent' || sort.key === 'added' ? formatDate(row.item.addedAt) : '';
    },
    [byDay, view, sort.key],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.key.toLowerCase() !== 'f' || document.querySelector('dialog[open], .menu')) return;
      event.preventDefault();
      searchBox.current?.select();
      searchBox.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // F5 looks for new and removed files, as it refreshes a folder in File Explorer.
  const canCheck = !state.scanning && state.folders.length > 0;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'F5' || event.repeat || document.querySelector('dialog[open], .menu')) return;
      event.preventDefault();
      if (canCheck) checkForChanges(run);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canCheck, run]);

  const changeSort = (next: Sort) => onOptions({ ...options, sorts: { ...options.sorts, [group]: next } });

  const toPlay = useMemo(() => {
    const ids = rowsToPlay(shown, chosen).filter(isAvailable).map((row) => row.item.id);
    // In history the same song may be listed many times, but nobody wants to hear it that often.
    return view === 'history' ? [...new Set(ids)] : ids;
  }, [chosen, shown, view]);
  // Finding the files of a long list takes a moment, so the buttons say so.
  const [starting, setStarting] = useState(false);
  async function play(shuffle: boolean) {
    setStarting(true);
    await playItems(app, toPlay, shuffle, chosen.length === 1 && isAvailable(chosen[0]!));
    setStarting(false);
  }

  /** Several chosen rows are played as a list, in the order shown, as one would open many files at once. */
  function openRow(row: Row) {
    if (row.list) toggleList(row);
    else if (chosen.length > 1 && selection.keys.has(row.key)) void play(false);
    else void run(window.media.openItem(row.item.id));
  }

  const clearHistory = () => withUndo(app, window.media.clearHistory(), 'Cleared the history', 'Put the history back');
  // Each row of a play is keyed by the play's number plus its place in it.
  function removeFromHistory(targets: Row[]) {
    const places = targets.filter((row) => row.play !== undefined).map((row) => ({ play: row.play!, at: row.key - row.play! }));
    if (places.length === 0) return;
    const what = places.length === 1 ? `“${targets[0]!.item.title}”` : count(places.length);
    void withUndo(app, window.media.removeFromHistory(places), `Removed ${what} from the history`, `Put back ${what}`);
  }

  function toggleList(row: Row) {
    const next = new Set(openLists);
    if (!next.delete(row.play!)) next.add(row.play!);
    setOpenLists(next);
  }

  const itemIds = (from: Row[]) => [...new Set(from.map((row) => row.item.id))];
  // A song in a playlist twice plays twice. In history it plays once, however often it was played before.
  const itemIdsInOrder = (from: Row[]) => (view === 'history' ? itemIds(from) : from.map((row) => row.item.id));
  function dragOutOf(row: Row) {
    const targets = (selection.keys.has(row.key) ? chosen : rowsOf(row)).filter(isAvailable);
    if (targets.length > 0) void dragOut(itemIds(targets), run);
  }
  const favorite = (targets: Row[], value: boolean) => run(window.media.setFavorite(itemIds(targets), value));

  async function addTo(playlistId: number, name: string, targets: Row[]) {
    let added = 0;
    let skipped = 0;
    const adding = window.media.addToPlaylist(playlistId, itemIds(targets)).then((result) => {
      if (result.ok) ({ added, skipped } = result);
      return result;
    });
    const message = () => {
      const already = skipped ? `${count(skipped)} ${skipped === 1 ? 'was' : 'were'} already in it` : '';
      if (!added) return `Nothing added to ${name}: ${already}`;
      return `Added ${count(added)} to ${name}${already && `. ${already}`}`;
    };
    await withUndo(app, adding, message, `Took them out of ${name} again`);
  }
  const addMenu = (targets: Row[]): MenuEntry[] => [
    { label: 'New playlist…', action: () => askForNewPlaylist(app, itemIds(targets)) },
    ...(state.playlists.length ? [null] : []),
    ...state.playlists.map(({ id, name }) => ({ label: name, action: () => void addTo(id, name, targets) })),
  ];

  const entryIds = playlist?.entries.map((entry) => entry.id) ?? [];
  const canMove = playlist !== undefined && sort.key === 'order' && search.trim() === '';
  function move(moving: ReadonlySet<number>, gap: number) {
    if (!playlist) return;
    const order = moveEntries(entryIds, shown.map((row) => row.key), moving, gap);
    if (order.some((id, at) => id !== entryIds[at])) void run(window.media.reorderPlaylist(playlist.id, order));
  }
  function step(targets: Row[], by: -1 | 1) {
    const moving = new Set(targets.map((row) => row.key));
    if (moving.size) move(moving, gapBeside(shown.map((row) => row.key), moving, by));
  }
  async function remove(targets: Row[]) {
    if (!playlist || !targets.length) return;
    const { id, name, entries } = playlist;
    const removing = targets.map((row) => row.key);
    const places = placesOf(entries, new Set(removing));
    if (!(await run(window.media.removeFromPlaylist(id, removing)))) return;
    say(`Removed ${count(places.length)} from ${name}`, async () => {
      if (await run(window.media.restoreToPlaylist(id, places))) say(`Put ${count(places.length)} back in ${name}`);
    });
  }

  function forget(targets: Row[]) {
    const ids = itemIds(targets);
    const what = ids.length === 1 ? `“${targets[0]!.item.title}”` : count(ids.length);
    void withUndo(app, window.media.forgetItems(ids), `Forgot ${what}`, `Put back ${what}`);
  }

  function openMenu(row: Row, x: number, y: number) {
    const targets = selection.keys.has(row.key) ? chosen : rowsOf(row);
    const { item, list } = row;
    const single = targets.length === 1;
    const onlyThisList = list !== undefined && targets.length === list.rows.length;
    const open = item.availability === 'available';
    const allFavorites = targets.every((each) => each.item.favorite);
    const entries: MenuEntry[] = [];
    if (onlyThisList) {
      const again = list.rows.filter(isAvailable).map((each) => each.item.id);
      entries.push(
        { label: 'Play again', disabled: again.length === 0, action: () => playItems(app, again, false) },
        { label: list.open ? 'Hide files' : 'Show files', shortcut: 'Enter', action: () => toggleList(row) },
        null,
      );
    } else if (single) {
      entries.push(
        { label: 'Open', shortcut: 'Enter', disabled: !open, action: () => run(window.media.openItem(item.id)) },
        { label: 'Open with…', disabled: !open, action: () => run(window.media.openWith(item.id)) },
        { label: 'Show in folder', disabled: !open, action: () => run(window.media.showInFolder(item.id)) },
        null,
      );
    } else {
      // Played in the order shown, as Play does with a selection.
      const playable = itemIdsInOrder(targets.filter(isAvailable));
      entries.push(
        { label: 'Play', disabled: playable.length === 0, action: () => playItems(app, playable, false) },
        { label: 'Shuffle', disabled: playable.length === 0, action: () => playItems(app, playable, true) },
        null,
      );
    }
    entries.push(
      { label: allFavorites ? 'Unfavorite' : 'Favorite', shortcut: 'F', action: () => favorite(targets, !allFavorites) },
      { label: 'Add to playlist', items: addMenu(targets) },
    );
    if (playlist) {
      entries.push(
        null,
        { label: 'Move up', shortcut: 'Alt+Up', disabled: !canMove, action: () => step(targets, -1) },
        { label: 'Move down', shortcut: 'Alt+Down', disabled: !canMove, action: () => step(targets, 1) },
        { label: 'Remove from playlist', shortcut: 'Delete', action: () => void remove(targets) },
      );
    }
    if (view === 'history') {
      entries.push(null, { label: 'Remove from history', shortcut: 'Delete', action: () => removeFromHistory(targets) });
    }
    const canLink = single && !open;
    const canForget = targets.every((each) => each.item.availability === 'gone');
    if (canLink || canForget) entries.push(null);
    if (canLink) entries.push({ label: 'This is the same as…', action: () => showDialog(<SameAsDialog item={item} />) });
    if (canForget) entries.push({ label: 'Forget', danger: true, action: () => forget(targets) });
    showMenu({ label: single ? item.title : `${targets.length} selected`, entries, x, y });
  }

  const below = (element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    return { x: box.left, y: box.bottom + 4 };
  };
  const hiddenNow = hide && unavailable > 0;
  const playWord = chosen.length > 1 ? 'selected' : 'all';
  const firstRun = state.folders.length === 0 && rows.length === 0 && group !== 'history' && group !== 'playlist' && view !== 'favorites';

  function emptyState() {
    if (firstRun) {
      return (
        <div className="empty welcome">
          <Icon name="folder" />
          <h2>Welcome! Where are your music and videos?</h2>
          <p>Choose a folder, or drag one here from File Explorer, and everything in it shows up here. Your files stay where they are and are never changed.</p>
          <button className="primary" onClick={() => run(window.media.addFolder())}>Add folder</button>
        </div>
      );
    }
    const [heading, hint] =
      hiddenNow
        ? ['Nothing to show', 'Everything here is unavailable right now, and unavailable files are hidden.']
        : words.trim()
          ? ['No matches', `Nothing here matches “${words.trim()}”.`]
          : state.scanning && group !== 'history' && group !== 'playlist'
            ? ['Looking through your folders…', 'Music and videos show up as they are found.']
            : EMPTY[playlist ? 'playlist' : (view as keyof typeof VIEW_TITLES)];
    return (
      <div className="empty">
        <h2>{heading}</h2>
        <p>{hint}</p>
        {!hiddenNow && words.trim() && <button onClick={() => setSearch('')}>Clear search</button>}
      </div>
    );
  }

  return (
    <>
      <header className="view-header">
        <div className="view-title">
          <h1 title={title}>{title}</h1>
          {playlist && (
            <button
              className="plain"
              aria-label="Playlist options"
              title="Playlist options"
              aria-haspopup="menu"
              onClick={(event) =>
                showMenu({ label: playlist.name, entries: playlistMenu(app, playlist), ...below(event.currentTarget) })
              }
            >
              <Icon name="more" />
            </button>
          )}
          <div className="search">
            <Icon name="search" />
            <input
              ref={searchBox}
              type="search"
              aria-label={`Search ${title}`}
              placeholder="Search"
              spellCheck={false}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && search) setSearch('');
                else if (event.key === 'Escape' || event.key === 'ArrowDown' || event.key === 'Enter') list.current?.focus();
                else return;
                event.preventDefault();
              }}
            />
          </div>
        </div>

        <div className="toolbar">
          <button className="primary" disabled={toPlay.length === 0 || starting} onClick={() => play(false)}>
            <Icon name="play" filled />
            {starting ? 'Starting…' : `Play ${playWord}`}
          </button>
          <button
            className="shuffle"
            disabled={toPlay.length === 0 || starting}
            aria-label={`Shuffle ${playWord}`}
            title={`Shuffle ${playWord}`}
            onClick={() => play(true)}
          >
            <Icon name="shuffle" />
            <span>Shuffle</span>
          </button>
          {view === 'history' && (
            <button disabled={rows.length === 0} onClick={() => void clearHistory()}>
              Clear history
            </button>
          )}
          <span className="spacer" />
          <span className="select">
            <select
              aria-label="Sort by"
              title="Sort by"
              value={sort.key}
              onChange={(event) => changeSort(naturalSort(event.target.value as SortKey))}
            >
              {sortKeys(group).map((key) => <option key={key} value={key}>{SORT_LABELS[key]}</option>)}
            </select>
            <Icon name="open" />
          </span>
          <button
            className="square"
            disabled={sort.key === 'order'}
            aria-label="Reverse order"
            aria-pressed={sort.descending}
            title={sort.descending ? 'Descending. Click to reverse.' : 'Ascending. Click to reverse.'}
            onClick={() => changeSort({ ...sort, descending: !sort.descending })}
          >
            <Icon name={sort.descending ? 'down' : 'up'} />
          </button>
          <div className="segments" role="group" aria-label="Layout">
            {LAYOUTS.map(([layout, name]) => (
              <button
                key={layout}
                className="square"
                aria-label={name}
                title={name}
                aria-pressed={options.layout === layout}
                onClick={() => onOptions({ ...options, layout })}
              >
                <Icon name={layout} />
              </button>
            ))}
          </div>
        </div>

        <div className="info">
          <span role="status" className="amount">
            {searching ? `${shown.length.toLocaleString()} of ${count(rows.length)}` : count(shown.length)}
            {shownLength && `, ${shownLength}`}
            {chosen.length > 0 && `; ${chosen.length.toLocaleString()} selected${chosenLength && `, ${chosenLength}`}`}
          </span>
          {unavailable > 0 && (
            <>
              <span>{unavailable.toLocaleString()} {hide ? 'hidden' : 'unavailable'}</span>
              <button className="link" onClick={() => run(window.media.setHideUnavailable(!hide))}>
                {hide ? 'Show unavailable' : 'Hide unavailable'}
              </button>
            </>
          )}
          {skipped > 0 && group !== 'history' && group !== 'playlist' && view !== 'favorites' && (
            <button className="link" title="Show which ones" aria-haspopup="dialog" onClick={() => showDialog(<SkippedDialog />)}>
              {count(skipped, 'file')} skipped
            </button>
          )}
          {playlist && !canMove && rows.length > 1 && chosen.length < 2 && (
            <span className="extra">To rearrange, clear the search and sort by playlist order</span>
          )}
          <span className="spacer" />
          {chosen.length > 1 ? (
            <>
              <button
                className="link"
                onClick={() => favorite(chosen, !chosen.every((row) => row.item.favorite))}
              >
                {chosen.every((row) => row.item.favorite) ? 'Unfavorite selected' : 'Favorite selected'}
              </button>
              <button
                className="link"
                aria-haspopup="menu"
                onClick={(event) =>
                  showMenu({ label: 'Add to playlist', entries: addMenu(chosen), ...below(event.currentTarget) })
                }
              >
                Add to playlist
              </button>
            </>
          ) : (
            <>
              {state.scanning && (
                <span className="scanning" role="status"><span className="spinner" />Looking for files…</span>
              )}
              {/* Like Play all: with nothing chosen, everything shown, such as a whole album found by a search. */}
              {chosen.length === 0 && shown.length > 1 && (
                <button
                  className="link"
                  aria-haspopup="menu"
                  onClick={(event) =>
                    showMenu({ label: 'Add all to playlist', entries: addMenu(shown), ...below(event.currentTarget) })
                  }
                >
                  Add all to playlist
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {shown.length === 0 ? (
        emptyState()
      ) : (
        <MediaList
          key={options.layout}
          scroller={list}
          label={title}
          rows={lines}
          layout={options.layout}
          wide={wide}
          resetKey={`${sort.key} ${sort.descending} ${words}`}
          headingOf={headingOf}
          whenOf={whenOf}
          selection={selection}
          onSelection={setSelection}
          onOpen={openRow}
          onFavorite={(row) => {
            const value = !rowsOf(row).every((each) => each.item.favorite);
            void favorite(selection.keys.has(row.key) ? chosen : rowsOf(row), value);
          }}
          onMenu={openMenu}
          onRemove={playlist ? () => void remove(chosen) : view === 'history' ? () => removeFromHistory(chosen) : undefined}
          onMove={canMove ? move : undefined}
          onStep={canMove ? (by) => step(chosen, by) : undefined}
          onDragOut={dragOutOf}
        />
      )}
      {view === 'history' && state.olderHistory && (
        <div className="older">
          <button className="link" onClick={() => run(window.media.showOlderHistory())}>Show older history</button>
        </div>
      )}
    </>
  );
}
