/**
 * Reads a source folder and groups its files into photos. Never writes anything.
 */
import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { LocationEdit } from './location.mjs';
import { newestFirst as newestVersionFirst, parseVersion } from './versions.js';
import { shiftTime } from './wall-clock.js';
import type { FileKind, Meta } from '../shared/types.js';

export interface PhotoFile {
  path: string;
  name: string;
  /** Upper case, without the dot. */
  ext: string;
  kind: FileKind;
  size: number;
  mtimeMs: number;
  /** Of a developed picture: the edit that was written into it, as editKey(); '' when none was. Missing when that was not recorded. */
  writtenLocation?: string | undefined;
}
/** A developed picture on this computer. Its name does not tell the look. */
export interface SavedFile extends PhotoFile { look: string }
/** A stack: everything that belongs to one shot. It has a picture, a RAW or a video, a picture and RAW often both. */
export interface Photo {
  id: number;
  key: string;
  name: string;
  dir: string;
  image?: PhotoFile;
  raw?: PhotoFile;
  video?: PhotoFile;
  /** Pictures developed from this photo that lie next to it, newest first; also part of `files`. */
  versions: PhotoFile[];
  /** Pictures developed from this photo and saved on this computer. Not part of `files`: they are not on the source. */
  saved?: SavedFile[];
  files: PhotoFile[];
  time: number;
  shiftMin: number;
  /** What the photographer decided about the location. */
  location?: LocationEdit | undefined;
  size: number;
}
/** A photo while its files are being collected. */
type Draft = Pick<Photo, 'name' | 'dir' | 'image' | 'raw' | 'video' | 'files'> & { versions?: PhotoFile[] };
type Primary = Pick<Photo, 'image' | 'raw' | 'video'>;

const KIND_BY_EXT: Record<string, FileKind> = {
  HIF: 'image', HEIF: 'image', HEIC: 'image', JPG: 'image', JPEG: 'image',
  RAF: 'raw',
  MOV: 'video', MP4: 'video',
};

// When a folder holds e.g. DSCF1.HIF and DSCF1.JPG, the earlier extension is the one paired with the RAW.
const EXT_PRIORITY = Object.keys(KIND_BY_EXT);

const isIgnored = (name: string) => name.startsWith('.') || name === 'System Volume Information';

/** Whether this app recorded creating `file` from `raw`, which is in the same folder. */
export type IsOwnVersion = (file: PhotoFile, raw: PhotoFile) => boolean;

/**
 * @param isOwnVersion see store.isOwnVersion(). Only what it confirms becomes a version of another photo: a name alone proves
 *   nothing, and a picture that the user edited must not be deleted together with the original
 * @returns photos sorted newest first, ids assigned
 */
async function scanSource(root: string, isOwnVersion: IsOwnVersion = () => false): Promise<{ root: string; photos: Photo[] }> {
  const absRoot = await fs.realpath(path.resolve(root));
  const photos: Photo[] = [];
  await scanFolder(absRoot, true, photos, isOwnVersion);
  makeKeysUnique(photos, absRoot);
  return { root: absRoot, photos: sortAndNumber(photos) };
}

async function scanFolder(dir: string, isRoot: boolean, photos: Photo[], isOwnVersion: IsOwnVersion) {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    // A protected subfolder must not hide the rest of the card. Everything else (card pulled, I/O error)
    // has to surface: a silently incomplete list would look like a complete one.
    if (!isRoot && ((err as NodeJS.ErrnoException).code === 'EACCES' || (err as NodeJS.ErrnoException).code === 'EPERM')) return;
    throw err;
  }
  entries = entries.filter((e) => !isIgnored(e.name));

  // Symlinks are neither isFile() nor isDirectory() here, so they are never followed out of the source.
  const files = await Promise.all(entries.filter((e) => e.isFile()).map((e) => toFile(dir, e.name)));
  photos.push(...groupFiles(dir, files.filter(Boolean) as PhotoFile[], isOwnVersion));

  for (const e of entries) {
    if (e.isDirectory()) await scanFolder(path.join(dir, e.name), false, photos, isOwnVersion);
  }
}

