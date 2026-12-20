import { useEffect, useState } from 'react';
import type { ActionResult, LibraryItem, LibraryState } from '../shared/types.ts';

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

const UNAVAILABLE = { offline: 'Offline', gone: 'Not in library' };

export function App() {
  const [state, setState] = useState<LibraryState | null>(null);
  const [view, setView] = useState<'all' | 'favorites'>('all');
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [problem, setProblem] = useState('');

  useEffect(() => {
    const stop = window.media.onStateChanged(setState);
    window.media.getState().then(setState, () => setProblem('The library could not be read.'));
    return stop;
  }, []);

  async function perform(action: Promise<ActionResult>) {
    setProblem('');
    try {
      const result = await action;
      if (!result.ok) setProblem(result.message);
    } catch {
      setProblem('That didn’t work. Nothing was changed.');
    }
  }

  function toggle(item: LibraryItem) {
    const next = new Set(selected);
    if (!next.delete(item.id)) next.add(item.id);
    setSelected(next);
  }

  if (!state) return problem ? <p className="problem" role="alert">{problem}</p> : null;

  const inView = state.items.filter((item) => (view === 'favorites' ? item.favorite : item.availability !== 'gone'));
  const items = state.hideUnavailable ? inView.filter((item) => item.availability === 'available') : inView;
  const toPlay = items.filter((item) => selected.has(item.id) && item.availability === 'available').map((item) => item.id);

  return (
    <>
      <header>
        <button className="primary" onClick={() => perform(window.media.addFolder())}>Add folder</button>
        <button disabled={toPlay.length === 0} onClick={() => perform(window.media.playInVlc(toPlay))}>
          {toPlay.length ? `Play ${toPlay.length} in VLC` : 'Play in VLC'}
        </button>
        <button aria-pressed={view === 'all'} onClick={() => setView('all')}>All</button>
        <button aria-pressed={view === 'favorites'} onClick={() => setView('favorites')}>Favorites</button>
        <label>
          <input
            type="checkbox"
            checked={state.hideUnavailable}
            onChange={(event) => perform(window.media.setHideUnavailable(event.target.checked))}
          />
          Hide unavailable files
        </label>
        <button disabled={state.scanning} onClick={() => perform(window.media.rescan())}>
          {state.scanning ? 'Looking…' : 'Check for changes'}
        </button>
      </header>
      {state.folders.length > 0 && (
        <section aria-label="Folders">
          {state.folders.map((folder) => (
            <span className="folder" key={folder.id} title={folder.path}>
              <span>{folder.path}</span>
              {!folder.online && <em>offline</em>}
              <button aria-label={`Remove ${folder.path}`} onClick={() => perform(window.media.removeFolder(folder.id))}>
                ✕
              </button>
            </span>
          ))}
        </section>
      )}
      {state.notice && <p className="notice" role="status">{state.notice}</p>}
      {problem && <p className="problem" role="alert">{problem}</p>}
      <main>
        {items.length === 0 && (
          <p className="empty">
            {state.scanning
              ? 'Looking through your folders…'
              : view === 'favorites'
                ? 'No favorites to show. Click the star next to a file to add one.'
                : state.folders.length
                  ? 'No music or videos to show.'
                  : 'Add a folder to see its music and videos.'}
          </p>
        )}
        <ul>
          {items.map((item) => {
            const unavailable = item.availability !== 'available';
            return (
              <li
                key={item.id}
                className={unavailable ? 'unavailable' : undefined}
                onDoubleClick={() => perform(window.media.openItem(item.id))}
              >
                <input
                  type="checkbox"
                  checked={selected.has(item.id)}
                  disabled={unavailable}
                  onChange={() => toggle(item)}
                  onDoubleClick={(event) => event.stopPropagation()}
                  aria-label={`Select ${item.title}`}
                />
                <button
                  className="star"
                  aria-pressed={item.favorite}
                  aria-label={`Favorite ${item.title}`}
                  onClick={() => perform(window.media.setFavorite(item.id, !item.favorite))}
                  onDoubleClick={(event) => event.stopPropagation()}
                >
                  {item.favorite ? '★' : '☆'}
                </button>
                <button
                  className="name"
                  title={`${item.fileName}\nDouble-click to open`}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    void perform(window.media.openItem(item.id));
                  }}
                >
                  {item.title}
                  {item.artist && <small>{item.artist}</small>}
                </button>
                {item.availability !== 'available' && <span>{UNAVAILABLE[item.availability]}</span>}
                <span className="kind">{item.kind === 'music' ? 'Music' : 'Video'}</span>
                <span className="size">{formatSize(item.size)}</span>
              </li>
            );
          })}
        </ul>
      </main>
    </>
  );
}
