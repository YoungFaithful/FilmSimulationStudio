import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { OLD_REJECTS_LIST } from '../src/core/legacy.js';
import { buildPlan, type Delete, type Fsp } from '../src/core/plan.js';
import { scanSource } from '../src/core/scan.js';
import { runPlan, purgeOldRejects, type RunParams } from '../src/core/transfer.js';
import type { DestFolders, Mark, PlanOptions, Progress } from '../src/shared/types.js';
import { linkFile, linkFolder, noFolderPermissions, tempDir, writeFile, tree, DEFAULT_TIME } from './helpers/files.js';

const NOW = new Date(2026, 11, 27, 12);
const ALL = { backup: true, upload: true, del: true, keepRejects: true };
const CARD = ['DCIM/BAD.HIF', 'DCIM/BAD.RAF', 'DCIM/GOOD.HIF', 'DCIM/GOOD.RAF'];

/** Card with a rejected and a kept photo, plus a runner that records every unlink below the card. */
async function setup(t: TestContext, options: PlanOptions = ALL, marksByName: Record<string, Mark> = { BAD: { reject: true }, GOOD: { raw: true } }) {
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  for (const f of CARD) await writeFile(path.join(root, f), `content of ${f}`);
  const settings = Object.fromEntries(['backup', 'upload', 'rejects'].map((d) => [`${d}Dir`, path.join(base, d)])) as unknown as DestFolders;
  const { photos } = await scanSource(root);
  const marks = Object.fromEntries(photos.map((p) => [p.key, marksByName[p.name]]));
  const plan = await buildPlan({ root, photos, marks, settings, options });
  const unlinked: string[] = [];
  const run = ({ io = {}, ...params }: Partial<RunParams> = {}) => runPlan(plan, {
    root,
    allowDelete: true,
    now: NOW,
    ...params,
    io: {
      ...io,
      unlink: async (target) => {
        const file = target as string;
        if (file.startsWith(root + path.sep)) unlinked.push(path.relative(root, file).split(path.sep).join('/'));
        return (io.unlink || fs.unlink)(file);
      },
    },
  });
  const assertCardUntouched = async () => {
    assert.deepEqual(unlinked, [], 'no source file may be unlinked');
    assert.deepEqual(await tree(root), CARD);
    for (const f of CARD) assert.equal(await fs.readFile(path.join(root, f), 'utf8'), `content of ${f}`);
  };
  return { base, root, settings, photos, plan, run, unlinked, assertCardUntouched };
}

type Sabotage = (handle: FileHandle, file: string) => void;
/** fs.open whose handles for new files are changed by `sabotage(handle, path)`. */
const openWith = (sabotage: Sabotage) => (async (file: string, flags: string) => {
  const handle = await fs.open(file, flags);
  if (flags === 'wx') sabotage(handle, file);
  return handle;
}) as Fsp['open'];
const fail = (code: string) => Object.assign(new Error(`${code}: injected`), { code });

test('copies, verifies, keeps the time stamp, then deletes the rejected photo', async (t) => {
  const { base, root, photos, run, unlinked } = await setup(t);
  const copiedJobs: string[] = [];
  const progress: Progress[] = [];
  const result = await run({ onCopied: (j) => { copiedJobs.push(`${j.dest}:${j.name}`); }, onProgress: (p) => { progress.push(p); } });
  assert.deepEqual(result, {
    copied: 6, skipped: 0, failed: [], deleted: 2, deleteSkipped: [],
    deletedKeys: [photos.find((p) => p.name === 'BAD')!.key], aborted: false,
  });
  assert.deepEqual(unlinked.sort(), ['DCIM/BAD.HIF', 'DCIM/BAD.RAF']);
  assert.deepEqual(await tree(base), [
    'backup/2026/2026-12-24/GOOD.HIF', 'backup/2026/2026-12-24/GOOD.RAF',
    'card/DCIM/GOOD.HIF', 'card/DCIM/GOOD.RAF',
    'rejects/2026-12-24/.filmsimulationstudio-rejects', 'rejects/2026-12-24/BAD.HIF', 'rejects/2026-12-24/BAD.RAF',
    'upload/GOOD.HIF', 'upload/GOOD.RAF',
  ]);
  const copy = path.join(base, 'backup/2026/2026-12-24/GOOD.HIF');
  assert.equal(await fs.readFile(copy, 'utf8'), 'content of DCIM/GOOD.HIF');
  assert.equal((await fs.stat(copy)).mtimeMs, DEFAULT_TIME.getTime());
  assert.equal(copiedJobs.length, 6);
  assert.equal((await tree(root)).length, 2);

  const copying = progress.filter((p) => p.phase === 'copy').at(-1)!;
  assert.equal(copying.bytesDone, copying.bytesTotal);
  assert.equal(copying.filesDone, 6);
  assert.equal(progress.at(-1)!.phase, 'delete');
  assert.ok(progress.every((p, i) => !i || p.phase !== progress[i - 1].phase || p.bytesDone >= progress[i - 1].bytesDone));
});

