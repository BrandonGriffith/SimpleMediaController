# For AI agents

Read this first; open other files only when needed. The window's code is in `src/renderer/`, the app itself in `src/main/`, shared types in `src/shared/`.

- **Find things:** the library, history and playlists are in `src/main/library.ts`, requests from the window in `src/main/main.ts`, sorting and searching in `src/renderer/view.ts`. Search these; they are long.
- **Why it works this way:** `PLAN.md`. What users are told: `README.md`. Add user-visible changes to `CHANGELOG.md` under "Unreleased".
- **Check a change:** `npm run typecheck`, `npm test` (one file: `npm test -- tests/view.test.ts`), then `npm run check-app`. They are short when all is well.
- **Packages:** `npm ci`, never `npm install`. What only the window uses goes in `devDependencies`, as Vite builds it in.
- **Never** read or change a real library (`%USERPROFILE%\SimpleMediaController Data`). Set `SMC_DATA_DIR` to a temporary folder. Media files are only ever read.
