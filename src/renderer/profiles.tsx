import type { ProfileInfo } from '../shared/types.ts';
import type { AppContextValue } from './app-context.ts';
import { Confirm, NameDialog } from './Dialog.tsx';
import type { MenuEntry } from './Menu.tsx';

/** The sort order and layout each profile chose. Kept in the window, so they are removed when their profile is. */
export const optionsKey = (profileId: number) => `view-options:${profileId}`;
const OLD_OPTIONS_KEY = 'view-options';
/** The view each profile had open last, to open it there again. */
export const viewKey = (profileId: number) => `last-view:${profileId}`;

/** Before profiles there was one set of options. It goes to the first profile that opens. */
export function storedOptions(profileId: number): string | null {
  const old = localStorage.getItem(OLD_OPTIONS_KEY);
  if (old !== null) {
    if (localStorage.getItem(optionsKey(profileId)) === null) localStorage.setItem(optionsKey(profileId), old);
    localStorage.removeItem(OLD_OPTIONS_KEY);
  }
  return localStorage.getItem(optionsKey(profileId));
}

/** Nothing of a deleted profile stays behind, even if the window closed while it was being deleted. */
export function forgetDeletedOptions(profiles: ProfileInfo[]) {
  const kept = new Set(profiles.flatMap((profile) => [optionsKey(profile.id), viewKey(profile.id)]));
  for (const key of Object.keys(localStorage)) {
    const perProfile = key.startsWith(`${OLD_OPTIONS_KEY}:`) || key.startsWith('last-view:');
    if (perProfile && !kept.has(key)) localStorage.removeItem(key);
  }
}

export function profileMenu(app: AppContextValue): MenuEntry[] {
  const { state, showDialog, run } = app;
  const profile = state.profile!;
  return [
    ...state.profiles.map((each): MenuEntry => ({
      label: each.name,
      shortcut: each.id === profile.id ? 'Open' : undefined,
      disabled: each.id === profile.id,
      action: () => void run(window.media.switchProfile(each.id)),
    })),
    null,
    {
      label: 'New profile…',
      action: () =>
        showDialog(
          <NameDialog
            title="New profile"
            label="Profile name"
            confirm="Create"
            onName={(name) => run(window.media.createProfile(name))}
          />,
        ),
    },
    ...changeEntries(app, profile),
  ];
}

/** Rename and delete. Also offered for profiles that aren't open, as one that can't be opened still needs them. */
export function changeEntries({ showDialog, run }: AppContextValue, profile: ProfileInfo): MenuEntry[] {
  return [
    {
      label: 'Rename profile…',
      action: () =>
        showDialog(
          <NameDialog
            title="Rename profile"
            label="Profile name"
            name={profile.name}
            confirm="Rename"
            onName={(name) => run(window.media.renameProfile(profile.id, name))}
          />,
        ),
    },
    {
      label: 'Delete profile…',
      danger: true,
      action: () =>
        showDialog(
          <Confirm
            title={`Delete the profile “${profile.name}”?`}
            confirm="Delete profile"
            onConfirm={() => run(window.media.deleteProfile(profile.id))}
          >
            <p>
              Its folders, favorites, playlists, history, settings and backups will be permanently deleted. This can’t be
              undone, and a new profile starts empty.
            </p>
            <p>Your music and video files stay on your PC.</p>
          </Confirm>,
        ),
    },
  ];
}
