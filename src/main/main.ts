import { access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, protocol, screen, session, shell, type IpcMainInvokeEvent } from 'electron';
import type { ActionResult, CreateResult, LibraryState, PlaylistPlace, Theme } from '../shared/types.ts';
import { Crashes } from './crashes.ts';
import { backUp, openDatabase } from './database.ts';
import { Library } from './library.ts';
import { openWith } from './open-with.ts';
import { Thumbnails } from './thumbnails.ts';
import { findVlc, playPlaylist, shuffled } from './vlc.ts';
import { FolderWatcher } from './watch.ts';
import { readPlace } from './window-place.ts';
import { zoomFor } from './zoom.ts';

/** How often to look for drives that were plugged in or removed. */
const DRIVE_CHECK_MS = 20_000;
const THEMES: readonly Theme[] = ['dark', 'light', 'system'];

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
let closing = false;
let progressTimer: NodeJS.Timeout | null = null;
const crashes = new Crashes();
const thumbnails = new Thumbnails(path.join(dataFolder, 'thumbnails'));
const watcher = new FolderWatcher((folderId) => void scanning(() => library.rescan(folderId)));

function currentTheme(): Theme {
  const saved = library.getSetting('theme') as Theme;
  return THEMES.includes(saved) ? saved : 'dark';
}

function currentState(): LibraryState {
  return {
    folders: library.folders(),
    items: library.items(),
    playlists: library.playlists(),
    history: library.history(),
    unsupported: library.unsupported(),
    unreadable: library.unreadable(),
    settings: {
      hideUnavailable: library.getSetting('hideUnavailable') === 'yes',
      theme: currentTheme(),
      playerPath: library.getSetting('playerPath') || null,
    },
    scanning: scans > 0,
    notice,
  };
}

function announce() {
  // A crashed page can't listen. It asks for everything once it is back.
  if (closing || mainWindow?.webContents.isCrashed()) return;
  mainWindow?.webContents.send('state-changed', currentState());
}

/** A scan reports often. Sending the whole library each time would slow the window down. */
function announceSoon() {
  progressTimer ??= setTimeout(() => {
    progressTimer = null;
    announce();
  }, 500);
}

function watchFolders() {
  if (!closing) watcher.watch(library.folders().filter((folder) => folder.online));
}

/** Runs something that reads folders, and keeps the window up to date. */
async function scanning(work: () => Promise<unknown>): Promise<ActionResult> {
  if (closing) return { ok: true };
  scans += 1;
  announce();
  try {
    await work();
    return { ok: true };
  } catch (error) {
    return failed((error as Error).message);
  } finally {
    scans -= 1;
    if (!closing) watchFolders();
    announce();
  }
}

/** Makes one change, then shows it. */
function change(work: () => void): ActionResult {
  try {
    work();
    announce();
    return { ok: true };
  } catch (error) {
    return failed((error as Error).message);
  }
}

