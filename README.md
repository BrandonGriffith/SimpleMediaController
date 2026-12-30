# Simple Media Controller

A Windows desktop app that puts the music and videos from any folders you choose into one library, with favorites, playlists and a history.

It recognizes each file by what is in it, not by where it is. Remove a folder and add it back, rename it, or move it to another drive, and your favorites, playlists and history come back with it.

It doesn't play anything itself. A file opens in the program Windows normally uses for it, and a playlist goes to VLC or a player you choose. It only reads your media files: it never changes, moves or deletes them, and it sends nothing to the internet.

## Contents

- [What it does](#what-it-does)
- [Getting started](#getting-started)
- [Using it](#using-it)
- [Keyboard](#keyboard)
- [How it recognizes files](#how-it-recognizes-files)
- [Your data](#your-data)
- [Privacy and safety](#privacy-and-safety)
- [Troubleshooting](#troubleshooting)
- [For developers](#for-developers)
- [License](#license)

## What it does

- **One library from many folders.** Add folders with the **+** button or by dragging them from File Explorer onto the window. Views: All, Music, Videos, Favorites, Recently added (the last 30 days) and History. Each profile opens again on the view it was left on.
- **Keeps up by itself.** New, changed and removed files show up while the app is open, and anything that changed while it was closed is found when it starts. Press F5 or the refresh button to look again at once. A cover picture put in a folder is noticed by itself too.
- **Favorites and playlists that last.** They belong to the song or video, not its location. A missing file is greyed out in its place, or hidden if you prefer, and comes back when the file does.
- **Playlists.** Make them, reorder them by dragging, play or shuffle them, and save them as `.m3u8` files that other players can open. Bring in `.m3u` and `.m3u8` playlists from other players too. A song already in a playlist isn't added twice.
- **History.** Every file you open and every list you play, grouped by day, with Play again. Remove single entries with Delete or the right-click menu, or clear it all; both can be undone. It shows the latest 500; **Show older history** at the bottom brings in more.
- **Search and sort.** Search titles, artists, albums, file names and folder names. Sort by title, artist, album, length, size or date added, as a list, as pictures, or as big pictures twice the size. Albums play in disc and track order, and a compilation stays together under its album artist.
- **Pictures.** Album art for music, from the file or a cover picture in its folder (`cover`, `folder` or `front`, or the `AlbumArt` pictures Windows Media Player saves), and a frame from each video. These need `ffmpeg`; without it, everything still works with plain icons.
- **Profiles.** Each profile has its own folders, favorites, playlists, history and settings, and they share nothing. Each one is kept in a folder with its name.
- **Undo.** Removing a folder, deleting a playlist, removing songs from a playlist, clearing the history and forgetting files can all be undone right after.
- **Light, dark or the same as Windows.** Ctrl + Plus and Ctrl + Minus make everything larger or smaller.

Supported music: MP3, FLAC, M4A, M4B, WAV, OGG, OGA, Opus, SPX, WMA, AAC, AC3, DTS, AIFF, MKA, MP2, APE, WavPack, TTA, MPC, DSF and CAF.
Supported videos: MP4, MKV, WebM, AVI, DivX, MOV, WMV, ASF, M4V, F4V, MPG, MPEG, VOB, FLV, 3GP, OGV, OGM, RealMedia, MXF and MPEG transport streams (TS, M2TS, MTS).

Copy-protected files and formats most players can't open (such as Audible books, protected iTunes songs, CD shortcuts and MIDI) aren't added. The app tells you how many it skipped and which ones.

## Getting started

There are two ways to get it: download the program, or run it from the code.

### Download the program

From the [Releases](https://github.com/BrandonGriffith/SimpleMediaController/releases) page, download one of these:

- **`Simple-Media-Controller-Setup-<version>.exe`** installs the app for you, with Start menu and desktop shortcuts. You choose the folder. Uninstall it from Windows Settings, under Installed apps.
- **`Simple-Media-Controller-Portable-<version>.exe`** runs without installing. Put it anywhere and double-click it. It takes a few seconds longer to start.

The program isn't signed, so the first time you run it Windows may say **"Windows protected your PC"**. Click **More info**, then **Run anyway**. Some antivirus programs are also wary of unsigned programs they haven't seen before.

Both use the same library as running from the code, and uninstalling keeps your library.

### What you need

- Windows 10 or 11.
- [Node.js](https://nodejs.org/) 22.22 or newer, only to run it from the code.
- [VLC](https://www.videolan.org/vlc/) to play lists of files, or another player you choose in Settings. Opening a single file uses your normal Windows program, so VLC isn't needed for that.
- Optional: `ffmpeg` and `ffprobe` on your PATH, for album art and video pictures. Without them, files get plain icons.

### Run it from the code

Get the code with `git clone`, or download it from the Releases page as a zip under **Source code** and unzip it. Then, in a terminal, in that folder:

```
npm ci
node node_modules/electron/install.js
```

The first line installs the packages. Install scripts are turned off in `.npmrc`, so it doesn't fetch Electron's program file. The second line does: it downloads that file from Electron's official releases and checks it against the checksums in the package. The app never downloads it by itself, and starting stops with a message if it is missing or the wrong version.

To start it:

```
npm start
```

Or double-click `Start Simple Media Controller.bat`. Keep the window that opens with it while you use the app.

## Using it

1. **Make a profile.** The first start asks for a name. Switch, rename, add or delete profiles from the profile button at the top of the sidebar.
2. **Add folders.** Click **+** next to Folders, or drag folders from File Explorer onto the window. Files appear as they are found.
3. **Open something.** Double-click it, or select it and press Enter. Several selected files are played as one list.
4. **Play a list.** **Play all** sends everything shown to the player in order. **Shuffle** mixes it first, and in VLC starts over when it reaches the end. With one file selected, the list begins with it and goes on with the rest. With several selected, these play only the selected ones; right-clicking a selection offers Play and Shuffle too. Files that can't be reached, such as those on an unplugged drive, are left out, and the app says how many. The player is given each song's artist, title and length, so its playlist shows names rather than file names.
5. **Favorites.** Click the star, or press F.
6. **Playlists.** Right-click files and choose **Add to playlist**, or use **Add all to playlist** above the list to add everything shown. To bring in a playlist file from another player, click **+** next to Playlists and choose **Import playlist file…**; songs whose folders aren't in the library are left out. Right-click a playlist in the sidebar to play, shuffle, save as a file, rename or delete it. In an open playlist, drag files to reorder them, or use Alt + Up and Down.
7. **Drag files out** of the list onto VLC, a folder in File Explorer or another program, as you would from File Explorer. (In a playlist sorted by its own order, dragging reorders instead.)
8. **Right-click a file** for Open with, Show in folder and more.
9. **Right-click a folder** in the sidebar to open it in File Explorer, check just that folder for changes, or remove it.

### When files go missing

A file that can't be reached is greyed out. In Settings you can hide these instead. Nothing is lost: when the file comes back, it returns to its favorites and playlists.

- **A drive is unplugged:** its folder shows **Offline**, and its files come back when it is plugged in again, even under another drive letter.
- **A file was moved and also changed** (for example, converted to another format) while the app wasn't watching: it looks like a new file. Right-click the old greyed-out one and choose **This is the same as…** to link them.
- **A file is gone for good:** right-click it and choose **Forget** to drop it from favorites, playlists and history.

## Keyboard

| Keys | What they do |
|---|---|
| Enter | Open the file, or show the files of a played list |
| Arrow keys, Page Up/Down, Home, End | Move around |
| Shift + arrow keys | Select several |
| Space | Select or unselect one |
| Ctrl + A | Select everything in the view |
| Esc | Clear the selection or the search |
| F | Add to or remove from favorites |
| Shift + F10 or the Menu key | Open the menu for a file |
| Ctrl + F | Search |
| F5 | Look for new and removed files, and new or changed cover pictures |
| Ctrl + Plus / Minus | Make everything larger or smaller |
| Ctrl + 0 | Go back to the normal size |
| Alt + Up / Down | Move within a playlist |
| Delete | Remove from a playlist or the history |
| Ctrl + Z | Undo, while the message with Undo shows |

The same list is in Settings.

## How it recognizes files

Most players remember a path like `D:\Music\song.mp3`, so a favorite is lost when the folder moves. This app keeps two records:

- the **item**, which is the song or video itself. Favorites, playlists and history belong to it.
- its **locations**, where copies of it were seen. An item can have several, or none right now.

Each item has a **fingerprint**: its size plus a hash of small samples spread through the file, which is quick even for large videos. A file in a new place with the same fingerprint is the same item.

| What happens | Result |
|---|---|
| A folder is removed from the app | Its files leave the library, but stay in favorites and playlists, greyed out or hidden. Undo puts it back. |
| The folder is added again | Everything returns to where it was. |
| A file or folder is renamed or moved | Recognized as the same item. |
| The same file is in two folders | One entry, opened from whichever copy can be reached. |
| A song's tags are edited | Still the same item. |
| A different file takes an old name | Treated as a new item. |
| A file is still being copied in | Added once it stops changing. |

[PLAN.md](PLAN.md) explains the design in more detail.

## Your data

Everything is stored in your user folder, outside the app's own folder, whether you installed it, use the portable program or run it from the code:

| What | Where |
|---|---|
| Each profile's library, pictures and settings, in a folder named after the profile | `%USERPROFILE%\SimpleMediaController Data\profiles` |

The library is a single SQLite file, using the database built into Electron, so there is nothing else to install.

- **Rename a profile:** its folder is renamed too. Characters Windows doesn't allow in a folder name, such as `:` or `?`, become `_` there.
- **Delete a profile:** this deletes its folder, with its library, pictures and settings, for good. Nothing of it is kept, and there are no backups.
- **A damaged library file** is set aside in the profile's folder, never overwritten, and the profile starts again empty.

## Privacy and safety

- Your media files are only read, never changed, moved or deleted.
- Nothing is sent to the internet: no accounts, no tracking, no updates.
- The window is locked down. It can't reach your files or start programs by itself, it can't open web pages, and every permission request is refused. It can only ask the app to open files that are in your library.
- Packages are pinned to exact versions and can't run install scripts.

## Troubleshooting

| Problem | What to do |
|---|---|
| "Windows protected your PC" | The program isn't signed. Click **More info**, then **Run anyway**. |
| "The app's packages aren't installed" | Run the two install lines above. |
| Starting stops with a message about Electron | Run `node node_modules/electron/install.js` again. `npm ci` removes Electron's program file. |
| Play and Shuffle say VLC wasn't found | Install VLC, or choose another player in Settings. |
| Songs or videos have no pictures | Install `ffmpeg` and make sure `ffmpeg` and `ffprobe` are on your PATH, then restart the app. |
| A USB drive can't be safely removed | The app is watching a folder on it. Close the app, or remove that folder from the app first. |
| Some files weren't added | Click **skipped** under the toolbar to see which ones and why. |

## For developers

Built with Electron, React, Vite and TypeScript. It uses `music-metadata` for tags and album art, `chokidar` to watch folders, and `@tanstack/react-virtual` for long lists.

| Command | What it does |
|---|---|
| `npm start` | Builds and opens the app |
| `npm test` | Runs the unit tests inside Electron, with made-up files |
| `npm run check-app` | Opens the real app with made-up files in a temporary folder and uses it as a person would. Takes about a minute, and no player opens. It prints only what failed; add `-- --verbose` to see every check |
| `npm run typecheck` | Checks the types |
| `npm run make-icon` | Makes the icon files from `build/icon.svg`. Run it after changing the SVG |
| `npm run dist` | Builds the installer and the portable program into `release/`, using `electron-builder` and the Electron program file already in `node_modules` |

The built program has Electron features it doesn't need switched off: it can't be run as plain Node.js, take Node.js options from the environment, or load code from outside its own package. To check a built program the same way as the code, set `SMC_CHECK_EXE` to `release\win-unpacked\Simple Media Controller.exe` and run `npm run check-app`.

GitHub runs the tests, the app check and the type check on every pull request. Pushing a version tag such as `v1.0.0` (matching the version in `package.json`) runs them all again, builds the installer and the portable program, checks the built program, and attaches both to a draft release with their SHA-256 checksums. Publishing the release is left to you. What changed in each version is in [CHANGELOG.md](CHANGELOG.md), and how to report a security problem is in [SECURITY.md](SECURITY.md).

Set `SMC_DATA_DIR` to a folder to keep a test library there, away from your real one.

```
src/main/       The app itself: library, scanning, fingerprints, folder watching, profiles
src/renderer/   The window: React views, menus and dialogs
src/shared/     Types shared by both
scripts/        Starting the app, running the tests and the app check
tests/          Unit tests
```

## License

MIT. You may use, change and share the code freely, as long as the copyright notice stays with it. It comes with no warranty. The full text is in [LICENSE](LICENSE).
