// The supervised script, against the simulated camera only: what it refuses before anything starts, and its one write.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from './helpers/files.js';

const ROOT = path.join(__dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/slot-fieldtest.mts');
const options = { skip: !existsSync(path.join(ROOT, 'native/macos/build/filmsimulationstudio-develop')) && 'helper not built' };

async function setUp(t: TestContext) {
  const dir = await tempDir(t);
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8',
      env: { ...process.env, FSS_FAKE_CAMERA: '1', FSS_FAKE_SPEED: '0', FSS_FAKE_FAULT: '', FSS_USERDATA: dir, FSS_FAKE_SLOTS: path.join(dir, 'slots.json'), ...env } });
    return { status, text: stdout + stderr, writes: stdout.split('\n').filter((line) => /SEND .*0x1016 \(0xD1(8D|8E|8F|9|A)/.test(line)) };
  };
  return { dir, run };
}
const args = (field: string, to: string, name = 'SUNDAY WALK') => ['--slot', '2', '--name', name, '--field', field, '--to', to];

test('starts only with one valid field', async (t) => {
  const { dir, run } = await setUp(t);
  for (const wrong of [args('clarity', '9'), args('film', '77'), args('serial', '1'), args('quality', '5'), args('colourSpace', '1'), ['--read', ...args('clarity', '0')], args('name', 'TOO LONG A NAME FOR ANY SLOT'), [...args('clarity', '0'), '--field', 'film'], [...args('clarity', '0'), '--force'],
    args('clarity', '0').slice(2), args('clarity', '0').slice(0, 6), ['--slot', '8', ...args('clarity', '0').slice(2)]]) {
    const { status, text } = run(wrong);
    assert.equal(status, 2, text);
    assert.match(text, /NOT STARTED/);
  }
  assert.deepEqual(readdirSync(dir), [], 'nothing was begun');
});

test('--read shows all seven and writes nothing but the pointer', options, async (t) => {
  const { dir, run } = await setUp(t);
  const { status, text, writes } = run(['--read']);
  assert.deepEqual([status, writes.length, text.match(/SEND/g)!.length], [0, 0, 187], text);
  assert.match(text, /"HARBOUR" .*"SUNDAY WALK"/);
  assert.match(text, /OK: seven slots read, nothing written/);
  assert.deepEqual(readdirSync(path.join(dir, 'settings')), []);
});

test('a real camera needs --i-am-supervised', async (t) => {
  const { run } = await setUp(t);
  for (const wanted of [['--read'], args('clarity', '0')]) assert.match(run(wanted, { FSS_FAKE_CAMERA: '' }).text, /NOT STARTED: a real camera needs --i-am-supervised/);
});

test('writes the one field, although it is not proven yet, and prints every command', options, async (t) => {
  const { run } = await setUp(t);
  const { status, text, writes } = run(args('clarity', '-1'));
  assert.equal(status, 0, text);
  assert.equal(writes.length, 1);
  assert.match(text, /OK: written and read back: clarity\./);
  assert.match(run(args('clarity', '-1')).text, /NOT WRITTEN: clarity already is -1/, 'the simulated camera kept it');
});

test('another name in the camera, or a refusal: says so and writes nothing more', options, async (t) => {
  const { run } = await setUp(t);
  const other = run(args('clarity', '-1', 'SUNDAY'));
  assert.deepEqual([other.status, other.writes.length], [1, 0]);
  const refused = run(args('film', '1'), { FSS_FAKE_FAULT: 'refuse:D192' });
  assert.deepEqual([refused.status, refused.writes.length], [1, 1]);
  assert.match(refused.text, /Refused by the camera: film/);
});
