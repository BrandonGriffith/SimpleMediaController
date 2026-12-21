import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import path from 'node:path';
import type { ProfileInfo } from '../shared/types.ts';

const LONGEST_NAME = 60;
/** The name of the profile that a library from before profiles is moved into. */
export const FIRST_NAME = 'My library';
/** The library itself, its journal, and damaged copies that were set aside. */
const OLD_LIBRARY = /^library( damaged [^\\/]+)?\.db(-journal)?$/;
/** Profiles used to be in folders named by their number. */
const ID = /^\d+$/;
/** Names starting with a dot are the app's own. A profile's folder never starts with one. */
const DELETING = /^\.deleting (\d+)$/;
const OLD_DELETING = /^(\d+)\.deleting$/;
/** Characters Windows doesn't allow in a folder name. */
const NOT_ALLOWED = /[<>:"/\\|?*\u0000-\u001f]/g;
/** Names Windows keeps for devices, even with an extension after them. */
const DEVICE = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i;

/** What is shared by all profiles: only which one was used last, and where the window was. */
interface Index {
  last: number | null;
  /** Numbers are never used twice, so a new profile can't pick up anything a deleted one left behind. */
  nextId: number;
  /** As the window saves it. */
  window: string | null;
}

interface Found extends ProfileInfo {
  folder: string;
}

/** The folder name for a profile's name: the name itself, with what Windows doesn't allow replaced. */
export function folderNameFor(name: string): string {
  let folder = name.replace(NOT_ALLOWED, '_').replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');
  if (DEVICE.test(folder)) folder = `${folder}_`;
  return folder || 'Profile';
}

/**
 * Each profile is a folder of its own, named after it, with its library, pictures and settings in it.
 * Nothing is shared and nothing is kept anywhere else, so deleting a profile is deleting its folder.
 */
export class Profiles {
  private readonly root: string;
  private readonly indexFile: string;
  private readonly order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  constructor(dataFolder: string) {
    this.root = path.join(dataFolder, 'profiles');
    this.indexFile = path.join(dataFolder, 'profiles.json');
  }

  folderOf(id: number): string {
    return this.find(id).folder;
  }

  /**
   * Run once when the app starts, before any profile is open: finishes deleting, moves a library from before profiles
   * into one, and gives each folder its profile's name, such as one from when folders were named by number.
   */
  prepare(oldDataFolder: string): void {
    mkdirSync(this.root, { recursive: true });
    for (const name of readdirSync(this.root)) {
      if (DELETING.test(name) || OLD_DELETING.test(name)) this.erase(path.join(this.root, name));
    }
    if (this.list().length === 0) this.moveOldLibrary(oldDataFolder);
    for (const profile of this.found()) {
      const wanted = this.freeFolder(profile.name, profile.folder);
      if (wanted === profile.folder) continue;
      try {
        // The number goes in first: once the folder has the name, it is the only place the number is kept.
        this.writeJson(path.join(profile.folder, 'profile.json'), { id: profile.id, name: profile.name });
        renameSync(profile.folder, wanted);
      } catch (error) {
        // Tried again next time. The profile works as it is.
        console.error(`The folder of the profile “${profile.name}” could not be renamed:`, (error as Error).message);
      }
    }
  }

  list(): ProfileInfo[] {
    return this.found().map(({ id, name }) => ({ id, name }));
  }

  /** The profile to open: the one used last, if it is still there. */
  last(): ProfileInfo | null {
    const profiles = this.list();
    const { last } = this.readIndex();
    return profiles.find((profile) => profile.id === last) ?? profiles[0] ?? null;
  }

  setLast(id: number): void {
    this.writeIndex({ ...this.readIndex(), last: id });
  }

  windowPlace(): string | null {
    return this.readIndex().window;
  }

  saveWindowPlace(place: string): void {
    this.writeIndex({ ...this.readIndex(), window: place });
  }

  create(name: unknown): ProfileInfo {
    const checked = this.checkName(name);
    const id = this.freeId();
    const folder = this.freeFolder(checked);
    // Not recursive: it fails rather than use a folder that is already there.
    mkdirSync(folder);
    // Written last. A folder without it is a profile that was never finished, and is ignored.
    this.writeJson(path.join(folder, 'profile.json'), { id, name: checked });
    this.writeIndex({ ...this.readIndex(), nextId: id + 1 });
    return { id, name: checked };
  }

  /**
   * Renames the profile and its folder. A folder can't be renamed while its profile is open, so `release` is called
   * first to close it, and only when the folder's name changes.
   */
  async rename(id: unknown, name: unknown, release?: () => Promise<void>): Promise<void> {
    const profile = this.find(id);
    const checked = this.checkName(name, profile.id);
    const folder = this.freeFolder(checked, profile.folder);
    this.writeJson(path.join(profile.folder, 'profile.json'), { id: profile.id, name: checked });
    if (folder === profile.folder) return;
    await release?.();
    // If the folder can't be renamed now, the profile still has its new name, and its folder is renamed next start.
    await this.move(profile.folder, folder).catch((error: Error) => console.error('A profile folder could not be renamed:', error.message));
  }

  /**
   * Deletes everything the profile had: its library, pictures and settings. It must not be open.
   * The folder is renamed first, so a profile that was half deleted is never shown, and is finished next time.
   */
  async delete(id: unknown): Promise<void> {
    const profile = this.find(id);
    const deleting = path.join(this.root, `.deleting ${profile.id}`);
    try {
      await this.move(profile.folder, deleting);
    } catch (error) {
      throw new Error(`The profile could not be deleted: ${(error as NodeJS.ErrnoException).code}. Please try again.`);
    }
    const index = this.readIndex();
    if (index.last === profile.id) this.writeIndex({ ...index, last: null });
    this.erase(deleting);
  }

  /** Windows refuses for a moment if another program, such as an antivirus, is reading a file in it. */
  private async move(from: string, to: string): Promise<void> {
    for (let tries = 0; ; tries++) {
      try {
        renameSync(from, to);
        return;
      } catch (error) {
        if (tries >= 10) throw error;
        await pause(200);
      }
    }
  }

  private erase(folder: string): void {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  /** Every finished profile, with its folder. */
  private found(): Found[] {
    if (!existsSync(this.root)) return [];
    const profiles: Found[] = [];
    const seen = new Set<number>();
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || OLD_DELETING.test(entry.name)) continue;
      const folder = path.join(this.root, entry.name);
      const about = this.readJson(path.join(folder, 'profile.json')) as { id?: unknown; name?: unknown } | null;
      // Without a name, the profile was never finished being made. Folders named by number have no number inside.
      if (typeof about?.name !== 'string') continue;
      const id = Number.isSafeInteger(about.id) ? (about.id as number) : ID.test(entry.name) ? Number(entry.name) : null;
      if (id === null || seen.has(id)) continue;
      seen.add(id);
      profiles.push({ id, name: about.name, folder });
    }
    return profiles.sort((a, b) => this.order.compare(a.name, b.name) || a.id - b.id);
  }

  private find(id: unknown): Found {
    const profile = this.found().find((each) => each.id === id);
    if (!profile) throw new Error('That profile no longer exists.');
    return profile;
  }

  private checkName(name: unknown, renaming?: number): string {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) throw new Error('Please type a name for the profile.');
    if (trimmed.length > LONGEST_NAME) throw new Error(`That name is too long. Please use ${LONGEST_NAME} characters or fewer.`);
    const taken = this.found().some((profile) => profile.id !== renaming && this.order.compare(profile.name, trimmed) === 0);
    if (taken) throw new Error('There is already a profile with that name.');
    return trimmed;
  }

  /**
   * A folder named after the profile that no other folder has, ignoring case as Windows does. Two names can come to the
   * same folder name once characters Windows doesn't allow are replaced, so a number is added then.
   */
  private freeFolder(name: string, own?: string): string {
    const taken = new Set(
      readdirSync(this.root)
        .filter((each) => path.join(this.root, each) !== own)
        .map((each) => each.toLowerCase()),
    );
    const base = folderNameFor(name);
    let folder = base;
    for (let count = 2; taken.has(folder.toLowerCase()); count++) folder = `${base} (${count})`;
    return path.join(this.root, folder);
  }

  /** Higher than any number used before, even one in a folder that is still being deleted. */
  private freeId(): number {
    const used = this.found().map((profile) => profile.id);
    for (const name of existsSync(this.root) ? readdirSync(this.root) : []) {
      const number = DELETING.exec(name)?.[1] ?? OLD_DELETING.exec(name)?.[1] ?? (ID.test(name) ? name : undefined);
      if (number) used.push(Number(number));
    }
    return Math.max(this.readIndex().nextId, ...used.map((id) => id + 1));
  }

  /**
   * The library from before profiles becomes the first profile, pictures included.
   * Each file is moved, never copied, so nothing of it stays outside the profile. Safe to run again if it stopped halfway.
   */
  private moveOldLibrary(oldDataFolder: string): void {
    const libraryFiles = existsSync(oldDataFolder) ? readdirSync(oldDataFolder).filter((name) => OLD_LIBRARY.test(name)) : [];
    const pictures = path.join(oldDataFolder, 'thumbnails');
    if (libraryFiles.length === 0 && !existsSync(pictures)) return;

    // A folder from a move that stopped halfway is used again.
    const unfinished = readdirSync(this.root).find((name) => ID.test(name) || name === folderNameFor(FIRST_NAME));
    const id = unfinished && ID.test(unfinished) ? Number(unfinished) : this.freeId();
    const folder = path.join(this.root, unfinished ?? folderNameFor(FIRST_NAME));
    mkdirSync(folder, { recursive: true });
    const move = (from: string, to: string) => {
      if (!existsSync(to)) renameSync(from, to);
    };
    if (existsSync(pictures)) move(pictures, path.join(folder, 'thumbnails'));
    for (const name of libraryFiles) move(path.join(oldDataFolder, name), path.join(folder, name));
    this.writeJson(path.join(folder, 'profile.json'), { id, name: FIRST_NAME });
    this.writeIndex({ ...this.readIndex(), last: id, nextId: id + 1 });
  }

  private readIndex(): Index {
    const saved = this.readJson(this.indexFile) as Partial<Index> | null;
    return {
      last: Number.isSafeInteger(saved?.last) ? saved!.last! : null,
      nextId: Number.isSafeInteger(saved?.nextId) && saved!.nextId! > 0 ? saved!.nextId! : 1,
      window: typeof saved?.window === 'string' ? saved.window : null,
    };
  }

  private writeIndex(index: Index): void {
    this.writeJson(this.indexFile, index);
  }

  private readJson(file: string): unknown {
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }

  /** Written next to it and then swapped in, so a crash never leaves half a file. */
  private writeJson(file: string, value: unknown): void {
    const partial = `${file}.partial`;
    writeFileSync(partial, JSON.stringify(value));
    renameSync(partial, file);
  }
}
