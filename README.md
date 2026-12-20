# Simple Media Controller

A Windows desktop app that shows the videos and music from any folders you choose in one library. It recognizes each file by its contents, so favorites come back when a folder is removed and added again, renamed, or moved to another drive.

It doesn't play anything itself: files open in their normal Windows program, and several at once go to VLC. It never changes your media files, and it sends nothing to the internet.

## Status

The first version is built: library views with search and sorting, thumbnails, favorites, playlists, history, and folders that update by themselves. See [PLAN.md](PLAN.md) for how it works and what may come later.

## Running it

Needs Windows and Node.js 22.22 or newer. Playlists need VLC or another player. With `ffmpeg` and `ffprobe` on the PATH, videos also get pictures; without them, they get plain icons.

```
npm ci
node node_modules/electron/install.js
npm start
```

After that, you can also double-click `Start Simple Media Controller.bat`.

Install scripts are turned off in `.npmrc`, so `npm ci` doesn't fetch Electron's program file. The second line does: it downloads that file from Electron's official releases and checks it against the checksums in the package. The app never downloads it by itself. If it is missing or another version, starting stops with a message. [PLAN.md](PLAN.md) lists the extra checks made on the author's PC.

| Command | What it does |
|---|---|
| `npm start` | Builds and opens the app |
| `npm test` | Runs the tests inside Electron, with made-up files |
| `npm run check-app` | Opens the real app with made-up files in a temporary folder and uses it like a person would. Takes about a minute, and no player opens |
| `npm run typecheck` | Checks the types |

GitHub runs the last three on every pull request.

## Your data

Each profile's library is saved in `SimpleMediaController Data\profiles` in your home folder, with daily backups in `Documents\SimpleMediaController backups`. Both are outside this project. Profiles share nothing, and deleting one deletes its library and backups for good. Set `SMC_DATA_DIR` to use another folder for testing.
