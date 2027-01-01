// All view state and the rules for marks, filters and undo. Views subscribe to the events they care about.
import { locationAfter } from '../core/location.mjs';
import type { InitInfo, MetaUpdate, ScanResult } from '../shared/ipc.js';
import type { ExportResult, FlowStep, Hint, History, Mark, MarkChange, Meta, PhotoLite, Settings } from '../shared/types.js';
import { decisionOf } from './decision.js';
import type { Shot } from './develop.js';

/** Event -> what the listeners get. */
export interface StateEvents {
  /** List or order changed. */
  photos: void;
  /** Filter result changed. */
  view: void;
  /** Direction of browsing, if any. */
  current: number | void;
  marks: void;
  meta: MetaUpdate[];
  mode: Mode;
  shifts: void;
  selection: void;
  /** A location was copied. */
  copied: void;
  /** A photo was developed. */
  versions: PagePhoto;
  settings: void;
  /** The saved looks may have changed. */
  looks: void;
  /** A finished picture could be saved nowhere, or it was dealt with. */
  unsaved: void;
}
const events = new EventTarget();
export const on = <Type extends keyof StateEvents>(type: Type, listener: (detail: StateEvents[Type]) => void) =>
  events.addEventListener(type, (e) => listener((e as CustomEvent<StateEvents[Type]>).detail));
export const emit = <Type extends keyof StateEvents>(type: Type, detail?: StateEvents[Type]) => events.dispatchEvent(new CustomEvent(type, { detail }));

/** A photo with what only the page knows about it. */
export interface PagePhoto extends PhotoLite {
  /** Id of the version the user looked at last, null for the original. */
  face?: string | null | undefined;
  /** Learnt from an image, as long as the metadata does not tell. */
  portrait?: boolean;
  /** Width / height, learnt from the video itself. */
  videoAspect?: number;
  metaRequested?: boolean;
  /** What the photo lab knows and wants. */
  shot?: Shot;
}
/** A finished picture that could be saved nowhere. The main process keeps it until it is saved, given up or the app quits. */
export interface UnsavedPicture {
  /** For ft.developSaveAs() */
  token: string;
  /** Of the photo. */
  name: string;
  /** Its capture time could not be corrected; it can be saved without that. */
  isTimeProblem: boolean;
  /** The same for its changed location. */
  isLocationProblem?: boolean;
}
export type Mode = 'welcome' | 'grid' | 'loupe' | 'develop' | 'library' | 'camera';
export type FilterName = 'all' | 'kept' | 'rejected' | 'raw' | 'developed' | 'video' | 'new' | 'noLocation';

export interface State {
  env: InitInfo;
  settings: Settings;
  /** Result of ft.scan(). */
  source: ScanResult | null;
  /** Newest first. */
  photos: PagePhoto[];
  byId: Map<number, PagePhoto>;
  /** Photos that pass the filter. */
  view: PagePhoto[];
  current: PagePhoto | null;
  /** Ids of the ticked photos, always part of `view`; the same in the grid, the single photo and the lab. */
  selection: Set<number>;
  /** What an open context menu is about, when that is not the selection. */
  menuPhotos: PagePhoto[] | null;
  /** By photo key. */
  marks: Map<string, Mark>;
  /** By photo id. */
  meta: Map<number, Meta>;
  history: History;
  filter: FilterName;
  /** Name of the film simulation, '' for all. */
  film: string;
  mode: Mode;
  /** Apart from the photos, because it outlives their looks and the scan. */
  unsaved: UnsavedPicture[];
}

export const state: State = {
  env: {} as InitInfo, // both are filled before anything is drawn
  settings: {} as Settings,
  source: null,
  photos: [],
  byId: new Map(),
  view: [],
  current: null,
  selection: new Set(),
  menuPhotos: null,
  marks: new Map(),
  meta: new Map(),
  history: { upload: {}, backup: {} },
  filter: 'kept', // what is still to be looked at; a dropped photo leaves the view
  film: '',
  mode: 'welcome',
  unsaved: [],
};

interface ShiftChange { id: number; minutes: number }
type Replay = () => Promise<void>;
type UndoEntry = { current: PagePhoto | null } & (
  | { shifts: true; before: ShiftChange[]; after: ShiftChange[] }
  | { shifts?: never; before: MarkChange[]; after: MarkChange[] }
  | { shifts?: never; before: Replay; after: Replay }
);

let anchor: PagePhoto | null = null; // where a range selection starts
let base = new Set<number>(); // what was selected besides that range
const undoStack: UndoEntry[] = [];
const redoStack: UndoEntry[] = [];

