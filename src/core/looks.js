'use strict';
/** Looks the user saved, kept in the app's user data. Names are unique; everything that comes from outside is checked. */
const { randomUUID } = require('node:crypto');
const { cleanLook } = require('./look.mjs');

const FORMAT = 'FilmSimulationStudio looks';
const MAX_NAME = 60;
const MAX_LOOKS = 1000;

/** @param {{ data: object, changed: () => void }} file JSON store holding { looks: { id, name, look, created }[], unreadable?: any[] } */
function createLooks(file) {
  const { readable, unreadable } = readLists(file.data.looks, file.data.unreadable);
  file.data.looks = readable;
  if (unreadable.length) file.data.unreadable = unreadable;
  else delete file.data.unreadable;
  const { looks } = file.data;
  const find = (id) => {
    const found = looks.find((l) => l.id === id);
    if (!found) throw new Error('This look no longer exists');
    return found;
  };
  const add = (name, look) => {
    if (looks.length >= MAX_LOOKS) throw new Error('Too many looks');
    const entry = { id: randomUUID(), name: freeName(cleanName(name)), look: cleanLook(look), created: Date.now() };
    looks.push(entry);
    return entry;
  };
  /** "Harbour", "Harbour 2", ... so that saving never replaces another look. */
  function freeName(name, except) {
    const taken = new Set(looks.filter((l) => l !== except).map((l) => l.name.toLowerCase()));
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? '' : ` ${n}`;
      const candidate = name.slice(0, MAX_NAME - suffix.length).trimEnd() + suffix;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }
  const seen = new Set();
  for (const entry of looks) {
    if (seen.has(entry.name.toLowerCase())) entry.name = freeName(entry.name, entry);
    seen.add(entry.name.toLowerCase());
  }

  return {
    getLooks: () => structuredClone(looks),
    saveLook(name, look) {
      const entry = add(name, look);
      file.changed();
      return structuredClone(entry);
    },
    renameLook(id, name) {
      const entry = find(id);
      entry.name = freeName(cleanName(name), entry);
      file.changed();
    },
    deleteLook(id) {
      looks.splice(looks.indexOf(find(id)), 1);
      file.changed();
    },
    /** @returns {string} text of a file for importLooks() */
    exportLooks: () => `${JSON.stringify({ format: FORMAT, version: 1, looks: looks.map(({ name, look }) => ({ name, look })) }, null, 2)}\n`,
    /** All or nothing. Looks that are already there under the same name are skipped. @returns {number} how many were added */
    importLooks(text) {
      const data = JSON.parse(text);
      if (data?.format !== FORMAT || !Array.isArray(data.looks) || looks.length + data.looks.length > MAX_LOOKS) throw new Error('Not a file with looks');
      const incoming = data.looks.map((l) => ({ name: cleanName(l?.name), look: cleanLook(l?.look) }));
      const fresh = incoming.filter((l) => !looks.some((own) => own.name === l.name && JSON.stringify(own.look) === JSON.stringify(l.look)));
      for (const { name, look } of fresh) add(name, look);
      if (fresh.length) file.changed();
      return fresh.length;
    },
  };
}

function cleanName(name) {
  const clean = typeof name === 'string' ? name.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, MAX_NAME).trim() : '';
  if (!clean) throw new TypeError('A look needs a name');
  return clean;
}

/** Sets single damaged entries aside instead of refusing to start. */
function readLists(...lists) {
  const readable = [];
  const unreadable = [];
  for (const entry of lists.filter(Array.isArray).flat()) {
    try {
      readable.push({ id: String(entry.id), name: cleanName(entry.name), look: cleanLook(entry.look), created: Number(entry.created) || 0 });
    } catch {
      unreadable.push(entry);
    }
  }
  return { readable, unreadable };
}

module.exports = { createLooks };
