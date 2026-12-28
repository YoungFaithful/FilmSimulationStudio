// The handle for dragging photos out of the app, into a browser or the Finder. The main process picks the files. It hands
// out temporary copies, which are made in the background as soon as photos are ticked, unless the user wants the originals.
import type { DragState } from '../shared/types.js';
import { h, openDialog } from './dom.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { dragLocationChoice } from './location-online.js';
import { mayHaveLocation } from './location-state.js';
import { emit, state, type PagePhoto } from './state.js';

const { ft } = window;
const PREPARE_DELAY_MS = 250; // ticking several photos in a row is one change
/** What will be dragged of a photo: the newest developed picture, else the HIF or JPEG, else the video. */
const hasPicture = (photo: PagePhoto) => Boolean(photo.versions.length || photo.image || photo.video);
/** Something the user can do about a message. */
export interface ToastAction { label: string; run: () => unknown }
/** Shows a short message. @param kind class of the message */
export type Toast = (text: string, kind?: string, duration?: number, action?: ToastAction) => void;
let notify: Toast = () => {};

/** What was asked for last. There is one set of copies, whichever handle is on the screen. */
let wanted: { key: string; request: number } | null = null;
let progress: DragState | null = null;
let timer: ReturnType<typeof setTimeout> | 0 = 0;
const listeners = new Set<() => void>();
/** Whether RAW files are dragged along: one choice for every handle, so that it can be made where dragging is explained. */
let withRaw = false;

export function initTray(toast: Toast) {
  notify = toast;
  ft.on('drag', takeProgress);
}

function takeProgress(next: DragState) {
  if (!progress || next.request > progress.request || (next.request === progress.request && next.done + next.missing >= progress.done + progress.missing)) progress = next;
  for (const draw of listeners) draw();
}

const PROBLEM_TEXT = { space: ['traySpaceShort', 'traySpace'], folder: ['trayFolderShort', 'trayFolder'] } as const;
const isReady = ({ total, done, missing }: DragState) => done + missing >= total;

/** Whether the files on the card are dragged. */
const usesOriginals = () => state.settings.dragOriginals;

export async function setDragOriginals(value: boolean) {
  if (value && !state.settings.dragOriginalsWarned && !(await askOriginals())) return;
  Object.assign(state.settings, await ft.setSettings({ dragOriginals: value, ...(value && { dragOriginalsWarned: true }) }));
  if (value) stopPreparing();
  emit('settings');
}

/** Shown once, when it is switched on for the first time. */
async function askOriginals() {
  const dialog: HTMLDialogElement = h('dialog.sheet.explain.drag-warning', null,
    h('header', null, h('h2', null, t('originalsTitle'))),
    h('div.sheet-body', null, t('originalsWarning').map((text) => h('p', null, text))),
    h('footer', null, h('button.primary', { onclick: () => dialog.close() }, t('cancel')), h('button', { onclick: () => dialog.close('yes') }, t('originalsAccept'))));
  return (await openDialog(dialog)) === 'yes';
}

function stopPreparing() {
  clearTimeout(timer);
  if (!wanted) return;
  wanted = null;
  ft.prepareDrag([], false).catch(() => {});
}

async function prepare(key: string, ids: number[], includeRaw: boolean) {
  clearTimeout(timer);
  const own = (wanted = { key, request: 0 });
  const result = await ft.prepareDrag(ids, includeRaw).catch(() => null);
  if (!result?.request) return;
  own.request = result.request;
  takeProgress(result);
}

export type Tray = ReturnType<typeof createTray>;

/**
 * @param photosOf the photos the handle stands for right now
 * @param isChosen whether the user picked them; else the copies are made when the pointer gets to the handle
 * @param isExplained this is the handle in the explanation of dragging, with everything that can be chosen
 */
