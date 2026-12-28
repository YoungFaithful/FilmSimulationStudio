// Where photos were taken, with what the photographer changed about it. Changes are kept by the app and written into copies.
import { editKey, formatLocation, locationAfter, type Location, type LocationEdit } from '../core/location.mjs';
import type { FoundPlace } from '../shared/types.js';
import { getLocale } from './i18n.js';
import { emit, pushStep, refreshView, state, type PagePhoto } from './state.js';

let copied: Location | null = null;

/** undefined while the file has not been read yet */
export const locationOf = (photo: PagePhoto) => locationAfter(state.meta.get(photo.id)?.location, photo.location);
/** The name in the file. It belongs to the location in the file, so it says nothing about another one. */
export const filePlace = (photo: PagePhoto) => (photo.location ? undefined : state.meta.get(photo.id)?.place);
export const showLocation = (location: Location) => formatLocation(location, getLocale().startsWith('de'));
/** Something that could be removed. A file not read yet may have something. */
export const mayHaveLocation = (photo: PagePhoto) => locationOf(photo) !== null || Boolean(filePlace(photo));

export const copiedLocation = () => copied;
export function copyLocation(location: Location) {
  copied = location;
  emit('copied');
}
/** Whether pasting would change anything. */
export const canPasteTo = (photos: PagePhoto[]) => copied !== null && photos.some((photo) => editKey(locationOf(photo)) !== editKey(copied));

/** What the dialog would store, and what the search found. */
export interface Choice {
  location: Location | null;
  /** Only shown. Apple's terms do not allow to keep its search results, so the photographer sets the pin: a click on the map, or typing. */
  found: Location | null;
}
export const chosen = (location: Location | null): Choice => ({ location, found: null });
export const onlyFound = (place: FoundPlace): Choice => ({ location: null, found: place.location });

interface Change { id: number; edit: LocationEdit | null }

async function write(changes: Change[]) {
  for (const group of Map.groupBy(changes, ({ edit }) => editKey(edit)).values()) {
    const { edit } = group[0]!;
    for (const { id, location } of await window.ft.setLocation(group.map((change) => change.id), edit)) Object.assign(state.byId.get(id) || {}, { location });
  }
  refreshView();
  emit('shifts'); // for the views it is the same as a corrected time: something about the photos themselves
}

/** One step that can be undone. @returns how many photos are different now */
export async function changeLocations(photos: PagePhoto[], editOf: (photo: PagePhoto) => LocationEdit | null) {
  const after = photos.map((photo) => ({ id: photo.id, edit: editOf(photo) })).filter(({ id, edit }) => editKey(edit) !== editKey(state.byId.get(id)!.location));
  if (!after.length) return 0;
  const before = after.map(({ id }) => ({ id, edit: state.byId.get(id)!.location }));
  await write(after);
  pushStep({ before: () => write(before), after: () => write(after) });
  return after.length;
}

/** Nothing has to be removed from a file that says nothing, so an edit is just forgotten. */
export function removalFor(photo: PagePhoto): LocationEdit | null {
  const meta = state.meta.get(photo.id);
  return meta?.location === null && !meta.place ? null : { removed: true };
}
