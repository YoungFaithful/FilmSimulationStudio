import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { itemsToDrag } from '../src/core/drag.js';
import type { Fsp } from '../src/core/plan.js';
import { scanSource } from '../src/core/scan.js';
import { DragCopies, MAX_BYTES, type DragDeps } from '../src/main/drag-copies.js';
import type { DragState } from '../src/shared/types.js';
import { tempDir, tree, writeFile } from './helpers/files.js';

async function setUp(t: TestContext, more: Partial<DragDeps> = {}) {
  const base = await tempDir(t);
  const card = path.join(base, 'card');
  for (const name of ['A.JPG', 'A.RAF', 'B.JPG', 'C.JPG']) await writeFile(path.join(card, name), `content of ${name}`);
  const { root, photos } = await scanSource(card);
  photos.sort((a, b) => a.name.localeCompare(b.name));
  const states: DragState[] = [];
  const shifted: string[] = [];
  const copies = new DragCopies({
    folder: path.join(base, 'drag'), onState: (state) => states.push(state),
    metaReader: { shiftDates: async (file: string, minutes: number) => { shifted.push(file); await fs.appendFile(file, ` +${minutes}`); }, writeLocation: async () => {} } as DragDeps['metaReader'],
    ...more,
  });
  const items = (...ids: number[]) => itemsToDrag(ids.map((i) => photos[i]));
  return { base, card, root, photos, states, shifted, copies, items };
}
const disk = (free: number) => (async () => ({ bavail: free, bsize: 1 })) as unknown as Fsp['statfs'];

test('dragging hands out verified copies with the name of the source, never a file of the card', async (t) => {
  const { base, card, root, states, copies, items } = await setUp(t);
  const before = await tree(card);
  assert.equal(await copies.take(items(0, 1)), null, 'nothing prepared yet');
  assert.deepEqual(copies.prepare(items(0, 1), root), { request: 1, total: 2, done: 0, missing: 0, problem: null });
  await copies.working;
  assert.deepEqual(states.at(-1), { request: 1, total: 2, done: 2, missing: 0, problem: null });
  const { files, missing } = (await copies.take(items(0, 1)))!;
  assert.deepEqual([files.map((f) => path.basename(f)), missing], [['A.JPG', 'B.JPG'], 0]);
  assert.ok(files.every((f) => f.startsWith(path.join(base, 'drag') + path.sep)));
  assert.equal(await fs.readFile(files[0], 'utf8'), 'content of A.JPG');
  await fs.rm(files[0]); // the Finder moved it
  assert.deepEqual(await tree(card), before);
  assert.equal(await copies.take(items(0)), null, 'made again for the next drag');
  copies.prepare(items(0), root);
  await copies.working;
  assert.equal((await copies.take(items(0)))!.files.length, 1);
});

test('the corrected capture time gets into the copy only; a new correction makes a new copy', async (t) => {
  const { card, root, photos, shifted, copies, items } = await setUp(t);
  photos[0].shiftMin = 60;
  photos[0].time += 3_600_000;
  copies.prepare(items(0), root);
  await copies.working;
  const [file] = (await copies.take(items(0)))!.files;
  assert.equal(await fs.readFile(file, 'utf8'), 'content of A.JPG +60');
  assert.equal(Math.round((await fs.stat(file)).mtimeMs), photos[0].time);
  assert.equal(await fs.readFile(path.join(card, 'A.JPG'), 'utf8'), 'content of A.JPG');
  assert.equal(shifted.length, 1);
  photos[0].shiftMin = 120;
  photos[0].time += 3_600_000;
  assert.equal(await copies.take(items(0)), null);
});

