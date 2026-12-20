import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { applyUpdate, type FullState } from '../shared/state-update.ts';
import type { ActionResult, LibraryState } from '../shared/types.ts';
import { AppContext, type AppContextValue } from './app-context.ts';
import { Banner } from './Dialog.tsx';
import { isDraggingOut } from './drag-out.ts';
import { ErrorScreen } from './ErrorScreen.tsx';
import { LibraryView } from './LibraryView.tsx';
import { Menu, type MenuRequest } from './Menu.tsx';
import { Note } from './Note.tsx';
import { ProfileStart } from './ProfileStart.tsx';
import { forgetDeletedOptions, optionsKey, storedOptions, viewKey } from './profiles.tsx';
import { Sidebar } from './Sidebar.tsx';
import { playlistIn, readOptions, readView, type Options, type ViewId } from './view.ts';

const APP_NAME = 'Simple Media Controller';

export function App() {
  const [full, setFull] = useState<FullState | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const state = full?.state ?? null;

  useEffect(() => {
    let alive = true;
    let current: FullState | null = null;
    let asking = false;
    const show = (next: FullState) => {
      current = next;
      setFull(next);
    };
    // Also when an update doesn't follow on from what is here.
    const askForEverything = () => {
      if (asking) return;
      asking = true;
      window.media.getState().then(
        (got) => {
          asking = false;
          if (alive) show(got);
        },
        () => alive && setUnreadable(true),
      );
    };
    const stop = window.media.onStateChanged((update) => {
      const next = applyUpdate(current, update);
      if (next) show(next);
      else askForEverything();
    });
    askForEverything();
    return () => {
      alive = false;
      stop();
    };
  }, []);

  const theme = state?.settings.theme;
  useLayoutEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
  }, [theme]);

  const profiles = state?.profiles;
  useEffect(() => {
    if (profiles) forgetDeletedOptions(profiles);
  }, [profiles]);

  // The taskbar shows it too.
  const profileName = state?.profile?.name;
  useEffect(() => {
    document.title = profileName ? `${profileName} – ${APP_NAME}` : APP_NAME;
  }, [profileName]);

  if (!state) return unreadable ? <ErrorScreen /> : <p className="loading">Opening your library…</p>;
  if (!state.profile) return <StartView state={state} />;
  // Drawn afresh for each profile, so nothing on screen, such as an undo, can reach into another profile.
  return <ProfileView key={state.profile.id} state={state} profileId={state.profile.id} />;
}

function StartView({ state }: { state: LibraryState }) {
  const { app, overlays } = useShell(state, () => {});
  return (
    <AppContext value={app}>
      <ProfileStart />
      {overlays}
    </AppContext>
  );
}

function ProfileView({ state, profileId }: { state: LibraryState; profileId: number }) {
  // It opens where it was left.
  const [chosenView, setChosenView] = useState(() => readView(localStorage.getItem(viewKey(profileId))));
  const go = useCallback(
    (next: ViewId) => {
      setChosenView(next);
      localStorage.setItem(viewKey(profileId), next);
    },
    [profileId],
  );
  const [options, setOptions] = useState(() => readOptions(storedOptions(profileId)));
  const changeOptions = useCallback(
    (next: Options) => {
      setOptions(next);
      localStorage.setItem(optionsKey(profileId), JSON.stringify(next));
    },
    [profileId],
  );
  const { app, overlays } = useShell(state, go);
  const { run, problem, dismissProblem } = app;
  const dropping = useFolderDrop(run);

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
      {dropping && (
        <div className="drop-here" aria-hidden="true">
          <p>Drop folders here to add them</p>
        </div>
      )}
      {overlays}
    </AppContext>
  );
}

/** Folders dragged from File Explorer onto the window are added. Answers whether something is being dragged over it. */
function useFolderDrop(run: (action: Promise<ActionResult>) => Promise<boolean>): boolean {
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    // Moving over the page's own parts fires leave and enter in turn, so they are counted.
    let inside = 0;
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
    const enter = (event: DragEvent) => {
      if (!hasFiles(event) || isDraggingOut()) return;
      inside += 1;
      setDropping(true);
    };
    const leave = (event: DragEvent) => {
      if (!hasFiles(event) || isDraggingOut()) return;
      inside = Math.max(0, inside - 1);
      if (inside === 0) setDropping(false);
    };
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      // The app's own files, dragged out and back, can't be added.
      event.dataTransfer!.dropEffect = isDraggingOut() ? 'none' : 'copy';
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      inside = 0;
      setDropping(false);
      if (isDraggingOut()) return;
      const files = [...event.dataTransfer!.files];
      if (files.length > 0) void run(window.media.addDroppedFolders(files));
    };
    const listeners = { dragenter: enter, dragleave: leave, dragover: over, drop } as const;
    for (const [name, listener] of Object.entries(listeners)) window.addEventListener(name, listener as EventListener);
    return () => {
      for (const [name, listener] of Object.entries(listeners)) window.removeEventListener(name, listener as EventListener);
    };
  }, [run]);
  return dropping;
}

/** Messages, menus and dialogs, for the start screen as much as for a profile. */
function useShell(state: LibraryState, go: (view: ViewId) => void) {
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState<{ id: number; message: string; undo?: () => void } | null>(null);
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [dialog, setDialog] = useState<ReactNode>(null);
  const lastNote = useRef(0);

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

  const app = useMemo<AppContextValue>(
    () => ({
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
    }),
    [state, go, run, problem, dismissProblem],
  );

  const overlays = (
    <>
      <div className="note" role="status">{note && <Note key={note.id} message={note.message} undo={note.undo} onClose={closeNote} />}</div>
      {menu && <Menu key={`${menu.x},${menu.y}`} {...menu} onClose={closeMenu} />}
      {dialog}
    </>
  );
  return { app, overlays };
}
