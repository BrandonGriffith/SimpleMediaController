import { rmSync } from 'node:fs';
import { access, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, protocol, screen, session, shell, type IpcMainInvokeEvent } from 'electron';
import type { ActionResult, AddResult, CreateResult, ImportResult, PlayResult, SaveResult, FileList, LibraryItem, LibraryState, PlaylistPlace, ProfileInfo, Theme, UndoResult } from '../shared/types.ts';
import { Crashes } from './crashes.ts';
import { makeUpdate, remember, type FullState, type SentState } from '../shared/state-update.ts';
import { backUp, backupFile, backupsIn, hasBackupOf, openDatabase, restoreBackup, saveCopy } from './database.ts';
import { Library, type DeletedPlaylist, type ForgottenItems, type HistoryLine, type RemovedHistory } from './library.ts';
import { openWith } from './open-with.ts';
import { pathOf } from './address.ts';
import { Profiles } from './profiles.ts';
import { Thumbnails } from './thumbnails.ts';
import { buildPlaylist, findVlc, playlistFileName, playPlaylist, readPlaylist, shuffled } from './vlc.ts';
import { FolderWatcher } from './watch.ts';
import { readPlace } from './window-place.ts';
import { zoomFor } from './zoom.ts';

/** How often to look for drives that were plugged in or removed, and whether today's backup is due. */
const DRIVE_CHECK_MS = Number(process.env.SMC_DATA_DIR && process.env.SMC_TEST_CHECK_MS) || 20_000;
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

/** A profile's library, and what works on it. Each profile has its own, and only one is open at a time. */
interface OpenProfile {
  info: ProfileInfo;
  db: DatabaseSync;
  library: Library;
  thumbnails: Thumbnails;
  watcher: FolderWatcher;
}

let mainWindow: BrowserWindow | null = null;
const profiles = new Profiles(dataFolder, backupFolder);
let profileList: ProfileInfo[] = [];
let open: OpenProfile | null = null;
let notice: string | null = null;
let scans = 0;
let closing = false;
let progressTimer: NodeJS.Timeout | null = null;
const crashes = new Crashes();
const NONE: FileList = { count: 0, paths: [] };

/**
 * The profile a request works on. Each request takes it once, at its start,
 * so switching profiles partway through can never send the rest of it to the other profile.
 */
function current(): OpenProfile {
  if (!open) throw new Error('Please make a profile first.');
  return open;
}

function currentTheme(): Theme {
  const saved = open?.library.getSetting('theme') as Theme;
  return THEMES.includes(saved) ? saved : 'dark';
}

/** The items last read, so a change that touched only a few reads only those again. */
let itemsRead: { profile: OpenProfile; items: LibraryItem[] } | null = null;
function itemsOf(profile: OpenProfile | null, changed?: number[]): LibraryItem[] {
  if (!profile) return [];
  const items =
    changed && itemsRead?.profile === profile ? profile.library.itemsUpdated(itemsRead.items, changed) : profile.library.items();
  itemsRead = { profile, items };
  return items;
}

/** Given item numbers, only those items are read again. Without, everything is. */
function currentState(changed?: number[]): LibraryState {
  const library = open?.library;
  const history = library?.historyPage();
  return {
    profile: open?.info ?? null,
    profiles: profileList,
    folders: library?.folders() ?? [],
    items: itemsOf(open, changed),
    playlists: library?.playlists() ?? [],
    history: history?.entries ?? [],
    olderHistory: history?.older ?? false,
    unsupported: library?.unsupported() ?? NONE,
    unreadable: library?.unreadable() ?? NONE,
    settings: {
      hideUnavailable: library?.getSetting('hideUnavailable') === 'yes',
      theme: currentTheme(),
      playerPath: library?.getSetting('playerPath') || null,
    },
    scanning: scans > 0,
    picturesRound,
    notice,
  };
}

