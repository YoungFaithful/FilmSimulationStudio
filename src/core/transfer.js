'use strict';
/**
 * Executes a confirmed plan: copy and verify everything, and only then delete.
 *
 * This is the only module that removes photos. The single place where that happens is deleteFile().
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const { createHash } = require('node:crypto');
const { isInside, dayName, hashFile } = require('./plan');

const CHUNK_BYTES = 4 * 1024 * 1024;
// In each kept-rejects folder, one JSON line per file this app put there:
// { name, since: 'YYYY-MM-DD', size, mtimeMs }.
// The folder is named after the day of the photo, so the 30 days have to be counted from `since`.
const REJECTS_LIST = '.fototresor-rejects';
const KEEP_REJECTS_DAYS = 30;
const DAY = /^\d{4}-\d\d-\d\d$/;

/**
 * @param {object} plan from buildPlan()
 * @param {object} params
 * @param {string} params.root           the scanned source folder; nothing outside of it is ever deleted
 * @param {boolean} params.allowDelete   must be exactly `true` for anything to be deleted
 * @param {(p: { phase: 'copy'|'delete', filesDone: number, filesTotal: number, bytesDone: number,
 *               bytesTotal: number, file: string }) => void} [params.onProgress]
 * @param {AbortSignal} [params.signal]  checked between files
 * @param {(job: object) => void | Promise<void>} [params.onCopied]
 *        after each verified copy, also when it turned out to exist already; pass the job on to store.addCopy().
 *        The job has `copySize` added, and `shiftMin` only if the correction really is in the copy
 * @param {(file: string, minutes: number) => Promise<void>} [params.shiftDates]
 *        corrects the dates inside a file (see meta.js); required as soon as the plan holds a job with `shiftMin`
 * @param {Date} [params.now]            the day from which kept rejects are counted
 * @param {object} [params.io]           replaces functions of node:fs/promises, for fault injection in tests
 *
 * @returns result with
 *   copied, skipped, deleted: number of files;
 *   failed: [{ path, error }];
 *   deleteSkipped: [{ path, reason }], a rejected photo at most once, with the file that stood in the way; reason = outsideSource | missing | notAFile | changed | readOnly | noCopy |
 *     error:<code>;
 *   deletedKeys: rejected photos that are completely gone (a kept photo that only lost its RAW is not listed);
 *   aborted
 */
async function runPlan(plan, { root, allowDelete, onProgress, signal, onCopied, beforeDelete, shiftDates, now = new Date(), io = {} }) {
  const run = {
    fsp: { ...fs, ...io },
    root,
    signal,
    onCopied,
    shiftDates,
    today: dayName(now),
    // A failing display must neither stop a copy nor influence deletion.
    progress: (p) => { try { onProgress?.(p); } catch { /* ignored on purpose */ } },
    verifiedRejects: new Set(),
    result: {
      copied: 0, skipped: 0, failed: [], deleted: 0, deleteSkipped: [], deletedKeys: [], aborted: false,
    },
  };
  const { result } = run;
  if (plan.blocked?.length) {
    result.failed = plan.blocked.map((code) => ({ path: '', error: code }));
    return result;
  }
  if (!shiftDates && plan.jobs.some((j) => j.shiftMin)) {
    result.failed.push({ path: '', error: 'shiftUnavailable' }); // rather nothing than copies with the wrong time
    return result;
  }
  for (const dest of ['backup', 'upload', 'edit', 'rejects']) result.skipped += plan.summary?.[dest]?.skipped || 0;

  try {
    await removeStaleParts(plan.jobs, root, run.fsp);
  } catch (err) {
    result.failed.push({ path: root, error: err.message });
    return result;
  }
  await copyAll(plan.jobs, run);
  if (allowDelete === true && result.failed.length === 0 && !result.aborted) {
    try {
      // When the history cannot be written something is wrong with this computer's disk: also a reason not to delete.
      await beforeDelete?.();
    } catch (err) {
      result.failed.push({ path: '', error: err.message });
      return result;
    }
    await deleteAll(plan.deletes, root, run);
  }
  return result;
}

