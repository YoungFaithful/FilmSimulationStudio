// The photo lab: the camera develops the RAW file, the page only shows and asks. Every change leads to a small
// picture first and to a full-size one for the 100 % window once the preview has settled.
import { change, fitLook, HEIF_NEEDS, heifProblem, styleOf, type Look, type SettingKey } from '../core/look.mjs';
import type {
  AsShot, CameraEvent, DevelopedPicture, DevelopError, DevelopFormat, ExportResult, LookNote, SavedPicture, Answer,
} from '../shared/types.js';
import { defineCommands, run, syncMenu } from './commands.js';
import { createPanel, type Panel } from './develop-panel.js';
import { createHistogram } from './histogram.js';
import { h, onDrag, openDialog, type Child, type Props } from './dom.js';
import { createTray, type Toast, type Tray } from './drag-tray.js';
import { canister } from './films.js';
import { changeFolder, shortPath } from './finish.js';
import { exposureLine, hotkey } from './format.js';
import { t } from './i18n.js';
import { icon, type IconName } from './icons.js';
import { lookSheet, settingName, type GroupName, type LibraryEntry } from './look-text.js';
import { askName } from './prompt.js';
import { createRecipeList, type RecipeList } from './recipe-list.js';
import { openSettings } from './setup.js';
import {
  addUnsaved, clickSelects, emit, hasStep, hintDone, imageUrl, isSelected, labList, labScope, needsHint, on, setCurrent, setMode, settleUnsaved, state, targetPhotos, unsavedPicture,
  type Mode, type PagePhoto, type UnsavedPicture,
} from './state.js';
import { tickBox } from './thumb.js';
import { zoomBar } from './view-controls.js';
import { createZoom, type Part, type Zoom } from './zoom.js';

/** What is known about a photo in the lab and what is wanted. A new scan brings new photos. */
export interface Shot {
  /** `null` until the camera was asked. */
  asShot: AsShot | null;
  /** Changes to the photo as shot. */
  edits: Look;
  /** A look to be fitted once `asShot` is known. */
  wish: Look | null;
  notes: LookNote[];
  /** Only when it differs from the setting. */
  format?: DevelopFormat;
  /** The current look, small and in full size, and the photo as shot. */
  preview?: DevelopedPicture | null;
  detail?: DevelopedPicture | null;
  before?: DevelopedPicture | null;
  /** The saved look or recipe that was applied, and the edits it led to. */
  applied?: { name: string; id?: string | undefined; edits?: string } | null;
  /** The saved picture. */
  result?: (SavedPicture & { isShown: boolean; cannotShow?: boolean }) | null;
  /** Token of the picture of the current look, if it could be saved nowhere; see `state.unsaved`. */
  kept?: string | null;
  done?: boolean;
  failed?: boolean;
}
type Step = 'preview' | 'detail';
type HeifProblem = keyof typeof HEIF_NEEDS;
/** One photo in the filmstrip. */
interface ShotElement extends HTMLDivElement { photo: PagePhoto }

const { ft } = window;
const OPEN_DELAY_MS = 400; // browsing through the filmstrip must not upload every photo
const CHANGE_DELAY_MS = 180;
const DETAIL_DELAY_MS = 450;
const SHOT_WIDTH = 92;
/** What is open at first: the look, and how bright it is. */
const OPEN_GROUPS: GroupName[] = ['gFilm', 'gLight'];
const FULL_LONG = 7728; // long side of the full-size picture, which is what 100 % refers to
/** Texts for the state of the camera and for what is being developed. */
const STEP_TEXT = {
  searching: 'camSearching', uploading: 'camUploading', preview: 'working', detail: 'workingDetail',
} as const;
/** Problems that are solved outside the app and then looked at again. */
const CHECK_AGAIN = ['apps', 'noCamera', 'mode', 'open', 'severalCameras'];
/** Why there is no HEIF, and the button that changes it. */
const HEIF_TEXT = { clarity: ['heifClarity', 'clarityZero'], 'colour-space': ['heifSpace', 'useSrgb'] } as const;

const root = document.getElementById('develop')!;
let toast: Toast = () => {};
let photo: PagePhoto | null = null;
let camera: CameraEvent = { state: 'idle' };
let problem: DevelopError | null = null; // shown on the stage
let request = 0; // identifies the newest thing asked of the camera
let timer: ReturnType<typeof setTimeout> | 0 = 0;
let working: Step | null = null;
let spot = { x: 0.5, y: 0.5 }; // centre of the 100 % window in the photo
let marked: Part | null = null; // the part of the photo that window shows
let sharp: HTMLImageElement | null = null; // the full-size picture of what the stage shows, once decoded
let showsBefore = false;
let exporting = false;
let panel: Panel; // these three are made in initDevelop()
let recipeList: RecipeList;
let tray: Tray;
let copiedLook: ({ look: Look } & Applied) | null = null;
let scope: Set<number> | null = null; // ids of the photos the lab was opened with, when there are several
let showsAll = false; // the filmstrip shows the others too

/** Name of the photo, and one more thing: what the camera does right now, else the exposure. */
const title = h('div.loupe-title');
const frame: HTMLDivElement & { photo?: PagePhoto } = h('div.dev-photo');
const marker = h('i.detail-marker', { hidden: true });
const notice = h('div.dev-notice', { hidden: true });
const bar = h('div.working-bar', { hidden: true });
const beforeLabel = h('div.before-label', { hidden: true });
const zoomPill = h('button.zoom-pill', { onclick: () => zoom.toggle() });
const resultBar = h('div.result-bar', { hidden: true });
const histogram = createHistogram();
const stage = h('div.dev-stage', null, frame, marker, bar, beforeLabel);
const scopeBox = h('div.segments.scope', { hidden: true });
const track = h('div.dev-track');
const strip = h('div.dev-strip', { onscroll: drawStrip }, track);
/** Shows or hides the filmstrip; the arrow keys go through the photos either way. */
const stripButton = h('button.quiet.strip-toggle', { onclick: toggleStrip }, icon('grid'), t('filmstrip'));
const detailPill = h('span.detail-pill');
const detail: HTMLDivElement & { isSharp?: boolean } = h('div.detail', null, detailPill);
/** The 100 % window in the corner of the stage: a small sample, large after a click. */
const inset = h('div.inset');
const notesBox = h('div.look-notes', { hidden: true });
const conflict = h('div.conflict', { hidden: true });
const formatBox = h('div.segments');
const folderLine = h('div.folder-line');
const lookButtons = h('div.look-buttons');
const controls = h('div.dev-scroll');
const developButton = h('button.primary', { onclick: developCurrent });
const applyButton = h('button', { onclick: openBatch });
// These have texts, and the language is not known while this file loads.
let zoom: Zoom, beforeButton: HTMLButtonElement, recipesButton: HTMLButtonElement, adjustButton: HTMLButtonElement, insetButton: HTMLButtonElement, applyHint: HTMLElement;

