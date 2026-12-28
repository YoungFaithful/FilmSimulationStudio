/**
 * Decides what a run would copy and delete. Reads the destinations (stat/statfs, contents only to compare),
 * changes nothing.
 *
 * Warnings are codes, the interface translates them (<dest> is one of the Dest values):
 *   noFolder:<dest>       blocks the run: no folder chosen, or its drive is not connected
 *   insideSource:<dest>   blocks the run: the folder lies on the source that is being imported
 *   notEnoughSpace:<dest> does not block: free space is an estimate, and a full disk only means nothing is deleted
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { hasFinderMarks } from './finder-marks.js';
import { editKey, isSameResult, type Location, type LocationEdit } from './location.mjs';
import { totalSize } from './scan.js';
import { developedOf, editForCopy, losesLocation } from './versions.js';
import { shiftTime } from './wall-clock.js';
import type { Stats } from 'node:fs';
import type { Dest, DestFolders, DestSummary, FileKind, History, Mark, Marks, PlanOptions, PlanProblem, PlanSummary, PlanWarning } from '../shared/types.js';
import type { Photo, PhotoFile } from './scan.js';
import type { Copies, CopyRecord, CopyRepair } from './store.js';

/** The functions of node:fs/promises. Tests replace some of them. */
export type Fsp = typeof fs;

export interface Job {
  dest: Dest;
  key: string;
  src: string;
  /** File name on the source: this is what belongs into the history. */
  name: string;
  dst: string;
  size: number;
  mtimeMs: number;
  kind: FileKind;
  /** The copy seems to exist already and only has to be compared (not part of the summary's `files`). */
  verifyOnly?: true;
  /** Minutes to add to the dates inside the copy. */
  shiftMin?: number;
  /** What to write into the copy about the place it was taken. */
  location?: LocationEdit;
  /** Becomes the modification time of a copy with `shiftMin`. */
  correctedTime?: number;
  /** The copy takes the place of one this app made earlier, as long as that is still this file. */
  replaces?: { size: number; mtimeMs: number; /** SHA-256 */ hash: string };
}
export interface Delete {
  key: string;
  path: string;
  size: number;
  mtimeMs: number;
  reason: 'reject' | 'unmarkedRaw';
  /**
   * May only be deleted after its `rejects` copy was verified in the same run. Always set for photos with developed
   * versions; `summary.keptDeveloped` counts those that get a copy although `keepRejects` is off.
   */
  needsCopy: boolean;
}
export interface Plan {
  jobs: Job[];
  deletes: Delete[];
  /** Why the plan cannot be carried out. */
  blocked: PlanWarning[];
  /** For store.repairCopy(). */
  repairs: CopyRepair[];
  summary: PlanSummary;
}
interface Item { photo: Photo; file: PhotoFile }
/** A file that was uploaded before. */
interface Uploaded extends Item { record: CopyRecord | undefined }
interface Target { dest: Dest; device: number; stats: DestSummary }
type Place = { duplicate: true; dst?: never; exists?: never } | { duplicate?: never; dst: string; exists: boolean };

const DESTS: Dest[] = ['backup', 'upload', 'rejects'];
const CHUNK_BYTES = 4 * 1024 * 1024;

export interface PlanInput {
  root: string;
  photos: Photo[];
  marks?: Marks;
  history?: Partial<History>;
  copies?: Copies;
  /** Minutes per photo key, from store.getShifts(). */
  shifts?: Record<string, number>;
  /** Changed and removed locations by photo key, from store.getLocations(). */
  locations?: Record<string, LocationEdit>;
  /** What the file on the source says; undefined while unknown. */
  originalLocation?: (key: string) => Location | null | undefined;
  /** Whether a file says this place and no other (see meta.ts). Without it a copy that is not as recorded counts as outdated. */
  saysLocation?: ((file: string, edit: LocationEdit) => Promise<boolean>) | undefined;
  settings?: Partial<DestFolders>;
  options?: PlanOptions;
  isRawWanted?: (key: string) => boolean;
  hashes?: Map<string, Promise<string>>;
  hash?: (file: string, fsp: Fsp) => Promise<string>;
}

