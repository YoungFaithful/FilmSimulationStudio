// The way from the page's request to the simulated camera's custom settings. FSS_FAKE_CAMERA is set for every process that is
// started here, so no test can reach a real camera.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCameraLibrary, type CameraLibraryData } from '../src/core/camera-library.js';
import { jsonFile } from '../src/core/store.js';
import { CameraLooks } from '../src/main/camera-looks.js';
import { Develop, type DevelopDeps } from '../src/main/develop.js';
import type { Photo } from '../src/core/scan.js';
import type { Send } from '../src/shared/ipc.js';
import type { CameraBackup, CameraHalt, CameraProgress, CameraRead, CameraWriteError, CameraWriteRequest, CameraWritten, OpenedPhoto, SlotContent } from '../src/shared/types.js';
import { tempDir } from './helpers/files.js';

const ROOT = path.join(__dirname, '../..');
const BINARY = path.join(ROOT, 'native/macos/build/filmsimulationstudio-develop');
const options = { skip: !existsSync(BINARY) && 'helper not built' };

/** The tests read answers without asking first whether they are errors: a wrong one fails the assertion. */
type Read<T> = T & { error: CameraWriteError };
type Tested = Omit<CameraLooks, 'read' | 'write' | 'backup'> & {
  read: () => Promise<Read<CameraRead>>;
  write: (request: CameraWriteRequest) => Promise<Read<CameraWritten>>;
  backup: (name: string) => Promise<Read<CameraRead & { backup: CameraBackup }>>;
};

async function setUp(t: TestContext, { fault = '', allowUnproven = false, halt = null as CameraHalt | null } = {}) {
  const dir = await tempDir(t);
  Object.assign(process.env, { FSS_FAKE_CAMERA: '1', FSS_FAKE_SPEED: '0', FSS_FAKE_FAULT: fault, FSS_FAKE_SLOTS: path.join(dir, 'slots.json') });
  const raf = path.join(dir, 'DSCF0001.RAF');
  execFileSync(BINARY, ['--sample-raf', raf, '1']);
  const events: Parameters<Send>[] = [];
  const send: Send = (...message) => { events.push(message); };
  const halts: (CameraHalt | null)[] = [];
  const log: string[] = [];
  const develop = new Develop({
    binary: BINARY, folder: path.join(dir, 'temp'), logFile: path.join(dir, 'log'), send, findPhoto: () => ({ key: 'k', name: 'DSCF0001', shiftMin: 0, raw: { path: raf } }) as Photo,
    getSource: () => ({ number: 1, root: path.join(dir, 'source'), card: null }), getSettings: () => ({ developDir: path.join(dir, 'out'), developPlace: 'folder' }), metaReader: {} as DevelopDeps['metaReader'], unavailable: null,
    loadHalt: () => halt, saveHalt: (value) => { halts.push(value); }, claimCamera: () => camera.release(),
  });
  await develop.prepare();
  const library = createCameraLibrary(jsonFile<CameraLibraryData>(path.join(dir, 'camera-library.json'), () => {}));
  const camera = new CameraLooks({ binary: BINARY, logFile: path.join(dir, 'camera.log'), folder: path.join(dir, 'settings'), library, develop, send, allowUnproven, onLog: (line) => { log.push(line); } });
  await camera.prepare();
  t.after(async () => { await camera.dispose(); await develop.dispose(); });
  const sent = () => log.filter((line) => line.includes('SEND'));
  return { dir, camera: camera as unknown as Tested, develop, library, halts, events, log, sent };
}
const progress = (events: Parameters<Send>[]) => events.filter(([name]) => name === 'camera').map(([, p]) => p as CameraProgress);
const withValues = (slot: SlotContent, values: Partial<SlotContent['values']>, name = slot.name): SlotContent => ({ name, values: { ...slot.values, ...values } });

test('reads seven slots and says which one the camera is on and what is proven', options, async (t) => {
  const { camera, sent, events } = await setUp(t);
  const read = await camera.read();
  assert.deepEqual([read.model, read.firmware, read.selected, read.slots.length, read.slots[1].name, read.slots[6].name], ['X-T5', '4.31', 5, 7, 'SUNDAY WALK', '']);
  const never = [0xd18e, 0xd18f, 0xd1a3, 0xd1a4]; // image size, quality, lens optimizer, colour space
  assert.deepEqual(read.proven, { fields: Array.from({ length: 23 }, (_, i) => 0xd18e + i).filter((p) => !never.includes(p) && p !== 0xd1a2), name: true, selectedSlot: true }, 'everything but clarity');
  assert.equal(read.slots[0].values.colour, 20);
  assert.equal(sent().length, 187);
  assert.equal(sent().filter((line) => line.includes('0x1016')).length, 8, 'seven times to a slot, once back');
  assert.deepEqual(progress(events).filter((p) => p.slot).map((p) => p.slot!.slot), [1, 2, 3, 4, 5, 6, 7]);
  await camera.read();
  assert.equal(sent().length, 187 + 185, 'the session stays open');
});

