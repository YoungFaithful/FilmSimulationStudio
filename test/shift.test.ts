/** Capture-time correction from plan to copy, with a fake in place of ExifTool. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { scanSource, applyCaptureTimes } from '../src/core/scan.js';
import { buildPlan, type Fsp, type Plan } from '../src/core/plan.js';
import { runPlan, type RunParams } from '../src/core/transfer.js';
import { assertShifted } from '../src/core/meta.js';
import { createStore, type Store } from '../src/core/store.js';
import type { Dest, DestFolders, Mark, PlanOptions } from '../src/shared/types.js';
import { tempDir, writeFile, tree } from './helpers/files.js';

const LATE = new Date(2026, 11, 24, 23, 30);
const CARD = ['A.HIF', 'A.RAF', 'B.HIF'];
const ALL = { backup: true, upload: true, del: true, keepRejects: true };

async function setup(t: TestContext, { shifts = { A: 60 }, marks = { A: { raw: true }, B: { reject: true } } }: { shifts?: Record<string, number>; marks?: Record<string, Mark> } = {}) {
  let store: Store | null = null;
  t.after(() => store?.flush()); // before the folder is removed: the store writes with a delay
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  for (const f of CARD) await writeFile(path.join(root, f), `content of ${f}`, LATE);
  const settings = Object.fromEntries(['backup', 'upload', 'rejects'].map((d) => [`${d}Dir`, path.join(base, d)])) as unknown as DestFolders;
  store = createStore(path.join(base, 'user-data'));
  const { photos } = await scanSource(root);
  const keyOf = (name: string) => photos.find((p) => p.name === name)!.key;
  const byKey = (byName: Record<string, Mark>) => Object.fromEntries(Object.entries(byName).map(([name, value]) => [keyOf(name), value]));
  store.setShifts(root, Object.entries(shifts).map(([name, minutes]) => ({ key: keyOf(name), minutes })));

  const plan = (options: PlanOptions) => {
    applyCaptureTimes(photos, {}, store.getShifts(root));
    return buildPlan({
      root, photos, marks: byKey(marks), settings, options,
      history: store.getHistory(), copies: store.getCopies(), shifts: store.getShifts(root),
    });
  };
  const run = (p: Plan, params: Partial<RunParams> = {}) => runPlan(p, {
    root, allowDelete: true, shiftDates: fakeShift, onCopied: (job) => store.addCopy(job), ...params,
  });
  const assertCardUntouched = async () => {
    assert.deepEqual(await tree(root), CARD);
    for (const f of CARD) {
      assert.equal(await fs.readFile(path.join(root, f), 'utf8'), `content of ${f}`);
      assert.equal((await fs.stat(path.join(root, f))).mtimeMs, LATE.getTime());
    }
  };
  return { base, root, store, photos, settings, keyOf, plan, run, assertCardUntouched };
}

/** Like ExifTool: replaces the file by another one, here of a different size. */
async function fakeShift(file: string, minutes: number) {
  const text = await fs.readFile(file, 'utf8');
  await fs.writeFile(`${file}_exiftool_tmp`, `${text} shifted ${minutes}`, { flag: 'wx' }); // ExifTool also refuses
  await fs.rename(`${file}_exiftool_tmp`, file);
}
const outside = async (base: string) => (await tree(base)).filter((f) => /^(backup|upload|rejects)/.test(f));

test('plan: a shift across midnight changes the day folder, jobs carry the shift, rejects do not', async (t) => {
  const { plan } = await setup(t, { shifts: { A: 60, B: 60 } });
  const p = await plan(ALL);
  const dayOf = (dest: Dest) => [...new Set(p.jobs.filter((j) => j.dest === dest).map((j) => path.basename(path.dirname(j.dst))))];
  assert.deepEqual(dayOf('backup'), ['2026-12-25']);
  assert.deepEqual(dayOf('rejects'), ['2026-12-25']);
  for (const job of p.jobs) {
    assert.deepEqual([job.shiftMin, job.correctedTime],
      job.dest === 'rejects' ? [undefined, undefined] : [60, new Date(2026, 11, 25, 0, 30).getTime()]);
  }
  assert.deepEqual(p.summary.shifted, { photos: 1, files: 4, outdated: 0 });
});

