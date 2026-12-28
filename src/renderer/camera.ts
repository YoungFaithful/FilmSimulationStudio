// The camera area: at the left what is kept on the computer, at the right the camera's custom settings C1 to C7. Everything that
// can be dragged can also be done with a click: choose an entry at the left, then a card at the right offers to take it.
import { cleanLook, type Look } from '../core/look.mjs';
import { lookFromSlot, slotFromLook, slotNameOf } from '../core/slots.mjs';
import type { CameraBackup, CameraLibrary, CameraProgress, CameraRead, CameraSlot, CameraSnapshot, CameraWriteError, Recipe, SavedLook, SlotContent } from '../shared/types.js';
import { editLook, NEW_LOOK } from './camera-edit.js';
import { valuesDialog, writeDialog } from './camera-write.js';
import { applyLook } from './develop.js';
import { h, openDialog, type Child } from './dom.js';
import type { Toast } from './drag-tray.js';
import { canister, filmColour, filmLabel } from './films.js';
import { getLocale, t } from './i18n.js';
import { icon, type IconName } from './icons.js';
import { groupSummary, lookOf, settingName, type LibraryEntry } from './look-text.js';
import { askName } from './prompt.js';
import { fieldNames, filmOf, filmText, keyValues } from './slot-text.js';
import { emit, on, setMode, state } from './state.js';

const { ft } = window;
type Tab = 'own' | 'lab' | 'recipes' | 'backups';
const TABS: Tab[] = ['own', 'lab', 'recipes', 'backups'];
/** Something at the left that can go into the camera. */
interface Item { id: string; name: string; look?: Look; /** A whole slot instead of a look. */ content?: SlotContent; /** Only this slot makes sense. */ slot?: number }

const root = document.getElementById('camera')!;
const list = h('div.cam-list');
const tabBar = h('nav.segments');
const listTools = h('div.cam-list-tools');
const library = h('aside.cam-library');
const cards = h('div.cam-cards');
const guide = h('div.cam-guide');
const status = h('p.dim');
const readButton = h('button', { onclick: () => read(), title: '' });
const backupButton = h('button', { onclick: () => backupAll() });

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
/** The problem came while writing, so the cards do not show for certain what the camera holds. */
let isAfterWriting = false;
/** Something did not fit: the main process writes nothing until the camera was switched off and on. */
let needsRestart = false;
let chosen: Item | null = null;
let openBackup: string | null = null;
let dragged: { item: Item } | { fromSlot: number } | null = null;

const isMac = () => state.env.platform === 'darwin';
const isBusy = () => progress.state !== 'idle';
const canWrite = () => Boolean(camera) && !isBusy() && !needsRestart;
const time = (ms: number) => new Intl.DateTimeFormat(getLocale(), { timeStyle: 'short' }).format(ms);
const dateTime = (ms: number) => new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(ms);
const slotTitle = ({ slot, name }: CameraSlot) => `C${slot}${name ? `  ${name}` : ''}`;
const button = (sign: IconName | null, text: string, onclick: () => unknown, kind: '' | '.primary' | '.quiet' = '.quiet', title = '') => h(`button${kind}`, { onclick, title }, sign && icon(sign), text);
/** Runs an action and says so when it fails. */
const act = (action: () => Promise<unknown>, failed: 'camFailed' | 'camImportFailed' = 'camFailed') => () => action().catch(() => toast(t(failed), 'reject', 4000));

