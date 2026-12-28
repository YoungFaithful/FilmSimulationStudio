/** Ways in which a photo could get lost, as found in the review of 0.3.0. Every test uses a made-up card in a temporary folder. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { buildPlan, type Fsp } from '../src/core/plan.js';
import { removeLeftovers, saveBeside, type Leftover } from '../src/core/save-beside.js';
import { scanSource } from '../src/core/scan.js';
import { createStore, type Store } from '../src/core/store.js';
import { purgeOldRejects, runPlan } from '../src/core/transfer.js';
import type { DestFolders, PlanOptions } from '../src/shared/types.js';
import { noFolderPermissions, tempDir, tree, writeFile } from './helpers/files.js';

const fault = (code: string) => Object.assign(new Error(`${code}: injected`), { code });
const noLinks: Partial<Fsp> = { link: async () => { throw fault('ENOTSUP'); } }; // like a memory card
const read = (file: string) => fs.readFile(file, 'utf8');

async function setUp(t: TestContext, files: string[]) {
  let opened: Store | null = null;
  t.after(() => opened?.flush()); // before the folder is removed: the store writes with a delay
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  for (const name of files) await writeFile(path.join(root, name), `content of ${name}`);
  const from = await writeFile(path.join(base, 'temp/result.HIF'), 'developed picture');
  const settings = Object.fromEntries(['backup', 'upload', 'rejects'].map((d) => [`${d}Dir`, path.join(base, d)])) as unknown as DestFolders;
  const store = (opened = createStore(path.join(base, 'user-data')));
  const { photos } = await scanSource(root);
  /** Like the app: saves next to the original and records it. */
  const save = async (io: Partial<Fsp> = {}, content?: string) => {
    if (content) await fs.writeFile(from, content);
    const raw = photos.find((p) => p.raw)!.raw!;
    const file = await saveBeside({ from, root, original: raw, suffix: 'velvia', extension: '.HIF', journal: store.journal, io });
    store.addVersion(raw, file);
    return file;
  };
  const scan = async () => (await scanSource(root, store.isOwnVersion)).photos;
  const plan = async (options: PlanOptions) => {
    const found = await scan();
    return buildPlan({ root, photos: found, settings, options, marks: store.getMarks(root), history: store.getHistory(), copies: store.getCopies(), shifts: store.getShifts(root) });
  };
  const run = async (options: PlanOptions) => runPlan(await plan(options), { root, allowDelete: true, onCopied: (job) => store.addCopy(job), writeLocation: async () => {}, shiftDates: async (file) => fs.appendFile(file, ' shifted') });
  return { base, root, settings, store, photos, save, scan, plan, run };
}

/** Opens as usual, but hands over every file that is created to be spoilt. */
const spoil = (sabotage: (handle: FileHandle) => void) => (async (file: string, flags: string) => {
  const handle = await fs.open(file, flags);
  if (flags === 'wx') sabotage(handle);
  return handle;
}) as Fsp['open'];

test('M1: a user\'s own DSCF1234_edit.JPG is a photo of its own and survives the rejected original', async (t) => {
  for (const names of [['DSCF1234.JPG', 'DSCF1234_edit.JPG'], ['IMG_1234.JPG', 'IMG_1234_edit.JPG'], ['DSCF1234.JPG', 'DSCF1234.RAF', 'DSCF1234_edit.JPG']]) {
    const { base, root, store, photos, run } = await setUp(t, names);
    assert.deepEqual(photos.map((p) => p.name).sort(), [...new Set(names.map((n) => path.parse(n).name))].sort());
    const key = (name: string) => photos.find((p) => p.name === name)!.key;
    const [original, edited] = [path.parse(names[0]).name, path.parse(names.at(-1)!).name];
    store.setMarks(root, [{ key: key(original), mark: { reject: true } }, { key: key(edited), mark: { keep: true } }]);
    const result = await run({ backup: true, upload: true, del: true });
    assert.deepEqual([result.failed, await tree(root)], [[], [names.at(-1)]]);
    assert.deepEqual((await tree(path.join(base, 'upload'))), [names.at(-1)], 'uploaded on its own');
    assert.equal((await tree(path.join(base, 'backup'))).length, 1);
    assert.deepEqual(await tree(path.join(base, 'rejects')), [], 'as in 0.2.0: without the option no copy is made');
  }
});

