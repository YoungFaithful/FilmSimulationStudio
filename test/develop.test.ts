// The whole way from a request to a finished file, with the helper's simulated camera. FSS_FAKE_CAMERA is set for every
// process that is started here, so no test can reach a real camera.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { chmodSync, existsSync } from 'node:fs';
import path from 'node:path';
import { CameraSession } from '../src/main/camera-session.js';
import { Develop, saveCopy, type DevelopDeps } from '../src/main/develop.js';
import type { Photo, PhotoFile } from '../src/core/scan.js';
import type { Send } from '../src/shared/ipc.js';
import type {
  CameraEvent, CameraHalt, DevelopedPicture, DevelopError, DevelopPlace, DevelopProgress, ExportResult, OpenedPhoto, Settings,
} from '../src/shared/types.js';
import { versionId } from '../src/core/versions.js';
import { linkFile, noFolderPermissions, tempDir } from './helpers/files.js';

const BINARY = path.join(__dirname, '../../native/macos/build/filmsimulationstudio-develop');
const options = { skip: !existsSync(BINARY) && 'helper not built' };

test('CI has built the helper', { skip: !(process.platform === 'darwin' && process.env.CI) && 'only for CI on macOS' }, () => {
  assert.ok(existsSync(BINARY), 'without it the tests of the camera rules would be skipped');
});

/** The tests read answers without asking first whether they are errors: a wrong one fails the assertion. */
type Read<T> = T & { error: DevelopError };
type TestedDevelop = Omit<Develop, 'open' | 'render' | 'export'> & {
  open: (...args: Parameters<Develop['open']>) => Promise<Read<OpenedPhoto>>;
  render: (...args: Parameters<Develop['render']>) => Promise<Read<DevelopedPicture>>;
  export: (...args: Parameters<Develop['export']>) => Promise<Read<ExportResult>>;
};
interface SetUp { fault?: string; seeds?: number[]; deps?: Partial<DevelopDeps> }

async function setUp(t: TestContext, { fault = '', seeds = [0, 1, 2], deps = {} }: SetUp = {}) {
  Object.assign(process.env, { FSS_FAKE_CAMERA: '1', FSS_FAKE_SPEED: '0', FSS_FAKE_FAULT: fault });
  const dir = await tempDir(t);
  const root = path.join(dir, 'source');
  await fs.mkdir(root);
  const photos = seeds.map((seed) => {
    const file = path.join(root, `DSCF000${seed}.RAF`);
    execFileSync(BINARY, ['--sample-raf', file, String(seed)]);
    return { key: `k${seed}`, name: `DSCF000${seed}`, shiftMin: 0, raw: { path: file } } as Photo & { raw: PhotoFile };
  });
  const events: Parameters<Send>[] = [];
  const settings = { developDir: path.join(dir, 'out') } as Pick<Settings, 'developDir' | 'developPlace'>;
  const source: { number: number; root: string; card: string | null } = { number: 1, root, card: null };
  const develop = new Develop({
    binary: BINARY, folder: path.join(dir, 'temp'), logFile: path.join(dir, 'log'), send: (...message) => { events.push(message); },
    findPhoto: (id) => photos[id], getSource: () => source, getSettings: () => settings, metaReader: {} as DevelopDeps['metaReader'], unavailable: null, ...deps,
  }) as unknown as TestedDevelop;
  await develop.prepare();
  t.after(() => develop.dispose());
  return { develop, dir, root, source, photos, events, settings, states: () => events.filter(([n]) => n === 'develop').map(([, p]) => (p as CameraEvent).state) };
}