let picturesRound = 0;
/** Items without a picture are tried again, here and in the window. */
function lookForPicturesAgain(profile: OpenProfile) {
  profile.thumbnails.lookAgain();
  picturesRound += 1;
}

/** What the page was last sent. After that, it is only sent what changed. */
let sent: SentState | null = null;

function announce(changed?: number[]) {
  // A crashed page can't listen. It asks for everything once it is back.
  if (closing || !mainWindow || mainWindow.webContents.isCrashed()) return;
  const { update, sent: now } = makeUpdate(sent, currentState(changed));
  sent = now;
  mainWindow.webContents.send('state-changed', update);
}

/** A scan reports often. Sending the whole library each time would slow the window down. */
/** The items changed since the last update, or null if any may have changed. */
let progressed: Set<number> | null = new Set();
function announceSoon(changed?: number[]) {
  if (!changed) progressed = null;
  else for (const id of changed) progressed?.add(id);
  progressTimer ??= setTimeout(() => {
    progressTimer = null;
    const ids = progressed;
    progressed = new Set();
    announce(ids ? [...ids] : undefined);
  }, 500);
}

function watchFolders() {
  if (!closing && open) open.watcher.watch(open.library.folders().filter((folder) => folder.online));
}

/** Runs something that reads folders, and keeps the window up to date. */
async function scanning(profile: OpenProfile, work: () => Promise<unknown>): Promise<ActionResult> {
  if (closing) return { ok: true };
  scans += 1;
  announce();
  try {
    await work();
    return { ok: true };
  } catch (error) {
    // Switching profiles stops the scan. That isn't a problem to show.
    if (open !== profile) return { ok: true };
    return failed((error as Error).message);
  } finally {
    scans -= 1;
    if (!closing) watchFolders();
    announce();
  }
}

/**
 * Makes one change, then shows it. `changed` names the only items it could have added, removed or changed,
 * and is read after the change. Without it, every item is read again.
 */
function change(work: () => void, changed?: () => number[]): ActionResult {
  try {
    work();
    announce(changed?.());
    return { ok: true };
  } catch (error) {
    return failed((error as Error).message);
  }
}

let checkingDrives = false;
async function checkDrives() {
  const profile = open;
  if (checkingDrives || closing || !profile) return;
  checkingDrives = true;
  try {
    const changed = await profile.library.checkDrives();
    // Every time, because this also restarts watching a folder where it had stopped.
    watchFolders();
    if (changed) announce();
  } catch (error) {
    if (!closing && open === profile) console.error('Checking the drives failed:', (error as Error).message);
  } finally {
    checkingDrives = false;
  }
}

/** A failed backup must not stop the app, but the user should know. */
function tryBackUp(profile: OpenProfile) {
  try {
    backUp(profile.db, profiles.backupsOf(profile.info.id));
  } catch (error) {
    backupFailed = { profile, day: new Date().toDateString() };
    notice = `The library could not be backed up: ${(error as Error).message}`;
    announce();
  }
}

/** So a backup that fails is tried once a day, not every few seconds. */
let backupFailed: { profile: OpenProfile; day: string } | null = null;

/** The app may be left open for days, and each day should still get its backup. */
function backUpIfDue() {
  const profile = open;
  if (!profile || closing || scans > 0 || hasBackupOf(profiles.backupsOf(profile.info.id))) return;
  if (backupFailed?.profile === profile && backupFailed.day === new Date().toDateString()) return;
  tryBackUp(profile);
}

function handle<Args extends unknown[], Result>(channel: string, action: (...args: Args) => Result | Promise<Result>) {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('Unknown sender');
    return action(...(args as Args));
  });
}

const failed = (message: string): { ok: false; message: string } => ({ ok: false, message });

handle('get-state', (): FullState => {
  const state = currentState();
  sent = remember(state, (sent?.version ?? 0) + 1);
  return { version: sent.version, state };
});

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
  const profile = current();
  return scanning(profile, () => profile.library.addFolder(chosen));
});

