'use strict';
/**
 * Developed pictures next to their original: DSCF2484_classic-chrome.HIF, _2, _3 ... belong to the photo DSCF2484.
 * How such a file is named and how it is recognised again is decided here and nowhere else.
 */
const { createHash } = require('node:crypto');

/** What a Fujifilm camera calls its files: four characters and a number. Nothing else gets developed versions. */
const CAMERA_NAME = /^[A-Z0-9_]{4}\d{4}$/i;
const VERSION_NAME = /^(.{8})_([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?:_\d+)?$/;
const VERSION_EXT = new Set(['HIF', 'JPG']);
const MAX_SLUG = 40;
const LETTERS = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', æ: 'ae', ø: 'oe', œ: 'oe', ł: 'l', đ: 'd', ð: 'd', þ: 'th' };

const isCameraName = (base) => CAMERA_NAME.test(base);

/** @param {string} base file name without extension @returns {{ base: string, look: string } | null} */
function parseVersion(base, ext) {
  const [, original, look] = VERSION_NAME.exec(base) || [];
  return original && isCameraName(original) && VERSION_EXT.has(ext) ? { base: original, look } : null;
}

/** "Küste & Meer" -> "kueste-meer"; empty when no letter or digit is left. Always fits VERSION_NAME. */
function slugOf(name) {
  const plain = String(name).toLowerCase().replace(/[^\0-\x7f]/g, (c) => LETTERS[c] ?? c).normalize('NFKD').replace(/\p{M}/gu, '');
  const slug = plain.replace(/[^a-z0-9]+/g, '-').slice(0, MAX_SLUG).replace(/^-+|-+$/g, '');
  return /^\d/.test(slug) ? `look-${slug}` : slug;
}

/** The name of the look, if one was applied unchanged; otherwise the film. */
const versionSuffix = (lookName, film) => slugOf(lookName || '') || slugOf(film || '') || 'developed';

/** Identifies one picture of a photo towards the page, which never sees paths. */
const versionId = (file) => createHash('sha1').update([file.path, file.size, file.mtimeMs].join('\n')).digest('hex').slice(0, 16);

const newestFirst = (a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0);

/** Everything developed from a photo, newest first: next to the original (`versions`) and on this computer (`saved`). */
const developedOf = (photo) => [...(photo.versions || []), ...(photo.saved || [])].sort(newestFirst);

const findVersion = (photo, id) => developedOf(photo).find((file) => versionId(file) === id);

module.exports = { isCameraName, parseVersion, slugOf, versionSuffix, versionId, newestFirst, developedOf, findVersion };