/** The exposure belongs to the photo, so changing it leaves the look as it is. */
const signature = ({ 'push-pull': _push, ...edits }: Look) => JSON.stringify(Object.entries(edits).sort());
/** The name of the saved look or recipe the photo has right now, '' when something was changed since. */
const appliedName = (shot: Shot | null) => (shot?.applied && (shot.wish || shot.applied.edits === signature(shot.edits)) ? shot.applied.name : '');

const appliedEntry = (shot: Shot | null): Applied => ({ name: appliedName(shot), id: appliedName(shot) ? shot!.applied!.id : undefined });

const shotOf = (p: PagePhoto): Shot => (p.shot ??= { asShot: null, edits: {}, wish: null, notes: [] });
const current = () => (photo ? shotOf(photo) : null);
/** The photos in the filmstrip. */
const rawPhotos = () => labList(scope, showsAll);
const selected = () => state.view.filter((p) => p.raw && isSelected(p));
const formatOf = (shot: Shot | null) => shot?.format || state.settings.developFormat;
const picture = (src: string, props?: Props<HTMLImageElement>) => h('img', { alt: '', draggable: false, src, ...props });
const isMac = () => state.env.platform === 'darwin';
const isUsable = () => isMac() && state.settings.developAccepted;

// ---- Start and end -----------------------------------------------------------------------------------------------

export function initDevelop(options: { toast: Toast }) {
  toast = options.toast;
  const open = new Set(state.settings.labGroups ?? OPEN_GROUPS);
  panel = createPanel({
    onChange: setValue, open, onToggle: () => ft.setSettings({ labGroups: state.settings.labGroups = [...open] }),
    before: { gLight: [histogram.element], gOutput: [h('div.setting', null, h('span.setting-name', null, t('format')), formatBox), folderLine] },
    summary: { gOutput: () => `${formatOf(current()).toUpperCase()} · ${t(isBeside() ? 'besideOriginal' : 'inFolder')}` },
  });
  const release = () => showBefore(false);
  beforeButton = h('button.before-button', {
    title: t('beforeHint'), onpointerdown: () => showBefore(true), onpointerup: release, onpointerleave: release, onpointercancel: release,
  }, t('before'));
  const tab = (sign: IconName, label: string, hint: string, isRecipes: boolean) =>
    h('button', { title: `${hint} (${hotkey(isRecipes ? '⌘3' : '⌘4')})`, onclick: () => run(isRecipes ? 'recipes' : 'adjust') }, icon(sign), label);
  recipesButton = tab('recipes', t('library'), t('recipesHint'), true);
  adjustButton = tab('adjust', t('adjust'), t('adjustHint'), false);
  lookButtons.append(h('button.quiet', { title: t('resetAllHint'), onclick: () => replaceLook({}) }, icon('reset'), t('resetAll')), h('button.quiet', { onclick: saveCurrentLook }, icon('save'), t('saveLook')));
  recipeList = createRecipeList({ onPick: (look, entry) => applyLook(look, entry, { quiet: true }), onLibrary: () => setMode('library') });
  tray = createTray(() => [photo].filter(Boolean) as PagePhoto[]);
  applyHint = h('p.note.apply-hint', null, t('applyHint'));
  insetButton = h('button.icon-only.inset-toggle', { onclick: toggleDetail });
  inset.append(detail, insetButton);
  controls.append(...panel.groups);
  strip.addEventListener('wheel', (event) => { if (!event.deltaX) strip.scrollLeft += event.deltaY; }, { passive: true });

  root.append(
    h('div.dev-left', null,
      h('header.loupe-top', null, h('span.simulated', null, state.env.simulatedCamera && isMac() ? t('camSimulated') : ''), title, h('div.loupe-right', null, stripButton, beforeButton)),
      stage, h('div.dev-foot', null, scopeBox, strip)),
    h('aside.dev-panel', null,
      h('div.segments.panel-tabs', { role: 'group' }, recipesButton, adjustButton),
      controls, recipeList.element,
      h('footer.dev-actions', null, notesBox, conflict, lookButtons, applyHint, applyButton, developButton)));

  const pickSpot = (event: PointerEvent) => {
    const { x, y } = zoom.pointAt(event);
    moveSpot(x, y);
  };
  zoom = createZoom({ stage, frame, margin: 40, isOn: () => Boolean(imageIn(frame)), onDraw: drawZoom, onClick: pickSpot, onPress: pickSpot });
  stage.append(inset, zoomBar(zoom, zoomPill), resultBar, notice);
  drawInset();
  frame.addEventListener('dblclick', (event) => zoom.toggle(event));
  zoomPill.title = t('zoomToggleHint');
  detail.addEventListener('click', () => { if (!state.settings.detailOpen) toggleDetail(); });
  onDrag(detail, (press) => {
    const { offsetWidth: width, offsetHeight: height } = imageIn(detail) || ({} as Partial<HTMLImageElement>);
    const { x, y } = spot;
    return (event) => { if (width && height && state.settings.detailOpen) moveSpot(x - (event.clientX - press.clientX) / width, y - (event.clientY - press.clientY) / height); };
  });
  const active = (...draw: (() => void)[]) => () => { if (state.mode === 'develop') draw.forEach((fn) => fn()); };
  new ResizeObserver(active(layout)).observe(stage);
  on('mode', (mode) => (mode === 'develop' ? enter() : leave(mode)));
  on('photos', () => {
    photo = scope = null;
    clearFrame();
  });
  on('current', show);
  on('selection', active(drawStrip, drawActions));
  on('versions', active(drawStrip));
  on('settings', active(drawActions));
  on('looks', loadLooks);
  on('unsaved', active(drawStrip, drawResult));
  on('meta', active(drawStatus, drawStrip));
  ft.on('develop', (event) => {
    camera = event;
    if (event.error?.powerCycle && !problem) setProblem(event.error);
    active(drawStatus)();
  });
  // While a batch runs its dialog stays. Refusing 'cancel' alone is not enough: Chromium lets a page do that only once.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && exporting && document.querySelector('dialog.batch')) event.preventDefault();
  }, true);
  defineCommands({
    develop: { when: () => state.mode !== 'develop' && state.view.some((p) => p.raw), run: openLab },
    recipes: { when: () => state.mode === 'develop', isOn: () => state.settings.recipePanel, run: () => showRecipes(true) },
    adjust: { when: () => state.mode === 'develop', isOn: () => !state.settings.recipePanel, run: () => showRecipes(false) },
    before: { when: () => state.mode === 'develop' && Boolean(photo), isOn: () => showsBefore, run: () => showBefore(!showsBefore) },
    developPhoto: { when: isReady, run: developCurrent },
    developSelection: { when: () => isReady() && selected().length > 0, run: openBatch },
    copyLook: { when: isReady, run: copyLook },
    pasteLook: { when: () => Boolean(copiedLook) && targetPhotos().some((p) => p.raw), run: pasteLook },
    saveLook: { when: isReady, run: saveCurrentLook },
    resetLook: { when: () => isReady() && Object.keys(current()!.edits).length > 0, run: () => replaceLook({}) },
  });
}

