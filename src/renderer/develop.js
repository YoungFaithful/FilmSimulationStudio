// The "Develop" view: the camera develops the RAW file, the page only shows and asks. Every change leads to a small
// picture first and to a full-size one for the 100 % window once the preview has settled.
import { change, fitLook, heifProblem, styleOf } from '../core/look.mjs';
import { createPanel, panelGroup } from './develop-panel.js';
import { h, icon } from './dom.js';
import { canister } from './films.js';
import { changeFolder, shortPath } from './finish.js';
import { exposureLine } from './format.js';
import { getLocale, t } from './i18n.js';
import { lookSheet, settingName } from './look-text.js';
import { askName } from './prompt.js';
import { clearSelection, emit, imageUrl, on, setCurrent, setMode, state } from './state.js';

const { ft } = window;
const OPEN_DELAY_MS = 400; // browsing through the filmstrip must not upload every photo
const CHANGE_DELAY_MS = 180;
const DETAIL_DELAY_MS = 450;
const SHOT_WIDTH = 126;

const root = document.getElementById('develop');
const shots = new Map(); // photo id -> what is known and wanted, see shotOf()
let toast = () => {};
let photo = null;
let camera = { state: 'idle' };
let problem = null; // { code, reason, powerCycle } shown on the stage
let request = 0; // identifies the newest thing asked of the camera
let timer = 0;
let working = null; // 'preview' | 'detail'
let spot = { x: 0.5, y: 0.5 }; // centre of the 100 % window in the photo
let showsBefore = false;
let exporting = false;
let looks = [];
let panel = null;

const pill = h('div.camera-pill');
const title = h('div.loupe-title');
const beforeButton = h('button.before-button');
const frame = h('div.dev-photo');
const marker = h('i.detail-marker', { hidden: true });
const notice = h('div.dev-notice', { hidden: true });
const bar = h('div.working-bar', { hidden: true });
const beforeLabel = h('div.before-label', { hidden: true });
const stage = h('div.dev-stage', null, frame, bar, beforeLabel, notice);
const statusLeft = h('span');
const statusRight = h('span.dim');
const strip = h('div.dev-strip');
const track = h('div.dev-track');
const detail = h('div.detail');
const detailPill = h('span.detail-pill');
const looksBox = h('div.look-chips');
const notesBox = h('div.look-notes', { hidden: true });
const resetButton = h('button');
const conflict = h('div.conflict', { hidden: true });
const formatBox = h('div.segments');
const folderLine = h('div.folder-line');
const developButton = h('button.primary');
const applyButton = h('button');
const applyHint = h('p.note.apply-hint');

/** @returns {{ asShot: object | null, edits: object, wish: object | null, notes: object[], format?: string, preview?: object, detail?: object, before?: object, done?: boolean, failed?: boolean }} */
function shotOf(p) {
  if (!shots.has(p.id)) shots.set(p.id, { asShot: null, edits: {}, wish: null, notes: [] });
  return shots.get(p.id);
}
const current = () => (photo ? shotOf(photo) : null);
const rawPhotos = () => state.view.filter((p) => p.raw);
const selected = () => rawPhotos().filter((p) => state.selection.has(p.id));
const formatOf = (shot) => shot.format || state.settings.developFormat;
const pictureUrl = (picture) => `ft://develop/${picture.token}`;
const isUsable = () => state.env.platform === 'darwin' && state.settings.developAccepted;

// ---- Start and end -----------------------------------------------------------------------------------------------

