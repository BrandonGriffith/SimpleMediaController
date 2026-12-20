import type { Playlist } from '../shared/types.ts';
import type { AppContextValue } from './app-context.ts';
import { NameDialog } from './Dialog.tsx';
import type { MenuEntry } from './Menu.tsx';
import { count } from './view.ts';
import { playItems } from './play.ts';
import { withUndo } from './undo.ts';

/** With items, it adds them and stays in the same view. Without, it opens the new playlist. */
export function askForNewPlaylist({ showDialog, run, go, say }: AppContextValue, itemIds: number[] = []) {
  showDialog(
    <NameDialog
      title="New playlist"
      confirm="Create"
      onName={async (name) => {
        let id = 0;
        const worked = await run(
          window.media.createPlaylist(name, itemIds).then((result) => {
            if (result.ok) id = result.id;
            return result;
          }),
        );
        if (worked && itemIds.length) say(`Added ${count(itemIds.length)} to ${name}`);
        else if (worked) go(`playlist:${id}`);
        return worked;
      }}
    />,
  );
}

/** No question first: the message that follows has an Undo button. */
const deletePlaylist = (app: AppContextValue, playlist: Playlist) =>
  withUndo(app, window.media.deletePlaylist(playlist.id), `Deleted ${playlist.name}`, `Put back ${playlist.name}`);

/** Other players can open the file, and it stays after the app's own list for the player is replaced. */
async function saveAsFile({ run, say }: AppContextValue, playlist: Playlist) {
  const saving = window.media.savePlaylistFile(playlist.id);
  if (!(await run(saving))) return;
  const result = await saving;
  if (!result.ok || result.saved === null) return;
  const left = result.left ? `. ${count(result.left, 'file')} that can’t be reached ${result.left === 1 ? 'was' : 'were'} left out` : '';
  say(`Saved ${playlist.name} as a playlist file${left}`);
}

/** Makes a playlist from a file, opens it, and says what was left out. */
export async function importPlaylist(app: AppContextValue): Promise<void> {
  const { run, say, go } = app;
  let made: { id: number | null; added: number; missing: number } = { id: null, added: 0, missing: 0 };
  const worked = await run(
    window.media.importPlaylistFile().then((result) => {
      if (result.ok) made = result;
      return result;
    }),
  );
  if (!worked || made.id === null) return;
  go(`playlist:${made.id}`);
  const missing = made.missing ? `. ${count(made.missing, 'line')} ${made.missing === 1 ? 'isn’t' : 'aren’t'} in the library` : '';
  say(`Imported ${count(made.added)}${missing}`);
}

export function playlistMenu(app: AppContextValue, playlist: Playlist): MenuEntry[] {
  const { showDialog, run } = app;
  const itemIds = playlist.entries.map((entry) => entry.itemId);
  const empty = itemIds.length === 0;
  return [
    { label: 'Play', disabled: empty, action: () => void playItems(app, itemIds, false) },
    { label: 'Shuffle', disabled: empty, action: () => void playItems(app, itemIds, true) },
    { label: 'Save as playlist file…', disabled: empty, action: () => void saveAsFile(app, playlist) },
    null,
    {
      label: 'Rename…',
      action: () =>
        showDialog(
          <NameDialog
            title="Rename playlist"
            name={playlist.name}
            confirm="Rename"
            onName={(name) => run(window.media.renamePlaylist(playlist.id, name))}
          />,
        ),
    },
    {
      label: 'Delete playlist',
      danger: true,
      action: () => void deletePlaylist(app, playlist),
    },
  ];
}
