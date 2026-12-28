import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { carryOverStores, OLD_APP_NAME } from '../src/core/legacy.js';
import { createStore } from '../src/core/store.js';
import { tempDir, tree, writeFile } from './helpers/files.js';

async function setup(t: TestContext) {
  const base = await tempDir(t);
  const [oldFolder, userData] = [path.join(base, OLD_APP_NAME), path.join(base, 'FilmSimulationStudio')];
  const old = createStore(oldFolder);
  old.setSettings({ backupDir: '/old/Backup' });
  old.setMarks('/card', [{ key: 'a', mark: { reject: true } }]);
  old.setShifts('/card', [{ key: 'a', minutes: 60 }]);
  old.addCopy({ dest: 'backup', key: 'a', name: 'A.HIF', dst: '/old/Backup/A.HIF', size: 5, mtimeMs: 5, copySize: 5 });
  old.putMeta('a', { iso: 400 });
  await old.flush();
  await writeFile(path.join(oldFolder, 'previews', 'a.jpg'));
  return { oldFolder, userData };
}

test('the stores of version 0.1.0 are carried over once, without caches and without touching the old folder', async (t) => {
  const { oldFolder, userData } = await setup(t);
  const before = await tree(oldFolder);
  await fs.mkdir(path.join(userData, 'Cache'), { recursive: true }); // Electron creates the folder before our code runs
  assert.equal(carryOverStores(userData).length, 5);
  assert.deepEqual(await tree(userData), ['copies.json', 'history.json', 'marks.json', 'settings.json', 'shifts.json']);
  assert.deepEqual(await tree(oldFolder), before);

  const store = createStore(userData);
  assert.deepEqual(store.getSettings(), { backupDir: '/old/Backup' });
  assert.deepEqual([store.getMarks('/card'), store.getShifts('/card')], [{ a: { reject: true } }, { a: 60 }]);
  assert.deepEqual(store.getHistory().backup, { a: ['A.HIF'] });
  assert.equal(store.getCopies().backup!.a['A.HIF'].dst, '/old/Backup/A.HIF');

  store.setSettings({ backupDir: '/new' });
  await store.flush();
  assert.deepEqual(carryOverStores(userData), []);
  assert.deepEqual(createStore(userData).getSettings(), { backupDir: '/new' });
});

test('nothing is carried over into a folder that is in use, or when there is no old folder', async (t) => {
  const { oldFolder, userData } = await setup(t);
  await writeFile(path.join(userData, 'marks.json'), '{}');
  assert.deepEqual(carryOverStores(userData), []);
  assert.deepEqual(await tree(userData), ['marks.json']);

  await fs.rm(oldFolder, { recursive: true });
  await fs.rm(userData, { recursive: true });
  assert.deepEqual(carryOverStores(userData), []);
});

test('a carry-over that fails leaves nothing behind, so that the next start tries again', async (t) => {
  const { oldFolder, userData } = await setup(t);
  await fs.rm(path.join(oldFolder, 'copies.json'));
  await fs.mkdir(path.join(oldFolder, 'copies.json')); // cannot be copied as a file
  assert.throws(() => carryOverStores(userData));
  assert.deepEqual(await tree(userData), []);
  await fs.rmdir(path.join(oldFolder, 'copies.json'));
  assert.equal(carryOverStores(userData).length, 4);
});
