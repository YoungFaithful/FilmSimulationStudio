import type { CommandName, MenuEntry } from '../shared/ipc.js';
import type { FlowStep, Source } from '../shared/types.js';
import { commandButton, initActionBar, PHOTO_MENU } from './actionbar.js';
import { about, defineCommands, isTyping, popupMenu, run, runFromMenu, syncMenu, type Command } from './commands.js';
import { decided, hasExtraRaw, isTakenBack, type Decision } from './decision.js';
import { initCamera, leaveChoice } from './camera.js';
import { developKey, developKeyUp, initDevelop, labPhotos, labZoom, labZoomFull, showSafety } from './develop.js';
import { h } from './dom.js';
import { initTray, openShare, type ToastAction } from './drag-tray.js';
import { setArtwork } from './films.js';
import { initFinish, openFinish } from './finish.js';
import { extendSelection, initGrid, moveRow, relayout } from './grid.js';
import { initHelp, toggleHelp } from './help.js';
import { formatShift } from './format.js';
import { icon, type IconName } from './icons.js';
import { belongsToControl } from './keys.js';
import { setLocale, t } from './i18n.js';
import { initLocation } from './location.js';
import { closeLibrary, initLibrary, runExport, runImport } from './library.js';
import { initLoupe, isInfoOpen, leaveZoom, toggleInfo, toggleZoom, zoomKey } from './loupe.js';
import { askFlow, firstRun, openSettings } from './setup.js';
import {
  addMeta, canRedo, canUndo, changeMarks, clearSelection, clearSource, clickedPhotos, emit, faceOf, FILTERS, hasStep, hintDone, keyPhotos, markOf, on, redo, selectAll, setCurrent, setFilter, setMode,
  setSource, startRange, state, step, targetPhotos, toggleSelected, undo, updateVersions, type FilterName, type Mode, type PagePhoto,
} from './state.js';
import { initTimeShift, openTimeShift } from './timeshift.js';
import type { Tile } from './thumb.js';
import { showTour } from './tour.js';
import { createUnsavedChip } from './unsaved.js';
import { shownFilters } from './visible.js';
import { renderWelcome } from './welcome.js';

const { ft } = window;
const FILTER_LABELS = {
  all: 'filterAll', kept: 'filterKept', rejected: 'filterRejected', raw: 'filterRaw', developed: 'filterDeveloped', video: 'filterVideo', new: 'filterNew',
} as const;
const LAB_MENU: MenuEntry[] = [
  'developPhoto', 'developSelection', '-', 'copyLook', 'pasteLook', 'saveLook', 'resetLook', '-', 'toggleSelect', 'selectAll', 'selectNone', '-', 'recipes', 'adjust', 'before', 'reveal',
];

let sources: Source[] = [];
let welcomeStatus = '';
let scanRequest = 0;

// ---- Sources -----------------------------------------------------------------------------------------------------

function showWelcome(status = '') {
  welcomeStatus = status;
  clearSource();
  drawWelcome();
}

/** Ejects the card from any view. The card is closed either way: the app has let go of it before it asks the system. */
async function ejectCard() {
  ejectButton.disabled = true;
  const done = await ft.eject().then(() => true, () => false);
  ejectButton.disabled = false;
  showWelcome(t(done ? 'ejected' : 'ejectFailed'));
}

function drawWelcome() {
  renderWelcome({ sources, status: welcomeStatus, openSource, pickFolder });
}

async function pickFolder() {
  const path = await ft.chooseFolder(t('chooseTitle'));
  if (path) await openSource(path);
}

async function openSource(path: string) {
  const own = ++scanRequest;
  welcomeStatus = t('scanning');
  if (state.mode === 'welcome') drawWelcome();
  document.body.ariaBusy = 'true';
  try {
    const result = await ft.scan(path);
    if (own !== scanRequest) return;
    document.body.ariaBusy = 'false';
    setSource(result);
    if (state.mode === 'develop') emit('mode', 'develop'); // opened from the photo lab
    else setMode('grid');
  } catch {
    if (own !== scanRequest) return;
    showWelcome(t('scanFailed'));
  }
  document.body.ariaBusy = 'false';
}

const isBusy = () => document.body.ariaBusy === 'true';

