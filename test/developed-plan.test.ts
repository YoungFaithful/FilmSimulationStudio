/** Backup and clearing of the card with developed pictures next to the originals: a stack goes as a whole or stays. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildPlan, type Fsp, type Plan, type PlanInput } from '../src/core/plan.js';
import { runPlan, type RunParams } from '../src/core/transfer.js';
import type { Dest, DestFolders, Mark, Marks, PlanOptions } from '../src/shared/types.js';
import { scanAll, tempDir, tree, writeFile } from './helpers/files.js';

const BAD = ['DSCF0001.HIF', 'DSCF0001.RAF', 'DSCF0001_acros.JPG', 'DSCF0001_velvia.HIF'];
const GOOD = ['DSCF0002.HIF', 'DSCF0002.RAF', 'DSCF0002_velvia.HIF', 'DSCF0002_velvia_2.HIF'];
const CARD = [...BAD, ...GOOD].map((f) => `DCIM/${f}`).sort();
const REJECT: Record<string, Mark> = { DSCF0001: { reject: true } };

async function setup(t: TestContext) {
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  for (const [i, name] of [...BAD, ...GOOD].entries()) await writeFile(path.join(root, 'DCIM', name), `content of ${name}`, new Date(2026, 11, 24, 18, i));
  const settings = Object.fromEntries(['backup', 'upload', 'rejects'].map((d) => [`${d}Dir`, path.join(base, d)])) as unknown as DestFolders;
  const { photos } = await scanAll(root);
  const plan = (options: PlanOptions, marksByName: Record<string, Mark> = REJECT, extra: Partial<PlanInput> = {}) => buildPlan({
    root, photos, settings, options, marks: Object.fromEntries(photos.map((p) => [p.key, marksByName[p.name]])), ...extra,
  });
  const run = (p: Plan, params?: Partial<RunParams>) => runPlan(p, { root, allowDelete: true, writeLocation: async () => {}, ...params });
  return { base, root, settings, photos, plan, run };
}
const names = (list: { path?: string; src?: string }[]) => list.map((e) => path.basename((e.path || e.src)!)).sort();
const jobsFor = (plan: Plan, dest: Dest) => names(plan.jobs.filter((j) => j.dest === dest));

test('the backup takes the developed pictures of kept photos along, into the day of the shot', async (t) => {
  const { plan, settings } = await setup(t);
  const p = await plan({ backup: true });
  assert.deepEqual(jobsFor(p, 'backup'), ['DSCF0002.HIF', 'DSCF0002_velvia.HIF', 'DSCF0002_velvia_2.HIF']);
  assert.ok(p.jobs.every((j) => path.dirname(j.dst) === path.join(settings.backupDir, '2026/2026-12-24')));
  assert.equal(p.summary.backup.images, 3);
});

test('a RAW-only photo with a developed picture: both go to the backup, only the picture to the upload', async (t) => {
  const { root, settings } = await setup(t);
  await fs.rm(path.join(root, 'DCIM/DSCF0002.HIF'));
  const photos = (await scanAll(root)).photos.filter((p) => p.name === 'DSCF0002')!;
  const p = await buildPlan({ root, photos, settings, options: { backup: true, upload: true, uploadAsHeic: true } });
  assert.deepEqual(jobsFor(p, 'backup'), ['DSCF0002.RAF', 'DSCF0002_velvia.HIF', 'DSCF0002_velvia_2.HIF']);
  assert.deepEqual(p.jobs.filter((j) => j.dest === 'upload').map((j) => path.basename(j.dst)), ['DSCF0002_velvia_2.HEIC']);
});

test('the upload folder gets the newest developed picture instead of the original, once', async (t) => {
  const { plan, photos } = await setup(t);
  assert.deepEqual(jobsFor(await plan({ upload: true }), 'upload'), ['DSCF0002_velvia_2.HIF']);
  const { key, versions } = photos.find((p) => p.name === 'DSCF0002')!;
  const history = (...files: string[]) => ({
    history: { upload: { [key]: files } },
    copies: { upload: { [key]: Object.fromEntries(versions.filter((v) => files.includes(v.name)).map((v) => [v.name, { dst: '/gone', sourceSize: v.size, sourceMtimeMs: v.mtimeMs, size: v.size, shiftMin: 0 }])) } },
  });
  assert.deepEqual(jobsFor(await plan({ upload: true }, REJECT, history('DSCF0002.HIF')), 'upload'), ['DSCF0002_velvia_2.HIF'], 'developed after the last upload');
  assert.deepEqual(jobsFor(await plan({ upload: true }, REJECT, history('DSCF0002_velvia_2.HIF')), 'upload'), []);
});

test('rejecting a photo rejects its whole stack, and every file needs a verified copy, even without the 30-day option', async (t) => {
  const { plan } = await setup(t);
  for (const keepRejects of [true, false]) {
    const p = await plan({ del: true, keepRejects });
    assert.deepEqual([names(p.deletes), jobsFor(p, 'rejects')], [BAD, BAD]);
    assert.ok(p.deletes.every((d) => d.needsCopy));
    assert.deepEqual([p.summary.del.photos, p.summary.del.files, p.summary.keptDeveloped], [1, 4, keepRejects ? 0 : 1]);
  }
});

test('without developed pictures the option decides as before', async (t) => {
  const { root, settings } = await setup(t);
  for (const name of BAD.slice(2)) await fs.rm(path.join(root, 'DCIM', name));
  const { photos } = await scanAll(root);
  const marks: Marks = { [photos.find((p) => p.name === 'DSCF0001')!.key]: { reject: true } };
  const p = await buildPlan({ root, photos, marks, settings, options: { del: true } });
  assert.deepEqual([names(p.deletes), p.jobs, p.deletes.some((d) => d.needsCopy)], [BAD.slice(0, 2), [], false]);
});

test('the RAW a picture was developed from is not cleared as "unmarked"', async (t) => {
  const { root, settings, plan } = await setup(t);
  assert.deepEqual((await plan({ del: true, delUnmarkedRaw: true }, {})).deletes, []);
  for (const name of GOOD.slice(2)) await fs.rm(path.join(root, 'DCIM', name));
  const { photos } = await scanAll(root);
  const p = await buildPlan({ root, photos, settings, options: { del: true, delUnmarkedRaw: true } });
  assert.deepEqual(names(p.deletes), ['DSCF0002.RAF']);
});

test('a confirmed run clears the stack, the verified copies are complete, the other stack stays', async (t) => {
  const { base, root, photos, plan, run } = await setup(t);
  const result = await run(await plan({ backup: true, del: true }));
  assert.deepEqual([result.failed, result.deleted, result.deleteSkipped], [[], 4, []]);
  assert.deepEqual(result.deletedKeys, [photos.find((p) => p.name === 'DSCF0001')!.key]);
  assert.deepEqual(await tree(root), GOOD.map((f) => `DCIM/${f}`));
  for (const name of BAD) assert.equal(await fs.readFile(path.join(base, 'rejects/2026-12-24', name), 'utf8'), `content of ${name}`);
});

for (const victim of BAD) {
  test(`the copy of ${victim} fails: the whole stack stays`, async (t) => {
    const { root, plan, run } = await setup(t);
    const open = async (file: string, flags: string) => {
      const handle = await fs.open(file, flags);
      if (flags === 'wx' && file.endsWith(`${victim}.part`)) handle.write = async () => { throw new Error('injected'); };
      return handle;
    };
    const result = await run(await plan({ del: true }), { io: { open: open as Fsp['open'] } });
    assert.deepEqual([result.failed.length, result.deleted], [1, 0]);
    assert.deepEqual(await tree(root), CARD);
  });

  test(`${victim} changed or vanished after its copy: the whole stack stays`, async (t) => {
    for (const change of [(f: string) => fs.appendFile(f, 'x'), (f: string) => fs.rename(f, `${f}.moved`)]) {
      const { root, plan, run } = await setup(t);
      let unlinked = 0;
      const unlink = async (file: string) => { if (file.startsWith(root)) unlinked += 1; return fs.unlink(file); };
      const result = await run(await plan({ del: true }), { beforeDelete: () => change(path.join(root, 'DCIM', victim)), io: { unlink: unlink as Fsp['unlink'] } });
      assert.deepEqual([result.deleted, unlinked, result.deletedKeys, result.deleteSkipped.length], [0, 0, [], 1]);
      assert.equal((await tree(root)).length, CARD.length);
    }
  });

  test(`no verified copy of ${victim}: the whole stack stays`, async (t) => {
    const { root, plan, run } = await setup(t);
    const p = await plan({ del: true });
    p.jobs = p.jobs.filter((j) => j.name !== victim); // as if the plan had been wrong
    const result = await run(p);
    assert.deepEqual([result.deleted, result.deleteSkipped.map((s) => [path.basename(s.path), s.reason])], [0, [[victim, 'noCopy']]]);
    assert.deepEqual(await tree(root), CARD);
  });
}

test('a corrected capture time goes into the copies of the whole stack, not into the card', async (t) => {
  const { root, plan, photos, run } = await setup(t);
  const { key } = photos.find((p) => p.name === 'DSCF0002')!;
  const p = await plan({ backup: true }, REJECT, { shifts: { [key]: 60 } });
  assert.deepEqual([...new Set(p.jobs.map((j) => j.shiftMin))], [60]);
  assert.equal(new Set(p.jobs.map((j) => j.correctedTime)).size, 1);
  const shifted: string[] = [];
  assert.deepEqual((await run(p, { shiftDates: async (file) => { shifted.push(file); } })).failed, []);
  assert.ok(shifted.length === 3 && shifted.every((file) => !file.startsWith(root)));
  assert.deepEqual(await tree(root), CARD);
});
