/** Changed and removed locations from plan to copy, with a fake in place of ExifTool. The same rules as for corrected times. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { itemsToDrag } from '../src/core/drag.js';
import { editKey, type Location, type LocationEdit } from '../src/core/location.mjs';
import { createMetaReader } from '../src/core/meta.js';
import { buildPlan, type Fsp, type Plan } from '../src/core/plan.js';
import { applyCaptureTimes, scanSource } from '../src/core/scan.js';
import { createStore, type Store } from '../src/core/store.js';
import { runPlan, type RunParams } from '../src/core/transfer.js';
import { DragCopies, type DragDeps } from '../src/main/drag-copies.js';
import type { Dest, DestFolders, Mark, PlanOptions } from '../src/shared/types.js';
import { DEFAULT_TIME, tempDir, tree, writeFile } from './helpers/files.js';
import { JPEG, sampleMov, sampleRaf, withSecondPicture, withTimedData } from './helpers/pictures.js';

const GATE = { latitude: 52.5163, longitude: 13.3777 };
const OPERA = { latitude: -33.8568, longitude: 151.2153 };
const NONE = { removed: true } as const;
const CARD = ['A.HIF', 'A.RAF', 'B.HIF', 'C.HIF'];
const ALL = { backup: true, upload: true, del: true, keepRejects: true };

interface SetUp { edits?: Record<string, LocationEdit>; shifts?: Record<string, number>; marks?: Record<string, Mark>; content?: (name: string) => string | Buffer }
async function setup(t: TestContext, { edits = { A: GATE }, shifts = {}, marks = { A: { raw: true }, B: { reject: true } }, content = (name) => `content of ${name}` }: SetUp = {}) {
  let store: Store | null = null;
  t.after(() => store?.flush());
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  for (const f of CARD) await writeFile(path.join(root, f), content(f));
  const settings = Object.fromEntries(['backup', 'upload', 'rejects'].map((d) => [`${d}Dir`, path.join(base, d)])) as unknown as DestFolders;
  store = createStore(path.join(base, 'user-data'));
  const { photos } = await scanSource(root);
  const keyOf = (name: string) => photos.find((p) => p.name === name)!.key;
  const byKey = <Value>(byName: Record<string, Value>) => Object.fromEntries(Object.entries(byName).map(([name, value]) => [keyOf(name), value]));
  for (const [name, edit] of Object.entries(edits)) store.setLocations(root, [keyOf(name)], edit);
  store.setShifts(root, Object.entries(shifts).map(([name, minutes]) => ({ key: keyOf(name), minutes })));
  const originals: Record<string, Location | null> = {};
  const plan = async (options: PlanOptions) => {
    applyCaptureTimes(photos, {}, store.getShifts(root));
    const p = await buildPlan({
      root, photos, marks: byKey(marks), settings, options, history: store.getHistory(), copies: store.getCopies(),
      shifts: store.getShifts(root), locations: store.getLocations(root), originalLocation: (key) => originals[key],
      saysLocation: async (file, edit) => (await fs.readFile(file, 'utf8')).endsWith(` at ${editKey(edit)}`),
    });
    for (const repair of p.repairs) store.repairCopy(repair);
    return p;
  };
  const run = (p: Plan, params: Partial<RunParams> = {}) => runPlan(p, {
    root, allowDelete: true, shiftDates: fakeShift, writeLocation: fakeWrite, onCopied: (job) => store.addCopy(job), ...params,
  });
  const read = (file: string) => fs.readFile(path.join(base, file), 'utf8');
  const assertCardUntouched = async () => {
    assert.deepEqual(await tree(root), CARD);
    for (const f of CARD) {
      assert.deepEqual(await fs.readFile(path.join(root, f)), Buffer.from(content(f)));
      assert.equal((await fs.stat(path.join(root, f))).mtimeMs, DEFAULT_TIME.getTime());
    }
  };
  return { base, root, store, photos, settings, originals, keyOf, plan, run, read, assertCardUntouched };
}

/** Like ExifTool: another file takes the place of the first one. */
async function rewrite(file: string, more: string) {
  const text = await fs.readFile(file, 'utf8');
  await fs.writeFile(`${file}_exiftool_tmp`, text + more, { flag: 'wx' });
  await fs.rename(`${file}_exiftool_tmp`, file);
}
const fakeWrite = (file: string, edit: LocationEdit) => rewrite(file, ` at ${editKey(edit)}`);
const fakeShift = (file: string, minutes: number) => rewrite(file, ` shifted ${minutes}`);
const outside = async (base: string) => (await tree(base)).filter((f) => /^(backup|upload|rejects)/.test(f));
const DAY = 'backup/2026/2026-12-24';

