// Virtualised grid: day headings, time-gap groups with a time gutter, only visible rows in the DOM.
import { h } from './dom.js';
import { dayKey, formatDay, formatTime } from './format.js';
import { t } from './i18n.js';
import { on, setCurrent, setFilter, setMode, state } from './state.js';
import { createTile, dropTile, fitFrame, updateTile } from './thumb.js';

const GUTTER = 74;
const PAD = 20;
const GAP = 8;
const CAPTION = 24;
const DAY_HEIGHT = 54;
const GROUP_GAP = 16;

const root = document.getElementById('grid');
const canvas = h('div.canvas');
const sticky = h('div.day.sticky', { hidden: true });
const empty = h('div.empty', { hidden: true });

let blocks = []; // { type: 'day' | 'time' | 'row', y, h, ... } ordered by y
let days = [];
let position = new Map(); // photo -> { row, column }
let rows = []; // photo rows only
let cell = { w: 0, h: 0, columns: 1 };
let live = new Map(); // block -> element
const spare = new Map(); // photo -> tile of the previous layout, reused so images do not flash
let anchor = null; // start of a shift selection
let frameRequest = 0;

export function initGrid() {
  root.append(canvas, empty);
  root.before(sticky);
  root.addEventListener('scroll', schedule, { passive: true });
  root.addEventListener('click', onClick);
  root.addEventListener('dblclick', (e) => {
    if (e.target.closest('.tile')) setMode('loupe');
  });
  new ResizeObserver(() => relayout()).observe(root);
  on('photos', () => {
    anchor = null;
    relayout(true);
    root.scrollTop = 0;
  });
  on('view', () => {
    const wasVisible = isCurrentVisible();
    relayout();
    if (wasVisible && !isCurrentVisible()) reveal();
  });
  on('marks', refresh);
  on('shifts', () => {
    refresh();
    reveal();
  });
  on('current', () => {
    refresh();
    if (state.mode === 'grid') reveal();
  });
  on('meta', () => {
    for (const el of live.values()) for (const tile of el.tiles || []) fitFrame(tile);
  });
  on('mode', (mode) => {
    if (mode === 'grid') {
      relayout();
      reveal();
    }
  });
}

/** Recomputes all positions. Cheap enough (a few ms for thousands of photos) to run on every change. */
export function relayout(contentChanged = false) {
  const width = root.clientWidth;
  if (!width) return;
  const keep = contentChanged ? null : topPhoto();
  const usable = width - GUTTER - PAD;
  const size = state.settings.thumbSize || 240;
  const columns = Math.max(1, Math.round((usable + GAP) / (size + GAP)));
  const w = Math.floor((usable + GAP) / columns) - GAP;
  cell = { w, h: Math.round((w * 2) / 3) + CAPTION, columns };
  const gapMs = (state.settings.groupGapMinutes || 30) * 60_000;

  blocks = [];
  days = [];
  rows = [];
  position = new Map();
  let y = 0;
  let day = null;
  let previous = null;
  let row = null;
  for (const photo of state.view) {
    const key = dayKey(photo.time);
    if (!day || key !== day.key) {
      if (day) y += GROUP_GAP;
      day = { type: 'day', key, y, h: DAY_HEIGHT, time: photo.time, count: 0 };
      blocks.push(day);
      days.push(day);
      y += DAY_HEIGHT;
      row = null;
      previous = null;
    }
    const split = !previous || previous.time - photo.time > gapMs;
    if (split && previous) y += GROUP_GAP;
    if (split || row.photos.length === columns) {
      row = { type: 'row', y, h: cell.h, photos: [], time: split ? photo.time : null };
      blocks.push(row);
      rows.push(row);
      y += cell.h + GAP;
    }
    position.set(photo, { row: rows.length - 1, column: row.photos.length });
    row.photos.push(photo);
    day.count++;
    previous = photo;
  }
  canvas.style.height = `${y + PAD}px`;
  for (const el of live.values()) {
    for (const tile of el.tiles || []) spare.set(tile.photo, tile);
    el.remove();
  }
  live = new Map();
  if (keep && position.has(keep.photo)) root.scrollTop = rows[position.get(keep.photo).row].y - keep.offset;
  showEmpty();
  render();
  spare.forEach(dropTile);
  spare.clear();
}

function showEmpty() {
  empty.hidden = state.view.length > 0;
  if (state.view.length || !state.source) return;
  empty.replaceChildren(h('p', null, t(state.photos.length ? 'emptyFilter' : 'emptySource')));
  if (state.photos.length) empty.append(h('button', { onclick: () => setFilter('all', '') }, t('showAll')));
}

function topPhoto() {
  const row = rows.find((r) => r.y + r.h > root.scrollTop + DAY_HEIGHT);
  return row ? { photo: row.photos[0], offset: row.y - root.scrollTop } : null;
}