test('files larger than one chunk are copied completely', async (t) => {
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  const content = Buffer.alloc(9 * 1024 * 1024 + 7, 'filmsimulationstudio');
  await writeFile(path.join(root, 'A.HIF'), content);
  const { photos } = await scanSource(root);
  const plan = await buildPlan({ root, photos, settings: { uploadDir: path.join(base, 'up') }, options: { upload: true } });
  const result = await runPlan(plan, { root, allowDelete: false });
  assert.equal(result.copied, 1);
  assert.ok(content.equals(await fs.readFile(path.join(base, 'up/A.HIF'))));
});

test('allowDelete must be exactly true', async (t) => {
  const { run, assertCardUntouched } = await setup(t);
  assert.equal((await run({ allowDelete: 1 as unknown as boolean })).deleted, 0);
  assert.equal((await run({ allowDelete: undefined as unknown as boolean })).deleted, 0);
  await assertCardUntouched();
});

const failures: Record<string, Sabotage> = {
  'corrupted copy': (handle) => {
    const write = handle.write.bind(handle);
    handle.write = ((buf: Buffer, off: number, len: number) => write(Buffer.alloc(len, 0x58), 0, len)) as FileHandle['write'];
  },
  'disk full': (handle) => { handle.write = async () => { throw fail('ENOSPC'); }; },
  'failing sync': (handle) => { handle.sync = async () => { throw fail('EIO'); }; },
  'failing time stamp': (handle) => { handle.utimes = async () => { throw fail('EPERM'); }; },
};
for (const [name, sabotage] of Object.entries(failures)) {
  test(`${name}: reported, no leftovers, nothing deleted`, async (t) => {
    const { base, run, assertCardUntouched } = await setup(t);
    const result = await run({ io: { open: openWith(sabotage) } });
    assert.equal(result.failed.length, 6);
    assert.equal(result.copied, 0);
    assert.equal(result.deleted, 0);
    await assertCardUntouched();
    assert.deepEqual((await tree(base)).filter((f) => !f.startsWith('card/')), []);
  });

  test(`${name} of a single file is enough to delete nothing`, async (t) => {
    const { run, assertCardUntouched } = await setup(t);
    const onlyOne: Sabotage = (handle, file) => { if (file.includes(path.join('upload', 'GOOD.RAF'))) sabotage(handle, file); };
    const result = await run({ io: { open: openWith(onlyOne) } });
    assert.equal(result.failed.length, 1);
    assert.equal(result.copied, 5);
    assert.equal(result.deleted, 0);
    await assertCardUntouched();
  });
}

test('partial writes are completed', async (t) => {
  const { run } = await setup(t);
  const oneByte: Sabotage = (handle) => {
    const write = handle.write.bind(handle);
    handle.write = ((buf: Buffer, off: number) => write(buf, off, 1)) as FileHandle['write'];
  };
  const result = await run({ io: { open: openWith(oneByte) } });
  assert.deepEqual([result.copied, result.failed.length], [6, 0]);
});

test('source that disappeared or changed since the scan fails the run', async (t) => {
  for (const change of [
    (f: string) => fs.rename(f, `${f}.moved`),
    (f: string) => fs.writeFile(f, 'longer content than before, really'),
    (f: string) => fs.utimes(f, new Date(), new Date()),
  ]) {
    const { root, run, unlinked } = await setup(t);
    await change(path.join(root, 'DCIM/GOOD.RAF'));
    const result = await run();
    assert.ok(result.failed.length > 0);
    assert.equal(result.deleted, 0);
    assert.deepEqual(unlinked, []);
  }
});

test('history that cannot be written prevents deletion', async (t) => {
  const { run, assertCardUntouched } = await setup(t);
  const result = await run({ onCopied: () => { throw new Error('history'); } });
  assert.equal(result.deleted, 0);
  await assertCardUntouched();
});

test('abort before, during and after copying: nothing deleted', async (t) => {
  for (const abortAfter of [0, 1, 6]) {
    const { run, assertCardUntouched } = await setup(t);
    const controller = new AbortController();
    let count = 0;
    if (!abortAfter) controller.abort();
    const onCopied = () => { count += 1; if (count === abortAfter) controller.abort(); };
    const result = await run({ signal: controller.signal, onCopied });
    assert.equal(result.aborted, true);
    assert.equal(result.copied, abortAfter);
    assert.equal(result.deleted, 0);
    await assertCardUntouched();
  }
});

