/**
 * What the camera area keeps on the computer: the user's own looks, copies of all seven custom settings, and what each slot
 * held right before this app wrote to it. One JSON file in the app's user data. Everything that comes from outside is checked,
 * and only known fields are kept, so that a serial number cannot get in.
 */
import { randomUUID } from 'node:crypto';
import type { CameraBackup, CameraLibrary, CameraSlot, CameraSnapshot, OwnLook } from '../shared/types.js';
import { cleanLook, type Look } from './look.mjs';
import { cleanContent, cleanSlots } from './slots.mjs';
import type { JsonFile } from './store.js';

const SCHEMA = 1;
const FORMAT = 'FilmSimulationStudio camera backup';
const MAX_NAME = 60;
const MAX_LOOKS = 1000;
const MAX_BACKUPS = 500;
const SNAPSHOTS_PER_SLOT = 5; // the oldest ones go

export interface CameraLibraryData {
  version?: number;
  looks?: OwnLook[];
  backups?: CameraBackup[];
  snapshots?: CameraSnapshot[];
  /** Damaged entries, whatever they are: set aside instead of refusing to start. */
  unreadable?: unknown[] | undefined;
}
type Kind = 'looks' | 'backups' | 'snapshots';
type Entry = OwnLook | CameraBackup | CameraSnapshot;
interface Origin { model: string; firmware: string }

export type CameraLibraryStore = ReturnType<typeof createCameraLibrary>;

function createCameraLibrary(file: JsonFile<CameraLibraryData>) {
  const isLocked = Number(file.data.version) > SCHEMA;
  const unreadable: unknown[] = [];
  const read = <T>(list: unknown, clean: (entry: T) => T): T[] => (Array.isArray(list) ? list : []).flatMap((entry) => {
    try {
      return [clean(entry)];
    } catch {
      unreadable.push(entry);
      return [];
    }
  });
  const looks = read(file.data.looks, cleanOwnLook);
  const backups = read(file.data.backups, cleanBackup);
  const snapshots = newestPerSlot(read(file.data.snapshots, cleanSnapshot));
  const lists: Record<Kind, Entry[]> = { looks, backups, snapshots };
  const before = Array.isArray(file.data.unreadable) ? file.data.unreadable : [];
  if (!isLocked) file.data = { version: SCHEMA, looks, backups, snapshots, unreadable: before.length + unreadable.length ? [...before, ...unreadable] : undefined };
  /** Deleted in this run of the app, for undo. */
  const deleted = new Map<string, { kind: Kind; index: number; entry: Entry }>();

  const changed = () => {
    if (isLocked) throw new Error('written by a newer version');
    file.changed();
  };
  const find = <T extends { id: string }>(list: T[], id: string) => {
    const found = list.find((entry) => entry.id === id);
    if (!found) throw new Error('This entry no longer exists');
    return found;
  };
  /** "Harbour", "Harbour 2", ... so that nothing is ever replaced. */
  const freeName = (list: { name: string }[], wanted: string, except?: { name: string }) => {
    const taken = new Set(list.filter((entry) => entry !== except).map((entry) => entry.name.toLowerCase()));
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? '' : ` ${n}`;
      const name = wanted.slice(0, MAX_NAME - suffix.length).trimEnd() + suffix;
      if (!taken.has(name.toLowerCase())) return name;
    }
  };
  const addBackup = (name: string, { model, firmware, slots }: Origin & { slots: CameraSlot[] }, created: number) => {
    if (backups.length >= MAX_BACKUPS) throw new Error('Too many backups');
    const backup = cleanBackup({ id: randomUUID(), name: freeName(backups, cleanName(name)), created, model, firmware, slots });
    changed(); // first: throws when nothing can be saved
    backups.push(backup);
    return structuredClone(backup);
  };

  return {
    get: (): CameraLibrary => structuredClone({ looks, backups, snapshots: [...snapshots].reverse(), isLocked }),
    flush: () => file.flush(),

    createLook(name: string, look: Look): OwnLook {
      if (looks.length >= MAX_LOOKS) throw new Error('Too many looks');
      const now = Date.now();
      const entry = { id: randomUUID(), name: freeName(looks, cleanName(name)), look: cleanLook(look), created: now, changed: now };
      changed(); // first: throws when nothing can be saved
      looks.push(entry);
      return structuredClone(entry);
    },
    /** @param patch only what is to be different */
    updateLook(id: string, patch: { name?: string; look?: Look }): OwnLook {
      const entry = find(looks, id);
      const next = { ...(patch.name !== undefined && { name: freeName(looks, cleanName(patch.name), entry) }), ...(patch.look !== undefined && { look: cleanLook(patch.look) }) };
      changed();
      Object.assign(entry, next, { changed: Date.now() });
      return structuredClone(entry);
    },

    addBackup: (name: string, read: Origin & { slots: CameraSlot[] }) => addBackup(name, read, Date.now()),
    renameBackup(id: string, name: string) {
      const entry = find(backups, id);
      const free = freeName(backups, cleanName(name), entry);
      changed();
      entry.name = free;
    },
    /** Text of a file for importBackup() */
    exportBackup(id: string) {
      const { name, created, model, firmware, slots } = find(backups, id);
      return { name, text: `${JSON.stringify({ format: FORMAT, version: SCHEMA, name, created, model, firmware, slots }, null, 2)}\n` };
    },
    importBackup(text: string): CameraBackup {
      const data = JSON.parse(text) as (Partial<CameraBackup> & { format?: unknown; version?: unknown }) | null;
      if (data?.format !== FORMAT || data.version !== SCHEMA) throw new Error('Not a file with a camera backup');
      const { name, created, model, firmware, slots } = data as CameraBackup;
      return addBackup(name, { model, firmware, slots }, Number(created) || Date.now());
    },

    addSnapshot(slot: CameraSlot, { model, firmware }: Origin): string {
      const snapshot = cleanSnapshot({ ...slot, id: randomUUID(), created: Date.now(), model, firmware });
      changed();
      snapshots.push(snapshot);
      snapshots.splice(0, snapshots.length, ...newestPerSlot(snapshots));
      return snapshot.id;
    },

    /** Can be undone with restore() until the app quits. */
    remove(kind: Kind, id: string) {
      const list = lists[kind];
      const index = list.indexOf(find(list, id));
      changed();
      deleted.set(id, { kind, index, entry: list.splice(index, 1)[0]! });
    },
    restore(id: string) {
      const gone = deleted.get(id);
      if (!gone) throw new Error('This entry no longer exists');
      changed();
      deleted.delete(id);
      const { kind, index, entry } = gone;
      if (kind !== 'snapshots') (entry as OwnLook).name = freeName(lists[kind] as OwnLook[], (entry as OwnLook).name);
      lists[kind].splice(index, 0, entry);
    },
  };
}

