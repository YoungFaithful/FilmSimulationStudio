// Single-photo view: instant thumbnail, then the 1920 px preview, then full resolution after a short dwell.
import { can, run } from './commands.js';
import { h } from './dom.js';
import { exposureLine, filmLine, formatStamp } from './format.js';
import { t } from './i18n.js';
import { icon, type IconName } from './icons.js';
import { infoPanel } from './info.js';
import { leaveLocation, locationGroup } from './location.js';
import { aspectOf, clickSelects, faceOf, hasStep, needsHint, imageUrl, isSelected, markOf, on, setCurrent, setMode, state, videoUrl, type PagePhoto } from './state.js';
import { decisionOf } from './decision.js';
import { createTile, fitFrame, markChips, tickBox, updateTile, type Tile } from './thumb.js';
import { openTimeShift } from './timeshift.js';
import { lookLabel, versionTitle } from './versions.js';
import { zoomBar } from './view-controls.js';
import { createZoom } from './zoom.js';

const PRELOAD = [1, 2, 3, 4, 5, -1, -2]; // steps in browsing direction, most likely first
const POOL_LIMIT = 14;
const DWELL_MS = 350;
const STRIP_GAP = 6;

const root = document.getElementById('loupe')!;
interface Preview { img: HTMLImageElement; ready: boolean; /** Whether it could be decoded. */ done: Promise<boolean> }
interface FullImage { key: string; img: HTMLImageElement; ready: boolean; failed?: boolean }
const pool = new Map<string, Preview>(); // by photo and version, least recently used first
let full: FullImage | null = null; // only one, a decoded 40 MP image needs ~160 MB
let shown: PagePhoto | null = null;
let dwell: ReturnType<typeof setTimeout> | 0 = 0;
let direction = 1;
let infoVisible = false;
const stripTiles = new Map<PagePhoto, Tile>();

const stage = h('div.stage');
const frame = h('div.photo');
const pill = h('button.zoom-pill', { onclick: () => toggleZoom() });
const versionBar = h('div.version-bar.segments', { hidden: true });
const title = h('div.loupe-title');
const position = h('div.loupe-position');
const marksBox = h('div.loupe-marks');
const hint = h('p.stage-hint', { hidden: true });
const film = h('div.film-line');
const exposure = h('div.exposure-line');
/** Look and exposure in one quiet line; the action bar shows it at the left. */
export const photoLine = h('div.photo-line', { hidden: true }, film, exposure);
let tick: HTMLButtonElement;
let arrows: { button: HTMLButtonElement; delta: 1 | -1 }[] = [];
const strip = h('div.strip');
const stripTrack = h('div.strip-track');
const panel = h('aside.info', { hidden: true });
const zoom = createZoom({ stage, frame, isOn: () => Boolean(shown) && !shown!.video, onDraw: drawZoom, onClick: toggleZoom });

export function initLoupe() {
  // The same circle in the same corner as on the small pictures, and the way on where the eye is.
  tick = tickBox();
  tick.tabIndex = 0;
  tick.addEventListener('click', () => run('toggleSelect'));
  const arrow = (delta: 1 | -1, sign: IconName, name: 'previous' | 'next') => {
    const button = h(`button.stage-arrow.${name}`, { title: `${t(name)} (${delta < 0 ? '←' : '→'})`, aria: t(name), onclick: () => run(name) }, icon(sign));
    return { button, delta };
  };
  arrows = [arrow(-1, 'back', 'previous'), arrow(1, 'forward', 'next')];
  hint.textContent = t('marksHint');
  stage.append(frame, marksBox, hint, zoomBar(zoom, pill), versionBar, tick, ...arrows.map((a) => a.button));
  strip.append(stripTrack);
  root.append(
    h('header.loupe-top', null,
      h('button.quiet', { onclick: () => run('grid'), title: `${t('grid')} (Esc)` }, icon('back'), t('grid')),
      title,
      h('div.loupe-right', null, position, h('button.quiet', { onclick: toggleInfo, title: `${t('info')} (I)` }, icon('info'), t('info')))),
    h('div.loupe-body', null, stage, panel),
    h('footer.loupe-bottom', null, strip),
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
  on('versions', () => {
    if (state.mode !== 'loupe') return;
    shown = null;
    show();
  });
  on('photos', () => {
    pool.clear();
    full = shown = null;
    zoom.reset();
    direction = 1;
    stripTiles.clear();
    stripTrack.replaceChildren();
  });
  const active = (fn: () => void) => () => state.mode === 'loupe' && fn();
  on('view', active(() => {
    renderStrip();
    renderPosition();
  }));
  on('marks', active(() => {
    renderMarks();
    for (const tile of stripTiles.values()) updateTile(tile);
  }));
  on('selection', active(() => {
    stripTiles.forEach(updateTile);
    renderMarks();
  }));
  on('shifts', active(() => {
    renderDetails();
    renderMarks();
  }));
  on('meta', active(() => {
    for (const tile of stripTiles.values()) fitFrame(tile);
    renderDetails();
    renderMarks();
    layoutPhoto();
  }));
}

function leave() {
  leaveLocation();
  clearTimeout(dwell);
  zoom.reset();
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
    if (!isFull(photo)) full = null;
    renderPhoto(photo);
    renderVersions();
  }
  renderDetails();
  renderPosition();
  renderMarks();
  renderStrip();
  preload();
  if (!photo.video) dwell = setTimeout(() => loadFull(photo), zoom.isZoomed() ? 0 : DWELL_MS);
}

