/**
 * Executes a confirmed plan: copy and verify everything, and only then delete.
 *
 * This is the only module that removes photos. The single place where that happens is deleteFile().
 */
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { constants } from 'node:fs';
import { hasFinderMarks } from './finder-marks.js';
import { OLD_REJECTS_LIST } from './legacy.js';
import { isInside, dayName, hashFile, unlessMissing, DESTS } from './plan.js';
import type { LocationEdit } from './location.mjs';
import { totalSize } from './scan.js';
import type { Stats } from 'node:fs';
import type { Progress, RunResult, SkipReason } from '../shared/types.js';
import type { Delete, Fsp, Job, Plan } from './plan.js';

// In each kept-rejects folder, one JSON line per file this app put there:
// { name, since: 'YYYY-MM-DD', size, mtimeMs }.
// The folder is named after the day of the photo, so the 30 days have to be counted from `since`.
const REJECTS_LIST = '.filmsimulationstudio-rejects';
const KEEP_REJECTS_DAYS = 30;
const DAY = /^\d{4}-\d\d-\d\d$/;

/** A finished copy. `shiftMin` and `location` are only set if the correction really is in the copy. */
export type CopiedJob = Job & { copySize: number; /** Missing when the file existed before. */ copyMtimeMs?: number; /** SHA-256 of the copy, missing likewise. */ copyHash?: string };

export interface RunParams {
  /** The scanned source folder; nothing outside of it is ever deleted. */
  root: string;
  /** Must be exactly `true` for anything to be deleted. */
  allowDelete?: boolean;
  onProgress?: (p: Progress) => void;
  /** Checked between files. */
  signal?: AbortSignal;
  /** After each verified copy, also when it turned out to exist already; pass the job on to store.addCopy(). */
  onCopied?: (job: CopiedJob) => void | Promise<void>;
  /** Called once everything is copied. Nothing is deleted when it fails. */
  beforeDelete?: () => unknown;
  /** Corrects the dates inside a file (see meta.ts); required as soon as the plan holds a job with `shiftMin`. */
  shiftDates?: ShiftDates;
  /** Changes or removes the location inside a file (see meta.ts); required as soon as the plan holds a job with `location`. */
  writeLocation?: WriteLocation;
  /** The day from which kept rejects are counted. */
  now?: Date;
  /** Replaces functions of node:fs/promises, for fault injection in tests. */
  io?: Partial<Fsp>;
}
type ShiftDates = (file: string, minutes: number) => Promise<void>;
type WriteLocation = (file: string, edit: LocationEdit) => Promise<void>;

/** What the functions below share during one run. */
interface Run {
  fsp: Fsp;
  root: string;
  signal: AbortSignal | undefined;
  onCopied: RunParams['onCopied'] | undefined;
  shiftDates: ShiftDates | undefined;
  writeLocation: WriteLocation | undefined;
  today: string;
  progress: (p: Progress) => void;
  verifiedRejects: Set<string>;
  result: RunResult;
}
/** Entry of the list in a kept-rejects folder. Size and time are missing in lists of early versions. */
interface KeptReject { since: string; size?: number | undefined; mtimeMs?: number | undefined }

/** @param plan from buildPlan() */
async function runPlan(
  plan: Plan, { root, allowDelete, onProgress, signal, onCopied, beforeDelete, shiftDates, writeLocation, now = new Date(), io = {} }: RunParams,
): Promise<RunResult> {
  const run: Run = {
    fsp: { ...fs, ...io },
    root,
    signal,
    onCopied,
    shiftDates,
    writeLocation,
    today: dayName(now),
    // A failing display must neither stop a copy nor influence deletion.
    progress: (p) => { try { onProgress?.(p); } catch { /* ignored on purpose */ } },
    verifiedRejects: new Set(),
    result: {
      copied: 0, skipped: 0, failed: [], deleted: 0, deleteSkipped: [], deletedKeys: [], aborted: false,
    },
  };
  const { result } = run;
  const fail = (file: string, error: string) => {
    result.failed.push({ path: file, error });
    return result;
  };
  if (plan.blocked?.length) {
    result.failed = plan.blocked.map((code) => ({ path: '', error: code }));
    return result;
  }
  if (!shiftDates && plan.jobs.some((j) => j.shiftMin)) {
    return fail('', 'shiftUnavailable'); // rather nothing than copies with the wrong time
  }
  if (!writeLocation && plan.jobs.some((j) => j.location)) return fail('', 'locationUnavailable');
  for (const dest of DESTS) result.skipped += plan.summary?.[dest]?.skipped || 0;

  try {
    await removeStaleParts(plan.jobs, root, run.fsp);
  } catch (err) {
    return fail(root, (err as Error).message);
  }
  await copyAll(plan.jobs, run);
  if (allowDelete === true && result.failed.length === 0 && !result.aborted) {
    try {
      // When the history cannot be written something is wrong with this computer's disk: also a reason not to delete.
      await beforeDelete?.();
    } catch (err) {
      return fail('', (err as Error).message);
    }
    await deleteAll(plan.deletes, run);
  }
  return result;
}

