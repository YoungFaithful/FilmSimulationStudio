import fs from 'node:fs/promises';
import path from 'node:path';
import type { DragItem } from '../core/drag.js';
import { editKey, type Location, type LocationEdit } from '../core/location.mjs';
import type { CopyEditor } from '../core/meta.js';
import type { Fsp, Job } from '../core/plan.js';
import type { Photo, SavedFile } from '../core/scan.js';
import { copyVerified } from '../core/transfer.js';
import { editForCopy } from '../core/versions.js';
import type { DragState } from '../shared/types.js';

const MAX_BYTES = 8e9; // all copies together
const SPARE_BYTES = 1e9; // stays free on the disk
const IN_USE_MS = 30 * 60_000; // a browser reads a dropped file while it uploads, which can take a while

export interface DragDeps {
  /** For the copies only; emptied at the start and when quitting. */
  folder: string;
  metaReader: CopyEditor;
  /** Whether the copies are to have no location at all. */
  withoutLocation?: () => boolean;
  /** What the file of the camera says; undefined while unknown. */
  originalLocation?: (photo: Photo) => Location | null | undefined;
  onState: (state: DragState) => void;
  /** Replaces functions of node:fs/promises, for tests. */
  io?: Partial<Fsp>;
}
interface Copy { file: string; size: number; mtimeMs: number; /** When it was dragged last, 0: never. */ usedAt: number }
type Preparation = DragState & { keys: string[]; failed: Set<string> };

/**
 * Temporary copies of the photos that are about to be dragged. The program they are dropped on may do with them what it
 * likes: the Finder, for example, moves files instead of copying them when they stay on the same disk. So it never gets the
 * files on the card. Every copy is compared with its original and gets a corrected capture time and location, like those for an upload.
 */
class DragCopies {
  copies = new Map<string, Copy>();
  current: Preparation | null = null;
  working: Promise<void> = Promise.resolve();
  request = 0;
  nextFolder = 1;
  fsp: Fsp;

  constructor(private deps: DragDeps) {
    this.fsp = { ...fs, ...deps.io };
  }

