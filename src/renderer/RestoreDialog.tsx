import { useEffect, useState } from 'react';
import type { BackupInfo } from '../shared/types.ts';
import { useApp } from './app-context.ts';
import { Dialog } from './Dialog.tsx';
import { withUndo } from './undo.ts';
import { formatDay, formatTime } from './view.ts';

/** Puts back the profile as it was when one of its backups was saved, to undo a mistake. */
export function RestoreDialog() {
  const app = useApp();
  const { state, closeDialog } = app;
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    window.media.listBackups().then(
      (found) => {
        setBackups(found);
        setChosen(found[0]?.date ?? '');
      },
      () => setBackups([]),
    );
  }, []);

  const now = Date.now();
  const when = (backup: BackupInfo) => `${formatDay(backup.savedAt, now)}, ${formatTime(backup.savedAt)}`;

  async function restore() {
    const backup = backups?.find((each) => each.date === chosen);
    if (!backup || busy) return;
    setBusy(true);
    if (await withUndo(app, window.media.restoreBackup(backup.date), `Restored the backup from ${when(backup)}`, 'Put the library back as it was before')) {
      closeDialog();
    } else setBusy(false);
  }

  return (
    <Dialog
      title="Restore a backup"
      onSubmit={restore}
      actions={
        <>
          <button type="button" data-autofocus onClick={closeDialog}>Cancel</button>
          <button type="submit" className="danger" disabled={!chosen || busy}>Restore</button>
        </>
      }
    >
      {backups === null ? (
        <p>Looking for backups…</p>
      ) : backups.length === 0 ? (
        <p>There are no backups of “{state.profile?.name}” yet. One is saved each day the app is used.</p>
      ) : (
        <>
          <p>
            Everything in “{state.profile?.name}” goes back to how it was then: folders, favorites, playlists, history and
            settings. If it was the wrong day, you can undo it afterwards.
          </p>
          <fieldset>
            <legend>Saved</legend>
            {backups.map((backup) => (
              <label key={backup.date} className="check">
                <input
                  type="radio"
                  name="backup"
                  checked={chosen === backup.date}
                  onChange={() => setChosen(backup.date)}
                />
                {when(backup)}
              </label>
            ))}
          </fieldset>
          <p className="hint">Your music and video files aren’t touched.</p>
        </>
      )}
    </Dialog>
  );
}