test('plan: every file of the photo carries the edit, kept rejects never do', async (t) => {
  const { plan } = await setup(t, { edits: { A: GATE, B: OPERA, C: NONE } });
  const p = await plan(ALL);
  const of = (dest: Dest) => p.jobs.filter((j) => j.dest === dest).map((j) => [j.name, editKey(j.location)]).sort();
  const wanted = [['A.HIF', editKey(GATE)], ['A.RAF', editKey(GATE)], ['C.HIF', 'none']];
  assert.deepEqual([of('backup'), of('upload'), of('rejects')], [wanted, wanted, [['B.HIF', '']]]);
  assert.deepEqual(p.summary.located, { photos: 2, files: 6, outdated: 0, refreshable: 0, left: 0, lost: 0 });
});

test('run: copies get the location, kept rejects and the card do not; the time of the file stays', async (t) => {
  const { base, root, store, keyOf, plan, run, read } = await setup(t, { edits: { A: GATE, B: OPERA } });
  const result = await run(await plan(ALL));
  assert.deepEqual([result.copied, result.failed, result.deleted], [7, [], 1]);
  for (const f of [`${DAY}/A.HIF`, 'upload/A.RAF']) {
    assert.equal(await read(f), `content of ${path.basename(f)} at ${editKey(GATE)}`);
    assert.equal((await fs.stat(path.join(base, f))).mtimeMs, DEFAULT_TIME.getTime());
  }
  assert.equal(await read(`${DAY}/C.HIF`), 'content of C.HIF');
  assert.equal(await read('rejects/2026-12-24/B.HIF'), 'content of B.HIF');
  assert.equal(await fs.readFile(path.join(root, 'A.HIF'), 'utf8'), 'content of A.HIF');
  const record = store.getCopies().backup![keyOf('A')]['A.RAF'];
  assert.deepEqual([record.location, record.sourceSize, record.size], [editKey(GATE), 16, 16 + 4 + editKey(GATE).length]);
  assert.equal('location' in store.getCopies().backup![keyOf('C')]['C.HIF'], false);
});

test('run: together with a corrected time both get into the same copy', async (t) => {
  const { base, plan, run, read } = await setup(t, { edits: { A: NONE }, shifts: { A: 60 } });
  await run(await plan({ backup: true }));
  assert.equal(await read(`${DAY}/A.HIF`), 'content of A.HIF shifted 60 at none');
  assert.equal((await fs.stat(path.join(base, DAY, 'A.HIF'))).mtimeMs, DEFAULT_TIME.getTime() + 3_600_000);
});

test('run: the location is written only after the copy was found equal to the original', async (t) => {
  const { plan, run, assertCardUntouched } = await setup(t);
  let calls = 0;
  const open = async (file: string, flags: string) => {
    const handle = await fs.open(file, flags);
    if (flags === 'wx') {
      const write = handle.write.bind(handle);
      handle.write = ((buf: Buffer, off: number, len: number) => write(Buffer.alloc(len, 0x58), 0, len)) as FileHandle['write'];
    }
    return handle;
  };
  const result = await run(await plan(ALL), { io: { open: open as Fsp['open'] }, writeLocation: async () => { calls += 1; } });
  assert.deepEqual([result.failed.length, result.copied, result.deleted, calls], [7, 0, 0, 0]);
  await assertCardUntouched();
});

test('run: without writeLocation nothing is copied when it is needed, and it is not needed for kept rejects', async (t) => {
  const { base, plan, run, assertCardUntouched } = await setup(t);
  const result = await run(await plan(ALL), { writeLocation: undefined as never });
  assert.deepEqual([result.failed, result.copied, result.deleted], [[{ path: '', error: 'locationUnavailable' }], 0, 0]);
  assert.deepEqual(await outside(base), []);
  await assertCardUntouched();
  const other = await setup(t, { edits: { B: GATE } });
  const fine = await other.run(await other.plan(ALL), { writeLocation: undefined as never });
  assert.deepEqual([fine.failed, fine.deleted], [[], 1]);
});

