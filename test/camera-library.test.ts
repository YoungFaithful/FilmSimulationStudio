import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCameraLibrary, type CameraLibraryData } from '../src/core/camera-library.js';
import { SLOT_FIELDS } from '../src/core/slots.mjs';
import { jsonFile } from '../src/core/store.js';
import type { CameraSlot, SlotValues } from '../src/shared/types.js';
import { tempDir } from './helpers/files.js';

const values = Object.fromEntries(SLOT_FIELDS.map((f) => [f, 1])) as SlotValues;
const slots: CameraSlot[] = Array.from({ length: 7 }, (_, i) => ({ slot: i + 1, name: `S${i + 1}`, values }));
const origin = { model: 'X-T5', firmware: '4.31' };
const open = (dir: string) => createCameraLibrary(jsonFile<CameraLibraryData>(path.join(dir, 'camera-library.json'), () => {}));

test('looks: create, change, delete, undo; everything is there after a restart', async (t) => {
  const dir = await tempDir(t);
  const library = open(dir);
  const a = library.createLook('Harbour', { film: 'velvia' });
  assert.equal(library.createLook(' harbour ', {}).name, 'harbour 2', 'nothing is replaced');
  library.updateLook(a.id, { name: 'Pier', look: { film: 'acros' } });
  library.updateLook(a.id, { name: 'pier' });
  assert.throws(() => library.updateLook(a.id, { look: { film: 'nonsense' } }), TypeError);
  assert.throws(() => library.createLook(' ', {}), TypeError);
  library.remove('looks', a.id);
  assert.deepEqual(library.get().looks.map((l) => l.name), ['harbour 2']);
  library.restore(a.id);
  assert.throws(() => library.restore(a.id));
  await library.flush();
  assert.deepEqual(open(dir).get().looks.map((l) => [l.name, l.look]), [['pier', { film: 'acros' }], ['harbour 2', {}]]);
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'camera-library.json'), 'utf8')).version, 1);
});

test('a backup goes into a file and back, without anything that is not known', async (t) => {
  const library = open(await tempDir(t));
  const backup = library.addBackup('Before Rome', { ...origin, slots, serial: '12345678' } as typeof origin & { slots: CameraSlot[] });
  assert.ok(!JSON.stringify(library.get()).includes('12345678'));
  const { name, text } = library.exportBackup(backup.id);
  assert.equal(name, 'Before Rome');
  const again = library.importBackup(text);
  assert.deepEqual([again.name, again.slots, again.created, again.firmware], ['Before Rome 2', slots, backup.created, '4.31']);
  library.renameBackup(again.id, 'Rome');
  library.remove('backups', backup.id);
  library.restore(backup.id);
  assert.deepEqual(library.get().backups.map((b) => b.name), ['Before Rome', 'Rome']);
  const sneaky = JSON.parse(text);
  sneaky.model = 'X-T5 serial number 12345678901234567890';
  sneaky.slots[0].serial = 'x';
  const imported = library.importBackup(JSON.stringify(sneaky));
  assert.deepEqual([imported.model, Object.keys(imported.slots[0]).sort()], ['', ['name', 'slot', 'values']]);
  for (const bad of ['null', '{}', '[]', JSON.stringify({ ...sneaky, slots: sneaky.slots.slice(1) }), JSON.stringify({ ...sneaky, version: 2 }), JSON.stringify({ ...sneaky, format: 'x' })]) assert.throws(() => library.importBackup(bad));
  assert.equal(library.get().backups.length, 3);
});

test('of each slot the newest five snapshots are kept, newest first', async (t) => {
  const library = open(await tempDir(t));
  for (let i = 0; i < 70; i++) library.addSnapshot({ ...slots[i % 7], name: `N${i}` }, origin);
  const { snapshots } = library.get();
  assert.deepEqual([snapshots.length, snapshots[0].name, snapshots.at(-1)!.name], [35, 'N69', 'N35']);
  for (let i = 0; i < 9; i++) library.addSnapshot({ ...slots[0], name: `M${i}` }, origin);
  assert.deepEqual(library.get().snapshots.filter((s) => s.slot === 1).map((s) => s.name), ['M8', 'M7', 'M6', 'M5', 'M4']);
  assert.equal(library.get().snapshots.length, 35, 'the other slots keep theirs');
});

test('a damaged entry is set aside, a newer file is left alone', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'camera-library.json');
  await fs.writeFile(file, JSON.stringify({ version: 1, looks: [{ id: 'a', name: 'A', look: { film: 'x' } }, { id: 'b', name: 'B', look: {} }], backups: 'no', snapshots: [{ id: 'c', slot: 9 }] }));
  const library = open(dir);
  assert.deepEqual([library.get().looks.map((l) => l.name), library.get().snapshots], [['B'], []]);
  library.createLook('C', {});
  await library.flush();
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).unreadable.length, 2);
  const newer = JSON.stringify({ version: 2, looks: [], future: true });
  await fs.writeFile(file, newer);
  const locked = open(dir);
  assert.equal(locked.get().isLocked, true);
  assert.throws(() => locked.createLook('D', {}));
  assert.throws(() => locked.addBackup('D', { ...origin, slots }));
  await locked.flush();
  assert.equal(await fs.readFile(file, 'utf8'), newer);
});
