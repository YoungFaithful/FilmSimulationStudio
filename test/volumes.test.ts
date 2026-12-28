import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { listSources, eject, mountedIn, ejectCommand } from '../src/core/volumes.js';
import { linkFolder, tempDir, writeFile } from './helpers/files.js';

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
