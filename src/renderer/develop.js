// The "Develop" view: the camera develops the RAW file, the page only shows and asks. Every change leads to a small
// picture first and to a full-size one for the 100 % window once the preview has settled.
import { change, fitLook, HEIF_NEEDS, heifProblem, styleOf } from '../core/look.mjs';
import { createPanel, panelGroup } from './develop-panel.js';
import { h, icon, onDrag, openDialog } from './dom.js';
import { canister } from './films.js';
import { changeFolder, shortPath } from './finish.js';
import { exposureLine, trimmed } from './format.js';
import { t } from './i18n.js';
import { lookSheet, settingName } from './look-text.js';
import { askName } from './prompt.js';
import { clearSelection, emit, imageUrl, on, setCurrent, setMode, state } from './state.js';
import { createZoom } from './zoom.js';

const { ft } = window;
const OPEN_DELAY_MS = 400; // browsing through the filmstrip must not upload every photo
const CHANGE_DELAY_MS = 180;
const DETAIL_DELAY_MS = 450;
const SHOT_WIDTH = 126;
const FULL_LONG = 7728; // long side of the full-size picture, which is what 100 % refers to
/** Texts for the state of the camera and for what is being developed. */
const STEP_TEXT = {
  searching: 'camSearching', uploading: 'camUploading', ready: 'camReady', halted: 'camHalted', preview: 'working', detail: 'workingDetail',
};
/** Why there is no HEIF, and the button that changes it. */
const HEIF_TEXT = { clarity: ['heifClarity', 'clarityZero'], 'colour-space': ['heifSpace', 'useSrgb'] };

const root = document.getElementById('develop');
let toast = () => {};
let photo = null;
let camera = { state: 'idle' };
let problem = null; // { code, reason, powerCycle } shown on the stage
let request = 0; // identifies the newest thing asked of the camera
let timer = 0;
let working = null; // 'preview' | 'detail'
let spot = { x: 0.5, y: 0.5 }; // centre of the 100 % window in the photo
let marked = null; // the part of the photo that window shows
let sharp = null; // the full-size picture of what the stage shows, once decoded
let showsBefore = false;
let exporting = false;
let looks = [];
let panel = null;

const pill = h('div.camera-pill');
const title = h('div.loupe-title');
const frame = h('div.dev-photo');
const marker = h('i.detail-marker', { hidden: true });
const notice = h('div.dev-notice', { hidden: true });
const bar = h('div.working-bar', { hidden: true });
const beforeLabel = h('div.before-label', { hidden: true });
const zoomPill = h('button.zoom-pill', { hidden: true, onclick: () => zoom.toFit() });
const stage = h('div.dev-stage', null, frame, marker, bar, beforeLabel, zoomPill, notice);
const statusLeft = h('span');
const statusRight = h('span.dim');
const track = h('div.dev-track');
const strip = h('div.dev-strip', { onscroll: drawStrip }, track);
const detailPill = h('span.detail-pill');
const detail = h('div.detail', null, detailPill);
const looksBox = h('div.look-chips');
const notesBox = h('div.look-notes', { hidden: true });
const conflict = h('div.conflict', { hidden: true });
const formatBox = h('div.segments');
const folderLine = h('div.folder-line');
const developButton = h('button.primary', { onclick: developCurrent });
const applyButton = h('button', { onclick: openBatch });
let zoom, beforeButton, resetButton, applyHint; // have texts, and the language is not known while this file loads

/** @returns {{ asShot: object | null, edits: object, wish: object | null, notes: object[], format?: string, preview?: object, detail?: object, before?: object, done?: boolean, failed?: boolean }} what is known and wanted; a new scan brings new photos */
const shotOf = (p) => (p.shot ??= { asShot: null, edits: {}, wish: null, notes: [] });
const current = () => (photo ? shotOf(photo) : null);
const rawPhotos = () => state.view.filter((p) => p.raw);
const selected = () => rawPhotos().filter((p) => state.selection.has(p.id));
const formatOf = (shot) => shot?.format || state.settings.developFormat;
const picture = (src, props) => h('img', { alt: '', draggable: false, src, ...props });
const isMac = () => state.env.platform === 'darwin';
const isUsable = () => isMac() && state.settings.developAccepted;