test('M1: a developed picture that the user edited in place becomes a photo of its own', async (t) => {
  const { root, save, scan } = await setUp(t, ['DSCF0001.RAF']);
  const { path: file, size, mtimeMs } = await save();
  assert.deepEqual((await scan()).map((p) => p.files.length), [2]);
  await fs.writeFile(file, 'x'.repeat(size));
  assert.deepEqual((await scan()).map((p) => p.files.length), [1, 1]);
  await fs.utimes(file, new Date(mtimeMs), new Date(mtimeMs));
  assert.equal((await scan()).length, 1);
  await fs.rm(path.join(root, 'DSCF0001.RAF'));
  assert.deepEqual((await scan()).map((p) => [p.name, p.versions.length]), [['DSCF0001_velvia', 0]], 'its original is gone');
});

for (const [name, content] of [['of the same size', 'Another picture!!'], ['of another size', 'a longer other picture']]) {
  test(`M2: a version deleted and developed again under the same name (${name}) is copied and uploaded again`, async (t) => {
    const { base, store, save, plan, run } = await setUp(t, ['DSCF0001.HIF', 'DSCF0001.RAF']);
    const version = await save();
    assert.equal((await run({ backup: true, upload: true })).copied, 3);
    assert.deepEqual((await plan({ backup: true, upload: true })).jobs, []);
    await fs.rm(path.join(base, 'upload/DSCF0001_velvia.HIF'));
    assert.deepEqual((await plan({ upload: true })).jobs, [], 'uploaded and then tidied away by the user: not again');

    await fs.rm(version.path);
    const again = await save({}, content);
    // Saved within the same two seconds, both would have the same time.
    await fs.utimes(again.path, new Date(again.mtimeMs + 4000), new Date(again.mtimeMs + 4000));
    const raw = (await scanSource(path.dirname(again.path))).photos.find((p) => p.raw)!.raw!;
    const { size, mtimeMs } = await fs.lstat(again.path);
    store.addVersion(raw, { name: again.name, size, mtimeMs });
    assert.deepEqual((await plan({ backup: true, upload: true })).jobs.map((j) => [j.dest, path.basename(j.dst)]),
      [['backup', 'DSCF0001_velvia (2).HIF'], ['upload', 'DSCF0001_velvia.HIF']]);
    await run({ backup: true, upload: true });
    assert.equal(await read(path.join(base, 'upload/DSCF0001_velvia.HIF')), content);
    assert.deepEqual((await plan({ backup: true, upload: true })).jobs, [], 'and then only once');
  });
}

test('M3: without hard links the name is reserved, so nobody else can put a file there before the rename', async (t) => {
  const { root, save } = await setUp(t, ['DSCF0001.RAF']);
  const target = path.join(root, 'DSCF0001_velvia.HIF');
  let theirs = '';
  const rename = async (a: string, b: string) => {
    theirs = await fs.writeFile(target, 'somebody else', { flag: 'wx' }).then(() => 'written', (e: NodeJS.ErrnoException) => e.code!);
    return fs.rename(a, b);
  };
  assert.equal((await save({ ...noLinks, rename: rename as Fsp['rename'] })).name, 'DSCF0001_velvia.HIF');
  assert.equal(theirs, 'EEXIST');
  assert.equal(await read(target), 'developed picture');
});