export function initDevelop(options) {
  toast = options.toast;
  panel = createPanel(setValue);
  // Texts that depend on the language, which is not known while this file loads.
  beforeButton.textContent = t('before');
  beforeButton.title = t('beforeHint');
  resetButton.textContent = t('resetAll');
  resetButton.title = t('resetAllHint');
  applyHint.textContent = t('applyHint');
  const hold = (value) => () => showBefore(value);
  beforeButton.addEventListener('pointerdown', hold(true));
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) beforeButton.addEventListener(type, hold(false));
  resetButton.addEventListener('click', () => replaceLook({}));
  developButton.addEventListener('click', developCurrent);
  applyButton.addEventListener('click', openBatch);
  detail.append(detailPill);
  strip.append(track);
  strip.addEventListener('scroll', drawStrip);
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

  frame.addEventListener('pointerdown', onStagePointer);
  detail.addEventListener('pointerdown', onDetailPointer);
  new ResizeObserver(() => { if (state.mode === 'develop') layout(); }).observe(stage);
  on('mode', (mode) => {
    if (mode === 'develop') enter();
    else leave(mode);
  });
  on('photos', () => { shots.clear(); photo = null; });
  on('current', () => { if (state.mode === 'develop') show(); });
  on('selection', () => { if (state.mode === 'develop') { drawStrip(); drawActions(); } });
  on('meta', () => { if (state.mode === 'develop') { drawTitle(); drawStrip(); } });
  ft.on('develop', (event) => {
    camera = event;
    if (event.error?.powerCycle && !problem) setProblem(event.error);
    if (state.mode === 'develop') drawCamera();
  });
}

async function enter() {
  looks = (await ft.getLibrary()).looks;
  if (state.mode !== 'develop') return;
  if (state.env.platform === 'darwin' && !state.settings.developAccepted && !(await askConsent())) return setMode('grid');
  const photos = rawPhotos();
  if (!photos.includes(state.current)) {
    const index = state.view.indexOf(state.current);
    const next = state.view.slice(Math.max(index, 0)).find((p) => p.raw) || photos.at(-1);
    if (next) setCurrent(next); // calls show()
  }
  show();
}

function leave(mode) {
  clearTimeout(timer);
  request++;
  working = null;
  showBefore(false);
  // The library is a side trip; everywhere else the camera is free for other programs.
  if (mode === 'library') return;
  photo = null;
  problem = null;
  frame.replaceChildren();
  detail.replaceChildren(detailPill);
  if (state.env.platform === 'darwin') ft.developClose();
}

function askConsent() {
  return new Promise((resolve) => {
    let accepted = false;
    const dialog = h('dialog.sheet.consent', { onclose: () => { dialog.remove(); resolve(accepted); } },
      h('header', null, h('h2', null, t('noticeTitle')), h('p.dim', null, t('noticeLead'))),
      h('div.sheet-body', null, h('ul', null, t('noticePoints').map((point) => h('li', null, point)))),
      h('footer', null, h('button', { onclick: () => dialog.close() }, t('cancel')),
        h('button.primary', {
          onclick: async () => {
            Object.assign(state.settings, await ft.setSettings({ developAccepted: true }));
            accepted = true;
            dialog.close();
          },
        }, t('noticeAccept'))));
    document.body.append(dialog);
    dialog.showModal();
  });
}

// ---- Photo and camera --------------------------------------------------------------------------------------------

function show() {
  if (state.mode !== 'develop') return;
  const next = state.current?.raw ? state.current : null;
  const isNew = next !== photo;
  photo = next;
  if (isNew) {
    clearTimeout(timer);
    request++;
    working = null;
    if (!problem?.powerCycle) problem = null;
    spot = { x: 0.5, y: 0.5 };
    scrollToCurrent();
  }
  drawAll();
  if (isNew && isUsable()) drawPicture();
  if (!photo || !isUsable() || problem) return;
  ask(isNew ? OPEN_DELAY_MS : 0);
}

/** Asks the camera for whatever the current photo needs. Only the newest request counts. */
function ask(delay) {
  clearTimeout(timer);
  const own = ++request;
  timer = setTimeout(() => work(own), delay);
}