// ---- Start and end -----------------------------------------------------------------------------------------------

export function initDevelop(options) {
  toast = options.toast;
  panel = createPanel(setValue);
  const release = () => showBefore(false);
  beforeButton = h('button.before-button', {
    title: t('beforeHint'), onpointerdown: () => showBefore(true), onpointerup: release, onpointerleave: release, onpointercancel: release,
  }, t('before'));
  resetButton = h('button', { title: t('resetAllHint'), onclick: () => replaceLook({}) }, t('resetAll'));
  applyHint = h('p.note.apply-hint', null, t('applyHint'));
  strip.addEventListener('wheel', (event) => { if (!event.deltaX) strip.scrollLeft += event.deltaY; }, { passive: true });

  root.append(
    h('header.loupe-top', null,
      h('div.dev-top-left', null, h('button.quiet', { onclick: () => setMode('grid') }, icon('back'), t('grid')), pill),
      title,
      h('div.loupe-right', null, beforeButton, h('button.quiet', { onclick: () => setMode('library'), title: `${t('libraryTitle')} (L)` }, icon('film'), t('library')))),
    h('div.dev-body', null,
      h('div.dev-left', null, stage, h('div.dev-status', null, statusLeft, statusRight), strip),
      h('aside.dev-panel', null,
        detail,
        h('div.dev-scroll', null,
          panelGroup('gLooks', h('button.link', { onclick: () => setMode('library') }, t('browseLibrary')), looksBox, notesBox,
            h('div.look-buttons', null, resetButton, h('button', { onclick: saveCurrentLook }, t('saveLook')))),
          panel.groups,
          panelGroup('gOutput', null,
            h('div.setting', null, h('span.setting-name', null, t('format')), formatBox),
            panel.control('colour-space'),
            folderLine)),
        h('footer.dev-actions', null, conflict, developButton, applyButton, applyHint))));

  const pickSpot = (event) => {
    const { x, y } = zoom.pointAt(event);
    moveSpot(x, y);
  };
  zoom = createZoom({ stage, frame, margin: 40, isOn: () => Boolean(imageIn(frame)), onDraw: drawZoom, onClick: pickSpot, onPress: pickSpot });
  frame.addEventListener('dblclick', (event) => zoom.toggle(event));
  zoomPill.title = `${t('zoomFitHint')} (0)`;
  onDrag(detail, (press) => {
    const { offsetWidth: width, offsetHeight: height } = imageIn(detail) || {};
    const { x, y } = spot;
    return (event) => { if (width && height) moveSpot(x - (event.clientX - press.clientX) / width, y - (event.clientY - press.clientY) / height); };
  });
  const active = (...draw) => () => { if (state.mode === 'develop') draw.forEach((fn) => fn()); };
  new ResizeObserver(active(layout)).observe(stage);
  on('mode', (mode) => (mode === 'develop' ? enter() : leave(mode)));
  on('photos', () => { photo = null; });
  on('current', show);
  on('selection', active(drawStrip, drawActions));
  on('meta', active(drawTitle, drawStrip));
  ft.on('develop', (event) => {
    camera = event;
    if (event.error?.powerCycle && !problem) setProblem(event.error);
    active(drawCamera)();
  });
  // While a batch runs its dialog stays. Refusing 'cancel' alone is not enough: Chromium lets a page do that only once.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && exporting && document.querySelector('dialog.batch')) event.preventDefault();
  }, true);
}

async function enter() {
  looks = (await ft.getLibrary()).looks;
  if (state.mode !== 'develop') return;
  if (isMac() && !state.settings.developAccepted && !(await askConsent())) return setMode('grid');
  const photos = rawPhotos();
  if (!photos.includes(state.current)) {
    const index = state.view.indexOf(state.current);
    setCurrent(state.view.slice(Math.max(index, 0)).find((p) => p.raw) || photos.at(-1)); // calls show()
  }
  show();
}