test('M3: a file that appears after the last look into the folder is kept, also when it takes the place of the reservation', async (t) => {
  const { root, save, store } = await setUp(t, ['DSCF0001.RAF']);
  const target = path.join(root, 'DSCF0001_velvia.HIF');
  const theirs = path.join(root, 'theirs');
  let done = false;
  const lstat = async (file: string) => {
    if (file === target && !done) {
      done = true;
      await fs.writeFile(theirs, 'somebody else');
      await fs.rename(theirs, target);
    }
    return fs.lstat(file);
  };
  assert.equal((await save({ ...noLinks, lstat: lstat as unknown as Fsp['lstat'] })).name, 'DSCF0001_velvia_2.HIF');
  assert.equal(await read(target), 'somebody else');
  assert.deepEqual([await tree(root), store.getLeftovers()], [['DSCF0001.RAF', 'DSCF0001_velvia.HIF', 'DSCF0001_velvia_2.HIF'], []]);
});

for (const code of ['EIO', 'ENOSPC']) {
  test(`M3: renaming fails (${code}): nothing stays, not even the reservation`, async (t) => {
    const { root, save, store } = await setUp(t, ['DSCF0001.RAF']);
    await assert.rejects(save({ ...noLinks, rename: async () => { throw fault(code); } }), { code: code === 'EIO' ? 'failed' : 'space' });
    assert.deepEqual([await tree(root), store.getLeftovers()], [['DSCF0001.RAF'], []]);
  });
}

test('M3: an error of the card while linking is not taken for a missing feature', async (t) => {
  const { root, save } = await setUp(t, ['DSCF0001.RAF']);
  let renamed = false;
  const io = { link: async () => { throw fault('EIO'); }, rename: async () => { renamed = true; } } as Partial<Fsp>;
  await assert.rejects(save(io), { code: 'failed' });
  assert.deepEqual([renamed, await tree(root)], [false, ['DSCF0001.RAF']]);
});

for (const [name, io] of [['with hard links', {}], ['without', noLinks]] as [string, Partial<Fsp>][]) {
  test(`m2: an error after the picture has its name does not count as failed (${name})`, async (t) => {
    const { root, save } = await setUp(t, ['DSCF0001.RAF']);
    let isPublished = false;
    const after = <Args extends unknown[], Result>(fn: (...args: Args) => Promise<Result>) => async (...args: Args) => { const result = await fn(...args); isPublished = true; return result; };
    const gone = <Args extends unknown[], Result>(fn: (...args: Args) => Promise<Result>) => async (...args: Args) => { if (isPublished) throw fault('EIO'); return fn(...args); };
    const file = await save({
      link: (io.link ? io.link : after(fs.link)) as Fsp['link'], rename: after(fs.rename) as Fsp['rename'],
      lstat: gone(fs.lstat) as unknown as Fsp['lstat'], open: gone(fs.open) as Fsp['open'], realpath: gone(fs.realpath) as unknown as Fsp['realpath'],
    });
    const { size, mtimeMs } = await fs.lstat(path.join(root, 'DSCF0001_velvia.HIF'));
    assert.deepEqual([file.name, file.size, file.mtimeMs], ['DSCF0001_velvia.HIF', size, mtimeMs]);
  });
}

test('an error when looking at the finished temporary file: refused before the picture has its name', async (t) => {
  const { root, save } = await setUp(t, ['DSCF0001.RAF']);
  const lstat = async (file: string) => { if (file.endsWith('.part')) throw fault('EIO'); return fs.lstat(file); };
  await assert.rejects(save({ lstat: lstat as unknown as Fsp['lstat'] }), { code: 'failed' });
  assert.deepEqual(await tree(root), ['DSCF0001.RAF']);
});

/** The card is pulled out while a picture is written: from then on nothing works, not even removing. */
function pulledOut(at: 'sync' | 'rename') {
  let isGone = false;
  const gone = <Args extends unknown[], Result>(fn: (...args: Args) => Promise<Result>) => async (...args: Args) => { if (isGone) throw fault('EIO'); return fn(...args); };
  const io = {
    ...noLinks,
    open: gone(spoil((handle) => { if (at === 'sync') handle.sync = async () => { isGone = true; throw fault('EIO'); }; }) as never), unlink: gone(fs.unlink), lstat: gone(fs.lstat as never),
    rename: async () => { isGone = true; throw fault('EIO'); },
  };
  return io as unknown as Partial<Fsp>;
}

