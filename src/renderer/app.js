import { developKey, developKeyUp, initDevelop } from './develop.js';
import { h, icon } from './dom.js';
import { setArtwork } from './films.js';
import { initFinish, openFinish } from './finish.js';
import { extendSelection, initGrid, moveRow, relayout, reveal } from './grid.js';
import { initHelp, toggleHelp } from './help.js';
import { formatShift } from './format.js';
import { setLocale, t } from './i18n.js';
import { closeLibrary, initLibrary } from './library.js';
import { initLoupe, leaveZoom, toggleInfo, toggleZoom, zoomKey } from './loupe.js';
import {
  addMeta, changeMarks, clearSelection, clearSource, FILTERS, markOf, on, redo, setCurrent, setFilter, setMode, setSource, state, step, undo,
} from './state.js';
import { initTimeShift, openTimeShift } from './timeshift.js';
import { renderWelcome } from './welcome.js';

const { ft } = window;
const FILTER_LABELS = {
  all: 'filterAll', open: 'filterOpen', rejected: 'filterRejected', raw: 'filterRaw', edit: 'filterEdit', video: 'filterVideo', new: 'filterNew',
};
const GAP_CHOICES = [5, 15, 30, 60, 120, 240];

let sources = [];
let welcomeStatus = '';
let scanRequest = 0;

// ---- Sources -----------------------------------------------------------------------------------------------------

function showWelcome(status = '') {
  welcomeStatus = status;
  clearSource();
  drawWelcome();
}

function drawWelcome() {
  renderWelcome({ sources, status: welcomeStatus, openSource, pickFolder });
}

async function pickFolder() {
  const path = await ft.chooseFolder(t('chooseTitle'));
  if (path) await openSource(path);
}

async function openSource(path) {
  const own = ++scanRequest;
  welcomeStatus = t('scanning');
  if (state.mode === 'welcome') drawWelcome();
  document.body.ariaBusy = 'true';
  try {
    const result = await ft.scan(path);
    if (own !== scanRequest) return;
    setSource(result);
    setMode('grid');
  } catch {
    if (own !== scanRequest) return;
    showWelcome(t('scanFailed'));
  }
  document.body.ariaBusy = 'false';
}

const isBusy = () => document.body.ariaBusy === 'true';
const whenIdle = (action) => () => { if (!isBusy()) action(); };

function onSources(list) {
  sources = list;
  const card = state.source?.card;
  if (card && !list.some((s) => s.path === card) && !document.querySelector('dialog[open]')) showWelcome(t('sourceGone'));
  else if (state.mode === 'welcome') drawWelcome();
}

// ---- Toolbar -----------------------------------------------------------------------------------------------------

const toolbar = document.getElementById('toolbar');
const sourceButton = h('button.quiet.source-button', { onclick: () => showWelcome() });
const chips = Object.keys(FILTERS).map((name) => {
  const chip = h('button.filter', { onclick: () => setFilter(name) });
  chip.dataset.filter = name;
  return chip;
});
const filmSelect = h('select', { onchange: (e) => { setFilter(state.filter, e.target.value); e.target.blur(); } });
const gapSelect = h('select', { onchange: (e) => { updateSettings({ groupGapMinutes: Number(e.target.value) }); e.target.blur(); } });
const sizeSlider = h('input', { type: 'range', min: 140, max: 480, step: 20 });
const statusText = h('div.grid-status');

const iconButton = (name, label, key, onclick) =>
  h('button.quiet.icon-only', { onclick, title: `${label} (${key})`, aria: label }, icon(name));

function initToolbar() {
  sizeSlider.addEventListener('input', () => {
    state.settings.thumbSize = Number(sizeSlider.value);
    relayout();
  });
  sizeSlider.addEventListener('change', () => {
    ft.setSettings({ thumbSize: state.settings.thumbSize });
    sizeSlider.blur();
  });
  sizeSlider.value = state.settings.thumbSize;
  sizeSlider.title = t('thumbSize');
  sourceButton.title = t('closeSource');
  gapSelect.title = t('gap');
  const gap = state.settings.groupGapMinutes;
  const choices = [...new Set([...GAP_CHOICES, gap])].sort((a, b) => a - b);
  gapSelect.replaceChildren(...choices.map((n) => h('option', { value: n, selected: n === gap }, t('gapMinutes', n))));
  toolbar.append(
    sourceButton,
    h('nav.filters', null, chips),
    h('div.toolbar-right', null, filmSelect, gapSelect, sizeSlider,
      iconButton('develop', t('developKey'), 'D', whenIdle(() => setMode('develop'))),
      iconButton('film', t('libraryTitle'), 'L', whenIdle(() => setMode('library'))),
      iconButton('clock', t('shiftButton'), 'T', whenIdle(openTimeShift)),
      iconButton('help', t('help'), '?', toggleHelp),
      h('button.finish-button', { onclick: whenIdle(openFinish) }, t('finish'))));
  toolbar.after(statusText);
}