function leave(mode) {
  forgetRequest();
  showBefore(false);
  // The library is a side trip; everywhere else the camera is free for other programs.
  if (mode === 'library') return;
  photo = null;
  problem = null;
  clearFrame();
  detail.replaceChildren(detailPill);
  if (isMac()) ft.developClose();
}

async function askConsent() {
  const accept = async () => {
    Object.assign(state.settings, await ft.setSettings({ developAccepted: true }));
    dialog.close();
  };
  const dialog = h('dialog.sheet.consent', null,
    h('header', null, h('h2', null, t('noticeTitle')), h('p.dim', null, t('noticeLead'))),
    h('div.sheet-body', null, h('ul', null, t('noticePoints').map((point) => h('li', null, point)))),
    h('footer', null, h('button', { onclick: () => dialog.close() }, t('cancel')), h('button.primary', { onclick: accept }, t('noticeAccept'))));
  await openDialog(dialog);
  return state.settings.developAccepted;
}

// ---- Photo and camera --------------------------------------------------------------------------------------------

function show() {
  if (state.mode !== 'develop') return;
  const next = state.current?.raw ? state.current : null;
  const isNew = next !== photo;
  photo = next;
  if (isNew) {
    forgetRequest();
    if (!problem?.powerCycle) problem = null;
    spot = { x: 0.5, y: 0.5 };
    zoom.reset();
    scrollToCurrent();
  }
  drawAll();
  if (isNew && isUsable()) drawPicture();
  ask(isNew ? OPEN_DELAY_MS : 0);
}

function forgetRequest() {
  clearTimeout(timer);
  working = null;
  return ++request;
}

/** Asks the camera for whatever the current photo needs. Only the newest request counts. */
function ask(delay) {
  if (!photo || !isUsable() || problem) return;
  clearTimeout(timer);
  const own = ++request;
  timer = setTimeout(() => work(own), delay);
}

async function work(own) {
  const { id } = photo;
  const shot = current();
  /** The answer of the camera, or null when there is nothing to go on with. */
  const answer = async (step, call) => {
    working = step;
    drawStatus();
    const result = await call;
    if (own !== request) return null;
    working = null;
    if (!result.error && !result.superseded) return result;
    if (result.error) setProblem(result.error);
    else drawStatus();
    return null;
  };
  const opened = await answer('preview', ft.developOpen(id));
  if (!opened) return;
  shot.asShot = opened.asShot;
  if (shot.wish) takeWish(shot);
  drawPanel();

  const { edits } = shot;
  const preview = await answer('preview', ft.developRender(id, 'preview', edits));
  if (!preview) return;
  Object.assign(shot, { preview, detail: null }, !Object.keys(edits).length && { before: preview });
  drawStatus();
  await drawPicture();
  if (own !== request) return;
  await new Promise((resolve) => setTimeout(resolve, DETAIL_DELAY_MS));
  if (own !== request) return;

  const full = await answer('detail', ft.developRender(id, 'detail', edits));
  if (!full) return;
  shot.detail = full;
  drawStatus();
  drawDetail();
}

function setProblem(error) {
  problem = error;
  forgetRequest();
  if (state.mode === 'develop') drawAll();
}

async function retry() {
  if (problem?.powerCycle) await ft.developReset();
  problem = null;
  drawAll();
  ask(0);
}

// ---- Looks -------------------------------------------------------------------------------------------------------

function setValue(key, value) {
  const shot = current();
  if (!shot?.asShot) return;
  if (key === 'wb' && value === 'kelvin') [key, value] = ['kelvin', shot.edits.kelvin || '5000'];
  const next = change(shot.edits, shot.asShot, key, value);
  if (JSON.stringify(next) !== JSON.stringify(shot.edits)) replaceLook(next);
}

function replaceLook(edits) {
  const shot = current();
  if (!shot) return;
  Object.assign(shot, { edits, notes: [], wish: null, done: false, failed: false });
  drawPanel();
  drawStrip();
  ask(CHANGE_DELAY_MS);
}

function takeWish(shot) {
  const { look, notes } = fitLook(shot.wish, shot.asShot);
  Object.assign(shot, { edits: look, notes, wish: null });
}

