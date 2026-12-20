import type { FullState, StateUpdate } from './state-update.ts';

export type MediaKind = 'music' | 'video';

/** available: can be opened now. offline: its folder or drive can't be reached. gone: deleted, or its folder was removed. */
export type Availability = 'available' | 'offline' | 'gone';

export interface LibraryItem {
  id: number;
  kind: MediaKind;
  title: string;
  artist: string | null;
  album: string | null;
  /** The artist of the whole album. Null when the tags don't say. */
  albumArtist: string | null;
  track: number | null;
  disc: number | null;
  /** Seconds. */
  duration: number | null;
  fileName: string;
  size: number;
  favorite: boolean;
  availability: Availability;
  /** Milliseconds since 1970, as are all times here. */
  addedAt: number;
  /** The folders its files are in, one per line, starting with the name of the folder that was added. */
  folders: string;
}

export interface LibraryFolder {
  id: number;
  path: string;
  online: boolean;
}

/** The same item can be in a playlist more than once, so each place has its own number. */
export interface PlaylistEntry {
  id: number;
  itemId: number;
}

/** A position in a playlist, counted from 0. */
export interface PlaylistPlace {
  itemId: number;
  at: number;
}

export interface Playlist {
  id: number;
  name: string;
  entries: PlaylistEntry[];
}

/** One file that was opened, or a list that was played. */
export interface HistoryEntry {
  id: number;
  /** In the order they were played. */
  itemIds: number[];
  openedAt: number;
}

/** Files in the folders that the app doesn't list. */
export interface FileList {
  count: number;
  /** Full paths, but only the first ones if there are very many. */
  paths: string[];
}

export type Theme = 'dark' | 'light' | 'system';

/** Each profile has a library of its own. Nothing is shared between them. */
export interface ProfileInfo {
  id: number;
  name: string;
}

export interface Settings {
  hideUnavailable: boolean;
  theme: Theme;
  /** The program playlists go to. Null means VLC, found automatically. */
  playerPath: string | null;
}

export interface LibraryState {
  /** The profile on screen. Null when there is none, and one has to be made. */
  profile: ProfileInfo | null;
  /** All of them, by name. */
  profiles: ProfileInfo[];
  folders: LibraryFolder[];
  /**
   * Everything in the library, plus every item that a favorite, playlist or history entry refers to.
   * Items whose availability is 'gone' belong only in those lists, not in the main library views.
   */
  items: LibraryItem[];
  playlists: Playlist[];
  /** Newest first. */
  history: HistoryEntry[];
  /** There are older plays than those in history. */
  olderHistory: boolean;
  /** Media of a kind the app doesn't list. */
  unsupported: FileList;
  /** Files and folders that Windows didn't let the app read. */
  unreadable: FileList;
  settings: Settings;
  scanning: boolean;
  /** Goes up whenever items without a picture may have one now, such as a cover put in their folder. */
  picturesRound: number;
  /** Something the user should know, such as a restored backup. */
  notice: string | null;
}

export interface BackupInfo {
  /** The day it is from, as YYYY-MM-DD. */
  date: string;
  savedAt: number;
}

/** Undo takes the number, while the message that offers it is on screen. */
export type UndoResult = { ok: true; undo: number } | { ok: false; message: string };

export type ActionResult = { ok: true } | { ok: false; message: string };
export type CreateResult = { ok: true; id: number } | { ok: false; message: string };
/** saved is null when the user changed their mind. left counts songs or videos that couldn't be reached. */
/** left counts songs or videos that couldn't be reached, and were left out. */
export type PlayResult = { ok: true; left: number } | { ok: false; message: string };
/** undo is 0 when nothing was added. skipped counts items that were already in the playlist. */
export type AddResult = { ok: true; undo: number; added: number; skipped: number } | { ok: false; message: string };
/** id is null when the user changed their mind. missing counts lines that aren't in the library. */
export type ImportResult = { ok: true; id: number | null; added: number; missing: number } | { ok: false; message: string };
export type SaveResult = { ok: true; saved: number | null; left: number } | { ok: false; message: string };

/**
 * What the page can ask the app to do. Every change is followed by a new state through onStateChanged.
 * Pictures are at `thumb/<profile id>/<item id>?v=<item size>`, relative to the page. Items without one answer 404.
 */