for (const [at, count] of [['sync', 1], ['rename', 2]] as const) {
  test(`m1: what had to stay on the card (pulled out during ${at}) is noted and removed by the next look at it, and nothing else`, async (t) => {
    const { base, root, store, save } = await setUp(t, ['DSCF0001.RAF']);
    await assert.rejects(save(pulledOut(at)), { code: 'failed' });
    assert.equal((await tree(root)).length, 1 + count);
    const theirs = await writeFile(path.join(root, '.fss-11111111-2222-3333-4444-555555555555.part'), 'not noted');
    await store.flush();
    const again = createStore(path.join(base, 'user-data')); // after a restart
    assert.equal(again.getLeftovers().length, count);
    await removeLeftovers(root, again.getLeftovers(), again.journal);
    assert.deepEqual([await tree(root), again.getLeftovers()], [[path.basename(theirs), 'DSCF0001.RAF'], []]);
    await again.flush();
  });
}

/** A file as saveBeside() notes it. */
const note = (root: string, file: string, size: number, { name, size: bytes, mtimeMs }: Leftover['original'], since = Date.now()): Leftover =>
  ({ root, path: path.relative(root, file), size, original: { name, size: bytes, mtimeMs }, since });

for (const at of ['sync', 'rename'] as const) {
  test(`m1: leftovers (pulled out during ${at}) are found when the card has another mount point, and not on another card`, async (t) => {
    const { base, root, store, save } = await setUp(t, ['DCIM/100_FUJI/DSCF0001.RAF']);
    await save(pulledOut(at)).catch(() => {});
    const count = store.getLeftovers().length;
    assert.ok(count > 0);
    const moved = path.join(base, 'card 1');
    await fs.rename(root, moved);
    await writeFile(path.join(root, 'DCIM/100_FUJI/DSCF0001.RAF'), 'another card with the same names');
    const foreign = await writeFile(path.join(root, 'DCIM/100_FUJI/DSCF0001_velvia.HIF'), '');
    await removeLeftovers(root, store.getLeftovers(), store.journal);
    assert.deepEqual([store.getLeftovers().length, await read(foreign)], [count, '']);
    await removeLeftovers(moved, store.getLeftovers(), store.journal);
    assert.deepEqual([await tree(moved), store.getLeftovers()], [['DCIM/100_FUJI/DSCF0001.RAF'], []]);
  });
}

test('m1: under another mount point even a temporary file needs its original next to it', async (t) => {
  const { base, root, store, photos } = await setUp(t, ['DSCF0001.RAF']);
  const entry = note(path.join(base, 'gone'), path.join(base, 'gone/.fss-11111111-2222-3333-4444-555555555555.part'), 100, { ...photos[0].raw!, size: 1 });
  const file = await writeFile(path.join(root, entry.path), 'x');
  await store.journal.begin(entry);
  await removeLeftovers(root, store.getLeftovers(), store.journal);
  assert.deepEqual([await read(file), store.getLeftovers().length], ['x', 1]);
});

test('m1: a note about a card that never came back is forgotten after half a year; another card with the same path keeps its own', async (t) => {
  const { base, root, store, photos } = await setUp(t, ['DSCF0001.RAF']);
  const days = (n: number) => Date.now() - n * 24 * 60 * 60 * 1000;
  const [old, recent] = [200, 100].map((n) => note(path.join(base, 'gone'), path.join(base, 'gone/DSCF0009_velvia.HIF'), 0, photos[0].raw!, days(n)));
  // The original is here, but in another folder than noted.
  for (const entry of [old, recent]) await store.journal.begin({ ...entry, path: path.join('sub', entry.path) });
  await removeLeftovers(root, store.getLeftovers(), store.journal);
  assert.deepEqual(store.getLeftovers().map((e) => e.since), [recent.since]);
});

