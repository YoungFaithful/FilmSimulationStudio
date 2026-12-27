'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

/** Fresh folder, removed after the test. */
async function tempDir(t) {
  // realpath: on macOS the temp folder is reached through a symlink
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'filmsimulationstudio-test-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })); // Windows: files can be busy for a moment
  return dir;
}

const DEFAULT_TIME = new Date(2026, 11, 24, 18, 30, 0);

async function writeFile(file, content = path.basename(file), time = DEFAULT_TIME) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  await fs.utimes(file, time, time);
  return file;
}

/** All files below `dir` as sorted relative paths. */
async function tree(dir) {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
}

/** Link to a folder. A junction on Windows, which needs no special rights there; other systems ignore the type. */
const linkFolder = (target, link) => fs.symlink(target, link, 'junction');

/** Link to a file. False when Windows does not allow it, which takes administrator rights or developer mode. */
async function linkFile(target, link) {
  try {
    await fs.symlink(target, link, 'file');
    return true;
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return false;
    throw error;
  }
}

/** For tests that take away the write permission of a folder: the reason to skip them, or false. */
const noFolderPermissions = (process.platform === 'win32' && 'chmod does not protect folders on Windows')
  || (process.getuid?.() === 0 && 'permissions do not apply to root');

/** Runs `fn` as if the computer were in another time zone. */
function inTimeZone(zone, fn) {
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

module.exports = { inTimeZone, linkFile, linkFolder, noFolderPermissions, tempDir, writeFile, tree, DEFAULT_TIME };
