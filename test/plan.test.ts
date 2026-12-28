import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildPlan, hashFile, type Fsp, type Plan, type PlanInput } from '../src/core/plan.js';
import { scanSource, applyCaptureTimes } from '../src/core/scan.js';
import { toMeta } from '../src/core/meta.js';
import { createStore } from '../src/core/store.js';
import type { Dest, DestFolders, Marks, Mark, PlanOptions } from '../src/shared/types.js';
import { linkFolder, tempDir, writeFile, tree } from './helpers/files.js';

/** Card with: P1 (HIF+RAF), P2 (HIF+RAF), R1 (RAF only), V1 (video) */
async function setup(t: TestContext, files = ['P1.HIF', 'P1.RAF', 'P2.HIF', 'P2.RAF', 'R1.RAF', 'V1.MOV']) {
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  for (const f of files) await writeFile(path.join(root, 'DCIM', f));
  const settings = Object.fromEntries(['backup', 'upload', 'rejects'].map((d) => [`${d}Dir`, path.join(base, d)])) as unknown as DestFolders;
  const { photos } = await scanSource(root);
  const plan = async (options: PlanOptions, marksByName: Record<string, Mark> = {}, extra: Partial<PlanInput> = {}) => {
    const marks: Marks = {};
    for (const p of photos) if (marksByName[p.name]) marks[p.key] = marksByName[p.name];
    return buildPlan({ root, photos, marks, history: {}, settings, options, ...extra });
  };
  return { base, root, settings, photos, plan };
}
const sources = (plan: Plan, dest: Dest) => plan.jobs.filter((j) => j.dest === dest).map((j) => path.basename(j.src)).sort();
const targets = (plan: Plan, dest: Dest) => plan.jobs.filter((j) => j.dest === dest).map((j) => path.basename(j.dst)).sort();
const deleted = (plan: Plan) => plan.deletes.map((d) => path.basename(d.path)).sort();

test('backup: image of every photo not rejected, RAW only when marked or alone, dated folders', async (t) => {
  const { plan, settings } = await setup(t);
  const p = await plan({ backup: true }, { P1: { raw: true } });
  assert.deepEqual(sources(p, 'backup'), ['P1.HIF', 'P1.RAF', 'P2.HIF', 'R1.RAF']);
  assert.ok(p.jobs.every((j) => path.dirname(j.dst) === path.join(settings.backupDir, '2026', '2026-12-24')));
  const { files, images, raws, videos, bytes, skipped, freeBytes, dir } = p.summary.backup;
  assert.deepEqual({ files, images, raws, videos, bytes, skipped, dir },
    { files: 4, images: 2, raws: 2, videos: 0, bytes: 24, skipped: 0, dir: settings.backupDir });
  assert.ok(freeBytes! > 0);
});

test('the folder date follows the capture time', async (t) => {
  const { plan, photos } = await setup(t, ['A.HIF']);
  photos[0].time = new Date(2025, 0, 2, 0, 0, 1).getTime();
  const p = await plan({ backup: true });
  assert.match(p.jobs[0].dst, /2025[\\/]2025-01-02[\\/]A\.HIF$/);
});

test('a shot at 23:30 camera time belongs to that day, although its file is dated the next day', async (t) => {
  const { plan, photos } = await setup(t, ['A.HIF', 'B.HIF']);
  // Camera on +01:00, computer on summer time: the file time reads 00:30 of the following day.
  const nextDay = new Date(2026, 6, 26, 0, 30).getTime();
  for (const p of photos) p.time = p.image!.mtimeMs = nextDay;
  const options = { backup: true, del: true, keepRejects: true };
  const days = async () => (await plan(options, { B: { reject: true } })).jobs.map((j) => path.basename(path.dirname(j.dst)));
  assert.deepEqual(await days(), ['2026-07-26', '2026-07-26'], 'before metadata is known: file time');

  const meta = toMeta({ 'EXIF:DateTimeOriginal': '2026:07:25 23:30:00', 'EXIF:OffsetTimeOriginal': '+01:00' });
  applyCaptureTimes(photos, Object.fromEntries(photos.map((p) => [p.key, meta])));
  assert.deepEqual(await days(), ['2026-07-25', '2026-07-25']);
});