test('open, preview, detail; the same look again needs no camera', options, async (t) => {
  const { develop, states } = await setUp(t);
  const { asShot, model, firmware } = await develop.open(0);
  assert.deepEqual([model, firmware, asShot.look.film, asShot.range], ['X-T5', '4.31', 'provia', 400]);
  const preview = await develop.render(0, 'preview', { film: 'velvia' });
  assert.deepEqual([preview.width, preview.height, preview.warnings], [3888, 2592, []]);
  const detail = await develop.render(0, 'detail', { film: 'velvia' });
  assert.deepEqual([detail.width, detail.height], [7728, 5152]);
  assert.ok(existsSync(develop.findPicture(preview.token)!));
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
  const seen = events.filter(([n]) => n === 'developProgress').map(([, p]) => (p as DevelopProgress).id);
  assert.deepEqual([result.done.map((d) => d.id), [...new Set(seen)]], [[0, 1, 2], [0, 1, 2]], 'the ids the page knows');
  const again = await develop.export([1], { clarity: '2' }, { format: 'jpeg' });
  assert.equal(path.basename(again.done[0].file), 'DSCF0001.JPG');
  assert.equal(path.basename((await develop.export([1], {}, { format: 'jpeg' })).done[0].file), 'DSCF0001 (2).JPG');
  assert.deepEqual(await fs.readdir(root), before, 'nothing is written to the source');
  assert.equal(events.filter(([n, p]) => n === 'developProgress' && (p as DevelopProgress).state === 'done').length, 5);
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
  develop.statfs = null!; // the real one again
  assert.equal((await develop.render(0, 'preview', {})).width, 3888);
});

test('results never go to the source', options, async (t) => {
  const { develop, root, source, settings, dir } = await setUp(t);
  settings.developDir = path.join(root, 'sub', 'deeper');
  assert.equal((await develop.export([0], {}, { format: 'jpeg' })).error.code, 'folder');
  assert.equal(existsSync(path.join(root, 'sub')), false, 'refused before anything is created');
  source.card = path.join(dir, 'card');
  await fs.mkdir(source.card);
  settings.developDir = path.join(source.card, 'out');
  assert.equal((await develop.export([0], {}, { format: 'jpeg' })).error.code, 'folder');
  assert.deepEqual(await fs.readdir(source.card), []);
  await fs.symlink(root, path.join(dir, 'link'));
  settings.developDir = path.join(dir, 'link');
  assert.equal((await develop.export([0], {}, { format: 'jpeg' })).error.code, 'folder');
});

test('a failure after the first photo of a batch: its file stays, nothing more is sent', options, async (t) => {
  const { develop } = await setUp(t);
  const { send } = develop;
  develop.send = (name, payload) => {
    if (name === 'developProgress' && (payload as DevelopProgress).state === 'done') process.env.FSS_FAKE_FAULT = 'timeout';
    send(name, payload);
  };
  const result = await develop.export([0, 1, 2], {}, { format: 'jpeg' });
  assert.deepEqual(result.done.map((d) => d.id), [0]);
  assert.ok(existsSync(result.done[0].file));
  assert.deepEqual(result.failed.map((f) => [f.id, f.error.code, f.error.powerCycle]).sort(), [[1, 'timeout', true], [2, 'timeout', true]]);
});

test('a RAW file that cannot be used does not affect the next photo', options, async (t) => {
  const { develop, photos } = await setUp(t);
  await fs.writeFile(photos[0].raw.path, 'not a RAF');
  const result = await develop.export([0, 1], {}, { format: 'jpeg' });
  assert.deepEqual([result.failed.map((f) => [f.id, f.error.code]), result.done.map((d) => d.id)], [[[0, 'raf']], [1]]);
});

test('cancelling before the first photo has begun develops none', options, async (t) => {
  const { develop, events } = await setUp(t);
  const running = develop.export([0, 1], {}, { format: 'jpeg' });
  develop.cancel();
  assert.deepEqual(await running, { done: [], failed: [], cancelled: true });
  assert.deepEqual(events, []);
});

test('leaving while the camera is being opened shows no error, and coming back works', options, async (t) => {
  const { develop, states } = await setUp(t);
  process.env.FSS_FAKE_SPEED = '0.1';
  const opening = develop.open(0);
  while (!states().includes('searching')) await new Promise(setImmediate);
  const closed = develop.close();
  const again = develop.open(0);
  assert.deepEqual(await opening, { superseded: true });
  await closed;
  assert.equal((await again).model, 'X-T5');
});

test('a corrected capture time goes into the result, never into the RAW file', options, async (t) => {
  const calls: [file: string, minutes: number][] = [];
  const { develop, photos, dir } = await setUp(t, { deps: { metaReader: { shiftDates: async (...args) => { calls.push(args); } } } });
  photos[0].shiftMin = 60;
  const before = await fs.readFile(photos[0].raw.path);
  assert.equal((await develop.export([0], {}, { format: 'jpeg' })).done.length, 1);
  assert.deepEqual(calls.map(([file, minutes]) => [path.dirname(file), minutes]), [[path.join(dir, 'temp'), 60]]);
  assert.ok(before.equals(await fs.readFile(photos[0].raw.path)));
});

