import type { Playlist } from '../shared/types.ts';
import type { AppContextValue } from './app-context.ts';
import { Confirm, NameDialog } from './Dialog.tsx';
import type { MenuEntry } from './Menu.tsx';
import { count } from './view.ts';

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

export function playlistMenu({ showDialog, run }: AppContextValue, playlist: Playlist): MenuEntry[] {
  return [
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
      label: 'Delete playlist…',
      danger: true,
      action: () =>
        showDialog(
          <Confirm
            title={`Delete “${playlist.name}”?`}
            confirm="Delete playlist"
            onConfirm={() => run(window.media.deletePlaylist(playlist.id))}
          >
            <p>The playlist will be deleted, and this can’t be undone. The music and videos in it stay in your library.</p>
          </Confirm>,
        ),
    },
  ];
}
