import { useState } from 'react';
import type { ActionResult } from '../shared/types.ts';
import { useApp } from './app-context.ts';
import { Banner } from './Dialog.tsx';
import { Icon } from './Icons.tsx';
import { changeEntries } from './profiles.tsx';

/** Shown when no profile is open: before the first one is made, after the last one was deleted, or if one couldn't be opened. */
export function ProfileStart() {
  const app = useApp();
  const { state, problem, dismissProblem, showMenu } = app;
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action: Promise<ActionResult>) {
    setBusy(true);
    await app.run(action);
    setBusy(false);
  }

  return (
    <main className="start">
      {state.notice && (
        <Banner kind="notice" onDismiss={() => void run(window.media.dismissNotice())}>{state.notice}</Banner>
      )}
      {problem && <Banner kind="problem" onDismiss={dismissProblem}>{problem}</Banner>}
      <form
        className="empty"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && !busy) void run(window.media.createProfile(name.trim()));
        }}
      >
        <h2>Make a profile</h2>
        <p>Each profile has its own folders, favorites, playlists, history and settings. Nothing is shared between them.</p>
        <label className="field">
          Profile name
          <input
            autoFocus
            type="text"
            maxLength={60}
            spellCheck={false}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button type="submit" className="primary" disabled={!name.trim() || busy}>Create profile</button>
        {state.profiles.length > 0 && (
          <>
            <p>Or open one you already have:</p>
            <ul className="profiles">
              {state.profiles.map((profile) => (
                <li key={profile.id}>
                  <button type="button" disabled={busy} onClick={() => void run(window.media.switchProfile(profile.id))}>
                    {profile.name}
                  </button>
                  <button
                    type="button"
                    className="plain"
                    disabled={busy}
                    aria-label={`More for ${profile.name}`}
                    title="Rename or delete"
                    onClick={(event) => {
                      const place = event.currentTarget.getBoundingClientRect();
                      showMenu({ label: profile.name, entries: changeEntries(app, profile), x: place.left, y: place.bottom + 2 });
                    }}
                  >
                    <Icon name="more" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </form>
    </main>
  );
}
