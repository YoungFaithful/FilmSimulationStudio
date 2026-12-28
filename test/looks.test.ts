import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore } from '../src/core/store.js';
import type { Look } from '../src/core/look.mjs';
import type { SavedLook } from '../src/shared/types.js';
import { tempDir } from './helpers/files.js';

test('looks survive a restart, can be renamed and deleted', async (t) => {
  const dir = await tempDir(t);
  const store = createStore(dir);
  const a = store.saveLook('  Harbour\n evening ', { film: 'velvia', highlight: 1 } as unknown as Look);
  assert.equal(a.name, 'Harbour evening');
  assert.equal(store.saveLook('harbour evening', { film: 'astia' }).name, 'harbour evening 2');
  store.renameLook(a.id, 'Harbour evening');
  await store.flush();

  const again = createStore(dir);
  assert.deepEqual(again.getLooks().map((l) => [l.name, l.look]), [['Harbour evening', { film: 'velvia', highlight: '1' }], ['harbour evening 2', { film: 'astia' }]]);
  assert.deepEqual(again.updateLook(a.id, 'HARBOUR EVENING 2', { film: 'eterna' }).name, 'HARBOUR EVENING 2 2', 'no second look of this name');
  assert.throws(() => again.updateLook(a.id, '', { film: 'velvia' }));
  assert.deepEqual(again.getLooks()[0]!.look, { film: 'eterna' }, 'name and values together, or neither');
  again.deleteLook(a.id);
  assert.equal(again.getLooks().length, 1);
  assert.throws(() => again.deleteLook(a.id));
  assert.throws(() => again.renameLook(a.id, 'x'));
});

test('long names stay unique after a restart', async (t) => {
  const dir = await tempDir(t);
  const store = createStore(dir);
  for (let i = 0; i < 2; i++) store.saveLook('x'.repeat(80), {});
  await store.flush();
  const names = createStore(dir).getLooks().map((l) => l.name);
  assert.deepEqual(names, ['x'.repeat(60), `${'x'.repeat(58)} 2`]);
});

test('invalid looks and names are refused', async (t) => {
  const store = createStore(await tempDir(t));
  assert.throws(() => store.saveLook(' ', { film: 'velvia' }));
  assert.throws(() => store.saveLook('A', { film: 'nothing' }));
  assert.throws(() => store.saveLook('A', { quality: 1 } as Look));
  assert.deepEqual(store.getLooks(), []);
  store.saveLook('A', {}).look.film = 'velvia';
  assert.deepEqual(store.getLooks()[0].look, {}, 'callers get copies');
});

test('export and import', async (t) => {
  const one = createStore(await tempDir(t));
  one.saveLook('A', { film: 'velvia' });
  one.saveLook('B', { kelvin: 5000 } as unknown as Look);
  const text = one.exportLooks();
  assert.equal(one.importLooks(text), 0, 'nothing twice');

  const two = createStore(await tempDir(t));
  two.saveLook('A', { film: 'provia' });
  assert.equal(two.importLooks(text), 2);
  assert.deepEqual(two.getLooks().map((l) => l.name), ['A', 'A 2', 'B']);

  const damaged = JSON.stringify({ ...JSON.parse(text), looks: [{ name: 'C', look: {} }, { name: 'D', look: { film: 'x' } }] });
  for (const bad of ['', '{}', '[]', '{"looks":[]}', damaged]) assert.throws(() => two.importLooks(bad), bad);
  assert.equal(two.getLooks().length, 3, 'all or nothing');
});

test('looks that cannot be read survive the next save', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'looks.json');
  const newer = { id: 'n', name: 'Newer', look: { film: 'film-of-2030' } };
  const good = { id: 'g', name: 'Good', look: { film: 'velvia' } };
  await fs.writeFile(file, JSON.stringify({ looks: [newer], unreadable: [good] }));
  const store = createStore(dir);
  assert.deepEqual(store.getLooks().map((l) => l.name), ['Good'], 'picked up as soon as it can be read');
  store.saveLook('Other', {});
  await store.flush();
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual([saved.looks.map((l: SavedLook) => l.name), saved.unreadable], [['Good', 'Other'], [newer]]);
});

test('a look that can be read again gets a free name', async (t) => {
  const dir = await tempDir(t);
  const same = (id: string, name: string, film: string) => ({ id, name, look: { film } });
  await fs.writeFile(path.join(dir, 'looks.json'), JSON.stringify({ looks: [same('a', 'Same', 'velvia')], unreadable: [same('b', 'same', 'astia')] }));
  assert.deepEqual(createStore(dir).getLooks().map((l) => [l.id, l.name]), [['a', 'Same'], ['b', 'same 2']]);
});

test('single damaged entries are left out, a damaged file is kept', async (t) => {
  const dir = await tempDir(t);
  await fs.writeFile(path.join(dir, 'looks.json'), JSON.stringify({ looks: [null, { id: 1, name: 'Good', look: { film: 'velvia' } }, { id: 2, name: 'Bad', look: { film: 'x' } }] }));
  assert.deepEqual(createStore(dir).getLooks().map((l) => l.name), ['Good']);
  await fs.writeFile(path.join(dir, 'looks.json'), '{');
  const store = createStore(dir);
  assert.deepEqual(store.getLooks(), []);
  assert.ok(store.damagedFiles().looks);
});
