/**
 * Small JSON stores in the user-data folder. Reads are synchronous from memory; writes happen shortly after a
 * change, atomically (temporary file + rename), so a crash leaves either the old or the new state.
 */
import fs from 'node:fs';
import path from 'node:path';
import { cleanEdit, editKey, type LocationEdit } from './location.mjs';
import { createLooks } from './looks.js';
import { wallClockToTime } from './wall-clock.js';
import type { Dest, History, Mark, MarkChange, Marks, Meta, SavedLook, Settings } from '../shared/types.js';
import type { Leftover } from './save-beside.js';
import type { PhotoFile } from './scan.js';
import type { CopiedJob } from './transfer.js';

/** Where a finished copy is. */
export interface CopyRecord {
  dst: string;
  sourceSize: number;
  /** Missing in records of version 0.2.0. */
  sourceMtimeMs?: number;
  size: number;
  /** Minutes by which the dates inside the copy were corrected. */
  shiftMin: number;
  /** The location that was written into it, as editKey(). Missing when it has that of the original. */
  location?: string;
  /** Modification time of the copy. Missing when the file was there before, so that it may not be ours, and up to 0.4.0. */
  mtimeMs?: number;
  /** SHA-256 of the finished copy, with everything that was written into it. Missing like `mtimeMs`. */
  hash?: string;
}
/** A record that turned out to be older than the copy: the app stopped before it could note a replacement. */
export interface CopyRepair { dest: Dest; key: string; name: string; was: CopyRecord; now: CopyRecord }
/** [dest][key][file name on the source] */
export type Copies = Partial<Record<Dest, Record<string, Record<string, CopyRecord>>>>;
/** A picture developed from a photo and saved on this computer. */
export interface DevelopedRecord { path: string; size: number; mtimeMs: number; look: string; /** See PhotoFile. */ writtenLocation?: string | undefined }
/** Name, size and time of a file; the folder does not matter, because a card can be mounted elsewhere. */
type FileIdentity = Pick<PhotoFile, 'name' | 'size' | 'mtimeMs'>;
type VersionRecord = FileIdentity & Pick<PhotoFile, 'writtenLocation'>;

/** Values per source folder and photo. */
type PerRoot<T> = Record<string, Record<string, T>>;
export interface JsonFile<T extends object> {
  data: T;
  /** Notes that `data` changed; it is written a moment later. */
  changed(): void;
  flush(): Promise<void>;
}
/** The files in the order they are opened below. */
type Files = [
  settings: JsonFile<Partial<Settings>>,
  marks: JsonFile<PerRoot<Mark>>,
  history: JsonFile<Partial<Record<Dest, Record<string, string[]>>>>,
  shifts: JsonFile<PerRoot<number>>,
  copies: JsonFile<Copies>,
  metaCache: JsonFile<Record<string, Meta>>,
  looks: JsonFile<{ looks?: SavedLook[]; unreadable?: unknown[] | undefined }>,
  developed: JsonFile<Record<string, DevelopedRecord[]>>,
  versions: JsonFile<Record<string, VersionRecord[]>>,
  leftovers: JsonFile<{ files?: Leftover[] }>,
  locations: JsonFile<PerRoot<LocationEdit>>,
];
export type Store = ReturnType<typeof createStore>;

const WRITE_DELAY_MS = 200;
const MARK_FLAGS: (keyof Mark)[] = ['reject', 'keep', 'raw', 'edit']; // 'edit' is no longer set (until 0.2.0: hand-off to X RAW Studio), but still protects the RAW

type CopyToRecord = Pick<CopiedJob, 'dest' | 'key' | 'name' | 'dst' | 'size' | 'mtimeMs' | 'copySize' | 'copyMtimeMs' | 'copyHash' | 'shiftMin' | 'location'>;