export function initCamera(options: { toast: Toast }) {
  toast = options.toast;
  library.append(h('header', null, h('h2', null, t('camLibrary')), listTools), tabBar, list, h('div.cam-drop-note', null, icon('save'), t('camDropHere')));
  root.append(library, h('section.cam-camera', null,
    h('header', null, h('div', null, h('h2', null, t('camHeading')), status), h('div.cam-tools', null, backupButton, readButton)), guide, cards));
  acceptDrops(library, () => Boolean(dragged && 'fromSlot' in dragged), () => { if (dragged && 'fromSlot' in dragged) saveSlotAsLook(dragged.fromSlot)(); });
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

/** Opens the area with this look chosen, so that only the slot is missing. */
export async function chooseForCamera(entry: LibraryEntry) {
  tab = entry.look ? 'lab' : 'recipes';
  chosen = itemOf(entry);
  setMode('camera');
}

/** Esc: nothing is chosen any more. */
export function leaveChoice() {
  if (!chosen) return;
  chosen = null;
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
  tab = 'backups';
  openBackup = answer.backup.id;
  await loadLibrary();
  toast(t('camBackupDone', answer.backup.name), 'keep', 3000);
}

/** The state of the camera is known again only after it was switched off and on. */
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

function explain({ code, reason }: CameraWriteError): string {
  if (code === 'apps') reason = reason.split(',').map((name) => t('appNames')[name] || name).join(', ');
  type Texts = Partial<Record<string, string | ((detail: string) => string)>>;
  const text = (t('camProblems') as Texts)[code] ?? (t('problems') as Texts)[code];
  return typeof text === 'function' ? text(reason) : text || t('unknownError');
}

async function writeTo(slot: number, item: Item) {
  if (!canWrite()) return;
  const current = camera!.slots[slot - 1]!;
  let target: SlotContent;
  let left: string[] = [];
  if (item.content) target = item.content;
  else {
    const made = slotFromLook(item.look!, current.values);
    target = { name: slotNameOf(item.name) || current.name, values: made.values };
    left = made.left.map(({ key }) => settingName(key));
  }
  const isBack = item.slot === slot;
  const result = await writeDialog({ title: isBack ? t('camPutBackTitle', slot) : t('camWriteTitle', item.name, slot), read: camera!, slot, target, left, explain });
  if (!result) return;
  progress = { state: 'idle', done: 0, total: 0 };
  const snapshot = result.written?.snapshot ?? result.error?.snapshot;
  if (result.written) {
    camera = { ...camera!, slots: camera!.slots.map((s) => (s.slot === slot ? result.written!.slot : s)) };
    problem = null;
  } else {
    problem = result.error!;
    isAfterWriting = true;
    needsRestart ||= Boolean(problem.restart);
    // Whether the cards still show what the camera holds is not certain any more.
    if (problem.code !== 'refused' && problem.code !== 'busy') camera = null;
  }
  chosen = null;
  await loadLibrary();
  const before = kept.snapshots.find((s) => s.id === snapshot);
  if (result.putBack && before && (camera || await read())) await writeTo(slot, snapshotItem(before));
}

// ---- The library -------------------------------------------------------------------------------------------------

const itemOf = (entry: LibraryEntry): Item => ({ id: entry.id, name: entry.name, look: cleanLook(lookOf(entry)) });
const snapshotItem = (s: CameraSnapshot): Item => ({ id: s.id, name: s.name || `C${s.slot}`, content: { name: s.name, values: s.values }, slot: s.slot });

const saveSlotAsLook = (slot: number) => act(async () => {
  const from = camera!.slots[slot - 1]!;
  const { look, lost } = lookFromSlot(from.values);
  const saved = await ft.createCameraLook(from.name || `C${slot}`, look);
  tab = 'own';
  chosen = itemOf(saved);
  await loadLibrary();
  list.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' });
  toast([t('camLookSaved', saved.name), lost.length && t('camLost', fieldNames(lost))].filter(Boolean).join('. '), 'keep', lost.length ? 9000 : 3000);
});

async function createLook(title: string, initial: { name: string; look: Look }) {
  const made = await editLook(title, initial);
  if (!made) return;
  const saved = await ft.createCameraLook(made.name, made.look);
  tab = 'own';
  chosen = itemOf(saved);
  await loadLibrary();
  toast(t('camSaved', saved.name), 'keep');
}

/** Deletes at once; the message offers the way back. */
const remove = (kind: 'looks' | 'backups' | 'snapshots', id: string, name: string) => act(async () => {
  await ft.removeFromCameraLibrary(kind, id);
  if (chosen?.id.startsWith(id)) chosen = null; // or a slot of this set
  await loadLibrary();
  toast(t('camDeleted', name), 'reject', 8000, { label: t('kUndo'), run: act(async () => { await ft.restoreToCameraLibrary(id); await loadLibrary(); }) });
});
const removeLabLook = ({ id, name, look }: SavedLook) => act(async () => {
  await ft.deleteLook(id);
  chosen = null;
  emit('looks');
  toast(t('camDeleted', name), 'reject', 8000, { label: t('kUndo'), run: act(async () => { await ft.saveLook(name, look); emit('looks'); }) });
});
const rename = (title: string, name: string, save: (name: string) => Promise<unknown>) => act(async () => {
  const next = await askName(title, name);
  if (!next) return;
  await save(next);
  chosen = null;
  await loadLibrary();
});

function drawLibrary() {
  library.classList.toggle('is-locked', kept.isLocked);
  tabBar.replaceChildren(...TABS.map((name) => h(`button${name === tab ? '.active' : ''}`, { ariaPressed: String(name === tab), onclick: () => { tab = name; chosen = null; draw(); } }, t('camTabs')[name])));
  listTools.replaceChildren(...(kept.isLocked ? [] : tab === 'own' ? [button('plus', t('camNewLook'), act(() => createLook(t('camCreateTitle'), { name: t('camNewName'), look: NEW_LOOK })))]
    : tab === 'backups' ? [button(null, t('camImport'), act(importBackup, 'camImportFailed'))] : []));
  const rows = { own: () => kept.looks.map(ownRow), lab: () => labLooks.map(labRow), recipes: () => recipes.map(recipeRow), backups: backupRows }[tab]();
  list.replaceChildren(
    ...(kept.isLocked ? [h('p.note', null, t('camLocked'))] : []),
    ...(rows.length ? (tab === 'backups' ? rows : [h('p.note', null, t('camDragHint')), ...rows]) : [h('p.note', null, t('camEmpty')[tab])]));
}

const nothing = { look: {} } as Parameters<typeof groupSummary>[2];
/** The film is said by the picture and the first word. */
function lookLine(look: Look) {
  const { film, ...rest } = look;
  return [film && filmLabel(film), groupSummary(Object.keys(rest) as (keyof Look)[], rest, nothing)].filter(Boolean).join(' · ');
}

/** One entry. A click chooses it: then it shows what can be done with it, and the cards at the right offer to take it. */
function itemRow(item: Item, film: string | null, line: string, actions: Child) {
  const isChosen = chosen?.id === item.id;
  const row = h('button.quiet.recipe-row', { ariaExpanded: String(isChosen), onclick: () => { chosen = isChosen ? null : item; draw(); } }, canister(film), h('span', null, h('strong', null, item.name), h('span.dim', null, line)));
  row.classList.toggle('active', isChosen);
  const element = h(`div.cam-item${isChosen ? '.chosen' : ''}`, { draggable: true, ondragstart: (event) => startDrag(event, { item }), ondragend: endDrag }, row,
    isChosen && h('div.cam-item-more', null, slotPicker(item), h('div.cam-actions', null, actions)));
  return element;
}

/** "C1 ... C7": the same as dragging. */
function slotPicker(item: Item) {
  return h('div.cam-picker', null, h('span.dim', null, t(needsRestart ? 'camRestartFirst' : camera ? 'camWriteTo' : 'camReadFirst')),
    h('div.segments', null, [1, 2, 3, 4, 5, 6, 7].map((slot) => h('button', { disabled: !canWrite(), title: t('camSlotHint', slot), aria: t('camSlotHint', slot), onclick: () => writeTo(slot, item) }, `C${slot}`))));
}

function tryButton(look: Look, name: string) {
  const canTry = Boolean(state.source && state.view.some((p) => p.raw));
  const element = button('lab', t('camTry'), () => applyLook(look, { id: '', name, look, created: 0 }), '.quiet', canTry ? '' : t('tryOnHint'));
  element.disabled = !canTry;
  return element;
}
const duplicateButton = ({ name, look }: Item) => button('copy', t('camDuplicateEdit'), act(() => createLook(t('camEditTitle'), { name, look: look! })));

function ownRow(entry: SavedLook) {
  const item = itemOf(entry);
  return itemRow(item, entry.look.film ?? null, lookLine(entry.look), [
    button('edit', t('camEdit'), act(async () => {
      const next = await editLook(t('camEditTitle'), entry);
      if (!next) return;
      chosen = itemOf(await ft.updateCameraLook(entry.id, next));
      await loadLibrary();
      toast(t('camSaved', chosen.name), 'keep');
    })),
    button('copy', t('camDuplicate'), act(async () => { chosen = itemOf(await ft.createCameraLook(t('camCopyOf', entry.name), entry.look)); await loadLibrary(); })),
    tryButton(item.look!, entry.name),
    button(null, t('camRename'), rename(t('renameTitle'), entry.name, (name) => ft.updateCameraLook(entry.id, { name }))),
    button('trash', t('camDelete'), remove('looks', entry.id, entry.name))]);
}
function labRow(entry: SavedLook) {
  const item = itemOf(entry);
  return itemRow(item, entry.look.film ?? null, lookLine(entry.look), [
    duplicateButton(item), tryButton(item.look!, entry.name), button(null, t('camRename'), rename(t('renameTitle'), entry.name, (name) => ft.renameLook(entry.id, name))), button('trash', t('camDelete'), removeLabLook(entry))]);
}
function recipeRow(entry: Recipe) {
  const item = itemOf(entry);
  return itemRow(item, item.look!.film ?? null, lookLine(item.look!), [duplicateButton(item), tryButton(item.look!, entry.name)]);
}

function backupRows() {
  const sets = [...kept.backups].reverse().map(backupBox);
  const snapshots = kept.snapshots.map((s) => itemRow(snapshotItem(s), filmOf(s.values), `C${s.slot} · ${dateTime(s.created)}`, [
    button('reset', t('camPutBack'), () => writeTo(s.slot, snapshotItem(s)), '.quiet', camera ? '' : t('camReadFirst')),
    button('info', t('camAllValues'), () => valuesDialog(slotTitle(s), s)), button('trash', t('camDelete'), remove('snapshots', s.id, s.name || `C${s.slot}`))]));
  return [
    ...(sets.length ? [h('h3', null, t('camSets')), ...sets] : []),
    ...(snapshots.length ? [h('h3', { title: t('camSnapshotsHint') }, t('camSnapshots')), ...snapshots] : []),
  ];
}

function backupBox(backup: CameraBackup) {
  const isOpen = openBackup === backup.id;
  const facts = [dateTime(backup.created), backup.model, backup.firmware].filter(Boolean).join(' · ');
  return h(`section.cam-set${isOpen ? '.open' : ''}`, null,
    h('button.quiet.cam-set-title', { ariaExpanded: String(isOpen), onclick: () => { openBackup = isOpen ? null : backup.id; draw(); } }, icon('forward'), h('span', null, h('strong', null, backup.name), h('span.dim', null, facts))),
    isOpen && h('div.cam-actions', null, button(null, t('camRename'), rename(t('camRename'), backup.name, (name) => ft.renameCameraBackup(backup.id, name))),
      button('dragOut', t('camExport'), act(async () => { if (await ft.exportCameraBackup(backup.id)) toast(t('camExported'), 'keep'); })), button('trash', t('camDelete'), remove('backups', backup.id, backup.name))),
    isOpen && backup.slots.map((s) => itemRow({ id: `${backup.id}/${s.slot}`, name: s.name || `C${s.slot}`, content: { name: s.name, values: s.values } }, filmOf(s.values), `C${s.slot} · ${filmText(s.values)}`, [
      button('info', t('camAllValues'), () => valuesDialog(slotTitle(s), s)),
      button('save', t('camSaveLook'), act(async () => {
        const { look, lost } = lookFromSlot(s.values);
        const saved = await ft.createCameraLook(s.name || `C${s.slot}`, look);
        toast([t('camLookSaved', saved.name), lost.length && t('camLost', fieldNames(lost))].filter(Boolean).join('. '), 'keep', lost.length ? 9000 : 3000);
        await loadLibrary();
      }))])));
}

async function importBackup() {
  const backup = await ft.importCameraBackup();
  if (!backup) return;
  openBackup = backup.id;
  await loadLibrary();
  toast(t('camImported', backup.name), 'keep', 3000);
}

// ---- The camera --------------------------------------------------------------------------------------------------

function drawCamera() {
  const canRead = isMac() && !isBusy() && !problem?.powerCycle;
  readButton.replaceChildren(icon('camera'), t(camera ? 'camReadAgain' : 'camRead'));
  readButton.title = t('camReadHint');
  readButton.disabled = !canRead;
  readButton.classList.toggle('primary', !camera);
  backupButton.replaceChildren(icon('backUp'), t('camBackup'));
  backupButton.title = t('camBackupHint');
  backupButton.disabled = !canRead || kept.isLocked;
  status.textContent = progress.state === 'reading' && progress.done ? t('camReadingOf', progress.done, progress.total) : isBusy() ? t('camStates')[progress.state]
    : [state.env.simulatedCamera && t('camSimulated'), camera && t('camReadAt', camera.model, camera.firmware, time(camera.read))].filter(Boolean).join(' · ');
  drawGuide();
  const isFresh = isBusy() && (progress.state === 'reading' || arriving.size > 0);
  cards.replaceChildren(...[1, 2, 3, 4, 5, 6, 7].map((slot) => card(slot, (isFresh ? arriving.get(slot) : camera?.slots[slot - 1]) ?? null)));
}

function drawGuide() {
  const isShown = !isMac() || Boolean(problem) || needsRestart || (!camera && !isBusy());
  guide.hidden = !isShown;
  if (!isShown) return;
  const steps = [h('h3', null, t('camStepsTitle')), h('ol', null, t('camSteps').map((step) => h('li', null, step)))];
  if (!isMac()) guide.replaceChildren(h('p', null, t('camProblems').platform));
  else if (problem?.powerCycle) guide.replaceChildren(h('div.warning', null, icon('warn'), h('strong', null, t('restartTitle'))), h('p', null, t('camRestartText')), button(null, t('restarted'), restarted, '.primary'));
  else if (needsRestart) guide.replaceChildren(h('div.warning', null, icon('warn'), h('strong', null, t('camRestartTitle'))), h('p', null, [problem && explain(problem), t('camRestartHint')].filter(Boolean).join(' ')), button(null, t('restarted'), restarted, '.primary'));
  else if (problem) guide.replaceChildren(h('div.warning', null, icon('warn'), h('strong', null, t(isAfterWriting ? 'camReadNow' : 'camProblemTitle'))), h('p', null, explain(problem)), ...(['apps', 'noCamera', 'mode', 'open'].includes(problem.code) ? steps : []));
  else guide.replaceChildren(...steps);
}

function card(slot: number, content: CameraSlot | null) {
  const film = content && filmOf(content.values);
  const canTake = Boolean(camera && content && !isBusy());
  const before = kept.snapshots.find((s) => s.slot === slot);
  const element = h(`article.cam-card${content ? '' : '.unread'}`, { ondragend: endDrag, ondragstart: (event) => startDrag(event, { fromSlot: slot }) },
    h('header', null, h('span.cam-number', null, `C${slot}`), h('strong', { title: content?.name ?? '' }, content ? content.name || h('span.dim', null, t('camNoName')) : ''),
      content && camera?.selected === slot && !isBusy() && h('span.cam-selected', { title: t('camSelectedHint') }, t('camSelected'))),
    h('div.cam-film', null, canister(film, { leader: true }), h('span', null, content ? filmText(content.values) : t('camNotRead'))),
    content && h('dl', null, keyValues(content.values).map(([name, value]) => [h('dt', null, name), h('dd', null, value)])),
    canTake && h('footer', null,
      chosen && h('button.cam-take', { disabled: !canWrite(), onclick: () => writeTo(slot, chosen!) }, icon('camera'), h('span', null, t('camWriteHere', chosen.name))),
      h('button.quiet.icon-only', { title: t('camAllValues'), aria: t('camAllValues'), onclick: () => valuesDialog(slotTitle(content!), content!) }, icon('info')),
      h('button.quiet', { onclick: saveSlotAsLook(slot), disabled: kept.isLocked }, icon('save'), t('camSaveLook')),
      before && h('button.quiet', { disabled: !canWrite(), title: t('camPutBackHint', dateTime(before.created)), onclick: () => writeTo(slot, snapshotItem(before)) }, icon('reset'), t('camPutBackNow'))));
  element.draggable = canTake;
  if (film) element.style.setProperty('--film', filmColour(film));
  acceptDrops(element, () => canTake && canWrite() && Boolean(dragged && 'item' in dragged), () => { if (dragged && 'item' in dragged) writeTo(slot, dragged.item); });
  return element;
}

// ---- Dragging ----------------------------------------------------------------------------------------------------

function startDrag(event: DragEvent, what: NonNullable<typeof dragged>) {
  dragged = what;
  event.dataTransfer!.effectAllowed = 'copy';
  event.dataTransfer!.setData('text/plain', 'item' in what ? what.item.name : `C${what.fromSlot}`);
  root.classList.add('item' in what ? 'drags-look' : 'drags-slot');
}
function endDrag() {
  dragged = null;
  root.classList.remove('drags-look', 'drags-slot');
  for (const element of root.querySelectorAll('.drop-target')) element.classList.remove('drop-target');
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