async function updateSettings(patch) {
  Object.assign(state.settings, await ft.setSettings(patch));
  relayout();
  reveal();
}

function drawToolbar() {
  if (!state.source) return;
  filmSelect.value = state.film;
  sourceButton.replaceChildren(icon(state.source.card ? 'card' : 'folder'), state.source.name);
  for (const chip of chips) {
    const name = chip.dataset.filter;
    const count = state.photos.filter(FILTERS[name]).length;
    chip.classList.toggle('active', state.filter === name);
    chip.classList.toggle('zero', !count && name !== 'all');
    chip.replaceChildren(t(FILTER_LABELS[name]), h('span.count', null, count));
  }
  drawStatus();
}

function drawStatus() {
  if (!state.source) return;
  const read = state.meta.size;
  const total = state.photos.length;
  statusText.textContent = state.selection.size > 1 ? t('selected', state.selection.size) : read < total ? t('readingMeta', read, total) : '';
}

function drawFilms() {
  const films = new Map();
  for (const meta of state.meta.values()) if (meta.filmSim) films.set(meta.filmSim, (films.get(meta.filmSim) || 0) + 1);
  const signature = JSON.stringify([...films]);
  if (filmSelect.dataset.signature === signature) return;
  filmSelect.dataset.signature = signature;
  const names = [...films.keys()].sort((a, b) => a.localeCompare(b));
  filmSelect.replaceChildren(
    h('option', { value: '' }, t('allFilms')),
    ...names.map((name) => h('option', { value: name }, `${name} (${films.get(name)})`)));
  filmSelect.value = state.film;
  filmSelect.hidden = !names.length;
}

// ---- Marks -------------------------------------------------------------------------------------------------------

