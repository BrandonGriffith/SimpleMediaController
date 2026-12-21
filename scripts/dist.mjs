// Builds the Windows installer and the portable .exe into release/.
// They are not signed, so Windows SmartScreen warns the first time they run.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import builder from 'electron-builder';
import { buildApp, root } from './build-app.mjs';
import { electronPath } from './electron-path.mjs';

// Packages the Electron program file already in node_modules, so electron-builder doesn't
// download another copy. Stops first if that file is missing or another version.
const electron = electronPath();
const electronVersion = JSON.parse(readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8')).version;

// electron-builder downloads its helper programs (NSIS and rcedit) here, checked against
// fixed hashes. Keeping them in the project makes them easy to find, scan and remove.
process.env.ELECTRON_BUILDER_CACHE ??= path.join(root, '.build-cache');

await buildApp();

await builder.build({
  projectDir: root,
  publish: 'never',
  targets: builder.Platform.WINDOWS.createTarget(['nsis', 'portable'], builder.Arch.x64),
  config: {
    appId: 'io.github.brandongriffith.simplemediacontroller',
    productName: 'Simple Media Controller',
    copyright: 'Copyright (c) 2026 BrandonGriffith. MIT License.',
    directories: { output: 'release' },
    // Only the built app. Packages it needs at run time are added by electron-builder.
    files: ['out/**', 'package.json'],
    electronDist: path.dirname(electron),
    electronVersion,
    asar: true,
    npmRebuild: false,
    // Switches off what the app doesn't use, so the packaged program can't be turned
    // into a general Node.js runner or debugged by someone else on the PC.
    electronFuses: {
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableCookieEncryption: true,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false,
    },
    // Made from build/icon.svg by npm run make-icon. The installer uses it too.
    win: { target: ['nsis', 'portable'], icon: 'build/icon.ico' },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      // The library lives in the user's own folder and is kept when the app is uninstalled.
      deleteAppDataOnUninstall: false,
      artifactName: 'Simple-Media-Controller-Setup-${version}.${ext}',
    },
    portable: { artifactName: 'Simple-Media-Controller-Portable-${version}.${ext}' },
  },
});

console.log('Built the installer and the portable .exe in release/.');
