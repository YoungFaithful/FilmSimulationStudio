'use strict';
/**
 * Decides what a run would copy and delete. Reads the destinations (stat/statfs, contents only to compare),
 * changes nothing.
 *
 * @typedef {'backup'|'upload'|'rejects'} Dest
 * @typedef {{ dest: Dest, key: string, src: string, name: string, dst: string, size: number, mtimeMs: number,
 *             kind: 'image'|'raw'|'video', verifyOnly?: true, shiftMin?: number, correctedTime?: number }} Job
 *   `name` is the file name on the source: this is what belongs into the history.
 *   `verifyOnly`: the copy seems to exist already and only has to be compared (not part of the summary's `files`).
 *   `shiftMin`: minutes to add to the dates inside the copy; `correctedTime` becomes its modification time.
 * @typedef {{ key: string, path: string, size: number, mtimeMs: number, reason: 'reject'|'unmarkedRaw',
 *             needsCopy: boolean }} Delete
 *   `needsCopy`: may only be deleted after its `rejects` copy was verified in the same run. Always set for photos with
 *   developed versions; `summary.keptDeveloped` counts those that get a copy although `keepRejects` is off.
 *
 * Warnings are codes, the interface translates them (<dest> is one of the Dest values):
 *   noFolder:<dest>       blocks the run: no folder chosen, or its drive is not connected
 *   insideSource:<dest>   blocks the run: the folder lies on the source that is being imported
 *   notEnoughSpace:<dest> does not block: free space is an estimate, and a full disk only means nothing is deleted
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { totalSize } = require('./scan');
const { developedOf } = require('./versions');
const { shiftTime } = require('./wall-clock');

const DESTS = ['backup', 'upload', 'rejects'];
const CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * @param {object} input
 * @param {Record<string, number>} [input.shifts] minutes per photo key, from store.getShifts()
 * @param {object} [input.copies]                 from store.getCopies()
 */
async function buildPlan({
  root, photos: scanned, marks = {}, history = {}, copies = {}, shifts = {}, settings = {}, options = {},
  isRawWanted = () => false, hashes = new Map(), hash = hashFile,
}) {
  const photos = scanned.map((photo) => withShift(photo, shifts[photo.key] || 0));
  const deletes = options.del ? listDeletes(photos, marks, options, isRawWanted) : [];
  const wanted = listCopies({ photos, marks, history, options, deletes });
  const isActive = { ...options, rejects: deletes.some((d) => d.needsCopy) };

  const plan = { jobs: [], deletes, blocked: [], summary: { shifted: null, warnings: [] } };
  const claimed = new Map(); // destinations taken by this plan -> source file
  const targets = [];
  const hashOf = (file) => cachedHash(file, hashes, hash);
  let outdated = 0;
  for (const dest of DESTS) {
    const dir = settings[`${dest}Dir`] || '';
    const stats = { files: 0, images: 0, raws: 0, videos: 0, bytes: 0, skipped: 0, freeBytes: null, dir };
    plan.summary[dest] = stats;
    if (!isActive[dest]) continue;

    const { problem, device, freeBytes } = await inspectTarget(root, dir);
    if (problem) {
      plan.blocked.push(`${problem}:${dest}`);
      continue;
    }
    stats.freeBytes = freeBytes;

    const recorded = dest === 'rejects' ? new Map() : await findRecorded(wanted[dest], copies[dest], dir);
    // Known copies take their places first: another photo of the same name must not mistake one for its own.
    for (const [file, copy] of recorded) claimed.set(claimOf(copy.dst), file.path);
    for (const { photo, file } of wanted[dest]) {
      if (recorded.has(file)) {
        stats.skipped += 1;
        if (recorded.get(file).shiftMin !== photo.shiftMin) outdated += 1;
        continue;
      }
      const folder = targetFolder(dest, dir, photo);
      const place = await findPlace(folder, targetName(dest, file, options), file, claimed, hashOf);
      if (place.duplicate) continue;
      if (place.exists) stats.skipped += 1;
      else count(stats, file);
      // Before a file is deleted, its copy is compared once more in the run itself.
      if (!place.exists || dest === 'rejects') plan.jobs.push(toJob(dest, photo, file, place));
    }
    targets.push({ dest, device, stats });
  }

  const shiftedJobs = plan.jobs.filter((j) => j.shiftMin);
  plan.summary.shifted = { photos: countPhotos(shiftedJobs), files: shiftedJobs.length, outdated };
  plan.summary.del = { photos: countPhotos(deletes), files: deletes.length, bytes: totalSize(deletes) };
  plan.summary.keptDeveloped = options.keepRejects ? 0 : countPhotos(deletes.filter((d) => d.needsCopy));
  plan.summary.warnings = [...plan.blocked, ...spaceWarnings(targets)];
  return plan;
}

