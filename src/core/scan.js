'use strict';
/**
 * Reads a source folder and groups its files into photos. Never writes anything.
 *
 * @typedef {{ path: string, name: string, ext: string, kind: 'image'|'raw'|'video', size: number, mtimeMs: number }} File
 * @typedef {{ id: number, key: string, name: string, dir: string, image?: File, raw?: File, video?: File,
 *             versions: File[], files: File[], time: number, shiftMin: number, size: number }} Photo
 *   `versions`: pictures developed from this photo that lie next to it, newest first; also part of `files`
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { newestFirst: newestVersionFirst, parseVersion } = require('./versions');
const { shiftTime } = require('./wall-clock');

const KIND_BY_EXT = {
  HIF: 'image', HEIF: 'image', HEIC: 'image', JPG: 'image', JPEG: 'image',
  RAF: 'raw',
  MOV: 'video', MP4: 'video',
};

// When a folder holds e.g. DSCF1.HIF and DSCF1.JPG, the earlier extension is the one paired with the RAW.
const EXT_PRIORITY = Object.keys(KIND_BY_EXT);

const isIgnored = (name) => name.startsWith('.') || name === 'System Volume Information';

/**
 * @param {string} root
 * @returns {Promise<{ root: string, photos: Photo[] }>} photos sorted newest first, ids assigned
 */
async function scanSource(root) {
  const absRoot = await fs.realpath(path.resolve(root));
  const photos = [];
  await scanFolder(absRoot, true, photos);
  makeKeysUnique(photos, absRoot);
  return { root: absRoot, photos: sortAndNumber(photos) };
}

async function scanFolder(dir, isRoot, photos) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    // A protected subfolder must not hide the rest of the card. Everything else (card pulled, I/O error)
    // has to surface: a silently incomplete list would look like a complete one.
    if (!isRoot && (err.code === 'EACCES' || err.code === 'EPERM')) return;
    throw err;
  }
  entries = entries.filter((e) => !isIgnored(e.name));

  // Symlinks are neither isFile() nor isDirectory() here, so they are never followed out of the source.
  const files = await Promise.all(entries.filter((e) => e.isFile()).map((e) => toFile(dir, e.name)));
  photos.push(...groupFiles(dir, files.filter(Boolean)));

  for (const e of entries) {
    if (e.isDirectory()) await scanFolder(path.join(dir, e.name), false, photos);
  }
}

async function toFile(dir, name) {
  const ext = path.extname(name).slice(1).toUpperCase();
  const kind = KIND_BY_EXT[ext]; // upper case, so names every object inherits cannot match
  if (!kind) return null;
  const full = path.join(dir, name);
  const st = await fs.lstat(full);
  return { path: full, name, ext, kind, size: st.size, mtimeMs: st.mtimeMs };
}

/** Groups the files of ONE folder. Files with the same base name in different folders are never paired. */
function groupFiles(dir, files) {
  const order = (f) => EXT_PRIORITY.indexOf(f.ext);
  files.sort((a, b) => order(a) - order(b) || compare(a.name, b.name));
  const byName = new Map();
  const photos = [];
  const developed = [];
  const nameOf = (file) => path.parse(file.name).name;
  const rawNames = new Set(files.filter((f) => f.kind === 'raw').map((f) => nameOf(f).toLowerCase()));
  for (const file of files) {
    const base = nameOf(file);
    const version = parseVersion(base, file.ext);
    if (version && !rawNames.has(base.toLowerCase())) {
      developed.push({ file, original: version.base.toLowerCase() });
      continue;
    }
    let photo = file.kind === 'video' ? null : byName.get(base.toLowerCase());
    // A slot that is already taken (HIF + JPG of the same name) starts a photo of its own. Tucking the extra
    // file away inside the first photo would let the user delete a picture the app never showed.
    if (!photo || photo[file.kind]) {
      photo = { name: base, dir, files: [] };
      photos.push(photo);
      if (file.kind !== 'video' && !byName.has(base.toLowerCase())) byName.set(base.toLowerCase(), photo);
    }
    photo[file.kind] = file;
    photo.files.push(file);
  }
  for (const { file, original } of developed) {
    const photo = byName.get(original);
    if (photo) (photo.versions ??= []).push(file);
    else photos.push({ name: nameOf(file), dir, image: file, files: [file] }); // its original is gone: shown on its own
  }
  return photos.map(finishPhoto);
}