function renderPhoto(photo: PagePhoto) {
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
  if (isFull(photo) && full!.ready) frame.append(full!.img);
  layoutPhoto();
}

function renderVideo(photo: PagePhoto) {
  zoom.reset();
  const openButton: HTMLButtonElement = h('button', {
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

const keyOf = (photo: PagePhoto) => `${photo.id}|${faceOf(photo)}`;
/** Is that the full resolution of what the photo shows right now? */
const isFull = (photo: PagePhoto) => Boolean(full) && full!.key === keyOf(photo);

/** One button per picture of the photo: what was developed, newest first, and the original. */
function renderVersions() {
  const photo = shown!;
  versionBar.hidden = !photo.versions.length;
  const button = (id: string | null, label: string, title: string) => h(`button${faceOf(photo) === id ? '.active' : ''}`, {
    title, onclick: () => {
      photo.face = id;
      shown = null;
      show();
    },
  }, label);
  versionBar.replaceChildren(...photo.versions.map((v) => button(v.id, lookLabel(v.look), versionTitle(v))), button(null, t('original'), photo.files[0]!.name));
}

/** Preview image from the pool; creating it starts loading and decoding. */
function previewOf(photo: PagePhoto): Preview {
  const key = keyOf(photo);
  let entry = pool.get(key);
  if (entry) {
    pool.delete(key);
    pool.set(key, entry);
    return entry;
  }
  const img = h('img', { alt: '', draggable: false, src: imageUrl(photo, 'preview') });
  entry = { img, ready: false } as Preview;
  entry.done = img.decode().then(
    () => {
      photo.portrait = img.naturalHeight > img.naturalWidth;
      return (entry.ready = true);
    },
    () => {
      pool.delete(key);
      return false;
    });
  pool.set(key, entry);
  for (const [id, old] of pool) {
    if (pool.size <= POOL_LIMIT) break;
    if (!old.ready) old.img.removeAttribute('src');
    pool.delete(id);
  }
  return entry;
}

function preload() {
  const index = state.view.indexOf(state.current!);
  for (const steps of PRELOAD) {
    const photo = state.view[index + steps * direction];
    if (photo && !photo.video) previewOf(photo);
  }
}

async function loadFull(photo: PagePhoto) {
  if (isFull(photo) || shown !== photo) return;
  const key = keyOf(photo);
  const preview = previewOf(photo);
  await preview.done;
  const target = zoom.isZoomed() ? Infinity : Math.max(frame.offsetWidth, frame.offsetHeight) * devicePixelRatio;
  if (shown !== photo || key !== keyOf(photo) || isFull(photo) || target <= 1920) return;
  const img = h('img', { alt: '', draggable: false, src: imageUrl(photo, 'full') });
  const entry: FullImage = (full = { key, img, ready: false });
  renderPill();
  try {
    await img.decode();
  } catch {
    if (full === entry) entry.failed = true;
    renderPill();
    return;
  }
  if (full !== entry || shown !== photo || key !== keyOf(photo)) return;
  entry.ready = true;
  frame.append(img);
  layoutPhoto();
}

/** Pixel size of the photo at 100 %, as displayed (already rotated). */
function fullSize(photo: PagePhoto) {
  if (isFull(photo) && full!.ready) return { w: full!.img.naturalWidth, h: full!.img.naturalHeight };
  const aspect = aspectOf(photo);
  const meta = state.meta.get(photo.id);
  const long = Math.max(meta?.width || 7728, meta?.height || 0);
  return aspect >= 1 ? { w: long, h: long / aspect } : { w: long * aspect, h: long };
}

function layoutPhoto() {
  if (!shown) return;
  const { w, h: hgt } = shown.video ? { w: shown.videoAspect || 16 / 9, h: 1 } : fullSize(shown);
  zoom.resize({ width: w / devicePixelRatio, height: hgt / devicePixelRatio });
}

/** Follows every movement of the photo. */
function drawZoom(isMoving: boolean) {
  if (!shown) return;
  renderPill();
  if (isMoving || !zoom.isZoomed()) return;
  clearTimeout(dwell);
  loadFull(shown);
}

function renderPill() {
  pill.parentElement!.hidden = Boolean(shown!.video);
  const loading = !(isFull(shown!) && (full!.ready || full!.failed));
  const size = fullSize(shown!);
  const text = !zoom.isZoomed() ? t('zoomFit') : loading ? t('loadingFull') : t('zoomLabel', Math.round(zoom.scale() * 100), Math.round(size.w), Math.round(size.h));
  if (pill.textContent !== text) pill.textContent = text;
}

/** @param event a click, which stays on the same spot of the photo */
export function toggleZoom(event?: PointerEvent) {
  if (!shown) return;
  if (!shown.video) return zoom.toggle(event);
  const video = frame.querySelector('video');
  if (video) video.paused ? video.play() : video.pause();
}

/** @returns true when there was a zoom to leave */
export function leaveZoom() {
  if (!zoom.isZoomed()) return false;
  zoom.toFit();
  return true;
}

export const zoomKey = (key: string) => zoom.key(key);
export const isInfoOpen = () => infoVisible;

export function toggleInfo() {
  infoVisible = !infoVisible;
  panel.hidden = !infoVisible;
  if (!infoVisible) leaveLocation();
  renderDetails();
}

function renderDetails() {
  if (!shown) return;
  const meta = state.meta.get(shown.id);
  title.replaceChildren(h('span.name', null, shown.name), h(`button.link.time${shown.shiftMin ? '.is-shifted' : ''}`, { title: t('shiftButton'), onclick: () => { if (can('shift')) openTimeShift(); } }, formatStamp(shown.time)));
  film.replaceChildren(...filmLine(meta).map((part, i) => h(i ? 'span.film-detail' : 'span.film-name', null, part)));
  exposure.textContent = exposureLine(meta).join('  ·  ');
  if (infoVisible) panel.replaceChildren(...infoPanel(shown, meta, locationGroup(shown)));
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
  const index = state.view.indexOf(state.current!);
  position.textContent = t('items', index + 1, state.view.length);
  for (const { button, delta } of arrows) button.hidden = !state.view[index + delta];
}

function renderMarks() {
  if (!shown) return;
  const mark = markOf(shown);
  stage.classList.toggle('dropped', decisionOf(mark) === 'dropped');
  tick.ariaPressed = String(isSelected(shown));
  marksBox.replaceChildren(...markChips(mark));
  hint.hidden = !hasStep('cull') || !needsHint('marks');
}

/** The filmstrip keeps the current photo in the centre and only holds the tiles that fit. */
function renderStrip() {
  const height = strip.clientHeight;
  const width = Math.round(height * 1.5);
  const pitch = width + STRIP_GAP;
  const index = state.view.indexOf(state.current!);
  const reach = Math.ceil(strip.clientWidth / 2 / pitch) + 1;
  const wanted = new Set<PagePhoto>();
  for (let i = Math.max(0, index - reach); i <= Math.min(state.view.length - 1, index + reach); i++) {
    const photo = state.view[i]!;
    wanted.add(photo);
    let tile = stripTiles.get(photo);
    if (!tile) {
      tile = createTile(photo, { caption: false });
      tile.addEventListener('click', (event) => {
        if (clickSelects(state.view, photo, event)) return;
        const delta = state.view.indexOf(photo) - state.view.indexOf(state.current!);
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
