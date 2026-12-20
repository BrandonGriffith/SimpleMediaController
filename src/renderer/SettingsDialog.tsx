import type { Theme } from '../shared/types.ts';
import { useApp } from './app-context.ts';
import { Dialog } from './Dialog.tsx';
import { RestoreDialog } from './RestoreDialog.tsx';

const THEMES: [Theme, string][] = [['dark', 'Dark'], ['light', 'Light'], ['system', 'Same as Windows']];
const KEYS: [string, string][] = [
  ['Enter', 'Open the file, or show a played list'],
  ['Arrow keys', 'Move around'],
  ['Shift + arrow keys', 'Select several'],
  ['Space', 'Select or unselect one'],
  ['Ctrl + A', 'Select everything in the view'],
  ['Esc', 'Clear the selection or search'],
  ['F', 'Add to or remove from favorites'],
  ['Shift + F10', 'Open the menu for a file'],
  ['Ctrl + F', 'Search'],
  ['F5', 'Look for new and removed files'],
  ['Ctrl + Plus or Minus', 'Make everything larger or smaller'],
  ['Ctrl + 0', 'Go back to the normal size'],
  ['Alt + Up or Down', 'Move within a playlist'],
  ['Delete', 'Remove from a playlist or the history'],
  ['Ctrl + Z', 'Undo that, while its message shows'],
];

export function SettingsDialog() {
  const { state: { settings }, run, closeDialog, showDialog } = useApp();
  return (
    <Dialog
      wide
      title="Settings"
      actions={<button type="button" className="primary" data-autofocus onClick={closeDialog}>Done</button>}
    >
      <fieldset>
        <legend>Look</legend>
        <div className="choices">
          {THEMES.map(([theme, name]) => (
            <label key={theme}>
              <input
                type="radio"
                name="theme"
                checked={settings.theme === theme}
                onChange={() => run(window.media.setTheme(theme))}
              />
              {name}
            </label>
          ))}
        </div>
      </fieldset>

      <section>
        <h3>Unavailable files</h3>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.hideUnavailable}
            onChange={(event) => run(window.media.setHideUnavailable(event.target.checked))}
          />
          Hide files that can’t be opened right now
        </label>
        <p className="hint">Hiding never removes anything. They come back when the files do.</p>
      </section>

      <section>
        <h3>Player for playlists</h3>
        <p>{settings.playerPath ? <span className="path">{settings.playerPath}</span> : 'VLC, found automatically'}</p>
        <div className="buttons">
          <button type="button" onClick={() => run(window.media.choosePlayer())}>Choose another program…</button>
          {settings.playerPath && (
            <button type="button" onClick={() => run(window.media.resetPlayer())}>Use VLC automatically</button>
          )}
        </div>
        <p className="hint">Used for Play and Shuffle. Opening one file uses the program Windows normally uses for it.</p>
      </section>

      <section>
        <h3>Backups</h3>
        <p>This profile is backed up each day it is used, and the last 14 are kept.</p>
        <div className="buttons">
          <button type="button" onClick={() => showDialog(<RestoreDialog />)}>Restore a backup…</button>
        </div>
        <p className="hint">Use one to go back to how this profile was on an earlier day.</p>
      </section>

      <section>
        <h3>Keyboard</h3>
        <dl className="keys">
          {KEYS.map(([keys, what]) => (
            <div key={keys}>
              <dt><kbd>{keys}</kbd></dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section>
        <h3>Privacy</h3>
        <p>This app only reads your media files. It never changes them, and it sends nothing to the internet.</p>
      </section>
    </Dialog>
  );
}