test('a copy that differs from the original is never handed out', async (t) => {
  const open = async (file: string, flags: string) => {
    const handle = await fs.open(file, flags);
    if (flags !== 'wx') return handle;
    const { close } = handle;
    handle.close = async () => { await close.call(handle); await fs.appendFile(file, 'broken'); }; // the disk wrote something else
    return handle;
  };
  const { base, root, states, copies, items } = await setUp(t, { io: { open: open as Fsp['open'] } });
  copies.prepare(items(0), root);
  await copies.working;
  assert.deepEqual([states.at(-1)!.done, states.at(-1)!.missing, await tree(path.join(base, 'drag'))], [0, 1, []]);
  assert.deepEqual(await copies.take(items(0)), { files: [], missing: 1 });
});

test('a photo that is gone is counted, the others are ready', async (t) => {
  const { card, root, states, copies, items } = await setUp(t);
  await fs.rm(path.join(card, 'B.JPG'));
  copies.prepare(items(0, 1, 2), root);
  await copies.working;
  assert.deepEqual([states.at(-1)!.done, states.at(-1)!.missing], [2, 1]);
  const taken = (await copies.take(items(0, 1, 2)))!;
  assert.deepEqual([taken.files.length, taken.missing], [2, 1]);
});

test('too little free space: nothing is copied and it is said', async (t) => {
  const { base, root, states, copies, items } = await setUp(t, { io: { statfs: disk(1e9) } });
  copies.prepare(items(0, 1), root);
  await copies.working;
  assert.equal(states.at(-1)!.problem, 'space');
  assert.deepEqual([await copies.take(items(0, 1)), await tree(path.join(base, 'drag'))], [null, []]);
});

test('older copies make room, but not those that were dragged just now', async (t) => {
  let free = 5e9;
  const { base, root, states, copies, items } = await setUp(t, { io: { statfs: (async () => ({ bavail: free, bsize: 1 })) as unknown as Fsp['statfs'] } });
  copies.prepare(items(0, 1), root);
  await copies.working;
  await copies.take(items(0));
  free = 0;
  copies.prepare(items(2), root);
  await copies.working;
  assert.equal(states.at(-1)!.problem, 'space');
  assert.deepEqual((await tree(path.join(base, 'drag'))).map((f) => path.basename(f)), ['A.JPG']);
});

test('another selection takes over, and quitting leaves nothing behind', async (t) => {
  const { base, root, states, copies, items } = await setUp(t);
  copies.prepare(items(0, 1), root);
  copies.prepare(items(2), root);
  assert.equal(copies.prepare(items(2), root).request, 2, 'the same again continues');
  await copies.working;
  assert.ok(states.every((s) => s.request === 2));
  assert.deepEqual((await tree(path.join(base, 'drag'))).map((f) => path.basename(f)), ['C.JPG']);
  await copies.dispose();
  assert.deepEqual(await fs.readdir(base), ['card']);
  await writeFile(path.join(base, 'drag/1/OLD.JPG')); // left by a crash
  await copies.reset();
  assert.deepEqual(await fs.readdir(base), ['card']);
});

test('a time corrected while the copy is made: the copy with the old time is discarded and made again', async (t) => {
  let correct = () => {};
  const { base, root, photos, states, copies, items } = await setUp(t, {
    metaReader: { shiftDates: async (file: string, minutes: number) => { await fs.appendFile(file, ` +${minutes}`); correct(); } } as DragDeps['metaReader'],
  });
  const shift = (minutes: number) => { photos[0].time += (minutes - photos[0].shiftMin) * 60_000; photos[0].shiftMin = minutes; };
  shift(60);
  correct = () => { correct = () => {}; shift(120); }; // like setTimeShift(), which changes the photo itself
  copies.prepare(items(0), root);
  await copies.working;
  const { files } = (await copies.take(items(0)))!;
  assert.equal(await fs.readFile(files[0], 'utf8'), 'content of A.JPG +120');
  assert.equal(Math.round((await fs.stat(files[0])).mtimeMs), photos[0].time);
  assert.deepEqual([states.at(-1)!.done, (await tree(path.join(base, 'drag'))).length], [1, 1]);
  shift(60);
  assert.equal(await copies.take(items(0)), null, 'nothing is left of the first one');
});