test('run: a failed location is a failed job, leaves nothing behind, is not recorded and deletes nothing', async (t) => {
  const { base, store, keyOf, plan, run, assertCardUntouched } = await setup(t);
  const writeLocation = async (file: string, edit: LocationEdit) => {
    if (!file.includes(path.join('upload', 'A.RAF'))) return fakeWrite(file, edit);
    await fs.writeFile(`${file}_exiftool_tmp`, 'half');
    throw new Error('ExifTool failed');
  };
  const result = await run(await plan(ALL), { writeLocation });
  assert.deepEqual([result.failed.map((f) => f.error), result.deleted], [['ExifTool failed'], 0]);
  assert.deepEqual((await outside(base)).filter((f) => f.startsWith('upload/A.RAF')), []);
  assert.equal(store.getCopies().upload![keyOf('A')]['A.RAF'], undefined);
  await assertCardUntouched();
  assert.deepEqual((await run(await plan(ALL))).failed, [], 'the next run makes up for it');
});

test('second run: copies with a location are recognised although their size differs', async (t) => {
  const { plan, run } = await setup(t, { edits: { A: GATE, C: NONE } });
  await run(await plan(ALL));
  const again = await plan(ALL);
  assert.deepEqual(again.jobs.filter((j) => j.dest !== 'rejects'), []);
  assert.equal(again.summary.backup.skipped, 3);
  assert.deepEqual(again.summary.located, { photos: 0, files: 0, outdated: 0, refreshable: 0, left: 0, lost: 0 });
});

test('changing the location later leaves existing copies alone and reports them', async (t) => {
  for (const [first, then] of [[GATE, OPERA], [GATE, null], [null, GATE], [GATE, NONE]] as const) {
    const { base, root, store, keyOf, plan, run } = await setup(t, { edits: first ? { A: first } : {} });
    await run(await plan({ backup: true }));
    const before = await outside(base);
    store.setLocations(root, [keyOf('A')], then);
    const p = await plan({ backup: true });
    assert.deepEqual([p.jobs, p.summary.located.outdated], [[], 2]);
    await run(p);
    assert.deepEqual(await outside(base), before);
  }
});

test('removing from photos that have no location does not make earlier copies outdated', async (t) => {
  const { root, store, originals, keyOf, plan, run } = await setup(t, { edits: {} });
  await run(await plan({ backup: true }));
  store.setLocations(root, [keyOf('A')], NONE);
  assert.equal((await plan({ backup: true })).summary.located.outdated, 2, 'unknown');
  originals[keyOf('A')] = null;
  assert.equal((await plan({ backup: true })).summary.located.outdated, 0);
});

test('an identical file that is already there is not touched, and it is said that it lacks the location', async (t) => {
  const { base, plan, run, read } = await setup(t);
  await writeFile(path.join(base, DAY, 'A.HIF'), 'content of A.HIF');
  const p = await plan({ backup: true });
  assert.deepEqual([p.jobs.map((j) => j.name).sort(), p.summary.located.outdated], [['A.RAF', 'C.HIF'], 1]);
  await run(p);
  assert.equal(await read(`${DAY}/A.HIF`), 'content of A.HIF');
});

test('upload without location: only those copies lose it, also in a folder shared with the backup', async (t) => {
  const { base, settings, plan, run, read } = await setup(t);
  await run(await plan({ backup: true, upload: true, uploadWithoutLocation: true }));
  assert.equal(await read(`${DAY}/A.HIF`), `content of A.HIF at ${editKey(GATE)}`);
  assert.deepEqual([await read('upload/A.HIF'), await read('upload/C.HIF')], ['content of A.HIF at none', 'content of C.HIF at none']);
  settings.backupDir = path.join(base, 'backup/shared');
  settings.uploadDir = path.join(settings.backupDir, '2026/2026-12-24');
  const p = await buildPlan({ root: path.join(base, 'card'), photos: (await scanSource(path.join(base, 'card'))).photos, settings, options: { backup: true, upload: true, uploadWithoutLocation: true } });
  assert.equal(new Set(p.jobs.map((j) => j.dst.toLowerCase())).size, p.jobs.length, 'one place for each of the different copies');
  assert.ok(p.jobs.every((j) => Boolean(j.location) === (j.dest === 'upload')));
});