/** Oldest first, as they were added. */
const newestPerSlot = (list: CameraSnapshot[]) => list.filter((entry, i) => list.slice(i + 1).filter((later) => later.slot === entry.slot).length < SNAPSHOTS_PER_SLOT);

function cleanName(name: unknown) {
  const clean = typeof name === 'string' ? name.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, MAX_NAME).trim() : '';
  if (!clean) throw new TypeError('A name is needed');
  return clean;
}
const cleanId = (id: unknown) => {
  if (typeof id !== 'string' || !id || id.length > 100) throw new TypeError('not an id');
  return id;
};
/** Model and firmware: short plain words, so nothing else fits. */
const cleanWord = (word: unknown) => (typeof word === 'string' && /^[\w .+-]{1,20}$/.test(word) ? word : '');
const cleanTime = (time: unknown) => (Number.isFinite(time) ? time as number : 0);
const cleanOwnLook = (e: OwnLook): OwnLook => ({ id: cleanId(e.id), name: cleanName(e.name), look: cleanLook(e.look), created: cleanTime(e.created), changed: cleanTime(e.changed) });
const cleanBackup = (e: CameraBackup): CameraBackup => ({
  id: cleanId(e.id), name: cleanName(e.name), created: cleanTime(e.created), model: cleanWord(e.model), firmware: cleanWord(e.firmware), slots: cleanSlots(e.slots),
});
function cleanSnapshot(e: CameraSnapshot): CameraSnapshot {
  if (!Number.isInteger(e.slot) || e.slot < 1 || e.slot > 7) throw new TypeError('not a slot');
  return { id: cleanId(e.id), slot: e.slot, ...cleanContent(e), created: cleanTime(e.created), model: cleanWord(e.model), firmware: cleanWord(e.firmware) };
}

export { createCameraLibrary };