for (const [name, spoilt] of [['by another number', { ino: 1 }], ['never empty', { size: 1 }]] as const) {
  test(`M3: a reserved file that is not recognised (${name}) ends the search for a name`, async (t) => {
    const { root, save, store } = await setUp(t, ['DSCF0001.RAF']);
    const lstat = async (file: string) => {
      const st = await fs.lstat(file);
      return file.endsWith('.HIF') ? Object.assign(st, spoilt) : st;
    };
    await assert.rejects(save({ ...noLinks, lstat: lstat as unknown as Fsp['lstat'] }), { code: 'failed' });
    const files = (await tree(root)).filter((f) => f !== 'DSCF0001.RAF');
    if (name === 'never empty') return assert.ok(files.length <= 2, `${files.length} files`);
    assert.deepEqual([files, store.getLeftovers().map((e) => e.path)], [['DSCF0001_velvia.HIF'], ['DSCF0001_velvia.HIF']]);
    await removeLeftovers(root, store.getLeftovers(), store.journal);
    assert.deepEqual([await tree(root), store.getLeftovers()], [['DSCF0001.RAF'], []]);
  });
}

test('m1: a file is removed only while it is what was noted', async (t) => {
  const { base, root, store, photos } = await setUp(t, ['DSCF0001.RAF']);
  const original = photos[0].raw!;
  const temporary = path.join(root, '.fss-11111111-2222-3333-4444-555555555555.part');
  const reserved = path.join(root, 'DSCF0001_velvia.HIF');
  const elsewhere = await writeFile(path.join(base, 'elsewhere', path.basename(temporary)), 'x');
  const cases: [name: string, file: string, content: string, size: number, original: typeof photos[0]['raw']][] = [
    ['larger than noted', temporary, 'content', 6, original],
    ['a final name with content', reserved, 'x', 0, original],
    ['a final name with content, wrongly noted', reserved, 'x', 100, original],
    ['another card under the same path', reserved, '', 0, { ...original, size: 1 }],
    ['outside of the source', elsewhere, 'x', 100, original],
    ['the original itself', original.path, 'content of DSCF0001.RAF', 1000, original],
  ];
  for (const [name, file, content, size, of] of cases) {
    await fs.writeFile(file, content);
    if (file === original.path) await fs.utimes(file, new Date(original.mtimeMs), new Date(original.mtimeMs));
    await removeLeftovers(root, [note(root, file, size, of!)], store.journal);
    assert.equal(await read(file), content, name);
    if (file !== original.path) await fs.rm(file);
  }
  await fs.mkdir(temporary);
  await removeLeftovers(root, [note(root, temporary, 10, original)], store.journal);
  assert.ok((await fs.lstat(temporary)).isDirectory());
});

test('m1: nothing is created on the card when it cannot be noted first', async (t) => {
  const { root, photos, base } = await setUp(t, ['DSCF0001.RAF']);
  const journal = { begin: async () => { throw fault('EIO'); }, end: () => {} };
  await assert.rejects(saveBeside({ from: path.join(base, 'temp/result.HIF'), root, original: photos[0].raw!, suffix: 'velvia', extension: '.HIF', journal }), { code: 'failed' });
  assert.deepEqual(await tree(root), ['DSCF0001.RAF']);
});

test('m1: a write-protected card keeps its leftover, and it stays noted', { skip: noFolderPermissions }, async (t) => {
  const { root, store, save } = await setUp(t, ['DSCF0001.RAF']);
  await save(pulledOut('sync')).catch(() => {});
  await fs.chmod(root, 0o555);
  await removeLeftovers(root, store.getLeftovers(), store.journal).finally(() => fs.chmod(root, 0o755));
  assert.deepEqual([(await tree(root)).length, store.getLeftovers().length], [2, 1]);
});