export const markOf = (photo: PagePhoto): Mark => state.marks.get(photo.key) || {};
/** Also every picture developed since then. */
export const isBackedUp = (photo: PagePhoto) => Boolean(state.history.backup[photo.key]) && photo.versions.every((v) => v.place !== 'original' || v.isBackedUp);
export const isStaged = (photo: PagePhoto) => Boolean(state.history.upload[photo.key]);

/** Whether the user wants this step of the work shown. All until asked. */
export const hasStep = (name: FlowStep) => state.settings.flow?.[name] !== false;
/** A hint is shown until the user has done it once. The help has all of them. */
export const needsHint = (name: Hint) => !state.settings.seenHints?.includes(name);
export function hintDone(name: Hint) {
  if (!needsHint(name)) return;
  state.settings.seenHints = [...(state.settings.seenHints || []), name];
  window.ft.setSettings({ seenHints: state.settings.seenHints });
}
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

export const FILTERS: Record<FilterName, (photo: PagePhoto) => unknown> = {
  all: () => true,
  kept: (p) => decisionOf(markOf(p)) !== 'dropped',
  rejected: (p) => decisionOf(markOf(p)) === 'dropped',
  raw: (p) => decisionOf(markOf(p)) === 'raw',
  developed: (p) => p.versions.length > 0,
  video: (p) => p.video,
  new: (p) => !isBackedUp(p),
  noLocation: (p) => locationAfter(state.meta.get(p.id)?.location, p.location) === null, // not those that are still unread
};

/** The picture that stands for the photo: the version the user looked at last, else the newest developed one, else (null) the original. */
export const faceOf = (photo: PagePhoto): string | null => (photo.face !== undefined ? photo.face : photo.versions[0]?.id ?? null);
/** @param version id of a developed version, null for the original */
export const imageUrl = (photo: PagePhoto, size: 'thumb' | 'preview' | 'full', version: string | null = faceOf(photo)) => `ft://img/${size}/${photo.id}?s=${state.source!.scan}${version ? `&v=${version}` : ''}`;
export const videoUrl = (photo: PagePhoto) => `ft://video/${photo.id}?s=${state.source!.scan}`;

/** "HIF+RAF", "RAF", "MOV": the files of the shot, without what was developed from it */
export const typeLabel = (photo: PagePhoto) => photo.files.filter((f) => !photo.versions.some((v) => v.place === 'original' && v.name === f.name)).map((f) => f.name.split('.').pop()!.toUpperCase()).join('+');

/** Width / height as displayed. Falls back to the 3:2 sensor format until metadata or an image tells more. */
export function aspectOf(photo: PagePhoto) {
  const meta = state.meta.get(photo.id);
  if (meta?.width && meta?.height) {
    const turned = meta.orientation! >= 5; // EXIF 5-8: width and height are swapped
    return turned ? meta.height / meta.width : meta.width / meta.height;
  }
  return photo.portrait ? 2 / 3 : 3 / 2;
}

export function setMode(mode: Mode) {
  if (state.mode === mode) return;
  state.mode = mode;
  emit('mode', mode);
}

export const isSelected = (photo: Pick<PagePhoto, 'id'>) => state.selection.has(photo.id);
export const selectedPhotos = () => state.view.filter(isSelected);
/** What a command acts on: the selection, except in the single-photo view, where it is the photo on the screen. */
export const targetPhotos = () =>
  state.menuPhotos ?? (state.mode !== 'loupe' && state.selection.size ? selectedPhotos() : [state.current].filter(Boolean) as PagePhoto[]);

/** The keys for marking mean the photo with the frame, unless it is part of the selection. @returns null: what targetPhotos() says */
export const keyPhotos = () => (state.current && !isSelected(state.current) ? [state.current] : null);
/** A context menu is about the photo that was clicked, or (null) about the selection when it belongs to it. */
export const clickedPhotos = (photo: PagePhoto) => (state.mode !== 'loupe' && isSelected(photo) ? null : [photo]);

/** The lab is limited to the photos it was opened with when there are several. @returns their ids, null: no limit */
export const labScope = (photos: PagePhoto[]) => (photos.length > 1 ? new Set(photos.map((p) => p.id)) : null);
/** What the filmstrip of the lab shows. */
export const labList = (scope: Set<number> | null, showsAll: boolean) => state.view.filter((p) => p.raw && (!scope || showsAll || scope.has(p.id)));

