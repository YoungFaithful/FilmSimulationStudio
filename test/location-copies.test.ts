/** Changed and removed locations from plan to copy, with a fake in place of ExifTool. The same rules as for corrected times. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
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
import { JPEG, sampleRaf } from './helpers/pictures.js';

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
  const plan = (options: PlanOptions) => {
    applyCaptureTimes(photos, {}, store.getShifts(root));
    return buildPlan({
      root, photos, marks: byKey(marks), settings, options, history: store.getHistory(), copies: store.getCopies(),
      shifts: store.getShifts(root), locations: store.getLocations(root), originalLocation: (key) => originals[key],
    });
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
  assert.deepEqual(p.summary.located, { photos: 2, files: 6, outdated: 0 });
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
  assert.deepEqual(again.summary.located, { photos: 0, files: 0, outdated: 0 });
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
