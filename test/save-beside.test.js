'use strict';
/** Writing a developed picture next to its original. Every test uses a made-up card in a temporary folder. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { saveBeside, SPARE_BYTES } = require('../src/core/save-beside');
const { scanSource } = require('../src/core/scan');
const { linkFile, linkFolder, noFolderPermissions, tempDir, tree, writeFile } = require('./helpers/files');

const fault = (code) => Object.assign(new Error(`${code}: injected`), { code });
const noLinks = { link: async () => { throw fault('ENOTSUP'); } }; // like a memory card

async function setup(t, files = ['DSCF0001.HIF', 'DSCF0001.RAF']) {
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  for (const name of files) await writeFile(path.join(root, 'DCIM', name), `content of ${name}`);
  const from = await writeFile(path.join(base, 'temp', 'result.HIF'), 'developed picture');
  const { photos } = await scanSource(root);
  const original = photos.find((p) => p.raw)?.raw;
  const before = await snapshot(root);
  const save = (io, more) => saveBeside({ from, root, original, suffix: 'velvia', extension: '.HIF', io, ...more });
  /** Everything that was on the card is still exactly the same, and there is nothing but the expected new files. */
  const assertOnlyAdded = async (...added) => {
    const after = await snapshot(root);
    for (const name of added) assert.ok(delete after[`DCIM/${name}`], `${name} is missing`);
    assert.deepEqual(after, before);
  };
  return { base, root, from, original, save, assertOnlyAdded };
}

async function snapshot(root) {
  const entries = await Promise.all((await tree(root)).map(async (name) => {
    const { mtimeMs, ino } = await fs.lstat(path.join(root, name));
    return [name, [await fs.readFile(path.join(root, name), 'utf8'), mtimeMs, ino]];
  }));
  return Object.fromEntries(entries);
}

for (const [name, io] of [['with hard links', {}], ['like a memory card, without hard links', noLinks]]) {
  test(`creates one new file and changes nothing else (${name})`, async (t) => {
    const { root, save, assertOnlyAdded } = await setup(t);
    const file = await save(io);
    assert.deepEqual([file.name, file.ext, file.kind, file.size], ['DSCF0001_velvia.HIF', 'HIF', 'image', 17]);
    assert.equal(await fs.readFile(file.path, 'utf8'), 'developed picture');
    await assertOnlyAdded('DSCF0001_velvia.HIF');
    assert.equal(file.mtimeMs % 2000, 0, 'a time that a memory card can store');
    const [photo] = (await scanSource(root)).photos;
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
    const link = async (from, to) => {
      if (!calls++) await fs.writeFile(theirs, 'somebody else');
      return (io.link || fs.link)(from, to);
    };
    assert.equal((await save({ link })).name, 'DSCF0001_velvia_2.HIF');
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
  const open = async (file, flags) => {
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
  await assert.rejects(save({ open }), { code: 'outside' });
  assert.deepEqual(await tree(path.join(base, 'elsewhere')), ['DSCF0001.HIF', 'DSCF0001.RAF']);
});

test('only when the scanned original is still there, unchanged', async (t) => {
  for (const change of [(f) => fs.rm(f), (f) => fs.writeFile(f, 'another photo'), (f) => fs.utimes(f, new Date(), new Date())]) {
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
  const free = (bytes) => ({ statfs: async () => ({ bavail: bytes, bsize: 1 }) });
  await assert.rejects(save(free(SPARE_BYTES + 16)), { code: 'space' });
  await assertOnlyAdded();
  assert.equal((await save(free(SPARE_BYTES + 17))).name, 'DSCF0001_velvia.HIF');
});

const faults = {
  'corrupted copy': [(h) => { const write = h.write.bind(h); h.write = (_b, _o, len) => write(Buffer.alloc(len, 0x58), 0, len); }, 'failed'],
  'card full': [(h) => { h.write = async () => { throw fault('ENOSPC'); }; }, 'space'],
  'card pulled out': [(h) => { h.sync = async () => { throw fault('EIO'); }; }, 'failed'],
};
for (const [name, [sabotage, code]] of Object.entries(faults)) {
  test(`${name}: refused, nothing is left behind`, async (t) => {
    const { save, assertOnlyAdded } = await setup(t);
    const open = async (file, flags) => {
      const handle = await fs.open(file, flags);
      if (flags === 'wx') sabotage(handle);
      return handle;
    };
    await assert.rejects(save({ open }), { code });
    await assertOnlyAdded();
  });
}

test('every file that is opened for writing is created by this call, and only that one is removed', async (t) => {
  const { root, save } = await setup(t);
  const opened = [];
  const removed = [];
  const io = {
    ...noLinks,
    open: async (file, flags) => { if (flags !== 'r') opened.push([path.basename(file), flags]); return fs.open(file, flags); },
    unlink: async (file) => { removed.push(path.basename(file)); return fs.unlink(file); },
  };
  await save(io);
  assert.equal(opened.length, 1);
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