/** True when the run has to stop; remembers it in the result. */
function shouldStop({ signal, result }: Run) {
  if (signal?.aborted) result.aborted = true;
  return result.aborted;
}

// ---------------------------------------------------------------- copying

const partOf = (job: Job) => `${job.dst}.part`;
/** Whether the metadata of the copy will differ from those of the original. */
const isEdited = (job: Job) => Boolean(job.shiftMin || job.location);
/** ExifTool writes the corrected file under this name before it replaces the .part file. */
const exiftoolTempOf = (job: Job) => `${partOf(job)}_exiftool_tmp`;

/** Removes what a crashed run left at exactly the names this run is going to use. */
async function removeStaleParts(jobs: Job[], root: string, fsp: Fsp) {
  const realRoot = await fsp.realpath(root);
  for (const part of jobs.flatMap((job) => [partOf(job), exiftoolTempOf(job)])) {
    const st = await fsp.lstat(part).catch(() => null);
    if (!st?.isFile()) continue;
    // Destinations on the source are blocked in the plan already; nothing may rely on that alone.
    if (isInside(realRoot, await fsp.realpath(part))) throw new Error(`Destination lies on the source: ${part}`);
    await fsp.unlink(part);
  }
}

async function copyAll(jobs: Job[], run: Run) {
  const { result } = run;
  const bytesTotal = totalSize(jobs);
  let bytesBefore = 0;
  for (const [index, job] of jobs.entries()) {
    if (shouldStop(run)) return;
    const report = (filesDone: number, bytesOfFile: number) => run.progress({
      phase: 'copy', filesDone, filesTotal: jobs.length, bytesDone: bytesBefore + bytesOfFile, bytesTotal, file: job.name,
    });
    report(index, 0);
    try {
      const outcome = await copyVerified(job, run, (bytes) => report(index, bytes));
      if (job.dest === 'rejects') run.verifiedRejects.add(job.src);
      await run.onCopied?.(await describeCopy(job, outcome, run.fsp));
      if (outcome.hash) result.copied += 1;
      else if (!job.verifyOnly) result.skipped += 1; // verifyOnly jobs are already in the plan's skipped count
    } catch (err) {
      result.failed.push({ path: job.src, error: (err as Error).message });
    }
    bytesBefore += job.size;
    report(index + 1, 0);
  }
  shouldStop(run); // aborting during the last copy must still prevent the deletion
}

async function describeCopy(job: Job, { hash }: Outcome, fsp: Fsp): Promise<CopiedJob> {
  const { shiftMin, location, ...rest } = job;
  const { size, mtimeMs } = await fsp.lstat(job.dst);
  const copy = { ...rest, copySize: size };
  // A file that existed was found identical to the original, so it holds the uncorrected time and location.
  return hash ? { ...copy, copyMtimeMs: mtimeMs, copyHash: hash, ...(shiftMin && { shiftMin }), ...(location && { location }) } : copy;
}

/** `hash`: SHA-256 of the finished copy. Without one the file existed before. */
interface Outcome { hash?: string }