test('a needed restart of the camera is remembered when the app restarts', options, async (t) => {
  let halt: CameraHalt | null = null;
  const deps: Partial<DevelopDeps> = { loadHalt: () => halt, saveHalt: (value) => { halt = value; } };
  const first = await setUp(t, { fault: 'timeout', deps });
  assert.equal((await first.develop.open(0)).error.powerCycle, true);
  assert.deepEqual(halt, { code: 'timeout', reason: 'simulated' });
  const { develop, events } = await setUp(t, { deps });
  assert.deepEqual((await develop.open(0)).error, { code: 'timeout', reason: 'simulated', powerCycle: true });
  assert.deepEqual(events, [], 'no camera session');
  develop.reset();
  assert.equal(halt, null);
  assert.equal((await develop.open(0)).model, 'X-T5');
});

test('files from the simulated camera say so', options, async (t) => {
  const { develop } = await setUp(t, { deps: { simulated: true } });
  assert.equal(path.basename((await develop.export([0], {}, { format: 'jpeg' })).done[0].file), 'DSCF0000 (simulated).JPG');
});

test('a helper that dies after the upload began leaves the camera in need of a restart', { skip: process.platform === 'win32' && 'needs a shell script' }, async (t) => {
  const binary = path.join(await tempDir(t), 'helper');
  await fs.writeFile(binary, '#!/bin/sh\necho \'{"event":"uploading"}\'\nexit 1\n', { mode: 0o755 });
  const error = (await new CameraSession({ binary, raf: 'x' }).ended)!;
  assert.deepEqual([error.code, error.powerCycle], ['helper', true]);
});

test('a failure in the middle of a batch: nothing more is sent', options, async (t) => {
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

test('a .part file of someone else is neither replaced nor followed nor deleted', async (t) => {
  const dir = await tempDir(t);
  const from = path.join(dir, 'from');
  await fs.writeFile(from, 'new');
  await fs.writeFile(path.join(dir, 'A.JPG.part'), 'other');
  await fs.writeFile(path.join(dir, 'victim'), 'untouched');
  const linked = await linkFile(path.join(dir, 'victim'), path.join(dir, 'B.JPG.part'));
  for (const name of ['A', 'B']) assert.equal(await fs.readFile(await saveCopy(from, dir, name, '.JPG'), 'utf8'), 'new');
  assert.equal(await fs.readFile(path.join(dir, 'A.JPG.part'), 'utf8'), 'other');
  assert.equal(await fs.readFile(path.join(dir, 'victim'), 'utf8'), 'untouched');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['A.JPG', 'A.JPG.part', 'B.JPG', ...(linked ? ['B.JPG.part'] : []), 'from', 'victim']);
});

test('without hard links, a file that appears during the copy is not replaced', async (t) => {
  const dir = await tempDir(t);
  const from = path.join(dir, 'from');
  await fs.writeFile(from, 'new');
  let calls = 0;
  t.mock.method(fs, 'link', async (_part: string, target: string) => {
    if (calls++ === 0) await fs.writeFile(target, 'other');
    throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' });
  });
  assert.equal(await saveCopy(from, dir, 'A', '.JPG'), path.join(dir, 'A (2).JPG'));
  assert.equal(await fs.readFile(path.join(dir, 'A.JPG'), 'utf8'), 'other');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['A (2).JPG', 'A.JPG', 'from']);
});

// ---- Next to the original --------------------------------------------------------------------------------------------

/** Like setUp(), but with the originals as a scan describes them. */
async function setUpBeside(t: TestContext, deps: Partial<DevelopDeps> = {}) {
  const saved: [name: string, file: string, look: string, place: DevelopPlace][] = [];
  const all = await setUp(t, { deps: { onSaved: (photo, file, place) => { saved.push([photo.name, path.basename(file.path), file.look, place]); return versionId(file); }, ...deps } });
  all.settings.developPlace = 'original';
  all.source.root = await fs.realpath(all.root);
  for (const photo of all.photos) {
    const file = path.join(all.source.root, path.basename(photo.raw.path));
    const { size, mtimeMs } = await fs.lstat(file);
    photo.raw = { path: file, size, mtimeMs } as PhotoFile;
  }
  const added = async () => (await fs.readdir(all.root)).filter((f) => !/^DSCF000\d\.RAF$/.test(f)).sort();
  const inFolder = () => fs.readdir(all.settings.developDir).catch(() => []);
  return { ...all, saved, added, inFolder };
}