/** True when the run has to stop; remembers it in the result. */
function shouldStop({ signal, result }) {
  if (signal?.aborted) result.aborted = true;
  return result.aborted;
}

// ---------------------------------------------------------------- copying

const partOf = (job) => `${job.dst}.part`;
/** ExifTool writes the corrected file under this name before it replaces the .part file. */
const exiftoolTempOf = (job) => `${partOf(job)}_exiftool_tmp`;

/** Removes what a crashed run left at exactly the names this run is going to use. */
async function removeStaleParts(jobs, root, fsp) {
  const realRoot = await fsp.realpath(root);
  for (const part of jobs.flatMap((job) => [partOf(job), exiftoolTempOf(job)])) {
    const st = await fsp.lstat(part).catch(() => null);
    if (!st?.isFile()) continue;
    // Destinations on the source are blocked in the plan already; nothing may rely on that alone.
    if (isInside(realRoot, await fsp.realpath(part))) throw new Error(`Destination lies on the source: ${part}`);
    await fsp.unlink(part);
  }
}

async function copyAll(jobs, run) {
  const { result } = run;
  const bytesTotal = jobs.reduce((sum, j) => sum + j.size, 0);
  let bytesBefore = 0;
  for (const [index, job] of jobs.entries()) {
    if (shouldStop(run)) return;
    const report = (filesDone, bytesOfFile) => run.progress({
      phase: 'copy', filesDone, filesTotal: jobs.length, bytesDone: bytesBefore + bytesOfFile, bytesTotal, file: job.name,
    });
    report(index, 0);
    try {
      const outcome = await copyVerified(job, run, (bytes) => report(index, bytes));
      if (job.dest === 'rejects') run.verifiedRejects.add(job.src);
      await run.onCopied?.(await describeCopy(job, outcome, run.fsp));
      if (outcome === 'copied') result.copied += 1;
      else if (!job.verifyOnly) result.skipped += 1; // verifyOnly jobs are already in the plan's skipped count
    } catch (err) {
      result.failed.push({ path: job.src, error: err.message });
    }
    bytesBefore += job.size;
    report(index + 1, 0);
  }
  shouldStop(run); // aborting during the last copy must still prevent the deletion
}

async function describeCopy(job, outcome, fsp) {
  const { shiftMin, ...rest } = job;
  const copy = { ...rest, copySize: (await fsp.lstat(job.dst)).size };
  // A file that existed was found identical to the original, so it holds the uncorrected time.
  return shiftMin && outcome === 'copied' ? { ...copy, shiftMin } : copy;
}

/**
 * Copies one file so that the final name only ever appears with complete, verified content.
 * @returns {Promise<'copied' | 'existed'>}
 */
async function copyVerified(job, { fsp, root, today, shiftDates }, onBytes) {
  const folder = path.dirname(job.dst);
  await fsp.mkdir(folder, { recursive: true });
  if (isInside(await fsp.realpath(root), await fsp.realpath(folder))) throw new Error(`Destination lies on the source: ${folder}`);

  if (await exists(job.dst, fsp)) {
    if (await isSameFile(job.src, job.dst, fsp)) throw new Error(`The destination is the original itself: ${job.dst}`);
    const [source, existing] = [await hashFile(job.src, fsp), await hashFile(job.dst, fsp)];
    if (source !== existing) throw new Error(`A different file already exists: ${job.dst}`);
    // An earlier run put it there but did not get to deleting the original: its 30 days start over. A file that
    // is not on the list belongs to the user and must not get onto it.
    if (job.dest === 'rejects') {
      const entry = (await readRejectsList(folder)).get(path.basename(job.dst));
      if (entry && isUnchanged(entry, await fsp.lstat(job.dst))) await listReject(job.dst, today, fsp);
    }
    return 'existed';
  }

  const part = partOf(job);
  const target = await fsp.open(part, 'wx');
  try {
    let expected;
    try {
      expected = await copyInto(target, job, fsp, onBytes);
      await target.utimes(new Date(), new Date(job.mtimeMs));
      await target.sync();
    } finally {
      await target.close();
    }
    if ((await hashFile(part, fsp)) !== expected) throw new Error('The copy differs from the original');
    if (job.shiftMin) await correctTime(part, job, fsp, shiftDates);
    await publish(part, job.dst, fsp);
  } catch (err) {
    // `part` was created by this very call: 'wx' refuses existing files.
    await fsp.unlink(part).catch(() => {});
    if (job.shiftMin) await fsp.unlink(exiftoolTempOf(job)).catch(() => {});
    throw err;
  }
  // Only files on this list are ever purged. A crash before this line leaves one file too many, never one too few.
  if (job.dest === 'rejects') await listReject(job.dst, today, fsp);
  await syncFolder(folder, fsp);
  return 'copied';
}

