import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { itemsToDrag } from '../src/core/drag.js';
import type { Fsp } from '../src/core/plan.js';
import { scanSource } from '../src/core/scan.js';
import { DragCopies, type DragDeps } from '../src/main/drag-copies.js';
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
    metaReader: { shiftDates: async (file: string, minutes: number) => { shifted.push(file); await fs.appendFile(file, ` +${minutes}`); } } as DragDeps['metaReader'],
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