export const unsavedPicture = (token: string | null | undefined) => state.unsaved.find((p) => p.token === token);
export function addUnsaved(failed: ExportResult['failed']) {
  const added = failed.flatMap(({ kept, name, error }) => (kept ? [{ token: kept, name, isTimeProblem: error.code === 'time', isLocationProblem: error.code === 'location' }] : []));
  if (!added.length) return;
  state.unsaved = [...state.unsaved, ...added];
  emit('unsaved');
}
/** It was saved after all, or the user gave it up. */
export function settleUnsaved(token: string, isSaved: boolean) {
  state.unsaved = state.unsaved.filter((p) => p.token !== token);
  for (const { shot } of state.photos) if (shot?.kept === token) Object.assign(shot, { kept: null, ...(isSaved && { done: true, failed: false }) } satisfies Partial<Shot>);
  emit('unsaved');
}

export function clearSelection() {
  anchor = null;
  base = new Set();
  if (!state.selection.size) return;
  state.selection.clear();
  emit('selection');
}

/** The next range starts here. */
export function startRange(photo: PagePhoto | null) {
  anchor = photo;
  base = new Set(state.selection);
}

export function toggleSelected(photo: PagePhoto) {
  if (!state.selection.delete(photo.id)) state.selection.add(photo.id);
  startRange(photo);
  emit('selection');
}

/** Selects everything from the start of the range to this photo, in addition to what was selected before. */
export function selectRange(list: PagePhoto[], photo: PagePhoto) {
  if (!list.includes(anchor!)) startRange(state.current);
  const [from, to] = [list.indexOf(anchor!), list.indexOf(photo)].sort((a, b) => a - b) as [number, number];
  state.selection = new Set([...base, ...list.slice(Math.max(from, 0), to + 1).map((p) => p.id)]);
  emit('selection');
}

export function selectAll(list: PagePhoto[]) {
  state.selection = new Set(list.map((p) => p.id));
  base = new Set();
  emit('selection');
}

/** What a click on a photo in a list means for the selection; the same in the grid and in both filmstrips. @returns whether it was about the selection */
export function clickSelects(list: PagePhoto[], photo: PagePhoto, event: MouseEvent) {
  if (event.shiftKey) selectRange(list, photo);
  else if (event.metaKey || event.ctrlKey || (event.target as Element).closest('.tick')) {
    // As in the Finder: after a click on one photo, Cmd-click on another one means both.
    if (!(event.target as Element).closest('.tick') && !state.selection.size && anchor && anchor !== photo && list.includes(anchor)) state.selection.add(anchor.id);
    toggleSelected(photo);
  } else {
    startRange(photo);
    return false;
  }
  return true;
}

/** A photo was developed: takes over its new list of files and shows the new picture. */
export function updateVersions({ id, key, size, files, versions }: PhotoLite) {
  const photo = state.byId.get(id);
  if (photo?.key !== key) return;
  Object.assign(photo, { size, files, versions, face: undefined } satisfies Partial<PagePhoto>);
  emit('versions', photo);
  if (state.filter === 'developed') updateView();
}

export function setSource(result: ScanResult) {
  Object.assign(state, {
    source: result,
    photos: result.photos,
    byId: new Map(result.photos.map((p) => [p.id, p])),
    marks: new Map(Object.entries(result.marks)),
    history: result.history,
    meta: new Map(),
    filter: 'kept', // what is still to be looked at; a dropped photo leaves the view
    film: '',
    current: result.photos[0] || null,
  } satisfies Partial<State>);
  clearSelection();
  undoStack.length = redoStack.length = 0;
  refilter();
  emit('photos');
  emit('current');
}

export function clearSource() {
  Object.assign(state, { source: null, photos: [], view: [], byId: new Map(), meta: new Map(), current: null } satisfies Partial<State>);
  clearSelection();
  setMode('welcome');
}

function refilter() {
  const passes = FILTERS[state.filter];
  state.view = state.photos.filter((p) => passes(p) && (!state.film || state.meta.get(p.id)?.filmSim === state.film));
}

export const refreshView = () => updateView();
/** Applies the filter again. When the current photo drops out, its neighbour in the old view takes over. */
function updateView() {
  const before = state.view;
  const oldIndex = before.indexOf(state.current!);
  refilter();
  const visible = new Set(state.view);
  const selectedBefore = state.selection.size;
  for (const id of state.selection) if (!visible.has(state.byId.get(id)!)) state.selection.delete(id);
  const isLost = !visible.has(state.current!);
  if (isLost) {
    state.current = before.slice(oldIndex + 1).find((p) => visible.has(p)) ||
      before.slice(0, Math.max(oldIndex, 0)).findLast((p) => visible.has(p)) || state.view[0] || null;
  }
  emit('view');
  if (state.selection.size !== selectedBefore) emit('selection');
  if (isLost) emit('current');
}