handle('remove-folder', async (folderId: number): Promise<UndoResult> => {
  const profile = current();
  const result = await scanning(profile, () => profile.library.removeFolder(folderId));
  if (!result.ok) return result;
  return offerUndo(() => scanning(profile, () => profile.library.restoreFolder(folderId)), profile);
});

/** Folders dragged onto the window. The paths come from the files dropped, which the page can't make up. */
handle('add-folders', async (paths: string[]): Promise<ActionResult> => {
  const named = Array.isArray(paths) ? paths.filter((each) => typeof each === 'string' && path.win32.isAbsolute(each)) : [];
  const isFolder = (each: string) => stat(each).then((found) => found.isDirectory(), () => false);
  const folders: string[] = [];
  for (const each of named) if (await isFolder(each)) folders.push(each);
  if (folders.length === 0) return failed('Only folders can be added. Drag a folder here from File Explorer.');
  const profile = current();
  const result = await scanning(profile, async () => {
    for (const folder of folders) if (stillOpen(profile)) await profile.library.addFolder(folder);
  });
  const left = (Array.isArray(paths) ? paths.length : 0) - folders.length;
  if (!result.ok || left === 0) return result;
  return failed(`The folders were added. ${left === 1 ? 'One file was' : `${left} files were`} left out: only folders can be added.`);
});
handle('open-folder', async (folderId: number): Promise<ActionResult> => {
  const folder = current().library.folders().find((each) => each.id === folderId);
  if (!folder) return failed('That folder is no longer in the library.');
  if (!folder.online) return failed('That folder can’t be reached right now. Is its drive plugged in?');
  // Automated checks don't open windows.
  if (testData) return { ok: true };
  const problem = await shell.openPath(folder.path);
  return problem ? failed(`Windows could not open it: ${problem}`) : { ok: true };
});
handle('rescan', (folderId?: number) => {
  const profile = current();
  if (folderId !== undefined && !isId(folderId)) return failed('Please try again.');
  lookForPicturesAgain(profile);
  return scanning(profile, () => profile.library.rescan(folderId));
});

const isId = (value: unknown): value is number => Number.isSafeInteger(value);

/**
 * The profile can be switched while files are being looked for, which closes its library.
 * Then what was asked for is dropped quietly, and nothing is written to the other profile.
 */
const stillOpen = (profile: OpenProfile) => open === profile;

// The page only sends item numbers, so it can't open anything outside the library.
async function withCopy(itemId: number, work: (file: string, record: () => void) => unknown): Promise<ActionResult> {
  const profile = current();
  const file = isId(itemId) ? await profile.library.findCopy(itemId) : null;
  if (!stillOpen(profile)) return { ok: true };
  if (!file) return failed('That file can’t be reached right now.');
  const record = () => {
    if (!stillOpen(profile)) return;
    profile.library.recordOpened(itemId);
    announce([itemId]);
  };
  try {
    await work(file, record);
    return { ok: true };
  } catch (error) {
    return failed((error as Error).message);
  }
}

handle('open-item', (itemId: number) =>
  withCopy(itemId, async (file, record) => {
    const problem = await shell.openPath(file);
    if (problem) throw new Error(`Windows could not open it: ${problem}`);
    record();
  }),
);
handle('open-with', (itemId: number) =>
  withCopy(itemId, async (file, record) => {
    await openWith(file);
    record();
  }),
);

handle('show-in-folder', (itemId: number) => withCopy(itemId, (file) => shell.showItemInFolder(file)));

