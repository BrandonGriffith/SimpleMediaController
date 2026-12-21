# Security

## Reporting a problem

If you find a security problem in Simple Media Controller, please report it privately, not in a public issue:

1. Go to the **Security** tab of this repository.
2. Click **Report a vulnerability**.
3. Describe what you found and how to make it happen.

Only the maintainer sees the report. You'll get an answer as soon as possible, and the fix will be credited to you if you'd like.

## Supported versions

Only the newest release gets security fixes.

## What the app does to stay safe

- It only reads your media files. It never changes, moves or deletes them.
- It sends nothing to the internet: no accounts, no tracking, no automatic updates.
- The app's window can't reach your files, start programs or open web pages by itself, and it refuses every permission request.
- The packaged program has Electron features it doesn't need switched off, so it can't be run as plain Node.js or load code from outside its own package.
- Packages are pinned to exact versions and can't run install scripts.
- The downloads aren't signed. Check that you got them from this repository's Releases page.