/** Copies one file so that the final name only ever appears with complete, verified content. @param onBytes can stop the copy by throwing */
async function copyVerified(
  job: Job, { fsp, root, today, shiftDates, writeLocation }: Pick<Run, 'fsp' | 'root' | 'today' | 'shiftDates'> & Partial<Pick<Run, 'writeLocation'>>, onBytes: (bytes: number) => void,
): Promise<Outcome> {
  const folder = path.dirname(job.dst);
  await fsp.mkdir(folder, { recursive: true });
  if (isInside(await fsp.realpath(root), await fsp.realpath(folder))) throw new Error(`Destination lies on the source: ${folder}`);

  if (job.replaces) await checkReplaced(job, fsp);
  else if (await unlessMissing(fsp.lstat(job.dst))) {
    if (await isSameFile(job.src, job.dst, fsp)) throw new Error(`The destination is the original itself: ${job.dst}`);
    const [source, existing] = [await hashFile(job.src, fsp), await hashFile(job.dst, fsp)];
    if (source !== existing) throw new Error(`A different file already exists: ${job.dst}`);
    // An earlier run put it there but did not get to deleting the original: its 30 days start over. A file that
    // is not on the list belongs to the user and must not get onto it.
    if (job.dest === 'rejects') {
      const entry = (await readRejectsList(folder)).get(path.basename(job.dst));
      if (entry && isUnchanged(entry, await fsp.lstat(job.dst))) await listReject(job.dst, today, fsp);
    }
    return {};
  }

  const part = partOf(job);
  const target = await fsp.open(part, 'wx');
  let hash: string;
  try {
    try {
      hash = await copyInto(target, job, fsp, onBytes);
      await target.utimes(new Date(), new Date(job.mtimeMs));
      await target.sync();
    } finally {
      await target.close();
    }
    if ((await hashFile(part, fsp)) !== hash) throw new Error('The copy differs from the original');
    if (isEdited(job)) {
      await editCopy(part, job, fsp, shiftDates, writeLocation);
      hash = await hashFile(part, fsp);
    }
    if (job.replaces) {
      await checkReplaced(job, fsp); // editing a video can take minutes
      await fsp.rename(part, job.dst);
    } else await publish(part, job.dst, fsp);
  } catch (err) {
    // `part` was created by this very call: 'wx' refuses existing files.
    await fsp.unlink(part).catch(() => {});
    if (isEdited(job)) await fsp.unlink(exiftoolTempOf(job)).catch(() => {});
    throw err;
  }
  // Only files on this list are ever purged. A crash before this line leaves one file too many, never one too few.
  if (job.dest === 'rejects') await listReject(job.dst, today, fsp);
  await syncFolder(folder, fsp);
  return { hash };
}

/**
 * An earlier copy is replaced only while it is still exactly the file this app wrote: what somebody changed, tagged or put there stays.
 * Size and time alone do not tell, because editors can keep both.
 */
async function checkReplaced(job: Job, fsp: Fsp) {
  const { size, mtimeMs, hash } = job.replaces!;
  const changed = () => new Error(`The earlier copy was changed or is gone: ${job.dst}`);
  const before = await unlessMissing(fsp.lstat(job.dst));
  if (!before?.isFile() || before.size !== size || before.mtimeMs !== mtimeMs || (await isSameFile(job.src, job.dst, fsp)) || (await hasFinderMarks(job.dst))) throw changed();
  // Last, so that nothing but the rename follows. The change time also tells of a tag that was given while the file was read.
  if ((await hashFile(job.dst, fsp, undefined, (st) => { if (st.ctimeMs !== before.ctimeMs) throw changed(); })) !== hash) throw changed();
}