handle('play-list', async (itemIds: number[], shuffle: boolean): Promise<PlayResult> => {
  const profile = current();
  const { library } = profile;
  const ids = Array.isArray(itemIds) ? itemIds.filter(isId) : [];
  const files = await library.findCopies(ids, () => stillOpen(profile));
  const found = ids.flatMap((itemId, at) => (files[at] ? [{ itemId, file: files[at] }] : []));
  if (!stillOpen(profile)) return { ok: true, left: 0 };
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
    const tracks = library.tracksOf(queue.map(({ itemId }) => itemId));
    await playPlaylist(player, queue.map(({ file }, at) => ({ file, ...tracks[at] })));
  } catch (error) {
    return failed(`The player could not be started: ${(error as NodeJS.ErrnoException).code ?? 'unknown problem'}.`);
  }
  const left = ids.length - found.length;
  // The player was started, but the profile was switched meanwhile, so there is nowhere to write it down.
  if (!stillOpen(profile)) return { ok: true, left };
  const played = queue.map(({ itemId }) => itemId);
  const result = change(() => library.recordOpened(played), () => played);
  return result.ok ? { ok: true, left } : result;
});

// Only the items a change names are read again: in a big library, reading them all takes a moment.
const NONE_CHANGED = () => [];
handle('set-favorite', (itemIds: number[], favorite: boolean) =>
  change(() => current().library.setFavorite(itemIds, favorite), () => itemIds),
);