/** A saved look or recipe for the current photo. The exposure correction belongs to the photo and stays. */
export function applyLook(look, name) {
  if (!state.current?.raw) setCurrent(rawPhotos()[0]);
  if (!state.current?.raw) return;
  const shot = shotOf(state.current);
  const push = shot.edits['push-pull'];
  Object.assign(shot, { wish: { ...(push && { 'push-pull': push }), ...look }, done: false, failed: false, preview: null, detail: null });
  if (shot.asShot) takeWish(shot);
  toast(t('applied', name));
  if (state.mode !== 'develop') return setMode('develop');
  drawPanel();
  drawStrip();
  ask(0);
}

async function saveCurrentLook() {
  const shot = current();
  if (!shot?.asShot) return;
  const name = await askName(t('saveTitle'));
  if (!name) return;
  try {
    const saved = await ft.saveLook(name, styleOf(shot.edits, shot.asShot));
    looks.push(saved);
    drawLooks();
    toast(t('savedLook', saved.name), 'keep');
  } catch {
    toast(t('lookFailed'), 'reject');
  }
}

// ---- Output ------------------------------------------------------------------------------------------------------

const conflictOf = (shot) => (shot?.asShot && formatOf(shot) === 'heif' ? heifProblem(shot.edits, shot.asShot) : null);

/** Why it cannot become a HEIF, and both ways out. */
const conflictContent = (key, jpegLabel, useJpeg, set) => [
  icon('warn'), h('p', null, t(HEIF_TEXT[key][0])), h('button', { onclick: useJpeg }, t(jpegLabel)),
  h('button', { onclick: () => set(key, HEIF_NEEDS[key]) }, t(HEIF_TEXT[key][1])),
];

const folderContent = (changed) => [
  h('span.path', { title: state.settings.developDir }, shortPath(state.settings.developDir)),
  h('button.link', { onclick: async () => { if (await changeFolder('developDir')) changed(); } }, t('change')),
];

const tagWarning = (warnings) => warnings.length > 0 && t('tagWarning', [...new Set(warnings)].map(settingName).join(', '));
const noteLines = (notes) => [...new Set(notes.map((note) => t('noteTexts')[note.reason](note)))];

async function exportPhotos(photos, look, format) {
  exporting = true;
  const failed = (error) => ({ done: [], failed: [], error: { code: 'unknown', reason: error.message } });
  const result = await ft.developExport(photos.map((p) => p.id), look, format).catch(failed);
  exporting = false;
  return result;
}

async function developCurrent() {
  const shot = current();
  if (!shot?.asShot || exporting || conflictOf(shot)) return;
  const running = exportPhotos([photo], shot.edits, formatOf(shot));
  drawActions();
  const result = await running;
  const [done] = result.done;
  const error = result.error || result.failed[0]?.error;
  Object.assign(shot, { done: Boolean(done), failed: Boolean(error) });
  if (done) toast([t('developed', done.file.split('/').pop()), tagWarning(done.warnings)].filter(Boolean).join('. '), 'keep', done.warnings.length ? 6000 : undefined);
  else if (error?.powerCycle) setProblem(error);
  else toast([t('developFailed'), error && problemTextOf(error)].filter(Boolean).join(': '), 'reject', 6000);
  drawActions();
  drawStrip();
}