function schedule() {
  frameRequest ||= requestAnimationFrame(() => {
    frameRequest = 0;
    render();
  });
}

function render() {
  const top = root.scrollTop;
  const height = root.clientHeight;
  const from = top - height * 0.75;
  const to = top + height * 1.75;
  let index = firstBlockAt(from);
  const visible = new Set();
  for (; index < blocks.length && blocks[index].y < to; index++) visible.add(blocks[index]);
  for (const [block, el] of live) {
    if (visible.has(block)) continue;
    removeBlock(el);
    live.delete(block);
  }
  // Rows on screen first: their images are requested before those just outside.
  const missing = [...visible].filter((b) => !live.has(b));
  const onScreen = (b) => b.y + b.h > top && b.y < top + height;
  for (const block of [...missing.filter((b) => !onScreen(b)), ...missing.filter(onScreen)]) {
    const el = block.type === 'day' ? dayElement(block) : rowElement(block);
    el.style.transform = `translateY(${block.y}px)`;
    live.set(block, el);
    canvas.append(el);
  }
  const day = days.findLast((d) => d.y <= top);
  sticky.hidden = !day || top <= 0;
  if (day && sticky.dataset.key !== `${day.key}|${day.count}`) {
    sticky.dataset.key = `${day.key}|${day.count}`;
    sticky.replaceChildren(...dayLabel(day));
  }
}

function firstBlockAt(y) {
  let low = 0;
  let high = blocks.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (blocks[mid].y + blocks[mid].h < y) low = mid + 1;
    else high = mid;
  }
  return low;
}

const dayLabel = (day) => [h('span.day-name', null, formatDay(day.time)), h('span.day-count', null, t('photos', day.count))];
const dayElement = (day) => h('div.day', null, ...dayLabel(day));

function rowElement(row) {
  const el = h('div.row');
  if (row.time) el.append(h('time.gutter', null, formatTime(row.time)));
  el.tiles = row.photos.map((photo, column) => {
    const tile = spare.get(photo) || createTile(photo, { caption: true });
    if (spare.delete(photo)) {
      fitFrame(tile);
      updateTile(tile);
    }
    tile.style.left = `${GUTTER + column * (cell.w + GAP)}px`;
    tile.style.width = `${cell.w}px`;
    tile.style.height = `${cell.h}px`;
    el.append(tile);
    return tile;
  });
  return el;
}

function removeBlock(el) {
  for (const tile of el.tiles || []) dropTile(tile);
  el.remove();
}

function refresh() {
  for (const el of live.values()) for (const tile of el.tiles || []) updateTile(tile);
}

function isCurrentVisible() {
  const pos = position.get(state.current);
  if (!pos) return false;
  const row = rows[pos.row];
  return row.y + row.h > root.scrollTop + DAY_HEIGHT && row.y < root.scrollTop + root.clientHeight;
}

/** Scrolls the current photo into view if necessary. */
export function reveal() {
  const pos = position.get(state.current);
  if (!pos) return;
  const row = rows[pos.row];
  const top = root.scrollTop + DAY_HEIGHT;
  const bottom = root.scrollTop + root.clientHeight;
  if (pos.row === 0) root.scrollTop = 0;
  else if (row.y < top) root.scrollTop = row.y - DAY_HEIGHT;
  else if (row.y + row.h > bottom) root.scrollTop = row.y + row.h - root.clientHeight + GAP;
}

/** Photo above or below the current one. */
export function moveRow(delta) {
  const pos = position.get(state.current);
  const row = pos && rows[pos.row + delta];
  return row ? row.photos[Math.min(pos.column, row.photos.length - 1)] : null;
}

function onClick(event) {
  let photo = event.target.closest('.tile')?.photo;
  if (!photo) return;
  if (event.shiftKey) extendSelection(photo);
  else if (event.metaKey || event.ctrlKey) {
    if (state.selection.size < 2) state.selection = new Set(state.current ? [state.current.id] : []);
    if (!state.selection.delete(photo.id)) state.selection.add(photo.id);
    else if (state.selection.size) {
      const index = state.view.indexOf(photo);
      const isSelected = (p) => state.selection.has(p.id);
      photo = state.view.slice(index).find(isSelected) || state.view.slice(0, index).findLast(isSelected);
    }
    anchor = photo;
  } else {
    state.selection.clear();
    anchor = photo;
  }
  setCurrent(photo);
  refresh();
  document.dispatchEvent(new Event('selectionchanged'));
}

/** Selects everything between the selection start and the given photo. */
export function extendSelection(photo) {
  const start = state.view.indexOf(state.selection.size > 1 && position.has(anchor) ? anchor : state.current);
  anchor = state.view[start];
  const end = state.view.indexOf(photo);
  state.selection = new Set(state.view.slice(Math.min(start, end), Math.max(start, end) + 1).map((p) => p.id));
  setCurrent(photo);
  document.dispatchEvent(new Event('selectionchanged'));
}
