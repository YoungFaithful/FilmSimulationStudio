'use strict';
// The whole way from a request to a finished file, with the helper's simulated camera. FSS_FAKE_CAMERA is set for every
// process that is started here, so no test can reach a real camera.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { Develop, saveCopy } = require('../src/main/develop');
const { tempDir } = require('./helpers/files');

const BINARY = path.join(__dirname, '../native/macos/build/filmsimulationstudio-develop');
const options = { skip: !existsSync(BINARY) && 'helper not built' };

async function setUp(t, { fault = '', seeds = [0, 1, 2] } = {}) {
  Object.assign(process.env, { FSS_FAKE_CAMERA: '1', FSS_FAKE_SPEED: '0', FSS_FAKE_FAULT: fault });
  const dir = await tempDir(t);
  const root = path.join(dir, 'source');
  await fs.mkdir(root);
  const photos = seeds.map((seed) => {
    const file = path.join(root, `DSCF000${seed}.RAF`);
    execFileSync(BINARY, ['--sample-raf', file, String(seed)]);
    return { key: `k${seed}`, name: `DSCF000${seed}`, shiftMin: 0, raw: { path: file } };
  });
  const events = [];
  const settings = { developDir: path.join(dir, 'out') };
  const develop = new Develop({
    binary: BINARY, folder: path.join(dir, 'temp'), logFile: path.join(dir, 'log'), send: (name, payload) => events.push([name, payload]),
    findPhoto: (id) => photos[id], getSource: () => ({ number: 1, root, card: null }), getSettings: () => settings, metaReader: {}, unavailable: null,
  });
  await develop.prepare();
  t.after(() => develop.dispose());
  return { develop, dir, root, events, settings, states: () => events.filter(([n]) => n === 'develop').map(([, p]) => p.state) };
}

test('open, preview, detail; the same look again needs no camera', options, async (t) => {
  const { develop, states } = await setUp(t);
  const { asShot, model, firmware } = await develop.open(0);
  assert.deepEqual([model, firmware, asShot.look.film, asShot.range], ['X-T5', '4.31', 'provia', 400]);
  const preview = await develop.render(0, 'preview', { film: 'velvia' });
  assert.deepEqual([preview.width, preview.height, preview.warnings], [3888, 2592, []]);
  const detail = await develop.render(0, 'detail', { film: 'velvia' });
  assert.deepEqual([detail.width, detail.height], [7728, 5152]);
  assert.ok(existsSync(develop.findPicture(preview.token)));
  assert.equal(develop.findPicture('nonsense'), null);
  assert.equal((await develop.render(0, 'preview', { film: 'velvia' })).token, preview.token);
  await develop.close();
  assert.deepEqual(states(), ['searching', 'uploading', 'ready', 'idle', 'idle']);
});

test('a style on several photos becomes one file each, adapted where necessary', options, async (t) => {
  const { develop, root, settings, events } = await setUp(t);
  const before = await fs.readdir(root);
  const style = { film: 'reala-ace', 'dynamic-range': '400', clarity: '0' };
  const result = await develop.export([0, 1, 2], style, { format: 'heif' });
  assert.deepEqual([result.failed, result.cancelled, result.done.length], [[], false, 3]);
  assert.deepEqual((await fs.readdir(settings.developDir)).sort(), ['DSCF0000.HIF', 'DSCF0001.HIF', 'DSCF0002.HIF']);
  assert.deepEqual(result.done.map((d) => d.notes.map((n) => n.to)), [[], ['200'], ['100']]);
  const seen = events.filter(([n]) => n === 'developProgress').map(([, p]) => p.id);
  assert.deepEqual([result.done.map((d) => d.id), [...new Set(seen)]], [[0, 1, 2], [0, 1, 2]], 'the ids the page knows');
  const again = await develop.export([1], { clarity: '2' }, { format: 'jpeg' });
  assert.equal(path.basename(again.done[0].file), 'DSCF0001.JPG');
  assert.equal(path.basename((await develop.export([1], {}, { format: 'jpeg' })).done[0].file), 'DSCF0001 (2).JPG');
  assert.deepEqual(await fs.readdir(root), before, 'nothing is written to the source');
  assert.equal(events.filter(([n, p]) => n === 'developProgress' && p.state === 'done').length, 5);
});