test('with the real ExifTool: copies carry the edits, the card is byte for byte the same', async (t) => {
  const { base, root, plan, run } = await setup(t, { edits: { A: GATE }, marks: { A: { raw: true } }, content: (name) => (name.endsWith('.RAF') ? sampleRaf() : JPEG) });
  const reader = createMetaReader();
  t.after(() => reader.close());
  const hashes = async () => Promise.all(CARD.map(async (f) => createHash('sha256').update(await fs.readFile(path.join(root, f))).digest('hex')));
  const before = await hashes();
  const result = await run(await plan({ backup: true, upload: true, uploadWithoutLocation: true }), { shiftDates: reader.shiftDates, writeLocation: reader.writeLocation });
  assert.deepEqual([result.failed, result.copied], [[], 8]);
  const locationIn = async (file: string) => (await reader.read({ files: [{ path: file, ext: 'JPG' }], image: { path: file } } as never)).location;
  for (const name of ['A.HIF', 'A.RAF']) {
    assert.deepEqual(await locationIn(path.join(base, DAY, name)), GATE);
    assert.equal(await locationIn(path.join(base, 'upload', name)), null);
  }
  assert.deepEqual(await hashes(), before);
});

for (const kind of ['picture', 'video']) test(`a place that cannot be taken out of a ${kind}: no copy without location, neither for the upload nor for dragging`, async (t) => {
  const reader = createMetaReader();
  t.after(() => reader.close());
  const second = await writeFile(path.join(await tempDir(t), 'second.JPG'), JPEG);
  await reader.writeLocation(second, GATE);
  const stubborn = kind === 'video' ? withTimedData(sampleMov(), 'meta') : withSecondPicture(JPEG, await fs.readFile(second));
  const { base, root, photos, plan, run } = await setup(t, { edits: {}, marks: {}, content: (name) => (name === 'A.HIF' ? stubborn : JPEG) });
  const { shiftDates, writeLocation } = reader;
  const result = await run(await plan({ upload: true, uploadWithoutLocation: true }), { shiftDates, writeLocation });
  assert.deepEqual([result.failed.map((f) => path.basename(f.path)), (await outside(base)).filter((f) => f.includes('/A'))], [['A.HIF'], []]);
  const copies = new DragCopies({ folder: path.join(base, 'drag'), onState: () => {}, metaReader: reader, withoutLocation: () => true });
  const items = itemsToDrag(photos.filter((photo) => photo.name !== 'B'));
  copies.prepare(items, root);
  await copies.working;
  const taken = (await copies.take(items))!;
  assert.deepEqual([taken.files.map((f) => path.basename(f)), taken.missing], [['C.HIF'], 1]);
});

// ---- Developed pictures --------------------------------------------------------------------------------------------

/** One photo without a location of its own. While it had the location `developedAt`, a picture was developed next to it. */
async function setUpDeveloped(t: TestContext, developedAt: Location, original: Location | null | 'unknown' = null) {
  const known = original === 'unknown' ? undefined : original;
  const reader = createMetaReader();
  let store: Store | null = null;
  t.after(() => store?.flush()); // before the folder is removed
  const base = await tempDir(t);
  const card = path.join(base, 'card');
  for (const [name, content] of [['DSCF0001.JPG', JPEG], ['DSCF0001.RAF', sampleRaf()], ['DSCF0001_velvia.JPG', JPEG]] as const) await writeFile(path.join(card, name), content);
  if (known) await reader.writeLocation(path.join(card, 'DSCF0001.JPG'), known);
  await reader.writeLocation(path.join(card, 'DSCF0001_velvia.JPG'), developedAt);
  for (const name of await tree(card)) await fs.utimes(path.join(card, name), DEFAULT_TIME, DEFAULT_TIME);
  const { root, photos } = await scanSource(card, () => true);
  store = createStore(path.join(base, 'user-data'));
  t.after(() => reader.close());
  const settings = { backupDir: path.join(base, 'backup'), uploadDir: path.join(base, 'upload'), rejectsDir: path.join(base, 'rejects') };
  const locationIn = async (file: string) => (await reader.read({ files: [{ path: file, ext: 'JPG' }], image: { path: file } } as never)).location;
  const plan = (options: PlanOptions) => buildPlan({
    root, photos, settings, options, history: store.getHistory(), copies: store.getCopies(), locations: store.getLocations(root), originalLocation: () => known,
  });
  const run = async (options: PlanOptions) => runPlan(await plan(options), { root, shiftDates: reader.shiftDates, writeLocation: reader.writeLocation, onCopied: (job) => store.addCopy(job) });
  const drag = async (more: Partial<DragDeps> = {}) => {
    const copies = new DragCopies({ folder: path.join(base, 'drag'), onState: () => {}, metaReader: reader, originalLocation: () => known, ...more });
    const items = itemsToDrag(photos);
    copies.prepare(items, root);
    await copies.working;
    return (await copies.take(items))!.files[0]!;
  };
  return { base, root, card, photos, store, key: photos[0]!.key, plan, run, drag, locationIn };
}