test('abort after the last copy is reported even when nothing was to be deleted', async (t) => {
  const { plan, run } = await setup(t);
  const controller = new AbortController();
  let left = plan.jobs.length;
  const result = await run({ allowDelete: false, signal: controller.signal, onCopied: () => { if (!--left) controller.abort(); } });
  assert.equal(result.copied, 6);
  assert.equal(result.aborted, true);
});

test('abort before deletion: the deletion stage does not even look at the source', async (t) => {
  const { root, plan, run, assertCardUntouched } = await setup(t);
  const controller = new AbortController();
  let left = plan.jobs.length;
  const deletes = plan.deletes;
  let started = false;
  Object.defineProperty(plan, 'deletes', { get() { started = true; return deletes; } });
  const checked: string[] = [];
  const lstat = async (file: string) => { if (file.startsWith(root)) checked.push(file); return fs.lstat(file); };
  await run({ signal: controller.signal, io: { lstat: lstat as Fsp['lstat'] }, onCopied: () => { if (!--left) controller.abort(); } });
  assert.equal(started, false);
  assert.deepEqual(checked, []);
  await assertCardUntouched();
});

test('abort while deleting finishes the pair and leaves the next photo alone', async (t) => {
  const { run, unlinked, photos } = await setup(t, { del: true }, { BAD: { reject: true }, GOOD: { reject: true } });
  const controller = new AbortController();
  const result = await run({ signal: controller.signal, onProgress: (p) => { if (p.phase === 'delete') controller.abort(); } });
  assert.equal(result.deleted, 2);
  assert.equal(new Set(unlinked.map((f) => path.parse(f).name)).size, 1);
  assert.deepEqual(result.deletedKeys, [photos[0].key]);
  assert.equal(result.aborted, true);
});

test('a blocked plan does nothing at all', async (t) => {
  const { plan, run, assertCardUntouched, base } = await setup(t);
  plan.blocked.push('noFolder:backup');
  const result = await run();
  assert.deepEqual(result.failed, [{ path: '', error: 'noFolder:backup' }]);
  await assertCardUntouched();
  assert.deepEqual(await fs.readdir(base), ['card']);
});

test('never overwrites a file that appeared after planning', async (t) => {
  const { base, run, assertCardUntouched } = await setup(t);
  const theirs = await writeFile(path.join(base, 'upload/GOOD.HIF'), 'somebody else');
  const result = await run();
  assert.equal(result.failed.length, 1);
  assert.equal(await fs.readFile(theirs, 'utf8'), 'somebody else');
  await assertCardUntouched();
});

for (const hardLinks of [true, false]) {
  test(`never overwrites a file that appears during the copy (hard links: ${hardLinks})`, async (t) => {
    const { base, run, assertCardUntouched } = await setup(t);
    const theirs = path.join(base, 'upload/GOOD.RAF');
    const appear: Sabotage = (handle, file) => {
      if (file !== `${theirs}.part`) return;
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { await writeFile(theirs, 'somebody else'); return sync(); };
    };
    const io: Partial<Fsp> = { open: openWith(appear) };
    if (!hardLinks) io.link = async () => { throw fail('ENOTSUP'); };
    const result = await run({ io });
    assert.equal(result.failed.length, 1);
    assert.equal(await fs.readFile(theirs, 'utf8'), 'somebody else');
    await assertCardUntouched();
  });
}

test('works on file systems without hard links', async (t) => {
  const { run, base } = await setup(t);
  const result = await run({ io: { link: async () => { throw fail('ENOTSUP'); } } });
  assert.deepEqual([result.copied, result.deleted, result.failed.length], [6, 2, 0]);
  assert.ok(!(await tree(base)).some((f) => f.endsWith('.part')));
});

test('an identical file that is already there is verified and skipped', async (t) => {
  const { base, run } = await setup(t);
  await writeFile(path.join(base, 'upload/GOOD.HIF'), 'content of DCIM/GOOD.HIF');
  const result = await run();
  assert.deepEqual([result.copied, result.skipped, result.failed.length, result.deleted], [5, 1, 0, 2]);
});

test('stale .part files are replaced, other files next to them stay', async (t) => {
  const { base, run } = await setup(t);
  await writeFile(path.join(base, 'upload/GOOD.HIF.part'), 'half');
  await writeFile(path.join(base, 'upload/OTHER.HIF.part'), 'not part of this run');
  const result = await run();
  assert.deepEqual([result.copied, result.failed.length, result.deleted], [6, 0, 2]);
  assert.deepEqual(await tree(path.join(base, 'upload')), ['GOOD.HIF', 'GOOD.RAF', 'OTHER.HIF.part']);
});

