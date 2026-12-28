'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readSettings } = require('../src/core/settings');
const { createStore } = require('../src/core/store');
const { tempDir, writeFile } = require('./helpers/files');

const DEFAULTS = { backupDir: '/b', uploadDir: '/u', developFormat: 'heif', developPlace: 'folder' };

test('settings of version 0.2.0 with the folder for X RAW Studio still load, and the folder is not touched', async (t) => {
  const dir = await tempDir(t);
  const editDir = path.join(dir, 'To develop');
  await writeFile(path.join(editDir, 'DSCF0001.RAF'), 'raw');
  await writeFile(path.join(dir, 'data/settings.json'), JSON.stringify({ editDir, backupDir: '/mine', finishOptions: { backup: false, edit: true } }));
  const store = createStore(path.join(dir, 'data'));
  const settings = readSettings(store.getSettings(), DEFAULTS);
  assert.deepEqual(settings, { ...DEFAULTS, backupDir: '/mine', finishOptions: { backup: false }, flow: null });
  store.setSettings({ developFormat: 'jpeg' });
  await store.flush();
  assert.deepEqual(store.damagedFiles(), {});
  assert.equal(await fs.readFile(path.join(editDir, 'DSCF0001.RAF'), 'utf8'), 'raw');
});

test('the question about the steps counts as open until there is an answer', () => {
  const flowOf = (flow) => readSettings({ flow }, DEFAULTS).flow;
  for (const none of [undefined, null, 'all', [], {}, { cull: 'yes' }]) assert.equal(flowOf(none), null);
  assert.deepEqual(flowOf({ cull: true, develop: false, share: true, backup: false }), { cull: true, develop: false, share: true, backup: false });
  assert.deepEqual(flowOf({ develop: false, other: true }), { cull: true, develop: false, share: true, backup: true }, 'a step that is missing is shown');
});

test('an unknown place for developed pictures means the folder on the computer', () => {
  assert.equal(readSettings({ developPlace: 'original' }, DEFAULTS).developPlace, 'original');
  assert.equal(readSettings({ developPlace: 'card' }, DEFAULTS).developPlace, 'folder');
  assert.equal(readSettings({ finishOptions: 'x' }, DEFAULTS).finishOptions, undefined);
});
