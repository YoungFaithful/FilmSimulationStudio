'use strict';
/**
 * Small JSON stores in the user-data folder. Reads are synchronous from memory; writes happen shortly after a
 * change, atomically (temporary file + rename), so a crash leaves either the old or the new state.
 */
const fs = require('node:fs');
const path = require('node:path');
const { wallClockToTime } = require('./wall-clock');

const WRITE_DELAY_MS = 200;
const MARK_FLAGS = ['reject', 'keep', 'raw', 'edit'];

function createStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const damaged = {};
  const open = (name) => jsonFile(path.join(dir, `${name}.json`), (keptAs) => { damaged[name] = keptAs; });
  const settings = open('settings');
  const marks = open('marks');
  const history = open('history');
  const shifts = open('shifts');
  const copies = open('copies');
  const metaCache = open('meta-cache');
  refreshTimes(metaCache.data);
  dropFlatFormat(marks);
  dropFlatFormat(shifts);

  const store = {
    damagedFiles: () => ({ ...damaged }),

    getSettings: () => ({ ...settings.data }),
    setSettings(patch) {
      Object.assign(settings.data, patch);
      settings.changed();
      return { ...settings.data };
    },

    getMarks: (root) => ({ ...marks.data[root] }),
    /** @param {string} root source folder @param {{ key: string, mark: object | null }[]} changes  null (or an empty mark) clears */
    setMarks(root, changes) {
      const ofRoot = (marks.data[root] ??= {});
      for (const { key, mark } of changes) {
        const clean = cleanMark(mark);
        if (clean) ofRoot[key] = clean;
        else delete ofRoot[key];
      }
      if (!Object.keys(ofRoot).length) delete marks.data[root];
      marks.changed();
    },

    rawWantedCheck() {
      const wanted = Object.values(marks.data).flatMap((ofRoot) => Object.keys(ofRoot).filter((key) => ofRoot[key].raw || ofRoot[key].edit));
      const keys = new Set(wanted.map(withoutFolder));
      return (key) => keys.has(withoutFolder(key));
    },

    /** { upload: { [key]: [fileName] }, backup: {...}, edit: {...} } with the file names as on the source */
    getHistory: () => ({ upload: {}, backup: {}, edit: {}, ...structuredClone(history.data) }),
    addHistory(dest, key, fileNames) {
      const byKey = (history.data[dest] ??= {});
      byKey[key] = [...new Set([...(byKey[key] || []), ...fileNames])];
      history.changed();
    },

    /**
     * Records a finished copy: in the history, and where it is. A copy with a corrected time differs from its
     * original, so later plans cannot recognise it by its content and look it up here.
     * @param {object} job as passed to onCopied by runPlan()
     */
    addCopy({ dest, key, name, dst, size, copySize, shiftMin = 0 }) {
      store.addHistory(dest, key, [name]);
      const byKey = (copies.data[dest] ??= {});
      (byKey[key] ??= {})[name] = { dst, sourceSize: size, size: copySize, shiftMin };
      copies.changed();
    },
    /** { [dest]: { [key]: { [file name on the source]: { dst, sourceSize, size, shiftMin } } } } */
    getCopies: () => structuredClone(copies.data),

    /** { [key]: minutes }, corrections of the camera clock in one source folder */
    getShifts: (root) => ({ ...shifts.data[root] }),
    /** @param {string} root source folder @param {{ key: string, minutes: number | null }[]} changes  0 or null clears */
    setShifts(root, changes) {
      for (const { minutes } of changes) {
        if (minutes !== null && !Number.isInteger(minutes)) throw new TypeError(`Not a number of minutes: ${minutes}`);
      }
      const ofRoot = (shifts.data[root] ??= {});
      for (const { key, minutes } of changes) {
        if (minutes) ofRoot[key] = minutes;
        else delete ofRoot[key];
      }
      if (!Object.keys(ofRoot).length) delete shifts.data[root];
      shifts.changed();
    },

    /** { [key]: Meta }. The live object, not a copy: treat as read-only. */
    getMetaCache: () => metaCache.data,
    putMeta(key, meta) {
      metaCache.data[key] = meta;
      metaCache.changed();
    },

    /** Resolves when everything is on disk; rejects when a write failed. Call before quitting. */
    async flush() {
      await Promise.all([settings, marks, history, copies, shifts, metaCache].map((f) => f.flush()));
    },
  };
  return store;
}

/** `time` belongs to the time zone the computer was in when it was cached, so it is derived again on start. */
function refreshTimes(cache) {
  for (const [key, meta] of Object.entries(cache)) {
    if (meta.wallClock) meta.time = wallClockToTime(meta.wallClock);
    else if (meta.time !== undefined) delete cache[key]; // unknown origin: read the photo again
  }
}

const withoutFolder = (key) => /^.*?\|\d+\|-?\d+/.exec(key)?.[0] ?? key;

function dropFlatFormat(file) {
  if (!Object.keys(file.data).every((root) => path.isAbsolute(root))) file.data = {};
}

/** Keeps known flags only. A contradictory mark counts as "keep": when in doubt, do not delete. */
function cleanMark(mark) {
  const clean = Object.fromEntries(MARK_FLAGS.filter((f) => mark?.[f] === true).map((f) => [f, true]));
  if (clean.keep) delete clean.reject;
  return Object.keys(clean).length ? clean : null;
}

function jsonFile(file, onDamaged) {
  let timer = null;
  let dirty = false;
  let writing = Promise.resolve();

  const self = {
    data: load(file, onDamaged),
    changed() {
      dirty = true;
      // A failed background write keeps the data dirty: the next change or flush() tries again.
      timer ??= setTimeout(() => self.flush().catch(() => {}), WRITE_DELAY_MS);
    },
    flush() {
      clearTimeout(timer);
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

function load(file, onDamaged) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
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

async function writeAtomically(file, text) {
  const tmp = `${file}.tmp`;
  const handle = await fs.promises.open(tmp, 'w');
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.promises.rename(tmp, file);
}

module.exports = { createStore };