test('a picture developed before the location was reset: every copy has the location of today, the picture itself is not touched', async (t) => {
  for (const original of [null, OPERA]) {
    const { base, card, plan, run, drag, locationIn } = await setUpDeveloped(t, GATE, original);
    const developed = path.join(card, 'DSCF0001_velvia.JPG');
    const before = await fs.readFile(developed);
    assert.deepEqual((await run({ backup: true, upload: true })).failed, []);
    for (const file of ['upload/DSCF0001_velvia.JPG', `${DAY}/DSCF0001_velvia.JPG`]) assert.deepEqual(await locationIn(path.join(base, file)), original, file);
    assert.deepEqual(await locationIn(await drag()), original);
    assert.deepEqual(await fs.readFile(developed), before);
    assert.deepEqual((await plan({ backup: true, upload: true })).summary.located.outdated, 0, 'and that is remembered');
  }
});

test('the original cannot be read and nothing was written into the developed picture: its copies are plain copies', async (t) => {
  for (const written of [undefined, '']) {
    const { base, card, photos, plan, run, drag } = await setUpDeveloped(t, GATE, 'unknown');
    photos[0].versions[0].writtenLocation = written;
    const developed = await fs.readFile(path.join(card, 'DSCF0001_velvia.JPG'));
    const p = await plan({ backup: true, upload: true });
    assert.deepEqual([p.jobs.filter((j) => j.location), p.summary.located.lost], [[], 0]);
    await run({ backup: true, upload: true });
    for (const file of [path.join(base, 'upload/DSCF0001_velvia.JPG'), path.join(base, DAY, 'DSCF0001_velvia.JPG'), await drag()]) assert.deepEqual(await fs.readFile(file), developed);
  }
});

test('the original cannot be read, but a location was written into the developed picture: its copies have none, and the summary counts them', async (t) => {
  const { base, photos, store, root, key, plan, run, drag, locationIn } = await setUpDeveloped(t, GATE, 'unknown');
  const lost = async (options: PlanOptions) => (await plan(options)).summary.located.lost;
  photos[0].versions[0].writtenLocation = editKey(GATE);
  assert.deepEqual([await lost({ backup: true }), await lost({ backup: true, upload: true }), await lost({ upload: true, uploadWithoutLocation: true })], [1, 2, 0], 'not when it was asked for');
  assert.equal(await locationIn(await drag()), null);
  await run({ backup: true });
  assert.equal(await locationIn(path.join(base, DAY, 'DSCF0001_velvia.JPG')), null);
  assert.equal(await lost({ backup: true }), 0, 'only copies this run makes');
  photos[0].versions[0].writtenLocation = 'none';
  assert.equal(await lost({ upload: true }), 0, 'there was nothing to lose');
  photos[0].versions[0].writtenLocation = editKey(GATE);
  store.setLocations(root, [key], OPERA);
  assert.equal(await lost({ upload: true }), 0, 'the photo has a location of its own');
});

// ---- Uploaded before -----------------------------------------------------------------------------------------------

test('a location that changes after the upload: the earlier copy is reported, also when all are to have none', async (t) => {
  const { store, root, keyOf, plan, run } = await setup(t, { marks: {} }); // A is at the gate
  await run(await plan({ upload: true }));
  assert.equal((await plan({ upload: true })).summary.located.outdated, 0);
  assert.equal((await plan({ upload: true, uploadWithoutLocation: true })).summary.located.outdated, 3, 'B and C may have one of their own');
  store.setLocations(root, [keyOf('A')], NONE);
  const later = await plan({ upload: true });
  assert.deepEqual([later.summary.located.outdated, later.jobs], [1, []]);
});

