/** Writing a developed picture next to its original. Every test uses a made-up card in a temporary folder. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { Fsp } from '../src/core/plan.js';
import { saveBeside, SPARE_BYTES, type SaveJob } from '../src/core/save-beside.js';
import { linkFile, linkFolder, noFolderPermissions, scanAll, tempDir, tree, writeFile } from './helpers/files.js';

const fault = (code: string) => Object.assign(new Error(`${code}: injected`), { code });
const noLinks: Partial<Fsp> = { link: async () => { throw fault('ENOTSUP'); } }; // like a memory card

async function setup(t: TestContext, files = ['DSCF0001.HIF', 'DSCF0001.RAF']) {
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  for (const name of files) await writeFile(path.join(root, 'DCIM', name), `content of ${name}`);
  const from = await writeFile(path.join(base, 'temp', 'result.HIF'), 'developed picture');
  const { photos } = await scanAll(root);
  const original = photos.find((p) => p.raw)?.raw!;
  const before = await snapshot(root);
  const save = (io?: Partial<Fsp>, more?: Partial<SaveJob>) => saveBeside({ from, root, original, suffix: 'velvia', extension: '.HIF', io: io!, ...more });
  /** Everything that was on the card is still exactly the same, and there is nothing but the expected new files. */
  const assertOnlyAdded = async (...added: string[]) => {
    const after = await snapshot(root);
    for (const name of added) assert.ok(delete after[`DCIM/${name}`], `${name} is missing`);
    assert.deepEqual(after, before);
  };
  return { base, root, from, original, save, assertOnlyAdded };
}

async function snapshot(root: string): Promise<Record<string, unknown[]>> {
  const entries = await Promise.all((await tree(root)).map(async (name) => {
    const { mtimeMs, ino } = await fs.lstat(path.join(root, name));
    return [name, [await fs.readFile(path.join(root, name), 'utf8'), mtimeMs, ino]];
  }));
  return Object.fromEntries(entries);
}

for (const [name, io] of [['with hard links', {}], ['like a memory card, without hard links', noLinks]] as [string, Partial<Fsp>][]) {
  test(`creates one new file and changes nothing else (${name})`, async (t) => {
    const { root, save, assertOnlyAdded } = await setup(t);
    const file = await save(io);
    assert.deepEqual([file.name, file.ext, file.kind, file.size], ['DSCF0001_velvia.HIF', 'HIF', 'image', 17]);
    assert.equal(await fs.readFile(file.path, 'utf8'), 'developed picture');
    await assertOnlyAdded('DSCF0001_velvia.HIF');
    assert.equal(file.mtimeMs % 2000, 0, 'a time that a memory card can store');
    const [photo] = (await scanAll(root)).photos;
    assert.deepEqual(photo.versions, [file], 'the next scan finds exactly this file');
  });

  test(`a name that is taken gives _2, _3, also in other letter case (${name})`, async (t) => {
    const { save, assertOnlyAdded } = await setup(t, ['DSCF0001.RAF', 'DSCF0001_VELVIA.hif']);
    assert.equal((await save(io)).name, 'DSCF0001_velvia_2.HIF');
    assert.equal((await save(io)).name, 'DSCF0001_velvia_3.HIF');
    await assertOnlyAdded('DSCF0001_velvia_2.HIF', 'DSCF0001_velvia_3.HIF');
  });

  test(`a file that appears at the last moment is not replaced (${name})`, async (t) => {
    const { root, save } = await setup(t);
    const theirs = path.join(root, 'DCIM/DSCF0001_velvia.HIF');
    let calls = 0;
    const link = async (from: string, to: string) => {
      if (!calls++) await fs.writeFile(theirs, 'somebody else');
      return (io.link || fs.link)(from, to);
    };
    assert.equal((await save({ link: link as Fsp['link'] })).name, 'DSCF0001_velvia_2.HIF');
    assert.equal(await fs.readFile(theirs, 'utf8'), 'somebody else');
  });
}

test('a symlink with the wanted name is neither followed nor replaced', async (t) => {
  const { base, root, save } = await setup(t);
  const victim = await writeFile(path.join(base, 'victim'), 'untouched');
  if (!(await linkFile(victim, path.join(root, 'DCIM/DSCF0001_velvia.HIF')))) return;
  assert.equal((await save(noLinks)).name, 'DSCF0001_velvia_2.HIF');
  assert.equal(await fs.readFile(victim, 'utf8'), 'untouched');
});

test('nothing is written through a symlinked folder or outside the source', async (t) => {
  const { base, root, original, save } = await setup(t);
  await fs.rename(path.join(root, 'DCIM'), path.join(base, 'elsewhere'));
  await linkFolder(path.join(base, 'elsewhere'), path.join(root, 'DCIM'));
  await assert.rejects(save(), { code: 'outside' });
  await assert.rejects(save({}, { original: { ...original, path: path.join(base, 'elsewhere/DSCF0001.RAF') } }), { code: 'outside' });
  assert.deepEqual(await tree(path.join(base, 'elsewhere')), ['DSCF0001.HIF', 'DSCF0001.RAF']);
});