async function work(own) {
  const { id } = photo;
  const shot = current();
  const isOld = () => own !== request;
  const finished = (result) => {
    if (isOld()) return true;
    if (result.superseded) {
      setWorking(null);
      return true;
    }
    if (!result.error) return false;
    working = null;
    setProblem(result.error);
    return true;
  };
  setWorking('preview');
  const opened = await ft.developOpen(id);
  if (finished(opened)) return;
  shot.asShot = opened.asShot;
  if (shot.wish) takeWish(shot);
  drawPanel();

  const { edits } = shot;
  const preview = await ft.developRender(id, 'preview', edits);
  if (finished(preview)) return;
  shot.preview = preview;
  shot.detail = null;
  if (!Object.keys(edits).length) shot.before = preview;
  setWorking(null);
  await drawPicture();
  if (isOld()) return;
  await new Promise((resolve) => setTimeout(resolve, DETAIL_DELAY_MS));
  if (isOld()) return;

  setWorking('detail');
  const full = await ft.developRender(id, 'detail', edits);
  if (finished(full)) return;
  shot.detail = full;
  setWorking(null);
  drawDetail();
}

function setWorking(value) {
  working = value;
  drawStatus();
}

function setProblem(error) {
  problem = error;
  request++;
  clearTimeout(timer);
  working = null;
  if (state.mode === 'develop') drawAll();
}

async function retry() {
  if (problem?.powerCycle) await ft.developReset();
  problem = null;
  drawAll();
  if (photo) ask(0);
}

// ---- Looks -------------------------------------------------------------------------------------------------------

function setValue(key, value) {
  const shot = current();
  if (!shot?.asShot) return;
  if (key === 'wb' && value === 'kelvin') [key, value] = ['kelvin', shot.edits.kelvin || '5000'];
  const next = change(shot.edits, shot.asShot, key, value);
  if (JSON.stringify(next) === JSON.stringify(shot.edits)) return;
  replaceLook(next);
}