async function buildPlan({
  root, photos: scanned, marks = {}, history = {}, copies = {}, shifts = {}, locations = {}, originalLocation = () => undefined, saysLocation, settings = {}, options = {},
  isRawWanted = () => false, hashes = new Map(), hash = hashFile,
}: PlanInput): Promise<Plan> {
  const photos = scanned.map((photo) => ({ ...withShift(photo, shifts[photo.key] || 0), location: locations[photo.key] }));
  const deletes = options.del ? listDeletes(photos, marks, options, isRawWanted) : [];
  const { copies: wanted, uploaded } = listCopies({ photos, marks, history, recorded: copies, options, deletes });
  const isActive: Partial<Record<Dest, boolean>> = { ...options, rejects: deletes.some((d) => d.needsCopy) };

  // The rest of the summary is filled in below.
  const plan: Plan = { jobs: [], deletes, blocked: [], repairs: [], summary: { shifted: null, located: null, warnings: [] } as unknown as PlanSummary };
  const claimed = new Map<string, string>(); // destinations taken by this plan -> see claimant()
  const targets: Target[] = [];
  const hashOf = (file: string) => cachedHash(file, hashes, hash);
  let outdated = 0;
  let misplaced = 0;
  const earlier = { refreshable: 0, left: 0, lost: 0 };
  /** What the copy gets, and whether one with `written` in it, as editKey(), has another location. */
  const locationOf = (dest: Dest, { photo, file }: Item) => {
    const original = originalLocation(photo.key);
    const location = locationFor(dest, photo, file, original, options);
    const isChosen = dest === 'rejects' || (dest === 'upload' && options.uploadWithoutLocation);
    const countLost = () => { if (!isChosen && losesLocation(photo, file, original)) earlier.lost += 1; };
    /** What must be read in a copy that is right; undefined while nobody knows. */
    const expected = location ?? (original === undefined ? undefined : original ?? { removed: true as const });
    return { location, expected, countLost, isOther: (written = file.writtenLocation ?? '') => !isSameResult(written, editKey(location), original) };
  };
  for (const dest of DESTS) {
    const dir = settings[`${dest}Dir`] || '';
    const stats: DestSummary = { files: 0, images: 0, raws: 0, videos: 0, bytes: 0, skipped: 0, freeBytes: null, dir };
    plan.summary[dest] = stats;
    if (!isActive[dest]) continue;

    const { problem, device, freeBytes } = await inspectTarget(root, dir);
    if (problem) {
      plan.blocked.push(`${problem}:${dest}`);
      continue;
    }
    stats.freeBytes = freeBytes;

    const recorded = dest === 'rejects' ? new Map<PhotoFile, CopyRecord>() : await findRecorded(wanted[dest], copies[dest], dir);
    // Known copies take their places first: another photo of the same name must not mistake one for its own.
    for (const [file, copy] of recorded) claimed.set(claimOf(copy.dst), claimant(file, copy.location));
    for (const { photo, file, record } of dest === 'upload' ? uploaded : []) {
      const { location, expected, countLost, isOther } = locationOf(dest, { photo, file });
      if (!isOther(record?.location)) continue;
      const state = await stateOfCopy(record, dir, options.refreshUploads ? hashOf : null);
      // Perhaps the app stopped after it had replaced the copy and before it could note that. Whether somebody else changed it cannot
      // be told, so the record gets neither time nor hash: that copy is never replaced again.
      if (state === 'changed' && expected && (await saysLocation?.(record!.dst, expected).catch(() => false))) {
        const { mtimeMs: _, hash: __, location: ___, ...rest } = record!;
        plan.repairs.push({ dest, key: photo.key, name: file.name, was: record!, now: { ...rest, size: (await fs.lstat(record!.dst)).size, ...(location && { location: editKey(location) }) } });
        continue;
      }
      if (state === 'ours' && !claimed.has(claimOf(record!.dst))) {
        earlier.refreshable += 1;
        if (options.refreshUploads) {
          claimed.set(claimOf(record!.dst), claimant(file, editKey(location)));
          plan.jobs.push({ ...toJob(dest, photo, file, { dst: record!.dst, exists: false }, location), replaces: { size: record!.size, mtimeMs: record!.mtimeMs!, hash: record!.hash! } });
          countLost();
          count(stats, file);
          continue;
        }
      } else if (state === 'gone') earlier.left += 1;
      misplaced += 1;
    }
    for (const { photo, file } of wanted[dest]) {
      const { location, countLost, isOther } = locationOf(dest, { photo, file });
      if (recorded.has(file)) {
        stats.skipped += 1;
        if (recorded.get(file)!.shiftMin !== photo.shiftMin) outdated += 1;
        if (isOther(recorded.get(file)!.location)) misplaced += 1;
        continue;
      }
      const folder = targetFolder(dest, dir, photo);
      const place = await findPlace(folder, targetName(dest, file, options), file, claimant(file, editKey(location)), claimed, hashOf);
      if (place.duplicate) continue;
      if (place.exists) {
        stats.skipped += 1;
        if (isOther()) misplaced += 1; // identical to the original
      } else {
        count(stats, file);
        countLost();
      }
      // Before a file is deleted, its copy is compared once more in the run itself.
      if (!place.exists || dest === 'rejects') plan.jobs.push(toJob(dest, photo, file, place, location));
    }
    targets.push({ dest, device, stats });
  }

  const shiftedJobs = plan.jobs.filter((j) => j.shiftMin);
  plan.summary.shifted = { photos: countPhotos(shiftedJobs), files: shiftedJobs.length, outdated };
  const locatedJobs = plan.jobs.filter((j) => j.location && locations[j.key]);
  plan.summary.located = { photos: countPhotos(locatedJobs), files: locatedJobs.length, outdated: misplaced, ...earlier };
  plan.summary.del = { photos: countPhotos(deletes), files: deletes.length, bytes: totalSize(deletes) };
  plan.summary.keptDeveloped = options.keepRejects ? 0 : countPhotos(deletes.filter((d) => d.needsCopy));
  plan.summary.warnings = [...plan.blocked, ...spaceWarnings(targets, plan.jobs)];
  return plan;
}

