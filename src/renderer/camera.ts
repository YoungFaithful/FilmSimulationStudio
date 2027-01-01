// The camera area: looks on this computer at the left, the camera's custom settings C1 to C7 at the right, and the backups of
// all seven behind a button there. A closed row only tells; a click opens it with every value and what can be done with it.
// There is one way to write: choose a look, by click or by dragging, and then the custom setting it goes to.
import { cleanLook, type Look } from '../core/look.mjs';
import { differences, isSameContent, lookFromSlot, lookWithSlot, slotFromLook, slotNameOf, SLOT_FIELDS, type SlotField } from '../core/slots.mjs';
import type { CameraBackup, CameraLibrary, CameraProgress, CameraRead, CameraSlot, CameraWriteError, Recipe, SavedLook, SlotContent } from '../shared/types.js';
import { editLook, NEW_LOOK } from './camera-edit.js';
import { writeDialog } from './camera-write.js';
import { applyLook } from './develop.js';
import { h, openDialog, type Child } from './dom.js';
import type { Toast } from './drag-tray.js';
import { canister, filmLabel } from './films.js';
import { getLocale, t } from './i18n.js';
import { icon, type IconName } from './icons.js';
import { lookOf, settingName, type LibraryEntry } from './look-text.js';
import { askName } from './prompt.js';
import { fieldName, fieldNames, fieldText, filmOf, filmText, keyLine } from './slot-text.js';
import { emit, on, setMode, state } from './state.js';

const { ft } = window;
type Tab = 'own' | 'recipes';
/** What is about to be written: a look, or a whole slot of a backup. */
interface Item { id: string; name: string; look?: Look; content?: SlotContent }

const root = document.getElementById('camera')!;
const list = h('div.cam-list');
const tabBar = h('nav.segments');
const listTools = h('div');
const library = h('aside.cam-library');
const header = h('header');
const hint = h('div.cam-hint');
const content = h('div.cam-content');

let toast: Toast = () => {};
let tab: Tab = 'own';
let kept: CameraLibrary = { looks: [], backups: [], snapshots: [], isLocked: false };
let labLooks: SavedLook[] = [];
let recipes: Recipe[] = [];
/** What was read last. Stays on the screen when the camera is gone. */
let camera: CameraRead | null = null;
/** Arrives one by one while the camera is read. */
let arriving = new Map<number, CameraSlot>();
let progress: CameraProgress = { state: 'idle', done: 0, total: 0 };
let problem: CameraWriteError | null = null;
/** The problem came while writing, so it is not certain any more what the camera holds. */
let isAfterWriting = false;
/** Something did not fit: the main process writes nothing until the camera was switched off and on. */
let needsRestart = false;
let chosen: Item | null = null;
let dragged: { item: Item } | { fromSlot: number } | null = null;
/** The list of backups, or the one that is open, instead of the camera. */
let backups: 'list' | CameraBackup['id'] | null = null;
let openSlot: number | null = null;

const isMac = () => state.env.platform === 'darwin';
const isBusy = () => progress.state !== 'idle';
const time = (ms: number) => new Intl.DateTimeFormat(getLocale(), { timeStyle: 'short' }).format(ms);
const dateTime = (ms: number) => new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(ms);
const button = (sign: IconName | null, text: string, onclick: () => unknown, kind: '' | '.primary' | '.quiet' = '.quiet', title = '') => h(`button${kind}`, { onclick, title }, sign && icon(sign), text);
/** Runs an action and says so when it fails. */
const act = (action: () => Promise<unknown>, failed: 'camFailed' | 'camImportFailed' = 'camFailed') => () => action().catch(() => toast(t(failed), 'reject', 4000));