handle('create-playlist', (name: string, itemIds: number[]): CreateResult => {
  let id = 0;
  const result = change(() => (id = current().library.createPlaylist(name, itemIds)), () => itemIds);
  return result.ok ? { ok: true, id } : result;
});
handle('save-playlist-file', async (playlistId: number): Promise<SaveResult> => {
  const profile = current();
  let contents: { name: string; itemIds: number[] };
  try {
    contents = profile.library.playlistContents(playlistId);
  } catch (error) {
    return failed((error as Error).message);
  }
  // Automated checks can't use the Windows save window, so they name a file instead.
  let file = testData ? process.env.SMC_TEST_SAVE_TO : undefined;
  if (!file) {
    const choice = await dialog.showSaveDialog(mainWindow!, {
      title: `Save ${contents.name} as a playlist file`,
      defaultPath: path.join(app.getPath('music'), playlistFileName(contents.name)),
      filters: [{ name: 'Playlist', extensions: ['m3u8'] }],
    });
    if (choice.canceled || !choice.filePath) return { ok: true, saved: null, left: 0 };
    file = choice.filePath;
  }
  const files = await profile.library.findCopies(contents.itemIds, () => stillOpen(profile));
  if (!stillOpen(profile)) return { ok: true, saved: null, left: 0 };
  const tracks = profile.library.tracksOf(contents.itemIds);
  const found = files.flatMap((each, at) => (each === null ? [] : [{ file: each, ...tracks[at] }]));
  if (found.length === 0) return failed('None of the songs or videos in that playlist can be reached right now, so nothing was saved.');
  try {
    await writeFile(file, buildPlaylist(found, true), 'utf8');
  } catch (error) {
    return failed(`The playlist file could not be saved: ${(error as NodeJS.ErrnoException).code ?? 'unknown problem'}.`);
  }
  return { ok: true, saved: found.length, left: files.length - found.length };
});
// A playlist of many thousands of songs is still far smaller than this.
const MAX_PLAYLIST_BYTES = 20 * 1024 * 1024;
handle('import-playlist-file', async (): Promise<ImportResult> => {
  const profile = current();
  // Automated checks can't use the Windows open window, so they name a file instead.
  let file = testData ? process.env.SMC_TEST_IMPORT_FROM : undefined;
  if (!file) {
    const choice = await dialog.showOpenDialog(mainWindow!, {
      title: 'Import a playlist file',
      defaultPath: app.getPath('music'),
      filters: [{ name: 'Playlist', extensions: ['m3u8', 'm3u'] }],
      properties: ['openFile'],
    });
    if (choice.canceled || !choice.filePaths[0]) return { ok: true, id: null, added: 0, missing: 0 };
    file = choice.filePaths[0];
  }
  let paths: string[];
  try {
    const { size } = await stat(file);
    if (size > MAX_PLAYLIST_BYTES) return failed('That file is too big to be a playlist.');
    paths = readPlaylist(await readFile(file), file);
  } catch (error) {
    return failed(`The playlist file could not be read: ${(error as NodeJS.ErrnoException).code ?? 'unknown problem'}.`);
  }
  if (!stillOpen(profile)) return { ok: true, id: null, added: 0, missing: 0 };
  const { library } = profile;
  const itemIds = library.itemsAtPaths(paths).filter((id): id is number => id !== null);
  if (itemIds.length === 0) {
    return failed(paths.length ? 'None of the songs or videos in that playlist are in the library. Add their folders first.' : 'That playlist file is empty.');
  }
  let id = 0;
  const name = path.basename(file, path.extname(file));
  const result = change(() => (id = library.createPlaylist(library.freePlaylistName(name), itemIds)), () => itemIds);
  return result.ok ? { ok: true, id, added: itemIds.length, missing: paths.length - itemIds.length } : result;
});
handle('drag-files', async (itemIds: number[]): Promise<ActionResult> => {
  const profile = current();
  const ids = Array.isArray(itemIds) ? itemIds.filter(isId) : [];
  const copies = await profile.library.findCopies(ids, () => stillOpen(profile));
  const files = copies.filter((each): each is string => each !== null);
  if (!stillOpen(profile) || files.length === 0 || !mainWindow) return { ok: true };
  // Automated checks can't hold a mouse button down, so they are told which files would have gone.
  const log = testData ? process.env.SMC_TEST_DRAG_TO : undefined;
  if (log) {
    await writeFile(log, JSON.stringify(files), 'utf8');
    return { ok: true };
  }
  // The picture under the pointer: the file's own icon, as in File Explorer.
  const icon = await app.getFileIcon(files[0]!).catch(() => null);
  const plain = nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4, 0x99), { width: 16, height: 16 });
  // Windows keeps it until the files are dropped or the drag is given up.
  mainWindow.webContents.startDrag({ file: files[0]!, files, icon: icon && !icon.isEmpty() ? icon : plain });
  return { ok: true };
});
handle('rename-playlist', (id: number, name: string) => change(() => current().library.renamePlaylist(id, name), NONE_CHANGED));
handle('delete-playlist', (id: number) => {
  const { library } = current();
  let saved: DeletedPlaylist | null = null;
  const result = change(() => (saved = library.deletePlaylist(id)), () => saved!.itemIds);
  return result.ok ? offerUndo(() => library.restorePlaylist(saved!)) : result;
});
handle('add-to-playlist', (id: number, itemIds: number[]): AddResult => {
  const { library } = current();
  let added = { entryIds: [] as number[], skipped: 0 };
  const result = change(() => (added = library.addToPlaylist(id, itemIds, true)), () => itemIds);
  if (!result.ok) return result;
  const { entryIds, skipped } = added;
  // Nothing was added, so there is nothing to undo.
  if (entryIds.length === 0) return { ok: true, undo: 0, added: 0, skipped };
  const { undo } = offerUndo(() => library.removeFromPlaylist(id, entryIds)) as { undo: number };
  return { ok: true, undo, added: entryIds.length, skipped };
});
handle('remove-from-playlist', (id: number, entryIds: number[]) => {
  const { library } = current();
  const removing = new Set(Array.isArray(entryIds) ? entryIds : []);
  const entries = library.playlists().find((playlist) => playlist.id === id)?.entries ?? [];
  const itemIds = entries.filter((entry) => removing.has(entry.id)).map((entry) => entry.itemId);
  return change(() => library.removeFromPlaylist(id, entryIds), () => itemIds);
});
handle('restore-to-playlist', (id: number, places: PlaylistPlace[]) =>
  change(() => current().library.restoreToPlaylist(id, places), () => places.map((place) => place.itemId)),
);
handle('reorder-playlist', (id: number, entryIds: number[]) => change(() => current().library.reorderPlaylist(id, entryIds), NONE_CHANGED));