const toastBox = document.getElementById('toast');
let toastTimer = 0;
function toast(text, kind = '', duration = 1400) {
  toastBox.textContent = text;
  toastBox.className = `visible ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastBox.className = ''), duration);
}

const targets = () =>
  state.mode === 'grid' && state.selection.size > 1 ? state.view.filter((p) => state.selection.has(p.id)) : [state.current];

function announce(photos, label, kind) {
  if (photos.length > 1) toast(t('toastMany', label, photos.length), kind);
  else if (state.mode === 'loupe') toast(`${photos[0].name} · ${label}`, kind);
}

function decide(name) {
  const photos = targets();
  if (state.selection.size === 1) clearSelection();
  const before = state.current;
  const other = name === 'reject' ? 'keep' : 'reject';
  changeMarks(photos, (mark) => {
    delete mark[other];
    return { ...mark, [name]: true };
  });
  announce(photos, t(name === 'reject' ? 'rejected' : 'kept'), name);
  if (photos.length === 1 && state.current === before) step(1);
}

function clearMarks() {
  const photos = targets();
  changeMarks(photos, () => ({}));
  announce(photos, t('cleared'));
}

function toggleFlag(name) {
  const all = targets();
  const photos = all.filter((p) => (name === 'raw' ? p.raw && p.image : !p.video || p.raw || p.image));
  if (!photos.length) {
    if (name === 'edit') return toast(t('noEditVideo'));
    return toast(t(all[0].raw ? 'rawAnyway' : 'noRaw'));
  }
  const enable = !photos.every((p) => markOf(p)[name]);
  changeMarks(photos, (mark) => {
    if (enable) mark[name] = true;
    else delete mark[name];
    return mark;
  });
  announce(photos, t(name === 'raw' ? (enable ? 'rawTaken' : 'rawOff') : enable ? 'edit' : 'editOff'), enable ? name : '');
}

// ---- Keyboard ----------------------------------------------------------------------------------------------------

function browse(delta, event) {
  const next = state.view[state.view.indexOf(state.current) + delta];
  if (!next) return;
  if (state.mode === 'grid' && event.shiftKey) return extendSelection(next);
  clearSelection();
  setCurrent(next, Math.sign(delta));
}

function browseRow(delta, event) {
  if (state.mode === 'loupe') return browse(delta, event);
  const next = moveRow(delta);
  if (!next) return;
  if (event.shiftKey) return extendSelection(next);
  clearSelection();
  setCurrent(next, delta);
}

const KEYS = {
  ArrowLeft: (e) => browse(-1, e),
  ArrowRight: (e) => browse(1, e),
  ArrowUp: (e) => browseRow(-1, e),
  ArrowDown: (e) => browseRow(1, e),
  Home: () => { clearSelection(); setCurrent(state.view[0], 1); },
  End: () => { clearSelection(); setCurrent(state.view.at(-1), -1); },
  Enter: () => setMode(state.mode === 'grid' ? 'loupe' : 'grid'),
  Escape: () => {
    if (state.mode === 'loupe') {
      if (!leaveZoom()) setMode('grid');
    } else clearSelection();
  },
  ' ': () => (state.mode === 'grid' ? setMode('loupe') : toggleZoom()),
  z: () => (state.mode === 'grid' ? setMode('loupe') : toggleZoom()),
  t: () => openTimeShift(),
  d: () => setMode('develop'),
  l: () => setMode('library'),
  i: () => { if (state.mode === 'loupe') toggleInfo(); },
  ...Object.fromEntries(['+', '=', '-', '0'].map((key) => [key, () => { if (state.mode === 'loupe') zoomKey(key); }])),
};
// Holding one of these down must not run through the card.
const MARK_KEYS = {
  x: () => decide('reject'),
  Delete: () => decide('reject'),
  Backspace: () => decide('reject'),
  p: () => decide('keep'),
  u: clearMarks,
  f: () => toggleFlag('raw'),
  e: () => toggleFlag('edit'),
};

async function onKey(event) {
  if (document.querySelector('dialog[open]')) {
    if (event.key === '?' && document.querySelector('dialog.help[open]')) toggleHelp();
    return;
  }
  if (isBusy()) return;
  if (state.mode === 'welcome') {
    if (event.key === '?') toggleHelp();
    if (event.key.toLowerCase() === 'l') setMode('library');
    return;
  }
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (state.mode === 'develop' || state.mode === 'library') {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (key === '?') toggleHelp();
    else if (state.mode === 'develop') {
      if (developKey(event, key)) event.preventDefault();
    } else if (key === 'Escape') closeLibrary();
    else if (key === 'd' && state.source) setMode('develop');
    return;
  }
  if (event.metaKey || event.ctrlKey) {
    if (key === 'z') {
      event.preventDefault();
      try {
        const done = await (event.shiftKey ? redo() : undo());
        toast(t(!done ? 'nothingToUndo' : event.shiftKey ? 'redone' : 'undone'));
      } catch {
        toast(t('shiftFailed'));
      }
    }
    return;
  }
  if (event.altKey) return;
  if (key === '?') return toggleHelp();
  const mark = MARK_KEYS[key];
  const action = mark || KEYS[key];
  if (!action || (!state.current && key !== 'Escape')) return;
  event.preventDefault();
  if (mark && event.repeat) return;
  action(event);
}

// ---- Start -------------------------------------------------------------------------------------------------------

function showMode(mode) {
  document.getElementById('welcome').hidden = mode !== 'welcome';
  document.getElementById('browser').hidden = mode !== 'grid';
  for (const name of ['loupe', 'develop', 'library']) document.getElementById(name).hidden = mode !== name;
}

async function start() {
  state.env = await ft.init();
  state.settings = state.env.settings;
  setLocale(state.env.locale);
  document.body.classList.add(`platform-${state.env.platform}`);
  document.body.classList.toggle('fullscreen', state.env.fullscreen);

  // Registered first, so the views are visible and measurable when their own listeners run.
  on('mode', showMode);
  initToolbar();
  initGrid();
  initLoupe();
  setArtwork((await ft.getLibrary()).art); // before anything draws a canister
  initDevelop({ toast });
  initLibrary({ toast });
  initHelp();
  initTimeShift((count, minutes) => {
    if (count) toast(minutes ? t('shiftDone', count, formatShift(minutes)) : t('shiftCleared'));
  }, () => toast(t('shiftFailed')));
  initFinish(({ ejected }) => (ejected ? showWelcome() : openSource(state.source.root)));
  for (const event of ['photos', 'view', 'marks']) on(event, drawToolbar);
  on('photos', drawFilms);
  on('meta', () => {
    drawFilms();
    drawStatus();
  });
  on('selection', drawStatus);
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', (event) => developKeyUp(event.key.toLowerCase()));
  window.addEventListener('blur', () => developKeyUp('b'));
  document.addEventListener('close', () => onSources(sources), true);
  // Buttons keep no focus, so Space and Enter always act on the photo.
  document.addEventListener('click', (e) => {
    if (!e.target.closest('dialog, #welcome')) e.target.closest('button')?.blur();
  });

  ft.on('meta', addMeta);
  ft.on('sources', onSources);
  ft.on('fullscreen', (value) => document.body.classList.toggle('fullscreen', value));
  ft.on('command', (name) => {
    if (document.querySelector('dialog[open]')) return;
    if (name === 'open') pickFolder();
    if (name === 'help') toggleHelp();
    if (name === 'library') setMode('library');
    if (!state.source || isBusy()) return;
    if (name === 'develop') setMode('develop');
    if (state.mode !== 'grid' && state.mode !== 'loupe') return;
    if (name === 'shift') openTimeShift();
    if (name === 'finish') openFinish();
  });

  sources = await ft.listSources();
  showMode('welcome');
  drawWelcome();
  const cards = sources.filter((s) => s.isCard);
  const first = state.env.openOnStart || (cards.length === 1 ? cards[0].path : null);
  if (first) await openSource(first);
}

start();