test('videos are included per destination', async (t) => {
  const { plan } = await setup(t);
  const p = await plan({ backup: true, upload: true, backupVideos: true });
  assert.ok(sources(p, 'backup').includes('V1.MOV'));
  assert.ok(!sources(p, 'upload').includes('V1.MOV'));
  assert.ok(sources(await plan({ upload: true, uploadVideos: true }), 'upload').includes('V1.MOV'));
});

test('rejected photos are not copied anywhere; keep wins over a contradictory reject', async (t) => {
  const { plan } = await setup(t, ['P1.HIF', 'P1.RAF', 'P2.HIF']);
  const all = { backup: true, upload: true, del: true };
  const p = await plan(all, { P1: { reject: true, raw: true, edit: true }, P2: { reject: true, keep: true } });
  assert.deepEqual([...new Set(p.jobs.map((j) => path.basename(j.src)))], ['P2.HIF']);
  assert.deepEqual(deleted(p), ['P1.HIF', 'P1.RAF']);
});

test('upload: skips what is in the history, per file', async (t) => {
  const { plan, photos } = await setup(t, ['P1.HIF', 'P1.RAF', 'P2.HIF']);
  const key = photos.find((p) => p.name === 'P1')!.key;
  const p = await plan({ upload: true, uploadAsHeic: true }, { P1: { raw: true } }, { history: { upload: { [key]: ['P1.HIF'] } } });
  assert.deepEqual(sources(p, 'upload'), ['P1.RAF', 'P2.HIF']);
  assert.deepEqual(targets(p, 'upload'), ['P1.RAF', 'P2.HEIC']);
});

test('history of the upload does not affect the backup', async (t) => {
  const { plan, photos } = await setup(t, ['P1.HIF']);
  const p = await plan({ backup: true }, {}, { history: { upload: { [photos[0].key]: ['P1.HIF'] } } });
  assert.equal(p.jobs.length, 1);
});

test('uploadAsHeic renames HIF only', async (t) => {
  const { plan } = await setup(t, ['A.HIF', 'B.JPG', 'C.RAF']);
  assert.deepEqual(targets(await plan({ upload: true, uploadAsHeic: true }), 'upload'), ['A.HEIC', 'B.JPG', 'C.RAF']);
  assert.deepEqual(targets(await plan({ upload: true }), 'upload'), ['A.HIF', 'B.JPG', 'C.RAF']);
});

test('the hand-off to X RAW Studio is gone: old marks and options copy nothing more', async (t) => {
  const { plan, settings } = await setup(t, ['A.HIF', 'A.RAF']);
  const old = { settings: { ...settings, editDir: path.join(settings.backupDir, 'edit') } };
  const p = await plan({ backup: true, edit: true } as PlanOptions, { A: { edit: true } }, old);
  assert.deepEqual([p.blocked, p.jobs.map((j) => [j.dest, j.name])], [[], [['backup', 'A.HIF']]]);
});

test('nothing is deleted without `del`, whatever else is set', async (t) => {
  const { plan } = await setup(t);
  const p = await plan({ backup: true, delUnmarkedRaw: true, keepRejects: true }, { P1: { reject: true } });
  assert.deepEqual(p.deletes, []);
  assert.deepEqual(sources(p, 'rejects'), []);
});

test('del: all files of rejected photos and nothing else', async (t) => {
  const { plan } = await setup(t);
  const p = await plan({ del: true }, { P1: { reject: true }, V1: { reject: true }, P2: { keep: true } });
  assert.deepEqual(deleted(p), ['P1.HIF', 'P1.RAF', 'V1.MOV']);
  assert.deepEqual(p.summary.del, { photos: 2, files: 3, bytes: 18 });
  assert.ok(p.deletes.every((d) => d.reason === 'reject' && d.size && d.mtimeMs));
});