function createStore(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const damaged: Record<string, string> = {};
  const open = (name: string) => jsonFile(path.join(dir, `${name}.json`), (keptAs) => { damaged[name] = keptAs; });
  const files = ['settings', 'marks', 'history', 'shifts', 'copies', 'meta-cache', 'looks', 'developed', 'versions', 'leftovers', 'locations'].map(open) as Files;
  const [settings, marks, history, shifts, copies, metaCache, looks, developed, versions, leftovers, locations] = files;
  refreshTimes(metaCache.data);
  dropFlatFormat(marks);
  dropFlatFormat(shifts);
  dropFlatFormat(locations);

  const versionRecord = (file: FileIdentity, raw: FileIdentity) => listOf(versions.data[identityOf(raw)])
    .find((v) => v?.name === file.name && v.size === file.size && v.mtimeMs === file.mtimeMs);
  const store = {
    ...createLooks(looks),

    damagedFiles: () => ({ ...damaged }),

    getSettings: () => ({ ...settings.data }),
    setSettings(patch: Partial<Settings>) {
      Object.assign(settings.data, patch);
      settings.changed();
      return { ...settings.data };
    },

    getMarks: (root: string): Marks => ({ ...marks.data[root] }),
    /** @param root source folder @param changes  null (or an empty mark) clears */
    setMarks(root: string, changes: MarkChange[]) {
      patchRoot(marks, root, changes.map(({ key, mark }) => [key, cleanMark(mark)]));
    },

    rawWantedCheck() {
      const wanted = Object.values(marks.data).flatMap((ofRoot) => Object.keys(ofRoot).filter((key) => ofRoot[key]!.raw || ofRoot[key]!.edit));
      const keys = new Set(wanted.map(withoutFolder));
      return (key: string) => keys.has(withoutFolder(key));
    },

    /** The file names are those on the source. */
    getHistory: (): History => ({ upload: {}, backup: {}, ...structuredClone(history.data) }),
    addHistory(dest: Dest, key: string, fileNames: string[]) {
      const byKey = (history.data[dest] ??= {});
      byKey[key] = [...new Set([...(byKey[key] || []), ...fileNames])];
      history.changed();
    },

    /**
     * Records a finished copy: in the history, and where it is. A copy with a corrected time differs from its
     * original, so later plans cannot recognise it by its content and look it up here.
     * @param job as passed to onCopied by runPlan()
     */
    addCopy({ dest, key, name, dst, size, mtimeMs, copySize, copyMtimeMs, copyHash, shiftMin = 0, location }: CopyToRecord) {
      store.addHistory(dest, key, [name]);
      const byKey = (copies.data[dest] ??= {});
      (byKey[key] ??= {})[name] = { dst, sourceSize: size, sourceMtimeMs: mtimeMs, size: copySize, shiftMin, ...(location && { location: editKey(location) }), ...(copyMtimeMs !== undefined && { mtimeMs: copyMtimeMs }), ...(copyHash && { hash: copyHash }) };
      copies.changed();
    },
    /** From buildPlan(). A record that changed since then is newer and stays. */
    repairCopy({ dest, key, name, was, now }: CopyRepair) {
      if (JSON.stringify(store.copyOf(dest, key, name)) !== JSON.stringify(was)) return;
      copies.data[dest]![key]![name] = now;
      copies.changed();
    },
    getCopies: () => structuredClone(copies.data),
    /** The live object, not a copy: treat as read-only. */
    copyOf: (dest: Dest, key: string, name: string): CopyRecord | undefined => copies.data[dest]?.[key]?.[name],

    /** What was developed from a photo and saved on this computer. */
    getDeveloped: (key: string) => listOf(developed.data[key]).filter(isDevelopedRecord),
    addDeveloped(key: string, { path: file, size, mtimeMs, look, writtenLocation }: DevelopedRecord) {
      const others = store.getDeveloped(key).filter((d) => d.path !== file);
      developed.data[key] = [...others, { path: file, size, mtimeMs, look, ...(writtenLocation !== undefined && { writtenLocation }) }];
      developed.changed();
    },

    /** Notes that this app put `file` next to the RAW it was developed from. Nothing else makes a file a version of a photo. */
    addVersion(raw: FileIdentity, { name, size, mtimeMs, writtenLocation }: VersionRecord) {
      const id = identityOf(raw);
      versions.data[id] = [...listOf(versions.data[id]).filter((v) => v?.name !== name), { name, size, mtimeMs, ...(writtenLocation !== undefined && { writtenLocation }) }];
      versions.changed();
    },
    isOwnVersion: (file: FileIdentity, raw: FileIdentity) => Boolean(versionRecord(file, raw)),
    /** The location that was written into a picture next to its RAW, see PhotoFile. */
    writtenLocationOf: (file: FileIdentity, raw: FileIdentity) => textOf(versionRecord(file, raw)?.writtenLocation),

    /** Files that are being created on a source; see save-beside.ts. */
    journal: {
      begin(entry: Leftover) {
        leftovers.data.files = [...store.getLeftovers(), entry];
        leftovers.changed();
        return leftovers.flush();
      },
      /** The whole entry counts: two cards can have the same path. */
      end(done: Leftover) {
        leftovers.data.files = store.getLeftovers().filter((entry) => JSON.stringify(entry) !== JSON.stringify(done));
        leftovers.changed();
      },
    },
    /** What `journal` still holds. */
    getLeftovers: (): Leftover[] => listOf(leftovers.data.files).filter(isLeftover),

    /** Minutes by photo key, corrections of the camera clock in one source folder */
    getShifts: (root: string): Record<string, number> => ({ ...shifts.data[root] }),
    /** @param root source folder @param changes  0 or null clears */
    setShifts(root: string, changes: { key: string; minutes: number | null }[]) {
      for (const { minutes } of changes) {
        if (minutes !== null && !Number.isInteger(minutes)) throw new TypeError(`Not a number of minutes: ${minutes}`);
      }
      patchRoot(shifts, root, changes.map(({ key, minutes }) => [key, minutes]));
    },

    /** Changed and removed locations by photo key, in one source folder. */
    getLocations: (root: string): Record<string, LocationEdit> => Object.fromEntries(Object.entries(locations.data[root] ?? {})
      .flatMap(([key, value]) => { const edit = cleanEdit(value); return edit ? [[key, edit]] : []; })),
    /** @param root source folder @param edit null clears */
    setLocations(root: string, keys: string[], edit: LocationEdit | null) {
      store.changeLocations(root, keys.map((key) => ({ key, edit })));
    },
    /** The same with an edit for each photo: all of them or, when one is no location, none. */
    changeLocations(root: string, changes: { key: string; edit: LocationEdit | null }[]) {
      const clean = changes.map(({ key, edit }): [string, LocationEdit | null] => {
        const checked = cleanEdit(edit);
        if (edit && !checked) throw new TypeError('Not a location');
        return [key, checked];
      });
      patchRoot(locations, root, clean);
    },

    /** By photo key. The live object, not a copy: treat as read-only. */
    getMetaCache: () => metaCache.data,
    putMeta(key: string, meta: Meta) {
      metaCache.data[key] = meta;
      metaCache.changed();
    },

    /** Resolves when everything is on disk; rejects when a write failed. Call before quitting. */
    async flush() {
      await Promise.all(files.map((f) => f.flush()));
    },
  };
  return store;
}