test('clarity and HEIF exclude each other, for this photo only', options, async (t) => {
  const { develop } = await setUp(t);
  const result = await develop.export([0], { clarity: '2' }, { format: 'heif' });
  assert.equal(result.failed[0].id, 0);
  assert.deepEqual(result.failed[0].error, { code: 'refused', reason: 'heif:clarity', powerCycle: false });
  assert.equal((await develop.export([0], {}, { format: 'heif' })).done.length, 1);
});

test('on a full disk nothing is sent, and it can be tried again', options, async (t) => {
  const { develop } = await setUp(t);
  develop.statfs = async () => ({ bavail: 100, bsize: 4096 });
  assert.deepEqual((await develop.render(0, 'preview', {})).error, { code: 'space', reason: 'not enough free space', powerCycle: false });
  assert.equal((await develop.export([0, 1], {}, { format: 'jpeg' })).failed[0].error.code, 'space');
  develop.statfs = null;
  assert.equal((await develop.render(0, 'preview', {})).width, 3888);
});

test('results never go to the source', options, async (t) => {
  const { develop, root, settings, dir } = await setUp(t);
  settings.developDir = path.join(root, 'sub');
  assert.equal((await develop.export([0], {}, { format: 'jpeg' })).error.code, 'folder');
  await fs.symlink(root, path.join(dir, 'link'));
  settings.developDir = path.join(dir, 'link');
  assert.equal((await develop.export([0], {}, { format: 'jpeg' })).error.code, 'folder');
});

test('a failure in the middle of a batch: earlier files stay, nothing more is sent', options, async (t) => {
  const { develop, states } = await setUp(t, { fault: 'render2' });
  await develop.render(0, 'preview', {});
  const result = await develop.export([0, 1, 2], {}, { format: 'jpeg' });
  assert.equal(result.done.length, 0);
  assert.ok(result.failed.length === 3 && result.failed.every((f) => f.error.powerCycle && f.error.code === 'camera'));
  assert.equal((await develop.open(0)).error.powerCycle, true);
  assert.equal(states().at(-1), 'halted');
  process.env.FSS_FAKE_FAULT = '';
  develop.reset();
  assert.equal((await develop.open(0)).model, 'X-T5');
});

test('problems before the upload can be solved and tried again', options, async (t) => {
  const { develop } = await setUp(t, { fault: 'apps' });
  assert.deepEqual((await develop.open(0)).error, { code: 'apps', reason: 'preview,photos', powerCycle: false });
  process.env.FSS_FAKE_FAULT = '';
  assert.equal((await develop.open(0)).model, 'X-T5');
});

test('without camera access no process is started', async (t) => {
  const { develop } = await setUp(t, { seeds: [] });
  Object.assign(develop, { unavailable: 'platform', binary: '/nonexistent', findPhoto: () => ({ key: 'k', name: 'n', raw: { path: '/x' } }) });
  assert.equal((await develop.open(0)).error.code, 'platform');
});

test('an existing file is never replaced', async (t) => {
  const dir = await tempDir(t);
  const from = path.join(dir, 'from');
  await fs.writeFile(from, 'new');
  await fs.writeFile(path.join(dir, 'A.JPG'), 'old');
  assert.equal(await saveCopy(from, dir, 'A', '.JPG'), path.join(dir, 'A (2).JPG'));
  assert.equal(await fs.readFile(path.join(dir, 'A.JPG'), 'utf8'), 'old');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['A (2).JPG', 'A.JPG', 'from']);
});