test('a .part file on the source is never removed, not even through a symlink', async (t) => {
  for (const viaLink of [false, true]) {
    const { base, root, plan, run, unlinked } = await setup(t);
    const part = await writeFile(path.join(root, 'DCIM/X.HIF.part'), 'on the card');
    await linkFolder(path.join(root, 'DCIM'), path.join(base, 'link'));
    plan.jobs[0].dst = path.join(viaLink ? path.join(base, 'link') : path.join(root, 'DCIM'), 'X.HIF');
    const result = await run();
    assert.equal(result.failed.length, 1);
    assert.deepEqual([result.copied, result.deleted], [0, 0]);
    assert.deepEqual(unlinked, []);
    assert.equal(await fs.readFile(part, 'utf8'), 'on the card');
  }
});

test('kept reject of equal size but different content: the photo gets a copy of its own', async (t) => {
  const { settings, plan, root, photos } = await setup(t);
  const day = path.join(settings.rejectsDir, '2026-12-24');
  await writeFile(path.join(day, 'BAD.HIF'), 'CONTENT OF DCIM/BAD.HIF');
  const bad = photos.find((p) => p.name === 'BAD')!;
  const fresh = await buildPlan({ root, photos, marks: { [bad.key]: { reject: true } }, settings, options: ALL });
  const result = await runPlan(fresh, { root, allowDelete: true });
  assert.deepEqual([result.failed, result.deleted], [[], plan.deletes.length]);
  assert.equal(await fs.readFile(path.join(day, 'BAD.HIF'), 'utf8'), 'CONTENT OF DCIM/BAD.HIF');
  assert.equal(await fs.readFile(path.join(day, 'BAD (2).HIF'), 'utf8'), 'content of DCIM/BAD.HIF');
});

test('kept reject that changes between plan and run: nothing deleted', async (t) => {
  const { settings, root, photos } = await setup(t);
  const kept = await writeFile(path.join(settings.rejectsDir, '2026-12-24/BAD.HIF'), 'content of DCIM/BAD.HIF');
  const bad = photos.find((p) => p.name === 'BAD')!;
  const fresh = await buildPlan({ root, photos, marks: { [bad.key]: { reject: true } }, settings, options: ALL });
  assert.ok(fresh.jobs.some((j) => j.verifyOnly));
  await writeFile(kept, 'CONTENT OF DCIM/BAD.HIF');
  const result = await runPlan(fresh, { root, allowDelete: true });
  assert.equal(result.failed.length, 1);
  assert.equal(result.deleted, 0);
  assert.deepEqual(await tree(root), CARD);
});

/** Each returns the folder to open as source and the rejects folder; both lead to the same BAD.HIF. */
const sameFile: Record<string, (base: string) => Promise<{ root: string; rejectsDir?: string }>> = {
  'the source is a day folder of the kept rejects': async (base) => ({ root: path.join(base, 'Rejects/2026-12-24') }),
  'the source is a symlink to such a day folder': async (base) => {
    await linkFolder(path.join(base, 'Rejects/2026-12-24'), path.join(base, 'link'));
    return { root: path.join(base, 'link') };
  },
  'the day folder of the kept rejects is a symlink to the source': async (base) => {
    await fs.mkdir(path.join(base, 'other'));
    await linkFolder(path.join(base, 'Rejects/2026-12-24'), path.join(base, 'other/2026-12-24'));
    return { root: path.join(base, 'Rejects/2026-12-24'), rejectsDir: path.join(base, 'other') };
  },
  'the rejects folder is spelled in other letter case': async (base) => ({
    root: path.join(base, 'Rejects/2026-12-24'), rejectsDir: path.join(base, 'REJECTS'),
  }),
  'the kept reject is a hard link to the source': async (base) => {
    await fs.mkdir(path.join(base, 'other/2026-12-24'), { recursive: true });
    await fs.link(path.join(base, 'Rejects/2026-12-24/BAD.HIF'), path.join(base, 'other/2026-12-24/BAD.HIF'));
    return { root: path.join(base, 'Rejects/2026-12-24'), rejectsDir: path.join(base, 'other') };
  },
};
for (const [name, arrange] of Object.entries(sameFile)) {
  test(`a photo is never its own copy: ${name}`, async (t) => {
    const base = await tempDir(t);
    const original = await writeFile(path.join(base, 'Rejects/2026-12-24/BAD.HIF'));
    const { root, rejectsDir = path.join(base, 'Rejects') } = await arrange(base);
    if (!(await fs.stat(rejectsDir).catch(() => null))) return t.skip('case-sensitive file system');
    const { photos } = await scanSource(root);
    const plan = await buildPlan({
      root, photos, marks: { [photos[0].key]: { reject: true } }, settings: { rejectsDir }, options: { del: true, keepRejects: true },
    });
    const result = await runPlan(plan, { root, allowDelete: true });
    assert.equal(result.failed.length, 1);
    assert.equal(result.deleted, 0);
    assert.equal(await fs.readFile(original, 'utf8'), 'BAD.HIF');
  });
}