test('an earlier upload that is still in the folder can be replaced: only when asked, only by the current state, and only once', async (t) => {
  const { base, store, root, keyOf, plan, run, read, assertCardUntouched } = await setup(t, { marks: {} });
  await run(await plan({ upload: true }));
  store.setLocations(root, [keyOf('A')], NONE);
  const asked = await plan({ upload: true });
  assert.deepEqual([asked.summary.located, asked.jobs, asked.summary.upload.files], [{ photos: 0, files: 0, outdated: 1, refreshable: 1, left: 0, lost: 0 }, [], 0]);
  await run(asked);
  assert.equal(await read('upload/A.HIF'), `content of A.HIF at ${editKey(GATE)}`, 'not without being asked');
  const p = await plan({ upload: true, refreshUploads: true });
  assert.deepEqual([p.summary.located, p.summary.upload.files], [{ photos: 1, files: 1, outdated: 0, refreshable: 1, left: 0, lost: 0 }, 1]);
  assert.deepEqual((await run(p)).failed, []);
  assert.equal(await read('upload/A.HIF'), 'content of A.HIF at none');
  assert.deepEqual(await outside(base), ['upload/A.HIF', 'upload/B.HIF', 'upload/C.HIF'], 'in its place, not next to it');
  assert.deepEqual([(await plan({ upload: true, refreshUploads: true })).jobs, (await plan({ upload: true })).summary.located.refreshable], [[], 0]);
  store.setLocations(root, [keyOf('A')], null);
  await run(await plan({ upload: true, refreshUploads: true }));
  assert.equal(await read('upload/A.HIF'), 'content of A.HIF', 'back to what the camera wrote');
  await assertCardUntouched();
});

test('an earlier upload that somebody changed is never replaced, and one that has left the folder is only reported', async (t) => {
  const { base, store, root, keyOf, plan, run, read } = await setup(t, { edits: { A: GATE, B: GATE, C: GATE }, marks: {} });
  await run(await plan({ upload: true }));
  for (const name of ['A', 'B', 'C']) store.setLocations(root, [keyOf(name)], NONE);
  const files = ['A', 'B', 'C'].map((name) => path.join(base, 'upload', `${name}.HIF`));
  const same = (await read('upload/A.HIF')).replace('content', 'CONTENT'); // the same size, but edited
  await fs.writeFile(files[0], same);
  await fs.rm(files[1]);
  const p = await plan({ upload: true, refreshUploads: true });
  assert.deepEqual([p.jobs.map((j) => j.name), p.summary.located], [['C.HIF'], { photos: 1, files: 1, outdated: 2, refreshable: 1, left: 1, lost: 0 }]);
  await fs.writeFile(files[2], 'changed after the summary');
  const result = await run(p);
  assert.deepEqual([result.failed.length, await read('upload/A.HIF'), await read('upload/C.HIF')], [1, same, 'changed after the summary']);
  assert.deepEqual(await outside(base), ['upload/A.HIF', 'upload/C.HIF'], 'nothing else is left behind');
});

/** A was uploaded at the gate and is to have no location now. */
async function setUpUploaded(t: TestContext) {
  const all = await setup(t, { marks: {} });
  await all.run(await all.plan({ upload: true }));
  all.store.setLocations(all.root, [all.keyOf('A')], NONE);
  const copy = path.join(all.base, 'upload/A.HIF');
  return { ...all, copy, record: () => all.store.getCopies().upload![all.keyOf('A')]!['A.HIF']! };
}
const REFRESH = { upload: true, refreshUploads: true };

test('an edit that keeps size and time of the earlier copy is still noticed: before the summary, and after it', async (t) => {
  const { copy, record, plan, run } = await setUpUploaded(t);
  const before = await fs.readFile(copy, 'utf8');
  assert.equal(record().hash, createHash('sha256').update(before).digest('hex'), 'of the finished copy, not of the original');
  const edit = async (text: string) => {
    const { mtime } = await fs.stat(copy);
    await fs.writeFile(copy, text);
    await fs.utimes(copy, mtime, mtime);
  };
  const p = await plan(REFRESH);
  assert.equal(p.jobs.length, 1);
  const edited = before.replace('content', 'CONTENT');
  await edit(edited);
  assert.deepEqual([(await run(p)).failed.length, await fs.readFile(copy, 'utf8')], [1, edited]);
  const later = await plan(REFRESH);
  assert.deepEqual([later.jobs, later.summary.located.refreshable, later.summary.located.outdated], [[], 0, 1]);
});

test('an earlier copy without a hash in its record is never replaced', async (t) => {
  const { base, store, plan, record, copy } = await setUpUploaded(t);
  await store.flush();
  const file = path.join(base, 'user-data/copies.json');
  await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace(/,"hash":"[0-9a-f]+"/g, ''));
  const old = createStore(path.join(base, 'user-data'));
  store.getCopies = old.getCopies;
  assert.deepEqual([record().hash, (await fs.stat(copy)).mtimeMs], [undefined, record().mtimeMs], 'otherwise it is the one we made');
  const p = await plan(REFRESH);
  assert.deepEqual([p.jobs, p.summary.located.refreshable, p.summary.located.outdated], [[], 0, 1]);
  assert.equal((await plan({ upload: true })).summary.located.refreshable, 0, 'nor is that offered');
});

