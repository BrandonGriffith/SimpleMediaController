import { useMemo, useState } from 'react';
import type { LibraryFolder } from '../shared/types.ts';
import { useApp } from './app-context.ts';
import { Icon, type IconName } from './Icons.tsx';
import { checkForChanges } from './pictures.ts';
import { withUndo } from './undo.ts';
import { askForNewPlaylist, importPlaylist, playlistMenu } from './playlists.tsx';
import { profileMenu } from './profiles.tsx';
import { SettingsDialog } from './SettingsDialog.tsx';
import { count, countIn, folderName, VIEW_TITLES, type ViewId } from './view.ts';

const VIEWS: [keyof typeof VIEW_TITLES, IconName][] = [
  ['all', 'library'],
  ['music', 'music'],
  ['videos', 'video'],
  ['favorites', 'star'],
  ['recent', 'clock'],
  ['history', 'history'],
];

export function Sidebar({ view }: { view: ViewId }) {
  const app = useApp();
  const { state, go, run, showDialog, showMenu } = app;
  // Only matters in a narrow window, where the sidebar is a strip of icons until it is opened.
  const [open, setOpen] = useState(false);
  const counts = useMemo(() => {
    const views: ViewId[] = ['all', 'music', 'videos', 'favorites', ...state.playlists.map(({ id }) => `playlist:${id}` as const)];
    return new Map(views.map((id) => [id, countIn(state, id)]));
  }, [state]);

  const viewButton = (id: ViewId, name: string, icon: IconName, number?: number) => (
    <button
      className="nav-item"
      aria-current={view === id ? 'page' : undefined}
      title={number === undefined ? name : `${name} (${count(number)})`}
      onClick={() => {
        go(id);
        setOpen(false);
      }}
    >
      <Icon name={icon} />
      <span className="label">{name}</span>
      {number !== undefined && <span className="count" aria-hidden="true">{number.toLocaleString()}</span>}
    </button>
  );

  // No question first: the folder and its files stay on the PC, and the message has an Undo button.
  const remove = (folder: LibraryFolder) => {
    const name = folderName(folder.path);
    void withUndo(app, window.media.removeFolder(folder.id), `Removed ${name} from the library`, `Put back ${name}`);
  };

  return (
    <div className={open ? 'sidebar open' : 'sidebar'}>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <nav aria-label="Library" onKeyDown={(event) => event.key === 'Escape' && setOpen(false)}>
        <button
          className="nav-item expand"
          aria-label="Playlists and folders"
          title="Playlists and folders"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Icon name={open ? 'close' : 'panel'} />
        </button>
        <button
          className="nav-item profile"
          aria-haspopup="menu"
          title={`Profile: ${state.profile!.name}`}
          onClick={(event) => {
            const place = event.currentTarget.getBoundingClientRect();
            showMenu({ label: 'Profiles', entries: profileMenu(app), x: place.left, y: place.bottom + 2 });
          }}
        >
          <Icon name="person" />
          <span className="label">{state.profile!.name}</span>
          <Icon name="open" />
        </button>
        <div className="nav-scroll">
          <ul>
            {VIEWS.map(([id, icon]) => <li key={id}>{viewButton(id, VIEW_TITLES[id], icon, counts.get(id))}</li>)}
          </ul>

          <section aria-labelledby="playlists-title">
            <header>
              <h2 id="playlists-title">Playlists</h2>
              <button
                className="plain"
                aria-label="New playlist"
                title="New playlist"
                aria-haspopup="menu"
                onClick={(event) => {
                  const { left, bottom } = event.currentTarget.getBoundingClientRect();
                  showMenu({
                    label: 'Playlists',
                    entries: [
                      { label: 'New playlist…', action: () => askForNewPlaylist(app) },
                      { label: 'Import playlist file…', action: () => void importPlaylist(app) },
                    ],
                    x: left,
                    y: bottom,
                  });
                }}
              >
                <Icon name="plus" />
              </button>
            </header>
            {state.playlists.length === 0 && <p className="hint">No playlists yet</p>}
            <ul>
              {state.playlists.map((playlist) => (
                <li
                  key={playlist.id}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    showMenu({ label: playlist.name, entries: playlistMenu(app, playlist), x: event.clientX, y: event.clientY });
                  }}
                >
                  {viewButton(`playlist:${playlist.id}`, playlist.name, 'playlist', counts.get(`playlist:${playlist.id}`))}
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="folders-title">
            <header>
              <h2 id="folders-title">Folders</h2>
              <button
                className="plain"
                aria-label="Check for changes"
                aria-keyshortcuts="F5"
                title="Check for changes (F5)"
                disabled={state.scanning || state.folders.length === 0}
                onClick={() => checkForChanges(run)}
              >
                <Icon name="refresh" />
              </button>
              <button className="plain" aria-label="Add folder" title="Add folder" onClick={() => run(window.media.addFolder())}>
                <Icon name="plus" />
              </button>
            </header>
            {state.folders.length === 0 && <p className="hint">No folders yet</p>}
            <ul>
              {state.folders.map((folder) => (
                <li
                  key={folder.id}
                  className="folder"
                  title={folder.path}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    showMenu({
                      label: folderName(folder.path),
                      entries: [
                        { label: 'Open in File Explorer', disabled: !folder.online, action: () => run(window.media.openFolder(folder.id)) },
                        {
                          label: 'Check this folder for changes',
                          disabled: !folder.online || state.scanning,
                          action: () => checkForChanges(run, folder.id),
                        },
                        null,
                        { label: 'Remove folder', action: () => remove(folder) },
                      ],
                      x: event.clientX,
                      y: event.clientY,
                    });
                  }}
                >
                  <Icon name="folder" />
                  <div>
                    <span className="folder-name">{folderName(folder.path)}</span>
                    <span className="folder-path">{folder.path}</span>
                  </div>
                  {!folder.online && <span className="badge">Offline</span>}
                  <button
                    className="plain"
                    aria-label={`Remove folder ${folder.path}`}
                    title="Remove folder"
                    onClick={() => remove(folder)}
                  >
                    <Icon name="close" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <button
          className="nav-item settings"
          title="Settings"
          onClick={() => {
            setOpen(false);
            showDialog(<SettingsDialog />);
          }}
        >
          <Icon name="settings" />
          <span className="label">Settings</span>
        </button>
      </nav>
    </div>
  );
}
