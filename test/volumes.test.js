'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { listSources, eject, mountedIn, ejectCommand } = require('../src/core/volumes');
const { linkFolder, tempDir, writeFile } = require('./helpers/files');

test('recognises cards by their DCIM folder', async (t) => {
  const dir = await tempDir(t);
  await fs.mkdir(path.join(dir, 'X-T5/DCIM'), { recursive: true });
  await fs.mkdir(path.join(dir, 'Backup'));
  await writeFile(path.join(dir, 'Fake/DCIM'), 'a file, not a folder');
  await linkFolder('/', path.join(dir, 'Macintosh HD'));
  const found = Object.fromEntries((await mountedIn([dir, path.join(dir, 'missing')])).map((s) => [s.name, s.isCard]));
  assert.deepEqual(found, { 'X-T5': true, Backup: false, Fake: false });
});

test('listSources returns a list on every system', async () => {
  assert.ok(Array.isArray(await listSources()));
});

test('eject passes the path as one argument and refuses anything that is not a drive', async (t) => {
  assert.deepEqual(ejectCommand('/Volumes/a b; rm', 'darwin'), ['diskutil', ['eject', '/Volumes/a b; rm']]);
  assert.throws(() => ejectCommand("E:'); evil", 'win32'));
  await assert.rejects(eject(await tempDir(t)), /Not a mounted drive/);
});