test('a day folder that is a symlink into the source gets no copies', async (t) => {
  const { base, root, run, unlinked } = await setup(t);
  await fs.mkdir(path.join(root, 'EMPTY'));
  await fs.mkdir(path.join(base, 'backup/2026'), { recursive: true });
  await linkFolder(path.join(root, 'EMPTY'), path.join(base, 'backup/2026/2026-12-24'));
  const result = await run();
  assert.deepEqual([result.failed.length, result.deleted, unlinked], [2, 0, []]);
  assert.deepEqual(await tree(root), CARD);
});

test('one missing reject copy is enough to keep the pair', async (t) => {
  const { plan, run, assertCardUntouched } = await setup(t);
  plan.jobs = plan.jobs.filter((j) => !(j.dest === 'rejects' && j.kind === 'raw'));
  const result = await run();
  assert.deepEqual(result.deleteSkipped.map((d) => [path.basename(d.path), d.reason]), [['BAD.RAF', 'noCopy']]);
  await assertCardUntouched();
});

test('a delete that needs a copy is refused when the plan holds no such copy', async (t) => {
  const { plan, run, assertCardUntouched } = await setup(t);
  plan.jobs = plan.jobs.filter((j) => j.dest !== 'rejects');
  const result = await run();
  assert.deepEqual(result.deleteSkipped.map((d) => d.reason), ['noCopy']);
  await assertCardUntouched();
});

const DEL_ONLY = { del: true };

/** Every way in which one file of the pair can fail the check. The other file must then stay as well. */
const obstacles: Record<string, ((file: string) => Promise<unknown>)[]> = {
  changed: [
    (file) => writeFile(file, 'another size'),
    (file) => fs.utimes(file, new Date(), new Date()),
  ],
  missing: [(file) => fs.rm(file)],
  notAFile: [
    async (file) => { await fs.rename(file, `${file}.real`); if (!(await linkFile(`${file}.real`, file))) await fs.mkdir(file); },
    async (file) => { await fs.rm(file); await fs.mkdir(file); },
  ],
};
for (const [reason, changes] of Object.entries(obstacles)) {
  test(`all or nothing: one file ${reason} keeps the whole pair, reported once`, async (t) => {
    for (const change of changes) {
      for (const name of ['BAD.HIF', 'BAD.RAF']) {
        const { root, run, unlinked } = await setup(t, DEL_ONLY);
        const file = path.join(root, 'DCIM', name);
        await change(file);
        const result = await run();
        assert.deepEqual(result.deleteSkipped, [{ path: file, reason }]);
        assert.deepEqual([result.deleted, result.deletedKeys, unlinked], [0, [], []]);
      }
    }
  });
}

test('all or nothing applies per photo: another rejected photo is still deleted', async (t) => {
  const { root, run, unlinked, photos } = await setup(t, DEL_ONLY, { BAD: { reject: true }, GOOD: { reject: true } });
  await fs.utimes(path.join(root, 'DCIM/BAD.RAF'), new Date(), new Date());
  const result = await run();
  assert.deepEqual(unlinked.sort(), ['DCIM/GOOD.HIF', 'DCIM/GOOD.RAF']);
  assert.deepEqual(result.deletedKeys, [photos.find((p) => p.name === 'GOOD')!.key]);
  assert.equal(result.deleteSkipped.length, 1);
});

test('a card that refuses the first unlink keeps the pair', async (t) => {
  const { root, run } = await setup(t, DEL_ONLY);
  const result = await run({ io: { unlink: async () => { throw fail('EIO'); } } });
  assert.deepEqual(result.deleteSkipped.map((d) => d.reason), ['error:EIO']);
  assert.deepEqual([result.deleted, result.deletedKeys], [0, []]);
  assert.deepEqual(await tree(root), CARD);
});

