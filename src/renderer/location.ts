// The place a photo was taken: the commands, the group in the capture data, the sign on the tiles and the filter.
import type { Location } from '../core/location.mjs';
import type { CommandName } from '../shared/ipc.js';
import { defineCommands, isPossible, run } from './commands.js';
import { h } from './dom.js';
import type { Toast } from './drag-tray.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { rowList, type Row } from './info.js';
import { askLocation } from './location-dialog.js';
import { createMap, type LocationMap } from './location-map.js';
import { areNamesOn, askOnline, isOnline, problemText } from './location-online.js';
import { canPasteTo, changeLocations, copiedLocation, copyLocation, filePlace, locationOf, mayHaveLocation, outdatedVersions, removalFor, showLocation } from './location-state.js';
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
}

export function initLocation(toast: Toast) {
  notify = toast;
  defineCommands({
    locationSet: { when: hasTarget, run: set },
    locationCopy: { when: () => hasTarget() && source(), run: copy },
    locationPaste: { when: () => hasTarget() && canPasteTo(targetPhotos()), run: () => change(targetPhotos(), () => copiedLocation(), 'locationSetDone') },
    locationRemove: { when: () => hasTarget() && targetPhotos().some(mayHaveLocation), run: () => change(targetPhotos().filter(mayHaveLocation), removalFor, 'locationRemoveDone') },
    locationReset: { when: () => hasTarget() && targetPhotos().some((photo) => photo.location), run: () => change(targetPhotos(), () => null, 'locationResetDone') },
    noLocation: { when: () => state.photos.length > 0, isOn: isFiltered, run: () => setFilter(isFiltered() ? 'all' : 'noLocation', '') },
  });
  const line = h('div.location-filter', { hidden: true }, icon('pin'), t('onlyNoLocation'), h('button', { onclick: () => setFilter('all') }, t('showAll')));
  document.getElementById('grid')!.before(line);
  for (const event of ['photos', 'view'] as const) on(event, () => { line.hidden = !isFiltered(); });
  on('settings', () => {
    if (!areNamesOn()) named = null; // a name from OpenStreetMap goes with the permission
    drawGroup();
  });
  on('copied', drawGroup);
  on('versions', drawGroup);
  new IntersectionObserver((entries) => {
    isSeen = entries.at(-1)!.isIntersecting;
    drawGroup();
  }).observe(group);
}
const isFiltered = () => state.filter === 'noLocation';

/** The quiet sign on tiles. */
export function locationStatus(photo: PagePhoto): Status | false {
  const location = locationOf(photo);
  return location ? ['pin', t('locationAt', filePlace(photo) || showLocation(location))] : false;
}

// ---- Capture data ------------------------------------------------------------------------------------------------

/** One element for all photos, so that a map that is there stays when the panel is drawn again. */
const group = h('section.location-group');
let map: LocationMap | null = null;
let photoShown: PagePhoto | null = null;
let named: { key: string; name: string; /** Why there is none, when the project has switched names off. */ note?: string } | null = null;
let timer: ReturnType<typeof setTimeout> | 0 = 0;
let isSeen = false; // OpenStreetMap is only asked while the group is on the screen, not further down in the panel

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
  const file = filePlace(photo);
  const key = location ? keyOf(location) : '';
  const place = file || (online && named?.key === key && named.name);
  const rows = ([[t('locationPlace'), place], [t('locationCoordinates'), location ? showLocation(location) : '']] as Row[]).filter(([, value]) => value);
  const outdated = outdatedVersions(photo);
  const button = (kind: '' | '.link', name: CommandName, label: string, title = '') => isPossible(name) && h(`button${kind}`, { title, onclick: () => run(name) }, label);
  group.replaceChildren(h('h3', null, t('location')), ...[
    rows.length > 0 ? rowList(rows) : location === null && !photo.location && h('p.dim', null, t('locationNone')),
    photo.location && h('p.dim', null, t(photo.location.removed ? 'locationRemoved' : 'locationEdited'), ' ', button('.link', 'locationReset', t('locationReset'), t('locationResetHint'))),
    ((photo.location && state.meta.get(photo.id)?.location !== null) || outdated.original) && h('p.note.location-outdated', null, t('locationOldOnCard')),
    outdated.folder && h('p.note.location-outdated', null, t('locationOldInFolder')),
    !file && named?.key === key && named.note && h('p.note', null, named.note),
    online && map!.element,
    location && state.settings.openStreetMap === undefined && h('button.link', { onclick: askOnline }, t('onlineShow')),
    h('div.location-actions', null,
      button('', 'locationSet', t(location ? 'locationChange' : 'locationSet')), button('', 'locationCopy', t('locationCopy'), t('locationCopyHint')),
      button('', 'locationPaste', t('locationPaste'), t('locationPasteHint')),
      (location || file) && button('', 'locationRemove', t('locationRemove'), t('locationRemoveHint'))),
  ].filter(Boolean) as HTMLElement[]);
  clearTimeout(timer);
  if (!online) return;
  if (!isSeen) return map!.stop();
  map!.show({ latitude: location!.latitude, longitude: location!.longitude, zoom: DETAILS_ZOOM }, location!);
  if (!file && areNamesOn()) askName(photo, location!);
}

const keyOf = ({ latitude, longitude }: Location) => `${latitude},${longitude}`;
/** Only for the photo on the screen, only after a moment, and only next to its map, which names the source. */
function askName(photo: PagePhoto, location: Location) {
  const key = keyOf(location);
  if (named?.key === key) return;
  timer = setTimeout(async () => {
    const { name, problem, message } = await window.ft.placeName(location).catch(() => ({ name: undefined, problem: 'failed' as const, message: undefined }));
    if ((!name && problem !== 'reverseDisabled') || photoShown !== photo || !areNamesOn()) return;
    named = name ? { key, name: name.join(', ') } : { key, name: '', note: problemText({ problem, ...(message && { message }) }) };
    drawGroup();
  }, NAME_DELAY_MS);
}
