// The place a photo was taken: the commands, the group in the capture data, the sign on the tiles and the filter.
import type { Location } from '../core/location.mjs';
import { defineCommands, isPossible, run } from './commands.js';
import { h, icon } from './dom.js';
import type { Toast } from './drag-tray.js';
import { t } from './i18n.js';
import { askLocation } from './location-dialog.js';
import { createMap, type LocationMap } from './location-map.js';
import { askOnline, hasMaps, isOnline } from './location-online.js';
import { changeLocations, copiedLocation, copyLocation, filePlace, locationOf, mayHaveLocation, removalFor, showLocation } from './location-state.js';
import { on, setFilter, state, targetPhotos, type PagePhoto } from './state.js';
import type { Status } from './thumb.js';

const MAP = { width: 264, height: 150, delayMs: 400 };
const DETAILS_ZOOM = 13;
const NAME_DELAY_MS = 900; // paging through photos asks for no names
const UNDO_MS = 6000;
let notify: Toast = () => {};

const hasTarget = () => (state.mode === 'grid' || state.mode === 'loupe') && targetPhotos().length > 0;
/** The photo to copy from: the current one if it is meant, else the first with a location. */
const source = () => {
  const photos = targetPhotos();
  return (photos.includes(state.current!) && locationOf(state.current!)) || photos.map(locationOf).find(Boolean) || null;
};

async function change(photos: PagePhoto[], editOf: Parameters<typeof changeLocations>[1], done: 'locationSetDone' | 'locationRemoveDone' | 'locationResetDone') {
  try {
    const count = await changeLocations(photos, editOf);
    if (count) notify(t(done, count), '', UNDO_MS, { label: t('kUndo'), run: () => run('undo') });
  } catch {
    notify(t('locationFailed'), 'reject', 4000);
  }
}

async function set() {
  const photos = targetPhotos(); // a context menu is over once the dialog is open
  const location = await askLocation(photos);
  if (location) await change(photos, () => location, 'locationSetDone');
}

function copy() {
  copyLocation(source()!);
  notify(t('locationCopied'));
  drawGroup();
}

export function initLocation(toast: Toast) {
  notify = toast;
  defineCommands({
    locationSet: { when: hasTarget, run: set },
    locationCopy: { when: () => hasTarget() && source(), run: copy },
    locationPaste: { when: () => hasTarget() && copiedLocation(), run: () => change(targetPhotos(), () => copiedLocation(), 'locationSetDone') },
    locationRemove: { when: () => hasTarget() && targetPhotos().some(mayHaveLocation), run: () => change(targetPhotos().filter(mayHaveLocation), removalFor, 'locationRemoveDone') },
    locationReset: { when: () => hasTarget() && targetPhotos().some((photo) => photo.location), run: () => change(targetPhotos(), () => null, 'locationResetDone') },
    noLocation: { when: () => state.photos.length > 0, isOn: isFiltered, run: () => setFilter(isFiltered() ? 'all' : 'noLocation', '') },
  });
  const line = h('div.location-filter', { hidden: true }, icon('pin'), t('onlyNoLocation'), h('button', { onclick: () => setFilter('all') }, t('showAll')));
  document.getElementById('grid')!.before(line);
  for (const event of ['photos', 'view'] as const) on(event, () => { line.hidden = !isFiltered(); });
  on('settings', drawGroup);
}
const isFiltered = () => state.filter === 'noLocation';

/** The quiet sign on tiles and above the single photo. */
export function locationStatus(photo: PagePhoto): Status | false {
  const location = locationOf(photo);
  return location ? ['pin', t('locationAt', filePlace(photo) || showLocation(location))] : false;
}

// ---- Capture data ------------------------------------------------------------------------------------------------

/** One element for all photos, so that a map that is there stays when the panel is drawn again. */
const group = h('section.location-group');
const nameLine = h('strong.location-name');
let map: LocationMap | null = null;
let photoShown: PagePhoto | null = null;
let named: { key: string; name: string } | null = null;
let timer: ReturnType<typeof setTimeout> | 0 = 0;

export function locationGroup(photo: PagePhoto) {
  photoShown = photo;
  drawGroup();
  return group;
}

/** The panel was closed or another area opened: nothing is asked for any more. */
export function leaveLocation() {
  photoShown = null;
  clearTimeout(timer);
  map?.stop();
}

function drawGroup() {
  if (!photoShown) return;
  const photo = photoShown;
  const location = locationOf(photo);
  const online = Boolean(location) && isOnline();
  if (online) map ??= createMap({ ...MAP, slot: 'details' });
  else map?.stop();
  const button = (name: 'locationSet' | 'locationCopy' | 'locationPaste' | 'locationRemove' | 'locationReset', label: string, title = '') => isPossible(name) && h('button', { title, onclick: () => run(name) }, label);
  const file = filePlace(photo);
  group.replaceChildren(h('h3', null, t('location')), ...[
    file && h('p.location-name', null, file),
    online && !file && nameLine,
    location ? h('p.location-coordinates', null, showLocation(location)) : location === null && !photo.location && !file && h('p.dim', null, t('locationNone')),
    photo.location && h('p.dim', null, t(photo.location.removed ? 'locationRemoved' : 'locationEdited')),
    online && map!.element,
    location && hasMaps() && state.settings.onlineMaps === undefined && h('button.link', { onclick: askOnline }, t('onlineShow')),
    h('div.location-actions', null,
      button('locationSet', t(location ? 'locationChange' : 'locationSet')), button('locationCopy', t('locationCopy'), t('locationCopyHint')),
      button('locationPaste', t('locationPaste'), t('locationPasteHint')), button('locationRemove', t('locationRemove'), t('locationRemoveHint')),
      button('locationReset', t('locationReset'), t('locationResetHint'))),
  ].filter(Boolean) as HTMLElement[]);
  clearTimeout(timer);
  if (!online) return;
  map!.show({ latitude: location!.latitude, longitude: location!.longitude, zoom: DETAILS_ZOOM }, location!);
  if (!file) askName(photo, location!);
}

/** Only for the photo on the screen, only after a moment, and only next to its map, as Apple asks. */
function askName(photo: PagePhoto, location: Location) {
  const key = `${location.latitude},${location.longitude}`;
  nameLine.textContent = named?.key === key ? named.name : '';
  if (named?.key === key) return;
  timer = setTimeout(async () => {
    const { name } = await window.ft.placeName(location).catch(() => ({ name: undefined }));
    if (!name || photoShown !== photo) return;
    named = { key, name: name.join(', ') };
    drawGroup();
  }, NAME_DELAY_MS);
}