export function setFilter(filter: FilterName, film = state.film) {
  state.filter = filter;
  state.film = film;
  updateView();
  emit('current');
  emit('marks');
}

/** @param direction browsing direction, for preloading */
export function setCurrent(photo: PagePhoto | null | undefined, direction = 0) {
  if (!photo || photo === state.current) return;
  state.current = photo;
  emit('current', direction);
}

export function step(delta: number) {
  const index = state.view.indexOf(state.current!);
  const next = Math.max(0, Math.min(state.view.length - 1, index + delta));
  setCurrent(state.view[next], Math.sign(delta));
}

/**
 * Corrects capture times as one undoable step.
 * @param after total correction per photo, 0 = none
 */
export async function changeShifts(after: ShiftChange[]) {
  if (!after.length) return;
  const before = after.map(({ id }) => ({ id, minutes: state.byId.get(id)!.shiftMin }));
  await writeShifts(after);
  undoStack.push({ current: state.current, shifts: true, before, after });
  redoStack.length = 0;
}

async function writeShifts(changes: ShiftChange[]) {
  const idsByMinutes = Map.groupBy(changes, (c) => c.minutes);
  let list: PhotoLite[] = [];
  for (const [minutes, group] of idsByMinutes) list = await window.ft.setTimeShift(group.map((c) => c.id), minutes);
  for (const { id, time, shiftMin } of list) Object.assign(state.byId.get(id) || {}, { time, shiftMin });
  sortPhotos();
  updateView();
  emit('shifts');
}

/** Adds a step that knows itself how to go back and forth. */
export function pushStep(step: { before: Replay; after: Replay }) {
  undoStack.push({ current: state.current, ...step });
  redoStack.length = 0;
}

function writeMarks(changes: MarkChange[]) {
  for (const { key, mark } of changes) {
    if (mark) state.marks.set(key, mark);
    else state.marks.delete(key);
  }
  window.ft.setMarks(changes);
}

/**
 * Changes the marks of the given photos as one undoable step.
 * @param change receives a copy of the old mark and returns the new one
 * @returns whether anything is different now
 */
export function changeMarks(photos: PagePhoto[], change: (mark: Mark) => Mark) {
  const entry: { current: PagePhoto | null; before: MarkChange[]; after: MarkChange[] } = { current: state.current, before: [], after: [] };
  for (const photo of photos) {
    const old = state.marks.get(photo.key) || null;
    const next = change({ ...old });
    const mark = Object.keys(next).length ? next : null;
    if (JSON.stringify(old) === JSON.stringify(mark)) continue;
    entry.before.push({ key: photo.key, mark: old });
    entry.after.push({ key: photo.key, mark });
  }
  if (!entry.before.length) return false;
  undoStack.push(entry);
  redoStack.length = 0;
  writeMarks(entry.after);
  afterMarks();
  return true;
}

function afterMarks() {
  if (state.filter !== 'all' && state.filter !== 'video' && state.filter !== 'new' && state.filter !== 'developed' && state.filter !== 'noLocation') updateView();
  emit('marks');
}

async function replay(from: UndoEntry[], to: UndoEntry[], side: 'before' | 'after') {
  const entry = from.pop();
  if (!entry) return false;
  to.push(entry);
  const change = entry[side];
  if (entry.shifts || typeof change === 'function') {
    try {
      await (typeof change === 'function' ? change() : writeShifts(change as ShiftChange[]));
    } catch (error) {
      const index = to.indexOf(entry);
      if (index >= 0) from.push(...to.splice(index, 1));
      throw error;
    }
  } else {
    writeMarks(change as MarkChange[]);
    afterMarks();
  }
  if (state.view.includes(entry.current!)) setCurrent(entry.current);
  return true;
}
export const undo = () => replay(undoStack, redoStack, 'before');
export const redo = () => replay(redoStack, undoStack, 'after');

/** Takes a batch of background metadata. Times may correct the order, which is applied by `resort`. */
export function addMeta(batch: MetaUpdate[]) {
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
  else if (state.film || state.filter === 'noLocation') updateView();
  emit('meta', batch);
}

function sortPhotos() {
  const byName = (a: PagePhoto, b: PagePhoto) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0);
  state.photos = [...state.photos].sort((a, b) => b.time - a.time || byName(a, b));
}

function resort() {
  const current = state.current;
  const wasFirst = current === state.photos[0];
  sortPhotos();
  // Until the photographer has started, "newest first" also means starting at the newest photo.
  const untouched = !undoStack.length && !redoStack.length && !state.selection.size;
  if (wasFirst && state.mode === 'grid' && untouched) state.current = state.photos[0]!;
  updateView();
  if (state.current !== current) emit('current');
}