const isReady = () => state.mode === 'develop' && Boolean(current()?.asShot) && !exporting;

/** From the overview or the single photo, with what is selected there. */
function openLab() {
  const photos = targetPhotos();
  const raws = photos.filter((p) => p.raw);
  if (!raws.length) return toast(t(photos.length > 1 ? 'noRawSelected' : 'noRaw'), 'reject', 4000);
  if (!raws.includes(state.current!)) setCurrent(raws[0]);
  scope = labScope(raws);
  showsAll = false;
  if (raws.length < photos.length) toast(t('labWithoutRaw', photos.length - raws.length), '', 5000);
  setMode('develop');
}

async function loadLooks() {
  const { looks, recipes } = await ft.getLibrary();
  recipeList.setEntries(looks, recipes);
}

/** The two sides of the panel. @param value false: the single settings */
async function showRecipes(value: boolean) {
  if (state.settings.recipePanel === value) return;
  state.settings.recipePanel = value;
  drawRecipes();
  await ft.setSettings({ recipePanel: value });
}

function toggleDetail() {
  state.settings.detailOpen = !state.settings.detailOpen;
  drawInset();
  layoutDetail();
  ft.setSettings({ detailOpen: state.settings.detailOpen });
}

function drawInset() {
  const isOpen = Boolean(state.settings.detailOpen);
  inset.classList.toggle('is-open', isOpen);
  insetButton.title = insetButton.ariaLabel = t(isOpen ? 'detailSmall' : 'detailLarge');
  insetButton.ariaExpanded = String(isOpen);
  insetButton.replaceChildren(icon(isOpen ? 'shrink' : 'enlarge'));
}

async function enter() {
  drawAll();
  await loadLooks();
  if (state.mode !== 'develop' || !state.source) return;
  if (isMac() && !state.settings.developAccepted && !(await askConsent())) return setMode('grid');
  if (!scope?.has(state.current?.id ?? -1)) scope = null; // the photo that was opened comes first, not what is ticked besides
  const photos = rawPhotos();
  if (!photos.includes(state.current!)) {
    const index = state.view.indexOf(state.current!);
    setCurrent(photos.find((p) => state.view.indexOf(p) >= index) || photos.at(-1)); // calls show()
  }
  show();
}

function leave(mode: Mode) {
  forgetRequest();
  showBefore(false);
  // The library is a side trip; everywhere else the camera is free for other programs.
  if (mode === 'library') return;
  photo = scope = null;
  problem = null;
  clearFrame();
  detail.replaceChildren(detailPill);
  if (isMac()) ft.developClose();
}

/** The notes on camera safety, to read again. */
export const showSafety = () => askConsent(true);

