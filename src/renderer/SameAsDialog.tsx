import { useDeferredValue, useMemo, useState } from 'react';
import type { LibraryItem } from '../shared/types.ts';
import { useApp } from './app-context.ts';
import { Dialog } from './Dialog.tsx';
import { Picture } from './MediaRow.tsx';
import { formatDuration, linkCandidates } from './view.ts';

const MOST_SHOWN = 100;

export function SameAsDialog({ item }: { item: LibraryItem }) {
  const { state, run, say, closeDialog } = useApp();
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<number | null>(null);
  const words = useDeferredValue(search);
  const found = useMemo(() => linkCandidates(state.items, item, words), [state.items, item, words]);
  const shown = found.slice(0, MOST_SHOWN);
  const choice = shown.find((candidate) => candidate.id === chosen);

  async function link() {
    if (!choice) return;
    if (await run(window.media.linkItems(item.id, choice.id))) {
      closeDialog();
      say(`Linked to ${choice.title}`);
    }
  }

  return (
    <Dialog
      wide
      title="This is the same as…"
      onSubmit={link}
      actions={
        <>
          <button type="button" onClick={closeDialog}>Cancel</button>
          <button type="submit" className="primary" disabled={!choice}>They are the same</button>
        </>
      }
    >
      <p>
        Choose the file that is now <strong>{item.title}</strong>. It takes over the favorite, playlist places and history. This can’t be
        undone.
      </p>
      <input
        data-autofocus
        type="search"
        aria-label="Search available files"
        placeholder={item.kind === 'music' ? 'Search your music' : 'Search your videos'}
        spellCheck={false}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        // Linking can't be undone, so it takes the button, not a stray Enter while searching.
        onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
      />
      <div className="candidates" role="radiogroup" aria-label="Available files">
        {shown.map((candidate) => (
          <label key={candidate.id}>
            <input type="radio" name="same-as" checked={candidate.id === chosen} onChange={() => setChosen(candidate.id)} />
            <Picture item={candidate} />
            <span className="names">
              <span className="title">{candidate.title}</span>
              <span className="detail">{[candidate.artist, candidate.fileName].filter(Boolean).join(' · ')}</span>
            </span>
            <span className="number">{formatDuration(candidate.duration)}</span>
          </label>
        ))}
        {found.length === 0 && <p className="hint">No available files match.</p>}
        {found.length > MOST_SHOWN && <p className="hint">Showing the first {MOST_SHOWN}. Search to narrow it down.</p>}
      </div>
    </Dialog>
  );
}