/** Changes the verified copy, never the original. Both functions check their own result. */
async function editCopy(part: string, job: Job, fsp: Fsp, shiftDates?: ShiftDates, writeLocation?: WriteLocation) {
  if (job.shiftMin) await shiftDates!(part, job.shiftMin);
  if (job.location) {
    if (!writeLocation) throw new Error('locationUnavailable');
    await writeLocation(part, job.location);
  }
  const handle = await fsp.open(part, 'r+'); // the file was replaced, so it has to be synced again
  try {
    await handle.utimes(new Date(), new Date(job.shiftMin ? job.correctedTime! : job.mtimeMs));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function listReject(file: string, since: string, fsp: Fsp) {
  const { size, mtimeMs } = await fsp.lstat(file);
  const entry = { name: path.basename(file), since, size, mtimeMs };
  await fsp.appendFile(path.join(path.dirname(file), REJECTS_LIST), `${JSON.stringify(entry)}\n`);
}

const isUnchanged = (entry: KeptReject, st: Stats) => st.isFile() && st.size === entry.size && st.mtimeMs === entry.mtimeMs;

/** Streams the source into `target` and returns the SHA-256 of what was read. */
function copyInto(target: FileHandle, job: Job, fsp: Fsp, onBytes: (bytes: number) => void) {
  let total = 0;
  return hashFile(job.src, fsp, async (chunk) => {
    await writeFully(target, chunk);
    total += chunk.length;
    onBytes(total);
  }, (st) => {
    if (total !== job.size || st.size !== job.size || st.mtimeMs !== job.mtimeMs) {
      throw new Error('The original changed since it was scanned');
    }
  });
}

async function writeFully(handle: FileHandle, chunk: Buffer) {
  let done = 0;
  while (done < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, done, chunk.length - done);
    done += bytesWritten;
  }
}

/**
 * Gives the verified copy its final name without ever replacing a file. rename() would silently overwrite one
 * that appeared in the meantime, link() refuses to. exFAT and many network drives have no hard links: there a
 * check right before rename() has to do.
 */
async function publish(part: string, dst: string, fsp: Fsp) {
  try {
    await fsp.link(part, dst);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST' || (await unlessMissing(fsp.lstat(dst)))) throw new Error(`Appeared during the copy: ${dst}`);
    await fsp.rename(part, dst);
    return;
  }
  await fsp.unlink(part);
}

/** Makes the new directory entry survive a power cut. Not possible on Windows and some network drives. */
async function syncFolder(folder: string, fsp: Fsp) {
  let handle: FileHandle | undefined;
  try {
    handle = await fsp.open(folder, 'r');
    await handle.sync();
  } catch { /* best effort */ } finally {
    await handle?.close().catch(() => {});
  }
}

async function isSameFile(a: string, b: string, fsp: Fsp) {
  const [first, second] = [await fsp.stat(a, { bigint: true }), await fsp.stat(b, { bigint: true })];
  return first.dev === second.dev && first.ino === second.ino;
}

// ---------------------------------------------------------------- deleting

async function deleteAll(deletes: Delete[], run: Run) {
  const { result } = run;
  const bytesTotal = totalSize(deletes);
  let filesDone = 0;
  let bytesDone = 0;
  for (const group of Map.groupBy(deletes, (d) => d.key).values()) {
    if (shouldStop(run)) return;
    const problem = await deletePhoto(group, run);
    if (problem) result.deleteSkipped.push(problem);
    else if (group[0]!.reason === 'reject') result.deletedKeys.push(group[0]!.key);
    filesDone += group.length;
    bytesDone += totalSize(group);
    run.progress({
      phase: 'delete', filesDone, filesTotal: deletes.length, bytesDone, bytesTotal, file: path.basename(group[0]!.path),
    });
  }
}

/**
 * Deletes all files of a photo or none: half a pair would come back as a new, unmarked photo. So every file is
 * checked before the first one goes. What remains is a drive that fails between two files; then we stop there.
 * @returns what stood in the way
 */
async function deletePhoto(files: Delete[], run: Run): Promise<{ path: string; reason: SkipReason } | null> {
  for (const step of [findObstacle, deleteFile]) {
    for (const item of files) {
      const reason = await step(item, run).catch(reasonOf);
      if (reason) return { path: item.path, reason };
    }
  }
  return null;
}

/** Deletes one file for good, or returns why not. Checks again, so nothing gets between check and unlink. */
async function deleteFile(item: Delete, run: Run): Promise<SkipReason | null> {
  const obstacle = await findObstacle(item, run);
  if (obstacle) return obstacle;
  await run.fsp.unlink(item.path);
  run.result.deleted += 1;
  return null;
}

function reasonOf(err: NodeJS.ErrnoException): SkipReason {
  if (err.code === 'ENOENT') return 'missing';
  if (['EACCES', 'EPERM', 'EROFS'].includes(err.code!)) return 'readOnly';
  return `error:${err.code || err.message}`;
}

/** Is this still exactly the file the user confirmed? */
async function findObstacle(item: Delete, { fsp, root, verifiedRejects }: Run): Promise<SkipReason | null> {
  if (item.needsCopy && !verifiedRejects.has(item.path)) return 'noCopy';
  const st = await fsp.lstat(item.path);
  if (!st.isFile()) return 'notAFile'; // includes symlinks
  if (!isInside(await fsp.realpath(root), await fsp.realpath(item.path))) return 'outsideSource';
  if (st.size !== item.size || st.mtimeMs !== item.mtimeMs) return 'changed';
  // Photos protected in the camera. Windows shows that in the mode, macOS only through access().
  if ((st.mode & 0o200) === 0) return 'readOnly';
  await fsp.access(item.path, constants.W_OK);
  return null;
}

// ---------------------------------------------------------------- purging kept rejects

/**
 * Deletes kept rejects that were put aside more than 30 days ago. Only files on the lists written by this app are
 * removed, and only while size and modification time are those of the copy: should `rejectsDir` ever point at an
 * archive that also has day folders, or should the user have saved something in ours, that must stay. Folders go
 * when nothing else is left in them.
 *
 * @returns the day folders something was purged from
 */
async function purgeOldRejects(rejectsDir: string, now: Date | number = new Date()) {
  if (!rejectsDir) return [];
  const today = new Date(now);
  const oldestKept = dayName(new Date(today.getFullYear(), today.getMonth(), today.getDate() - KEEP_REJECTS_DAYS));
  const entries = await unlessMissing(fs.readdir(rejectsDir, { withFileTypes: true })) || [];
  const purged: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !DAY.test(entry.name)) continue;
    const folder = path.join(rejectsDir, entry.name);
    if (await purgeFolder(folder, oldestKept).catch(() => false)) purged.push(folder);
  }
  return purged;
}

