// Single-photo view: instant thumbnail, then the 1920 px preview, then full resolution after a short dwell.
import { h, icon } from './dom.js';
import { exposureLine, filmLine, formatShift, formatStamp } from './format.js';
import { t } from './i18n.js';
import { infoPanel } from './info.js';
import { aspectOf, imageUrl, isBackedUp, isStaged, markOf, on, setCurrent, setMode, state, videoUrl } from './state.js';
import { createTile, fitFrame, markChips, updateTile } from './thumb.js';

const AHEAD = 5;
const BEHIND = 2;
const POOL_LIMIT = 14;
const DWELL_MS = 350;
const STRIP_GAP = 6;

const root = document.getElementById('loupe');
const pool = new Map(); // photo id -> { img, ready } for previews, least recently used first
let full = null; // { photo, img, ready }: only one, a decoded 40 MP image needs ~160 MB
let shown = null;
let dwell = 0;
let zoom = null; // { x, y } image point (0..1) in the centre of the stage
let lastPoint = { x: 0.5, y: 0.5 };
let direction = 1;
let infoVisible = false;
const stripTiles = new Map();

const stage = h('div.stage');
const frame = h('div.photo');
const pill = h('div.zoom-pill', { hidden: true });
const title = h('div.loupe-title');
const position = h('div.loupe-position');
const marksBox = h('div.loupe-marks');
const film = h('div.film-line');
const exposure = h('div.exposure-line');
const strip = h('div.strip');
const stripTrack = h('div.strip-track');
const panel = h('aside.info', { hidden: true });

export function initLoupe() {
  stage.append(frame, marksBox, pill);
  strip.append(stripTrack);
  root.append(
    h('header.loupe-top', null,
      h('button.quiet', { onclick: () => setMode('grid') }, icon('back'), t('grid')),
      title,
      h('div.loupe-right', null, position, h('button.quiet', { onclick: toggleInfo, title: `${t('info')} (I)` }, icon('info'), t('info')))),
    h('div.loupe-body', null, stage, panel),
    h('footer.loupe-bottom', null, h('div.caption-line', null, film, exposure), strip),
  );
  new ResizeObserver(() => {
    if (state.mode !== 'loupe') return;
    layoutPhoto();
    renderStrip();
  }).observe(stage);
  on('mode', (mode) => (mode === 'loupe' ? show() : leave()));
  on('current', (dir) => {
    if (dir) direction = dir;
    if (state.mode === 'loupe') show();
  });
  on('photos', () => {
    pool.clear();
    full = shown = zoom = null;
    direction = 1;
    clearStrip();
  });
  const active = (fn) => () => state.mode === 'loupe' && fn();
  on('view', active(() => {
    renderStrip();
    renderPosition();
  }));
  on('marks', active(() => {
    renderMarks();
    for (const tile of stripTiles.values()) updateTile(tile);
  }));
  on('shifts', active(() => {
    renderDetails();
    renderMarks();
  }));
  on('meta', active(() => {
    for (const tile of stripTiles.values()) fitFrame(tile);
    renderDetails();
    layoutPhoto();
  }));
  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('wheel', onWheel, { passive: false });
}

function leave() {
  clearTimeout(dwell);
  zoom = null;
  full = null;
  frame.replaceChildren();
  shown = null;
}

function show() {
  const photo = state.current;
  clearTimeout(dwell);
  if (!photo) return setMode('grid');
  if (shown !== photo) {
    shown = photo;
    if (full?.photo !== photo) full = null;
    renderPhoto(photo);
  }
  renderDetails();
  renderPosition();
  renderMarks();
  renderStrip();
  preload();
  if (!photo.video) dwell = setTimeout(() => loadFull(photo), zoom ? 0 : DWELL_MS);
}

function renderPhoto(photo) {
  frame.className = 'photo';
  if (photo.video) return renderVideo(photo);
  const preview = previewOf(photo);
  if (preview.ready) {
    frame.replaceChildren(preview.img);
  } else {
    const thumb = h('img', { alt: '', draggable: false, decoding: 'sync', src: imageUrl(photo, 'thumb') });
    frame.replaceChildren(thumb);
    preview.done.then((ok) => {
      if (shown !== photo || frame.contains(preview.img)) return;
      if (ok) thumb.after(preview.img);
      else if (!thumb.naturalWidth) frame.replaceChildren(h('div.no-preview', null, t('noPreview')));
      layoutPhoto();
    });
  }
  if (full?.photo === photo && full.ready) frame.append(full.img);
  layoutPhoto();
}

function renderVideo(photo) {
  zoom = null;
  const openButton = h('button', {
    onclick: async () => {
      openButton.disabled = true; // a long video takes a while to copy
      await window.ft.openVideo(photo.id).catch(() => {});
      openButton.disabled = false;
    },
  }, t('openPlayer'));
  const video = h('video', { controls: true, preload: 'metadata', poster: imageUrl(photo, 'thumb'), src: videoUrl(photo) });
  video.addEventListener('error', () => {
    if (shown !== photo) return;
    frame.replaceChildren(h('div.no-preview', null, icon('play'), t('videoFailed'), openButton));
  });
  video.addEventListener('loadedmetadata', () => {
    if (video.videoWidth) photo.videoAspect = video.videoWidth / video.videoHeight;
    if (shown === photo) layoutPhoto();
  });
  frame.classList.add('is-video');
  frame.replaceChildren(video);
  layoutPhoto();
}