function replaceLook(edits, notes = []) {
  const shot = current();
  if (!shot) return;
  Object.assign(shot, { edits, notes, wish: null, done: false, failed: false });
  drawPanel();
  drawStrip();
  if (isUsable() && !problem) ask(CHANGE_DELAY_MS);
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
  shot.wish = { ...(push && { 'push-pull': push }), ...look };
  Object.assign(shot, { done: false, failed: false, preview: null, detail: null });
  if (shot.asShot) takeWish(shot);
  toast(t('applied', name));
  if (state.mode !== 'develop') return setMode('develop');
  drawPanel();
  drawStrip();
  if (isUsable() && !problem) ask(0);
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

const conflictOf = (shot) => (shot.asShot && formatOf(shot) === 'heif' ? heifProblem(shot.edits, shot.asShot) : null);

async function developCurrent() {
  const shot = current();
  if (!shot?.asShot || exporting || conflictOf(shot)) return;
  const own = photo;
  exporting = true;
  drawActions();
  const result = await ft.developExport([own.id], shot.edits, formatOf(shot)).catch((error) => ({ done: [], failed: [], error: { code: 'unknown', reason: error.message } }));
  exporting = false;
  const [done] = result.done;
  const error = result.error || result.failed[0]?.error;
  shot.done = Boolean(done);
  shot.failed = Boolean(error);
  if (done) toast([t('developed', done.file.split('/').pop()), ...warningsOf(result)].join('. '), 'keep', done.warnings.length ? 6000 : undefined);
  else if (error?.powerCycle) setProblem(error);
  else if (error) toast(`${t('developFailed')}: ${problemTextOf(error)}`, 'reject', 6000);
  else toast(t('developFailed'), 'reject', 6000);
  drawActions();
  drawStrip();
}

function warningsOf(result) {
  const names = [...new Set(result.done.flatMap((d) => d.warnings))].map(settingName);
  return names.length ? [t('tagWarning', names.join(', '))] : [];
}

function openBatch() {
  const shot = current();
  const photos = selected();
  if (!shot?.asShot || photos.length < 2 || exporting) return;
  let style = styleOf(shot.edits, shot.asShot);
  let format = state.settings.developFormat;
  let running = false;
  const dialog = h('dialog.sheet.batch');
  dialog.addEventListener('cancel', (event) => { if (running) event.preventDefault(); });
  const holdEscape = (event) => { if (running && event.key === 'Escape') event.preventDefault(); };
  document.addEventListener('keydown', holdEscape, true);
  dialog.addEventListener('close', () => { document.removeEventListener('keydown', holdEscape, true); dialog.remove(); drawAll(); });

  const summary = () => {
    const blocked = format === 'heif' && heifProblem(style, { look: { clarity: '0', 'colour-space': 'srgb' } });
    dialog.replaceChildren(
      h('header', null, h('h2', null, t('batchTitle', photos.length)), h('p.dim', null, t('batchLead'))),
      h('div.sheet-body', null,
        h('div.batch-look', null, canister(style.film || null), lookSheet(style)),
        h('div.batch-line', null, h('span.dim', null, t('format')), formatName(format)),
        h('div.batch-line', null, h('span.dim', null, t('target')), h('span.path', { title: state.settings.developDir }, shortPath(state.settings.developDir)),
          h('button.link', { onclick: async () => { if (await changeFolder('developDir')) summary(); } }, t('change'))),
        blocked && h('div.conflict', null, icon('warn'), h('p', null, t(blocked === 'clarity' ? 'heifClarity' : 'heifSpace')),
          h('button', { onclick: () => { format = 'jpeg'; summary(); } }, t('allAsJpeg')),
          h('button', { onclick: () => { style = { ...style, ...(blocked === 'clarity' ? { clarity: '0' } : { 'colour-space': 'srgb' }) }; summary(); } }, t(blocked === 'clarity' ? 'clarityZero' : 'useSrgb')))),
      h('footer', null, h('button', { onclick: () => dialog.close() }, t('cancel')),
        h('button.primary', { disabled: Boolean(blocked), onclick: start }, t('batchStart'))));
  };

  const start = async () => {
    running = exporting = true;
    const progress = h('progress', { max: photos.length, value: 0 });
    const line = h('p', null, t('progress', 0, photos.length));
    const file = h('p.file', null, photos[0].name);
    const stop = h('button', {
      onclick: () => {
        stop.disabled = true;
        file.textContent = t('batchCancelling');
        ft.developCancel();
      },
    }, t('cancel'));
    dialog.replaceChildren(h('header', null, h('h2', null, t('batchRunning')), h('p.dim', null, t('batchNote'))),
      h('div.sheet-body.running', null, progress, line, file), h('footer', null, stop));
    const off = ft.on('developProgress', (event) => {
      const p = state.byId.get(event.id);
      progress.value = event.done;
      line.textContent = t('progress', event.done, event.total);
      if (event.state === 'running' && !stop.disabled) file.textContent = p?.name || '';
      if (p && event.state !== 'running') Object.assign(shotOf(p), { done: event.state === 'done', failed: event.state === 'failed' });
      drawStrip();
    });
    const ids = photos.map((p) => p.id);
    const result = await ft.developExport(ids, style, format).catch((error) => ({ done: [], failed: [], error: { code: 'unknown', reason: error.message } }));
    off();
    running = exporting = false;
    // The photos keep the look they were developed with, as a starting point.
    for (const { id } of result.done) {
      const other = shotOf(state.byId.get(id));
      if (other !== shot) Object.assign(other, { wish: { ...style }, edits: {}, preview: null, detail: null, asShot: null });
    }
    finished(result);
  };

  const finished = (result) => {
    const broken = result.error || result.failed.find((f) => f.error.powerCycle)?.error;
    if (broken?.powerCycle) setProblem(broken);
    if (result.cancelled && !problem && photo) ask(0);
    const left = photos.length - result.done.length - result.failed.length;
    const notes = new Map(result.done.flatMap((d) => d.notes).map((note) => [`${note.reason}|${note.to ?? ''}`, note]));
    dialog.replaceChildren(
      h('header', null, h('h2', null, t(result.cancelled ? 'resultAborted' : broken || result.failed.length ? 'resultFailed' : 'resultOk'))),
      h('div.sheet-body', null,
        h('p.result-line', null, icon('keep'), t('batchDone', result.done.length)),
        left > 0 && !broken && h('p.result-line.dim', null, t('batchLeft', left)),
        warningsOf(result).map((text) => h('p.result-line.dim', null, text)),
        broken && result.failed.length > 0 && h('p.result-line.dim', null, t('batchFailed', result.failed.length)),
        [...notes.values()].map((note) => h('p.result-line.dim', null, t('noteTexts')[note.reason](note))),
        broken && h('div.warning', null, icon('warn'), h('span', null, broken.powerCycle ? `${t('restartTitle')}. ${t('slotHalted')}` : problemTextOf(broken))),
        !broken && result.failed.length > 0 && h('details.problems', { open: true }, h('summary', null, icon('warn'), t('batchFailed', result.failed.length)),
          h('ul', null, result.failed.map((f) => h('li', null, h('strong', null, f.name), h('span.dim', null, problemTextOf(f.error))))))),
      h('footer', null, result.done.length > 0 && h('button', { onclick: () => ft.reveal('develop') }, t('showFolder')), h('button.primary', { onclick: () => dialog.close() }, t('done'))));
    drawStrip();
  };

  summary();
  document.body.append(dialog);
  dialog.showModal();
}

const formatName = (format) => (format === 'heif' ? 'HEIF (.HIF)' : 'JPEG (.JPG)');

function problemTextOf({ code, reason }) {
  const texts = t('problems');
  if (code === 'apps') return texts.apps(reason.split(',').map((name) => t('appNames')[name] || name).join(', '));
  if (code === 'refused' && reason === 'heif:clarity') return t('heifClarity');
  if (code === 'refused' && reason === 'heif:colour-space') return t('heifSpace');
  const text = texts[code];
  return typeof text === 'function' ? text(reason) : text || t('unknownError');
}

// ---- Drawing -----------------------------------------------------------------------------------------------------

function drawAll() {
  drawTitle();
  drawCamera();
  drawNotice();
  drawStatus();
  drawLooks();
  drawPanel();
  drawStrip();
  layout();
}

function drawTitle() {
  const photos = rawPhotos();
  title.replaceChildren(...(photo ? [h('span.name', null, photo.name), h('span', null, t('items', photos.indexOf(photo) + 1, photos.length))] : []));
  const meta = photo && state.meta.get(photo.id);
  statusRight.textContent = meta ? exposureLine(meta).join('   ') : '';
}

function drawCamera() {
  const text = {
    searching: () => t('camSearching'), uploading: () => t('camUploading'), ready: () => t('camReady', camera.model, camera.firmware), halted: () => t('camHalted'),
  }[camera.state]?.() || t('camIdle');
  pill.dataset.state = camera.state;
  pill.replaceChildren(h('i.lamp'), text, state.env.simulatedCamera && h('span.simulated', null, t('camSimulated')) || '');
  if (state.env.platform !== 'darwin') pill.replaceChildren(h('i.lamp'), t('macOnly'));
  drawStatus();
}

function drawNotice() {
  const content = noticeContent();
  notice.hidden = !content;
  if (content) notice.replaceChildren(h('div.notice-box', null, content));
}

function noticeContent() {
  if (state.env.platform !== 'darwin') return [h('h2', null, t('macOnly')), h('p', null, t('problems').platform)];
  if (!photo) return [h('p', null, t('noRawPhotos')), h('button', { onclick: () => setMode('grid') }, t('grid'))];
  if (!problem) return null;
  if (problem.powerCycle) return [icon('warn'), h('h2', null, t('restartTitle')), h('p', null, t('restartText')), h('button.primary', { onclick: retry }, t('restarted'))];
  const isPhoto = ['raf', 'photo', 'refused'].includes(problem.code);
  return [icon('warn'), h('h2', null, t(isPhoto ? 'photoTitle' : 'problemTitle')), h('p', null, problemTextOf(problem)), h('button.primary', { onclick: retry }, t('retry'))];
}

function drawStatus() {
  const shot = current();
  const busy = working || (camera.state === 'uploading' || camera.state === 'searching');
  bar.hidden = !busy || Boolean(problem);
  const ms = shot?.preview?.ms && `${new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 1 }).format(shot.preview.ms / 1000)} s`;
  const warnings = shot?.preview?.warnings || [];
  statusLeft.textContent = !shot || problem ? '' : camera.state === 'searching' ? t('camSearching') : camera.state === 'uploading' ? t('camUploading')
    : working === 'preview' ? t('working') : working === 'detail' ? t('workingDetail')
      : warnings.length ? t('tagWarning', warnings.map(settingName).join(', ')) : shot.preview ? t('previewCamera', ms) : t('previewEmbedded');
  drawDetailPill();
}

function drawLooks() {
  looksBox.replaceChildren(...looks.map((look) => h('button.look-chip', { onclick: () => applyLook(look.look, look.name), title: look.name }, canister(look.look.film || null), h('span', null, look.name))));
  looksBox.hidden = !looks.length;
}

function drawPanel() {
  const shot = current() || { edits: {}, asShot: null, notes: [] };
  panel.update(shot);
  resetButton.disabled = !Object.keys(shot.edits).length;
  notesBox.hidden = !shot.notes.length;
  const reasons = new Map(shot.notes.map((note) => [note.reason, note]));
  notesBox.replaceChildren(...[...reasons.values()].map((note) => h('p', null, icon('info'), t('noteTexts')[note.reason](note))));
  drawActions();
}

function drawActions() {
  const shot = current();
  const format = shot ? formatOf(shot) : state.settings.developFormat;
  formatBox.replaceChildren(...['heif', 'jpeg'].map((name) => h(`button${name === format ? '.active' : ''}`, { onclick: () => chooseFormat(name) }, name.toUpperCase())));
  folderLine.replaceChildren(h('span.setting-name', null, t('target')), h('span.path', { title: state.settings.developDir }, shortPath(state.settings.developDir)),
    h('button.link', { onclick: async () => { if (await changeFolder('developDir')) drawActions(); } }, t('change')));
  const reason = shot && conflictOf(shot);
  conflict.hidden = !reason;
  if (reason) {
    const [key, value, label, text] = reason === 'clarity' ? ['clarity', '0', 'clarityZero', 'heifClarity'] : ['colour-space', 'srgb', 'useSrgb', 'heifSpace'];
    conflict.replaceChildren(icon('warn'), h('p', null, t(text)),
      h('button', { onclick: () => { shot.format = 'jpeg'; drawActions(); } }, t('asJpeg')), h('button', { onclick: () => setValue(key, value) }, t(label)));
  }
  const ready = Boolean(shot?.asShot) && !exporting && !problem;
  developButton.disabled = !ready || Boolean(reason);
  developButton.textContent = exporting ? t('developing') : `${t('developPhoto')} · ${format === 'heif' ? 'HEIF' : 'JPEG'}`;
  const count = selected().length;
  applyButton.hidden = count < 2;
  applyButton.disabled = !ready;
  applyButton.textContent = t('applyTo', count);
  applyHint.hidden = count > 1 || rawPhotos().length < 2;
}

async function chooseFormat(format) {
  const shot = current();
  if (shot) delete shot.format;
  Object.assign(state.settings, await ft.setSettings({ developFormat: format }));
  drawActions();
}

function shownPicture() {
  const shot = current();
  return showsBefore ? shot?.before : shot?.preview;
}

async function drawPicture() {
  if (!photo) return frame.replaceChildren();
  const own = photo;
  const picture = shownPicture();
  const img = h('img', { alt: '', draggable: false, src: picture ? pictureUrl(picture) : imageUrl(own, 'preview') });
  if (!frame.querySelector('img') || frame.photo !== own) {
    frame.replaceChildren(h('img', { alt: '', draggable: false, src: imageUrl(own, 'thumb'), onload: layout }), marker);
    frame.photo = own;
    drawDetail();
  }
  await img.decode().catch(() => {});
  if (photo !== own || shownPicture() !== picture) return;
  if (!img.naturalWidth) {
    if (!picture || !showsBefore) return;
    current().before = null;
    return drawPicture();
  }
  frame.replaceChildren(img, marker);
  layout();
  drawDetail();
}

const imageOf = () => frame.querySelector('img');

function layout() {
  const img = imageOf();
  if (img?.naturalWidth) {
    const space = 20;
    const scale = Math.min((stage.clientWidth - 2 * space) / img.naturalWidth, (stage.clientHeight - 2 * space) / img.naturalHeight);
    frame.style.width = `${Math.round(img.naturalWidth * scale)}px`;
    frame.style.height = `${Math.round(img.naturalHeight * scale)}px`;
  }
  layoutDetail();
}

/** The 100 % window: the enlarged preview at once, the full-size picture on top of it as soon as it is there. */
async function drawDetail() {
  const own = photo;
  const shot = current();
  const picture = showsBefore ? null : shot?.detail;
  const base = imageOf()?.cloneNode();
  if (!base) return detail.replaceChildren(detailPill);
  detail.replaceChildren(base, detailPill);
  detail.isSharp = false;
  layoutDetail();
  if (!picture) return;
  const full = h('img', { alt: '', draggable: false, src: pictureUrl(picture) });
  await full.decode().catch(() => {});
  if (photo !== own || showsBefore || current()?.detail !== picture || !full.naturalWidth) return;
  detail.replaceChildren(full, detailPill);
  detail.isSharp = true;
  layoutDetail();
}

function layoutDetail() {
  const img = detail.querySelector('img');
  marker.hidden = !img?.naturalWidth || !photo;
  if (marker.hidden) return drawDetailPill();
  const long = 7728;
  const scale = long / Math.max(img.naturalWidth, img.naturalHeight) / devicePixelRatio;
  const width = img.naturalWidth * scale;
  const height = img.naturalHeight * scale;
  const half = { x: detail.clientWidth / 2 / width, y: detail.clientHeight / 2 / height };
  spot = { x: Math.max(half.x, Math.min(1 - half.x, spot.x)), y: Math.max(half.y, Math.min(1 - half.y, spot.y)) };
  Object.assign(img.style, { width: `${width}px`, height: `${height}px`, left: `${detail.clientWidth / 2 - spot.x * width}px`, top: `${detail.clientHeight / 2 - spot.y * height}px` });
  Object.assign(marker.style, { left: `${(spot.x - half.x) * 100}%`, top: `${(spot.y - half.y) * 100}%`, width: `${half.x * 200}%`, height: `${half.y * 200}%` });
  drawDetailPill();
}

function drawDetailPill() {
  detail.classList.toggle('blurred', !detail.isSharp);
  detailPill.textContent = detail.isSharp ? t('detailLabel') : working ? t('workingDetail') : t('detailWaiting');
}

/** Follows the pointer while the button is down. */
function follow(event, element, move) {
  if (event.button !== 0) return;
  element.setPointerCapture(event.pointerId);
  const end = () => {
    element.removeEventListener('pointermove', move);
    element.removeEventListener('pointerup', end);
    element.removeEventListener('pointercancel', end);
  };
  element.addEventListener('pointermove', move);
  element.addEventListener('pointerup', end);
  element.addEventListener('pointercancel', end);
}

function onStagePointer(event) {
  const move = (e) => {
    const box = frame.getBoundingClientRect();
    spot = { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height };
    layoutDetail();
  };
  move(event);
  follow(event, frame, move);
}

function onDetailPointer(event) {
  const img = detail.querySelector('img');
  const { offsetWidth: width, offsetHeight: height } = img || {};
  if (!width || !height) return;
  const start = { x: event.clientX, y: event.clientY, spot: { ...spot } };
  follow(event, detail, (e) => {
    spot = { x: start.spot.x - (e.clientX - start.x) / width, y: start.spot.y - (e.clientY - start.y) / height };
    layoutDetail();
  });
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
  const last = Math.min(photos.length, first + Math.ceil(strip.clientWidth / SHOT_WIDTH) + 5);
  const wanted = new Map(photos.slice(first, last).map((p, i) => [p.id, { p, index: first + i }]));
  for (const el of [...track.children]) if (!wanted.has(el.photoId) || el.scan !== state.source?.scan) el.remove();
  const present = new Map([...track.children].map((el) => [el.photoId, el]));
  for (const [id, { p, index }] of wanted) {
    let el = present.get(id);
    if (!el) {
      el = h('div.shot', { onclick: (event) => clickShot(p, event) }, h('div.shot-pic', null, h('img', { alt: '', draggable: false, src: imageUrl(p, 'thumb') })), h('span.shot-name', null, p.name), h('span.shot-chip'));
      el.photoId = id;
      el.scan = state.source.scan;
      track.append(el);
    }
    el.style.left = `${index * SHOT_WIDTH}px`;
    el.classList.toggle('current', p === photo);
    el.classList.toggle('selected', state.selection.has(id));
    const shot = shots.get(id);
    const [kind, glyph] = !shot ? [] : shot.failed ? ['Fail', 'warn'] : shot.done ? ['Done', 'keep'] : shot.wish || Object.keys(shot.edits).length ? ['Look', 'develop'] : [];
    const chip = el.lastChild;
    chip.className = `shot-chip ${kind ? kind.toLowerCase() : ''}`;
    chip.title = kind ? t(`chip${kind}`) : '';
    chip.replaceChildren(...(glyph ? [icon(glyph)] : []));
  }
}

function clickShot(p, event) {
  const photos = rawPhotos();
  if (event.metaKey || event.ctrlKey) {
    if (!state.selection.size && photo) state.selection.add(photo.id);
    if (!state.selection.delete(p.id)) state.selection.add(p.id);
    return emit('selection');
  }
  if (event.shiftKey && photo) {
    const [from, to] = [photos.indexOf(photo), photos.indexOf(p)].sort((a, b) => a - b);
    state.selection.clear();
    for (const one of photos.slice(from, to + 1)) state.selection.add(one.id);
    return emit('selection');
  }
  // A click inside the selection only changes the photo, so the look can be judged on several of them.
  if (!state.selection.has(p.id)) clearSelection();
  setCurrent(p);
}

function scrollToCurrent() {
  const index = rawPhotos().indexOf(photo);
  if (index < 0) return;
  const left = index * SHOT_WIDTH;
  if (left < strip.scrollLeft || left + SHOT_WIDTH > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = left - strip.clientWidth / 2 + SHOT_WIDTH / 2;
}

// ---- Keyboard ----------------------------------------------------------------------------------------------------

/** @returns {boolean} whether the key was used */
export function developKey(event, key) {
  if (key === 'Escape') setMode('grid');
  else if (event.target.closest?.('input, select')) return false;
  else if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const photos = rawPhotos();
    const next = photos[photos.indexOf(photo) + (key === 'ArrowLeft' ? -1 : 1)];
    if (next) setCurrent(next);
  } else if (key === 'b') showBefore(true);
  else if (key === 'l') setMode('library');
  else return false;
  return true;
}
export const developKeyUp = (key) => { if (key === 'b') showBefore(false); };