async function purgeFolder(folder: string, oldestKept: string) {
  const kept = await readRejectsList(folder);
  const old = [...kept].filter(([, { since }]) => since < oldestKept);
  const listed = kept.size;
  let removed = false;
  for (const [name, entry] of old) {
    const file = path.join(folder, name);
    try {
      const st = await unlessMissing(fs.lstat(file));
      if (st && isUnchanged(entry, st)) {
        await fs.unlink(file);
        removed = true;
      }
    } catch {
      continue;
    }
    kept.delete(name);
  }
  if (kept.size === listed) return false;
  // The list is updated last, so that an interrupted purge continues next time.
  await writeRejectsList(folder, kept);
  if (!kept.size) await removeIfEmpty(folder);
  return removed;
}

/**
 * File name -> day it was put aside (the latest, when listed repeatedly), size and modification time. Skips lines
 * cut off by a crash and anything that would lead out of the folder. Includes the list of version 0.1.0, if any.
 */
async function readRejectsList(folder: string) {
  const lists = [OLD_REJECTS_LIST, REJECTS_LIST].map((name) => unlessMissing(fs.readFile(path.join(folder, name), 'utf8')));
  const text = (await Promise.all(lists)).map((list) => list || '').join('\n');
  const kept = new Map<string, KeptReject>();
  for (const line of text.split('\n')) {
    let entry: Partial<KeptReject & { name: string }> | null;
    try { entry = JSON.parse(line); } catch { continue; }
    const { name, since, size, mtimeMs } = entry || {};
    const isPlainName = typeof name === 'string' && name && name === path.basename(name) && name !== '.' && name !== '..';
    if (isPlainName && DAY.test(since!) && !(kept.get(name)?.since! > since!)) kept.set(name, { since: since!, size, mtimeMs });
  }
  return kept;
}

async function writeRejectsList(folder: string, kept: Map<string, KeptReject>) {
  const file = path.join(folder, REJECTS_LIST);
  if (kept.size) {
    await fs.writeFile(`${file}.tmp`, [...kept].map(([name, entry]) => `${JSON.stringify({ name, ...entry })}\n`).join(''));
    await fs.rename(`${file}.tmp`, file);
  } else {
    await unlessMissing(fs.unlink(file));
  }
  await unlessMissing(fs.unlink(path.join(folder, OLD_REJECTS_LIST))); // its entries are in the new list now
}

async function removeIfEmpty(folder: string) {
  const rest = await fs.readdir(folder);
  if (rest.some((name) => name !== '.DS_Store')) return;
  await unlessMissing(fs.unlink(path.join(folder, '.DS_Store'))); // Finder's view settings
  await fs.rmdir(folder);
}

export { runPlan, copyVerified, purgeOldRejects };
