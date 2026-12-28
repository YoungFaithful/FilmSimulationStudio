import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { scanSource } from '../../src/core/scan.js';

/** Fresh folder, removed after the test. */
async function tempDir(t: TestContext) {
  // realpath: on macOS the temp folder is reached through a symlink
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'filmsimulationstudio-test-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })); // Windows: files can be busy for a moment
  return dir;
}

const DEFAULT_TIME = new Date(2026, 11, 24, 18, 30, 0);

async function writeFile(file: string, content: string | Uint8Array = path.basename(file), time = DEFAULT_TIME) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  await fs.utimes(file, time, time);
  return file;
}

/** Scans as if the app had recorded every file with the name of a developed version. */
const scanAll = (root: string) => scanSource(root, () => true);

/** All files below `dir` as sorted relative paths. */
async function tree(dir: string) {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
}

/** Link to a folder. A junction on Windows, which needs no special rights there; other systems ignore the type. */
const linkFolder = (target: string, link: string) => fs.symlink(target, link, 'junction');

/** Link to a file. False when Windows does not allow it, which takes administrator rights or developer mode. */
async function linkFile(target: string, link: string) {
  try {
    await fs.symlink(target, link, 'file');
    return true;
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw error;
  }
}

/** For tests that take away the write permission of a folder: the reason to skip them, or false. */
const noFolderPermissions = (process.platform === 'win32' && 'chmod does not protect folders on Windows')
  || (process.getuid?.() === 0 && 'permissions do not apply to root');

/** Runs `fn` as if the computer were in another time zone. */
function inTimeZone<T>(zone: string, fn: () => T) {
  const before = process.env.TZ;
  const zoneBefore = Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = zone;
  try {
    return fn();
  } finally {
    process.env.TZ = before ?? zoneBefore; // on Windows, deleting alone would keep the other zone
    if (before === undefined) delete process.env.TZ;
  }
}

export { inTimeZone, linkFile, linkFolder, noFolderPermissions, scanAll, tempDir, writeFile, tree, DEFAULT_TIME };