export function initCamera(options: { toast: Toast }) {
  toast = options.toast;
  library.append(h('header', null, h('h2', null, t('camLibrary')), listTools), tabBar, list, h('div.cam-drop-note', null, icon('save'), t('camDropHere')));
  root.append(library, h('section.cam-camera', null, header, hint, content));
  acceptDrops(library, () => Boolean(dragged && 'fromSlot' in dragged), () => { if (dragged && 'fromSlot' in dragged) saveAsLook(camera!.slots[dragged.fromSlot - 1]!)(); });
  ft.on('camera', (next) => {
    progress = next;
    if (next.slot) arriving.set(next.slot.slot, next.slot);
    if (state.mode === 'camera' && !document.querySelector('dialog.slot-write')) drawCamera();
  });
  let mode = state.mode;
  on('mode', (next) => {
    if (next === 'camera') enter();
    else if (mode === 'camera' && isMac()) ft.cameraClose(); // free for the photo lab and for other programs
    mode = next;
  });
  on('looks', () => { if (state.mode === 'camera') loadLibrary(); });
}

/** Opens the area with this look chosen, so that only the custom setting is missing. */
export function chooseForCamera(entry: LibraryEntry) {
  tab = entry.look ? 'own' : 'recipes';
  backups = null;
  chosen = itemOf(entry);
  setMode('camera');
}

/** Esc: back by one step. */
export function leaveChoice() {
  if (chosen) chosen = null;
  else if (openSlot) openSlot = null;
  else if (backups) backups = backups === 'list' ? null : 'list';
  draw();
}

async function enter() {
  draw();
  await loadLibrary();
  list.querySelector('.chosen')?.scrollIntoView({ block: 'center' });
}

async function loadLibrary() {
  const [own, all] = await Promise.all([ft.getCameraLibrary(), ft.getLibrary()]);
  kept = own;
  labLooks = all.looks;
  recipes = all.recipes;
  draw();
}

// ---- What the camera does ----------------------------------------------------------------------------------------

async function read(): Promise<boolean> {
  if (isBusy() || !(await isAccepted())) return false;
  return take(await ft.cameraRead());
}

function take(answer: Awaited<ReturnType<typeof ft.cameraRead>>) {
  progress = { state: 'idle', done: 0, total: 0 };
  arriving = new Map();
  problem = answer.error ?? null;
  isAfterWriting = false;
  needsRestart ||= Boolean(problem?.restart);
  if (!answer.error) camera = answer;
  draw();
  return !answer.error;
}

