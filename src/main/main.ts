import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { app, BrowserWindow, dialog, ipcMain, net, protocol, session, shell, type IpcMainInvokeEvent } from 'electron';
import type { ActionResult, LibraryState } from '../shared/types.ts';
import { backUp, openDatabase } from './database.ts';
import { Library } from './library.ts';
import { findVlc, playInVlc } from './vlc.ts';

const PAGE_URL = 'app://library/index.html';
const pageFolder = path.join(import.meta.dirname, '../page');
// Tests set SMC_DATA_DIR, which keeps both the library and its backups away from the real ones.
const testData = process.env.SMC_DATA_DIR;
const dataFolder = testData ?? path.join(os.homedir(), 'SimpleMediaController Data');
const backupFolder = testData
  ? path.join(testData, 'backups')
  : path.join(app.getPath('documents'), 'SimpleMediaController backups');
app.setPath('userData', path.join(dataFolder, 'window'));

let mainWindow: BrowserWindow | null = null;
let db: DatabaseSync;
let library: Library;
let notice: string | null = null;
let scans = 0;

function currentState(): LibraryState {
  return {
    folders: library.folders(),
    items: library.items(),
    hideUnavailable: library.getSetting('hideUnavailable') === 'yes',
    scanning: scans > 0,
    notice,
  };
}

function announce() {
  mainWindow?.webContents.send('state-changed', currentState());
}

/** Runs something that reads folders, and keeps the window up to date. */
async function scanning(work: () => Promise<unknown>): Promise<ActionResult> {
  scans += 1;
  announce();
  try {
    await work();
    return { ok: true };
  } catch (error) {
    return failed((error as Error).message);
  } finally {
    scans -= 1;
    announce();
  }
}

/** A failed backup must not stop the app, but the user should know. */
function tryBackUp() {
  try {
    backUp(db, backupFolder);
  } catch (error) {
    notice = `The library could not be backed up: ${(error as Error).message}`;
    announce();
  }
}

function handle<Args extends unknown[], Result>(channel: string, action: (...args: Args) => Result | Promise<Result>) {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('Unknown sender');
    return action(...(args as Args));
  });
}

const failed = (message: string): ActionResult => ({ ok: false, message });

handle('get-state', currentState);

handle('add-folder', async (): Promise<ActionResult> => {
  // Automated checks can't use the Windows folder picker, so they name a folder instead.
  let folder = process.env.SMC_TEST_FOLDER;
  if (!folder) {
    const choice = await dialog.showOpenDialog(mainWindow!, {
      title: 'Choose a folder with music or videos',
      properties: ['openDirectory'],
    });
    folder = choice.filePaths[0];
    if (choice.canceled || !folder) return { ok: true };
  }
  const chosen = folder;
  return scanning(() => library.addFolder(chosen));
});

handle('remove-folder', (folderId: number) => scanning(() => library.removeFolder(folderId)));
handle('rescan', () => scanning(() => library.rescan()));

handle('set-favorite', (itemId: number, favorite: boolean): ActionResult => {
  library.setFavorite(itemId, favorite);
  announce();
  return { ok: true };
});

handle('set-hide-unavailable', (hide: boolean): ActionResult => {
  library.setSetting('hideUnavailable', hide ? 'yes' : 'no');
  announce();
  return { ok: true };
});

// The page only sends item numbers, so it can't open anything outside the library.
handle('open-item', async (itemId: number): Promise<ActionResult> => {
  const file = await library.findCopy(itemId);
  if (!file) return failed('That file can’t be reached right now.');
  const problem = await shell.openPath(file);
  if (problem) return failed(`Windows could not open it: ${problem}`);
  library.recordOpened(itemId);
  return { ok: true };
});

handle('play-in-vlc', async (itemIds: number[]): Promise<ActionResult> => {
  const files: string[] = [];
  for (const itemId of itemIds) {
    const file = await library.findCopy(itemId);
    if (file) files.push(file);
  }
  if (files.length === 0) return failed('None of those files can be reached right now.');
  const vlc = await findVlc();
  if (!vlc) return failed('VLC was not found on this PC.');
  try {
    await playInVlc(vlc, files);
    return { ok: true };
  } catch (error) {
    return failed(`VLC could not be started: ${(error as Error).message}`);
  }
});

/** Serves the built page from disk, so it never travels over the network. */
function servePage() {
  protocol.handle('app', (request) => {
    const file = path.join(pageFolder, decodeURIComponent(new URL(request.url).pathname));
    const relative = path.relative(pageFolder, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
}

async function openWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 720,
    minWidth: 480,
    minHeight: 360,
    title: 'Simple Media Controller',
    backgroundColor: '#15171c',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.on('closed', () => (mainWindow = null));
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  await mainWindow.loadURL(PAGE_URL);
}

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);

if (!app.requestSingleInstanceLock()) {
  console.log('The app is already open.');
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  // Not awaited: Electron only becomes ready once this file has finished running.
  app
    .whenReady()
    .then(async () => {
      const opened = openDatabase(path.join(dataFolder, 'library.db'), backupFolder);
      db = opened.db;
      notice = opened.notice;
      library = new Library(db);
      app.on('will-quit', () => {
        tryBackUp();
        db.close();
      });
      session.defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
      servePage();
      await openWindow();
      await scanning(() => library.rescan());
      tryBackUp();
    })
    .catch((error: Error) => {
      console.error('The app could not start:', error.message);
      dialog.showErrorBox('Simple Media Controller could not start', error.message);
      app.exit(1);
    });
}