// Older plays bring their items, so everything is read again.
handle('show-older-history', () => change(() => current().library.showOlderHistory()));
handle('remove-from-history', (places: { play: number; at: number }[]) => {
  const { library } = current();
  let removed: RemovedHistory | null = null;
  const result = change(() => (removed = library.removeFromHistory(places)));
  return result.ok ? offerUndo(() => library.putBackHistory(removed!)) : result;
});
handle('clear-history', () => {
  const { library } = current();
  let cleared: HistoryLine[] = [];
  const result = change(() => (cleared = library.clearHistory()));
  return result.ok ? offerUndo(() => library.restoreHistory(cleared)) : result;
});

/**
 * Only the latest can be undone, as only its message is on screen. It belongs to the profile it was done in.
 * An undo may answer an ActionResult, to say it didn't work.
 */
/** Tokens are never used twice, so an old Undo button can't undo something newer. */
let lastToken = 0;
let undoable: { token: number; profile: OpenProfile; undo: () => unknown; dropped?: () => unknown } | null = null;
/** `dropped` runs once it can no longer be undone: another change took its place, or its profile was closed. */
function offerUndo(undo: () => unknown, profile = current(), dropped?: () => unknown): UndoResult {
  const before = undoable;
  undoable = { token: (before?.token ?? lastToken) + 1, profile, undo, ...(dropped && { dropped }) };
  lastToken = undoable.token;
  void before?.dropped?.();
  return { ok: true, undo: undoable.token };
}
async function dropUndo(profile: OpenProfile): Promise<void> {
  if (undoable?.profile !== profile) return;
  const { dropped } = undoable;
  undoable = null;
  await dropped?.();
}
handle('undo', async (token: number): Promise<ActionResult> => {
  if (!undoable || undoable.token !== token || !stillOpen(undoable.profile)) return failed('That can no longer be undone.');
  const { undo } = undoable;
  undoable = null;
  try {
    const result = (await undo()) as ActionResult | undefined;
    if (result?.ok === false) return result;
    announce();
    return { ok: true };
  } catch (error) {
    return failed((error as Error).message);
  }
});
handle('forget-items', (itemIds: number[]) => {
  const profile = current();
  let saved: ForgottenItems | null = null;
  const result = change(() => (saved = profile.library.forgetItems(itemIds)), () => itemIds);
  if (!result.ok) return result;
  const ids = saved!.items.map((row) => row.id as number);
  // The pictures are kept until it can no longer be undone.
  return offerUndo(() => profile.library.restoreForgotten(saved!), profile, () => profile.thumbnails.forget(ids));
});
handle('link-items', (from: number, to: number) =>
  change(() => {
    const { library, thumbnails } = current();
    library.linkItems(from, to);
    void thumbnails.forget([from]);
  }),
);

handle('set-hide-unavailable', (hide: boolean) =>
  change(() => current().library.setSetting('hideUnavailable', hide === true ? 'yes' : 'no'), NONE_CHANGED),
);
handle('set-theme', (theme: Theme) =>
  change(() => {
    if (!THEMES.includes(theme)) throw new Error('That look isn’t available.');
    current().library.setSetting('theme', theme);
    nativeTheme.themeSource = theme;
  }, NONE_CHANGED),
);
// Only the Windows file picker can name a program, so the page can't choose what gets run.
handle('choose-player', async (): Promise<ActionResult> => {
  const { library } = current();
  const choice = await dialog.showOpenDialog(mainWindow!, {
    title: 'Choose the program that plays playlists',
    properties: ['openFile'],
    filters: [{ name: 'Programs', extensions: ['exe'] }],
  });
  const program = choice.filePaths[0];
  if (choice.canceled || !program) return { ok: true };
  return change(() => {
    // The picker may have been open while the profile was switched.
    if (open?.library !== library) throw new Error('The profile was switched, so the player wasn’t changed.');
    library.setSetting('playerPath', program);
  }, NONE_CHANGED);
});
handle('reset-player', () => change(() => current().library.setSetting('playerPath', ''), NONE_CHANGED));
handle('dismiss-notice', () => change(() => (notice = null), NONE_CHANGED));

