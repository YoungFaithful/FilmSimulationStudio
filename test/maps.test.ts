/** Maps, search and names with a stand-in for the helper: nothing here uses the network. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Maps, type MapsDeps } from '../src/main/maps.js';
import { tempDir, tree } from './helpers/files.js';

const HELPER = path.join(__dirname, '../../native/macos/build/filmsimulationstudio-helper');
const options = { skip: process.platform === 'win32' && 'the stand-in is a script' };
const GATE = { latitude: 52.5163, longitude: 13.3777 };
const VIEW = { ...GATE, zoom: 12 };

/** Notes every request in a file and answers it. What it is asked for decides the answer. */
const STAND_IN = `#!${process.execPath}
const fs = require('node:fs');
const log = __filename + '.log';
fs.appendFileSync(log, JSON.stringify({ args: process.argv.slice(2) }) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  fs.appendFileSync(log, line + '\\n');
  const { id, op } = request;
  const answer = (rest) => console.log(JSON.stringify({ id, ok: !rest.error, ...rest }));
  if (op === 'snapshot') {
    if (request.zoom === 19) return; // never answers
    fs.writeFileSync(request.file, 'map');
    answer({});
  } else if (op === 'search') {
    if (request.text === 'crash') process.exit(1);
    if (request.text === 'much') return answer({ error: 'throttled' });
    if (request.text === 'odd') { console.log('no json'); return answer({ places: [{ name: 'A', latitude: 91, longitude: 0 }, { name: 'B', detail: 'C', latitude: 1, longitude: 2, more: 3 }] }); }
    answer({ error: 'notFound' });
  } else if (op === 'name') answer({ name: ['Gate', '', 'Berlin', 5, 'Germany', 'Earth'] });
});
`;

