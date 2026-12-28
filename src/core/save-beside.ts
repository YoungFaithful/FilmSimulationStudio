/**
 * Puts a developed picture next to its original, which may be on the memory card. The only code that writes to a source.
 *
 * It creates one new file and changes nothing else: every file it opens for writing is created by the same call ('wx'), and
 * only files it created itself are ever renamed over or removed. Each of them is noted in the journal before it exists, so
 * that removeLeftovers() can finish the job when the card was pulled out or the app crashed.
 */
import { randomUUID } from 'node:crypto';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { constants, type Stats } from 'node:fs';
import type { SaveErrorCode } from '../shared/types.js';
import { hashFile, isInside, type Fsp } from './plan.js';
import type { PhotoFile } from './scan.js';
import { isCameraName } from './versions.js';

const SPARE_BYTES = 50e6; // left free besides the picture itself
const MAX_ATTEMPTS = 999;
const EXPIRES_MS = 180 * 24 * 60 * 60_000; // a card that was not seen for so long is not waited for any more
const TEMPORARY_NAME = /^\.fss-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.part$/;
/** What link() says where there are no hard links: macOS, Linux and Windows on FAT32 and exFAT. Any other error is a real one. */
const NO_HARD_LINKS = ['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS', 'EISDIR'];

class SaveError extends Error {
  code: SaveErrorCode;

  constructor(code: SaveErrorCode, message: string = code) {
    super(message);
    this.code = code;
  }
}

export interface SaveJob {
  /** The finished picture, on this computer. */
  from: string;
  /** The scanned source folder, as a real path. */
  root: string;
  /** As scanned. */
  original: Original;
  /** See versionSuffix(). */
  suffix: string;
  extension: '.HIF' | '.JPG';
  journal?: Journal;
  /** Replaces functions of node:fs/promises, for tests. */
  io?: Partial<Fsp>;
}
type Original = Pick<PhotoFile, 'path' | 'size' | 'mtimeMs'>;
/** A file that this module creates and that does not stay under its name, or not with this content. */
export interface Leftover {
  /** Of the source when the file was created. A card can be mounted elsewhere later. */
  root: string;
  /** Relative to `root`. */
  path: string;
  /** It is never larger than this. 0: the empty file that reserves the final name. */
  size: number;
  /** In the same folder: this is how the card is recognised. */
  original: Pick<PhotoFile, 'name' | 'size' | 'mtimeMs'>;
  /** ms */
  since: number;
}
export interface Journal {
  /** Before the file is created. Nothing is created when this rejects. */
  begin(entry: Leftover): Promise<void>;
  /** The file is gone, or has become the finished picture. */
  end(entry: Leftover): void;
}
const noJournal: Journal = { begin: async () => {}, end: () => {} };

/**
 * @throws {SaveError} no file with a final name was added, and the picture can be saved elsewhere. What could not be removed
 *   again, because the card is gone for example, stays in the journal
 */