/** Preview image from the pool; creating it starts loading and decoding. */
function previewOf(photo) {
  let entry = pool.get(photo.id);
  if (entry) {
    pool.delete(photo.id);
    pool.set(photo.id, entry);
    return entry;
  }
  const img = h('img', { alt: '', draggable: false, src: imageUrl(photo, 'preview') });
  entry = { img, ready: false };
  entry.done = img.decode().then(
    () => {
      photo.portrait = img.naturalHeight > img.naturalWidth;
      return (entry.ready = true);
    },
    () => {
      pool.delete(photo.id);
      return false;
    });
  pool.set(photo.id, entry);
  for (const [id, old] of pool) {
    if (pool.size <= POOL_LIMIT) break;
    if (!old.ready) old.img.removeAttribute('src');
    pool.delete(id);
  }
  return entry;
}

function preload() {
  const index = state.view.indexOf(state.current);
  const order = [];
  for (let i = 1; i <= AHEAD; i++) order.push(index + i * direction);
  for (let i = 1; i <= BEHIND; i++) order.push(index - i * direction);
  for (const i of order) {
    const photo = state.view[i];
    if (photo && !photo.video) previewOf(photo);
  }
}

async function loadFull(photo) {
  if (full?.photo === photo || shown !== photo) return;
  const preview = previewOf(photo);
  await preview.done;
  const target = zoom ? Infinity : Math.max(frame.offsetWidth, frame.offsetHeight) * devicePixelRatio;
  if (shown !== photo || full?.photo === photo || target <= 1920) return;
  const img = h('img', { alt: '', draggable: false, src: imageUrl(photo, 'full') });
  const entry = (full = { photo, img, ready: false });
  renderPill();
  try {
    await img.decode();
  } catch {
    if (full === entry) entry.failed = true;
    renderPill();
    return;
  }
  if (full !== entry || shown !== photo) return;
  entry.ready = true;
  frame.append(img);
  layoutPhoto();
}

/** Pixel size of the photo at 100 %, as displayed (already rotated). */
function fullSize(photo) {
  if (full?.photo === photo && full.ready) return { w: full.img.naturalWidth, h: full.img.naturalHeight };
  const aspect = aspectOf(photo);
  const meta = state.meta.get(photo.id);
  const long = Math.max(meta?.width || 7728, meta?.height || 0);
  return aspect >= 1 ? { w: long, h: long / aspect } : { w: long * aspect, h: long };
}

function layoutPhoto() {
  if (!shown) return;
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  const aspect = shown.video ? shown.videoAspect || 16 / 9 : aspectOf(shown);
  let w = Math.min(width, height * aspect);
  let hgt = w / aspect;
  let x = (width - w) / 2;
  let y = (height - hgt) / 2;
  if (zoom) {
    const size = fullSize(shown);
    w = size.w / devicePixelRatio;
    hgt = size.h / devicePixelRatio;
    const clamp = (centre, length, room) => {
      if (length <= room) return 0.5;
      const half = room / 2 / length;
      return Math.max(half, Math.min(1 - half, centre));
    };
    zoom = { x: clamp(zoom.x, w, width), y: clamp(zoom.y, hgt, height) };
    x = Math.round(width / 2 - zoom.x * w);
    y = Math.round(height / 2 - zoom.y * hgt);
  }
  frame.style.width = `${w}px`;
  frame.style.height = `${hgt}px`;
  frame.style.transform = `translate(${x}px, ${y}px)`;
  stage.classList.toggle('zoomed', Boolean(zoom));
  renderPill();
}

function renderPill() {
  pill.hidden = !zoom;
  if (!zoom) return;
  const loading = !(full?.photo === shown && (full.ready || full.failed));
  const size = fullSize(shown);
  pill.textContent = loading ? t('loadingFull') : t('zoomLabel', Math.round(size.w), Math.round(size.h));
}

export function toggleZoom(point) {
  if (!shown) return;
  if (shown.video) {
    const video = frame.querySelector('video');
    if (video) video.paused ? video.play() : video.pause();
    return;
  }
  if (zoom) {
    lastPoint = zoom;
    zoom = null;
  } else {
    zoom = point || { ...lastPoint };
  }
  layoutPhoto();
  if (zoom) {
    clearTimeout(dwell);
    loadFull(shown);
  }
}

/** @returns {boolean} true when there was a zoom to leave */
export function leaveZoom() {
  if (!zoom) return false;
  toggleZoom();
  return true;
}