test('records that make no sense are ignored', async (t) => {
  const { base, root, photos } = await setUp(t, ['DSCF0001.RAF', 'DSCF0001_velvia.HIF']);
  const raw = photos.find((p) => p.raw)!.raw!;
  const id = `${raw.name}|${raw.size}|${raw.mtimeMs}`;
  for (const content of ['{"files":7}', '{"files":[null,1,{"path":"x"},{"path":"/card/a","size":1,"original":{"path":"/card/b","size":1,"mtimeMs":1}}]}']) await writeFile(path.join(base, 'odd/leftovers.json'), content);
  for (const list of [7, [null, 1, {}, { name: 'DSCF0001_velvia.HIF' }], { a: 1 }]) {
    await writeFile(path.join(base, 'odd/versions.json'), JSON.stringify({ [id]: list }));
    await writeFile(path.join(base, 'odd/developed.json'), JSON.stringify({ k: list }));
    const odd = createStore(path.join(base, 'odd'));
    assert.deepEqual([odd.getLeftovers(), odd.getDeveloped('k')], [[], []]);
    assert.equal((await scanSource(root, odd.isOwnVersion)).photos.length, 2, 'without a valid record it is a photo of its own');
  }
});

test('second run with real records and a corrected time: a stack is copied once, also after a later correction', async (t) => {
  const { base, root, store, save, scan, plan, run } = await setUp(t, ['DSCF0001.HIF', 'DSCF0001.RAF']);
  await save();
  const [photo] = await scan();
  assert.equal(photo.versions.length, 1);
  store.setMarks(root, [{ key: photo.key, mark: { raw: true } }]);
  store.setShifts(root, [{ key: photo.key, minutes: 60 }]);
  const all = { backup: true, upload: true };
  const first = await run(all);
  assert.deepEqual([first.failed, first.copied], [[], 5]);
  const copies = async () => (await tree(base)).filter((f) => /^(backup|upload)/.test(f));
  const before = await copies();
  assert.equal(before.length, 5);
  assert.deepEqual((await plan(all)).jobs, []);
  assert.deepEqual([(await run(all)).copied, await copies()], [0, before]);
  store.setShifts(root, [{ key: photo.key, minutes: 24 * 60 }]);
  const later = await plan(all);
  assert.deepEqual([later.jobs, later.summary.shifted.outdated], [[], 3]);
});

test('the second file of a stack cannot be deleted: reported, the rest stays, every file has its verified copy', async (t) => {
  const { base, root, store, save, scan, plan } = await setUp(t, ['DSCF0001.HIF', 'DSCF0001.RAF']);
  await save();
  const [photo] = await scan();
  store.setMarks(root, [{ key: photo.key, mark: { reject: true } }]);
  let calls = 0;
  const unlink = async (file: string) => { if (file.startsWith(root) && ++calls === 2) throw fault('EIO'); return fs.unlink(file); };
  const result = await runPlan(await plan({ del: true }), { root, allowDelete: true, io: { unlink: unlink as Fsp['unlink'] } });
  assert.deepEqual([result.deleted, result.deletedKeys, result.deleteSkipped], [1, [], [{ path: path.join(root, 'DSCF0001.RAF'), reason: 'error:EIO' }]]);
  assert.deepEqual(await tree(root), ['DSCF0001.RAF', 'DSCF0001_velvia.HIF']);
  assert.equal((await tree(path.join(base, 'rejects'))).filter((f) => f.includes('DSCF0001')).length, 3);
});

test('after 30 days the kept copies of a stack go together, a file the user changed stays', async (t) => {
  const { base, root, store, save, scan, run } = await setUp(t, ['DSCF0001.HIF', 'DSCF0001.RAF']);
  await save();
  await save({}, 'a second version');
  const [photo] = await scan();
  store.setMarks(root, [{ key: photo.key, mark: { reject: true } }]);
  assert.equal((await run({ del: true })).deleted, 4);
  const rejects = path.join(base, 'rejects');
  const day = (await fs.readdir(rejects))[0];
  await fs.appendFile(path.join(rejects, day, 'DSCF0001_velvia_2.HIF'), ' edited');
  const inDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  await purgeOldRejects(rejects, inDays(29));
  assert.equal((await tree(rejects)).length, 5);
  await purgeOldRejects(rejects, inDays(32));
  assert.deepEqual(await tree(rejects), [`${day}/DSCF0001_velvia_2.HIF`]);
});