async function toFile(dir: string, name: string): Promise<PhotoFile | null> {
  const ext = path.extname(name).slice(1).toUpperCase();
  const kind = KIND_BY_EXT[ext]; // upper case, so names every object inherits cannot match
  if (!kind) return null;
  const full = path.join(dir, name);
  const st = await fs.lstat(full);
  return { path: full, name, ext, kind, size: st.size, mtimeMs: st.mtimeMs };
}

/** Groups the files of ONE folder. Files with the same base name in different folders are never paired. */
function groupFiles(dir: string, files: PhotoFile[], isOwnVersion: IsOwnVersion) {
  const order = (f: PhotoFile) => EXT_PRIORITY.indexOf(f.ext);
  files.sort((a, b) => order(a) - order(b) || compare(a.name, b.name));
  const byName = new Map<string, Draft>();
  const photos: Draft[] = [];
  const versions = new Map<PhotoFile, PhotoFile>(); // developed picture -> RAW it was made from
  const nameOf = (file: PhotoFile) => path.parse(file.name).name;
  const raws = Map.groupBy(files.filter((f) => f.kind === 'raw'), (f) => nameOf(f).toLowerCase());
  for (const file of files) {
    const base = nameOf(file);
    const original = parseVersion(base, file.ext)?.base.toLowerCase();
    const raw = original && raws.get(original)?.find((candidate) => isOwnVersion(file, candidate));
    if (raw && !raws.has(base.toLowerCase())) {
      versions.set(file, raw);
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
  for (const [file, raw] of versions) (photos.find((photo) => photo.raw === raw)!.versions ??= []).push(file);
  return photos.map(finishPhoto);
}

function finishPhoto(photo: Draft): Photo {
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
function addVersion(photo: Photo, file: PhotoFile) {
  photo.versions = [file, ...photo.versions].sort(newestVersionFirst);
  photo.files = [...photo.files, file];
  photo.size = totalSize(photo.files);
}

const totalSize = (files: { size: number }[]) => files.reduce((sum, f) => sum + f.size, 0);

/** The file that represents the photo: picture before RAW before video. Never one of the developed versions. */
const primaryFile = (photo: Primary): PhotoFile => photo.image || photo.raw || photo.video!;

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
function photoKey(photo: Primary & { name: string }) {
  const primary = primaryFile(photo);
  return `${photo.name}|${primary.size}|${Math.round(primary.mtimeMs)}`;
}

/**
 * Identical copies of a file in two folders would share one key, and rejecting one of them would delete both.
 * All photos of such a group get their folder appended.
 */
function makeKeysUnique(photos: Photo[], root: string) {
  const count = new Map<string, number>();
  for (const p of photos) count.set(p.key, (count.get(p.key) || 0) + 1);
  for (const p of photos) {
    if (count.get(p.key)! > 1) p.key += `|${path.relative(root, primaryFile(p).path).split(path.sep).join('/')}`;
  }
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Newest first, ties by name descending (bursts share a second); path last, so the order is always the same. */
const newestFirst = (a: Photo, b: Photo) =>
  b.time - a.time || compare(b.name, a.name) || compare(primaryFile(a).path, primaryFile(b).path);

function sortAndNumber(photos: Photo[]) {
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
 * @param shiftsByKey minutes
 */
function applyCaptureTimes(photos: Photo[], metaByKey: Record<string, Pick<Meta, 'time'>>, shiftsByKey: Record<string, number> = {}) {
  for (const p of photos) setCaptureTime(p, metaByKey[p.key], shiftsByKey[p.key]);
  return sortAndNumber(photos);
}

/** The same for a single photo, without touching order and ids. */
function setCaptureTime(photo: Photo, meta: Pick<Meta, 'time'> | undefined, shiftMin = 0) {
  const uncorrected = Number.isFinite(meta?.time) ? meta!.time! : primaryFile(photo).mtimeMs;
  photo.shiftMin = shiftMin;
  photo.time = shiftTime(uncorrected, shiftMin);
}

export { scanSource, addVersion, applyCaptureTimes, setCaptureTime, photoKey, primaryFile, newestFirst, totalSize };