function onSources(list: Source[]) {
  sources = list;
  const card = state.source?.card;
  if (card && !list.some((s) => s.path === card) && !document.querySelector('dialog[open]')) {
    const wasInCamera = inCamera(); // the card can be in the camera, which is connected in another way here
    showWelcome(t('sourceGone'));
    if (wasInCamera) setMode('camera');
  }
  else if (state.mode === 'welcome') drawWelcome();
}

// ---- Areas -------------------------------------------------------------------------------------------------------

const SELECT_MODES: Mode[] = ['grid', 'loupe'];
let lastSelectMode: Mode = 'grid';
const inSelect = () => SELECT_MODES.includes(state.mode);
const inLab = () => state.mode === 'develop' || state.mode === 'library';
const inCamera = () => state.mode === 'camera';
const toSelect = () => { if (!inSelect()) setMode(state.source ? lastSelectMode : 'welcome'); };

function initAppBar() {
  const tab = (id: string, name: CommandName, sign: IconName, label: string, key: string) => {
    const button = commandButton(name, '.area', [icon(sign), h('span', null, label)], label, key);
    button.id = id;
    return button;
  };
  const select = tab('area-select', 'areaSelect', 'grid', t('areaSelect'), '⌘1');
  const lab = tab('area-lab', 'areaLab', 'lab', t('areaLab'), '⌘2');
  const camera = tab('area-camera', 'areaCamera', 'camera', t('areaCamera'), '⌘5');
  document.getElementById('appbar')!.append(
    h('div.appbar-left', null, sourceButton, ejectButton),
    h('nav.areas', null, select, lab, camera),
    h('div.appbar-right', null, createUnsavedChip(),
      commandButton('settings', '.quiet.spoken', [icon('settings'), h('span', null, t('settingsTitle'))], t('settingsTitle'), '⌘,'),
      commandButton('help', '.quiet.spoken', [icon('help'), h('span', null, t('helpButton'))], t('helpButton'), '?')));
  return () => {
    lab.hidden = !hasStep('develop') && !inLab();
    for (const [button, isOn] of [[select, !inLab() && !inCamera()], [lab, inLab()], [camera, inCamera()]] as const) {
      button.classList.toggle('active', isOn);
      button.ariaPressed = String(isOn);
    }
    sourceButton.hidden = !state.source;
    ejectButton.hidden = !state.source?.card;
    if (state.source) sourceButton.replaceChildren(icon(state.source.card ? 'card' : 'folder'), h('span', null, state.source.name));
  };
}

// ---- Heading line of the overview: the day at the left (grid.ts), what is shown at the right -----------------------------

const toolbar = document.getElementById('toolbar')!;
const sourceButton = h('button.quiet.source-button', { onclick: () => run('changeSource') });
const ejectButton: HTMLButtonElement = h('button.quiet.icon-only', { hidden: true, onclick: () => run('eject') }, icon('eject'));
const chips = (Object.keys(FILTER_LABELS) as (keyof typeof FILTER_LABELS)[]).map((name) => {
  const chip = h('button.filter', { onclick: () => setFilter(name) });
  chip.dataset.filter = name;
  return chip;
});
const chipBox = h('nav.filters', null, chips);
const filmSelect = h('select', { onchange: (e) => { setFilter(state.filter, e.target.value); e.target.blur(); } });
const sizeSlider = h('input', { type: 'range', min: 140, max: 480, step: 20 });
const statusText = h('div.grid-status');

function initToolbar() {
  sizeSlider.addEventListener('input', () => {
    state.settings.thumbSize = Number(sizeSlider.value);
    relayout();
  });
  sizeSlider.addEventListener('change', () => {
    ft.setSettings({ thumbSize: state.settings.thumbSize });
    sizeSlider.blur();
  });
  sizeSlider.value = String(state.settings.thumbSize);
  sizeSlider.title = sizeSlider.ariaLabel = t('thumbSize');
  filmSelect.ariaLabel = filmSelect.title = t('allFilms');
  sourceButton.title = t('closeSource');
  ejectButton.title = ejectButton.ariaLabel = t('eject');
  chipBox.ariaLabel = t('filters');
  toolbar.append(h('div.toolbar-right', null, chipBox, filmSelect, sizeSlider));
  toolbar.after(statusText);
}