export function createTray(photosOf: () => PagePhoto[], isChosen: () => boolean = () => true, isExplained = false) {
  const raw = h('input', { type: 'checkbox', checked: withRaw, onchange: () => {
    withRaw = raw.checked;
    raw.blur();
    update();
  } });
  const title = h('strong');
  const line = h('span.tray-state');
  const dragged = () => photosOf().filter((photo) => hasPicture(photo) || (raw.checked && photo.raw));
  /** Changes with everything that leads to other copies. */
  const keyOf = (photos: PagePhoto[]) => JSON.stringify([state.source?.scan, raw.checked, state.settings.dragWithoutLocation, photos.map((p) => [p.id, p.versions[0]?.id, p.shiftMin, p.location])]);
  const explain = () => { if (!isExplained) openShare(photosOf()); };
  /** @param isNow the user is about to drag */
  const start = (isNow: boolean) => {
    const photos = dragged();
    if (!photos.length || usesOriginals()) return;
    const key = keyOf(photos);
    if (!isNow && wanted?.key === key) return;
    clearTimeout(timer);
    const begin = () => prepare(key, photos.map((photo) => photo.id), raw.checked);
    if (isNow) begin();
    else timer = setTimeout(begin, PREPARE_DELAY_MS);
  };
  const handle = h('div.tray-handle', {
    draggable: true, title: t('trayHint'), role: 'button', tabIndex: 0,
    onclick: explain,
    onkeydown: (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      explain();
    },
    onpointerenter: () => start(true),
    onfocus: () => start(true),
    ondragstart: async (event) => {
      event.preventDefault(); // the system takes over, with files instead of a piece of the page
      const photos = dragged();
      if (!photos.length) return notify(t('trayNothing'), 'reject', 4000);
      window.addEventListener('pointerup', () => ft.cancelDrag(), { once: true });
      const { files, missing, isPreparing } = await ft.startDrag(photos.map((photo) => photo.id), raw.checked).catch(() => ({ files: 0, missing: photos.length, isPreparing: false }));
      if (isPreparing) {
        start(true); // to hear how far it is
        notify(t(progress?.problem ? PROBLEM_TEXT[progress.problem][1] : 'trayWait'), progress?.problem ? 'reject' : '', 5000);
      } else if (missing) notify(t(state.settings.dragWithoutLocation ? 'trayNotCleaned' : 'trayMissing', missing), 'reject', 5000);
      else if (files) notify(t('trayDragging', files));
    },
  }, icon('dragOut'), h('span', null, title, line));
  const rawLabel = h('label.check.tray-raw', { title: t('trayRawHint') }, raw, h('span', null, t('trayRaw')));
  const element = h('div.tray', null, handle, rawLabel);

  function draw() {
    raw.checked = withRaw;
    const photos = photosOf();
    const list = dragged();
    const count = list.length;
    const current = !usesOriginals() && count && wanted?.key === keyOf(list) && progress && progress.request === wanted.request ? progress : null;
    const isPreparing = Boolean(current && !current.problem && !isReady(current));
    title.textContent = count && !isExplained && state.mode !== 'grid' ? t('trayThis') : t('trayTitle', count); // elsewhere it is about the photo on the screen
    line.textContent = current?.problem ? t(PROBLEM_TEXT[current.problem][0]) : isPreparing ? t('trayPreparing', current!.done + current!.missing, current!.total)
      : count < photos.length ? t('trayLeftOut', photos.length - count) : '';
    line.hidden = !line.textContent;
    // Where the bar is narrow the field shows less, so the tooltip has all of it.
    handle.title = current?.problem ? t(PROBLEM_TEXT[current.problem][1]) : [title.textContent, line.textContent, t('trayHint')].filter(Boolean).join('\n');
    handle.classList.toggle('is-preparing', isPreparing);
    handle.classList.toggle('has-problem', Boolean(current?.problem));
    handle.style.setProperty('--ready', current ? `${Math.round(((current.done + current.missing) / current.total) * 100)}%` : '0%');
    handle.classList.toggle('has-nothing', !count);
    // The question comes up when photos would stay behind without their RAW file; the explanation always has it.
    rawLabel.hidden = !photos.some((photo) => photo.raw) || !(isExplained || withRaw || photos.some((photo) => !hasPicture(photo)));
  }

  function update() {
    if (!element.hidden && dragged().length && isChosen()) start(false);
    else if (!element.hidden && wanted && !(progress?.request === wanted.request && isReady(progress))) stopPreparing(); // nobody waits for them any more
    draw();
  }
  listeners.add(draw);
  return { element, update, dispose: () => listeners.delete(draw) };
}

/** The option, as shown here and in the settings. */
export const originalsChoice = (box: HTMLInputElement) => h('label.choice', null, box, h('span', null, h('strong', null, t('dragOriginals')), h('span.dim', null, t('dragOriginalsText'))));

/** How dragging works, with the handle itself: also the way there for someone who hid it. */
export async function openShare(photos: PagePhoto[]) {
  const tray = createTray(() => photos, undefined, true);
  const choices = h('div.choices');
  /** One switches the other off. */
  const drawChoices = () => {
    choices.replaceChildren(...[
      (state.settings.dragWithoutLocation || photos.some(mayHaveLocation)) && dragLocationChoice(drawChoices),
      originalsChoice(h('input', { type: 'checkbox', checked: usesOriginals(), onchange: (e) => setDragOriginals(e.target.checked).then(drawChoices) })),
    ].filter(Boolean) as HTMLElement[]);
    tray.update();
  };
  const dialog: HTMLDialogElement = h('dialog.sheet.explain', null,
    h('header', null, h('h2', null, t('shareTitle'))),
    h('div.sheet-body', null, h('ol', null, t('shareSteps').map((step) => h('li', null, step))), tray.element, choices, h('p.note', null, t('shareNote'))),
    h('footer', null, h('button', { onclick: () => ft.openGooglePhotos() }, icon('cloud'), t('openGoogle')), h('button.primary', { onclick: () => dialog.close() }, t('gotIt'))));
  const closed = openDialog(dialog);
  drawChoices();
  dialog.querySelector<HTMLElement>('footer .primary')!.focus();
  await closed;
  tray.dispose();
}
