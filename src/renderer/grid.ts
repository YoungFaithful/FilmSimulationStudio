// Virtualised grid: day headings, time-gap groups with a time gutter, only visible rows in the DOM.
import { can, run } from './commands.js';
import { h } from './dom.js';
import { dayKey, formatDay, formatTime } from './format.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { clickSelects, on, selectRange, setCurrent, setFilter, setMode, state, type PagePhoto } from './state.js';
import { createTile, dropTile, fitFrame, updateTile, type Tile } from './thumb.js';
import { openTimeShift } from './timeshift.js';

const GUTTER = 74;
const PAD = 20;
const TOP = 6;
const GAP = 8;
const CAPTION = 24;
const DAY_HEIGHT = 54;
const GROUP_GAP = 16;

const root = document.getElementById('grid')!;
const canvas = h('div.canvas');
/** The day at the top of the screen, in the heading line. It stands for the first day, which has no heading of its own. */
const heading = h('div.day-heading');
const empty = h('div.empty', { hidden: true });

/** A heading or a row of photos, with its place on the canvas. */
interface DayBlock { type: 'day'; y: number; h: number; key: number; time: number; count: number; first: PagePhoto }
interface RowBlock { type: 'row'; y: number; h: number; photos: PagePhoto[]; /** Shown beside the first row of a group. */ time: number | null }
type Block = DayBlock | RowBlock;
interface RowElement extends HTMLDivElement { tiles?: Tile[] }

let blocks: Block[] = []; // ordered by y
let days: DayBlock[] = [];
let position = new Map<PagePhoto, { row: number; column: number }>();
let rows: RowBlock[] = []; // photo rows only
let cell = { w: 0, h: 0, columns: 1 };
let live = new Map<Block, RowElement>();
const spare = new Map<PagePhoto, Tile>(); // tiles of the previous layout, reused so images do not flash
let frameRequest = 0;

export function initGrid() {
  root.append(canvas, empty);
  document.getElementById('toolbar')!.prepend(heading);
  root.addEventListener('scroll', schedule, { passive: true });
  root.addEventListener('click', onClick);
  root.addEventListener('dblclick', (e) => {
    if ((e.target as Element).closest('.tile') && !(e.target as Element).closest('.tick, .enlarge, .tile-mark')) setMode('loupe');
  });
  new ResizeObserver(() => relayout()).observe(root);
  on('photos', () => {
    relayout(true);
    root.scrollTop = 0;
  });
  on('view', () => {
    const wasVisible = isCurrentVisible();
    relayout();
    if (wasVisible && !isCurrentVisible()) reveal();
  });
  for (const event of ['marks', 'selection', 'versions'] as const) on(event, refresh);
  on('shifts', () => {
    refresh();
    reveal();
  });
  on('current', () => {
    refresh();
    if (state.mode === 'grid') reveal();
  });
  on('meta', () => {
    liveTiles().forEach(fitFrame);
  });
  on('mode', (mode) => {
    if (mode === 'grid') {
      relayout();
      reveal();
    }
  });
}

const liveTiles = () => [...live.values()].flatMap((el) => el.tiles || []);

/** Recomputes all positions. Cheap enough (a few ms for thousands of photos) to run on every change. */
export function relayout(contentChanged = false) {
  const width = root.clientWidth;
  if (!width) return;
  const keep = contentChanged ? null : topPhoto();
  const usable = width - GUTTER - PAD;
  const size = state.settings.thumbSize;
  const columns = Math.max(1, Math.round((usable + GAP) / (size + GAP)));
  const w = Math.floor((usable + GAP) / columns) - GAP;
  cell = { w, h: Math.round((w * 2) / 3) + CAPTION, columns };
  const gapMs = state.settings.groupGapMinutes * 60_000;

  blocks = [];
  days = [];
  rows = [];
  position = new Map();
  let y = TOP;
  let day: DayBlock | null = null;
  let previous: PagePhoto | null = null;
  let row: RowBlock | null = null;
  for (const photo of state.view) {
    const key = dayKey(photo.time);
    if (!day || key !== day.key) {
      if (day) y += GROUP_GAP;
      day = { type: 'day', key, y: days.length ? y : 0, h: DAY_HEIGHT, time: photo.time, count: 0, first: photo };
      if (days.length) {
        blocks.push(day);
        y += DAY_HEIGHT;
      }
      days.push(day);
      row = null;
      previous = null;
    }
    const split = !previous || previous.time - photo.time > gapMs;
    if (split && previous) y += GROUP_GAP;
    if (split || row!.photos.length === columns) {
      row = { type: 'row', y, h: cell.h, photos: [], time: split ? photo.time : null };
      blocks.push(row);
      rows.push(row);
      y += cell.h + GAP;
    }
    position.set(photo, { row: rows.length - 1, column: row!.photos.length });
    row!.photos.push(photo);
    day.count++;
    previous = photo;
  }
  canvas.style.height = `${y + PAD}px`;
  for (const tile of liveTiles()) spare.set(tile.photo, tile);
  canvas.replaceChildren();
  live = new Map();
  if (keep && position.has(keep.photo)) root.scrollTop = rows[position.get(keep.photo)!.row]!.y - keep.offset;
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
  else empty.append(h('p.dim', null, t('emptySourceHint')), h('button', { onclick: () => run('open') }, t('chooseFolder')));
}