/** `time` belongs to the time zone the computer was in when it was cached, so it is derived again on start. */
function refreshTimes(cache: Record<string, Meta>) {
  for (const [key, meta] of Object.entries(cache)) {
    if (meta.wallClock) meta.time = wallClockToTime(meta.wallClock);
    else if (meta.time !== undefined) delete cache[key]; // unknown origin: read the photo again
  }
}

// These stores decide what belongs to a photo and what may be removed, so nothing in them is taken for granted.
const listOf = <T>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);
const textOf = (value: unknown) => (typeof value === 'string' ? value : undefined);
const isDevelopedRecord = (r: DevelopedRecord) => typeof r?.path === 'string' && path.isAbsolute(r.path) && Number.isFinite(r.size) && Number.isFinite(r.mtimeMs);
const isLeftover = (e: Leftover) => typeof e?.path === 'string' && !path.isAbsolute(e.path) && typeof e.root === 'string' && path.isAbsolute(e.root)
  && Number.isFinite(e.size) && Number.isFinite(e.since) && typeof e.original?.name === 'string' && path.basename(e.original.name) === e.original.name && Number.isFinite(e.original.size) && Number.isFinite(e.original.mtimeMs);
const identityOf = ({ name, size, mtimeMs }: FileIdentity) => `${name}|${size}|${Math.round(mtimeMs)}`;

const withoutFolder = (key: string) => /^.*?\|\d+\|-?\d+/.exec(key)?.[0] ?? key;

function dropFlatFormat(file: JsonFile<Record<string, unknown>>) {
  if (!Object.keys(file.data).every((root) => path.isAbsolute(root))) file.data = {};
}

/** Sets the values of one source folder; an empty value clears, and a folder without values disappears. */
function patchRoot<T>(file: JsonFile<PerRoot<T>>, root: string, entries: [key: string, value: T | null][]) {
  const ofRoot = (file.data[root] ??= {});
  for (const [key, value] of entries) {
    if (value) ofRoot[key] = value;
    else delete ofRoot[key];
  }
  if (!Object.keys(ofRoot).length) delete file.data[root];
  file.changed();
}

/** Keeps known flags only. A contradictory mark counts as "keep": when in doubt, do not delete. */
function cleanMark(mark: Mark | null): Mark | null {
  const clean: Mark = Object.fromEntries(MARK_FLAGS.filter((f) => mark?.[f] === true).map((f) => [f, true]));
  if (clean.keep) delete clean.reject;
  return Object.keys(clean).length ? clean : null;
}

function jsonFile<T extends object>(file: string, onDamaged: (keptAs: string) => void): JsonFile<T> {
  let timer: NodeJS.Timeout | null = null;
  let dirty = false;
  let writing: Promise<void> = Promise.resolve();

  const self: JsonFile<T> = {
    data: load(file, onDamaged) as T,
    changed() {
      dirty = true;
      // A failed background write keeps the data dirty: the next change or flush() tries again.
      timer ??= setTimeout(() => self.flush().catch(() => {}), WRITE_DELAY_MS);
    },
    flush() {
      clearTimeout(timer!);
      timer = null;
      // One write at a time, otherwise an older state could overwrite a newer one.
      writing = writing.catch(() => {}).then(async () => {
        if (!dirty) return;
        dirty = false;
        try {
          await writeAtomically(file, JSON.stringify(self.data));
        } catch (err) {
          dirty = true;
          throw err;
        }
      });
      return writing;
    },
  };
  return self;
}

function load(file: string, onDamaged: (keptAs: string) => void): object {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err; // e.g. no permission: starting empty would overwrite good data later
  }
  try {
    const data = JSON.parse(text);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* handled below */ }
  // Damaged file: start empty, but keep the old one for inspection.
  const keptAs = `${file}.corrupt-${Date.now()}`;
  fs.renameSync(file, keptAs);
  onDamaged(keptAs);
  return {};
}

async function writeAtomically(file: string, text: string) {
  const tmp = `${file}.tmp`;
  await fs.promises.writeFile(tmp, text, { flush: true }); // on disk before it replaces the old file
  await fs.promises.rename(tmp, file);
}

export { createStore, jsonFile };