test('plan: `shifts` decides, also when the photos were not updated yet', async (t) => {
  const { root, photos, settings, keyOf } = await setup(t);
  const planWith = async (minutes: number) => (await buildPlan({ root, photos, settings, options: { backup: true }, shifts: { [keyOf('A')]: minutes } })).jobs.find((j) => j.name === 'A.HIF')!;
  assert.match((await planWith(60)).dst, /2026-12-25/);
  applyCaptureTimes(photos, {}, { [keyOf('A')]: 60 });
  assert.match((await planWith(60)).dst, /2026-12-25/);
  assert.match((await planWith(0)).dst, /2026-12-24/);
  assert.equal((await planWith(0)).shiftMin, undefined);
});

test('run: copies are corrected, kept rejects and the card are not', async (t) => {
  const { base, root, store, keyOf, plan, run } = await setup(t);
  const result = await run(await plan(ALL));
  assert.deepEqual([result.copied, result.failed, result.deleted], [5, [], 1]);
  for (const f of ['backup/2026/2026-12-25/A.HIF', 'upload/A.RAF']) {
    assert.equal(await fs.readFile(path.join(base, f), 'utf8'), `content of ${path.basename(f)} shifted 60`);
    assert.equal((await fs.stat(path.join(base, f))).mtimeMs, new Date(2026, 11, 25, 0, 30).getTime());
  }
  assert.equal(await fs.readFile(path.join(base, 'rejects/2026-12-24/B.HIF'), 'utf8'), 'content of B.HIF');
  assert.equal(await fs.readFile(path.join(root, 'A.HIF'), 'utf8'), 'content of A.HIF');
  assert.equal((await fs.stat(path.join(root, 'A.HIF'))).mtimeMs, LATE.getTime());
  const { shiftMin, sourceSize, size } = store.getCopies().backup![keyOf('A')]['A.RAF'];
  assert.deepEqual([shiftMin, sourceSize, size], [60, 16, 27]);
});

test('run: the shift comes after the comparison with the original', async (t) => {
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
  const result = await run(await plan(ALL), { io: { open: open as Fsp['open'] }, shiftDates: async () => { calls += 1; } });
  assert.equal(result.failed.length, 5);
  assert.equal(calls, 0);
  await assertCardUntouched();
});

test('run: without shiftDates a plan with shifted jobs fails before anything is copied', async (t) => {
  const { base, plan, run, assertCardUntouched } = await setup(t);
  const result = await run(await plan(ALL), { shiftDates: undefined as never });
  assert.deepEqual(result.failed, [{ path: '', error: 'shiftUnavailable' }]);
  assert.deepEqual([result.copied, result.deleted], [0, 0]);
  assert.deepEqual(await outside(base), []);
  await assertCardUntouched();
});

test('run: without shifted jobs shiftDates is not needed', async (t) => {
  const { plan, run } = await setup(t, { shifts: { B: 60 } }); // only the rejected photo is shifted
  const result = await run(await plan(ALL), { shiftDates: undefined as never });
  assert.deepEqual([result.failed, result.deleted], [[], 1]);
});

test('run: a failed shift is a failed job, leaves nothing behind and deletes nothing', async (t) => {
  const { base, plan, run, assertCardUntouched } = await setup(t);
  const shiftDates = async (file: string, minutes: number) => {
    if (!file.includes(path.join('upload', 'A.RAF'))) return fakeShift(file, minutes);
    await fs.writeFile(`${file}_exiftool_tmp`, 'half');
    throw new Error('ExifTool failed');
  };
  const result = await run(await plan(ALL), { shiftDates });
  assert.deepEqual(result.failed.map((f) => f.error), ['ExifTool failed']);
  assert.equal(result.deleted, 0);
  assert.deepEqual((await outside(base)).filter((f) => f.startsWith('upload/A.RAF')), []);
  await assertCardUntouched();
});

test('run: leftovers of an interrupted correction do not block the next run', async (t) => {
  const { base, plan, run } = await setup(t);
  await writeFile(path.join(base, 'upload/A.RAF.part'), 'half');
  await writeFile(path.join(base, 'upload/A.RAF.part_exiftool_tmp'), 'half');
  assert.deepEqual((await run(await plan(ALL))).failed, []);
  assert.deepEqual(await tree(path.join(base, 'upload')), ['A.HIF', 'A.RAF']);
});