function openBatch() {
  const shot = current();
  const photos = selected();
  if (!shot?.asShot || photos.length < 2 || exporting) return;
  let style = styleOf(shot.edits, shot.asShot);
  let format = state.settings.developFormat;
  const dialog = h('dialog.sheet.batch', { oncancel: (event) => { if (exporting) event.preventDefault(); } });
  const fill = (heading, lead, body, ...buttons) =>
    dialog.replaceChildren(h('header', null, h('h2', null, heading), lead && h('p.dim', null, lead)), body, h('footer', null, buttons));
  const line = (...content) => h('p.result-line.dim', null, content);

  const summary = () => {
    const blocked = format === 'heif' && heifProblem(style, { look: HEIF_NEEDS });
    fill(t('batchTitle', photos.length), t('batchLead'), h('div.sheet-body', null,
      h('div.batch-look', null, canister(style.film || null), lookSheet(style)),
      h('div.batch-line', null, h('span.dim', null, t('format')), format === 'heif' ? 'HEIF (.HIF)' : 'JPEG (.JPG)'),
      h('div.batch-line', null, h('span.dim', null, t('target')), folderContent(summary)),
      blocked && h('div.conflict', null, conflictContent(blocked, 'allAsJpeg', () => { format = 'jpeg'; summary(); }, (key, value) => {
        style = { ...style, [key]: value };
        summary();
      }))),
    h('button', { onclick: () => dialog.close() }, t('cancel')), h('button.primary', { disabled: Boolean(blocked), onclick: start }, t('batchStart')));
  };

  const start = async () => {
    const progress = h('progress', { max: photos.length, value: 0 });
    const count = h('p', null, t('progress', 0, photos.length));
    const file = h('p.file', null, photos[0].name);
    const stop = h('button', {
      onclick: () => {
        stop.disabled = true;
        file.textContent = t('batchCancelling');
        ft.developCancel();
      },
    }, t('cancel'));
    fill(t('batchRunning'), t('batchNote'), h('div.sheet-body.running', null, progress, count, file), stop);
    const off = ft.on('developProgress', (event) => {
      const p = state.byId.get(event.id);
      progress.value = event.done;
      count.textContent = t('progress', event.done, event.total);
      if (event.state !== 'running') Object.assign(shotOf(p), { done: event.state === 'done', failed: event.state === 'failed' });
      else if (!stop.disabled) file.textContent = p.name;
      drawStrip();
    });
    const result = await exportPhotos(photos, style, format);
    off();
    // The photos keep the look they were developed with, as a starting point.
    for (const { id } of result.done) {
      const other = shotOf(state.byId.get(id));
      if (other !== shot) Object.assign(other, { wish: { ...style }, edits: {}, preview: null, detail: null, asShot: null });
    }
    showResult(result);
  };

  const showResult = ({ done, failed, cancelled, error }) => {
    const broken = error || failed.find((f) => f.error.powerCycle)?.error;
    if (broken?.powerCycle) setProblem(broken);
    if (cancelled) ask(0);
    const left = photos.length - done.length - failed.length;
    const notDone = failed.length > 0 && t('batchFailed', failed.length);
    fill(t(cancelled ? 'resultAborted' : broken || notDone ? 'resultFailed' : 'resultOk'), null, h('div.sheet-body', null,
      h('p.result-line', null, icon('keep'), t('batchDone', done.length)),
      left > 0 && !broken && line(t('batchLeft', left)),
      [tagWarning(done.flatMap((d) => d.warnings)), broken && notDone, ...noteLines(done.flatMap((d) => d.notes))].filter(Boolean).map((text) => line(text)),
      broken && h('div.warning', null, icon('warn'), h('span', null, broken.powerCycle ? `${t('restartTitle')}. ${t('slotHalted')}` : problemTextOf(broken))),
      !broken && notDone && h('details.problems', { open: true }, h('summary', null, icon('warn'), notDone),
        h('ul', null, failed.map((f) => h('li', null, h('strong', null, f.name), h('span.dim', null, problemTextOf(f.error))))))),
    done.length > 0 && h('button', { onclick: () => ft.reveal('develop') }, t('showFolder')), h('button.primary', { onclick: () => dialog.close() }, t('done')));
    drawStrip();
  };

  summary();
  openDialog(dialog).then(drawAll);
}

function problemTextOf({ code, reason }) {
  if (code === 'apps') reason = reason.split(',').map((name) => t('appNames')[name] || name).join(', ');
  const heif = code === 'refused' && reason.startsWith('heif:') && HEIF_TEXT[reason.slice(5)];
  if (heif) return t(heif[0]);
  const text = t('problems')[code];
  return typeof text === 'function' ? text(reason) : text || t('unknownError');
}

// ---- Drawing -----------------------------------------------------------------------------------------------------

