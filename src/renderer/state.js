// All view state and the rules for marks, filters and undo. Views subscribe to the events they care about.
const events = new EventTarget();
/** Events: 'photos' (list or order changed), 'view' (filter result changed), 'current', 'marks', 'meta', 'mode', 'shifts' */
export const on = (type, listener) => events.addEventListener(type, (e) => listener(e.detail));
const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, { detail }));

export const state = {
  env: {},
  settings: {},
  source: null, // { root, name, scan }
  photos: [], // newest first
  byId: new Map(),
  view: [], // photos that pass the filter
  current: null,
  selection: new Set(), // photo ids, only for explicit multi-selection in the grid
  marks: new Map(), // photo key -> mark
  meta: new Map(), // photo id -> meta
  history: { upload: {}, backup: {}, edit: {} },
  filter: 'all',
  film: '',
  mode: 'welcome',
};

const undoStack = [];
const redoStack = [];

export const markOf = (photo) => state.marks.get(photo.key) || {};
export const isBackedUp = (photo) => Boolean(state.history.backup?.[photo.key]);
export const isStaged = (photo) => Boolean(state.history.upload?.[photo.key]);

export const FILTERS = {
  all: () => true,
  open: (p) => !markOf(p).reject && !markOf(p).keep,
  rejected: (p) => Boolean(markOf(p).reject),
  raw: (p) => Boolean(markOf(p).raw),
  edit: (p) => Boolean(markOf(p).edit),
  video: (p) => p.video,
  new: (p) => !isBackedUp(p),
};

export const imageUrl = (photo, size) => `ft://img/${size}/${photo.id}?s=${state.source.scan}`;
export const videoUrl = (photo) => `ft://video/${photo.id}?s=${state.source.scan}`;

/** "HIF+RAF", "RAF", "MOV" */
export const typeLabel = (photo) => photo.files.map((f) => f.name.split('.').pop().toUpperCase()).join('+');

/** Width / height as displayed. Falls back to the 3:2 sensor format until metadata or an image tells more. */
export function aspectOf(photo) {
  const meta = state.meta.get(photo.id);
  if (meta?.width && meta?.height) {
    const turned = meta.orientation >= 5; // EXIF 5-8: width and height are swapped
    return turned ? meta.height / meta.width : meta.width / meta.height;
  }
  return photo.portrait ? 2 / 3 : 3 / 2;
}


export function setMode(mode) {
  if (state.mode === mode) return;
  state.mode = mode;
  if (mode === 'loupe' && state.selection.size) {
    state.selection.clear();
    document.dispatchEvent(new Event('selectionchanged'));
  }
  emit('mode', mode);
}

export function setSource(result) {
  state.source = { root: result.root, name: result.name, scan: result.scan, card: result.card };
  state.photos = result.photos;
  state.byId = new Map(result.photos.map((p) => [p.id, p]));
  state.marks = new Map(Object.entries(result.marks || {}));
  state.history = result.history;
  state.meta = new Map();
  state.filter = 'all';
  state.film = '';
  state.selection.clear();
  state.current = state.photos[0] || null;
  undoStack.length = redoStack.length = 0;
  refilter();
  emit('photos');
  emit('current');
}

export function clearSource() {
  state.source = null;
  state.photos = state.view = [];
  state.byId = new Map();
  state.meta = new Map();
  state.current = null;
  state.selection.clear();
  setMode('welcome');
}

function refilter() {
  const passes = FILTERS[state.filter];
  state.view = state.photos.filter((p) => passes(p) && (!state.film || state.meta.get(p.id)?.filmSim === state.film));
}

/** Applies the filter again. When the current photo drops out, its neighbour in the old view takes over. */
function updateView() {
  const before = state.view;
  const oldIndex = before.indexOf(state.current);
  refilter();
  const visible = new Set(state.view);
  for (const id of state.selection) if (!visible.has(state.byId.get(id))) state.selection.delete(id);
  if (!visible.has(state.current)) {
    const next = before.slice(oldIndex + 1).find((p) => visible.has(p)) ||
      before.slice(0, Math.max(oldIndex, 0)).reverse().find((p) => visible.has(p));
    state.current = next || state.view[0] || null;
    emit('view');
    emit('current');
  } else {
    emit('view');
  }
}

