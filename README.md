# Simple Media Controller

A Windows desktop app that shows the videos and music from any folders you choose in one library. It recognizes each file by its contents, so favorites come back when a folder is removed and added again, renamed, or moved to another drive.

It doesn't play anything itself: files open in their normal Windows program, and several at once go to VLC. It never changes your media files, and it sends nothing to the internet.

## Status

The first version is built: library views with search and sorting, thumbnails, favorites, playlists, history, and folders that update by themselves. See [PLAN.md](PLAN.md) for how it works and what may come later.

## Running it

Needs Windows and Node.js 22.22 or newer. Playlists need VLC or another player. With `ffmpeg` and `ffprobe` on the PATH, videos also get pictures; without them, they get plain icons.

```
npm ci
npm start
```

After that, you can also double-click `Start Simple Media Controller.bat`.

Install scripts are turned off in `.npmrc`, so `npm ci` doesn't fetch Electron's program file. PLAN.md explains how that download is handled.

| Command | What it does |
|---|---|
| `npm start` | Builds and opens the app |
| `npm test` | Runs the tests inside Electron, with made-up files |
| `npm run typecheck` | Checks the types |

## Your data

The library is saved in `SimpleMediaController Data` in your home folder, with daily backups in `Documents\SimpleMediaController backups`. Both are outside this project. Set `SMC_DATA_DIR` to use another folder for testing.