test('delUnmarkedRaw spares marked RAWs, RAWs once flagged for editing and RAW-only photos', async (t) => {
  const { plan } = await setup(t, ['A.HIF', 'A.RAF', 'B.HIF', 'B.RAF', 'C.HIF', 'C.RAF', 'D.HIF', 'D.RAF', 'R.RAF']);
  const p = await plan({ del: true, delUnmarkedRaw: true }, { B: { raw: true }, C: { edit: true }, D: { reject: true } });
  assert.deepEqual(deleted(p), ['A.RAF', 'D.HIF', 'D.RAF']);
  assert.equal(p.deletes.find((d) => d.path.endsWith('A.RAF'))!.reason, 'unmarkedRaw');
});

test('keepRejects copies every file that will be deleted', async (t) => {
  const { plan, settings } = await setup(t);
  const p = await plan({ del: true, delUnmarkedRaw: true, keepRejects: true }, { P1: { reject: true } });
  assert.deepEqual(sources(p, 'rejects'), deleted(p));
  assert.deepEqual(deleted(p), ['P1.HIF', 'P1.RAF', 'P2.RAF']);
  assert.ok(p.jobs.every((j) => path.dirname(j.dst) === path.join(settings.rejectsDir, '2026-12-24')));
  assert.ok(p.deletes.every((d) => d.needsCopy));
});

test('same name and content counts as already there; anything else gets a suffix, also with equal size', async (t) => {
  const { plan, settings } = await setup(t, ['A.HIF', 'B.HIF', 'C.HIF', 'D.HIF']);
  await writeFile(path.join(settings.uploadDir, 'A.HIF')); // same content as the source
  await writeFile(path.join(settings.uploadDir, 'D.HIF'), 'xxxxx'); // same size as the source
  await writeFile(path.join(settings.uploadDir, 'B.HIF'), 'other size');
  await writeFile(path.join(settings.uploadDir, 'C.HIF'), 'other size');
  await writeFile(path.join(settings.uploadDir, 'C (2).HIF'), 'other size');
  const p = await plan({ upload: true });
  assert.deepEqual(targets(p, 'upload'), ['B (2).HIF', 'C (3).HIF', 'D (2).HIF']);
  assert.equal(p.summary.upload.skipped, 1);
  assert.equal(p.summary.upload.files, 3);
});

test('two photos of the same name never share a destination, even with equal size', async (t) => {
  const { plan, settings } = await setup(t, ['100/A.HIF', '101/A.HIF', '102/a.hif']);
  const p = await plan({ upload: true });
  assert.equal(new Set(p.jobs.map((j) => j.dst.toLowerCase())).size, 3);
  // After the copies exist, a second run finds all of them.
  await fs.mkdir(settings.uploadDir);
  for (const j of p.jobs) await fs.copyFile(j.src, j.dst);
  const again = await plan({ upload: true });
  assert.equal(again.jobs.length, 0);
  assert.equal(again.summary.upload.skipped, 3);
  assert.equal((await tree(settings.uploadDir)).length, 3);
});

test('an existing kept reject is still scheduled for verification', async (t) => {
  const { plan, settings } = await setup(t, ['A.HIF']);
  await writeFile(path.join(settings.rejectsDir, '2026-12-24/A.HIF'));
  const p = await plan({ del: true, keepRejects: true }, { A: { reject: true } });
  assert.equal(p.jobs.length, 1);
  assert.equal(p.jobs[0].verifyOnly, true);
  assert.equal(p.summary.rejects.files, 0);
  assert.equal(p.summary.rejects.skipped, 1);
});

test('upload and backup into the same folder copy a file once', async (t) => {
  const { plan, settings } = await setup(t, ['R.RAF']);
  const day = path.join(settings.backupDir, '2026', '2026-12-24');
  const p = await plan({ upload: true, backup: true }, {}, { settings: { ...settings, uploadDir: day } });
  assert.equal(p.jobs.length, 1);
});

