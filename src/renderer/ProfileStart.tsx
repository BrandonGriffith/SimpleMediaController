import { useState } from 'react';
import type { ActionResult, LibraryState } from '../shared/types.ts';
import { Banner } from './Dialog.tsx';

/** Shown when no profile is open: before the first one is made, or after the last one was deleted. */
export function ProfileStart({ state }: { state: LibraryState }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  async function run(action: Promise<ActionResult>) {
    setBusy(true);
    setProblem('');
    try {
      const result = await action;
      if (!result.ok) setProblem(result.message);
    } catch {
      setProblem('That didn’t work. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="start">
      {state.notice && (
        <Banner kind="notice" onDismiss={() => void run(window.media.dismissNotice())}>{state.notice}</Banner>
      )}
      {problem && <Banner kind="problem" onDismiss={() => setProblem('')}>{problem}</Banner>}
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
                </li>
              ))}
            </ul>
          </>
        )}
      </form>
    </main>
  );
}