async function saveBeside({ from, root, original, suffix, extension, journal = noJournal, io = {} }: SaveJob): Promise<PhotoFile> {
  const fsp = { ...fs, ...io };
  const folder = path.dirname(original.path);
  const base = path.parse(original.path).name;
  if (!isCameraName(base)) throw new SaveError('name'); // it would not be recognised as a version of this photo
  try {
    const checkPlace = () => checkOriginal(fsp, root, folder, original);
    await checkPlace();
    const { size } = await fsp.stat(from);
    const disk = await fsp.statfs(folder);
    if (disk.bavail * disk.bsize < size + SPARE_BYTES) throw new SaveError('space');

    /** How a file in this folder is noted. */
    const note = (file: string, maxSize: number): Leftover => ({
      root, path: path.relative(root, file), size: maxSize, original: { name: path.basename(original.path), size: original.size, mtimeMs: original.mtimeMs }, since: Date.now(),
    });
    const temporary = path.join(folder, `.fss-${randomUUID()}.part`);
    const entry = note(temporary, size);
    const handle = await create(fsp, temporary, entry, journal);
    if (!handle) throw new SaveError('failed', 'the temporary name is taken');
    try {
      const expected = await copyInto(handle, from, fsp);
      if ((await hashFile(temporary, fsp)) !== expected) throw new SaveError('failed', 'the copy differs');
      await checkPlace();
      const { size: written, mtimeMs } = await fsp.lstat(temporary);
      const target = await giveName(fsp, temporary, folder, `${base}_${suffix}`, extension, journal, note);
      // The picture is there. Nothing from here on may fail, or it would be saved a second time elsewhere.
      await syncFolder(folder, fsp);
      return { path: target, name: path.basename(target), ext: extension.slice(1), kind: 'image', size: written, mtimeMs };
    } finally {
      // Gone already when it was renamed. The name is random, so it can only be the file created above.
      await fsp.unlink(temporary).then(() => journal.end(entry), (error) => { if (isMissing(error)) journal.end(entry); });
    }
  } catch (error) {
    throw error instanceof SaveError ? error : new SaveError(codeOf(error as NodeJS.ErrnoException), (error as Error).message);
  }
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** Creates a new file, noted in the journal first. @returns null when the name is taken */
async function create(fsp: Fsp, file: string, entry: Leftover, journal: Journal) {
  await journal.begin(entry);
  try {
    return await fsp.open(file, 'wx'); // refuses files and links that exist
  } catch (error) {
    const isTaken = (error as NodeJS.ErrnoException).code === 'EEXIST';
    // After any other error it may exist all the same.
    if (isTaken || await fsp.lstat(file).then(() => false, isMissing)) journal.end(entry);
    if (isTaken) return null;
    throw error;
  }
}

const codeOf = ({ code }: NodeJS.ErrnoException) => {
  if (['EROFS', 'EACCES', 'EPERM'].includes(code!)) return 'readOnly';
  return code === 'ENOSPC' || code === 'EDQUOT' ? 'space' : 'failed';
};

/** The scanned original is still there, and its folder is really inside the source: no symlink on the way. */
async function checkOriginal(fsp: Fsp, root: string, folder: string, original: Original) {
  if ((await fsp.realpath(folder)) !== folder || !isInside(root, folder)) throw new SaveError('outside');
  const st = await fsp.lstat(original.path).catch(() => null);
  if (!st?.isFile() || st.size !== original.size || st.mtimeMs !== original.mtimeMs) throw new SaveError('changed');
  await fsp.access(folder, constants.W_OK);
}

/** @returns SHA-256 of what was read from the finished picture */
async function copyInto(handle: FileHandle, from: string, fsp: Fsp) {
  try {
    const hash = await hashFile(from, fsp, async (chunk) => {
      for (let done = 0; done < chunk.length;) done += (await handle.write(chunk, done, chunk.length - done)).bytesWritten;
    });
    // Cards store times in steps of two seconds. With such a time the file looks the same after it is read from there again.
    const time = Math.floor(Date.now() / 2000) * 2;
    await handle.utimes(time, time);
    await handle.sync();
    return hash;
  } finally {
    await handle.close();
  }
}

/** The first free name of _look, _look_2, _look_3 ... Letter case does not make a name free. */
async function giveName(fsp: Fsp, temporary: string, folder: string, name: string, extension: string, journal: Journal, note: (file: string, maxSize: number) => Leftover) {
  let reservations = 0;
  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    const target = path.join(folder, `${name}${n === 1 ? '' : `_${n}`}${extension}`);
    if (await isTaken(fsp, folder, target)) continue;
    try {
      await fsp.link(temporary, target); // never replaces anything
      return target;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'EEXIST') continue;
      if (!NO_HARD_LINKS.includes(code!)) throw error;
    }
    const outcome = await renameReserved(fsp, temporary, target, note(target, 0), journal);
    if (outcome === 'renamed') return target;
    // Once somebody can have been faster. More often, something is wrong with this disk, and every try can leave a file.
    if (outcome === 'replaced' && ++reservations > 1) throw new SaveError('failed', 'reserved names do not last');
  }
  throw new SaveError('failed', 'no free name');
}

/**
 * For memory cards, which have no hard links. rename() replaces whatever has the name, so an empty file of our own takes the
 * name first: creating it fails when somebody else was faster, and rename() then replaces nothing but this empty file.
 * @returns 'taken': somebody else has the name, 'replaced': the same, but after it was reserved
 * @throws when it cannot be told whose empty file has the name. It stays, and stays noted
 */