test('blocks missing folders and folders on the source, also through a symlink', async (t) => {
  const { base, root, plan, settings } = await setup(t, ['A.HIF']);
  await linkFolder(root, path.join(base, 'link'));
  for (const [backupDir, code] of [
    ['', 'noFolder:backup'], ['relative/path', 'noFolder:backup'],
    ['/Volumes/filmsimulationstudio-no-such-volume/Backup', 'noFolder:backup'],
    [root, 'insideSource:backup'], [path.join(root, 'new', 'folder'), 'insideSource:backup'],
    [path.join(base, 'link', 'Backup'), 'insideSource:backup'],
  ]) {
    const p = await plan({ backup: true }, {}, { settings: { ...settings, backupDir } });
    assert.deepEqual(p.blocked, [code], backupDir);
    assert.deepEqual(p.summary.warnings, [code]);
    assert.deepEqual(p.jobs, []);
  }
  const sibling = await plan({ backup: true }, {}, { settings: { ...settings, backupDir: `${root}-backup` } });
  assert.deepEqual(sibling.blocked, []);
});

test('warns when the disk is too small', async (t) => {
  const { plan, photos } = await setup(t, ['A.HIF']);
  photos[0].image!.size = Number.MAX_SAFE_INTEGER;
  const p = await plan({ backup: true });
  assert.deepEqual(p.summary.warnings, ['notEnoughSpace:backup']);
  assert.deepEqual(p.blocked, []);
});

test('planning is deterministic and changes nothing', async (t) => {
  const { base, plan } = await setup(t);
  const before = await tree(base);
  const run = () => plan({ backup: true, upload: true, del: true, keepRejects: true }, { P1: { reject: true }, P2: { raw: true } });
  const [a, b] = [await run(), await run()];
  for (const p of [a, b]) for (const d of ['backup', 'upload', 'rejects'] as const) p.summary[d].freeBytes = 0;
  assert.deepEqual(a, b);
  assert.deepEqual(await tree(base), before);
  assert.deepEqual((await fs.readdir(base)).sort(), ['card']);
});

test('delUnmarkedRaw spares a RAW that is marked under another source folder', async (t) => {
  const { base, plan, photos } = await setup(t, ['A.HIF', 'A.RAF', 'B.HIF', 'B.RAF', 'C.HIF', 'C.RAF', 'D.HIF', 'D.RAF']);
  const key = (name: string) => photos.find((p) => p.name === name)!.key;
  const store = createStore(path.join(base, 'user-data'));
  store.setMarks('/other', [
    { key: key('A'), mark: { raw: true } }, { key: `${key('B')}|100_FUJI/B.HIF`, mark: { edit: true } },
    { key: key('C'), mark: { reject: true } }, { key: key('D'), mark: { raw: true } },
  ]);
  await store.flush();
  const p = await plan({ del: true, delUnmarkedRaw: true }, { D: { reject: true } }, { isRawWanted: store.rawWantedCheck() });
  assert.deepEqual(deleted(p), ['C.RAF', 'D.HIF', 'D.RAF']);
});

test('a second plan with the same cache reads only files that changed', async (t) => {
  const { plan, settings } = await setup(t, ['A.HIF', 'B.HIF']);
  const copy = await writeFile(path.join(settings.uploadDir, 'A.HIF'));
  await writeFile(path.join(settings.uploadDir, 'B.HIF'));
  const read: string[] = [];
  const extra = { hashes: new Map(), hash: (file: string, fsp: Fsp) => { read.push(file); return hashFile(file, fsp); } };
  const skipped = async () => (await plan({ upload: true }, {}, extra)).summary.upload.skipped;
  assert.deepEqual([await skipped(), read.length], [2, 4]);
  assert.deepEqual([await skipped(), read.length], [2, 4]);
  await writeFile(copy, 'xxxxx', new Date(2026, 11, 25));
  assert.equal(await skipped(), 1);
  assert.deepEqual(read.slice(4), [copy]);
});