test('next to the original: named after the look applied unchanged, else after the film', options, async (t) => {
  const { develop, added, inFolder, saved } = await setUpBeside(t);
  const named = await develop.export([0, 1], { film: 'velvia' }, { format: 'heif', name: 'Küste am Morgen' });
  assert.deepEqual(named.done.map((d) => [d.place, d.fallback, d.version!.length]), [['original', undefined, 16], ['original', undefined, 16]]);
  await develop.export([0], { film: 'velvia' }, { format: 'jpeg' });
  await develop.export([0], { film: 'velvia', shadow: '1' }, { format: 'jpeg' });
  await develop.export([0], {}, { format: 'jpeg' }); // as shot: its own film
  assert.deepEqual(await added(), ['DSCF0000_kueste-am-morgen.HIF', 'DSCF0000_provia.JPG', 'DSCF0000_velvia.JPG', 'DSCF0000_velvia_2.JPG', 'DSCF0001_kueste-am-morgen.HIF']);
  assert.deepEqual(await inFolder(), [], 'the folder on the computer is not needed');
  assert.deepEqual(saved[0], ['DSCF0000', 'DSCF0000_kueste-am-morgen.HIF', 'kueste-am-morgen', 'original']);
});

test('when the card cannot be written to, the picture goes to the folder and the page is told why', options, async (t) => {
  const { develop, added, inFolder, saved, photos } = await setUpBeside(t, { isSourceBusy: () => busy });
  let busy = true;
  const reasonOf = async () => (await develop.export([0], {}, { format: 'jpeg' })).done.map((d) => [d.place, d.fallback]);
  assert.deepEqual(await reasonOf(), [['folder', 'busy']]);
  busy = false;
  photos[0].raw = { ...photos[0].raw, size: 1 };
  assert.deepEqual(await reasonOf(), [['folder', 'changed']]);
  assert.deepEqual([await added(), (await inFolder()).length, saved.map((s) => s[3])], [[], 2, ['folder', 'folder']]);
});

test('a write-protected card: nothing is lost, nothing is left on it', { skip: options.skip || noFolderPermissions }, async (t) => {
  const { develop, added, inFolder, root } = await setUpBeside(t);
  await fs.chmod(root, 0o555);
  const result = await develop.export([0], {}, { format: 'jpeg' }).finally(() => fs.chmod(root, 0o755));
  assert.deepEqual(result.done.map((d) => [d.place, d.fallback]), [['folder', 'readOnly']]);
  assert.deepEqual([await added(), await inFolder()], [[], ['DSCF0000.JPG']]);
});

test('next to the original the time of the camera clock stays, in the folder it is corrected', options, async (t) => {
  const shifted: number[] = [];
  const { develop, photos, settings } = await setUpBeside(t, { metaReader: { shiftDates: async (file, minutes) => { shifted.push(minutes); } } });
  photos[0].shiftMin = 60;
  await develop.export([0], {}, { format: 'jpeg' });
  assert.deepEqual(shifted, [], 'the correction is written when the file is copied');
  settings.developPlace = 'folder';
  await develop.export([0], {}, { format: 'jpeg' });
  assert.deepEqual(shifted, [60]);
});

test('a simulated picture next to an original says so in its name', options, async (t) => {
  const { develop, added } = await setUpBeside(t, { simulated: true });
  await develop.export([0], { film: 'acros' }, { format: 'jpeg' });
  assert.deepEqual(await added(), ['DSCF0000_acros-simulated.JPG']);
});

test('the folder on the computer is checked before the camera works, also when saving next to the original', options, async (t) => {
  const { develop, root, settings, added, events } = await setUpBeside(t);
  settings.developDir = path.join(root, 'sub');
  assert.equal((await develop.export([0], {}, { format: 'jpeg' })).error.code, 'folder');
  assert.deepEqual([await added(), events], [[], []]);
});

