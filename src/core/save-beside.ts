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
  path: string;
  /** It is never larger than this. 0: the empty file that reserves the final name. */
  size: number;
  original: Original;
}
export interface Journal {
  /** Before the file is created. Nothing is created when this rejects. */
  begin(entry: Leftover): Promise<void>;
  /** The file is gone, or has become the finished picture. */
  end(path: string): void;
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

    const temporary = path.join(folder, `.fss-${randomUUID()}.part`);
    const handle = await create(fsp, { path: temporary, size, original }, journal);
    if (!handle) throw new SaveError('failed', 'the temporary name is taken');
    try {
      const expected = await copyInto(handle, from, fsp);
      if ((await hashFile(temporary, fsp)) !== expected) throw new SaveError('failed', 'the copy differs');
      await checkPlace();
      const { size: written, mtimeMs } = await fsp.lstat(temporary);
      const target = await giveName(fsp, { path: temporary, size, original }, folder, `${base}_${suffix}`, extension, journal);
      // The picture is there. Nothing from here on may fail, or it would be saved a second time elsewhere.
      await syncFolder(folder, fsp);
      return { path: target, name: path.basename(target), ext: extension.slice(1), kind: 'image', size: written, mtimeMs };
    } finally {
      // Gone already when it was renamed. The name is random, so it can only be the file created above.
      await fsp.unlink(temporary).then(() => journal.end(temporary), (error) => { if (isMissing(error)) journal.end(temporary); });
    }
  } catch (error) {
    throw error instanceof SaveError ? error : new SaveError(codeOf(error as NodeJS.ErrnoException), (error as Error).message);
  }
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** Creates a new file, noted in the journal first. @returns null when the name is taken */
async function create(fsp: Fsp, entry: Leftover, journal: Journal) {
  await journal.begin(entry);
  try {
    return await fsp.open(entry.path, 'wx'); // refuses files and links that exist
  } catch (error) {
    const isTaken = (error as NodeJS.ErrnoException).code === 'EEXIST';
    // After any other error it may exist all the same.
    if (isTaken || await fsp.lstat(entry.path).then(() => false, isMissing)) journal.end(entry.path);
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
async function giveName(fsp: Fsp, temporary: Leftover, folder: string, name: string, extension: string, journal: Journal) {
  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    const target = path.join(folder, `${name}${n === 1 ? '' : `_${n}`}${extension}`);
    if (await isTaken(fsp, folder, target)) continue;
    try {
      await fsp.link(temporary.path, target); // never replaces anything
      return target;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'EEXIST') continue;
      if (!NO_HARD_LINKS.includes(code!)) throw error;
    }
    if (await renameReserved(fsp, temporary, target, journal)) return target;
  }
  throw new SaveError('failed', 'no free name');
}

/**
 * For memory cards, which have no hard links. rename() replaces whatever has the name, so an empty file of our own takes the
 * name first: creating it fails when somebody else was faster, and rename() then replaces nothing but this empty file.
 * @returns false when the name belongs to somebody else
 */
async function renameReserved(fsp: Fsp, { path: temporary, original }: Leftover, target: string, journal: Journal) {
  const handle = await create(fsp, { path: target, size: 0, original }, journal);
  if (!handle) return false;
  let own: Stats | null = null;
  try {
    own = await handle.stat().finally(() => handle.close());
    if (!isReserved(await fsp.lstat(target), own)) {
      journal.end(target);
      return false;
    }
    await fsp.rename(temporary, target);
    journal.end(target);
    return true;
  } catch (error) {
    await release(fsp, target, own, journal);
    throw error;
  }
}

/** Still the empty file that we created? A file with any content is not ours. */
const isReserved = (now: Stats, own: Stats) => now.isFile() && now.size === 0 && now.ino === own.ino && now.dev === own.dev;

async function release(fsp: Fsp, target: string, own: Stats | null, journal: Journal) {
  try {
    const now = await fsp.lstat(target);
    if (own && isReserved(now, own)) await fsp.unlink(target);
    else if (now.size === 0) return; // cannot be told apart right now: removeLeftovers() looks again
    journal.end(target);
  } catch (error) {
    if (isMissing(error)) journal.end(target);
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
 * Removes what an earlier saveBeside() had to leave in this source. Only files from the journal, under exactly the noted path,
 * not larger than noted: temporary files by their random name, and an empty file with a final name only while the
 * original it belongs to is still next to it, because another card can hold the same path. What cannot be removed stays noted.
 */
async function removeLeftovers(root: string, entries: Leftover[], journal: Pick<Journal, 'end'>, io: Partial<Fsp> = {}) {
  const fsp = { ...fs, ...io };
  const realRoot = await fsp.realpath(root);
  for (const { path: file, size, original } of entries) {
    const folder = path.dirname(file);
    if (!isInside(realRoot, file) || folder !== path.dirname(original.path)) continue;
    try {
      if ((await fsp.realpath(folder)) !== folder) continue;
      const isSameCard = await fsp.lstat(original.path).then((st) => st.size === original.size && st.mtimeMs === original.mtimeMs, () => false);
      const st = await fsp.lstat(file).catch((error) => { if (isMissing(error)) return null; throw error; });
      const isOurs = TEMPORARY_NAME.test(path.basename(file)) || (size === 0 && isSameCard);
      if (st?.isFile() && st.size <= size && isOurs) await fsp.unlink(file);
      else if (!isSameCard) continue;
      journal.end(file);
    } catch { /* write-protected or pulled out: tried again next time */ }
  }
}

export { saveBeside, removeLeftovers, SaveError, SPARE_BYTES };