test('the folder being replaced while copying is noticed before the file gets its name', async (t) => {
  const { base, root, save } = await setup(t);
  const open = async (file: string, flags: string) => {
    const handle = await fs.open(file, flags);
    if (flags !== 'wx') return handle;
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      await sync();
      await fs.rename(path.join(root, 'DCIM'), path.join(base, 'elsewhere'));
      await linkFolder(path.join(base, 'elsewhere'), path.join(root, 'DCIM'));
    };
    return handle;
  };
  if (process.platform === 'win32') return; // open files keep a folder from being renamed there
  await assert.rejects(save({ open: open as Fsp['open'] }), { code: 'outside' });
  assert.deepEqual(await tree(path.join(base, 'elsewhere')), ['DSCF0001.HIF', 'DSCF0001.RAF']);
});

test('only when the scanned original is still there, unchanged', async (t) => {
  for (const change of [(f: string) => fs.rm(f), (f: string) => fs.writeFile(f, 'another photo'), (f: string) => fs.utimes(f, new Date(), new Date())]) {
    const { root, original, save } = await setup(t);
    await change(original.path);
    await assert.rejects(save(), { code: 'changed' });
    assert.ok((await tree(root)).every((f) => !f.includes('velvia') && !f.includes('.part')));
  }
});

test('a write-protected folder or card is refused', { skip: noFolderPermissions }, async (t) => {
  const { root, save, assertOnlyAdded } = await setup(t);
  await fs.chmod(path.join(root, 'DCIM'), 0o555);
  await assert.rejects(save(), { code: 'readOnly' }).finally(() => fs.chmod(path.join(root, 'DCIM'), 0o755));
  await assert.rejects(save({ access: async () => { throw fault('EROFS'); } }), { code: 'readOnly' });
  await assertOnlyAdded();
});

test('the picture and 50 MB have to fit', async (t) => {
  const { save, assertOnlyAdded } = await setup(t);
  const free = (bytes: number) => ({ statfs: async () => ({ bavail: bytes, bsize: 1 }) }) as unknown as Partial<Fsp>;
  await assert.rejects(save(free(SPARE_BYTES + 16)), { code: 'space' });
  await assertOnlyAdded();
  assert.equal((await save(free(SPARE_BYTES + 17))).name, 'DSCF0001_velvia.HIF');
});

const faults: Record<string, [sabotage: (h: FileHandle) => void, code: string]> = {
  'corrupted copy': [(h) => { const write = h.write.bind(h); h.write = ((_b: Buffer, _o: number, len: number) => write(Buffer.alloc(len, 0x58), 0, len)) as FileHandle['write']; }, 'failed'],
  'card full': [(h) => { h.write = async () => { throw fault('ENOSPC'); }; }, 'space'],
  'card pulled out': [(h) => { h.sync = async () => { throw fault('EIO'); }; }, 'failed'],
};
for (const [name, [sabotage, code]] of Object.entries(faults)) {
  test(`${name}: refused, nothing is left behind`, async (t) => {
    const { save, assertOnlyAdded } = await setup(t);
    const open = async (file: string, flags: string) => {
      const handle = await fs.open(file, flags);
      if (flags === 'wx') sabotage(handle);
      return handle;
    };
    await assert.rejects(save({ open: open as Fsp['open'] }), { code });
    await assertOnlyAdded();
  });
}

test('every file that is opened for writing is created by this call, and only that one is removed', async (t) => {
  const { root, save } = await setup(t);
  const opened: [name: string, flags: string][] = [];
  const removed: string[] = [];
  const io = {
    ...noLinks,
    open: async (file: string, flags: string) => { if (flags !== 'r') opened.push([path.basename(file), flags]); return fs.open(file, flags); },
    unlink: async (file: string) => { removed.push(path.basename(file)); return fs.unlink(file); },
  };
  await save(io as Partial<Fsp>);
  assert.deepEqual(opened.slice(1), [['DSCF0001_velvia.HIF', 'wx']], 'reserves the name');
  assert.match(opened[0][0], /^\.fss-[0-9a-f-]{36}\.part$/);
  assert.equal(opened[0][1], 'wx');
  assert.deepEqual(removed, [opened[0][0]]);
  assert.deepEqual(await tree(root), ['DCIM/DSCF0001.HIF', 'DCIM/DSCF0001.RAF', 'DCIM/DSCF0001_velvia.HIF']);
});

test('a photo without a camera name is refused: its version would not be recognised', async (t) => {
  const { save, assertOnlyAdded } = await setup(t, ['harbour.RAF']);
  await assert.rejects(save(), { code: 'name' });
  await assertOnlyAdded();
});
