import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readSettings, type SettingsDefaults } from '../src/core/settings.js';
import { createStore } from '../src/core/store.js';
import type { Settings } from '../src/shared/types.js';
import { tempDir, writeFile } from './helpers/files.js';

const DEFAULTS = { backupDir: '/b', uploadDir: '/u', developFormat: 'heif', developPlace: 'folder' } as unknown as SettingsDefaults;

test('settings of version 0.2.0 with the folder for X RAW Studio still load, and the folder is not touched', async (t) => {
  const dir = await tempDir(t);
  const editDir = path.join(dir, 'To develop');
  await writeFile(path.join(editDir, 'DSCF0001.RAF'), 'raw');
  await writeFile(path.join(dir, 'data/settings.json'), JSON.stringify({ editDir, backupDir: '/mine', finishOptions: { backup: false, edit: true } }));
  const store = createStore(path.join(dir, 'data'));
  const settings = readSettings(store.getSettings(), DEFAULTS);
  assert.deepEqual(settings, { ...DEFAULTS, backupDir: '/mine', finishOptions: { backup: false }, flow: null, dragOriginals: false, dragWithoutLocation: false });
  store.setSettings({ developFormat: 'jpeg' });
  await store.flush();
  assert.deepEqual(store.damagedFiles(), {});
  assert.equal(await fs.readFile(path.join(editDir, 'DSCF0001.RAF'), 'utf8'), 'raw');
});

test('the question about the steps counts as open until there is an answer', () => {
  const flowOf = (flow: unknown) => readSettings({ flow } as Partial<Settings>, DEFAULTS).flow;
  for (const none of [undefined, null, 'all', [], {}, { cull: 'yes' }]) assert.equal(flowOf(none), null);
  assert.deepEqual(flowOf({ cull: true, develop: false, share: true, backup: false }), { cull: true, develop: false, share: true, backup: false });
  assert.deepEqual(flowOf({ develop: false, other: true }), { cull: true, develop: false, share: true, backup: true }, 'a step that is missing is shown');
});

test('an unknown place for developed pictures means the folder on the computer', () => {
  assert.equal(readSettings({ developPlace: 'original' }, DEFAULTS).developPlace, 'original');
  assert.equal(readSettings({ developPlace: 'card' } as unknown as Partial<Settings>, DEFAULTS).developPlace, 'folder');
  assert.equal(readSettings({ finishOptions: 'x' } as unknown as Partial<Settings>, DEFAULTS).finishOptions, undefined);
});

test('the originals are dragged only after a clear yes', () => {
  for (const [stored, expected] of [[undefined, false], [true, true], ['yes', false], [1, false], [false, false]]) {
    assert.equal(readSettings({ dragOriginals: stored } as unknown as Parameters<typeof readSettings>[0], {} as Parameters<typeof readSettings>[1]).dragOriginals, expected);
  }
});

test('what the photo lab and the hints remember survives, a damaged list is dropped', () => {
  const read = (stored: unknown) => readSettings(stored as Partial<Settings>, DEFAULTS);
  const kept = read({ labGroups: ['gLight'], seenHints: ['select', 'batch'] });
  assert.deepEqual([kept.labGroups, kept.seenHints], [['gLight'], ['select', 'batch']]);
  assert.deepEqual(read({ labGroups: [] }).labGroups, [], 'all closed is an answer too');
  const damaged = read({ labGroups: ['gLight', 'gElse'], seenHints: 'select' });
  assert.ok(!('labGroups' in damaged) && !('seenHints' in damaged));
});

test('nothing is sent before the user was asked, and originals cannot be dragged without their location', () => {
  assert.equal('openStreetMap' in readSettings({}, DEFAULTS), false);
  assert.equal('openStreetMap' in readSettings({ openStreetMap: 'yes' as never }, DEFAULTS), false);
  assert.equal(readSettings({ openStreetMap: false }, DEFAULTS).openStreetMap, false);
  assert.equal(readSettings({ dragWithoutLocation: true }, DEFAULTS).dragWithoutLocation, true);
  assert.equal(readSettings({ dragWithoutLocation: true, dragOriginals: true }, DEFAULTS).dragWithoutLocation, false);
});
