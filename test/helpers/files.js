'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

/** Fresh folder, removed after the test. */
async function tempDir(t) {
  // realpath: on macOS the temp folder is reached through a symlink
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'fototresor-test-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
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

/** Runs `fn` as if the computer were in another time zone. */
function inTimeZone(zone, fn) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

module.exports = { inTimeZone, tempDir, writeFile, tree, DEFAULT_TIME };