function drawToolbar() {
  if (!state.source) return;
  filmSelect.value = state.film;
  const counts = Object.fromEntries((Object.keys(FILTERS) as FilterName[]).map((name) => [name, state.photos.filter(FILTERS[name]).length])) as Record<FilterName, number>;
  const shown = shownFilters(counts, state.filter, state.settings.flow);
  for (const chip of chips) {
    const name = chip.dataset.filter as keyof typeof FILTER_LABELS;
    chip.hidden = !shown.includes(name);
    chip.classList.toggle('active', state.filter === name);
    chip.ariaPressed = String(state.filter === name);
    chip.textContent = t(FILTER_LABELS[name]);
    chip.title = t('photos', counts[name]);
  }
  drawStatus();
}

function drawStatus() {
  if (!state.source) return;
  const read = state.meta.size;
  const total = state.photos.length;
  statusText.textContent = read < total ? t('readingMeta', read, total) : '';
}

function drawFilms() {
  const films = new Map<string, number>();
  for (const meta of state.meta.values()) if (meta.filmSim) films.set(meta.filmSim, (films.get(meta.filmSim) || 0) + 1);
  const signature = JSON.stringify([...films]);
  if (filmSelect.dataset.signature === signature) return;
  filmSelect.dataset.signature = signature;
  const names = [...films.keys()].sort((a, b) => a.localeCompare(b));
  filmSelect.replaceChildren(
    h('option', { value: '' }, t('allFilms')),
    ...names.map((name) => h('option', { value: name }, `${name} (${films.get(name)})`)));
  filmSelect.value = state.film;
  filmSelect.hidden = names.length < 2 && !state.film; // with one film there is nothing to choose
}

// ---- Marks -------------------------------------------------------------------------------------------------------

