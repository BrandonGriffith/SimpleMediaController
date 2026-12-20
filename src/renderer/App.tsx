import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ActionResult, LibraryState } from '../shared/types.ts';
import { AppContext, type AppContextValue } from './app-context.ts';
import { Banner } from './Dialog.tsx';
import { ErrorScreen } from './ErrorScreen.tsx';
import { LibraryView } from './LibraryView.tsx';
import { Menu, type MenuRequest } from './Menu.tsx';
import { Note } from './Note.tsx';
import { Sidebar } from './Sidebar.tsx';
import { playlistIn, readOptions, type Options, type ViewId } from './view.ts';

const OPTIONS_KEY = 'view-options';

export function App() {
  const [state, setState] = useState<LibraryState | null>(null);
  const [chosenView, go] = useState<ViewId>('all');
  const [options, setOptions] = useState(() => readOptions(localStorage.getItem(OPTIONS_KEY)));
  const [problem, setProblem] = useState('');
  const [unreadable, setUnreadable] = useState(false);
  const [note, setNote] = useState<{ id: number; message: string; undo?: () => void } | null>(null);
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [dialog, setDialog] = useState<ReactNode>(null);
  const lastNote = useRef(0);

  useEffect(() => {
    const stop = window.media.onStateChanged(setState);
    window.media.getState().then(setState, () => setUnreadable(true));
    return stop;
  }, []);

  const theme = state?.settings.theme;
  useLayoutEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
  }, [theme]);

  const changeOptions = useCallback((next: Options) => {
    setOptions(next);
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(next));
  }, []);
  const dismissProblem = useCallback(() => setProblem(''), []);
  const closeNote = useCallback(() => setNote(null), []);
  const closeMenu = useCallback(() => setMenu(null), []);

  const run = useCallback(async (action: Promise<ActionResult>) => {
    setProblem('');
    try {
      const result = await action;
      if (!result.ok) setProblem(result.message);
      return result.ok;
    } catch {
      setProblem('That didn’t work. Please try again.');
      return false;
    }
  }, []);

  const app = useMemo<AppContextValue | null>(
    () =>
      state && {
        state,
        go,
        run,
        problem,
        dismissProblem,
        say: (message, undo) => setNote({ id: ++lastNote.current, message, undo }),
        showMenu: setMenu,
        showDialog: (next) => {
          setProblem('');
          setDialog(next);
        },
        closeDialog: () => {
          setProblem('');
          setDialog(null);
        },
      },
    [state, run, problem, dismissProblem],
  );

  if (!app || !state) {
    return unreadable ? <ErrorScreen /> : <p className="loading">Opening your library…</p>;
  }

  // The playlist on screen may just have been deleted.
  const view = chosenView.startsWith('playlist:') && !playlistIn(state, chosenView) ? 'all' : chosenView;

  return (
    <AppContext value={app}>
      <div className="app">
        <Sidebar view={view} />
        <main>
          {state.notice && (
            <Banner kind="notice" onDismiss={() => run(window.media.dismissNotice())}>{state.notice}</Banner>
          )}
          {problem && <Banner kind="problem" onDismiss={dismissProblem}>{problem}</Banner>}
          <LibraryView key={view} view={view} options={options} onOptions={changeOptions} />
        </main>
      </div>
      <div className="note" role="status">{note && <Note key={note.id} message={note.message} undo={note.undo} onClose={closeNote} />}</div>
      {menu && <Menu key={`${menu.x},${menu.y}`} {...menu} onClose={closeMenu} />}
      {dialog}
    </AppContext>
  );
}