async function askConsent(isReading = false) {
  const accept = async () => {
    Object.assign(state.settings, await ft.setSettings({ developAccepted: true }));
    dialog.close();
  };
  const dialog: HTMLDialogElement = h('dialog.sheet.consent', null,
    h('header', null, h('h2', null, t('noticeTitle')), h('p.dim', null, t('noticeLead'))),
    h('div.sheet-body', null, h('ul', null, t('noticePoints').map((point) => h('li', null, point)))),
    h('footer', null, isReading ? h('button.primary', { onclick: () => dialog.close() }, t('done'))
      : [h('button', { onclick: () => dialog.close() }, t('cancel')), h('button.primary', { onclick: accept }, t('noticeAccept'))]));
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
function ask(delay: number) {
  if (!photo || !isUsable() || problem) return;
  clearTimeout(timer);
  const own = ++request;
  timer = setTimeout(() => work(own), delay);
}

async function work(own: number) {
  const { id } = photo!;
  const shot = current()!;
  /** The answer of the camera, or null when there is nothing to go on with. */
  const answer = async <T extends object>(step: Step, call: Promise<Answer<T>>): Promise<T | null> => {
    working = step;
    drawStatus();
    const result = await call;
    if (own !== request) return null;
    working = null;
    if (!result.error && !result.superseded) return result as T;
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

function setProblem(error: DevelopError) {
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

function setValue(key: SettingKey, value: string | null) {
  const shot = current();
  if (!shot?.asShot) return;
  if (key === 'wb' && value === 'kelvin') [key, value] = ['kelvin', shot.edits.kelvin || '5000'];
  const next = change(shot.edits, shot.asShot, key, value);
  if (JSON.stringify(next) !== JSON.stringify(shot.edits)) replaceLook(next);
}

function replaceLook(edits: Look) {
  const shot = current();
  if (!shot) return;
  Object.assign(shot, { edits, notes: [], wish: null, result: null, kept: null, done: false, failed: false } satisfies Partial<Shot>);
  drawPanel();
  drawStrip();
  ask(CHANGE_DELAY_MS);
}

function takeWish(shot: Shot) {
  const { look, notes } = fitLook(shot.wish, shot.asShot!);
  Object.assign(shot, { edits: look, notes, wish: null } satisfies Partial<Shot>);
  if (shot.applied) shot.applied.edits = signature(look);
}

type Applied = Pick<LibraryEntry, 'name'> & { id?: string | undefined };
/** The exposure correction belongs to the photo and stays. */
function giveLook(shot: Shot, look: Look, { name, id }: Applied) {
  const push = shot.edits['push-pull'];
  Object.assign(shot, {
    wish: { ...(push && { 'push-pull': push }), ...look }, applied: name ? { name, id } : null, result: null, kept: null, done: false, failed: false, preview: null, detail: null,
  } satisfies Partial<Shot>);
  if (shot.asShot) takeWish(shot);
}

/** A saved look or recipe for the current photo. @param options quiet: the list beside the photo shows it anyway */
export function applyLook(look: Look, entry: LibraryEntry, { quiet = false }: { quiet?: boolean } = {}) {
  if (!state.current?.raw) setCurrent(rawPhotos()[0]);
  if (!state.current?.raw) return;
  giveLook(shotOf(state.current), look, entry);
  if (!quiet) toast(t('applied', entry.name));
  if (state.mode !== 'develop') return setMode('develop');
  drawPanel();
  drawStrip();
  ask(CHANGE_DELAY_MS);
}

function copyLook() {
  const shot = current()!;
  copiedLook = { look: styleOf(shot.edits, shot.asShot!), ...appliedEntry(shot) };
  toast(t('lookCopied'));
}

function pasteLook() {
  const photos = targetPhotos().filter((p) => p.raw);
  for (const p of photos) giveLook(shotOf(p), copiedLook!.look, copiedLook!);
  toast(t('lookPasted', photos.length));
  if (state.mode !== 'develop') return;
  drawPanel();
  drawStrip();
  if (photos.includes(photo!)) ask(CHANGE_DELAY_MS);
}

async function saveCurrentLook() {
  const shot = current();
  if (!shot?.asShot) return;
  const name = await askName(t('saveTitle'));
  if (!name) return;
  try {
    const saved = await ft.saveLook(name, styleOf(shot.edits, shot.asShot));
    await loadLooks();
    toast(t('savedLook', saved.name), 'keep');
  } catch {
    toast(t('lookFailed'), 'reject');
  }
}

// ---- Output ------------------------------------------------------------------------------------------------------

const conflictOf = (shot: Shot | null) => (shot?.asShot && formatOf(shot) === 'heif' ? heifProblem(shot.edits, shot.asShot) : null);

/** Why it cannot become a HEIF, and both ways out. */
const conflictContent = (key: HeifProblem, jpegLabel: 'asJpeg' | 'allAsJpeg', useJpeg: () => void, set: (key: HeifProblem, value: string) => void) => [
  icon('warn'), h('p', null, t(HEIF_TEXT[key][0])), h('button', { onclick: useJpeg }, t(jpegLabel)),
  h('button', { onclick: () => set(key, HEIF_NEEDS[key]) }, t(HEIF_TEXT[key][1])),
];

const isBeside = () => state.settings.developPlace === 'original';
const folderContent = (changed: () => void) => (isBeside() ? [
  h('span.path', { title: t('place_originalText') }, t('besideOriginal')),
  h('button.link', { onclick: () => openSettings().then(changed) }, t('change')),
] : [
  h('span.path', { title: state.settings.developDir }, shortPath(state.settings.developDir)),
  h('button.link', { onclick: async () => { if (await changeFolder('developDir')) changed(); } }, t('change')),
]);

const tagWarning = (warnings: SettingKey[]) => warnings.length > 0 && t('tagWarning', [...new Set(warnings)].map(settingName).join(', '));
const noteLines = (notes: LookNote[]) => [...new Set(notes.map((note) => t('noteTexts')[note.reason](note)))];

async function exportPhotos(photos: PagePhoto[], look: Look, format: DevelopFormat, name: string): Promise<ExportResult> {
  exporting = true;
  const failed = (error: Error) => ({ done: [], failed: [], cancelled: false, error: { code: 'unknown', reason: error.message } });
  const result = await ft.developExport(photos.map((p) => p.id), look, format, name).catch(failed);
  exporting = false;
  addUnsaved(result.failed);
  return result;
}

async function developCurrent() {
  const shot = current();
  if (!shot?.asShot || exporting || conflictOf(shot)) return;
  const running = exportPhotos([photo!], shot.edits, formatOf(shot), appliedName(shot));
  drawActions();
  const result = await running;
  const [done] = result.done;
  const error = result.error || result.failed[0]?.error;
  Object.assign(shot, { done: Boolean(done), failed: Boolean(error), kept: result.failed[0]?.kept ?? null } satisfies Partial<Shot>);
  if (done) {
    shot.result = { ...done, isShown: true };
    if (done.warnings.length) toast(tagWarning(done.warnings) as string, 'reject', 6000);
    if (photo && shot === current()) drawPicture();
  }
  else if (error?.powerCycle) setProblem(error);
  else if (!shot.kept) toast([t('developFailed'), error && problemTextOf(error)].filter(Boolean).join(': '), 'reject', 6000);
  drawActions();
  drawStrip();
  drawResult();
}

/** The saved picture stays on the stage with what can be done next, so nobody has to look for the file. */
function drawResult() {
  const shot = current();
  const kept = !problem && unsavedPicture(shot?.kept);
  if (kept) return drawKept(kept);
  const result = shot?.result!; // checked in the next lines
  resultBar.hidden = !result?.isShown || Boolean(problem);
  if (resultBar.hidden) return;
  tray.update();
  resultBar.replaceChildren(
    h('div.result-text', null, icon('done'), h('div', null, h('strong', null, t('developed', result.file.split(/[\\/]/).pop()!)),
      h('span.dim', null, t(result.place === 'original' ? 'savedBeside' : 'savedInFolder')),
      result.fallback && h('span.fallback', null, t('fallbackNote', t('fallback')[result.fallback] || t('unknownError'))),
      result.isLeftBehind && h('span.fallback', null, t('leftBehind')))),
    h('div.result-actions', null, hasStep('share') && tray.element,
      h('button', { disabled: !result.version, onclick: () => ft.revealPhoto(photo!.id, result.version!) }, icon('folder'), t('showFile', state.env.platform)),
      h('button', { onclick: () => { result.isShown = false; drawResult(); drawPicture(); } }, t('continueEditing'))));
}

const keptText = ({ isTimeProblem, isLocationProblem }: UnsavedPicture) => t(isTimeProblem ? 'keptTimeText' : isLocationProblem ? 'keptLocationText' : 'keptText');

/** Nothing is lost when neither the card nor the folder took the picture. */
function drawKept(picture: UnsavedPicture) {
  resultBar.hidden = false;
  resultBar.replaceChildren(h('div.result-text.is-kept', null, icon('warn'), h('div', null, h('strong', null, t('developFailed')), h('span', null, keptText(picture)))),
    h('div.result-actions', null, keptButtons(picture)));
}

/** @param then gets what became of the picture, '' when it still waits */
function keptButtons(picture: UnsavedPicture, then: (outcome: string) => void = () => {}) {
  const save = h('button.primary', { onclick: () => saveKept(picture).then(then) }, icon('save'), t(picture.isTimeProblem || picture.isLocationProblem ? 'saveUncorrected' : 'saveAs'));
  let isSure = false;
  const discard: HTMLButtonElement = h('button', { onclick: async () => {
    if (!isSure) {
      isSure = true;
      discard.textContent = t('discardSure');
      return;
    }
    await ft.developDiscard(picture.token);
    settleUnsaved(picture.token, false);
    then(t('discarded'));
  } }, t('discard'));
  return [save, discard];
}

/** An unsaved picture in a list, with what can be done about it. */
export function keptItem({ token, name }: UnsavedPicture) {
  const item = h('li');
  const draw = (outcome: string) => {
    const picture = unsavedPicture(token);
    item.replaceChildren(h('strong', null, name), h('span.dim', null, picture ? keptText(picture) : outcome), ...(picture ? keptButtons(picture, draw) : []));
  };
  draw('');
  return item;
}

/** @returns the message about the new file, '' when it was not saved */
async function saveKept(picture: UnsavedPicture) {
  const { token, isTimeProblem, isLocationProblem } = picture;
  const answer = await ft.developSaveAs(token, Boolean(isTimeProblem || isLocationProblem)).catch((error: Error) => ({ error: { code: 'unknown', reason: error.message }, file: undefined }));
  if (answer?.error) {
    toast(`${t('developFailed')}: ${problemTextOf(answer.error as DevelopError)}`, 'reject', 6000);
    if (answer.error.code !== 'time' && answer.error.code !== 'location') return '';
    picture.isTimeProblem = answer.error.code === 'time';
    picture.isLocationProblem = answer.error.code === 'location'; // from now on without the correction
    emit('unsaved');
  }
  if (!answer?.file) return '';
  const text = t('developed', answer.file.split(/[\\/]/).pop()!);
  settleUnsaved(token, true);
  toast(text, 'keep', 4000);
  return text;
}

function openBatch() {
  const shot = current();
  const photos = selected();
  if (!shot?.asShot || !photos.length || exporting) return;
  let style = styleOf(shot.edits, shot.asShot);
  let format = state.settings.developFormat;
  let { name, id: entryId } = appliedEntry(shot);
  const dialog: HTMLDialogElement = h('dialog.sheet.batch', { oncancel: (event) => { if (exporting) event.preventDefault(); } });
  const fill = (heading: string, lead: string | null, body: Element, ...buttons: Child[]) =>
    dialog.replaceChildren(h('header', null, h('h2', null, heading), lead && h('p.dim', null, lead)), body, h('footer', null, buttons));
  const line = (...content: Child[]) => h('p.result-line.dim', null, content);

  const summary = () => {
    const blocked = format === 'heif' && heifProblem(style, { look: HEIF_NEEDS });
    fill(t('batchTitle', photos.length), t('batchLead'), h('div.sheet-body', null,
      h('div.batch-look', null, canister(style.film || null), lookSheet(style)),
      h('div.batch-line', null, h('span.dim', null, t('format')), format === 'heif' ? 'HEIF (.HIF)' : 'JPEG (.JPG)'),
      h('div.batch-line', null, h('span.dim', null, t('target')), folderContent(summary)),
      blocked && h('div.conflict', null, conflictContent(blocked, 'allAsJpeg', () => { format = 'jpeg'; summary(); }, (key, value) => {
        style = { ...style, [key]: value };
        name = '';
        summary();
      }))),
    h('button', { onclick: () => dialog.close() }, t('cancel')), h('button.primary', { disabled: Boolean(blocked), onclick: start }, t('batchStart')));
  };

  const start = async () => {
    const progress = h('progress', { max: photos.length, value: 0 });
    const count = h('p', null, t('progress', 0, photos.length));
    const file = h('p.file', null, photos[0]!.name);
    const stop: HTMLButtonElement = h('button', {
      onclick: () => {
        stop.disabled = true;
        file.textContent = t('batchCancelling');
        ft.developCancel();
      },
    }, t('cancel'));
    fill(t('batchRunning'), t('batchNote'), h('div.sheet-body.running', null, progress, count, file), stop);
    const off = ft.on('developProgress', (event) => {
      const p = state.byId.get(event.id)!;
      progress.value = event.done;
      count.textContent = t('progress', event.done, event.total);
      if (event.state !== 'running') Object.assign(shotOf(p), { done: event.state === 'done', failed: event.state === 'failed' } satisfies Partial<Shot>);
      else if (!stop.disabled) file.textContent = p.name;
      drawStrip();
    });
    const result = await exportPhotos(photos, style, format, name);
    off();
    for (const { id, kept } of result.failed) if (kept) shotOf(state.byId.get(id)!).kept = kept; // also offered beside the photo
    // The photos keep the look they were developed with, as a starting point.
    for (const { id } of result.done) {
      const other = shotOf(state.byId.get(id)!);
      if (other !== shot) Object.assign(other, { wish: { ...style }, applied: name ? { name, id: entryId } : null, edits: {}, result: null, preview: null, detail: null, asShot: null } satisfies Partial<Shot>);
    }
    showResult(result);
  };

  const showResult = ({ done, failed, cancelled, error }: ExportResult) => {
    const broken = error || failed.find((f) => f.error.powerCycle)?.error;
    if (broken?.powerCycle) setProblem(broken);
    if (cancelled) ask(0);
    const left = photos.length - done.length - failed.length;
    const beside = done.filter((d) => d.place === 'original').length;
    const reasons = [...new Set(done.map((d) => d.fallback).filter(Boolean))].map((code) => t('fallback')[code!] || t('unknownError'));
    const notDone = failed.length > 0 && t('batchFailed', failed.length);
    fill(t(cancelled ? 'resultAborted' : broken || notDone ? 'resultFailed' : 'resultOk'), null, h('div.sheet-body', null,
      h('p.result-line', null, icon('done'), t('batchDone', done.length)),
      beside > 0 && line(t('batchBeside', beside)),
      reasons.length > 0 && h('div.warning', null, icon('warn'), h('span', null, t('batchFallback', done.length - beside, reasons.join('; ')))),
      done.some((d) => d.isLeftBehind) && line(t('leftBehind')),
      left > 0 && !broken && line(t('batchLeft', left)),
      [tagWarning(done.flatMap((d) => d.warnings)), broken && notDone, ...noteLines(done.flatMap((d) => d.notes))].filter(Boolean).map((text) => line(text)),
      broken && h('div.warning', null, icon('warn'), h('span', null, broken.powerCycle ? `${t('restartTitle')}. ${t('slotHalted')}` : problemTextOf(broken))),
      notDone && (!broken || failed.some((f) => f.kept)) && h('details.problems', { open: true }, h('summary', null, icon('warn'), notDone),
        h('ul', null, failed.map((f) => (unsavedPicture(f.kept) ? keptItem(unsavedPicture(f.kept)!) : h('li', null, h('strong', null, f.name), h('span.dim', null, problemTextOf(f.error)))))))),
    done.length > beside && h('button', { onclick: () => ft.reveal('develop') }, t('showFolder')),
    done.length > 0 && h('button', { onclick: () => { dialog.close(); setMode('grid'); } }, icon('grid'), t('backToSelect')), h('button.primary', { onclick: () => dialog.close() }, t('done')));
    drawStrip();
  };

  summary();
  openDialog(dialog).then(drawAll);
}

function problemTextOf({ code, reason }: DevelopError) {
  if (code === 'apps') reason = reason.split(',').map((name) => t('appNames')[name] || name).join(', ');
  const heif = code === 'refused' && reason.startsWith('heif:') && HEIF_TEXT[reason.slice(5) as HeifProblem];
  if (heif) return t(heif[0]);
  const text = (t('problems') as Partial<Record<string, string | ((detail: string) => string)>>)[code];
  return typeof text === 'function' ? text(reason) : text || t('unknownError');
}

// ---- Drawing -----------------------------------------------------------------------------------------------------

function drawAll() {
  for (const draw of [drawStatus, drawNotice, drawRecipes, drawPanel, drawScope, drawStrip, drawResult, layout]) draw();
}

function drawNotice() {
  const content = noticeContent();
  notice.hidden = !content;
  if (content) notice.replaceChildren(h('div.notice-box', null, content));
}

function noticeContent() {
  if (!isMac()) return [h('h2', null, t('macOnly')), h('p', null, t('problems').platform)];
  const toSelect = (kind: '' | '.primary') => h(`button${kind}`, { onclick: () => run('areaSelect') }, icon('grid'), t('backToSelect'));
  if (!state.source) return [h('h2', null, t('labEmpty')), h('p', null, t('labEmptyText')), h('div.welcome-actions', null, h('button.primary', { onclick: () => run('open') }, icon('folder'), t('chooseFolder')), toSelect(''))];
  if (!photo) return [h('p', null, t('noRawPhotos')), toSelect('.primary')];
  if (!problem) return null;
  const isPhoto = ['raf', 'photo', 'refused'].includes(problem.code);
  const [heading, text, label] = problem.powerCycle ? [t('restartTitle'), t('restartText'), t('restarted')]
    : [t(isPhoto ? 'photoTitle' : 'problemTitle'), problemTextOf(problem), t(CHECK_AGAIN.includes(problem.code) ? 'checkAgain' : 'retry')];
  return [icon('warn'), h('h2', null, heading), h('p', null, text), h('button.primary', { onclick: retry }, label)];
}

/** One quiet line above the picture. The camera is only mentioned while there is something to wait for or to know. */
function drawStatus() {
  const preview = current()?.preview;
  const step = ['uploading', 'searching'].includes(camera.state) ? camera.state as 'uploading' | 'searching' : working;
  bar.hidden = !step || Boolean(problem);
  const warning = !step && !problem && preview && tagWarning(preview.warnings);
  const news = !photo || problem ? '' : step ? t(STEP_TEXT[step]) : !preview ? t('previewEmbedded') : warning;
  title.replaceChildren(...(photo ? [h('span.name', null, photo.name), h(`span${warning ? '.warned' : ''}`, null, news || exposureLine(state.meta.get(photo.id)).join('  ·  '))] : []));
  title.title = camera.state === 'ready' ? t('camReady', camera.model, camera.firmware) : '';
  drawDetailPill();
}

function drawRecipes() {
  const isOpen = state.settings.recipePanel;
  recipeList.element.hidden = !isOpen;
  controls.hidden = isOpen;
  for (const [button, isOn] of [[recipesButton, isOpen], [adjustButton, !isOpen]] as const) {
    button.classList.toggle('active', isOn);
    button.ariaPressed = String(isOn);
  }
  recipeList.setActive(appliedEntry(current()), Boolean(photo) && isMac());
}

/** The photos chosen before, or all of them. */
function drawScope() {
  const all = state.view.filter((p) => p.raw);
  const own = scope ? all.filter((p) => scope!.has(p.id)).length : 0;
  scopeBox.hidden = !own || own === all.length;
  const choose = (value: boolean) => () => {
    showsAll = value;
    drawScope();
    drawStrip();
    scrollToCurrent();
  };
  scopeBox.replaceChildren(
    h(`button${showsAll ? '' : '.active'}`, { onclick: choose(false) }, t('scopeYours', own)), h(`button${showsAll ? '.active' : ''}`, { onclick: choose(true) }, t('scopeAll', all.length)));
}

function drawPanel() {
  const shot: Pick<Shot, 'edits' | 'asShot' | 'notes'> = current() || { edits: {}, asShot: null, notes: [] };
  panel.update(shot);
  lookButtons.hidden = !shot.asShot || !Object.keys(shot.edits).length; // nothing to reset or to save before
  notesBox.hidden = !shot.notes.length;
  notesBox.replaceChildren(...noteLines(shot.notes).map((text) => h('p', null, icon('info'), text)));
  recipeList.setActive(appliedEntry(current()), Boolean(photo) && isMac());
  drawActions();
  drawResult();
}

function drawActions() {
  const shot = current();
  const format = formatOf(shot);
  formatBox.replaceChildren(...(['heif', 'jpeg'] as const).map((name) => h(`button${name === format ? '.active' : ''}`, { onclick: () => chooseFormat(name) }, name.toUpperCase())));
  folderLine.replaceChildren(h('span.setting-name', null, t('target')), ...folderContent(drawActions));
  panel.update(shot || { edits: {}, asShot: null }); // the line of the closed group names both
  const reason = conflictOf(shot);
  conflict.hidden = !reason;
  if (reason) conflict.replaceChildren(...conflictContent(reason, 'asJpeg', () => { shot!.format = 'jpeg'; drawActions(); }, setValue));
  const ready = Boolean(shot?.asShot) && !exporting && !problem;
  developButton.disabled = !ready || Boolean(reason);
  developButton.textContent = t(exporting ? 'developing' : 'developPhoto');
  const count = selected().length;
  applyButton.hidden = !count || (count === 1 && isSelected(photo || ({} as PagePhoto)));
  applyButton.disabled = !ready;
  applyButton.textContent = t('applyTo', count);
  if (count > 1) hintDone('batch');
  applyHint.hidden = !applyButton.hidden || rawPhotos().length < 2 || !needsHint('batch');
  syncMenu();
}

async function chooseFormat(format: DevelopFormat) {
  delete current()?.format;
  Object.assign(state.settings, await ft.setSettings({ developFormat: format }));
  drawActions();
}

const imageIn = (box: Element) => box.querySelector('img');
const srcOf = (developed: DevelopedPicture) => `ft://develop/${developed.token}`;
/** What belongs on the stage: the saved result, else what the camera made of the current look, else the preview in the RAW. */
function shownSrc() {
  const shot = current();
  if (!showsBefore && shot?.result?.isShown && shot.result.version && !shot.result.cannotShow) return imageUrl(photo!, 'preview', shot.result.version);
  const developed = shot?.[showsBefore ? 'before' : 'preview'];
  return developed ? srcOf(developed) : imageUrl(photo!, 'preview', null);
}

function clearFrame() {
  frame.replaceChildren();
  histogram.clear();
  sharp = null;
  marker.hidden = true;
  if (zoomPill.parentElement) zoomPill.parentElement.hidden = true;
}

async function drawPicture() {
  if (!photo) return clearFrame();
  const own = photo;
  const src = shownSrc();
  const img = picture(src);
  if (!imageIn(frame) || frame.photo !== own) {
    frame.replaceChildren(picture(imageUrl(own, 'thumb', null), { onload: layout }));
    sharp = null;
    frame.photo = own;
    drawDetail();
  }
  await img.decode().catch(() => {});
  if (photo !== own || shownSrc() !== src) return;
  if (!img.naturalWidth) {
    const shot = current();
    if (showsBefore && shot!.before) shot!.before = null;
    else if (!showsBefore && shot!.result?.isShown && !shot!.result.cannotShow) shot!.result.cannotShow = true; // saved all the same
    else return;
    return drawPicture();
  }
  frame.replaceChildren(img);
  histogram.show(src);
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
function fullSize({ naturalWidth, naturalHeight }: HTMLImageElement) {
  const scale = FULL_LONG / Math.max(naturalWidth, naturalHeight) / devicePixelRatio;
  return { width: naturalWidth * scale, height: naturalHeight * scale };
}

/** Follows every movement of the main picture. */
function drawZoom(isMoving: boolean) {
  if (!imageIn(frame)) return;
  const scale = zoom.scale();
  const text = zoom.isZoomed() ? `${Math.round(scale * 100)} %` : t('zoomFit');
  if (zoomPill.textContent !== text) zoomPill.textContent = text;
  zoomPill.parentElement!.hidden = false;
  drawMarker();
  // The full-size picture goes on top of the preview, in the same place, when the preview has too few pixels.
  if (!isMoving && sharp && !sharp.isConnected && scale * FULL_LONG > longSide(imageIn(frame)!)) frame.append(sharp);
}

const longSide = ({ naturalWidth, naturalHeight }: HTMLImageElement) => Math.max(naturalWidth, naturalHeight);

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
  const base = imageIn(frame)?.cloneNode() as HTMLImageElement | undefined;
  const put = (img: HTMLImageElement, isSharp: boolean) => {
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

function moveSpot(x: number, y: number) {
  spot = { x, y };
  layoutDetail();
}

function layoutDetail() {
  const img = imageIn(detail);
  const isShown = Boolean(img?.naturalWidth && photo);
  marker.hidden = !isShown || !state.settings.detailOpen; // the small sample leaves the picture alone
  if (isShown) {
    const { width, height } = fullSize(img!);
    const half = { x: detail.clientWidth / 2 / width, y: detail.clientHeight / 2 / height };
    spot = { x: Math.max(half.x, Math.min(1 - half.x, spot.x)), y: Math.max(half.y, Math.min(1 - half.y, spot.y)) };
    Object.assign(img!.style, { width: `${width}px`, height: `${height}px`, left: `${(half.x - spot.x) * width}px`, top: `${(half.y - spot.y) * height}px` });
    marked = { x: spot.x - half.x, y: spot.y - half.y, width: half.x * 2, height: half.y * 2 };
    drawMarker();
  }
  drawDetailPill();
}

function drawDetailPill() {
  detail.classList.toggle('blurred', !detail.isSharp);
  detailPill.textContent = t(detail.isSharp || !state.settings.detailOpen ? 'detailLabel' : working ? 'workingDetail' : 'detailWaiting');
}

function showBefore(value: boolean) {
  if (showsBefore === value || (value && !photo)) return;
  showsBefore = value;
  beforeLabel.hidden = !value;
  beforeLabel.textContent = t('asShotLabel');
  beforeButton.classList.toggle('active', value);
  if (photo) drawPicture();
  syncMenu();
}

// ---- Filmstrip ---------------------------------------------------------------------------------------------------

function toggleStrip() {
  ft.setSettings({ labStrip: state.settings.labStrip = !state.settings.labStrip });
  drawStrip();
  layout();
  if (state.settings.labStrip) scrollToCurrent();
}

function drawStrip() {
  const photos = rawPhotos();
  const isOn = state.settings.labStrip === true;
  stripButton.hidden = photos.length < 2; // one photo needs no strip
  stripButton.ariaPressed = String(isOn);
  stripButton.title = t(isOn ? 'filmstripHide' : 'filmstripShow');
  strip.hidden = photos.length < 2 || !isOn;
  scopeBox.classList.toggle('without-strip', strip.hidden);
  track.style.width = `${photos.length * SHOT_WIDTH}px`;
  const first = Math.max(0, Math.floor(strip.scrollLeft / SHOT_WIDTH) - 2);
  const wanted = photos.slice(first, first + Math.ceil(strip.clientWidth / SHOT_WIDTH) + 5);
  for (const el of [...track.children] as ShotElement[]) if (!wanted.includes(el.photo)) el.remove();
  const present = new Map(([...track.children] as ShotElement[]).map((el) => [el.photo, el]));
  for (const [i, p] of wanted.entries()) {
    const el = present.get(p) || h('div.shot', { photo: p, onclick: (event) => clickShot(p, event) },
      h('div.shot-pic', null, picture(imageUrl(p, 'thumb'))), tickBox(), h('span.shot-chip'));
    el.title = p.name;
    const src = imageUrl(p, 'thumb');
    if (imageIn(el)!.getAttribute('src') !== src) imageIn(el)!.src = src; // developed since
    if (!el.isConnected) track.append(el);
    el.style.left = `${(first + i) * SHOT_WIDTH}px`;
    el.classList.toggle('current', p === photo);
    el.classList.toggle('selected', isSelected(p));
    el.querySelector('.tick')!.ariaPressed = String(isSelected(p));
    const { failed, done, wish, edits } = shotOf(p);
    const [kind, glyph]: readonly ['Fail' | 'Done' | 'Look', 'warn' | 'done' | 'adjust'] | readonly [] = failed ? ['Fail', 'warn'] : done || p.versions.length ? ['Done', 'done'] : wish || Object.keys(edits).length ? ['Look', 'adjust'] : ([] as const);
    const chip = el.lastChild as HTMLElement;
    chip.className = `shot-chip ${kind ? kind.toLowerCase() : ''}`;
    chip.title = kind ? t(`chip${kind}`) : '';
    chip.replaceChildren(...(glyph ? [icon(glyph)] : []));
  }
}

function clickShot(p: PagePhoto, event: MouseEvent) {
  if (!clickSelects(rawPhotos(), p, event)) setCurrent(p);
}

export const labPhotos = rawPhotos;
export const labZoom = (key: string) => zoom.key(key);
export const labZoomFull = () => zoom.toggle();

function scrollToCurrent() {
  const left = rawPhotos().indexOf(photo!) * SHOT_WIDTH;
  if (left < 0) return;
  if (left < strip.scrollLeft || left + SHOT_WIDTH > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = left - strip.clientWidth / 2 + SHOT_WIDTH / 2;
}

// ---- Keyboard ----------------------------------------------------------------------------------------------------

/** Keys that are not commands. @returns whether the key was used */
export function developKey(key: string) {
  if (key === 'Escape') zoom.isZoomed() ? zoom.toFit() : run('areaSelect');
  else if (key === 'b') showBefore(true);
  else if ((key === 'ArrowUp' || key === 'ArrowDown') && !recipeList.element.hidden) recipeList.step(key === 'ArrowUp' ? -1 : 1);
  else return zoom.key(key);
  return true;
}
export const developKeyUp = (key: string) => { if (key === 'b') showBefore(false); };