test('second run: corrected copies are recognised although their size differs', async (t) => {
  const { plan, run } = await setup(t);
  await run(await plan(ALL));
  const again = await plan(ALL);
  assert.deepEqual(again.jobs.filter((j) => j.dest !== 'rejects'), []);
  assert.equal(again.summary.backup.skipped, 2);
  assert.deepEqual(again.summary.shifted, { photos: 0, files: 0, outdated: 0 });
});

test('changing, adding or removing a shift later leaves existing copies alone and reports them', async (t) => {
  for (const [first, then] of [[60, -90], [60, 0], [0, 60]]) {
    const { base, root, store, keyOf, plan, run } = await setup(t, { shifts: { A: first } });
    const options = { backup: true, upload: true };
    await run(await plan(options));
    const before = await outside(base);
    store.setShifts(root, [{ key: keyOf('A'), minutes: then }]);
    const p = await plan(options);
    assert.deepEqual(p.jobs, [], `${first} -> ${then}`);
    assert.equal(p.summary.shifted.outdated, 2); // both backup files; what was staged for upload is history
    await run(p);
    assert.deepEqual(await outside(base), before);
  }
});

test('a recorded copy that is gone, was changed or lies in another folder does not count', async (t) => {
  const { base, settings, plan, run } = await setup(t);
  const options = { backup: true };
  await run(await plan(options));
  const copy = path.join(base, 'backup/2026/2026-12-25/A.HIF');
  await fs.writeFile(copy, 'cut off');
  assert.deepEqual((await plan(options)).jobs.map((j) => path.basename(j.dst)), ['A (2).HIF']);
  await fs.rm(copy);
  assert.deepEqual((await plan(options)).jobs.map((j) => path.basename(j.dst)), ['A.HIF']);
  settings.backupDir = path.join(base, 'new-disk');
  assert.equal((await plan(options)).jobs.length, 2);
});

test('a recorded copy of an original of another size does not count', async (t) => {
  const { root, photos, plan, run, store, settings, keyOf } = await setup(t);
  await run(await plan({ backup: true }));
  const copies = store.getCopies();
  copies.backup![keyOf('A')]['A.RAF'].sourceSize += 1;
  const p = await buildPlan({
    root, photos, settings, copies, shifts: store.getShifts(root), marks: { [keyOf('A')]: { raw: true } }, options: { backup: true },
  });
  assert.deepEqual(p.jobs.filter((j) => j.key === keyOf('A')).map((j) => path.basename(j.dst)), ['A (2).RAF']);
});

test('the check after a correction accepts only the exact shift and unchanged picture data', () => {
  const state = (dates: Record<string, number>, hash: string | null = 'h') => ({ dates: new Map(Object.entries(dates)), hash });
  const before = state({ a: 0, b: 1000 });
  assertShifted(before, state({ a: 3_600_000, b: 3_601_000 }), 60);
  assert.throws(() => assertShifted(before, state({ a: 3_600_000, b: 1000 }), 60), /could not be corrected/);
  assert.throws(() => assertShifted(before, state({ a: 7_200_000, b: 7_201_000 }), 60), /could not be corrected/, 'shifted twice');
  assert.throws(() => assertShifted(before, state({ a: 3_600_000 }), 60), /could not be corrected/);
  assert.throws(() => assertShifted(before, state({ a: 3_600_000, b: 3_601_000 }, 'x'), 60), /damaged/);
  assert.throws(() => assertShifted(state({ a: 0 }, null), state({ a: 3_600_000 }, null), 60), /damaged/, 'no hash is no proof');
});

test('another photo never takes the corrected copy of a photo with the same name for its own', async (t) => {
  const { base, root, settings, store, keyOf, plan, run } = await setup(t);
  await run(await plan({ backup: true }));
  const size = (await fs.stat(path.join(base, 'backup/2026/2026-12-25/A.HIF'))).size;
  // Same name, same day, newer, and exactly as large as the corrected copy.
  await writeFile(path.join(root, 'other/A.HIF'), 'x'.repeat(size), new Date(2026, 11, 25, 9, 0));
  const { photos } = await scanSource(root);
  const p = await buildPlan({ root, photos, settings, options: { backup: true }, copies: store.getCopies(), shifts: { [keyOf('A')]: 60 } });
  assert.deepEqual(p.jobs.filter((j) => j.src.includes('other')).map((j) => path.basename(j.dst)), ['A (2).HIF']);
});
