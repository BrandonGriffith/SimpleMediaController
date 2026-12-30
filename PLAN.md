# Simple Media Controller: plan

Written 2026-12-19. All six steps are built and tested with made-up files. Not tried yet: the user's own files, the Windows folder picker and "Open with" windows, and unplugging a real drive. Start the app with `Start Simple Media Controller.bat` or `npm start`; run the tests with `npm test`.

## What it does

A Windows desktop app. You point it at any folders you like, and it shows all the videos and music inside them in one library. Double-click one and it opens in whatever program Windows normally uses for it, such as VLC. You can mark favorites and build playlists. It remembers how you organized things even if a folder is removed, moved, renamed or unplugged, and puts everything back when the files return.

The app organizes; it does not play anything itself (the user's decision, 2026-12-19).

It never changes, moves or deletes your media files. It only reads them.

## The key idea: remember the file, not its location

Most players remember `D:\Music\song.mp3`. Remove the folder and the favorite is gone. This app keeps two separate records:

- **Item**: the song or video itself. Favorites, playlists and history attach here.
- **Location**: where a copy of it was seen. An item can have several, or none right now.

Each item gets a **fingerprint**: its size plus a hash of 16 small samples spread from start to end. Sampling keeps this quick even for large videos.

### What happens when...

| Situation | Result |
|---|---|
| You remove a folder from the app | Its items leave the main library. They stay in Favorites and playlists, greyed out or hidden, whichever you set. History is kept. |
| You add the folder back | Fingerprints match, and everything returns to where it was. |
| You rename or move a file or folder | Recognized as the same item once its new location is scanned. |
| The same file is in two folders | One library entry with two locations. Opening it uses whichever copy is available. |
| A drive is unplugged | Items show as "offline". Nothing is treated as deleted. |
| A drive comes back with another letter | Recognized, because the drive's own ID is stored, not just its letter. |
| You edit a song's tags (same path, same length, and mostly the same contents) | Kept as the same item, with a new fingerprint. |
| A different file takes over an old name, even one of the same length | Treated as a new item. The old one is still remembered if it was a favorite, in a playlist or in the history. |
| A file is still being copied in | Added once it stops changing, so a half-copied file doesn't become an item of its own. |
| A playlist contains a missing file | Greyed out in its place, or hidden if you set that. Left out when the playlist is played. |

Known limit: if a file is both moved **and** changed (for example, converted to another format) while the app isn't watching, it looks new. A "this is the same as..." button lets you link the two by hand.

Forgetting an item is always a separate, deliberate action. It can be undone straight after, like removing a folder or deleting a playlist.

## Features

**First version**
- Add and remove folders, including subfolders; watch them for changes
- One library with All, Music and Videos views, search, sort and filters
- Double-click to open a file in its normal Windows program
- "Open with..." and "Show in folder" on right-click
- Play a whole playlist: the app hands the list to your player as a standard playlist file (M3U), in order or shuffled
- Favorites
- Playlists: create, rename, reorder by dragging, delete
- History of what you opened or sent to the player and when, and "Recently added" (the last 30 days)
- Remembering everything in the table above

**Later, in rough order of value**
- Smart playlists, such as "favorites not played in a month"
- Your own tags and star ratings
- Finding duplicates
- Importing existing playlists (M3U)
- Watching from your phone on the home network

**Not planned:** a built-in player, streaming services, downloading media, accounts or cloud sync.

## How it's built

| Part | Choice | Why |
|---|---|---|
| App shell | Electron | Real folder picker, can open files in their normal program, and runs on JavaScript like TaskKeeper |
| Screens | React + Vite + TypeScript | React and Vite are already used in TaskKeeper |
| Storage | SQLite, the database built into Electron (`node:sqlite`) | Nothing to install, one local file, no server, and it protects saves against crashes |
| Song and video details | `music-metadata`, `ffprobe` | Titles, artists, album art, length, format |
| Video thumbnails | `ffmpeg` | Already on this PC. If it's ever missing, the app still works, with plain icons instead |
| Folder watching | `chokidar`, plus a rescan at startup | The rescan catches changes made while the app was closed |

Windows may refuse "Safely remove" for a USB drive while the app is watching a folder on it. Closing the app lets go of the drive.

Scanning runs in the background, so the window stays responsive and files appear as they are found. Long lists only draw the rows on screen.

### Packages

- Exact versions only, at least 14 days old when chosen, from the official npm registry. Install with `npm ci`. Packages can't run setup scripts (`.npmrc`).
- Electron's program file (45.8.2) is a separate download with no digital signature. The user allowed this version on 2026-12-21 (45.6.1 before it, on 2026-12-19), after its hash matched Electron's published checksums and virus scans were clean. Ask again before changing version. `npm ci` removes it, and it must then be put back with the same checks. The scripts never download it: they stop with a message if it is missing or another version. GitHub's own test computers download it fresh and check it against the package's checksums.
- Electron 45.8.2 was only 3 days old when the user asked for the newest version on 2026-12-21, an exception to the 14-day rule above.
- Packaging (the user's decision, 2026-12-21, replacing "never packaged" from 2026-12-19): `npm run dist` builds an unsigned installer and a portable program with `electron-builder` 26.18.1, which the user chose for its popularity knowing its build-only packages had 13 known problems (1 high, in `tar`). None of them ship inside the app. It packages the Electron program file already in `node_modules`, so it downloads no other Electron. Its helper programs (7-Zip, NSIS) are checked against hashes in its code and kept in `.build-cache/`. The built program has Electron's fuses set so it can't run as plain Node.js, take `NODE_OPTIONS` or inspector flags, or load code from outside its checked package. Running from the code with `npm start` still works. Pushing a version tag runs `.github/workflows/release.yml`, which checks everything, builds both programs on GitHub and attaches them to a draft release (2026-12-21).

### Data

The user's decision (2026-12-19): use the database built into Electron, and don't install a separate one. Tested in Electron 45.6.1 and again in 45.8.2 (2026-12-21): SQLite 3.54.1 and its text search both work.

Everything is kept per profile (the user's decision, 2026-12-20). Each profile is a folder named after it (the user's decision, 2026-12-20), `SimpleMediaController Data\profiles\<name>`, in the user's home folder, outside the project so it can't end up on GitHub. Nothing is shared between profiles: tracking a folder in one has no effect on another. The only shared file, `profiles.json`, says which profile was used last and where the window was. Each profile also has a number, kept in its `profile.json`, which is never used twice. Characters Windows doesn't allow in a folder name become `_`, and a number in brackets is added when two names would give the same folder. Renaming a profile renames its folder, closing the profile for a moment if it is open. Folders from when they were named by number are renamed when the app starts.

Deleting a profile permanently deletes its folder, and the window forgets its sort and layout choices. Nothing of it is kept; a new profile starts empty. A profile that can't be opened leaves the user in the one they were in, and the start screen can still rename or delete it. The music and video files themselves are never touched. A library from before profiles moved into a first profile named "My library", pictures included.

There are no backups (the user's decision, 2026-12-20): a deleted profile is simply gone. Backups made by earlier versions in `Documents\SimpleMediaController backups` are left as they were, and are no longer used.

Each profile's library is one file:

- `items`: kind, title, artist, album, length, favorite
- `fingerprints`: every fingerprint an item has had, so copies from before a tag edit still match
- `locations`: item, folder, path inside it, size, modified time, present or not
- `folders`: path, drive ID, active or removed, online or offline
- `settings`: such as whether unavailable files are hidden
- `playlists` and `playlist_items` (with order)
- `sketches`: a summary of each item's contents, to tell a tag edit from a different file
- `history`: item, when it was opened, and which files were played together as a list

The small pictures are beside it in `thumbnails`. Forgetting an item deletes its picture.

Safeguards:

- Related changes are saved together or not at all, so a crash can't leave half a change.
- If the file is ever damaged, it is set aside in the profile's folder, never overwritten, and a new library is started with a message saying so.
- Deleting a playlist and clearing the history ask nothing first: the message after them has an Undo button.
- After the first full state, the window is sent only what changed (`src/shared/state-update.ts`).
- The history keeps its newest 20,000 lines, the most that can be shown; older ones are removed as new ones are added. Lists of more than 200 files lose their oldest lines first, so shuffling a whole library doesn't push out everything else.
- Only one copy of the app runs at a time.

Entries are marked, not deleted, when files or folders go away.

Privacy (the user's decision, 2026-12-19):

- **Claude must not read the real database, its backups, or anything else in the data folder.** Work and test only with made-up data in a separate folder (`SMC_DATA_DIR`). If a problem seems to need the real one, ask first. `.claude/settings.local.json` blocks Claude's file tools from both folders; it can't catch every command or script, so this rule still applies to those, and to running the app on the real data.
- The app sends nothing to the internet, and its messages and error logs don't include file names.
- The window's page is loaded from files, not from a local web server. Ad blockers can add their own script to pages served over http, and that script could see what is on screen.
- The file isn't encrypted: other programs running under the user's Windows account could read it.

### Opening files

- **One file:** Windows opens it with its default program, the same as double-clicking it in File Explorer. Any format works if you have a program for it, and changing the default in Windows changes it here too.
- **A playlist:** the app writes a temporary M3U file and opens it in VLC, which is installed, or another player you pick in settings. It opens VLC directly, because Windows may open playlist files in its own Media Player. The playlist gets its own VLC window with its own repeat-one and shuffle off, because either one, if turned on in VLC, would spoil the order. A shuffled list starts over at its end; a list played in order stops there. The saved VLC settings aren't changed.

Because playback happens in another program, the app knows that you opened something but not how much you watched. Playing a list puts every file in it in the history, even if you stop partway. The list is shown as one line you can open. Pausing, volume and resuming belong to that player.

`.ts` can be a video or a TypeScript code file, so the app checks inside before listing one.

## Steps

Each step ends with something you can open and try.

1. **Prove the risky parts.** A bare window that picks a folder, opens a file in its normal program, and sends a short playlist to VLC, including names with unusual characters.
2. **Library and memory.** Scanning, fingerprints, database, add/remove folders. Automated tests cover every row of the "What happens when" table, plus a crash during a save and a damaged database file. They use made-up files and a separate test database, never the real one, and the database tests run inside Electron. This comes before the screens because everything depends on it.
3. **Browse and open.** Library views, search, thumbnails, double-click to open.
4. **Organize.** Favorites, playlists and playing them, history, and the greyed-out or hidden setting.
5. **Make it solid.** Folder watching, offline drives, a test with a few thousand generated files (the user expects a couple hundred at most).
6. **Easy start.** A desktop file you double-click that runs `npm start` for you, like the TaskKeeper one. It is `Start Simple Media Controller.bat` in the project folder, with a shortcut on the Desktop. Since 2026-12-21 there is also an installer and a portable program (see Packages).

## First version is done when

- Adding, removing and re-adding a folder restores every favorite, playlist position and history entry.
- The same holds after renaming the folder or moving it to another drive.
- An unplugged drive loses nothing.
- Double-clicking opens the same program File Explorer would.
- A playlist plays in order in VLC, without its missing files.
- The window stays responsive during a large scan.
- No media file is ever modified.

## Assumptions to correct if wrong

- Desktop app for this PC only, used by one person
- Music and video only, no photos
- Dark look by default, with a light option

## Decided with the user (2026-12-19)

- Files open in whatever program Windows has set as the default. Playlists go to VLC.
- Files that are missing or whose folder was removed stay in Favorites and playlists, greyed out. A setting switches between showing them greyed out and hiding them completely. Hiding never removes them.
- Double-clicking plays only that file. Lists get a separate "Play all" button.