let checkingDrives = false;
async function checkDrives() {
  if (checkingDrives || closing) return;
  checkingDrives = true;
  try {
    const changed = await library.checkDrives();
    // Every time, because this also restarts watching a folder where it had stopped.
    watchFolders();
    if (changed) announce();
  } catch (error) {
    if (!closing) console.error('Checking the drives failed:', (error as Error).message);
  } finally {
    checkingDrives = false;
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

const isId = (value: unknown): value is number => Number.isSafeInteger(value);

// The page only sends item numbers, so it can't open anything outside the library.
async function withCopy(itemId: number, work: (file: string) => unknown): Promise<ActionResult> {
  const file = isId(itemId) ? await library.findCopy(itemId) : null;
  if (!file) return failed('That file can’t be reached right now.');
  try {
    await work(file);
    return { ok: true };
  } catch (error) {
    return failed((error as Error).message);
  }
}

handle('open-item', (itemId: number) =>
  withCopy(itemId, async (file) => {
    const problem = await shell.openPath(file);
    if (problem) throw new Error(`Windows could not open it: ${problem}`);
    library.recordOpened(itemId);
    announce();
  }),
);
handle('open-with', (itemId: number) =>
  withCopy(itemId, async (file) => {
    await openWith(file);
    library.recordOpened(itemId);
    announce();
  }),
);
handle('show-in-folder', (itemId: number) => withCopy(itemId, (file) => shell.showItemInFolder(file)));

handle('play-list', async (itemIds: number[], shuffle: boolean): Promise<ActionResult> => {
  const found: { itemId: number; file: string }[] = [];
  for (const itemId of itemIds.filter(isId)) {
    const file = await library.findCopy(itemId);
    if (file) found.push({ itemId, file });
  }
  const queue = shuffle ? shuffled(found) : found;
  if (queue.length === 0) return failed('None of those files can be reached right now.');
  // Automated checks name a harmless program, so no player opens.
  const chosen = library.getSetting('playerPath');
  if (chosen && !(await access(chosen).then(() => true, () => false))) {
    const name = path.win32.basename(chosen);
    return failed(`The player you chose, ${name}, is no longer on this PC. In Settings, choose another or go back to VLC.`);
  }
  const player = (testData && process.env.SMC_TEST_PLAYER) || chosen || (await findVlc());
  if (!player) return failed('VLC was not found on this PC. You can choose another player in Settings.');
  try {
    await playPlaylist(player, queue.map(({ file }) => file));
  } catch (error) {
    return failed(`The player could not be started: ${(error as NodeJS.ErrnoException).code ?? 'unknown problem'}.`);
  }
  return change(() => library.recordOpened(queue.map(({ itemId }) => itemId)));
});

handle('set-favorite', (itemIds: number[], favorite: boolean) => change(() => library.setFavorite(itemIds, favorite)));

handle('create-playlist', (name: string, itemIds: number[]): CreateResult => {
  let id = 0;
  const result = change(() => (id = library.createPlaylist(name, itemIds)));
  return result.ok ? { ok: true, id } : result;
});
handle('rename-playlist', (id: number, name: string) => change(() => library.renamePlaylist(id, name)));
handle('delete-playlist', (id: number) => change(() => library.deletePlaylist(id)));
handle('add-to-playlist', (id: number, itemIds: number[]) => change(() => library.addToPlaylist(id, itemIds)));
handle('remove-from-playlist', (id: number, entryIds: number[]) => change(() => library.removeFromPlaylist(id, entryIds)));
handle('restore-to-playlist', (id: number, places: PlaylistPlace[]) =>
  change(() => library.restoreToPlaylist(id, places)),
);
handle('reorder-playlist', (id: number, entryIds: number[]) => change(() => library.reorderPlaylist(id, entryIds)));

handle('clear-history', () => change(() => library.clearHistory()));
handle('forget-items', (itemIds: number[]) =>
  change(() => {
    library.forgetItems(itemIds);
    void thumbnails.forget(itemIds);
  }),
);
handle('link-items', (from: number, to: number) =>
  change(() => {
    library.linkItems(from, to);
    void thumbnails.forget([from]);
  }),
);

handle('set-hide-unavailable', (hide: boolean) =>
  change(() => library.setSetting('hideUnavailable', hide === true ? 'yes' : 'no')),
);
handle('set-theme', (theme: Theme) =>
  change(() => {
    if (!THEMES.includes(theme)) throw new Error('That look isn’t available.');
    library.setSetting('theme', theme);
    nativeTheme.themeSource = theme;
  }),
);
// Only the Windows file picker can name a program, so the page can't choose what gets run.
handle('choose-player', async (): Promise<ActionResult> => {
  const choice = await dialog.showOpenDialog(mainWindow!, {
    title: 'Choose the program that plays playlists',
    properties: ['openFile'],
    filters: [{ name: 'Programs', extensions: ['exe'] }],
  });
  const program = choice.filePaths[0];
  if (choice.canceled || !program) return { ok: true };
  return change(() => library.setSetting('playerPath', program));
});
handle('reset-player', () => change(() => library.setSetting('playerPath', '')));
handle('dismiss-notice', () => change(() => (notice = null)));

/** Answers `thumb/<item id>`. Pictures are made the first time they are asked for. */
async function servePicture(name: string): Promise<Response> {
  const id = /^\d+$/.test(name) ? Number(name) : NaN;
  const item = isId(id) ? library.pictureInfo(id) : null;
  const picture = item && (await thumbnails.get(item, await library.findCopy(id)));
  return picture ? net.fetch(pathToFileURL(picture).href) : new Response(null, { status: 404 });
}

/** Serves the built page from disk, so it never travels over the network. */
function servePage() {
  protocol.handle('app', async (request) => {
    const address = decodeURIComponent(new URL(request.url).pathname);
    if (address.startsWith('/thumb/')) return servePicture(address.slice('/thumb/'.length));
    const file = path.join(pageFolder, address);
    const relative = path.relative(pageFolder, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
}

/** Kept as it was before maximizing, so leaving full size goes back to it. */
function savePlace(window: BrowserWindow) {
  try {
    library.setSetting('window', JSON.stringify({ ...window.getNormalBounds(), maximized: window.isMaximized() }));
  } catch (error) {
    console.error('The window’s place could not be saved:', (error as Error).message);
  }
}

async function openWindow() {
  const { maximized, ...place } = readPlace(
    library.getSetting('window'),
    screen.getAllDisplays().map((display) => display.workArea),
  ) ?? { width: 1000, height: 720, maximized: false };
  const window = new BrowserWindow({
    ...place,
    minWidth: 480,
    minHeight: 360,
    title: 'Simple Media Controller',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#15171c' : '#ffffff',
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow = window;
  if (maximized) window.maximize();
  window.on('close', () => savePlace(window));
  mainWindow.on('closed', () => (mainWindow = null));
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => {
    // Reloading the page counts as navigating too.
    if (event.url !== PAGE_URL) event.preventDefault();
  });
  window.webContents.on('before-input-event', (event, input) => {
    const level = zoomFor(input, window.webContents.getZoomLevel());
    if (level === null) return;
    event.preventDefault();
    window.webContents.setZoomLevel(level);
  });
  window.webContents.on('render-process-gone', (_event, { reason }) => void recover(window, reason));
  await loadPage(window);
}

async function loadPage(window: BrowserWindow) {
  const gone = new Promise<boolean>((done) => window.webContents.once('render-process-gone', () => done(true)));
  try {
    await window.loadURL(PAGE_URL);
  } catch (error) {
    // A crash while opening is first reported as a failed load, and a moment later as a crash. Then recover() handles it.
    const crashed = await Promise.race([gone, new Promise<boolean>((done) => setTimeout(done, 1000, false))]);
    if (!crashed && !closing && !window.isDestroyed()) throw error;
  }
}

function couldNotStart(error: Error) {
  console.error('The app could not start:', error.message);
  dialog.showErrorBox('Simple Media Controller could not start', error.message);
  app.exit(1);
}

/** The page runs in a process of its own. The library is safe here, so the page only has to be loaded again. */
async function recover(window: BrowserWindow, reason: string) {
  if (closing || window.isDestroyed() || reason === 'clean-exit') return;
  console.error('The page stopped working:', reason);
  if (!crashes.shouldReload()) {
    const { response } = await dialog.showMessageBox(window, {
      type: 'error',
      title: 'Simple Media Controller',
      message: 'The window keeps crashing.',
      detail: 'Your library itself is safe. You can try again, or close the app and open it later.',
      buttons: ['Try again', 'Close the app'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 1) return app.quit();
    crashes.forget();
  }
  // Not reload(), which does nothing if the page never finished opening.
  if (!closing && !window.isDestroyed()) await loadPage(window).catch(couldNotStart);
}

// Electron's own menu has developer tools in it. Windows copies and pastes without a menu.
Menu.setApplicationMenu(null);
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
      library.onProgress = announceSoon;
      library.onForgotten = (ids) => void thumbnails.forget(ids);
      nativeTheme.themeSource = currentTheme();
      app.on('will-quit', () => {
        closing = true;
        void watcher.close();
        thumbnails.close();
        tryBackUp();
        db.close();
      });
      session.defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
      servePage();
      await openWindow();
      await scanning(() => library.rescan());
      tryBackUp();
      setInterval(() => void checkDrives(), DRIVE_CHECK_MS);
    })
    .catch(couldNotStart);
}