function onPointerDown(event) {
  if (event.button !== 0 || !shown || shown.video || !frame.contains(event.target)) return;
  const start = { x: event.clientX, y: event.clientY };
  const origin = zoom && { ...zoom };
  const box = frame.getBoundingClientRect();
  let dragged = false;
  stage.setPointerCapture(event.pointerId);
  const move = (e) => {
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (!dragged && Math.hypot(dx, dy) < 4) return;
    dragged = true;
    if (!origin) return;
    stage.classList.add('dragging');
    zoom = { x: origin.x - dx / box.width, y: origin.y - dy / box.height };
    layoutPhoto();
  };
  const finish = (e) => {
    stage.removeEventListener('pointermove', move);
    stage.removeEventListener('pointerup', finish);
    stage.removeEventListener('pointercancel', finish);
    stage.classList.remove('dragging');
    if (dragged || e.type === 'pointercancel') return;
    if (zoom) return toggleZoom();
    // Keep the clicked spot under the pointer.
    const point = { x: (start.x - box.left) / box.width, y: (start.y - box.top) / box.height };
    const size = fullSize(shown);
    const area = stage.getBoundingClientRect();
    toggleZoom({
      x: point.x - ((start.x - area.left - area.width / 2) * devicePixelRatio) / size.w,
      y: point.y - ((start.y - area.top - area.height / 2) * devicePixelRatio) / size.h,
    });
  };
  stage.addEventListener('pointermove', move);
  stage.addEventListener('pointerup', finish);
  stage.addEventListener('pointercancel', finish);
}

function onWheel(event) {
  if (!zoom) return;
  event.preventDefault();
  zoom = { x: zoom.x + event.deltaX / frame.offsetWidth, y: zoom.y + event.deltaY / frame.offsetHeight };
  layoutPhoto();
}

export function toggleInfo() {
  infoVisible = !infoVisible;
  panel.hidden = !infoVisible;
  renderDetails();
}

function renderDetails() {
  if (!shown) return;
  const meta = state.meta.get(shown.id);
  title.replaceChildren(h('span.name', null, shown.name), h('span.time', null, formatStamp(shown.time)));
  film.replaceChildren(...filmLine(meta).map((part, i) => h(i ? 'span.film-detail' : 'span.film-name', null, part)));
  exposure.textContent = exposureLine(meta).join('  ·  ');
  if (infoVisible) panel.replaceChildren(...infoPanel(shown, meta));
  if (meta || shown.metaRequested) return;
  // The background run may not have reached this photo yet.
  const photo = shown;
  photo.metaRequested = true;
  window.ft.getMeta(photo.id).then((result) => {
    if (!result || state.byId.get(photo.id) !== photo) return;
    if (!state.meta.has(photo.id)) state.meta.set(photo.id, result);
    if (shown === photo) {
      renderDetails();
      layoutPhoto();
    }
  }, () => {});
}

function renderPosition() {
  position.textContent = t('items', state.view.indexOf(state.current) + 1, state.view.length);
}

function renderMarks() {
  if (!shown) return;
  const mark = markOf(shown);
  stage.classList.toggle('rejected', Boolean(mark.reject));
  const chips = markChips(mark);
  if (mark.reject) chips[0].append(t('rejected'));
  if (mark.keep) chips[0].append(t('kept'));
  if (shown.shiftMin) chips.push(h('span.chip.chip-quiet', null, icon('clock'), t('shifted', formatShift(shown.shiftMin))));
  if (isBackedUp(shown)) chips.push(h('span.chip.chip-quiet', null, icon('disk'), t('backedUp')));
  if (isStaged(shown)) chips.push(h('span.chip.chip-quiet', null, icon('cloud'), t('staged')));
  marksBox.replaceChildren(...chips);
}

function clearStrip() {
  stripTiles.clear();
  stripTrack.replaceChildren();
}

/** The filmstrip keeps the current photo in the centre and only holds the tiles that fit. */
function renderStrip() {
  const height = strip.clientHeight;
  const width = Math.round(height * 1.5);
  const pitch = width + STRIP_GAP;
  const index = state.view.indexOf(state.current);
  const reach = Math.ceil(strip.clientWidth / 2 / pitch) + 1;
  const wanted = new Set();
  for (let i = Math.max(0, index - reach); i <= Math.min(state.view.length - 1, index + reach); i++) {
    const photo = state.view[i];
    wanted.add(photo);
    let tile = stripTiles.get(photo);
    if (!tile) {
      tile = createTile(photo, { caption: false });
      tile.addEventListener('click', () => {
        const delta = state.view.indexOf(photo) - state.view.indexOf(state.current);
        setCurrent(photo, Math.sign(delta));
      });
      stripTiles.set(photo, tile);
      stripTrack.append(tile);
    } else {
      updateTile(tile);
    }
    tile.style.width = `${width}px`;
    tile.style.height = `${height}px`;
    tile.style.transform = `translateX(${Math.round(strip.clientWidth / 2 + (i - index) * pitch - width / 2)}px)`;
  }
  for (const [photo, tile] of stripTiles) {
    if (wanted.has(photo)) continue;
    tile.remove();
    stripTiles.delete(photo);
  }
}