test('writes sharpness, keeps a copy, and puts it back when asked', options, async (t) => {
  const { camera, library, dir, sent } = await setUp(t);
  const before = (await camera.read()).slots[0];
  const n = sent().length;
  const result = await camera.write({ slot: 1, expected: before, target: withValues(before, { sharpness: 20 }) });
  assert.deepEqual([result.written, result.isNameWritten, result.slot.values], [['sharpness'], false, { ...before.values, sharpness: 20 }]);
  assert.equal(sent().length - n, 2 + 57, 'settings file, then 57 commands');
  assert.equal(sent().slice(n).filter((line) => line.includes('0x1016')).length, 3, 'to the slot, the value, back');
  const [snapshot] = library.get().snapshots;
  assert.deepEqual([snapshot.id, snapshot.slot, snapshot.values], [result.snapshot, 1, before.values]);
  const [file] = await fs.readdir(path.join(dir, 'settings'));
  const { mode, size } = await fs.stat(path.join(dir, 'settings', file));
  assert.deepEqual([mode & 0o777, size], [0o600, 38780]);
  assert.equal((await fs.stat(path.join(dir, 'settings'))).mode & 0o777, 0o700);
  const back = await camera.write({ slot: 1, expected: result.slot, target: { name: snapshot.name, values: snapshot.values } });
  assert.deepEqual(back.slot, before);
  assert.equal(library.get().snapshots.length, 2, 'putting back is a write like any other');
  await camera.release();
  assert.deepEqual((await camera.read()).slots[0], before, 'also in the next session');
});

test('of a whole look only what is proven is written', options, async (t) => {
  const { camera } = await setUp(t);
  const before = (await camera.read()).slots[2];
  const result = await camera.write({ slot: 3, expected: before, target: withValues(before, { film: 1, sharpness: 0, clarity: 0 }, 'OTHER') });
  assert.deepEqual([[...result.written].sort(), result.isNameWritten, result.slot], [['film', 'sharpness'], true, { ...before, name: 'OTHER', values: { ...before.values, film: 1, sharpness: 0 } }], 'clarity stays');
});

test('refuses without sending anything', options, async (t) => {
  const { camera, sent, library } = await setUp(t);
  const { slots } = await camera.read();
  const n = sent().length;
  const error = async (request: unknown) => (await camera.write(request as CameraWriteRequest)).error;
  assert.equal((await error({ slot: 1, expected: slots[0], target: withValues(slots[0], { clarity: slots[0].values.clarity === 30 ? 20 : 30 }) })).code, 'refused', 'nothing proven in it');
  assert.equal((await error({ slot: 1, expected: slots[1], target: withValues(slots[1], { sharpness: 10 }) })).code, 'slotChanged', 'not what is in the slot');
  assert.equal((await error({ slot: 8, expected: slots[0], target: slots[0] })).code, 'unknown');
  assert.equal((await error({ slot: 1, expected: {}, target: slots[0] })).code, 'unknown');
  assert.equal(sent().length, n);
  assert.equal(library.get().snapshots.length, 0);
});

test('a write in a new session reads again first', options, async (t) => {
  const { camera, dir, sent } = await setUp(t);
  const { slots } = await camera.read();
  await camera.release();
  const n = sent().length;
  assert.deepEqual((await camera.write({ slot: 2, expected: slots[1], target: withValues(slots[1], { sharpness: 10 }) })).written, ['sharpness']);
  assert.equal(sent().length - n, 187 + 2 + 57);
  await camera.release();
  const state = JSON.parse(readFileSync(path.join(dir, 'slots.json'), 'utf8'));
  [state.slots[0], state.slots[1]] = [state.slots[1], state.slots[0]];
  await fs.writeFile(path.join(dir, 'slots.json'), JSON.stringify(state));
  const answer = await camera.write({ slot: 1, expected: slots[0], target: withValues(slots[0], { sharpness: 10 }) });
  assert.equal(answer.error.code, 'slotChanged', 'the camera was changed in between');
});