test('an earlier copy with tags or a comment from the Finder counts as changed', { skip: process.platform !== 'darwin' && 'only macOS has them' }, async (t) => {
  for (const name of ['com.apple.metadata:_kMDItemUserTags', 'com.apple.metadata:kMDItemFinderComment', 'com.example.note']) {
    const { copy, plan, run } = await setUpUploaded(t);
    const text = await fs.readFile(copy, 'utf8');
    const p = await plan(REFRESH);
    assert.equal(p.jobs.length, 1);
    execFileSync('/usr/bin/xattr', ['-w', name, 'mine', copy]);
    assert.deepEqual([(await run(p)).failed.length, await fs.readFile(copy, 'utf8')], [1, text], name);
    assert.deepEqual([(await plan(REFRESH)).jobs, execFileSync('/usr/bin/xattr', ['-p', name, copy], { encoding: 'utf8' }).trim()], [[], 'mine']);
  }
  const { copy, plan, run } = await setUpUploaded(t);
  execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;0;x;', copy]);
  assert.deepEqual((await run(await plan(REFRESH))).failed, [], 'what the system itself notes does not count');
  assert.match(await fs.readFile(copy, 'utf8'), / at none$/);
});

test('a crash between replacing a copy and noting it: the copy is asked, and the record is put right', async (t) => {
  const { copy, store, root, keyOf, plan, run, record } = await setUpUploaded(t);
  await run(await plan(REFRESH), { onCopied: () => {} }); // never noted
  assert.match(await fs.readFile(copy, 'utf8'), / at none$/);
  assert.equal(record().location, editKey(GATE));
  const p = await plan({ upload: true });
  assert.deepEqual([p.summary.located.outdated, p.repairs.length, p.jobs], [0, 1, []]);
  assert.deepEqual([record().location, record().size, record().hash, record().mtimeMs], ['none', (await fs.stat(copy)).size, undefined, undefined], 'nobody knows for certain that it is ours, so it is never replaced');
  assert.deepEqual([(await plan({ upload: true })).summary.located.outdated, (await plan({ upload: true })).repairs], [0, []]);
  store.setLocations(root, [keyOf('A')], OPERA);
  const later = await plan(REFRESH);
  assert.deepEqual([later.summary.located.outdated, later.jobs], [1, []]);
});

test('a copy of another size that says something else stays outdated, and its record as it is', async (t) => {
  const { copy, plan, record } = await setUpUploaded(t);
  const before = record();
  await fs.writeFile(copy, 'cropped by somebody');
  const p = await plan({ upload: true });
  assert.deepEqual([p.summary.located.outdated, p.repairs, record()], [1, [], before]);
});

test('a copy that changes while its replacement is made is not replaced', async (t) => {
  const { store, root, keyOf, plan, run, read } = await setup(t, { marks: {} });
  await run(await plan({ upload: true }));
  store.setLocations(root, [keyOf('A')], NONE);
  const writeLocation = async (file: string, edit: LocationEdit) => {
    await fakeWrite(file, edit);
    await fs.writeFile(file.replace(/\.part$/, ''), 'edited meanwhile');
  };
  const result = await run(await plan({ upload: true, refreshUploads: true }), { writeLocation });
  assert.deepEqual([result.failed.length, await read('upload/A.HIF')], [1, 'edited meanwhile']);
});

test('an upload in a folder that was chosen earlier is reported, not replaced', async (t) => {
  const { base, store, root, keyOf, settings, plan, run, read } = await setup(t, { marks: {} });
  await run(await plan({ upload: true }));
  store.setLocations(root, [keyOf('A')], NONE);
  settings.uploadDir = path.join(base, 'other');
  const p = await plan({ upload: true, refreshUploads: true });
  assert.deepEqual([p.jobs.length, p.summary.located.outdated, p.summary.located.refreshable], [0, 1, 0]);
  await run(p);
  assert.equal(await read('upload/A.HIF'), `content of A.HIF at ${editKey(GATE)}`);
});

