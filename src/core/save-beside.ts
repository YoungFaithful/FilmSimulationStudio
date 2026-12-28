/**
 * Puts a developed picture next to its original, which may be on the memory card. The only code that writes to a source.
 *
 * It creates one new file and changes nothing else: every file it opens for writing is created by the same call ('wx'),
 * the final name is given only while nobody has it, and only its own temporary file is ever removed.
 */
import { randomUUID } from 'node:crypto';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { constants } from 'node:fs';
import type { SaveErrorCode } from '../shared/types.js';
import { hashFile, isInside, type Fsp } from './plan.js';
import type { PhotoFile } from './scan.js';
import { isCameraName } from './versions.js';

const SPARE_BYTES = 50e6; // left free besides the picture itself
const MAX_ATTEMPTS = 999;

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
  /** Replaces functions of node:fs/promises, for tests. */
  io?: Partial<Fsp>;
}
type Original = Pick<PhotoFile, 'path' | 'size' | 'mtimeMs'>;

/** @throws {SaveError} nothing was left behind, and the picture can be saved elsewhere */
async function saveBeside({ from, root, original, suffix, extension, io = {} }: SaveJob): Promise<PhotoFile> {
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
    const handle = await fsp.open(temporary, 'wx'); // refuses files and links that exist
    try {
      const expected = await copyInto(handle, from, fsp);
      if ((await hashFile(temporary, fsp)) !== expected) throw new SaveError('failed', 'the copy differs');
      await checkPlace();
      const target = await giveName(fsp, temporary, folder, `${base}_${suffix}`, extension);
      await syncFolder(folder, fsp);
      const st = await fsp.lstat(target);
      return { path: target, name: path.basename(target), ext: extension.slice(1), kind: 'image', size: st.size, mtimeMs: st.mtimeMs };
    } finally {
      // Gone already when it was renamed. The name is random, so it can only be the file created above.
      await fsp.unlink(temporary).catch(() => {});
    }
  } catch (error) {
    throw error instanceof SaveError ? error : new SaveError(codeOf(error as NodeJS.ErrnoException), (error as Error).message);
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
async function giveName(fsp: Fsp, temporary: string, folder: string, name: string, extension: string) {
  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    const target = path.join(folder, `${name}${n === 1 ? '' : `_${n}`}${extension}`);
    if (await isTaken(fsp, folder, target)) continue;
    try {
      await fsp.link(temporary, target); // never replaces anything
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
    }
    // Memory cards have no hard links. rename() would replace a file, so the name is checked again right before.
    if (await isTaken(fsp, folder, target)) continue;
    await fsp.rename(temporary, target);
    return target;
  }
  throw new SaveError('failed', 'no free name');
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

export { saveBeside, SaveError, SPARE_BYTES };