/** `shifts` decides. Should `time` have been computed with another shift, only the difference is applied. */
function withShift(photo: Photo, shiftMin: number): Photo {
  return { ...photo, shiftMin, time: shiftTime(photo.time, shiftMin - (photo.shiftMin || 0)) };
}

/** Kept rejects stay identical to the original: they are its replacement, not an edited copy. */
const locationFor = (dest: Dest, photo: Photo, file: PhotoFile, original: Location | null | undefined, options: PlanOptions): LocationEdit | undefined =>
  (dest === 'rejects' ? undefined : dest === 'upload' && options.uploadWithoutLocation ? { removed: true } : editForCopy(photo, file, original));

/** A contradictory mark means "keep": when in doubt, do not delete. */
const isRejected = (mark: Mark | undefined) => Boolean(mark?.reject && !mark.keep);

/** Has pictures developed from it next to it on the source. */
const isDeveloped = (photo: Photo) => photo.versions?.length > 0;

function listDeletes(photos: Photo[], marks: Marks, options: PlanOptions, isRawWanted: (key: string) => boolean) {
  const deletes: Delete[] = [];
  const add = (photo: Photo, file: PhotoFile, reason: Delete['reason']) => deletes.push({
    // Developed pictures are work, not only shots: their whole stack goes only after a verified copy, whatever was chosen.
    key: photo.key, path: file.path, size: file.size, mtimeMs: file.mtimeMs, reason, needsCopy: Boolean(options.keepRejects) || isDeveloped(photo),
  });
  for (const photo of photos) {
    const mark = marks[photo.key];
    if (isRejected(mark)) {
      for (const file of photo.files) add(photo, file, 'reject');
    // `edit` was set by versions before 0.3.0 and still protects the RAW.
    } else if (options.delUnmarkedRaw && photo.raw && photo.image && !mark?.raw && !mark?.edit && !isDeveloped(photo) && !isRawWanted(photo.key)) {
      add(photo, photo.raw, 'unmarkedRaw');
    }
  }
  return deletes;
}