export interface AppApi {
  /** Everything. After it, onStateChanged sends only what changed: see state-update.ts. */
  getState(): Promise<FullState>;
  onStateChanged(listener: (update: StateUpdate) => void): () => void;

  /** Shows the Windows folder picker. Cancelling it is not an error. */
  addFolder(): Promise<ActionResult>;
  removeFolder(folderId: number): Promise<UndoResult>;
  /** Folders dragged onto the window from File Explorer. */
  addDroppedFolders(files: File[]): Promise<ActionResult>;
  openFolder(folderId: number): Promise<ActionResult>;
  /** One folder, or all of them. */
  rescan(folderId?: number): Promise<ActionResult>;

  openItem(itemId: number): Promise<ActionResult>;
  /** Shows the Windows "Open with" window. */
  openWith(itemId: number): Promise<ActionResult>;
  showInFolder(itemId: number): Promise<ActionResult>;
  /** Sends the items to the player in this order, or shuffled, leaving out any that can't be reached. */
  playList(itemIds: number[], shuffle: boolean): Promise<PlayResult>;

  setFavorite(itemIds: number[], favorite: boolean): Promise<ActionResult>;

  createPlaylist(name: string, itemIds: number[]): Promise<CreateResult>;
  /** Writes the playlist to an .m3u8 file the user chooses, for other players. */
  savePlaylistFile(playlistId: number): Promise<SaveResult>;
  /** Starts dragging the files of these items out of the window, to a player or a folder. */
  dragFiles(itemIds: number[]): Promise<ActionResult>;
  renamePlaylist(playlistId: number, name: string): Promise<ActionResult>;
  deletePlaylist(playlistId: number): Promise<UndoResult>;
  /** Makes a playlist from an .m3u or .m3u8 file the user chooses, of the songs and videos in the library. */
  importPlaylistFile(): Promise<ImportResult>;
  /** Items already in the playlist are left out. */
  addToPlaylist(playlistId: number, itemIds: number[]): Promise<AddResult>;
  removeFromPlaylist(playlistId: number, entryIds: number[]): Promise<ActionResult>;
  /** Undoes a removal. Each place is where the item was in the list before anything was removed. */
  restoreToPlaylist(playlistId: number, places: PlaylistPlace[]): Promise<ActionResult>;
  /** Takes every entry of the playlist, in the new order. */
  reorderPlaylist(playlistId: number, entryIds: number[]): Promise<ActionResult>;

  showOlderHistory(): Promise<ActionResult>;
  /** Each line is named by its play and its place in that play. */
  removeFromHistory(places: { play: number; at: number }[]): Promise<UndoResult>;
  clearHistory(): Promise<UndoResult>;
  /** Undoes the last deleted playlist or cleared history. */
  undo(token: number): Promise<ActionResult>;

  /** Permanently forgets items that are gone, including their favorites, playlist places and history. */
  forgetItems(itemIds: number[]): Promise<UndoResult>;
  /** "This is the same as...": gives everything remembered about an unavailable item to one that is available. */
  linkItems(unavailableItemId: number, availableItemId: number): Promise<ActionResult>;

  setHideUnavailable(hide: boolean): Promise<ActionResult>;
  setTheme(theme: Theme): Promise<ActionResult>;
  /** Shows a file picker for the program that plays playlists. */
  choosePlayer(): Promise<ActionResult>;
  /** Goes back to finding VLC automatically. */
  resetPlayer(): Promise<ActionResult>;
  dismissNotice(): Promise<ActionResult>;

  /** Makes a profile and opens it. */
  createProfile(name: string): Promise<ActionResult>;
  switchProfile(profileId: number): Promise<ActionResult>;
  renameProfile(profileId: number, name: string): Promise<ActionResult>;
  /** Permanently deletes the profile's library, settings, pictures and backups. The media files are not touched. */
  deleteProfile(profileId: number): Promise<ActionResult>;
  /** The open profile's backups, newest first. */
  listBackups(): Promise<BackupInfo[]>;
  /** Replaces the open profile's library with its backup from that day. */
  /** Can be undone, unless the profile could not be opened again afterwards. */
  restoreBackup(date: string): Promise<UndoResult | ActionResult>;
}
