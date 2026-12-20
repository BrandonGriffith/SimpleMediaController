import { contextBridge, ipcRenderer } from 'electron';
import type { AppApi, LibraryState } from '../shared/types.ts';

const api: AppApi = {
  getState: () => ipcRenderer.invoke('get-state'),
  addFolder: () => ipcRenderer.invoke('add-folder'),
  removeFolder: (folderId) => ipcRenderer.invoke('remove-folder', folderId),
  rescan: () => ipcRenderer.invoke('rescan'),
  setFavorite: (itemId, favorite) => ipcRenderer.invoke('set-favorite', itemId, favorite),
  setHideUnavailable: (hide) => ipcRenderer.invoke('set-hide-unavailable', hide),
  openItem: (itemId) => ipcRenderer.invoke('open-item', itemId),
  playInVlc: (itemIds) => ipcRenderer.invoke('play-in-vlc', itemIds),
  onStateChanged: (listener) => {
    const forward = (_event: unknown, state: LibraryState) => listener(state);
    ipcRenderer.on('state-changed', forward);
    return () => ipcRenderer.off('state-changed', forward);
  },
};

contextBridge.exposeInMainWorld('media', api);