function drawAll() {
  for (const draw of [drawTitle, drawCamera, drawNotice, drawLooks, drawPanel, drawStrip, layout]) draw();
}

function drawTitle() {
  const photos = rawPhotos();
  title.replaceChildren(...(photo ? [h('span.name', null, photo.name), h('span', null, t('items', photos.indexOf(photo) + 1, photos.length))] : []));
  statusRight.textContent = exposureLine(photo ? state.meta.get(photo.id) : {}).join('   ');
}

function drawCamera() {
  const text = isMac() ? t(STEP_TEXT[camera.state] || 'camIdle', camera.model, camera.firmware) : t('macOnly');
  pill.dataset.state = camera.state;
  pill.replaceChildren(h('i.lamp'), text, isMac() && state.env.simulatedCamera ? h('span.simulated', null, t('camSimulated')) : '');
  drawStatus();
}

function drawNotice() {
  const content = noticeContent();
  notice.hidden = !content;
  if (content) notice.replaceChildren(h('div.notice-box', null, content));
}

function noticeContent() {
  if (!isMac()) return [h('h2', null, t('macOnly')), h('p', null, t('problems').platform)];
  if (!photo) return [h('p', null, t('noRawPhotos')), h('button', { onclick: () => setMode('grid') }, t('grid'))];
  if (!problem) return null;
  const isPhoto = ['raf', 'photo', 'refused'].includes(problem.code);
  const [heading, text, label] = problem.powerCycle ? [t('restartTitle'), t('restartText'), t('restarted')]
    : [t(isPhoto ? 'photoTitle' : 'problemTitle'), problemTextOf(problem), t('retry')];
  return [icon('warn'), h('h2', null, heading), h('p', null, text), h('button.primary', { onclick: retry }, label)];
}

function drawStatus() {
  const preview = current()?.preview;
  const step = ['uploading', 'searching'].includes(camera.state) ? camera.state : working;
  bar.hidden = !step || Boolean(problem);
  if (!photo || problem) statusLeft.textContent = '';
  else if (step) statusLeft.textContent = t(STEP_TEXT[step]);
  else if (!preview) statusLeft.textContent = t('previewEmbedded');
  else statusLeft.textContent = tagWarning(preview.warnings) || t('previewCamera', preview.ms && `${trimmed(preview.ms / 1000)} s`);
  drawDetailPill();
}

function drawLooks() {
  looksBox.replaceChildren(...looks.map(({ look, name }) => h('button.look-chip', { onclick: () => applyLook(look, name), title: name }, canister(look.film || null), h('span', null, name))));
  looksBox.hidden = !looks.length;
}

function drawPanel() {
  const shot = current() || { edits: {}, asShot: null, notes: [] };
  panel.update(shot);
  resetButton.disabled = !Object.keys(shot.edits).length;
  notesBox.hidden = !shot.notes.length;
  notesBox.replaceChildren(...noteLines(shot.notes).map((text) => h('p', null, icon('info'), text)));
  drawActions();
}

function drawActions() {
  const shot = current();
  const format = formatOf(shot);
  formatBox.replaceChildren(...['heif', 'jpeg'].map((name) => h(`button${name === format ? '.active' : ''}`, { onclick: () => chooseFormat(name) }, name.toUpperCase())));
  folderLine.replaceChildren(h('span.setting-name', null, t('target')), ...folderContent(drawActions));
  const reason = conflictOf(shot);
  conflict.hidden = !reason;
  if (reason) conflict.replaceChildren(...conflictContent(reason, 'asJpeg', () => { shot.format = 'jpeg'; drawActions(); }, setValue));
  const ready = Boolean(shot?.asShot) && !exporting && !problem;
  developButton.disabled = !ready || Boolean(reason);
  developButton.textContent = exporting ? t('developing') : `${t('developPhoto')} · ${format.toUpperCase()}`;
  const count = selected().length;
  applyButton.hidden = count < 2;
  applyButton.disabled = !ready;
  applyButton.textContent = t('applyTo', count);
  applyHint.hidden = count > 1 || rawPhotos().length < 2;
}

