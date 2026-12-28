// The handle for dragging photos out of the app, into a browser or the Finder. The main process picks the files.
import { h, icon, openDialog } from './dom.js';
import { t } from './i18n.js';
import type { PagePhoto } from './state.js';

const { ft } = window;
/** What will be dragged of a photo: the newest developed picture, else the HIF or JPEG, else the video. */
const hasPicture = (photo: PagePhoto) => Boolean(photo.versions.length || photo.image || photo.video);
/** Shows a short message. @param kind class of the message */
export type Toast = (text: string, kind?: string, duration?: number) => void;
let notify: Toast = () => {};
export const initTray = (toast: Toast) => { notify = toast; };

export type Tray = ReturnType<typeof createTray>;

/** @param photosOf the photos the handle stands for right now */
export function createTray(photosOf: () => PagePhoto[]) {
  const raw = h('input', { type: 'checkbox', onchange: () => update() });
  const title = h('strong');
  const line = h('span.dim');
  const wanted = () => photosOf().filter((photo) => hasPicture(photo) || (raw.checked && photo.raw));
  const handle = h('div.tray-handle', {
    draggable: true, title: t('trayHint'), role: 'button', tabIndex: 0,
    onclick: explain,
    onkeydown: (event) => { if (event.key === 'Enter') explain(); },
    ondragstart: async (event) => {
      event.preventDefault(); // the system takes over, with files instead of a piece of the page
      const photos = wanted();
      if (!photos.length) return notify(t('trayNothing'), 'reject', 4000);
      window.addEventListener('pointerup', () => ft.cancelDrag(), { once: true });
      const { files, missing } = await ft.startDrag(photos.map((photo) => photo.id), raw.checked).catch(() => ({ files: 0, missing: photos.length }));
      if (missing) notify(t('trayMissing', missing), 'reject', 5000);
      else if (files) notify(t('trayDragging', files));
    },
  }, icon('drag'), h('span', null, title, line));
  const rawLabel = h('label.check.tray-raw', { title: t('trayRawHint') }, raw, h('span', null, t('trayRaw')));

  function update() {
    const photos = photosOf();
    const count = wanted().length;
    title.textContent = t('trayTitle', count);
    line.textContent = count < photos.length ? t('trayLeftOut', photos.length - count) : photos.some((p) => p.versions.length) ? t('trayDeveloped') : t('trayLine');
    handle.classList.toggle('has-nothing', !count);
    rawLabel.hidden = !photos.some((photo) => photo.raw);
  }
  return { element: h('div.tray', null, handle, rawLabel), update };
}

/** A click instead of dragging: people who have never done this need to hear how it works. */
function explain() {
  const dialog: HTMLDialogElement = h('dialog.sheet.explain', null,
    h('header', null, h('h2', null, t('shareTitle'))),
    h('div.sheet-body', null, h('ol', null, t('shareSteps').map((step) => h('li', null, step))), h('p.note', null, t('shareNote'))),
    h('footer', null, h('button', { onclick: () => ft.openGooglePhotos() }, icon('cloud'), t('openGoogle')), h('button.primary', { onclick: () => dialog.close() }, t('gotIt'))));
  openDialog(dialog);
}
