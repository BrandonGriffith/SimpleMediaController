# Changelog

What changed in each release of Simple Media Controller. Newest first.

## Unreleased

- Play and Shuffle with one song selected begin with that song and go on with the rest of the list, instead of stopping after it.
- A shuffled list starts over in VLC when it reaches the end.

## 1.0.0 (2026-12-21)

The first release.

### Get it

- A Windows installer (`Simple-Media-Controller-Setup-1.0.0.exe`) with Start menu and desktop shortcuts, and a portable program (`Simple-Media-Controller-Portable-1.0.0.exe`) that runs without installing. Both are on the Releases page. They aren't signed, so Windows asks once before running them.
- Or run it from the code with `npm start`.

### What it does

- Gathers the music and videos from any folders you choose into one library, and keeps up with new, changed and removed files by itself.
- Recognizes each file by what is in it, so favorites, playlists and history survive a folder being moved, renamed, or removed and added back.
- Opens a file in your normal Windows program, and plays lists in VLC or a player you choose.
- Playlists you can reorder, play, shuffle, save as `.m3u8` and import from `.m3u` and `.m3u8` files.
- A history of what you played, grouped by day.
- Search, sorting, and three views: a list, pictures, and big pictures.
- Album art and video pictures, with `ffmpeg`.
- Profiles that share nothing, each kept in a folder with its name.
- Undo for removing folders, deleting playlists, removing songs from a playlist, clearing the history and forgetting files.
- Light and dark themes, and keyboard shortcuts for everything.

### Safety

- It only reads your media files and sends nothing to the internet.
- The window is locked down, and the packaged program can't be used to run other code.

### Built with

- Electron 45.8.2, using the SQLite database built into it.