async function chooseFormat(format) {
  delete current()?.format;
  Object.assign(state.settings, await ft.setSettings({ developFormat: format }));
  drawActions();
}

const imageIn = (box) => box.querySelector('img');
const srcOf = (developed) => `ft://develop/${developed.token}`;
const shownPicture = () => current()?.[showsBefore ? 'before' : 'preview'];

function clearFrame() {
  frame.replaceChildren();
  sharp = null;
  marker.hidden = zoomPill.hidden = true;
}

async function drawPicture() {
  if (!photo) return clearFrame();
  const own = photo;
  const shown = shownPicture();
  const img = picture(shown ? srcOf(shown) : imageUrl(own, 'preview'));
  if (!imageIn(frame) || frame.photo !== own) {
    frame.replaceChildren(picture(imageUrl(own, 'thumb'), { onload: layout }));
    sharp = null;
    frame.photo = own;
    drawDetail();
  }
  await img.decode().catch(() => {});
  if (photo !== own || shownPicture() !== shown) return;
  if (!img.naturalWidth) {
    if (!shown || !showsBefore) return;
    current().before = null;
    return drawPicture();
  }
  frame.replaceChildren(img);
  sharp = null;
  layout();
  drawDetail();
}

function layout() {
  const img = imageIn(frame);
  if (img?.naturalWidth) zoom.resize(fullSize(img));
  layoutDetail();
}

/** Size on the screen at 100 %. */
function fullSize({ naturalWidth, naturalHeight }) {
  const scale = FULL_LONG / Math.max(naturalWidth, naturalHeight) / devicePixelRatio;
  return { width: naturalWidth * scale, height: naturalHeight * scale };
}

/** Follows every movement of the main picture. */
function drawZoom(isMoving) {
  if (!imageIn(frame)) return;
  const scale = zoom.scale();
  const text = zoom.isZoomed() ? `${Math.round(scale * 100)} %` : t('zoomFit');
  if (zoomPill.textContent !== text) zoomPill.textContent = text;
  zoomPill.hidden = false;
  drawMarker();
  // The full-size picture goes on top of the preview, in the same place, when the preview has too few pixels.
  if (!isMoving && sharp && !sharp.isConnected && scale * FULL_LONG > longSide(imageIn(frame))) frame.append(sharp);
}

const longSide = ({ naturalWidth, naturalHeight }) => Math.max(naturalWidth, naturalHeight);

function drawMarker() {
  const box = !marker.hidden && marked && zoom.boxOf(marked);
  if (!box) return;
  const { left, top, width, height } = box;
  Object.assign(marker.style, { transform: `translate(${left}px, ${top}px)`, width: `${width}px`, height: `${height}px` });
}

/** The 100 % window: the enlarged preview at once, the full-size picture on top of it as soon as it is there. */
async function drawDetail() {
  const own = photo;
  const developed = showsBefore ? null : current()?.detail;
  const base = imageIn(frame)?.cloneNode();
  const put = (img, isSharp) => {
    detail.replaceChildren(img, detailPill);
    detail.isSharp = isSharp;
    layoutDetail();
  };
  if (!base) return detail.replaceChildren(detailPill);
  put(base, false);
  if (!developed) return;
  const full = picture(srcOf(developed));
  await full.decode().catch(() => {});
  if (photo !== own || showsBefore || current()?.detail !== developed || !full.naturalWidth) return;
  put(full, true);
  sharp = picture(srcOf(developed)); // a clone would bring the position in the 100 % window along
  layout();
}

function moveSpot(x, y) {
  spot = { x, y };
  layoutDetail();
}

function layoutDetail() {
  const img = imageIn(detail);
  marker.hidden = !img?.naturalWidth || !photo;
  if (!marker.hidden) {
    const { width, height } = fullSize(img);
    const half = { x: detail.clientWidth / 2 / width, y: detail.clientHeight / 2 / height };
    spot = { x: Math.max(half.x, Math.min(1 - half.x, spot.x)), y: Math.max(half.y, Math.min(1 - half.y, spot.y)) };
    Object.assign(img.style, { width: `${width}px`, height: `${height}px`, left: `${(half.x - spot.x) * width}px`, top: `${(half.y - spot.y) * height}px` });
    marked = { x: spot.x - half.x, y: spot.y - half.y, width: half.x * 2, height: half.y * 2 };
    drawMarker();
  }
  drawDetailPill();
}