test('a clear refusal: reported, the camera stays usable', options, async (t) => {
  const { camera, develop, library } = await setUp(t, { fault: 'refuse:D1A0' });
  const before = (await camera.read()).slots[0];
  const { error } = await camera.write({ slot: 1, expected: before, target: withValues(before, { sharpness: 20 }) });
  assert.deepEqual([error.code, error.powerCycle, error.refused, error.written, error.uncertain], ['slotRefused', false, 'sharpness', [], undefined]);
  assert.equal(error.snapshot, library.get().snapshots[0].id);
  assert.equal(develop.halted, null);
  assert.deepEqual((await camera.read()).slots[0], before);
});

test('a value that does not stick, and a dial that is turned', options, async (t) => {
  const { camera } = await setUp(t, { fault: 'stuck:D1A0' });
  const before = (await camera.read()).slots[0];
  const request = { slot: 1, expected: before, target: withValues(before, { sharpness: 20 }) };
  const { error } = await camera.write(request);
  assert.deepEqual([error.code, error.powerCycle, error.uncertain], ['slotDiffers', false, 'sharpness']);
  camera.restarted();
  process.env.FSS_FAKE_FAULT = 'turn:216'; // in the new session: 187 for reading, 2 for the file, 27 up to the check before the write
  const turned = await camera.write(request);
  assert.deepEqual([turned.error.code, turned.error.powerCycle, turned.error.written], ['slotPointer', false, []]);
});

test('no clear answer to a write: nothing is sent any more until the camera was restarted, developing included', options, async (t) => {
  const { camera, develop, halts, sent } = await setUp(t, { fault: 'short:D1A0' });
  const before = (await camera.read()).slots[0];
  const { error } = await camera.write({ slot: 1, expected: before, target: withValues(before, { sharpness: 20 }) });
  assert.deepEqual([error.code, error.powerCycle, error.uncertain], ['camera', true, 'sharpness']);
  assert.equal(halts.length, 1);
  const n = sent().length;
  assert.equal((await camera.read()).error.powerCycle, true);
  assert.equal((await develop.open(1)).error?.powerCycle, true);
  assert.equal(sent().length, n);
  process.env.FSS_FAKE_FAULT = '';
  develop.reset();
  assert.equal((await camera.read()).slots.length, 7);
});

test('another value than expected: nothing more is written until the camera was switched off and on, reading is possible', options, async (t) => {
  const { camera, develop, sent } = await setUp(t, { fault: 'stuck:D1A0' });
  const before = (await camera.read()).slots[0];
  const request = { slot: 1, expected: before, target: withValues(before, { sharpness: 20 }) };
  const { error } = await camera.write(request);
  assert.deepEqual([error.code, error.powerCycle, error.restart], ['slotDiffers', false, true]);
  assert.equal(develop.halted, null);
  process.env.FSS_FAKE_FAULT = '';
  assert.equal((await camera.read()).slots.length, 7);
  const n = sent().length;
  assert.equal((await camera.write(request)).error.code, 'slotRestart');
  assert.equal(sent().length, n);
  camera.restarted();
  assert.deepEqual((await camera.write(request)).written, ['sharpness']);
});

test('the settings files: a folder for the user only, nothing of them in the log, deleted on request and saved anew before the next write', options, async (t) => {
  const { camera, dir, log } = await setUp(t);
  const folder = path.join(dir, 'settings');
  await fs.chmod(folder, 0o755);
  await camera.prepare();
  assert.equal((await fs.stat(folder)).mode & 0o777, 0o700, 'also when the folder was there before');
  const before = (await camera.read()).slots[0];
  const first = await camera.write({ slot: 1, expected: before, target: withValues(before, { sharpness: 20 }) });
  await fs.writeFile(path.join(folder, 'other.txt'), '');
  const [file] = (await fs.readdir(folder)).filter((f) => f.endsWith('.dat'));
  const content = (await fs.readFile(path.join(folder, file))).toString('hex');
  assert.ok(!log.join('\n').toLowerCase().includes(content.slice(0, 16)));
  assert.equal(await camera.deleteSettingsFiles(), 1);
  assert.deepEqual(await fs.readdir(folder), ['other.txt'], 'nothing else is touched');
  assert.equal(await camera.deleteSettingsFiles(), 0);
  await camera.write({ slot: 1, expected: first.slot, target: before });
  assert.equal(await camera.deleteSettingsFiles(), 1);
});