const toastBox = document.getElementById('toast')!;
let toastTimer: ReturnType<typeof setTimeout> | 0 = 0;
const UNDO_MS = 6000;
function toast(text: string, kind = '', duration = 1400, action?: ToastAction) {
  toastBox.replaceChildren(text, ...(action ? [h('button', { onclick: () => { hideToast(); action.run(); } }, action.label)] : []));
  toastBox.className = `visible ${kind} ${action ? 'has-action' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, duration);
}
const hideToast = () => { toastBox.className = ''; };

const targets = targetPhotos;

/** Says in every view which photos were meant, because that is the selection or the current photo. */
function announce(photos: PagePhoto[], label: string, kind: string, isChanged: boolean) {
  const text = photos.length > 1 ? t('toastMany', label, photos.length) : `${photos[0]!.name} · ${label}`;
  if (isChanged) toast(text, kind, UNDO_MS, { label: t('kUndo'), run: () => run('undo') });
  else toast(text, kind);
}

/** The same action again takes it back. Nothing is deleted here: marks only count once "Back up and clear" is confirmed. */
function decide(decision: 'dropped' | 'raw') {
  const all = targets();
  const photos = decision === 'raw' ? all.filter(hasExtraRaw) : all;
  if (!photos.length) return toast(t(all[0]!.raw ? 'rawAnyway' : 'noRaw'));
  const isSelection = state.mode === 'grid' && !state.menuPhotos && state.selection.size > 0;
  const isBack = isDecided(photos, decision);
  // Dropping the one photo in front of you goes on to the next one at the right, so that a card can be gone through with one key.
  const next = decision === 'dropped' && !isBack && !isSelection && !state.menuPhotos && photos.length === 1 && photos[0] === state.current ? neighbour(1) : undefined;
  const isChanged = changeMarks(photos, (mark) => decided(mark, decision, isBack));
  if (next) setCurrent(next, 1);
  hintDone('marks');
  const label = t(decision === 'dropped' ? (isBack ? 'undropped' : 'droppedNote') : isBack ? 'rawOff' : 'rawKept');
  announce(photos, label, isBack ? '' : decision === 'dropped' ? 'reject' : 'raw', isChanged);
  if (isSelection) clearSelection(); // done with these; otherwise the next mark would mean them again
}
const isDecided = (photos: PagePhoto[], decision: Decision) => isTakenBack(photos.map(markOf), decision);

async function replayStep(action: () => Promise<boolean>, done: 'undone' | 'redone') {
  try {
    toast(t(await action() ? done : 'nothingToUndo'));
  } catch {
    toast(t('undoFailed'));
  }
  drawToolbar();
}

// ---- Commands ----------------------------------------------------------------------------------------------------

/** The photos one can walk through right now. */
const listed = () => (state.mode === 'develop' ? labPhotos() : inSelect() ? state.view : []);
const neighbour = (delta: number) => listed()[listed().indexOf(state.current!) + delta];
const walk = (delta: number): Command => ({ when: () => Boolean(neighbour(delta)), run: () => setCurrent(neighbour(delta), delta) });
const zoomBy = (key: '+' | '-' | '0') => ({
  when: () => (state.mode === 'loupe' && !state.current?.video) || (state.mode === 'develop' && Boolean(state.current)),
  run: () => (state.mode === 'loupe' ? zoomKey(key) : labZoom(key)),
});
const hasTarget = () => inSelect() && targets().length > 0;
/** One file of all of them: the photo that was clicked, or the current one. */
function revealTarget() {
  const photos = targets();
  const photo = photos.includes(state.current!) ? state.current! : photos[0]!;
  ft.revealPhoto(photo.id, faceOf(photo));
}

function initCommands() {
  defineCommands({
    open: { run: pickFolder },
    changeSource: { when: () => state.source, run: () => showWelcome() },
    eject: { when: () => Boolean(state.source?.card), run: ejectCard },
    importLooks: { run: runImport },
    exportLooks: { run: runExport },
    folders: { run: openSettings },
    settings: { run: openSettings },
    flow: { run: askFlow },
    finish: { when: () => state.photos.length > 0, run: () => { toSelect(); openFinish(); } },
    upload: { when: () => state.photos.length > 0, run: () => { toSelect(); openFinish({ withUpload: true }); } },
    share: { when: () => (inSelect() || state.mode === 'develop') && targets().length > 0, run: () => openShare(targets()) },
    undo: { when: () => inSelect() && canUndo(), run: () => replayStep(undo, 'undone') },
    redo: { when: () => inSelect() && canRedo(), run: () => replayStep(redo, 'redone') },
    selectAll: { when: () => listed().length > 0, run: () => selectAll(listed()) },
    selectNone: { when: () => state.selection.size > 0, run: clearSelection },
    toggleSelect: { when: () => listed().length > 0 && Boolean(state.menuPhotos?.[0] || state.current), run: () => toggleSelected((state.menuPhotos?.[0] || state.current)!) },
    drop: { when: hasTarget, isOn: () => hasTarget() && isDecided(targets(), 'dropped'), run: () => decide('dropped') },
    keepRaw: { when: hasTarget, isOn: () => hasTarget() && isDecided(targets().filter(hasExtraRaw), 'raw'), run: () => decide('raw') },
    shift: { when: hasTarget, run: () => openTimeShift() },
    reveal: { when: () => listed().length > 0 && targets().length > 0, run: revealTarget },
    areaSelect: { isOn: () => !inLab() && !inCamera(), run: toSelect },
    areaLab: { isOn: inLab, run: () => setMode('develop') },
    areaCamera: { isOn: inCamera, run: () => setMode('camera') },
    grid: { when: () => state.source && state.mode !== 'grid', run: () => setMode('grid') },
    single: { when: () => state.source && state.current && state.mode !== 'loupe', run: () => setMode('loupe') },
    info: { when: () => state.mode === 'loupe', isOn: isInfoOpen, run: toggleInfo },
    library: { when: () => state.mode !== 'library', run: () => setMode('library') },
    previous: walk(-1),
    next: walk(1),
    newest: { when: () => listed().length > 0, run: () => setCurrent(listed()[0], 1) },
    oldest: { when: () => listed().length > 0, run: () => setCurrent(listed().at(-1), -1) },
    zoomIn: zoomBy('+'),
    zoomOut: zoomBy('-'),
    zoomFit: zoomBy('0'),
    zoomFull: { when: zoomBy('0').when, run: () => (state.mode === 'loupe' ? toggleZoom() : labZoomFull()) },
    tour: { run: showTour },
    help: { run: toggleHelp },
    safety: { run: showSafety },
    projectPage: { run: () => ft.openProjectPage() },
  });
}

// ---- Keyboard ----------------------------------------------------------------------------------------------------

/** With Shift the way there is selected. The selection stays otherwise, only Esc and "Clear" end it. */
function browse(next: PagePhoto | null | undefined, delta: number, event: KeyboardEvent) {
  if (!next) return;
  if (state.mode === 'grid' && event.shiftKey) return extendSelection(next);
  setCurrent(next, Math.sign(delta));
  startRange(next);
}
const browseRow = (delta: number, event: KeyboardEvent) => browse(state.mode === 'grid' ? moveRow(delta) : neighbour(delta), delta, event);

/** Not the command for 100 %, which a video does not have. */
function zoomOrPlay() {
  if (state.mode === 'grid') run('single');
  else toggleZoom();
}

/** Keys that mean more than one command, or something else in the overview than in the single photo. */
const KEYS: Record<string, (event: KeyboardEvent) => unknown> = {
  ArrowLeft: (e) => browse(neighbour(-1), -1, e),
  ArrowRight: (e) => browse(neighbour(1), 1, e),
  ArrowUp: (e) => browseRow(-1, e),
  ArrowDown: (e) => browseRow(1, e),
  Enter: () => run(state.mode === 'grid' ? 'single' : 'grid'),
  Escape: () => {
    if (state.mode !== 'loupe') run('selectNone');
    else if (!leaveZoom()) setMode('grid');
  },
  ' ': zoomOrPlay,
  z: zoomOrPlay,
  ...Object.fromEntries(['+', '=', '-', '0'].map((key) => [key, () => { if (state.mode === 'loupe') zoomKey(key); }])),
};
const COMMAND_KEYS: Record<string, CommandName> = {
  Home: 'newest', End: 'oldest', s: 'toggleSelect', t: 'shift', d: 'develop', l: 'library', i: 'info',
  Backspace: 'drop', Delete: 'drop', r: 'keepRaw',
  x: 'drop', f: 'keepRaw', // the keys until 0.3.0
};
const LAB_KEYS: Record<string, CommandName> = { ArrowLeft: 'previous', ArrowRight: 'next', s: 'toggleSelect', l: 'library', z: 'zoomFull' };
/** Single keys of a step the user has hidden do nothing. The menu still has these commands. */
const COMMAND_STEPS: Partial<Record<CommandName, FlowStep>> = { drop: 'cull', keepRaw: 'cull', develop: 'develop', library: 'develop' };
const isHidden = (name: CommandName) => !inLab() && Boolean(COMMAND_STEPS[name]) && !hasStep(COMMAND_STEPS[name]!);
/** Keys that are about keyPhotos(). */
const ABOUT_CURRENT: CommandName[] = ['drop', 'keepRaw'];

function runKey(name: CommandName) {
  if (isHidden(name)) return;
  if (ABOUT_CURRENT.includes(name)) about(keyPhotos(), () => run(name));
  else run(name);
}

/** Holding one of these down must not run through the card. */
const ONCE: CommandName[] = ['drop', 'keepRaw', 'toggleSelect'];

function onKey(event: KeyboardEvent) {
  if (document.querySelector('dialog[open]')) {
    if (event.key === '?' && document.querySelector('dialog.help[open]')) toggleHelp();
    return;
  }
  if (isBusy() || isTyping() || event.metaKey || event.ctrlKey || event.altKey) return; // those are in the menu
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (key === '?') return toggleHelp();
  if (belongsToControl(event.target as Element, key)) return;
  if (state.mode === 'welcome') {
    if (key === 'l') runKey('library');
    return;
  }
  if (state.mode === 'library') {
    if (key === 'Escape') closeLibrary();
    return;
  }
  if (inCamera()) {
    if (key === 'Escape') leaveChoice();
    return;
  }
  const isLab = state.mode === 'develop';
  const command = (isLab ? LAB_KEYS : COMMAND_KEYS)[key];
  if (command) {
    event.preventDefault();
    if (!(event.repeat && ONCE.includes(command))) runKey(command);
  } else if (isLab) {
    if (developKey(key)) event.preventDefault();
  } else if (KEYS[key] && (state.current || key === 'Escape')) {
    event.preventDefault();
    KEYS[key]!(event);
  }
}

/** Right click: about the photo under the pointer, or about the selection when it belongs to it. */
function onContextMenu(event: MouseEvent) {
  event.preventDefault();
  if (document.querySelector('dialog[open]') || isBusy()) return;
  const tile = (event.target as Element).closest<Tile>('.tile, .shot');
  const onStage = (event.target as Element).closest('.stage, .dev-stage');
  const photo = tile?.photo || (onStage && state.current);
  if (!photo) return;
  const photos = clickedPhotos(photo);
  if (tile) setCurrent(photo);
  popupMenu(state.mode === 'develop' ? LAB_MENU : PHOTO_MENU, photos);
}

// ---- Start -------------------------------------------------------------------------------------------------------

function showMode(mode: Mode) {
  if (SELECT_MODES.includes(mode)) lastSelectMode = mode;
  document.getElementById('welcome')!.hidden = mode !== 'welcome';
  document.getElementById('browser')!.hidden = mode !== 'grid';
  for (const name of ['loupe', 'develop', 'library', 'camera']) document.getElementById(name)!.hidden = mode !== name;
}

async function start() {
  state.env = await ft.init();
  state.settings = state.env.settings;
  setLocale(state.env.locale);
  document.body.classList.add(`platform-${state.env.platform}`);
  document.body.classList.toggle('fullscreen', state.env.fullscreen);

  // Registered first, so the views are visible and measurable when their own listeners run.
  on('mode', showMode);
  on('mode', () => { if (!inSelect() && toastBox.classList.contains('has-action')) hideToast(); }); // Undo belongs to the photos
  initTray(toast);
  initCommands();
  const drawAppBar = initAppBar();
  initToolbar();
  initGrid();
  initLoupe();
  setArtwork((await ft.getLibrary()).art); // before anything draws a canister
  initDevelop({ toast });
  initLibrary({ toast });
  initCamera({ toast });
  initHelp();
  initTimeShift((count, minutes) => {
    if (count) toast(minutes ? t('shiftDone', count, formatShift(minutes)) : t('shiftCleared'), '', UNDO_MS, { label: t('kUndo'), run: () => run('undo') });
  }, () => toast(t('shiftFailed')));
  initLocation(toast);
  initFinish(({ ejected }) => (ejected ? showWelcome() : openSource(state.source!.root)));
  const drawActionBar = initActionBar();
  for (const event of ['photos', 'view', 'marks', 'versions', 'settings'] as const) on(event, drawToolbar);
  for (const event of ['photos', 'mode', 'settings'] as const) on(event, drawAppBar);
  for (const event of ['photos', 'mode', 'selection', 'current'] as const) on(event, syncMenu);
  on('photos', drawFilms);
  on('settings', () => relayout()); // the pause between groups
  on('meta', () => {
    drawFilms();
    drawStatus();
  });
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', (event) => developKeyUp(event.key.toLowerCase()));
  window.addEventListener('blur', () => developKeyUp('b'));
  document.addEventListener('contextmenu', onContextMenu);
  document.addEventListener('close', () => { onSources(sources); drawActionBar(); syncMenu(); }, true);
  for (const event of ['toggle', 'focusin', 'focusout']) document.addEventListener(event, syncMenu, true);
  // After a click buttons keep no focus, so Space and Enter act on the photo. Whoever got there with Tab stays there. Before the
  // button does its work: a dialog gives the focus back to what had it.
  document.addEventListener('click', (e) => {
    if (e.detail && !(e.target as Element).closest('dialog, #welcome')) (e.target as Element).closest<HTMLElement>('button, [role="button"]')?.blur();
  }, true);

  ft.on('meta', addMeta);
  ft.on('sources', onSources);
  ft.on('fullscreen', (value) => document.body.classList.toggle('fullscreen', value));
  ft.on('versions', updateVersions);
  ft.on('command', runFromMenu);

  sources = await ft.listSources();
  showMode('welcome');
  drawWelcome();
  drawAppBar();
  const cards = sources.filter((s) => s.isCard);
  const first = state.env.openOnStart || (cards.length === 1 ? cards[0]!.path : null);
  if (first) await openSource(first);
  syncMenu();
  await firstRun();
}

start();