export function setFilter(filter, film = state.film) {
  state.filter = filter;
  state.film = film;
  state.selection.clear();
  updateView();
  emit('current');
  emit('marks');
}

/** @param {object | null} photo @param {number} [direction] browsing direction, for preloading */
export function setCurrent(photo, direction = 0) {
  if (!photo || photo === state.current) return;
  state.current = photo;
  emit('current', direction);
}

export function step(delta) {
  const index = state.view.indexOf(state.current);
  const next = Math.max(0, Math.min(state.view.length - 1, index + delta));
  setCurrent(state.view[next], Math.sign(delta));
}

/**
 * Corrects capture times as one undoable step.
 * @param {{ id: number, minutes: number }[]} after total correction per photo, 0 = none
 */
export async function changeShifts(after) {
  if (!after.length) return;
  const before = after.map(({ id }) => ({ id, minutes: state.byId.get(id).shiftMin || 0 }));
  await writeShifts(after);
  undoStack.push({ current: state.current, shifts: true, before, after });
  redoStack.length = 0;
}

async function writeShifts(changes) {
  const idsByMinutes = Map.groupBy(changes, (c) => c.minutes);
  let list = [];
  for (const [minutes, group] of idsByMinutes) list = await window.ft.setTimeShift(group.map((c) => c.id), minutes);
  for (const { id, time, shiftMin } of list) Object.assign(state.byId.get(id) || {}, { time, shiftMin });
  sortPhotos();
  updateView();
  emit('shifts');
}

function writeMarks(changes) {
  for (const { key, mark } of changes) {
    if (mark) state.marks.set(key, mark);
    else state.marks.delete(key);
  }
  window.ft.setMarks(changes);
}

/**
 * Changes the marks of the given photos as one undoable step.
 * @param {object[]} photos
 * @param {(mark: object) => object} change receives a copy of the old mark and returns the new one
 */
export function changeMarks(photos, change) {
  const entry = { current: state.current, before: [], after: [] };
  for (const photo of photos) {
    const old = state.marks.get(photo.key) || null;
    const next = change({ ...old });
    const mark = Object.keys(next).length ? next : null;
    if (JSON.stringify(old) === JSON.stringify(mark)) continue;
    entry.before.push({ key: photo.key, mark: old });
    entry.after.push({ key: photo.key, mark });
  }
  if (!entry.before.length) return;
  undoStack.push(entry);
  redoStack.length = 0;
  writeMarks(entry.after);
  afterMarks();
}

function afterMarks() {
  if (state.filter !== 'all' && state.filter !== 'video' && state.filter !== 'new') updateView();
  emit('marks');
}

async function replay(from, to, side) {
  const entry = from.pop();
  if (!entry) return false;
  to.push(entry);
  if (entry.shifts) {
    try {
      await writeShifts(entry[side]);
    } catch (error) {
      const index = to.indexOf(entry);
      if (index >= 0) from.push(...to.splice(index, 1));
      throw error;
    }
  } else {
    writeMarks(entry[side]);
    afterMarks();
  }
  if (state.view.includes(entry.current)) setCurrent(entry.current);
  return true;
}
export const undo = () => replay(undoStack, redoStack, 'before');
export const redo = () => replay(redoStack, undoStack, 'after');

/** Takes a batch of background metadata. Times may correct the order, which is applied by `resort`. */
export function addMeta(batch) {
  let timesChanged = false;
  for (const { id, meta, time } of batch) {
    const photo = state.byId.get(id);
    if (!photo) continue;
    state.meta.set(id, meta);
    if (time && time !== photo.time) {
      photo.time = time;
      timesChanged = true;
    }
  }
  if (timesChanged) resort();
  else if (state.film) updateView();
  emit('meta', batch);
}

function sortPhotos() {
  const byName = (a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0);
  state.photos = [...state.photos].sort((a, b) => b.time - a.time || byName(a, b));
}

function resort() {
  const current = state.current;
  const wasFirst = current === state.photos[0];
  sortPhotos();
  // Until the photographer has started, "newest first" also means starting at the newest photo.
  const untouched = !undoStack.length && !redoStack.length && !state.selection.size;
  if (wasFirst && state.mode === 'grid' && untouched) state.current = state.photos[0];
  updateView();
  if (state.current !== current) emit('current');
}