test('a camera error of an earlier run counts here too', options, async (t) => {
  const { camera, sent } = await setUp(t, { halt: { code: 'timeout', reason: 'x' } });
  assert.deepEqual([(await camera.read()).error.powerCycle, sent().length], [true, 0]);
});

test('problems before the connection is there', options, async (t) => {
  for (const code of ['apps', 'noCamera', 'mode', 'busy']) {
    const { camera } = await setUp(t, { fault: code });
    const { error } = await camera.read();
    assert.deepEqual([error.code, error.powerCycle], [code, false]);
  }
});

test('backing up all: a named set without a serial number', options, async (t) => {
  const { camera, library } = await setUp(t);
  const { backup, slots } = await camera.backup('Before Rome');
  assert.deepEqual([backup.name, backup.model, backup.firmware, backup.slots], ['Before Rome', 'X-T5', '4.31', slots]);
  assert.deepEqual(library.get().backups, [backup]);
});

test('one operation at a time, and developing takes turns with it', options, async (t) => {
  const { camera, develop, log } = await setUp(t);
  const first = camera.read();
  assert.equal((await camera.read()).error.code, 'busy');
  await first;
  const opened = await develop.open(1) as Read<OpenedPhoto>;
  assert.equal(opened.model, 'X-T5');
  assert.equal(camera.session, null, 'let go before development began');
  assert.ok(log.at(-1)!.endsWith('CLOSED'));
  const [read, photo] = await Promise.all([camera.read(), develop.open(1)]);
  assert.ok((read.slots?.length === 7 || read.error.code === 'busy') && (photo.superseded || (photo as OpenedPhoto).model || photo.error), 'both at the same moment: no deadlock');
  assert.equal((await camera.read()).slots.length, 7);
  assert.equal(develop.queue.session, null, 'development let go');
});

test('while photos are being developed the custom settings wait', options, async (t) => {
  const { camera, develop } = await setUp(t);
  const batch = develop.export([1], {}, { format: 'jpeg' });
  assert.equal((await camera.read()).error.code, 'busy');
  assert.deepEqual((await batch).failed, []);
  assert.equal((await batch).done.length, 1);
  assert.equal((await camera.read()).slots.length, 7);
});

test('only the ten newest settings files stay', options, async (t) => {
  const { camera, dir } = await setUp(t);
  await Promise.all(Array.from({ length: 12 }, (_, i) => fs.writeFile(path.join(dir, 'settings', `settings-${i + 1}-1.dat`), 'x')));
  await camera.backup('X');
  const files = await fs.readdir(path.join(dir, 'settings'));
  assert.equal(files.length, 10);
  assert.ok(!files.includes('settings-1-1.dat') && files.includes('settings-12-1.dat'));
});

test('with everything allowed a whole slot can be written', options, async (t) => {
  const { camera } = await setUp(t, { allowUnproven: true });
  const { slots } = await camera.read();
  const target = withValues(slots[0], { film: 12, whiteBalance: 0x8007, kelvin: 5600, sharpness: 10, clarity: 20 }, 'EVENING');
  const result = await camera.write({ slot: 1, expected: slots[0], target });
  assert.deepEqual([result.isNameWritten, result.slot], [true, { slot: 1, ...target }]);
  assert.deepEqual(result.written, ['film', 'whiteBalance', 'kelvin', 'wbShiftRed', 'wbShiftBlue', 'sharpness', 'clarity']);
});

test('the app itself never allows unproven writes, and forbidden commands are nowhere', () => {
  const files = (dir: string) => readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' }).filter((f) => /\.(m?ts|swift|html)$/.test(f)).map((f) => path.join(ROOT, dir, f));
  const users = files('src').filter((f) => /allowUnproven|allow-unproven/.test(readFileSync(f, 'utf8'))).map((f) => path.basename(f)).sort();
  assert.deepEqual(users, ['camera-looks.ts', 'slot-session.ts'], 'passed on there, set by the test script only');
  const forbidden = [0x100c, 0x100d, 0x901d].map((code) => code.toString(16)).join('|');
  for (const file of [...files('src'), ...files('native/macos'), ...files('scripts')]) assert.doesNotMatch(readFileSync(file, 'utf8'), new RegExp(`0x0*(${forbidden})\\b`, 'i'), file);
});