/** `shifts` decides. Should `time` have been computed with another shift, only the difference is applied. */
function withShift(photo, shiftMin) {
  return { ...photo, shiftMin, time: shiftTime(photo.time, shiftMin - (photo.shiftMin || 0)) };
}

/** A contradictory mark means "keep": when in doubt, do not delete. */
const isRejected = (mark) => Boolean(mark?.reject && !mark.keep);

/** Has pictures developed from it next to it on the source. */
const isDeveloped = (photo) => photo.versions?.length > 0;

function listDeletes(photos, marks, options, isRawWanted) {
  const deletes = [];
  const add = (photo, file, reason) => deletes.push({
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
function listCopies({ photos, marks, history, options, deletes }) {
  const copies = { backup: [], upload: [], rejects: [] };
  const toBeDeleted = new Set(deletes.filter((d) => d.needsCopy).map((d) => d.path));
  for (const photo of photos) {
    const mark = marks[photo.key];
    for (const file of photo.files) {
      if (toBeDeleted.has(file.path)) copies.rejects.push({ photo, file });
    }
    if (isRejected(mark)) continue;

    const versions = photo.versions || [];
    const video = (include) => include && photo.video;
    const originals = [photo.image, (mark?.raw || !photo.image) && photo.raw];
    for (const file of [...originals, ...versions, video(options.backupVideos)].filter(Boolean)) copies.backup.push({ photo, file });

    // For showing, the newest developed picture stands for the photo, as when dragging photos out of the app.
    const picture = developedOf({ versions })[0] || photo.image;
    const uploaded = history.upload?.[photo.key] || [];
    for (const file of [picture, (mark?.raw || !picture) && photo.raw, video(options.uploadVideos)].filter(Boolean)) {
      if (!uploaded.includes(file.name)) copies.upload.push({ photo, file });
    }
  }
  return copies;
}

/** Day folders use the same `time` the interface groups by: the camera's clock. */
function targetFolder(dest, dir, photo) {
  const day = dayName(new Date(photo.time));
  if (dest === 'backup') return path.join(dir, day.slice(0, 4), day);
  return dest === 'rejects' ? path.join(dir, day) : dir;
}

/** Local date as YYYY-MM-DD */
function dayName(date) {
  const pad = (n, width) => String(n).padStart(width, '0');
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;
}

function targetName(dest, file, options) {
  // Google Photos lists .heic but not .hif; the content is the same.
  return dest === 'upload' && options.uploadAsHeic && file.ext === 'HIF'
    ? `${path.parse(file.name).name}.HEIC`
    : file.name;
}

// Most disks treat upper and lower case as the same name.
const claimOf = (dst) => dst.toLowerCase();

/**
 * Copies this app made earlier and that are still there unchanged: file -> record. Found by record and not by name,
 * because a later change of the shift can move the photo to another day folder, while its copy stays where it is.
 */
async function findRecorded(items, byKey = {}, dir) {
  const found = new Map();
  for (const { photo, file } of items) {
    const copy = byKey[photo.key]?.[file.name];
    if (!copy || copy.sourceSize !== file.size || !isInside(path.resolve(dir), copy.dst)) continue;
    const existing = await lstatOrNull(copy.dst);
    if (existing?.isFile() && existing.size === copy.size) found.set(file, copy);
  }
  return found;
}

/**
 * Finds the final path in `folder`: the plain name, or ` (2)`, ` (3)` ... when that is taken by something else.
 * An existing file with the same content counts as this file, already copied. Two files of the SAME plan never share
 * a path, whatever their size.
 */
async function findPlace(folder, name, file, claimed, hashOf) {
  const { name: base, ext } = path.parse(name);
  for (let n = 1; ; n++) {
    const dst = path.join(folder, n === 1 ? name : `${base} (${n})${ext}`);
    const claim = claimOf(dst);
    // Two destinations can be set to the same folder; one copy there is enough.
    if (claimed.get(claim) === file.path) return { duplicate: true };
    if (claimed.has(claim)) continue;
    const existing = await lstatOrNull(dst);
    if (existing && !(existing.isFile() && existing.size === file.size && (await hasSameContent(file.path, dst, hashOf)))) continue;
    claimed.set(claim, file.path);
    return { dst, exists: Boolean(existing) };
  }
}

async function hasSameContent(source, copy, hashOf) {
  const [expected, actual] = [await hashOf(source).catch(() => null), await hashOf(copy).catch(() => null)];
  return expected !== null && expected === actual;
}

async function cachedHash(file, hashes, hash) {
  const { size, mtimeMs } = await fs.stat(file);
  const key = `${file}|${size}|${mtimeMs}`;
  if (!hashes.has(key)) {
    const pending = hash(file, fs);
    hashes.set(key, pending);
    pending.catch(() => hashes.delete(key));
  }
  return hashes.get(key);
}

/**
 * SHA-256 of a file.
 * @param {(chunk: Buffer) => Promise<void>} [onChunk] receives everything that was read, in order
 * @param {(st: import('node:fs').Stats) => void} [onEnd] can reject the file by throwing, before it is closed
 */
async function hashFile(file, fsp, onChunk, onEnd) {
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

function toJob(dest, photo, file, place) {
  const job = {
    dest, key: photo.key, src: file.path, name: file.name, dst: place.dst,
    size: file.size, mtimeMs: file.mtimeMs, kind: file.kind,
  };
  if (place.exists) job.verifyOnly = true;
  // Kept rejects stay identical to the original: they are its replacement, not an edited copy.
  if (photo.shiftMin && dest !== 'rejects') {
    job.shiftMin = photo.shiftMin;
    job.correctedTime = photo.time;
  }
  return job;
}

function count(stats, file) {
  stats.files += 1;
  stats[`${file.kind}s`] += 1;
  stats.bytes += file.size;
}

const countPhotos = (items) => new Set(items.map((i) => i.key)).size;

/** Disk and free space of a destination folder, or the `problem` why it cannot be used. */
async function inspectTarget(root, dir) {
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

async function nearestExisting(dir) {
  let current = path.resolve(dir);
  while (!(await lstatOrNull(current)) && path.dirname(current) !== current) current = path.dirname(current);
  return current;
}

/** True when `child` is `parent` itself or lies below it. Both must be resolved paths. */
function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Destinations on the same disk share its free space, so their bytes are added up. */
function spaceWarnings(targets) {
  const neededByDevice = new Map();
  for (const { device, stats } of targets) {
    neededByDevice.set(device, (neededByDevice.get(device) || 0) + stats.bytes);
  }
  return targets
    .filter(({ device, stats }) => stats.bytes > 0 && neededByDevice.get(device) > stats.freeBytes)
    .map(({ dest }) => `notEnoughSpace:${dest}`);
}

const lstatOrNull = (file) => unlessMissing(fs.lstat(file));

/** The promise's result, or null when the file or folder does not exist. */
async function unlessMissing(promise) {
  try {
    return await promise;
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

module.exports = { buildPlan, isInside, dayName, hashFile, nearestExisting, unlessMissing, DESTS };
