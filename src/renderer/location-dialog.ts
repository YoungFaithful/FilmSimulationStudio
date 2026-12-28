// "Set location…": typing or pasting coordinates always works; with maps from Apple also clicking on the map. The search only
// moves the map: what is stored is always a point the photographer set.
import { editKey, parseLocation, type Location, type MapView } from '../core/location.mjs';
import type { FoundPlace } from '../shared/types.js';
import { h, icon, openDialog } from './dom.js';
import { t } from './i18n.js';
import { createMap } from './location-map.js';
import { askOnline, hasMaps, isOnline } from './location-online.js';
import { chosen, locationOf, onlyFound, showLocation, type Choice } from './location-state.js';
import { state, type PagePhoto } from './state.js';

const MAP = { width: 640, height: 340, delayMs: 300 };
const PLACE_ZOOM = 15;
/** Where the map starts when nothing is known. */
const START: MapView = { latitude: 48, longitude: 11, zoom: 4 };
let lastView: MapView | null = null;
/** Only words are sent to the search, never coordinates or links that were not understood. */
const isSearch = (text: string) => parseLocation(text).problem === 'format' && /\p{L}{2}/u.test(text) && !/:\/\/|www\./i.test(text) && text.trim().length <= 200;

/** @returns null when cancelled */
export async function askLocation(photos: PagePhoto[]): Promise<Location | null> {
  if (hasMaps() && state.settings.onlineMaps === undefined) await askOnline();
  const online = isOnline();
  const known = photos.map(locationOf);
  let choice = chosen(known[0] && known.every((location) => location && editKey(location) === editKey(known[0])) ? known[0] : null);
  let search = 0;

  const field = h('input', { type: 'text', maxLength: 4000, spellcheck: false, autocomplete: 'off', aria: t(online ? 'locationFieldOnline' : 'locationField'), placeholder: t(online ? 'locationFieldOnline' : 'locationField'), oninput: read });
  const find = h('button', { type: 'submit', hidden: !online, disabled: true }, icon('search'), t('search'));
  const line = h('p.location-line');
  const results = h('div.location-results', { hidden: true });
  const map = online ? createMap({ ...MAP, slot: 'picker', onPick: (location) => { field.value = ''; results.hidden = true; choose(chosen(location)); } }) : null;
  const apply = h('button.primary', { type: 'button', onclick: () => dialog.close('yes') }, t('locationApply', photos.length));
  const dialog: HTMLDialogElement = h('dialog.sheet.location', null, h('form', { onsubmit: (event) => { event.preventDefault(); submit(); } },
    h('header', null, h('h2', null, t('locationTitle')), h('p.dim', null, t('locationLead', photos.length))),
    h('div.sheet-body', null, h('div.location-field', null, field, find), results, line, map?.element),
    h('footer', null, h('p.note', null, t('locationNote')), h('button', { type: 'button', onclick: () => dialog.close() }, t('cancel')), apply)));

  function draw(problem = '') {
    line.classList.toggle('is-problem', Boolean(problem));
    line.replaceChildren(...(problem ? [problem] : choice.location ? [icon('pin'), h('strong', null, showLocation(choice.location))]
      : [t(choice.found ? 'locationFound' : online ? 'locationExampleOnline' : 'locationExample')]));
    line.classList.toggle('is-next', Boolean(choice.found) && !problem);
    apply.disabled = !choice.location || Boolean(problem);
    find.disabled = !isSearch(field.value);
  }

  /** @param isNew the map has to go there */
  function choose(next: Choice, isNew = false) {
    choice = next;
    const place = next.location ?? next.found;
    if (place && isNew) map?.show({ latitude: place.latitude, longitude: place.longitude, zoom: Math.max(map.view()?.zoom ?? 0, PLACE_ZOOM) }, next.location, next.found);
    draw();
  }

  function read() {
    search += 1; // the answer to an older search counts no more
    results.hidden = true;
    const { location, problem } = parseLocation(field.value);
    if (location) return choose(chosen(location), true);
    draw(problem === 'empty' || (online && isSearch(field.value)) ? '' : t('parseProblems')[problem]);
    if (problem !== 'empty') apply.disabled = true; // the field says something else than the pin
  }

  async function submit() {
    if (!isSearch(field.value) || !online) {
      if (!apply.disabled) dialog.close('yes');
      return;
    }
    const own = ++search;
    results.hidden = false;
    results.replaceChildren(h('p.dim', null, t('searching')));
    const answer = await window.ft.findPlaces(field.value.trim()).catch(() => ({ problem: 'failed' as const, places: undefined }));
    if (own !== search) return;
    results.replaceChildren(...(answer.problem ? [h('p.dim', null, t('mapProblems')[answer.problem])] : answer.places.map(result)));
  }

  const result = (place: FoundPlace) => h('button.quiet', { type: 'button', onclick: () => {
    field.value = '';
    results.hidden = true;
    choose(onlyFound(place), true);
  } }, icon('search'), h('span', null, h('strong', null, place.name), h('span.dim', null, place.detail)));

  const { location: before } = choice;
  map?.show(before ? { latitude: before.latitude, longitude: before.longitude, zoom: PLACE_ZOOM } : lastView ?? START, before);
  draw();
  const closed = openDialog(dialog);
  field.focus();
  const isYes = (await closed) === 'yes';
  search += 1;
  lastView = map?.view() ?? lastView;
  map?.stop();
  return isYes ? choice.location : null;
}
