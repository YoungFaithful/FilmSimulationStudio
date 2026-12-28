// All view state and the rules for marks, filters and undo. Views subscribe to the events they care about.
const events = new EventTarget();
/** Events: 'photos' (list or order changed), 'view' (filter result changed), 'current', 'marks', 'meta', 'mode', 'shifts', 'selection', 'versions' (a photo was developed), 'settings' */
export const on = (type, listener) => events.addEventListener(type, (e) => listener(e.detail));
export const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, { detail }));

export const state = {
  env: {},
  settings: {},
  source: null, // result of ft.scan()
  photos: [], // newest first
  byId: new Map(),
  view: [], // photos that pass the filter
  current: null,
  selection: new Set(), // ids of the ticked photos, always part of `view`; the same in the grid, the single photo and the lab
  menuPhotos: null, // what an open context menu is about, when that is not the selection
  marks: new Map(), // photo key -> mark
  meta: new Map(), // photo id -> meta
  history: { upload: {}, backup: {} },
  filter: 'all',
  film: '',
  mode: 'welcome',
};

let anchor = null; // where a range selection starts
let base = new Set(); // what was selected besides that range
const undoStack = [];
const redoStack = [];

export const markOf = (photo) => state.marks.get(photo.key) || {};
/** Also every picture developed since then. */
export const isBackedUp = (photo) => {
  const copied = state.history.backup[photo.key];
  return Boolean(copied) && photo.versions.every((v) => v.place !== 'original' || copied.includes(v.name));
};
export const isStaged = (photo) => Boolean(state.history.upload[photo.key]);

/** Whether the user wants this step of the work shown: 'cull' | 'develop' | 'share' | 'backup'. All until asked. */
export const hasStep = (name) => state.settings.flow?.[name] !== false;
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

export const FILTERS = {
  all: () => true,
  open: (p) => !markOf(p).reject && !markOf(p).keep,
  rejected: (p) => markOf(p).reject,
  raw: (p) => markOf(p).raw,
  developed: (p) => p.versions.length > 0,
  video: (p) => p.video,
  new: (p) => !isBackedUp(p),
};

/** The picture that stands for the photo: the version the user looked at last, else the newest developed one, else (null) the original. */
export const faceOf = (photo) => (photo.face !== undefined ? photo.face : photo.versions[0]?.id ?? null);
/** @param {string | null} [version] id of a developed version, null for the original */
export const imageUrl = (photo, size, version = faceOf(photo)) => `ft://img/${size}/${photo.id}?s=${state.source.scan}${version ? `&v=${version}` : ''}`;
export const videoUrl = (photo) => `ft://video/${photo.id}?s=${state.source.scan}`;

/** "HIF+RAF", "RAF", "MOV": the files of the shot, without what was developed from it */
export const typeLabel = (photo) => photo.files.filter((f) => !photo.versions.some((v) => v.name === f.name)).map((f) => f.name.split('.').pop().toUpperCase()).join('+');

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
  emit('mode', mode);
}

export const isSelected = (photo) => state.selection.has(photo.id);
export const selectedPhotos = () => state.view.filter(isSelected);
/** What a command acts on: the selection, except in the single-photo view, where it is the photo on the screen. */
export const targetPhotos = () =>
  state.menuPhotos ?? (state.mode !== 'loupe' && state.selection.size ? selectedPhotos() : [state.current].filter(Boolean));

export function clearSelection() {
  anchor = null;
  base = new Set();
  if (!state.selection.size) return;
  state.selection.clear();
  emit('selection');
}

/** The next range starts here. */
export function startRange(photo) {
  anchor = photo;
  base = new Set(state.selection);
}

export function toggleSelected(photo) {
  if (!state.selection.delete(photo.id)) state.selection.add(photo.id);
  startRange(photo);
  emit('selection');
}

/** Selects everything from the start of the range to this photo, in addition to what was selected before. */
export function selectRange(list, photo) {
  if (!list.includes(anchor)) startRange(state.current);
  const [from, to] = [list.indexOf(anchor), list.indexOf(photo)].sort((a, b) => a - b);
  state.selection = new Set([...base, ...list.slice(Math.max(from, 0), to + 1).map((p) => p.id)]);
  emit('selection');
}

export function selectAll(list) {
  state.selection = new Set(list.map((p) => p.id));
  base = new Set();
  emit('selection');
}

/** What a click on a photo in a list means for the selection; the same in the grid and in both filmstrips. @returns {boolean} whether it was about the selection */
export function clickSelects(list, photo, event) {
  if (event.shiftKey) selectRange(list, photo);
  else if (event.metaKey || event.ctrlKey || event.target.closest('.tick')) {
    // As in the Finder: after a click on one photo, Cmd-click on another one means both.
    if (!event.target.closest('.tick') && !state.selection.size && anchor && anchor !== photo && list.includes(anchor)) state.selection.add(anchor.id);
    toggleSelected(photo);
  } else {
    startRange(photo);
    return false;
  }
  return true;
}

/** A photo was developed: takes over its new list of files and shows the new picture. */
export function updateVersions({ id, key, size, files, versions }) {
  const photo = state.byId.get(id);
  if (photo?.key !== key) return;
  Object.assign(photo, { size, files, versions, face: undefined });
  emit('versions', photo);
  if (state.filter === 'developed') updateView();
}

export function setSource(result) {
  Object.assign(state, {
    source: result,
    photos: result.photos,
    byId: new Map(result.photos.map((p) => [p.id, p])),
    marks: new Map(Object.entries(result.marks)),
    history: result.history,
    meta: new Map(),
    filter: 'all',
    film: '',
    current: result.photos[0] || null,
  });
  clearSelection();
  undoStack.length = redoStack.length = 0;
  refilter();
  emit('photos');
  emit('current');
}

export function clearSource() {
  Object.assign(state, { source: null, photos: [], view: [], byId: new Map(), meta: new Map(), current: null });
  clearSelection();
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
  const selectedBefore = state.selection.size;
  for (const id of state.selection) if (!visible.has(state.byId.get(id))) state.selection.delete(id);
  const isLost = !visible.has(state.current);
  if (isLost) {
    state.current = before.slice(oldIndex + 1).find((p) => visible.has(p)) ||
      before.slice(0, Math.max(oldIndex, 0)).findLast((p) => visible.has(p)) || state.view[0] || null;
  }
  emit('view');
  if (state.selection.size !== selectedBefore) emit('selection');
  if (isLost) emit('current');
}

export function setFilter(filter, film = state.film) {
  state.filter = filter;
  state.film = film;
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
  const before = after.map(({ id }) => ({ id, minutes: state.byId.get(id).shiftMin }));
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
  if (state.filter !== 'all' && state.filter !== 'video' && state.filter !== 'new' && state.filter !== 'developed') updateView();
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