async function renameReserved(fsp: Fsp, temporary: string, target: string, entry: Leftover, journal: Journal): Promise<'renamed' | 'taken' | 'replaced'> {
  const handle = await create(fsp, target, entry, journal);
  if (!handle) return 'taken';
  let own: Stats | null = null;
  try {
    own = await handle.stat().finally(() => handle.close());
    const now = await fsp.lstat(target);
    if (!isReserved(now, own)) {
      if (now.isFile() && now.size === 0) throw new SaveError('failed', 'the reserved file is not recognised');
      journal.end(entry);
      return 'replaced';
    }
    await fsp.rename(temporary, target);
    journal.end(entry);
    return 'renamed';
  } catch (error) {
    await release(fsp, target, own, entry, journal);
    throw error;
  }
}

/** Still the empty file that we created? A file with any content is not ours. */
const isReserved = (now: Stats, own: Stats) => now.isFile() && now.size === 0 && now.ino === own.ino && now.dev === own.dev;

async function release(fsp: Fsp, target: string, own: Stats | null, entry: Leftover, journal: Journal) {
  try {
    const now = await fsp.lstat(target);
    if (own && isReserved(now, own)) await fsp.unlink(target);
    else if (now.size === 0) return; // cannot be told apart right now: removeLeftovers() looks again
    journal.end(entry);
  } catch (error) {
    if (isMissing(error)) journal.end(entry);
  }
}

async function isTaken(fsp: Fsp, folder: string, target: string) {
  const name = path.basename(target).toLowerCase();
  return (await fsp.readdir(folder)).some((entry) => entry.toLowerCase() === name);
}

async function syncFolder(folder: string, fsp: Fsp) {
  const handle = await fsp.open(folder, 'r').catch(() => null);
  await handle?.sync().catch(() => {});
  await handle?.close().catch(() => {});
}

/**
 * Removes what an earlier saveBeside() had to leave in this source. Only files from the journal, under the noted path within the
 * source, also when the card has another mount point now, and not larger than noted. The original has to be next to it,
 * unchanged, because another card can hold the same path; only a temporary file under its full old path is known by its random name.
 * What cannot be removed stays noted. What was not found for half a year is forgotten.
 */
async function removeLeftovers(root: string, entries: Leftover[], journal: Pick<Journal, 'end'>, io: Partial<Fsp> = {}) {
  const fsp = { ...fs, ...io };
  const realRoot = await fsp.realpath(root);
  for (const entry of entries) {
    const noted = path.join(entry.root, entry.path);
    let state: Found = 'unknown';
    for (const file of new Set([noted, path.join(realRoot, entry.path)])) {
      if (state === 'unknown' && isInside(realRoot, file)) state = await removeLeftover(fsp, file, entry, file === noted);
    }
    if (state === 'done' || (state === 'unknown' && Date.now() - entry.since > EXPIRES_MS)) journal.end(entry);
  }
}

/** 'done': it is gone, or no longer what was noted. 'unknown': it is not here, or this is another card. */
type Found = 'done' | 'unknown' | 'failed';

async function removeLeftover(fsp: Fsp, file: string, { size, original }: Leftover, isNotedPath: boolean): Promise<Found> {
  const folder = path.dirname(file);
  const unlessMissing = (error: unknown) => { if (isMissing(error)) return null; throw error; };
  try {
    if ((await fsp.realpath(folder).catch(unlessMissing)) !== folder) return 'unknown';
    const now = await fsp.lstat(path.join(folder, original.name)).catch(unlessMissing);
    const isSameCard = Boolean(now?.isFile()) && now!.size === original.size && Math.round(now!.mtimeMs) === Math.round(original.mtimeMs);
    const isTemporary = TEMPORARY_NAME.test(path.basename(file));
    const st = await fsp.lstat(file).catch(unlessMissing);
    const isOurs = isSameCard ? isTemporary || size === 0 : isTemporary && isNotedPath;
    if (st?.isFile() && st.size <= size && isOurs) await fsp.unlink(file);
    else if (!isSameCard) return 'unknown';
    return 'done';
  } catch {
    return 'failed'; // write-protected or pulled out: tried again next time
  }
}

export { saveBeside, removeLeftovers, SaveError, SPARE_BYTES };