test('card and folder both fail: the picture is kept and can be saved elsewhere, the others are not developed', { skip: options.skip || noFolderPermissions }, async (t) => {
  const shifted: string[] = [];
  const { develop, dir, root, settings, photos, added, saved } = await setUpBeside(t, { metaReader: { shiftDates: async (file) => { shifted.push(file); } } });
  photos[0].shiftMin = 60;
  await fs.mkdir(settings.developDir);
  const { send } = develop;
  develop.send = (name, payload) => { // both become unusable while the camera is working
    if (name === 'developProgress') for (const folder of [root, settings.developDir]) chmodSync(folder, 0o555);
    send(name, payload);
  };
  const result = await develop.export([0, 1], {}, { format: 'jpeg' }).finally(() => { for (const folder of [root, settings.developDir]) chmodSync(folder, 0o755); });
  assert.deepEqual([result.done, result.failed.map((f) => [f.id, f.error.code])], [[], [[0, 'save'], [1, 'save']]]);
  const kept = result.failed[0].kept!;
  assert.deepEqual([kept.length > 0, result.failed[1].kept], [true, undefined]);
  assert.deepEqual([await added(), await fs.readdir(settings.developDir)], [[], []]);
  assert.equal(develop.nameOfUnsaved(kept), 'DSCF0000.JPG');

  assert.equal((await develop.saveAs(kept, path.join(root, 'DSCF0000.JPG'))).error!.code, 'folder', 'never to the source');
  const target = path.join(dir, 'elsewhere', 'DSCF0000.JPG');
  await fs.mkdir(path.dirname(target));
  await fs.writeFile(target, 'something else');
  assert.equal((await develop.saveAs(kept, target)).file, path.join(dir, 'elsewhere', 'DSCF0000 (2).JPG'));
  assert.equal(await fs.readFile(target, 'utf8'), 'something else');
  assert.ok((await fs.stat(path.join(dir, 'elsewhere', 'DSCF0000 (2).JPG'))).size > 1000);
  assert.deepEqual([shifted.length > 0, saved.map((s) => s[3])], [true, ['folder']]);
  await assert.rejects(develop.saveAs(kept, target), TypeError, 'only once');
});

test('cancelling while a picture is saved next to the original: this one is complete, the others are left out', options, async (t) => {
  const { develop, added } = await setUpBeside(t);
  develop.journal = { begin: async () => develop.cancel(), end: () => {} };
  const result = await develop.export([0, 1, 2], { film: 'velvia' }, { format: 'jpeg' });
  assert.deepEqual([result.done.map((d) => [d.id, d.place, d.isLeftBehind]), result.failed, result.cancelled], [[[0, 'original', false]], [], true]);
  assert.deepEqual(await added(), ['DSCF0000_velvia.JPG']);
});

test('the time cannot be corrected: only this photo fails, and it can be saved with the time of the camera clock', options, async (t) => {
  const { develop, dir, photos, inFolder, saved } = await setUpBeside(t, { metaReader: { shiftDates: async () => { throw new Error('injected'); } } });
  develop.getSettings = () => ({ developDir: path.join(dir, 'out'), developPlace: 'folder' });
  photos[0].shiftMin = 60;
  const result = await develop.export([0, 1], {}, { format: 'jpeg' });
  assert.deepEqual([result.done.map((d) => d.id), result.failed.map((f) => [f.id, f.error.code])], [[1], [[0, 'time']]]);
  const kept = result.failed[0].kept!;
  const target = path.join(dir, 'elsewhere/DSCF0000.JPG');
  assert.equal((await develop.saveAs(kept, target)).error!.code, 'time');
  assert.equal((await develop.saveAs(kept, target, true)).file, target);
  assert.deepEqual([await inFolder(), saved.map((s) => s[0])], [['DSCF0001.JPG'], ['DSCF0001', 'DSCF0000']]);
  assert.deepEqual((await fs.readdir(path.join(dir, 'temp'))), [], 'nothing stays behind');
});

test('an unsaved picture that is given up is gone', options, async (t) => {
  const { develop, dir, photos } = await setUp(t, { deps: { metaReader: { shiftDates: async () => { throw new Error('injected'); } } } });
  photos[0].shiftMin = 60;
  const kept = (await develop.export([0], {}, { format: 'jpeg' })).failed[0].kept!;
  assert.equal((await fs.readdir(path.join(dir, 'temp'))).length, 1);
  await develop.discard(kept);
  assert.deepEqual([await fs.readdir(path.join(dir, 'temp')), develop.nameOfUnsaved(kept)], [[], undefined]);
});