test('a file that was in the upload folder before is not taken for ours', async (t) => {
  const { base, plan, run, read } = await setup(t, { edits: {}, marks: {} });
  await writeFile(path.join(base, 'upload/A.HIF'), 'content of A.HIF');
  await run(await plan({ upload: true }));
  const p = await plan({ upload: true, uploadWithoutLocation: true, refreshUploads: true });
  assert.deepEqual([p.jobs.map((j) => j.name).sort(), p.summary.located.outdated], [['B.HIF', 'C.HIF'], 1]);
  await run(p);
  assert.equal(await read('upload/A.HIF'), 'content of A.HIF');
});

test('which files are deleted from the card does not depend on earlier uploads', async (t) => {
  const { store, root, keyOf, plan, run } = await setup(t, { edits: { A: GATE, B: GATE }, marks: {} });
  await run(await plan({ upload: true }));
  const deletes = async (options: PlanOptions) => (await plan({ ...options, del: true, delUnmarkedRaw: true })).deletes;
  const before = await deletes({ upload: true });
  store.setLocations(root, [keyOf('A')], NONE);
  assert.deepEqual(before.map((d) => path.basename(d.path)), ['A.RAF']);
  assert.deepEqual([await deletes({ upload: true }), await deletes({ upload: true, uploadWithoutLocation: true, refreshUploads: true })], [before, before]);
});

test('free space: there has to be room for a second copy of the largest file that is corrected', async (t) => {
  const { plan, photos } = await setup(t, { marks: {} });
  const { freeBytes } = (await plan({ backup: true })).summary.backup;
  const sizes = (a: number, c: number) => { photos.find((p) => p.name === 'A')!.image!.size = a; photos.find((p) => p.name === 'C')!.image!.size = c; };
  sizes(Math.round(freeBytes! * 0.6), 10); // A gets a location
  assert.deepEqual((await plan({ backup: true })).summary.warnings, ['notEnoughSpace:backup']);
  sizes(10, Math.round(freeBytes! * 0.6)); // C stays as it is
  assert.deepEqual((await plan({ backup: true })).summary.warnings, []);
});

// ---- Dragging ------------------------------------------------------------------------------------------------------

async function setUpDrag(t: TestContext, more: Partial<DragDeps> = {}) {
  const base = await tempDir(t);
  const card = path.join(base, 'card');
  for (const name of ['A.JPG', 'B.JPG']) await writeFile(path.join(card, name), `content of ${name}`);
  const { root, photos } = await scanSource(card);
  photos.sort((a, b) => a.name.localeCompare(b.name));
  const copies = new DragCopies({ folder: path.join(base, 'drag'), onState: () => {}, metaReader: { shiftDates: fakeShift, writeLocation: fakeWrite }, ...more });
  const take = async () => {
    const items = itemsToDrag(photos);
    copies.prepare(items, root);
    await copies.working;
    const taken = (await copies.take(items))!;
    return { missing: taken.missing, texts: await Promise.all(taken.files.map((f) => fs.readFile(f, 'utf8'))) };
  };
  return { card, photos, copies, take };
}

test('drag: the copy has the location; another decision makes another copy; the card stays', async (t) => {
  const { card, photos, copies, take } = await setUpDrag(t);
  photos[0].location = GATE;
  assert.deepEqual(await take(), { missing: 0, texts: [`content of A.JPG at ${editKey(GATE)}`, 'content of B.JPG'] });
  photos[0].location = NONE;
  assert.equal(await copies.take(itemsToDrag(photos)), null, 'the old copy is not handed out');
  assert.deepEqual((await take()).texts[0], 'content of A.JPG at none');
  assert.equal(await fs.readFile(path.join(card, 'A.JPG'), 'utf8'), 'content of A.JPG');
});

test('drag: without location all copies lose it, and switching makes them again', async (t) => {
  let isWithout = true;
  const { photos, copies, take } = await setUpDrag(t, { withoutLocation: () => isWithout });
  photos[0].location = GATE;
  assert.deepEqual((await take()).texts, ['content of A.JPG at none', 'content of B.JPG at none']);
  isWithout = false;
  assert.equal(await copies.take(itemsToDrag(photos)), null);
  assert.deepEqual((await take()).texts, [`content of A.JPG at ${editKey(GATE)}`, 'content of B.JPG']);
});

test('drag: a copy whose location cannot be written or removed is never handed out', async (t) => {
  for (const metaReader of [{ shiftDates: fakeShift }, { shiftDates: fakeShift, writeLocation: async () => { throw new Error('injected'); } }]) {
    const { photos, take } = await setUpDrag(t, { metaReader });
    photos[0].location = NONE;
    assert.deepEqual(await take(), { missing: 1, texts: ['content of B.JPG'] });
  }
});
