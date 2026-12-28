/**
 * Developed pictures next to their original: DSCF2484_classic-chrome.HIF, _2, _3 ... belong to the photo DSCF2484.
 * How such a file is named and how it is recognised again is decided here and nowhere else.
 */
import { createHash } from 'node:crypto';
import type { Location, LocationEdit } from './location.mjs';
import type { Photo, PhotoFile } from './scan.js';

/** What a Fujifilm camera calls its files: four characters and a number. Nothing else gets developed versions. */
const CAMERA_NAME = /^[A-Z0-9_]{4}\d{4}$/i;
const VERSION_NAME = /^(.{8})_([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?:_\d+)?$/;
const VERSION_EXT = new Set(['HIF', 'JPG']);
const MAX_SLUG = 40;
const LETTERS: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', æ: 'ae', ø: 'oe', œ: 'oe', ł: 'l', đ: 'd', ð: 'd', þ: 'th' };

const isCameraName = (base: string) => CAMERA_NAME.test(base);

/** @param base file name without extension */
function parseVersion(base: string, ext: string): { base: string; look: string } | null {
  const [, original, look] = VERSION_NAME.exec(base) || [];
  return original && isCameraName(original) && VERSION_EXT.has(ext) ? { base: original, look: look! } : null;
}

/** "Küste & Meer" -> "kueste-meer"; empty when no letter or digit is left. Always fits VERSION_NAME. */
function slugOf(name: string) {
  const plain = String(name).toLowerCase().replace(/[^\0-\x7f]/g, (c) => LETTERS[c] ?? c).normalize('NFKD').replace(/\p{M}/gu, '');
  const slug = plain.replace(/[^a-z0-9]+/g, '-').slice(0, MAX_SLUG).replace(/^-+|-+$/g, '');
  return /^\d/.test(slug) ? `look-${slug}` : slug;
}

/** The name of the look, if one was applied unchanged; otherwise the film. */
const versionSuffix = (lookName: string | null | undefined, film: string | null | undefined) => slugOf(lookName || '') || slugOf(film || '') || 'developed';

/** Identifies one picture of a photo towards the page, which never sees paths. */
const versionId = (file: Pick<PhotoFile, 'path' | 'size' | 'mtimeMs'>) => createHash('sha1').update([file.path, file.size, file.mtimeMs].join('\n')).digest('hex').slice(0, 16);

const newestFirst = (a: PhotoFile, b: PhotoFile) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0);

/** Everything developed from a photo, newest first: next to the original (`versions`) and on this computer (`saved`). */
const developedOf = (photo: Partial<Pick<Photo, 'versions' | 'saved'>>) => [...(photo.versions || []), ...(photo.saved || [])].sort(newestFirst);

type Located = Pick<Photo, 'versions' | 'saved' | 'location'>;

/**
 * What has to be written into a copy of `file` so that it has the location the photo has today. A developed picture can still
 * contain one from the time it was made, so its copies always get the current one, also when that is just the original one again.
 * @param original what the file of the camera says; undefined while unknown
 */
function editForCopy(photo: Located, file: PhotoFile, original: Location | null | undefined): LocationEdit | undefined {
  if (photo.location || !developedOf(photo).includes(file)) return photo.location;
  // Unknown, as when the file cannot be read: what this app wrote may have been taken back since, so rather no location than that one.
  if (original === undefined) return file.writtenLocation ? { removed: true } : undefined;
  return original ?? { removed: true };
}

/** Whether a copy of `file` gets no location only because nobody knows what the original says. */
const losesLocation = (photo: Located, file: PhotoFile, original: Location | null | undefined) =>
  original === undefined && !photo.location && file.writtenLocation !== 'none' && Boolean(editForCopy(photo, file, original));

const findVersion = (photo: Photo, id: string) => developedOf(photo).find((file) => versionId(file) === id);

export { isCameraName, parseVersion, slugOf, versionSuffix, versionId, newestFirst, developedOf, editForCopy, losesLocation, findVersion };