test('a file that changes after the pair was checked is not unlinked', async (t) => {
  const { root, run, unlinked } = await setup(t, DEL_ONLY);
  const raw = path.join(root, 'DCIM/BAD.RAF');
  const unlink = async (file: string) => {
    if (file.endsWith('BAD.HIF')) await fs.utimes(raw, new Date(), new Date());
    return fs.unlink(file);
  };
  const result = await run({ io: { unlink: unlink as Fsp['unlink'] } });
  assert.deepEqual(result.deleteSkipped, [{ path: raw, reason: 'changed' }]);
  assert.deepEqual([result.deleted, result.deletedKeys, unlinked], [1, [], ['DCIM/BAD.HIF']]);
  assert.equal(await fs.readFile(raw, 'utf8'), 'content of DCIM/BAD.RAF');
});

test('re-check: path outside the source, directly, by "..", or through a symlinked folder', async (t) => {
  const { base, root, plan, run } = await setup(t, DEL_ONLY);
  const outside = await writeFile(path.join(base, 'private/A.HIF'), 'mine');
  await linkFolder(path.join(base, 'private'), path.join(root, 'linked'));
  const { size, mtimeMs } = await fs.stat(outside);
  const item: Omit<Delete, 'key' | 'path'> = { size, mtimeMs, reason: 'reject', needsCopy: false };
  plan.deletes = [
    { ...item, key: 'a', path: outside },
    { ...item, key: 'b', path: `${root}/../private/A.HIF` },
    { ...item, key: 'c', path: path.join(root, 'linked/A.HIF') },
  ];
  const result = await run();
  assert.deepEqual(result.deleteSkipped.map((d) => d.reason), ['outsideSource', 'outsideSource', 'outsideSource']);
  assert.equal(await fs.readFile(outside, 'utf8'), 'mine');
});

test('a locked file keeps the whole pair and is reported', async (t) => {
  const { root, run, unlinked } = await setup(t, DEL_ONLY);
  await fs.chmod(path.join(root, 'DCIM/BAD.RAF'), 0o444);
  const result = await run();
  assert.deepEqual(result.deleteSkipped, [{ path: path.join(root, 'DCIM/BAD.RAF'), reason: 'readOnly' }]);
  assert.deepEqual([result.deleted, result.deletedKeys, unlinked], [0, [], []]);
});

test('read-only attribute as on Windows: only the mode shows it, access() and unlink() would succeed', async (t) => {
  const { run, assertCardUntouched } = await setup(t, DEL_ONLY);
  const lstat = async (file: string) => {
    const st = await fs.lstat(file);
    if (file.endsWith('BAD.RAF')) st.mode &= ~0o222;
    return st;
  };
  const result = await run({ io: { lstat: lstat as Fsp['lstat'], access: async () => {} } });
  assert.deepEqual(result.deleteSkipped.map((d) => d.reason), ['readOnly']);
  await assertCardUntouched();
});

test('a write-protected card: every photo is reported once', async (t) => {
  const { run, assertCardUntouched } = await setup(t, DEL_ONLY, { BAD: { reject: true }, GOOD: { reject: true } });
  const result = await run({ io: { access: async () => { throw fail('EROFS'); } } });
  assert.deepEqual(result.deleteSkipped.map((d) => d.reason), ['readOnly', 'readOnly']);
  await assertCardUntouched();
});

test('unmarked RAWs are single files: a locked one does not hold back the others', async (t) => {
  const { root, run, unlinked } = await setup(t, { del: true, delUnmarkedRaw: true }, {});
  await fs.chmod(path.join(root, 'DCIM/BAD.RAF'), 0o444);
  const result = await run();
  assert.deepEqual(unlinked, ['DCIM/GOOD.RAF']);
  assert.equal(result.deleteSkipped.length, 1);
});

test('a kept photo that lost its unmarked RAW is not reported as deleted', async (t) => {
  const { run, unlinked } = await setup(t, { del: true, delUnmarkedRaw: true }, {});
  const result = await run();
  assert.deepEqual(unlinked.sort(), ['DCIM/BAD.RAF', 'DCIM/GOOD.RAF']);
  assert.deepEqual(result.deletedKeys, []);
});