/** Which files go to which destination, before looking at what is already there. */
function listCopies({ photos, marks, history, recorded, options, deletes }: {
  photos: Photo[]; marks: Marks; history: Partial<History>; recorded: Copies; options: PlanOptions; deletes: Delete[];
}) {
  const copies: Record<Dest, Item[]> = { backup: [], upload: [], rejects: [] };
  const uploaded: Uploaded[] = [];
  const toBeDeleted = new Set(deletes.filter((d) => d.needsCopy).map((d) => d.path));
  for (const photo of photos) {
    const mark = marks[photo.key];
    for (const file of photo.files) {
      if (toBeDeleted.has(file.path)) copies.rejects.push({ photo, file });
    }
    if (isRejected(mark)) continue;

    const versions = photo.versions || [];
    const video = (include: boolean | undefined) => include && photo.video;
    const originals = [photo.image, (mark?.raw || !photo.image) && photo.raw];
    for (const file of [...originals, ...versions, video(options.backupVideos)].filter(Boolean) as PhotoFile[]) copies.backup.push({ photo, file });

    // For showing, the newest developed picture stands for the photo, as when dragging photos out of the app.
    const picture = developedOf({ versions })[0] || photo.image;
    const names = history.upload?.[photo.key] || [];
    const wanted = [picture, (mark?.raw || !picture) && photo.raw, video(options.uploadVideos)];
    // Also those that would not be uploaded today, because a developed picture took their place for example: they are out there.
    for (const file of photo.files) {
      const record = recorded.upload?.[photo.key]?.[file.name];
      // The name alone does not tell whether it was this picture: a deleted version can be developed again under the same name.
      const isUploaded = names.includes(file.name) && (record ? isCopyOf(record, photo, file) : !versions.includes(file));
      if (isUploaded) uploaded.push({ photo, file, record });
      else if (wanted.includes(file)) copies.upload.push({ photo, file });
    }
  }
  return { copies, uploaded };
}

/** Day folders use the same `time` the interface groups by: the camera's clock. */
function targetFolder(dest: Dest, dir: string, photo: Photo) {
  const day = dayName(new Date(photo.time));
  if (dest === 'backup') return path.join(dir, day.slice(0, 4), day);
  return dest === 'rejects' ? path.join(dir, day) : dir;
}

/** Local date as YYYY-MM-DD */
function dayName(date: Date) {
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;
}

function targetName(dest: Dest, file: PhotoFile, options: PlanOptions) {
  // Google Photos lists .heic but not .hif; the content is the same.
  return dest === 'upload' && options.uploadAsHeic && file.ext === 'HIF'
    ? `${path.parse(file.name).name}.HEIC`
    : file.name;
}

// Most disks treat upper and lower case as the same name.
const claimOf = (dst: string) => dst.toLowerCase();
/** What is in a place: a file, and which location is written into the copy. One with a location cannot stand for one without. */
const claimant = (file: PhotoFile, location = '') => `${file.path}|${location}`;

/**
 * Whether the recorded copy was made from exactly this file. The key of a photo stands for its primary file only, so the others
 * are told apart by size and time. Records of version 0.2.0 have no time; there were no developed versions then.
 */
