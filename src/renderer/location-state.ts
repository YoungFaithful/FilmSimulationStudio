// Where photos were taken, with what the photographer changed about it. Changes are kept by the app and written into copies.
import { editKey, formatLocation, isSameResult, locationAfter, type Location, type LocationEdit } from '../core/location.mjs';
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

interface Change { id: number; edit: LocationEdit | null }

async function write(changes: Change[]) {
  for (const { id, location } of await window.ft.setLocations(changes)) Object.assign(state.byId.get(id) || {}, { location });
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

/** Always noted, also when the file of the camera has none: a picture developed meanwhile, or a copy, can have the one set before. */
export const removalFor = (): LocationEdit => ({ removed: true });

/** Where a developed picture still contains a location that is not the one of the photo any more. The file stays; its copies get the current one. */
export function outdatedVersions(photo: PagePhoto) {
  const original = state.meta.get(photo.id)?.location;
  const isOutdated = ({ writtenLocation }: PagePhoto['versions'][number]) => {
    const isWithout = writtenLocation === 'none' || (!writtenLocation && !original);
    return !isWithout && !isSameResult(writtenLocation, editKey(photo.location), original);
  };
  return { original: photo.versions.some((v) => v.place === 'original' && isOutdated(v)), folder: photo.versions.some((v) => v.place === 'folder' && isOutdated(v)) };
}