async function backupAll() {
  if (isBusy() || !(await isAccepted())) return;
  const name = await askName(t('camBackupTitle'), t('camBackupName', new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium' }).format(Date.now())));
  if (!name) return;
  const answer = await ft.cameraBackup(name).catch((error: Error): { error: CameraWriteError } => ({ error: { code: 'unknown', reason: error.message } }));
  if (!take(answer) || answer.error) return;
  await loadLibrary();
  toast(t('camBackupDone', answer.backup.name), 'keep', 3000);
}

async function restarted() {
  await ft.developReset();
  problem = null;
  needsRestart = false;
  draw();
}

async function isAccepted() {
  if (state.settings.cameraAccepted) return true;
  const accept = async () => {
    Object.assign(state.settings, await ft.setSettings({ cameraAccepted: true }));
    dialog.close();
  };
  const dialog: HTMLDialogElement = h('dialog.sheet.consent', null,
    h('header', null, h('h2', null, t('camNoticeTitle')), h('p.dim', null, t('camNoticeLead'))),
    h('div.sheet-body', null, h('ul', null, t('camNoticePoints').map((point) => h('li', null, point)))),
    h('footer', null, h('button', { onclick: () => dialog.close() }, t('cancel')), h('button.primary', { onclick: accept }, t('noticeAccept'))));
  await openDialog(dialog);
  return state.settings.cameraAccepted;
}

function showConnection() {
  const dialog: HTMLDialogElement = h('dialog.sheet.consent', null, h('header', null, h('h2', null, t('camStepsTitle'))),
    h('div.sheet-body', null, h('ol', null, t('camSteps').map((step) => h('li', null, step)))),
    h('footer', null, h('button.primary', { onclick: () => dialog.close() }, t('done'))));
  return openDialog(dialog);
}

function explain({ code, reason }: CameraWriteError): string {
  if (code === 'apps') reason = reason.split(',').map((name) => t('appNames')[name] || name).join(', ');
  type Texts = Partial<Record<string, string | ((detail: string) => string)>>;
  const text = (t('camProblems') as Texts)[code] ?? (t('problems') as Texts)[code];
  return typeof text === 'function' ? text(reason) : text || t('unknownError');
}

/** Why nothing can be written to this slot now. */
function whyBlocked(slot: number) {
  if (needsRestart) return t('camRestartFirst');
  return slot === camera?.selected && !camera.proven.selectedSlot ? t('camIsSelected', slot) : '';
}

/** A look or a slot of a backup was put on this slot. */
async function assign(slot: number, item: Item, title = t('camWriteTitle', item.name, slot)) {
  if (!camera || isBusy()) return;
  if (whyBlocked(slot)) return toast(whyBlocked(slot), '', 6000);
  if (item.content) return write(slot, title, [{ label: '', content: item.content }]);
  const current = camera.slots[slot - 1]!;
  const { values, left } = slotFromLook(item.look!, current.values);
  await write(slot, title, [{ label: '', content: { name: slotNameOf(item.name) || current.name, values } }], left.map(({ key }) => settingName(key)));
}

/**
 * Changes a custom setting in place: the editor with what it holds, then the usual dialog before anything is written.
 * Only what was changed goes on, so everything a look cannot hold stays as it is.
 */
const editSlot = ({ slot, name, values }: CameraSlot) => act(async () => {
  if (whyBlocked(slot)) return toast(whyBlocked(slot), '', 6000);
  const before = lookFromSlot(values).look;
  const next = await editLook(t('camEditSlotTitle', slot), { name, look: before }, false, slot);
  if (!next || next === 'delete') return;
  const look = Object.fromEntries(Object.entries(next.look).filter(([key, value]) => before[key as keyof Look] !== value)) as Look;
  await assign(slot, { id: '', name: next.name, look }, t('camEditSlotTitle', slot));
});

/** What the slot held before this app wrote to it, the newest first; without what it holds now. */
const earlier = (slot: number) => kept.snapshots.filter((s) => s.slot === slot && !isSameContent(s, camera!.slots[slot - 1]!));
const putBack = (slot: number) => write(slot, t('camPutBackTitle', slot), earlier(slot).map((s) => ({ label: dateTime(s.created), content: { name: s.name, values: s.values } })));

async function write(slot: number, title: string, targets: { label: string; content: SlotContent }[], left: string[] = []) {
  if (!camera || !targets.length) return;
  const result = await writeDialog({ title, read: camera, slot, targets, left, explain });
  if (!result) return;
  progress = { state: 'idle', done: 0, total: 0 };
  if (result.written) {
    camera = { ...camera, slots: camera.slots.map((s) => (s.slot === slot ? result.written!.slot : s)) };
    problem = null;
  } else {
    problem = result.error!;
    isAfterWriting = true;
    needsRestart ||= Boolean(problem.restart);
    if (problem.code !== 'refused' && problem.code !== 'busy') camera = null;
  }
  chosen = null;
  await loadLibrary();
  if (result.putBack && (camera || await read())) await putBack(slot);
}

// ---- A look and a custom setting of the same name ---------------------------------------------------------------

interface Twin { entry: SavedLook; target: SlotContent['values']; fields: SlotField[] }
/** The look on this computer that has the name of the custom setting, and where the two differ. */
function twinOf(held: CameraSlot): Twin | null {
  if (!held.name) return null;
  const entry = [...labLooks, ...kept.looks].find((l) => slotNameOf(l.name).toLowerCase() === held.name.toLowerCase());
  return entry ? { entry, ...differences(entry.look, held.values) } : null;
}

/** Shows where the two differ and asks which one is right. */
async function sync(held: CameraSlot, { entry, target, fields }: Twin) {
  const dialog: HTMLDialogElement = h('dialog.sheet.slot-write', null,
    h('header', null, h('h2', null, t('camSyncTitle', entry.name)), h('p.dim', null, t('camSyncLead', held.slot))),
    h('div.sheet-body', null, h('table.write-table', null,
      h('thead', null, h('tr', null, h('th', null, t('camField')), h('th', null, t('camInLook')), h('th', null, t('camInCamera', held.slot)))),
      h('tbody', null, fields.map((field) => h('tr', null, h('th', { scope: 'row' }, fieldName(field)), h('td', null, fieldText(field, target)), h('td', null, fieldText(field, held.values))))))),
    h('footer', null, h('button', { onclick: () => dialog.close() }, t('cancel')), h('span.space'),
      h('button', { onclick: () => dialog.close('look') }, icon('save'), t('camToLook')),
      isMac() && !needsRestart && h('button', { onclick: () => dialog.close('camera') }, icon('camera'), t('camToCamera', held.slot))));
  const answer = await openDialog(dialog);
  if (answer === 'camera') return assign(held.slot, itemOf(entry));
  if (answer !== 'look') return;
  const look = lookWithSlot(entry.look, held.values);
  await (isFromLab(entry.id) ? ft.updateLook(entry.id, entry.name, look) : ft.updateCameraLook(entry.id, { look }));
  emit('looks');
  await loadLibrary();
  toast(t('camLookUpdated', entry.name, held.slot), 'keep', 4000);
}

// ---- Looks -------------------------------------------------------------------------------------------------------

const itemOf = (entry: LibraryEntry): Item => ({ id: entry.id, name: entry.name, look: cleanLook(lookOf(entry)) });
const isFromLab = (id: string) => labLooks.some((l) => l.id === id);

const saveAsLook = ({ slot, name, values }: CameraSlot) => act(async () => {
  const { look, lost } = lookFromSlot(values);
  const saved = await ft.saveLook(name || `C${slot}`, look);
  tab = 'own';
  emit('looks'); // one list: the photo lab shows it too
  await loadLibrary();
  list.scrollTop = 0;
  toast([t('camLookSaved', saved.name), lost.length && t('camLost', fieldNames(lost))].filter(Boolean).join('. '), 'keep', lost.length ? 9000 : 3000);
});

const create = act(async () => {
  const made = await editLook(t('camCreateTitle'), { name: t('camNewName'), look: NEW_LOOK });
  if (!made || made === 'delete') return;
  const saved = await ft.saveLook(made.name, made.look);
  emit('looks');
  await loadLibrary();
  list.scrollTop = 0;
  toast(t('camSaved', saved.name), 'keep');
});

const duplicate = ({ name, look }: Item) => act(async () => {
  chosen = itemOf(await ft.saveLook(tab === 'recipes' ? name : t('camCopyOf', name), look!));
  tab = 'own';
  emit('looks');
  await loadLibrary();
  list.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' });
});

const edit = (entry: SavedLook) => act(async () => {
  const next = await editLook(t('camEditTitle'), entry, true);
  if (!next) return;
  const isLab = isFromLab(entry.id);
  if (next === 'delete') {
    await (isLab ? ft.deleteLook(entry.id) : ft.removeFromCameraLibrary('looks', entry.id));
    chosen = null;
    offerUndo(entry.name, () => (isLab ? ft.saveLook(entry.name, entry.look) : ft.restoreToCameraLibrary(entry.id)), isLab);
  } else {
    chosen = itemOf(await (isLab ? ft.updateLook(entry.id, next.name, next.look) : ft.updateCameraLook(entry.id, next)));
    toast(t('camSaved', chosen.name), 'keep');
  }
  if (isLab) emit('looks'); // the photo lab shows them too
  await loadLibrary();
});

function offerUndo(name: string, undo: () => Promise<unknown>, isLab = false) {
  toast(t('camDeleted', name), 'reject', 8000, { label: t('kUndo'), run: act(async () => {
    await undo();
    if (isLab) emit('looks');
    await loadLibrary();
  }) });
}

function drawLibrary() {
  const names: Tab[] = ['own', 'recipes'];
  tabBar.replaceChildren(...names.map((name) => h(`button${name === tab ? '.active' : ''}`, { ariaPressed: String(name === tab), onclick: () => { tab = name; chosen = null; draw(); } }, t('camTabs')[name])));
  listTools.replaceChildren(...(tab === 'own' && !kept.isLocked ? [button('plus', t('camNewLook'), create)] : []));
  const own = [...kept.looks, ...labLooks].sort((a, b) => b.created - a.created);
  const rows = tab === 'own' ? own.map((entry) => lookRow(entry, entry)) : recipes.map((entry) => lookRow(entry));
  list.replaceChildren(...(kept.isLocked ? [h('p.note', null, t('camLocked'))] : []), ...(rows.length ? rows : [h('p.note', null, t('camNoLooks'))]));
}

/** @param own the same entry when it can be edited */
function lookRow(entry: LibraryEntry, own?: SavedLook) {
  const item = itemOf(entry);
  const isChosen = chosen?.id === item.id;
  const film = item.look!.film ?? null;
  const row = h('button.quiet.recipe-row', { ariaPressed: String(isChosen), onclick: () => choose(isChosen ? null : item) }, canister(film),
    h('span', null, h('strong', null, item.name), h('span.dim', null, film ? filmLabel(film) : '')), own && isFromLab(own.id) && h('i.cam-lab', { title: t('camFromLab') }, icon('lab')));
  row.classList.toggle('active', isChosen);
  const canTry = state.source && state.view.some((p) => p.raw);
  return h(`div.cam-item${isChosen ? '.chosen' : ''}`, { draggable: true, ondragstart: (event) => startDrag(event, { item }), ondragend: endDrag }, row,
    isChosen && h('div.cam-actions', null, own && !(kept.isLocked && !isFromLab(own.id)) && button('edit', t('camEdit'), edit(own)),
      canTry && button('lab', t('camTry'), () => applyLook(item.look!, { id: '', name: item.name, look: item.look!, created: 0 })), !kept.isLocked && button('copy', t('camDuplicate'), duplicate(item))));
}

function choose(item: Item | null) {
  chosen = item;
  openSlot = null;
  if (item) backups = null;
  draw();
}

// ---- The camera and its backups ----------------------------------------------------------------------------------

const SLOTS = [1, 2, 3, 4, 5, 6, 7];
const differs = (held: CameraSlot) => (twinOf(held)?.fields.length ?? 0) > 0;

function drawCamera() {
  const set = kept.backups.find((b) => b.id === backups);
  if (backups && backups !== 'list' && !set) backups = 'list';
  const item = chosen ?? (dragged && 'item' in dragged ? dragged.item : null);
  hint.hidden = true;
  if (set) drawSet(set);
  else if (backups) drawBackups();
  else {
    const isReading = isBusy() && (progress.state === 'reading' || arriving.size > 0);
    drawHeader(t('camHeading'), statusText(), [
      button(null, t('camBackups', kept.backups.length), () => { backups = 'list'; openSlot = null; draw(); }, ''),
      camera && !isBusy() && !kept.isLocked && button('backUp', t('camBackup'), backupAll, '', t('camBackupHint')),
      camera && !isBusy() && button('camera', t('camReadAgain'), read, '', t('camReadHint'))]);
    if (!camera && !isReading) content.replaceChildren(emptyState(item));
    else {
      if (!isBusy()) drawHint(item);
      content.replaceChildren(...SLOTS.map((slot) => {
        const held = (isReading ? arriving.get(slot) : camera?.slots[slot - 1]) ?? null;
        const twin = held && !isBusy() ? twinOf(held) : null;
        return slotCard(slot, held, isBusy() ? null : item, held && !isBusy() && [
          twin && twin.fields.length > 0 && button('copy', t('camSync'), act(() => sync(held, twin)), '', t('camDiffers', twin.entry.name)),
          isMac() && !needsRestart && button('edit', t('camEdit'), editSlot(held), ''),
          !kept.isLocked && button('save', t('camSaveLook'), saveAsLook(held), ''),
          !needsRestart && earlier(slot).length > 0 && button('reset', t('camPutBack'), () => putBack(slot), '')]);
      }));
    }
  }
}

function drawHeader(title: string, text: string, tools: Child, back?: () => void) {
  header.replaceChildren(h('div.cam-title', null, back && h('button.quiet.icon-only', { title: t('camBack'), aria: t('camBack'), onclick: back }, icon('back')), h('div', null, h('h2', null, title), h('p.dim', null, text))), h('div.cam-tools', null, tools));
}

function statusText() {
  if (isBusy()) return progress.state === 'reading' && progress.done ? t('camReadingOf', progress.done, progress.total) : t('camStates')[progress.state];
  return [state.env.simulatedCamera && t('camSimulated'), camera && t('camReadAt', camera.model, camera.firmware, time(camera.read))].filter(Boolean).join(' · ');
}

/** One line above the rows: what a click on them does now. */
function drawHint(item: Item | null) {
  if (!item && !needsRestart) return;
  hint.hidden = false;
  hint.classList.toggle('warned', needsRestart);
  hint.replaceChildren(h('span', null, needsRestart ? `${t('camRestartTitle')}.` : t('camChooseSlot', item!.name)), needsRestart ? button(null, t('restarted'), restarted, '') : button(null, t('cancel'), () => choose(null)));
}

/** Nothing read yet: one sentence and one button. */
function emptyState(item: Item | null) {
  const help = h('button.quiet.icon-only', { title: t('camStepsTitle'), aria: t('camStepsTitle'), onclick: showConnection }, icon('help'));
  const readButton = button('camera', t('camRead'), read, '.primary', t('camReadHint'));
  const box = (title: string, text: string, ...actions: Child[]) => h('div.cam-empty', null, title && h('h3', null, title), h('p', null, text), actions.length > 0 && h('div', null, actions));
  if (isBusy()) return box('', t('camStates')[progress.state]);
  if (!isMac()) return box('', t('camProblems').platform);
  if (problem?.powerCycle) return box(t('restartTitle'), t('camRestartText'), button(null, t('restarted'), restarted, '.primary'));
  if (needsRestart) return box(t('camRestartTitle'), [problem && explain(problem), t('camRestartHint')].filter(Boolean).join(' '), button(null, t('restarted'), restarted, '.primary'), button('camera', t('camRead'), read, ''));
  if (problem) return box(t(isAfterWriting ? 'camReadNow' : 'camProblemTitle'), explain(problem), readButton, help);
  return box('', item ? t('camReadToWrite', item.name) : t('camConnect'), readButton, help);
}

/**
 * One custom setting in one line. A click opens it below, or, while something is chosen, puts that on it.
 * @param actions what can be done with it once it is open
 */
function slotCard(slot: number, held: CameraSlot | null, item: Item | null, actions: Child) {
  const isOpen = openSlot === slot && Boolean(held) && !item;
  const isBlocked = Boolean(item && whyBlocked(slot));
  const isInCamera = !backups;
  const film = held && filmOf(held.values);
  const line = h('button.cam-row', {
    disabled: !held, title: item ? whyBlocked(slot) || t('camSlotHint', slot) : '', onclick: () => { if (item) assign(slot, item); else { openSlot = isOpen ? null : slot; drawCamera(); } },
  }, h('span.cam-number', null, `C${slot}`), h('span.cam-roll', null, held && canister(film)),
  h('span.cam-name', null, h('strong', null, held ? held.name || h('span.dim', null, t('camNoName')) : ''), h('span.dim', null, held ? filmText(held.values) : '')),
  h('span.cam-line', null, held ? keyLine(held.values) : ''), isInCamera && held && !isBusy() && differs(held) && h('span.cam-selected.cam-differs', { title: t('camDiffers', twinOf(held)!.entry.name) }, t('camDiffersShort')),
  isInCamera && held && camera?.selected === slot && h('span.cam-selected', null, t('camSelected')));
  if (!item) line.ariaExpanded = String(isOpen);
  const element = h('article.cam-card', { ondragend: endDrag, ondragstart: (event) => startDrag(event, { fromSlot: slot }) }, line,
    isOpen && h('div.cam-open', null, h('dl', null, SLOT_FIELDS.map((field) => h('div', null, h('dt', null, fieldName(field)), h('dd', null, fieldText(field, held!.values))))), h('div.cam-actions', null, actions)));
  for (const [name, isSet] of [['open', isOpen], ['target', Boolean(item) && !isBlocked], ['blocked', isBlocked]] as const) element.classList.toggle(name, isSet);
  if (isInCamera && held) {
    element.draggable = !item && !isBusy();
    acceptDrops(element, () => Boolean(dragged && 'item' in dragged), () => { if (dragged && 'item' in dragged) assign(slot, dragged.item); });
  }
  return element;
}

function drawBackups() {
  drawHeader(t('camBackupsTitle'), t('camBackupsText'), !kept.isLocked && button(null, t('camImport'), act(importBackup, 'camImportFailed'), ''), () => { backups = null; draw(); });
  const rows = [...kept.backups].reverse().map((b) => h('article.cam-card', null, h('button.cam-row.cam-set', { onclick: () => { backups = b.id; openSlot = null; draw(); } },
    h('span.cam-name', null, h('strong', null, b.name), h('span.dim', null, dateTime(b.created))), h('span.cam-line', null, b.slots.map((s) => s.name || `C${s.slot}`).join(' · ')), icon('forward'))));
  content.replaceChildren(...(rows.length ? rows : [h('p.note', null, t('camNoBackups'))]));
}

function drawSet(set: CameraBackup) {
  const back = () => { backups = 'list'; openSlot = null; draw(); };
  drawHeader(set.name, [dateTime(set.created), set.model, set.firmware].filter(Boolean).join(' · '), [
    !kept.isLocked && button('edit', t('camRename'), act(async () => {
      const name = await askName(t('camRename'), set.name);
      if (name) await ft.renameCameraBackup(set.id, name);
      await loadLibrary();
    }), ''),
    button('dragOut', t('camExport'), act(async () => { if (await ft.exportCameraBackup(set.id)) toast(t('camExported'), 'keep'); }), ''),
    !kept.isLocked && button('trash', t('camDelete'), act(async () => {
      await ft.removeFromCameraLibrary('backups', set.id);
      back();
      await loadLibrary();
      offerUndo(set.name, () => ft.restoreToCameraLibrary(set.id));
    }), '')], back);
  content.replaceChildren(...set.slots.map((s) => slotCard(s.slot, s, null, [
    !kept.isLocked && button('save', t('camSaveLook'), saveAsLook(s), ''),
    isMac() && button('camera', t('camWriteTo'), () => choose({ id: `${set.id}/${s.slot}`, name: s.name || `C${s.slot}`, content: { name: s.name, values: s.values } }), '')])));
}

async function importBackup() {
  const backup = await ft.importCameraBackup();
  if (!backup) return;
  await loadLibrary();
  toast(t('camImported', backup.name), 'keep', 3000);
}

// ---- Dragging ----------------------------------------------------------------------------------------------------

function startDrag(event: DragEvent, what: NonNullable<typeof dragged>) {
  dragged = what;
  event.dataTransfer!.effectAllowed = 'copy';
  event.dataTransfer!.setData('text/plain', 'item' in what ? what.item.name : `C${what.fromSlot}`);
  if ('fromSlot' in what) library.classList.add('takes');
  else {
    backups = null;
    // Not before the drag has begun: changing the page within this event can end it.
    setTimeout(() => { if (dragged) drawCamera(); });
  }
}
function endDrag() {
  const wasItem = dragged && 'item' in dragged;
  dragged = null;
  library.classList.remove('takes', 'drop-target');
  if (wasItem) drawCamera();
}
function acceptDrops(element: HTMLElement, accepts: () => boolean, drop: () => void) {
  element.addEventListener('dragover', (event) => {
    if (!accepts()) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = 'copy';
    element.classList.add('drop-target');
  });
  element.addEventListener('dragleave', (event) => { if (!element.contains(event.relatedTarget as Node | null)) element.classList.remove('drop-target'); });
  element.addEventListener('drop', (event) => {
    if (!accepts()) return;
    event.preventDefault();
    drop();
    endDrag();
  });
}

function draw() {
  if (state.mode !== 'camera') return;
  const { scrollTop } = list;
  drawLibrary();
  list.scrollTop = scrollTop;
  drawCamera();
}