const isCopyOf = (record: CopyRecord, photo: Pick<Photo, 'versions'>, file: PhotoFile) => record.sourceSize === file.size
  && (record.sourceMtimeMs === undefined ? !photo.versions?.includes(file) : record.sourceMtimeMs === file.mtimeMs);

/**
 * Copies this app made earlier and that are still there unchanged: file -> record. Found by record and not by name,
 * because a later change of the shift can move the photo to another day folder, while its copy stays where it is.
 */
async function findRecorded(items: Item[], byKey: Record<string, Record<string, CopyRecord>> = {}, dir: string) {
  const found = new Map<PhotoFile, CopyRecord>();
  for (const { photo, file } of items) {
    const copy = byKey[photo.key]?.[file.name];
    if (!copy || !isCopyOf(copy, photo, file) || !isInside(path.resolve(dir), copy.dst)) continue;
    const existing = await lstatOrNull(copy.dst);
    if (existing?.isFile() && existing.size === copy.size) found.set(file, copy);
  }
  return found;
}

/**
 * What became of a copy in the upload folder: still the one this app wrote, changed, gone from there, or nothing this app can judge. Only
 * the first is ever replaced. Without `hashOf` its content is not read, so that it may still turn out to be changed.
 */
async function stateOfCopy(copy: CopyRecord | undefined, dir: string, hashOf: ((file: string) => Promise<string>) | null): Promise<'ours' | 'changed' | 'gone' | 'other'> {
  if (!copy || !isInside(path.resolve(dir), copy.dst)) return 'other';
  const existing = await lstatOrNull(copy.dst);
  if (!existing) return 'gone';
  if (!existing.isFile()) return 'other';
  if (existing.size !== copy.size) return 'changed';
  if (!copy.hash) return 'other'; // of version 0.4.0 or older, or there before
  if (existing.mtimeMs !== copy.mtimeMs) return 'changed';
  if (!hashOf) return 'ours';
  try {
    if ((await hashOf(copy.dst)) !== copy.hash) return 'changed';
    return (await hasFinderMarks(copy.dst)) ? 'other' : 'ours';
  } catch {
    return 'other';
  }
}

/**
 * Finds the final path in `folder`: the plain name, or ` (2)`, ` (3)` ... when that is taken by something else.
 * An existing file with the same content counts as this file, already copied. Two files of the SAME plan never share
 * a path, whatever their size.
 */
async function findPlace(
  folder: string, name: string, file: PhotoFile, own: string, claimed: Map<string, string>, hashOf: (file: string) => Promise<string>,
): Promise<Place> {
  const { name: base, ext } = path.parse(name);
  for (let n = 1; ; n++) {
    const dst = path.join(folder, n === 1 ? name : `${base} (${n})${ext}`);
    const claim = claimOf(dst);
    // Two destinations can be set to the same folder; one copy there is enough.
    if (claimed.get(claim) === own) return { duplicate: true };
    if (claimed.has(claim)) continue;
    const existing = await lstatOrNull(dst);
    if (existing && !(existing.isFile() && existing.size === file.size && (await hasSameContent(file.path, dst, hashOf)))) continue;
    claimed.set(claim, own);
    return { dst, exists: Boolean(existing) };
  }
}

async function hasSameContent(source: string, copy: string, hashOf: (file: string) => Promise<string>) {
  const [expected, actual] = [await hashOf(source).catch(() => null), await hashOf(copy).catch(() => null)];
  return expected !== null && expected === actual;
}

async function cachedHash(file: string, hashes: Map<string, Promise<string>>, hash: (file: string, fsp: Fsp) => Promise<string>) {
  const { size, mtimeMs } = await fs.stat(file);
  const key = `${file}|${size}|${mtimeMs}`;
  if (!hashes.has(key)) {
    const pending = hash(file, fs);
    hashes.set(key, pending);
    pending.catch(() => hashes.delete(key));
  }
  return hashes.get(key)!;
}

/**
 * SHA-256 of a file.
 * @param onChunk receives everything that was read, in order
 * @param onEnd can reject the file by throwing, before it is closed
 */