async function setUp(t: TestContext, deps: Partial<MapsDeps> = {}) {
  const dir = await tempDir(t);
  const binary = path.join(dir, 'stand-in');
  await fs.writeFile(binary, STAND_IN, { mode: 0o755 });
  const consent = { isGiven: true };
  const maps = new Maps({ binary, folder: path.join(dir, 'maps'), isAllowed: () => consent.isGiven, locale: 'de-DE', platform: 'darwin', nameGapMs: 0, ...deps });
  t.after(() => maps.stop());
  const requests = async () => (await fs.readFile(`${binary}.log`, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  return { dir, maps, consent, requests };
}

test('without the agreement nothing is asked and no process is started', options, async (t) => {
  const { dir, maps, consent, requests } = await setUp(t);
  consent.isGiven = false;
  assert.deepEqual([await maps.picture('details', VIEW, 264, 150), await maps.search('Berlin'), await maps.name(GATE)], Array(3).fill({ problem: 'off' }));
  assert.deepEqual([await requests(), await tree(path.join(dir, 'maps'))], [[], []]);
});

test('on other systems and without the helper there are no maps', options, async (t) => {
  for (const deps of [{ platform: 'win32' }, { platform: 'linux' }, { binary: '/nowhere/helper' }]) {
    const { maps, requests } = await setUp(t, deps);
    assert.equal(maps.available, false);
    assert.deepEqual([await maps.picture('details', VIEW, 264, 150), await maps.search('Berlin'), await maps.name(GATE)], Array(3).fill({ problem: 'unavailable' }));
    assert.deepEqual(await requests(), []);
  }
});

test('a picture is asked for once; neither its name nor its address says where it is', options, async (t) => {
  const { dir, maps, requests } = await setUp(t);
  const first = await maps.picture('details', VIEW, 264, 150);
  assert.match(first.token!, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await maps.picture('picker', { ...VIEW }, 264, 150), first);
  assert.notEqual((await maps.picture('details', { ...VIEW, zoom: 13 }, 264, 150)).token, first.token);
  assert.equal(await fs.readFile(maps.findPicture(first.token)!, 'utf8'), 'map');
  assert.equal(maps.findPicture('../stand-in'), null);
  const asked = await requests();
  assert.deepEqual([asked[0], asked.length], [{ args: ['--maps'] }, 3]);
  assert.deepEqual(Object.keys(asked[1]).sort(), ['file', 'height', 'id', 'latitude', 'longitude', 'op', 'width', 'zoom']);
  assert.ok((await tree(path.join(dir, 'maps'))).every((name) => !/52|13\.3/.test(name.replace(/[0-9a-f]{8}-.*/, ''))));
});

test('a new picture for the same place in the page cancels the one before', options, async (t) => {
  const { maps, requests } = await setUp(t);
  const slow = maps.picture('picker', { ...VIEW, zoom: 19 }, 640, 340);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok((await maps.picture('picker', VIEW, 640, 340)).token);
  assert.deepEqual(await slow, { problem: 'cancelled' });
  assert.deepEqual((await requests()).filter((r) => r.op === 'cancel').length, 1);
});

test('found places are checked; after "too many" nothing is asked for a while', options, async (t) => {
  const { maps, requests } = await setUp(t);
  assert.deepEqual(await maps.search('odd'), { places: [{ name: 'B', detail: 'C', location: { latitude: 1, longitude: 2 } }] });
  assert.deepEqual(await maps.search('nothing'), { problem: 'notFound' });
  assert.deepEqual(await maps.search('much'), { problem: 'throttled' });
  const count = (await requests()).length;
  assert.deepEqual([await maps.search('odd'), await maps.name(GATE)], [{ problem: 'throttled' }, { problem: 'throttled' }]);
  assert.equal((await requests()).length, count);
});

test('names: asked once for a place, one after the other, and only the newest of those that wait', options, async (t) => {
  const { maps, requests } = await setUp(t, { nameGapMs: 800 });
  assert.deepEqual(await maps.name(GATE), { name: ['Gate', 'Berlin', 'Germany'] });
  assert.deepEqual(await maps.name({ latitude: 52.51631, longitude: 13.37771 }), { name: ['Gate', 'Berlin', 'Germany'] }, 'a few steps away');
  const [skipped, last] = await Promise.all([maps.name({ latitude: 1, longitude: 1 }), maps.name({ latitude: 2, longitude: 2 })]);
  assert.deepEqual([skipped, Boolean(last.name)], [{ problem: 'cancelled' }, true]);
  assert.deepEqual((await requests()).filter((r) => r.op === 'name').map((r) => r.latitude), [52.5163, 2]);
});

test('a helper that keeps dying is given up', options, async (t) => {
  const { maps, requests } = await setUp(t);
  for (let i = 0; i < 3; i++) assert.deepEqual(await maps.search('crash'), { problem: 'failed' });
  assert.deepEqual(await maps.search('odd'), { problem: 'unavailable' });
  assert.equal((await requests()).filter((r) => r.args).length, 3);
});

test('when the user no longer agrees everything from Apple is gone', options, async (t) => {
  const { dir, maps, consent, requests } = await setUp(t);
  const { token } = await maps.picture('details', VIEW, 264, 150);
  await maps.name(GATE);
  const slow = maps.picture('picker', { ...VIEW, zoom: 19 }, 640, 340);
  await new Promise((resolve) => setTimeout(resolve, 20));
  consent.isGiven = false;
  await maps.stop();
  assert.deepEqual([await slow, maps.findPicture(token), await tree(path.join(dir, 'maps'))], [{ problem: 'cancelled' }, null, []]);
  consent.isGiven = true;
  await maps.name(GATE);
  assert.equal((await requests()).filter((r) => r.op === 'name').length, 2, 'asked anew');
});

test('the helper itself: reading, writing and arithmetic, without the network', { skip: !existsSync(HELPER) && 'helper not built' }, () => {
  assert.match(execFileSync(HELPER, ['--selftest'], { encoding: 'utf8', input: '' }), /^\d+ passed, 0 failed\n$/);
});