test('a copy that fails while the time is corrected does not count as missing', async (t) => {
  let calls = 0;
  const { root, photos, states, copies, items } = await setUp(t, {
    metaReader: { shiftDates: async () => { if (!calls++) { photos[0].shiftMin = 120; throw new Error('injected'); } } } as unknown as DragDeps['metaReader'],
  });
  photos[0].shiftMin = 60;
  copies.prepare(items(0), root);
  await copies.working;
  assert.deepEqual([states.at(-1)!.done, states.at(-1)!.missing, (await copies.take(items(0)))!.files.length], [1, 0, 1]);
});

for (const name of ['mkdir', 'statfs'] as const) {
  test(`the folder for the copies cannot be used (${name}): said, and tried again next time`, async (t) => {
    let isBroken = true;
    const io = { [name]: async (...args: unknown[]) => { if (isBroken) throw Object.assign(new Error('injected'), { code: 'EACCES' }); return (fs[name] as (...a: unknown[]) => unknown)(...args); } } as Partial<Fsp>;
    const { root, states, copies, items } = await setUp(t, { io });
    copies.prepare(items(0, 1), root);
    await copies.working;
    assert.deepEqual(states.at(-1), { request: 1, total: 2, done: 0, missing: 0, problem: 'folder' });
    isBroken = false;
    assert.equal(copies.prepare(items(0, 1), root).problem, null);
    await copies.working;
    assert.equal(states.at(-1)!.done, 2);
  });
}

test('all copies together take at most 8 GB, however much is free', async (t) => {
  const { base, root, photos, states, copies, items } = await setUp(t, { io: { statfs: disk(1e13) } });
  copies.prepare(items(0), root);
  await copies.working;
  await copies.take(items(0)); // dragged just now, so it stays
  const used = photos[0].image!.size;
  const prepareWith = async (size: number) => {
    photos[1].image!.size = size;
    copies.prepare(items(1), root);
    await copies.working;
    return states.at(-1)!;
  };
  assert.equal((await prepareWith(MAX_BYTES - used + 1)).problem, 'space');
  assert.equal((await tree(path.join(base, 'drag'))).length, 1);
  assert.equal((await prepareWith(MAX_BYTES - used)).problem, null, 'exactly 8 GB are allowed');
});

test('a picture saved on this computer got its time then: it is not corrected a second time', async (t) => {
  const { base, root, photos, shifted, copies, items } = await setUp(t);
  const file = await writeFile(path.join(base, 'developed/A_velvia.JPG'), 'developed');
  const { size, mtimeMs } = await fs.stat(file);
  photos[0].saved = [{ path: file, name: 'A_velvia.JPG', ext: 'JPG', kind: 'image', size, mtimeMs, look: 'velvia' }];
  photos[0].shiftMin = 60;
  copies.prepare(items(0), root);
  await copies.working;
  const { files } = (await copies.take(items(0)))!;
  assert.deepEqual([await fs.readFile(files[0], 'utf8'), shifted, (await fs.stat(files[0])).mtimeMs], ['developed', [], mtimeMs]);
});

test('a copy nobody waits for any more is given up in the middle', async (t) => {
  let onOpen = () => {};
  const open = async (file: string, flags: string) => { if (flags === 'wx') onOpen(); return fs.open(file, flags); };
  const { base, root, copies, items } = await setUp(t, { io: { open: open as Fsp['open'] } });
  onOpen = () => { onOpen = () => {}; copies.prepare(items(2), root); };
  copies.prepare(items(0, 1), root);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await copies.working;
  while ((await copies.take(items(2))) === null) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual((await tree(path.join(base, 'drag'))).map((f) => path.basename(f)), ['C.JPG']);
  assert.equal(await copies.take(items(0)), null);
});
