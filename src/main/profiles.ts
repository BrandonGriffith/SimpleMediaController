import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import path from 'node:path';
import type { ProfileInfo } from '../shared/types.ts';

const LONGEST_NAME = 60;
/** The name of the profile that a library from before profiles is moved into. */
export const FIRST_NAME = 'My library';
/** The library itself, its journal, and damaged copies that were set aside. */
const OLD_LIBRARY = /^library( damaged [^\\/]+)?\.db(-journal)?$/;
const OLD_BACKUP = /^library \d{4}-\d{2}-\d{2}\.db$/;
const ID = /^\d+$/;
const DELETING = /^(\d+)\.deleting$/;

/** What is shared by all profiles: only which one was used last, and where the window was. */
interface Index {
  last: number | null;
  /** Numbers are never used twice, so a new profile can't pick up anything a deleted one left behind. */
  nextId: number;
  /** As the window saves it. */
  window: string | null;
}

/**
 * Each profile is a folder of its own, with its library, pictures and settings, and a backup folder of its own.
 * Nothing is shared, so deleting a profile is deleting those two folders.
 */
export class Profiles {
  private readonly root: string;
  private readonly indexFile: string;
  private readonly order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  constructor(
    dataFolder: string,
    private readonly backupFolder: string,
  ) {
    this.root = path.join(dataFolder, 'profiles');
    this.indexFile = path.join(dataFolder, 'profiles.json');
  }

  folderOf(id: number): string {
    return path.join(this.root, String(id));
  }

  backupsOf(id: number): string {
    return path.join(this.backupFolder, String(id));
  }

  /** Run once when the app starts: finishes deleting, and moves a library from before profiles into one. */
  prepare(oldDataFolder: string): void {
    mkdirSync(this.root, { recursive: true });
    for (const name of readdirSync(this.root)) {
      const deleting = DELETING.exec(name);
      if (deleting) this.erase(Number(deleting[1]));
    }
    if (this.list().length === 0) this.moveOldLibrary(oldDataFolder);
  }

  list(): ProfileInfo[] {
    if (!existsSync(this.root)) return [];
    const profiles: ProfileInfo[] = [];
    for (const name of readdirSync(this.root)) {
      if (!ID.test(name)) continue;
      const about = this.readJson(path.join(this.root, name, 'profile.json')) as { name?: unknown } | null;
      // Without it, the profile was never finished being made.
      if (typeof about?.name === 'string') profiles.push({ id: Number(name), name: about.name });
    }
    return profiles.sort((a, b) => this.order.compare(a.name, b.name) || a.id - b.id);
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
    const folder = this.folderOf(id);
    // Not recursive: it fails rather than use a folder that is already there.
    mkdirSync(folder);
    // Written last. A folder without it is a profile that was never finished, and is ignored.
    this.writeJson(path.join(folder, 'profile.json'), { name: checked });
    this.writeIndex({ ...this.readIndex(), nextId: id + 1 });
    return { id, name: checked };
  }

  rename(id: unknown, name: unknown): void {
    const profile = this.find(id);
    const checked = this.checkName(name, profile.id);
    this.writeJson(path.join(this.folderOf(profile.id), 'profile.json'), { name: checked });
  }

  /**
   * Deletes everything the profile had: its library, pictures, settings and backups. It must not be open.
   * The folder is renamed first, so a profile that was half deleted is never shown, and is finished next time.
   */
  async delete(id: unknown): Promise<void> {
    const profile = this.find(id);
    const deleting = path.join(this.root, `${profile.id}.deleting`);
    // Windows refuses for a moment if another program, such as an antivirus, is reading a file in it.
    for (let tries = 0; ; tries++) {
      try {
        renameSync(this.folderOf(profile.id), deleting);
        break;
      } catch (error) {
        if (tries >= 10) throw new Error(`The profile could not be deleted: ${(error as NodeJS.ErrnoException).code}. Please try again.`);
        await pause(200);
      }
    }
    const index = this.readIndex();
    if (index.last === profile.id) this.writeIndex({ ...index, last: null });
    this.erase(profile.id);
  }

  private erase(id: number): void {
    // Backups first: the folder named .deleting is what says the backups are to go too.
    rmSync(this.backupsOf(id), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    rmSync(path.join(this.root, `${id}.deleting`), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  private find(id: unknown): ProfileInfo {
    const profile = this.list().find((each) => each.id === id);
    if (!profile) throw new Error('That profile no longer exists.');
    return profile;
  }

  private checkName(name: unknown, renaming?: number): string {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) throw new Error('Please type a name for the profile.');
    if (trimmed.length > LONGEST_NAME) throw new Error(`That name is too long. Please use ${LONGEST_NAME} characters or fewer.`);
    const taken = this.list().some((profile) => profile.id !== renaming && this.order.compare(profile.name, trimmed) === 0);
    if (taken) throw new Error('There is already a profile with that name.');
    return trimmed;
  }

  /** Higher than any number seen anywhere, even in a backup folder whose profile is gone. */
  private freeId(): number {
    const numbers = (folder: string, pattern: RegExp) =>
      existsSync(folder) ? readdirSync(folder).map((name) => pattern.exec(name)?.[1]).filter(Boolean).map(Number) : [];
    const used = [...numbers(this.root, /^(\d+)(\.deleting)?$/), ...numbers(this.backupFolder, /^(\d+)$/)];
    return Math.max(this.readIndex().nextId, ...used.map((id) => id + 1));
  }

  /**
   * The library from before profiles becomes the first profile, backups and pictures included.
   * Each file is moved, never copied, so nothing of it stays outside the profile. Safe to run again if it stopped halfway.
   */
  private moveOldLibrary(oldDataFolder: string): void {
    const libraryFiles = existsSync(oldDataFolder) ? readdirSync(oldDataFolder).filter((name) => OLD_LIBRARY.test(name)) : [];
    const backups = existsSync(this.backupFolder) ? readdirSync(this.backupFolder).filter((name) => OLD_BACKUP.test(name)) : [];
    const pictures = path.join(oldDataFolder, 'thumbnails');
    if (libraryFiles.length === 0 && backups.length === 0 && !existsSync(pictures)) return;

    // A folder from a move that stopped halfway is used again.
    const unfinished = readdirSync(this.root).filter((name) => ID.test(name)).map(Number).sort((a, b) => a - b)[0];
    const id = unfinished ?? this.freeId();
    const folder = this.folderOf(id);
    mkdirSync(folder, { recursive: true });
    const move = (from: string, to: string) => {
      if (!existsSync(to)) renameSync(from, to);
    };
    if (backups.length > 0) mkdirSync(this.backupsOf(id), { recursive: true });
    for (const name of backups) move(path.join(this.backupFolder, name), path.join(this.backupsOf(id), name));
    if (existsSync(pictures)) move(pictures, path.join(folder, 'thumbnails'));
    for (const name of libraryFiles) move(path.join(oldDataFolder, name), path.join(folder, name));
    this.writeJson(path.join(folder, 'profile.json'), { name: FIRST_NAME });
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