test('purge counts from the day a file was put aside, not from the day of the photo', async (t) => {
  const dir = await tempDir(t);
  const LIST = '.filmsimulationstudio-rejects';
  const entry = (name: string, since: string) => `${JSON.stringify({ name, since, size: name.length, mtimeMs: DEFAULT_TIME.getTime() })}\n`;
  const put = async (folder: string, names: string[], list?: string) => {
    for (const name of names) await writeFile(path.join(dir, folder, name));
    if (list) await writeFile(path.join(dir, folder, LIST), list);
  };
  await put('2020-01-01', ['OLD.HIF', 'NEW.HIF'], entry('OLD.HIF', '2026-11-26') + entry('NEW.HIF', '2026-11-27')); // 31 and 30 days
  await put('2020-01-02', ['A.HIF'], entry('A.HIF', '2026-01-01') + entry('A.HIF', '2026-12-20') + entry('A.HIF', '2026-02-01')); // latest counts
  await put('2020-01-03', ['A.HIF', '.DS_Store'], `${entry('A.HIF', '2026-01-01')}{"name":"cut o`);
  await put('2020-01-04', ['A.HIF', 'user.txt'], entry('A.HIF', '2026-01-01'));
  await put('2020-01-05', ['B.HIF']); // an archive, not ours
  await put('2020-01-06', ['A.HIF'], entry('../2020-01-05/B.HIF', '2026-01-01') + entry('..', '2026-01-01') + entry('A.HIF', 'x'));
  await put('other', ['A.HIF'], entry('A.HIF', '2026-01-01'));

  const purged = await purgeOldRejects(dir, NOW);
  assert.deepEqual(purged.map((p) => path.basename(p)).sort(), ['2020-01-01', '2020-01-03', '2020-01-04']);
  assert.deepEqual(await tree(dir), [
    `2020-01-01/${LIST}`, '2020-01-01/NEW.HIF', `2020-01-02/${LIST}`, '2020-01-02/A.HIF', '2020-01-04/user.txt',
    '2020-01-05/B.HIF', `2020-01-06/${LIST}`, '2020-01-06/A.HIF', `other/${LIST}`, 'other/A.HIF',
  ]);
  assert.equal((await fs.readdir(dir)).includes('2020-01-03'), false);
  assert.deepEqual((await purgeOldRejects(dir, new Date(2027, 5, 1))).map((p) => path.basename(p)).sort(), ['2020-01-01', '2020-01-02']);
  assert.deepEqual(await purgeOldRejects(path.join(dir, 'missing'), NOW), []);
  assert.deepEqual(await purgeOldRejects('', NOW), []);
});

test('purge reads the list of version 0.1.0 as well and replaces it', async (t) => {
  const dir = await tempDir(t);
  const LIST = '.filmsimulationstudio-rejects';
  const entry = (name: string, since: string) => `${JSON.stringify({ name, since, size: name.length, mtimeMs: DEFAULT_TIME.getTime() })}\n`;
  for (const file of ['2020-01-01/OLD.HIF', '2020-01-01/NEW.HIF', '2020-01-01/AGAIN.HIF', '2020-01-02/OLD.HIF']) {
    await writeFile(path.join(dir, file));
  }
  await writeFile(path.join(dir, '2020-01-01', OLD_REJECTS_LIST), entry('OLD.HIF', '2026-01-01') + entry('NEW.HIF', '2026-12-20') + entry('AGAIN.HIF', '2026-01-01'));
  await writeFile(path.join(dir, '2020-01-01', LIST), entry('AGAIN.HIF', '2026-12-20')); // put aside again since
  await writeFile(path.join(dir, '2020-01-02', OLD_REJECTS_LIST), entry('OLD.HIF', '2026-01-01'));

  assert.equal((await purgeOldRejects(dir, NOW)).length, 2);
  assert.deepEqual(await tree(dir), [`2020-01-01/${LIST}`, '2020-01-01/AGAIN.HIF', '2020-01-01/NEW.HIF']);
  assert.deepEqual(await fs.readdir(dir), ['2020-01-01']);
  await purgeOldRejects(dir, new Date(2027, 5, 1));
  assert.deepEqual(await fs.readdir(dir), []);
});

test('a reject listed by version 0.1.0 starts its 30 days over when it is put aside again', async (t) => {
  const { root, settings, photos, run } = await setup(t);
  const day = path.join(settings.rejectsDir, '2026-12-24');
  await run({ allowDelete: false, now: new Date(2026, 9, 1) });
  await fs.rename(path.join(day, '.filmsimulationstudio-rejects'), path.join(day, OLD_REJECTS_LIST));
  const bad = photos.find((p) => p.name === 'BAD')!;
  const again = await buildPlan({ root, photos, marks: { [bad.key]: { reject: true } }, settings, options: { del: true, keepRejects: true } });
  await runPlan(again, { root, allowDelete: false, now: NOW });
  assert.deepEqual(await purgeOldRejects(settings.rejectsDir, NOW), []);
  assert.equal((await purgeOldRejects(settings.rejectsDir, new Date(2027, 5, 1))).length, 1);
});

test('a photo from long ago that is rejected today is kept for 30 days', async (t) => {
  const { settings, run } = await setup(t);
  await run({ now: new Date(2028, 0, 1) }); // the photos are from December 2026
  assert.equal((await purgeOldRejects(settings.rejectsDir, new Date(2028, 0, 31))).length, 0);
  assert.equal((await purgeOldRejects(settings.rejectsDir, new Date(2028, 1, 1))).length, 1);
  assert.deepEqual(await fs.readdir(settings.rejectsDir), []);
});