  #locationOf({ photo, file }: DragItem): LocationEdit | undefined {
    return this.deps.withoutLocation?.() ? { removed: true } : editForCopy(photo, file, this.deps.originalLocation?.(photo));
  }

  /** Changes with everything that leads to another copy. */
  #keyOf(item: DragItem) {
    const { path: from, size, mtimeMs } = item.file;
    return JSON.stringify([from, size, mtimeMs, ...(shiftOf(item) ? [shiftOf(item), item.photo.time] : []), editKey(this.#locationOf(item))]);
  }

  /** Removes what the last run of the app may have left. */
  async reset() {
    this.copies.clear();
    await fs.rm(this.deps.folder, { recursive: true, force: true }).catch(() => {});
  }

  /** Makes the copies that are missing, in the background. Anything prepared before for other photos is given up. @param root of the source */
  prepare(items: DragItem[], root: string): DragState {
    const keys = items.map((item) => this.#keyOf(item));
    const { current } = this;
    if (current && !isOver(current) && current.keys.join() === keys.join()) return toState(current);
    const own: Preparation = {
      request: ++this.request, total: items.length, done: keys.filter((key) => this.copies.has(key)).length, missing: 0, problem: null, keys, failed: new Set(),
    };
    this.current = own;
    this.working = this.working.then(() => this.#work(own, items, root)).catch(() => {
      own.problem = 'folder'; // the page would wait for the copies forever
      if (this.current === own) this.deps.onState(toState(own));
    });
    return toState(own);
  }

  /** The copies for a drag that begins now, or null while they are not ready. */
  async take(items: DragItem[]): Promise<{ files: string[]; missing: number } | null> {
    const files: Copy[] = [];
    let missing = 0;
    for (const key of items.map((item) => this.#keyOf(item))) {
      const copy = await this.#find(key);
      if (copy) files.push(copy);
      else if (this.current?.failed.has(key)) missing += 1;
      else return null;
    }
    for (const copy of files) copy.usedAt = Date.now();
    return { files: files.map((copy) => copy.file), missing };
  }

  /** Lets go of the source. */
  async stop() {
    this.current = null;
    await this.working;
  }

  async dispose() {
    await this.stop();
    await this.reset();
  }

  async #work(own: Preparation, items: DragItem[], root: string) {
    const isCurrent = () => this.current === own;
    const report = () => { if (isCurrent()) this.deps.onState(toState(own)); };
    if (!isCurrent()) return;
    const wanted: DragItem[] = [];
    for (const item of items) if (!(await this.#find(this.#keyOf(item)))) wanted.push(item);
    own.done = items.length - wanted.length;
    if (wanted.length && !(await this.#makeRoom(wanted, own.keys))) own.problem = 'space';
    report();
    const waiting = own.problem ? [] : wanted;
    for (let item = waiting.shift(); item; item = waiting.shift()) {
      if (!isCurrent()) return;
      // The photo is live: its time or location can be corrected while it is copied. Key and job describe the same moment.
      const key = this.#keyOf(item);
      const isOutdated = () => this.#keyOf(item!) !== key;
      const folder = path.join(this.deps.folder, String(this.nextFolder++));
      const job = toJob(item, folder, this.#locationOf(item));
      try {
        const stopIfOutdated = () => { if (!isCurrent() || isOutdated()) throw new Error('no longer wanted'); };
        await copyVerified(job, { fsp: this.fsp, root, today: '', shiftDates: this.deps.metaReader.shiftDates, writeLocation: this.deps.metaReader.writeLocation }, stopIfOutdated);
        const { size, mtimeMs } = await this.fsp.lstat(job.dst);
        stopIfOutdated();
        this.copies.set(key, { file: job.dst, size, mtimeMs, usedAt: 0 });
        own.done += 1;
      } catch (error) {
        await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
        if (isOutdated()) waiting.unshift(item); // again, with the new time or location
        else if ((error as NodeJS.ErrnoException).code === 'ENOSPC') own.problem = 'space';
        else {
          own.failed.add(key);
          own.missing += 1;
        }
      }
      report();
      if (own.problem) return;
    }
  }

  /** The copy, if it is still what was made. A program can have moved or changed it. */
  async #find(key: string) {
    const copy = this.copies.get(key);
    if (!copy) return null;
    const st = await fs.lstat(copy.file).catch(() => null);
    if (st?.isFile() && st.size === copy.size && st.mtimeMs === copy.mtimeMs) return copy;
    this.copies.delete(key); // the file, if any, belongs to whoever changed it until the app quits
    return null;
  }

  /** Removes older copies as far as necessary. @returns false when that is not enough */
  async #makeRoom(wanted: DragItem[], keep: string[]) {
    // ExifTool writes a second copy of a file while it corrects the time or the location.
    const extra = Math.max(0, ...wanted.filter((item) => shiftOf(item) || this.#locationOf(item)).map(({ file }) => file.size));
    const needed = wanted.reduce((sum, { file }) => sum + file.size, extra);
    await this.fsp.mkdir(this.deps.folder, { recursive: true });
    const isEnough = async () => {
      const used = [...this.copies.values()].reduce((sum, copy) => sum + copy.size, 0);
      const { bavail, bsize } = await this.fsp.statfs(this.deps.folder);
      return used + needed <= MAX_BYTES && bavail * bsize - needed >= SPARE_BYTES;
    };
    const old = [...this.copies].filter(([key, copy]) => !keep.includes(key) && Date.now() - copy.usedAt > IN_USE_MS).sort(([, a], [, b]) => a.usedAt - b.usedAt);
    while (!(await isEnough())) {
      const next = old.shift();
      if (!next) return false;
      this.copies.delete(next[0]);
      await fs.rm(path.dirname(next[1].file), { recursive: true, force: true }).catch(() => {});
    }
    return true;
  }
}

const isOver = ({ total, done, missing, problem }: DragState) => Boolean(problem) || done + missing >= total;
const toState = ({ request, total, done, missing, problem }: DragState): DragState => ({ request, total, done, missing, problem });

/** A picture that was saved on this computer got its corrected time then. */
const shiftOf = ({ photo, file }: DragItem) => (photo.saved?.includes(file as SavedFile) ? 0 : photo.shiftMin);

function toJob(item: DragItem, folder: string, location: LocationEdit | undefined): Job {
  const { photo, file } = item;
  const shiftMin = shiftOf(item);
  return {
    dest: 'upload', key: photo.key, src: file.path, name: file.name, dst: path.join(folder, file.name), size: file.size, mtimeMs: file.mtimeMs, kind: file.kind,
    ...(shiftMin && { shiftMin, correctedTime: photo.time }), ...(location && { location }),
  };
}

export { DragCopies, MAX_BYTES, SPARE_BYTES };
