import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { StateUpdate } from '../shared/state-update.ts';
import type { AppApi } from '../shared/types.ts';

const api: AppApi = {
  getState: () => ipcRenderer.invoke('get-state'),
  addFolder: () => ipcRenderer.invoke('add-folder'),
  removeFolder: (folderId) => ipcRenderer.invoke('remove-folder', folderId),
  // A file made up by the page has no path, so only what was really dropped can be added.
  addDroppedFolders: (files) =>
    ipcRenderer.invoke('add-folders', Array.from(files, (file) => webUtils.getPathForFile(file)).filter(Boolean)),
  openFolder: (folderId) => ipcRenderer.invoke('open-folder', folderId),
  rescan: (folderId) => ipcRenderer.invoke('rescan', folderId),
  openItem: (itemId) => ipcRenderer.invoke('open-item', itemId),
  openWith: (itemId) => ipcRenderer.invoke('open-with', itemId),
  showInFolder: (itemId) => ipcRenderer.invoke('show-in-folder', itemId),
  playList: (itemIds, shuffle) => ipcRenderer.invoke('play-list', itemIds, shuffle),
  setFavorite: (itemIds, favorite) => ipcRenderer.invoke('set-favorite', itemIds, favorite),
  createPlaylist: (name, itemIds) => ipcRenderer.invoke('create-playlist', name, itemIds),
  savePlaylistFile: (playlistId) => ipcRenderer.invoke('save-playlist-file', playlistId),
  dragFiles: (itemIds) => ipcRenderer.invoke('drag-files', itemIds),
  renamePlaylist: (playlistId, name) => ipcRenderer.invoke('rename-playlist', playlistId, name),
  deletePlaylist: (playlistId) => ipcRenderer.invoke('delete-playlist', playlistId),
  addToPlaylist: (playlistId, itemIds) => ipcRenderer.invoke('add-to-playlist', playlistId, itemIds),
  removeFromPlaylist: (playlistId, entryIds) => ipcRenderer.invoke('remove-from-playlist', playlistId, entryIds),
  restoreToPlaylist: (playlistId, places) => ipcRenderer.invoke('restore-to-playlist', playlistId, places),
  reorderPlaylist: (playlistId, entryIds) => ipcRenderer.invoke('reorder-playlist', playlistId, entryIds),
  showOlderHistory: () => ipcRenderer.invoke('show-older-history'),
  importPlaylistFile: () => ipcRenderer.invoke('import-playlist-file'),
  removeFromHistory: (places) => ipcRenderer.invoke('remove-from-history', places),
  clearHistory: () => ipcRenderer.invoke('clear-history'),
  undo: (token) => ipcRenderer.invoke('undo', token),
  forgetItems: (itemIds) => ipcRenderer.invoke('forget-items', itemIds),
  linkItems: (unavailableItemId, availableItemId) => ipcRenderer.invoke('link-items', unavailableItemId, availableItemId),
  setHideUnavailable: (hide) => ipcRenderer.invoke('set-hide-unavailable', hide),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  choosePlayer: () => ipcRenderer.invoke('choose-player'),
  resetPlayer: () => ipcRenderer.invoke('reset-player'),
  dismissNotice: () => ipcRenderer.invoke('dismiss-notice'),
  createProfile: (name) => ipcRenderer.invoke('create-profile', name),
  switchProfile: (profileId) => ipcRenderer.invoke('switch-profile', profileId),
  renameProfile: (profileId, name) => ipcRenderer.invoke('rename-profile', profileId, name),
  deleteProfile: (profileId) => ipcRenderer.invoke('delete-profile', profileId),
  listBackups: () => ipcRenderer.invoke('list-backups'),
  restoreBackup: (date) => ipcRenderer.invoke('restore-backup', date),
  onStateChanged: (listener) => {
    const forward = (_event: unknown, update: StateUpdate) => listener(update);
    ipcRenderer.on('state-changed', forward);
    return () => ipcRenderer.off('state-changed', forward);
  },
};

contextBridge.exposeInMainWorld('media', api);