function topPhoto() {
  const row = rows.find((r) => r.y + r.h > root.scrollTop);
  return row ? { photo: row.photos[0]!, offset: row.y - root.scrollTop } : null;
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
  const visible = new Set(blocks.filter((b) => b.y + b.h >= from && b.y < to));
  for (const [block, el] of live) {
    if (visible.has(block)) continue;
    el.tiles?.forEach(dropTile);
    el.remove();
    live.delete(block);
  }
  // Rows on screen first: their images are requested before those just outside.
  const missing = [...visible].filter((b) => !live.has(b));
  const onScreen = (b: Block) => b.y + b.h > top && b.y < top + height;
  for (const block of [...missing.filter((b) => !onScreen(b)), ...missing.filter(onScreen)]) {
    const el = block.type === 'day' ? dayElement(block) : rowElement(block);
    el.style.transform = `translateY(${block.y}px)`;
    live.set(block, el);
    canvas.append(el);
  }
  const day = days.findLast((d, i) => !i || d.y + DAY_HEIGHT / 2 <= top);
  const key = day ? `${day.key}|${day.count}|${day.first.id}|${day.first.shiftMin}` : '';
  if (heading.dataset.key !== key) {
    heading.dataset.key = key;
    heading.replaceChildren(...(day ? dayLabel(day) : []));
  }
}

/** The correction of the camera clock belongs to the day whose times are wrong. */
const dayLabel = (day: DayBlock) => [h('span.day-name', null, formatDay(day.time)), h('span.day-count', null, t('photos', day.count)),
  h(`button.quiet.spoken.day-time${day.first.shiftMin ? '.is-shifted' : ''}`, { title: t('shiftButton'), aria: t('shiftButton'), onclick: () => { if (can('shift')) openTimeShift(day.first); } },
    icon('clock'), h('span', null, t('shiftShort')))];
const dayElement = (day: DayBlock): RowElement => h('div.day', null, ...dayLabel(day));

function rowElement(row: RowBlock) {
  const el: RowElement = h('div.row');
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

const refresh = () => liveTiles().forEach(updateTile);

const currentRow = () => rows[position.get(state.current!)?.row!];

function isCurrentVisible() {
  const row = currentRow();
  return row && row.y + row.h > root.scrollTop && row.y < root.scrollTop + root.clientHeight;
}

/** Scrolls the current photo into view if necessary. */
export function reveal() {
  const row = currentRow();
  if (!row) return;
  const top = root.scrollTop;
  const bottom = root.scrollTop + root.clientHeight;
  if (row === rows[0]) root.scrollTop = 0;
  else if (row.y < top) root.scrollTop = row.y - GAP;
  else if (row.y + row.h > bottom) root.scrollTop = row.y + row.h - root.clientHeight + GAP;
}

/** Photo above or below the current one. */
export function moveRow(delta: number) {
  const pos = position.get(state.current!);
  const row = pos && rows[pos.row + delta];
  return row ? row.photos[Math.min(pos.column, row.photos.length - 1)] : null;
}

function onClick(event: MouseEvent) {
  const photo = (event.target as Element).closest<Tile>('.tile')?.photo;
  if (!photo || (event.target as Element).closest('.tile-mark')) return; // about this photo alone, whatever is selected
  const isOpen = Boolean((event.target as Element).closest('.enlarge'));
  if (!isOpen) clickSelects(state.view, photo, event);
  setCurrent(photo);
  if (isOpen) setMode('loupe');
}

/** Selects everything between the start of the selection and the given photo. */
export function extendSelection(photo: PagePhoto) {
  selectRange(state.view, photo);
  setCurrent(photo);
}