/** Changes the verified copy, never the original. shiftDates checks its own result. */
async function correctTime(part, job, fsp, shiftDates) {
  await shiftDates(part, job.shiftMin);
  const handle = await fsp.open(part, 'r+'); // the file was replaced, so it has to be synced again
  try {
    await handle.utimes(new Date(), new Date(job.correctedTime));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function listReject(file, since, fsp) {
  const { size, mtimeMs } = await fsp.lstat(file);
  const entry = { name: path.basename(file), since, size, mtimeMs };
  await fsp.appendFile(path.join(path.dirname(file), REJECTS_LIST), `${JSON.stringify(entry)}\n`);
}

const isUnchanged = (entry, st) => st.isFile() && st.size === entry.size && st.mtimeMs === entry.mtimeMs;

/** Streams the source into `target` and returns the SHA-256 of what was read. */
async function copyInto(target, job, fsp, onBytes) {
  const source = await fsp.open(job.src, 'r');
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    let total = 0;
    for (;;) {
      const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      await writeFully(target, chunk);
      total += bytesRead;
      onBytes(total);
    }
    const st = await source.stat();
    if (total !== job.size || st.size !== job.size || st.mtimeMs !== job.mtimeMs) {
      throw new Error('The original changed since it was scanned');
    }
    return hash.digest('hex');
  } finally {
    await source.close();
  }
}

async function writeFully(handle, chunk) {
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
async function publish(part, dst, fsp) {
  try {
    await fsp.link(part, dst);
  } catch (err) {
    if (err.code === 'EEXIST' || (await exists(dst, fsp))) throw new Error(`Appeared during the copy: ${dst}`);
    await fsp.rename(part, dst);
    return;
  }
  await fsp.unlink(part);
}

/** Makes the new directory entry survive a power cut. Not possible on Windows and some network drives. */
async function syncFolder(folder, fsp) {
  let handle;
  try {
    handle = await fsp.open(folder, 'r');
    await handle.sync();
  } catch { /* best effort */ } finally {
    await handle?.close().catch(() => {});
  }
}

async function isSameFile(a, b, fsp) {
  const [first, second] = [await fsp.stat(a, { bigint: true }), await fsp.stat(b, { bigint: true })];
  return first.dev === second.dev && first.ino === second.ino;
}

async function exists(file, fsp) {
  try {
    await fsp.lstat(file);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

// ---------------------------------------------------------------- deleting

async function deleteAll(deletes, root, run) {
  const { result } = run;
  const bytesTotal = deletes.reduce((sum, d) => sum + d.size, 0);
  let filesDone = 0;
  let bytesDone = 0;
  for (const group of groupByPhoto(deletes)) {
    if (shouldStop(run)) return;
    const { deleted, problem } = await deletePhoto(group, root, run);
    result.deleted += deleted;
    if (problem) result.deleteSkipped.push(problem);
    else if (group[0].reason === 'reject') result.deletedKeys.push(group[0].key);
    filesDone += group.length;
    bytesDone += group.reduce((sum, d) => sum + d.size, 0);
    run.progress({
      phase: 'delete', filesDone, filesTotal: deletes.length, bytesDone, bytesTotal, file: path.basename(group[0].path),
    });
  }
}

function groupByPhoto(deletes) {
  const groups = new Map();
  for (const item of deletes) {
    if (!groups.has(item.key)) groups.set(item.key, []);
    groups.get(item.key).push(item);
  }
  return groups.values();
}

/**
 * Deletes all files of a photo or none: half a pair would come back as a new, unmarked photo. So every file is
 * checked before the first one goes. What remains is a drive that fails between two files; then we stop there.
 */
async function deletePhoto(files, root, run) {
  for (const item of files) {
    const reason = await reasonFor(() => findObstacle(item, root, run));
    if (reason) return { deleted: 0, problem: { path: item.path, reason } };
  }
  let deleted = 0;
  for (const item of files) {
    const reason = await reasonFor(() => deleteFile(item, root, run));
    if (reason) return { deleted, problem: { path: item.path, reason } };
    deleted += 1;
  }
  return { deleted };
}

/** Deletes one file for good, or returns why not. Checks again, so nothing gets between check and unlink. */
async function deleteFile(item, root, run) {
  const obstacle = await findObstacle(item, root, run);
  if (!obstacle) await run.fsp.unlink(item.path);
  return obstacle;
}

/** Result of `action` (a reason or null), with errors translated into reasons. */
async function reasonFor(action) {
  try {
    return await action();
  } catch (err) {
    if (err.code === 'ENOENT') return 'missing';
    if (['EACCES', 'EPERM', 'EROFS'].includes(err.code)) return 'readOnly';
    return `error:${err.code || err.message}`;
  }
}

/** Is this still exactly the file the user confirmed? */
async function findObstacle(item, root, { fsp, verifiedRejects }) {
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
 * @param {string} rejectsDir
 * @param {Date | number} [now]
 * @returns {Promise<string[]>} the day folders something was purged from
 */
async function purgeOldRejects(rejectsDir, now = new Date()) {
  if (!rejectsDir) return [];
  const today = new Date(now);
  const oldestKept = dayName(new Date(today.getFullYear(), today.getMonth(), today.getDate() - KEEP_REJECTS_DAYS));
  const entries = await unlessMissing(fs.readdir(rejectsDir, { withFileTypes: true })) || [];
  const purged = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !DAY.test(entry.name)) continue;
    const folder = path.join(rejectsDir, entry.name);
    if (await purgeFolder(folder, oldestKept).catch(() => false)) purged.push(folder);
  }
  return purged;
}

async function purgeFolder(folder, oldestKept) {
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
 * cut off by a crash and anything that would lead out of the folder.
 * @returns {Promise<Map<string, { since: string, size?: number, mtimeMs?: number }>>}
 */
async function readRejectsList(folder) {
  const text = await unlessMissing(fs.readFile(path.join(folder, REJECTS_LIST), 'utf8')) || '';
  const kept = new Map();
  for (const line of text.split('\n')) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const { name, since, size, mtimeMs } = entry || {};
    const isPlainName = typeof name === 'string' && name && name === path.basename(name) && name !== '.' && name !== '..';
    if (isPlainName && DAY.test(since) && !(kept.get(name)?.since > since)) kept.set(name, { since, size, mtimeMs });
  }
  return kept;
}

async function writeRejectsList(folder, kept) {
  const file = path.join(folder, REJECTS_LIST);
  if (!kept.size) return fs.unlink(file);
  await fs.writeFile(`${file}.tmp`, [...kept].map(([name, entry]) => `${JSON.stringify({ name, ...entry })}\n`).join(''));
  await fs.rename(`${file}.tmp`, file);
}

async function removeIfEmpty(folder) {
  const rest = await fs.readdir(folder);
  if (rest.some((name) => name !== '.DS_Store')) return;
  await unlessMissing(fs.unlink(path.join(folder, '.DS_Store'))); // Finder's view settings
  await fs.rmdir(folder);
}

/** The promise's result, or null when the file or folder does not exist. */
async function unlessMissing(promise) {
  try {
    return await promise;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

module.exports = { runPlan, purgeOldRejects };