test('the 30 days start over when an earlier copy is used again; files of the user are not adopted', async (t) => {
  const { root, settings, photos, run } = await setup(t);
  const day = path.join(settings.rejectsDir, '2026-12-24');
  await writeFile(path.join(day, 'BAD.RAF'), 'content of DCIM/BAD.RAF'); // identical, but not put there by the app
  assert.equal((await run({ allowDelete: false, now: new Date(2026, 9, 1) })).failed.length, 0);

  const bad = photos.find((p) => p.name === 'BAD')!;
  const again = await buildPlan({ root, photos, marks: { [bad.key]: { reject: true } }, settings, options: { del: true, keepRejects: true } });
  assert.equal((await runPlan(again, { root, allowDelete: true, now: NOW })).deleted, 2);
  assert.deepEqual(await purgeOldRejects(settings.rejectsDir, NOW), []);
  await purgeOldRejects(settings.rejectsDir, new Date(2027, 5, 1));
  assert.deepEqual(await tree(day), ['BAD.RAF']);
});

test('purge leaves files alone that are not the ones put aside', async (t) => {
  const { settings, run } = await setup(t);
  await run();
  const day = path.join(settings.rejectsDir, '2026-12-24');
  await writeFile(path.join(day, 'BAD.RAF'), 'CONTENT OF DCIM/BAD.RAF', new Date(2026, 11, 28)); // edited, same size
  await writeFile(path.join(day, 'OLD.HIF'));
  await fs.appendFile(path.join(day, '.filmsimulationstudio-rejects'), '{"name":"OLD.HIF","since":"2026-01-01"}\n'); // written by an earlier version
  assert.deepEqual(await purgeOldRejects(settings.rejectsDir, new Date(2027, 5, 1)), [day]);
  assert.deepEqual(await tree(day), ['BAD.RAF', 'OLD.HIF']);
});

test('purge: a folder that cannot be changed stays listed and does not stop the others', { skip: noFolderPermissions }, async (t) => {
  const { settings, run } = await setup(t);
  await run();
  const day = path.join(settings.rejectsDir, '2026-12-24');
  const later = path.join(settings.rejectsDir, '2026-12-25');
  await fs.cp(day, later, { recursive: true, preserveTimestamps: true });
  const before = await tree(day);
  await fs.chmod(day, 0o555);
  const purged = await purgeOldRejects(settings.rejectsDir, new Date(2027, 5, 1)).finally(() => fs.chmod(day, 0o755));
  assert.deepEqual(purged, [later]);
  assert.deepEqual(await tree(day), before);
  assert.deepEqual(await purgeOldRejects(settings.rejectsDir, new Date(2027, 5, 1)), [day]);
});

test('purge: a list that cannot be read or written does not stop the other folders', async (t) => {
  const { settings, run } = await setup(t);
  await run();
  const day = (n: number) => path.join(settings.rejectsDir, `2026-12-${n}`);
  for (const n of [23, 25]) await fs.cp(day(24), day(n), { recursive: true, preserveTimestamps: true });
  await fs.rm(path.join(day(23), '.filmsimulationstudio-rejects'));
  await fs.mkdir(path.join(day(23), '.filmsimulationstudio-rejects'));
  const recent = { name: 'NEW.HIF', since: '2027-05-30', size: 1, mtimeMs: 1 };
  await fs.appendFile(path.join(day(25), '.filmsimulationstudio-rejects'), `${JSON.stringify(recent)}\n`);
  await fs.mkdir(path.join(day(25), '.filmsimulationstudio-rejects.tmp'));
  assert.deepEqual(await purgeOldRejects(settings.rejectsDir, new Date(2027, 5, 1)), [day(24)]);
  assert.deepEqual(await tree(day(23)), ['BAD.HIF', 'BAD.RAF']);
});

test('beforeDelete runs once, after all copies, and only when something may be deleted', async (t) => {
  const { run, assertCardUntouched } = await setup(t);
  const calls: string[] = [];
  const params = { onCopied: () => { calls.push('copy'); }, beforeDelete: async () => { calls.push('flush'); throw new Error('disk full'); } };
  await run({ ...params, allowDelete: false });
  assert.equal(calls.includes('flush'), false);
  calls.length = 0;
  const result = await run(params);
  assert.deepEqual([calls.indexOf('flush'), calls.length], [6, 7]);
  assert.deepEqual([result.failed, result.deleted], [[{ path: '', error: 'disk full' }], 0]);
  await assertCardUntouched();
});
