export type MediaKind = 'music' | 'video';

/** available: can be opened now. offline: its folder or drive can't be reached. gone: deleted, or its folder was removed. */
export type Availability = 'available' | 'offline' | 'gone';

export interface LibraryItem {
  id: number;
  kind: MediaKind;
  title: string;
  artist: string | null;
  album: string | null;
  fileName: string;
  size: number;
  favorite: boolean;
  availability: Availability;
}

export interface LibraryFolder {
  id: number;
  path: string;
  online: boolean;
}

export interface LibraryState {
  folders: LibraryFolder[];
  /** Everything in the library, plus favorites that are gone. */
  items: LibraryItem[];
  hideUnavailable: boolean;
  scanning: boolean;
  /** Something the user should know, such as a restored backup. */
  notice: string | null;
}

export type ActionResult = { ok: true } | { ok: false; message: string };

export interface AppApi {
  getState(): Promise<LibraryState>;
  addFolder(): Promise<ActionResult>;
  removeFolder(folderId: number): Promise<ActionResult>;
  rescan(): Promise<ActionResult>;
  setFavorite(itemId: number, favorite: boolean): Promise<ActionResult>;
  setHideUnavailable(hide: boolean): Promise<ActionResult>;
  openItem(itemId: number): Promise<ActionResult>;
  playInVlc(itemIds: number[]): Promise<ActionResult>;
  onStateChanged(listener: (state: LibraryState) => void): () => void;
}