test('a file that could not even be noted is not reported as left on the card', options, async (t) => {
  const { develop, added } = await setUpBeside(t, { journal: { begin: async () => { throw new Error('injected'); }, end: () => {} } });
  const { done } = await develop.export([0], {}, { format: 'jpeg' });
  assert.deepEqual([done.map((d) => [d.place, d.fallback, d.isLeftBehind]), await added()], [[['folder', 'failed', false]], []]);
});

test('a picture that cannot be saved does not take the waiting preview with it', { skip: options.skip || noFolderPermissions }, async (t) => {
  const { develop, settings } = await setUp(t);
  await fs.mkdir(settings.developDir, { mode: 0o555 });
  const { send } = develop;
  let waiting: ReturnType<typeof develop.render> | undefined;
  develop.send = (name, payload) => { // asked for while the first photo is being developed
    if (name === 'developProgress') waiting ??= develop.render(0, 'preview', {});
    send(name, payload);
  };
  const result = await develop.export([0, 1], {}, { format: 'jpeg' });
  const preview = (await waiting)!;
  assert.deepEqual(result.failed.map((f) => [f.id, f.error.code]).sort(), [[0, 'save'], [1, 'save']]);
  assert.deepEqual([preview.error, preview.width], [undefined, 3888]);
});

test('a changed location is in the new file from the start, next to the original and in the folder; the RAW stays', options, async (t) => {
  const written: string[] = [];
  const writeLocation = async (file: string, edit: unknown) => { written.push(path.dirname(file)); await fs.appendFile(file, JSON.stringify(edit)); };
  const recorded: [name: string, place: string, writtenLocation: string | undefined][] = [];
  const { develop, dir, root, photos, settings, added, inFolder } = await setUpBeside(t, {
    metaReader: { shiftDates: async () => { throw new Error('not here'); }, writeLocation },
    onSaved: (photo, file, place) => { recorded.push([photo.name, place, file.writtenLocation]); return versionId(file); },
  });
  const raw = await fs.readFile(photos[0].raw.path);
  photos[0].location = { removed: true };
  const [done] = (await develop.export([0, 1], { film: 'velvia' }, { format: 'jpeg' })).done;
  assert.equal(done.place, 'original');
  assert.deepEqual(await added(), ['DSCF0000_velvia.JPG', 'DSCF0001_velvia.JPG']);
  const endOf = async (file: string) => (await fs.readFile(file)).subarray(-16).toString();
  assert.equal(await endOf(path.join(root, 'DSCF0000_velvia.JPG')), '{"removed":true}');
  assert.notEqual(await endOf(path.join(root, 'DSCF0001_velvia.JPG')), '{"removed":true}');
  settings.developPlace = 'folder';
  await develop.export([0], { film: 'velvia' }, { format: 'jpeg' });
  assert.equal(await endOf(path.join(settings.developDir, (await inFolder())[0])), '{"removed":true}');
  assert.deepEqual(recorded.sort(), [['DSCF0000', 'folder', 'none'], ['DSCF0000', 'original', 'none'], ['DSCF0001', 'original', '']], 'what is in each picture is noted');
  assert.deepEqual(new Set(written), new Set([path.join(dir, 'temp')]), 'never written into a file on the card');
  assert.deepEqual(await fs.readFile(photos[0].raw.path), raw);
  assert.deepEqual(await fs.readdir(path.join(dir, 'temp')), []);
});

test('the location cannot be written: the picture is kept, and can be saved without it but with the corrected time', options, async (t) => {
  const shifted: string[] = [];
  let failsTime = true;
  const { develop, dir, photos, added, inFolder } = await setUpBeside(t, { metaReader: {
    shiftDates: async (file: string) => { shifted.push(file); if (failsTime) throw new Error('injected'); }, writeLocation: async () => { throw new Error('injected'); },
  } });
  photos[0].location = { latitude: 52.5163, longitude: 13.3777 };
  photos[0].shiftMin = 60;
  const { failed } = await develop.export([0], {}, { format: 'jpeg' });
  assert.deepEqual([failed.map((f) => f.error.code), await added(), await inFolder().then((f) => f.length)], [['location'], [], 0], 'neither on the card nor in the folder');
  const kept = failed[0].kept!;
  const target = path.join(dir, 'elsewhere/DSCF0000.JPG');
  failsTime = false;
  assert.equal((await develop.saveAs(kept, target)).error!.code, 'location');
  const before = shifted.length;
  assert.equal((await develop.saveAs(kept, target, true)).file, target);
  assert.equal(shifted.length, before + 1, 'only what failed is left out');
});