/** Profiles change one at a time, so two can never be opened at once. */
let profileWork: Promise<unknown> = Promise.resolve();
function changeProfiles(work: () => unknown): Promise<ActionResult> {
  const result = profileWork.then(async (): Promise<ActionResult> => {
    try {
      await work();
      return { ok: true };
    } catch (error) {
      return failed((error as Error).message);
    } finally {
      profileList = profiles.list();
      if (open) open.info = profileList.find((profile) => profile.id === open!.info.id) ?? open.info;
      announce();
    }
  });
  profileWork = result;
  return result;
}

/**
 * Opens the new library before the open one is closed, so a profile that can't be opened leaves the user where they were.
 * After a restore, the scan doesn't back up: today's backup may be the one that was restored, or the one to go back to.
 */
async function openProfile(info: ProfileInfo, backUpAfterScan = true): Promise<void> {
  const folder = profiles.folderOf(info.id);
  const opened = openDatabase(path.join(folder, 'library.db'), profiles.backupsOf(info.id));
  await closeProfile();
  const library = new Library(opened.db);
  const thumbnails = new Thumbnails(path.join(folder, 'thumbnails'));
  const profile: OpenProfile = {
    info,
    db: opened.db,
    library,
    thumbnails,
    watcher: new FolderWatcher((folderId) => void scanning(profile, () => library.rescan(folderId))),
  };
  profile.watcher.onPicture = () => {
    if (open !== profile) return;
    lookForPicturesAgain(profile);
    announce();
  };
  library.onProgress = announceSoon;
  library.onForgotten = (ids) => void thumbnails.forget(ids);
  void thumbnails.keepOnly(library.itemIds());
  open = profile;
  notice = opened.notice;
  profiles.setLast(info.id);
  nativeTheme.themeSource = currentTheme();
  announce();
  void scanning(profile, () => library.rescan()).then(() => backUpAfterScan && open === profile && tryBackUp(profile));
}

/** For when there is nowhere to go back to: the page then asks for a profile and shows why. */
async function openOrExplain(info: ProfileInfo, backUpAfterScan = true): Promise<void> {
  await openProfile(info, backUpAfterScan).catch((error: Error) => {
    notice = `The profile “${info.name}” could not be opened: ${error.message}`;
  });
}

/** Stops everything working on the profile before its library is closed. */
async function closeProfile(backUpFirst = true): Promise<void> {
  const profile = open;
  if (!profile) return;
  open = null;
  notice = null;
  await profile.watcher.close();
  await profile.library.close();
  await dropUndo(profile);
  await profile.thumbnails.close();
  if (backUpFirst) tryBackUp(profile);
  profile.db.close();
}

function profileNamed(id: unknown): ProfileInfo {
  const info = profiles.list().find((profile) => profile.id === id);
  if (!info) throw new Error('That profile no longer exists.');
  return info;
}

handle('create-profile', (name: string) => changeProfiles(async () => openProfile(profiles.create(name))));
handle('switch-profile', (id: number) =>
  changeProfiles(async () => {
    if (open?.info.id !== id) await openProfile(profileNamed(id));
  }),
);
handle('rename-profile', (id: number, name: string) => changeProfiles(() => profiles.rename(id, name)));
handle('delete-profile', (id: number) =>
  changeProfiles(async () => {
    profileNamed(id);
    const wasOpen = open?.info.id === id;
    if (wasOpen) await closeProfile();
    try {
      await profiles.delete(id);
    } finally {
      // Another profile, or the same one if it could not be deleted. With none left, the page asks for a new one.
      const next = wasOpen ? profiles.last() : null;
      if (next) await openOrExplain(next);
    }
  }),
);

