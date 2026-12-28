/** Looks the user saved, kept in the app's user data. Names are unique; everything that comes from outside is checked. */
import { randomUUID } from 'node:crypto';
import type { SavedLook } from '../shared/types.js';
import { cleanLook, type Look } from './look.mjs';

const FORMAT = 'FilmSimulationStudio looks';
const MAX_NAME = 60;
const MAX_LOOKS = 1000;

/** The JSON store with the looks. `unreadable` holds damaged entries, whatever they are. */
export interface LooksFile {
  data: { looks?: SavedLook[]; unreadable?: unknown[] | undefined };
  changed(): void;
}

function createLooks(file: LooksFile) {
  const looks: SavedLook[] = [];
  const unreadable: unknown[] = []; // single damaged entries are set aside instead of refusing to start
  for (const entry of [file.data.looks, file.data.unreadable].filter(Array.isArray).flat() as SavedLook[]) {
    try {
      looks.push({ id: String(entry.id), name: cleanName(entry.name), look: cleanLook(entry.look), created: Number(entry.created) || 0 });
    } catch {
      unreadable.push(entry);
    }
  }
  Object.assign(file.data, { looks, unreadable: unreadable.length ? unreadable : undefined });
  const find = (id: string) => {
    const found = looks.find((l) => l.id === id);
    if (!found) throw new Error('This look no longer exists');
    return found;
  };
  const add = (name: string, look: Look) => {
    if (looks.length >= MAX_LOOKS) throw new Error('Too many looks');
    const entry = { id: randomUUID(), name: freeName(cleanName(name)), look: cleanLook(look), created: Date.now() };
    looks.push(entry);
    return entry;
  };
  const isTaken = (name: string, among: SavedLook[]) => among.some((l) => l.name.toLowerCase() === name.toLowerCase());
  /** "Harbour", "Harbour 2", ... so that saving never replaces another look. */
  function freeName(name: string, except?: SavedLook) {
    const others = looks.filter((l) => l !== except);
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? '' : ` ${n}`;
      const candidate = name.slice(0, MAX_NAME - suffix.length).trimEnd() + suffix;
      if (!isTaken(candidate, others)) return candidate;
    }
  }
  for (const [i, entry] of looks.entries()) if (isTaken(entry.name, looks.slice(0, i))) entry.name = freeName(entry.name, entry);

  return {
    getLooks: () => structuredClone(looks),
    saveLook(name: string, look: Look) {
      const entry = add(name, look);
      file.changed();
      return structuredClone(entry);
    },
    renameLook(id: string, name: string) {
      const entry = find(id);
      entry.name = freeName(cleanName(name), entry);
      file.changed();
    },
    /** Name and values together, or neither. */
    updateLook(id: string, name: string, look: Look) {
      const entry = find(id);
      Object.assign(entry, { name: freeName(cleanName(name), entry), look: cleanLook(look) });
      file.changed();
      return structuredClone(entry);
    },
    deleteLook(id: string) {
      looks.splice(looks.indexOf(find(id)), 1);
      file.changed();
    },
    /** Text of a file for importLooks() */
    exportLooks: () => `${JSON.stringify({ format: FORMAT, version: 1, looks: looks.map(({ name, look }) => ({ name, look })) }, null, 2)}\n`,
    /** All or nothing. Looks that are already there under the same name are skipped. @returns how many were added */
    importLooks(text: string) {
      const data = JSON.parse(text) as { format?: unknown; looks?: unknown } | null;
      if (data?.format !== FORMAT || !Array.isArray(data.looks) || looks.length + data.looks.length > MAX_LOOKS) throw new Error('Not a file with looks');
      const incoming = (data.looks as (Partial<SavedLook> | null)[]).map((l) => ({ name: cleanName(l?.name), look: cleanLook(l?.look) }));
      const fresh = incoming.filter((l) => !looks.some((own) => own.name === l.name && JSON.stringify(own.look) === JSON.stringify(l.look)));
      for (const { name, look } of fresh) add(name, look);
      if (fresh.length) file.changed();
      return fresh.length;
    },
  };
}

function cleanName(name: unknown) {
  const clean = typeof name === 'string' ? name.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, MAX_NAME).trim() : '';
  if (!clean) throw new TypeError('A look needs a name');
  return clean;
}

export { createLooks };