async function hashFile(file: string, fsp: Pick<Fsp, 'open'>, onChunk?: (chunk: Buffer) => Promise<void>, onEnd?: (st: Stats) => void) {
  const handle = await fsp.open(file, 'r');
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      await onChunk?.(chunk);
    }
    onEnd?.(await handle.stat());
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

function toJob(dest: Dest, photo: Photo, file: PhotoFile, place: { dst: string; exists: boolean }, location: LocationEdit | undefined) {
  const job: Job = {
    dest, key: photo.key, src: file.path, name: file.name, dst: place.dst,
    size: file.size, mtimeMs: file.mtimeMs, kind: file.kind,
  };
  if (place.exists) job.verifyOnly = true;
  // Kept rejects stay identical to the original: they are its replacement, not an edited copy.
  if (photo.shiftMin && dest !== 'rejects') {
    job.shiftMin = photo.shiftMin;
    job.correctedTime = photo.time;
  }
  if (location) job.location = location;
  return job;
}

function count(stats: DestSummary, file: PhotoFile) {
  stats.files += 1;
  stats[`${file.kind}s` as const] += 1;
  stats.bytes += file.size;
}

const countPhotos = (items: { key: string }[]) => new Set(items.map((i) => i.key)).size;

/** Disk and free space of a destination folder, or the `problem` why it cannot be used. */
async function inspectTarget(root: string, dir: string): Promise<
  { problem: PlanProblem; device?: never; freeBytes?: never } | { problem?: never; device: number; freeBytes: number }
> {
  if (!path.isAbsolute(dir)) return { problem: 'noFolder' };
  // Without this check an unplugged disk would look like a new folder on the system disk.
  const volume = /^\/Volumes\/[^/]+/.exec(dir)?.[0];
  if (volume && !(await lstatOrNull(volume))) return { problem: 'noFolder' };
  const existing = await nearestExisting(dir);
  // Symlinks are resolved in the part that exists.
  const realDir = path.join(await fs.realpath(existing), path.relative(existing, dir));
  if (isInside(await fs.realpath(root), realDir)) return { problem: 'insideSource' };
  const [{ dev }, { bavail, bsize }] = await Promise.all([fs.stat(existing), fs.statfs(existing)]);
  return { device: dev, freeBytes: bavail * bsize };
}

async function nearestExisting(dir: string) {
  let current = path.resolve(dir);
  while (!(await lstatOrNull(current)) && path.dirname(current) !== current) current = path.dirname(current);
  return current;
}

/** True when `child` is `parent` itself or lies below it. Both must be resolved paths. */
function isInside(parent: string, child: string) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * Destinations on the same disk share its free space, so their bytes are added up. While ExifTool corrects a copy there is a second
 * one of it for a moment, so there has to be room for the largest of those.
 */
function spaceWarnings(targets: Target[], jobs: Job[]): PlanWarning[] {
  const neededByDevice = new Map<number, number>();
  for (const [device, onDevice] of Map.groupBy(targets, (target) => target.device)) {
    const dests = onDevice.map(({ dest }) => dest);
    const extra = jobs.reduce((most, job) => ((job.shiftMin || job.location) && dests.includes(job.dest) ? Math.max(most, job.size) : most), 0);
    neededByDevice.set(device, onDevice.reduce((sum, { stats }) => sum + stats.bytes, extra));
  }
  return targets
    .filter(({ device, stats }) => stats.bytes > 0 && neededByDevice.get(device)! > stats.freeBytes!)
    .map(({ dest }) => `notEnoughSpace:${dest}` as const);
}

const lstatOrNull = (file: string) => unlessMissing(fs.lstat(file));

/** The promise's result, or null when the file or folder does not exist. */
async function unlessMissing<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
    throw err;
  }
}

export { buildPlan, isCopyOf, isInside, dayName, hashFile, nearestExisting, unlessMissing, DESTS };