function finishPhoto(photo) {
  const versions = [...(photo.versions || [])].sort(newestVersionFirst);
  const files = [...photo.files, ...versions];
  return {
    id: -1,
    key: photoKey(photo),
    ...photo,
    versions,
    files,
    time: primaryFile(photo).mtimeMs,
    shiftMin: 0,
    size: totalSize(files),
  };
}

/** Takes in a picture that was developed after the scan. The key belongs to the original and stays. */
function addVersion(photo, file) {
  photo.versions = [file, ...photo.versions].sort(newestVersionFirst);
  photo.files = [...photo.files, file];
  photo.size = totalSize(photo.files);
}

const totalSize = (files) => files.reduce((sum, f) => sum + f.size, 0);

/** The file that represents the photo: picture before RAW before video. Never one of the developed versions. */
const primaryFile = (photo) => photo.image || photo.raw || photo.video;

/**
 * KEY RULE: base name | size of the primary file | modification time of the primary file.
 *
 * The capture time is deliberately NOT part of the key. It is only known after metadata was read, so a key
 * containing it would change under marks the user has already set, or between the first scan (no cache) and
 * the second one (cached). A mark must never move to, or vanish from, a photo because metadata arrived.
 * The modification time is available on every scan and the camera never changes it.
 *
 * Known limit: on FAT32 cards (32 GB and smaller) the reported modification time shifts with the computer's
 * time zone. Then a key no longer matches and the photo appears unmarked, which means "kept": the safe side, except
 * with the option `delUnmarkedRaw`, which deletes the RAW of a photo that lost its RAW or edit mark this way.
 */
function photoKey(photo) {
  const primary = primaryFile(photo);
  return `${photo.name}|${primary.size}|${Math.round(primary.mtimeMs)}`;
}

/**
 * Identical copies of a file in two folders would share one key, and rejecting one of them would delete both.
 * All photos of such a group get their folder appended.
 */
function makeKeysUnique(photos, root) {
  const count = new Map();
  for (const p of photos) count.set(p.key, (count.get(p.key) || 0) + 1);
  for (const p of photos) {
    if (count.get(p.key) > 1) p.key += `|${path.relative(root, primaryFile(p).path).split(path.sep).join('/')}`;
  }
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Newest first, ties by name descending (bursts share a second); path last, so the order is always the same. */
const newestFirst = (a, b) =>
  b.time - a.time || compare(b.name, a.name) || compare(primaryFile(a).path, primaryFile(b).path);

function sortAndNumber(photos) {
  photos.sort(newestFirst);
  photos.forEach((p, i) => { p.id = i; });
  return photos;
}

/**
 * Sets `time` and `shiftMin`, sorts again and re-assigns ids. `time` is the camera clock (see wall-clock.js), or
 * the file time while metadata is unknown, plus the photographer's correction. It is always computed from these
 * sources, so the function can be called again after every change. Keys stay as they are, see photoKey().
 *
 * Works in place and returns the same array. Ids change: anything holding ids (the renderer) must be given the
 * new list, so call this either before handing the list out or together with sending it again.
 *
 * @param {Photo[]} photos
 * @param {Record<string, { time?: number }>} metaByKey
 * @param {Record<string, number>} [shiftsByKey] minutes
 */
function applyCaptureTimes(photos, metaByKey, shiftsByKey = {}) {
  for (const p of photos) setCaptureTime(p, metaByKey[p.key], shiftsByKey[p.key]);
  return sortAndNumber(photos);
}

/** The same for a single photo, without touching order and ids. */
function setCaptureTime(photo, meta, shiftMin = 0) {
  const uncorrected = Number.isFinite(meta?.time) ? meta.time : primaryFile(photo).mtimeMs;
  photo.shiftMin = shiftMin;
  photo.time = shiftTime(uncorrected, shiftMin);
}

module.exports = { scanSource, addVersion, applyCaptureTimes, setCaptureTime, photoKey, primaryFile, newestFirst, totalSize };