function drawDetailPill() {
  detail.classList.toggle('blurred', !detail.isSharp);
  detailPill.textContent = t(detail.isSharp ? 'detailLabel' : working ? 'workingDetail' : 'detailWaiting');
}

function showBefore(value) {
  if (showsBefore === value || (value && !photo)) return;
  showsBefore = value;
  beforeLabel.hidden = !value;
  beforeLabel.textContent = t('asShotLabel');
  beforeButton.classList.toggle('active', value);
  if (photo) drawPicture();
}

// ---- Filmstrip ---------------------------------------------------------------------------------------------------

function drawStrip() {
  const photos = rawPhotos();
  track.style.width = `${photos.length * SHOT_WIDTH}px`;
  const first = Math.max(0, Math.floor(strip.scrollLeft / SHOT_WIDTH) - 2);
  const wanted = photos.slice(first, first + Math.ceil(strip.clientWidth / SHOT_WIDTH) + 5);
  for (const el of [...track.children]) if (!wanted.includes(el.photo)) el.remove();
  const present = new Map([...track.children].map((el) => [el.photo, el]));
  for (const [i, p] of wanted.entries()) {
    const el = present.get(p) || h('div.shot', { photo: p, onclick: (event) => clickShot(p, event) },
      h('div.shot-pic', null, picture(imageUrl(p, 'thumb'))), h('span.shot-name', null, p.name), h('span.shot-chip'));
    if (!el.isConnected) track.append(el);
    el.style.left = `${(first + i) * SHOT_WIDTH}px`;
    el.classList.toggle('current', p === photo);
    el.classList.toggle('selected', state.selection.has(p.id));
    const { failed, done, wish, edits } = shotOf(p);
    const [kind, glyph] = failed ? ['Fail', 'warn'] : done ? ['Done', 'keep'] : wish || Object.keys(edits).length ? ['Look', 'develop'] : [];
    const chip = el.lastChild;
    chip.className = `shot-chip ${kind ? kind.toLowerCase() : ''}`;
    chip.title = kind ? t(`chip${kind}`) : '';
    chip.replaceChildren(...(glyph ? [icon(glyph)] : []));
  }
}

function clickShot(p, event) {
  const { selection } = state;
  if (event.metaKey || event.ctrlKey) {
    if (!selection.size && photo) selection.add(photo.id);
    if (!selection.delete(p.id)) selection.add(p.id);
    return emit('selection');
  }
  if (event.shiftKey && photo) {
    const photos = rawPhotos();
    const [from, to] = [photos.indexOf(photo), photos.indexOf(p)].sort((a, b) => a - b);
    selection.clear();
    for (const one of photos.slice(from, to + 1)) selection.add(one.id);
    return emit('selection');
  }
  // A click inside the selection only changes the photo, so the look can be judged on several of them.
  if (!selection.has(p.id)) clearSelection();
  setCurrent(p);
}

function scrollToCurrent() {
  const left = rawPhotos().indexOf(photo) * SHOT_WIDTH;
  if (left < 0) return;
  if (left < strip.scrollLeft || left + SHOT_WIDTH > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = left - strip.clientWidth / 2 + SHOT_WIDTH / 2;
}

// ---- Keyboard ----------------------------------------------------------------------------------------------------

/** @returns {boolean} whether the key was used */
export function developKey(event, key) {
  if (key === 'Escape') zoom.isZoomed() ? zoom.toFit() : setMode('grid');
  else if (event.target.closest?.('input, select')) return false;
  else if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const photos = rawPhotos();
    setCurrent(photos[photos.indexOf(photo) + (key === 'ArrowLeft' ? -1 : 1)]);
  } else if (key === 'b') showBefore(true);
  else if (key === 'l') setMode('library');
  else return zoom.key(key);
  return true;
}
export const developKeyUp = (key) => { if (key === 'b') showBefore(false); };