handle('list-backups', () => backupsIn(profiles.backupsOf(current().info.id)));
/** Puts a copy in place of the profile's library, then opens it again. */
async function putBack(info: ProfileInfo, copy: string): Promise<void> {
  // Not backed up first: that would replace today's backup, which may be the one asked for.
  await closeProfile(false);
  let dropped: number[] = [];
  try {
    dropped = restoreBackup(path.join(profiles.folderOf(info.id), 'library.db'), copy);
  } finally {
    // The restored library, or the one from before if it could not be restored.
    await openOrExplain(info, false);
  }
  // Pictures of items the copy doesn't have.
  if (open?.info.id === info.id) await open.thumbnails.forget(dropped);
}

/** The library as it was before a backup was restored. It is in the profile's folder, so it goes when the profile does. */
const beforeRestore = (id: number) => path.join(profiles.folderOf(id), 'library before restore.db');

handle('restore-backup', async (date: string): Promise<UndoResult | ActionResult> => {
  let info: ProfileInfo | null = null;
  const result = await changeProfiles(async () => {
    const profile = current();
    info = profile.info;
    const backup = backupFile(profiles.backupsOf(info.id), date);
    saveCopy(profile.db, beforeRestore(info.id));
    await putBack(info, backup);
  });
  const restored = open;
  if (!result.ok || !info || restored?.info.id !== (info as ProfileInfo).id) return result;
  return offerUndo(
    () =>
      changeProfiles(async () => {
        const copy = beforeRestore(restored.info.id);
        await putBack(restored.info, copy);
        if (open?.info.id === restored.info.id) rmSync(copy, { force: true });
      }),
    restored,
  );
});

/** Answers `thumb/<profile id>/<item id>`. Pictures are made the first time they are asked for. */
async function servePicture(name: string): Promise<Response> {
  const asked = /^(\d+)\/(\d+)$/.exec(name);
  const profile = open;
  // Every profile counts its items from 1, so the profile is part of the address.
  if (!asked || !profile || Number(asked[1]) !== profile.info.id) return new Response(null, { status: 404 });
  const id = Number(asked[2]);
  try {
    const item = profile.library.pictureInfo(id);
    const picture = item && (await profile.thumbnails.get(item, await profile.library.findCopy(id)));
    if (picture && open === profile) return net.fetch(pathToFileURL(picture).href);
  } catch {
    // The profile was closed meanwhile.
  }
  return new Response(null, { status: 404 });
}

/** Serves the built page from disk, so it never travels over the network. */
function servePage() {
  protocol.handle('app', async (request) => {
    const address = pathOf(request.url);
    if (address === null) return new Response(null, { status: 400 });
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
    profiles.saveWindowPlace(JSON.stringify({ ...window.getNormalBounds(), maximized: window.isMaximized() }));
  } catch (error) {
    console.error('The window’s place could not be saved:', (error as Error).message);
  }
}

async function openWindow() {
  const { maximized, ...place } = readPlace(
    // Before profiles, the library kept it.
    profiles.windowPlace() ?? open?.library.getSetting('window'),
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
  // The page never embeds other pages, so nothing may be embedded, whatever is asked.
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
  // Not awaited: Electron only becomes ready once this file has finished running.
  app
    .whenReady()
    .then(async () => {
      profiles.prepare(dataFolder);
      profileList = profiles.list();
      const last = profiles.last();
      if (last) {
        // A profile that can't be opened mustn't stop the app: the others can still be used.
        await openOrExplain(last);
      }
      app.on('will-quit', () => {
        closing = true;
        if (!open) return;
        void open.watcher.close();
        void open.thumbnails.close();
        tryBackUp(open);
        open.db.close();
      });
      // The page needs no camera, notifications or the like, so it can't ask for them or find out about them.
      session.defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
      session.defaultSession.setPermissionCheckHandler(() => false);
      servePage();
      await openWindow();
      setInterval(() => {
        void checkDrives();
        backUpIfDue();
      }, DRIVE_CHECK_MS);
    })
    .catch(couldNotStart);
}
