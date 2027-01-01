/** Selecting works the same in the overview, in the single photo and in the photo lab: all of them use these rules. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { PagePhoto } from '../src/renderer/state.js';
import type { ScanResult } from '../src/shared/ipc.js';
import type { ExportResult, PhotoLite } from '../src/shared/types.js';

const tick = { target: { closest: (selector: string) => selector === '.tick' } } as unknown as MouseEvent;
const plain = (keys: Partial<MouseEvent> = {}) => ({ target: { closest: () => null }, ...keys }) as unknown as MouseEvent;

test('circle, Cmd-click, Shift-click and clear', async (t) => {
  const s = await import('../src/renderer/state.js');
  const photos = ['A', 'B', 'C', 'D', 'E'].map((name, id) => ({ id, name, key: name, versions: [], files: [] }) as unknown as PagePhoto);
  s.setSource({ photos, marks: { D: { reject: true } }, history: { backup: {}, upload: {} } } as unknown as ScanResult);
  s.setFilter('all'); // a card opens without the dropped photos; this is about all five
  const names = () => s.selectedPhotos().map((p) => p.name).join('');
  const click = (name: string, event: MouseEvent) => s.clickSelects(s.state.view, photos.find((p) => p.name === name)!, event);

  assert.equal(click('A', plain()), false, 'a click only moves on');
  assert.equal(names(), '');
  click('C', plain({ metaKey: true }));
  assert.equal(names(), 'AC', 'as in the Finder: the photo clicked before counts');
  click('E', tick);
  assert.equal(names(), 'ACE');
  click('C', tick);
  assert.equal(names(), 'AE');
  assert.equal(click('B', plain()), false);
  assert.equal(names(), 'AE', 'a click elsewhere loses nothing');
  click('D', plain({ shiftKey: true }));
  assert.equal(names(), 'ABCDE');
  click('C', plain({ shiftKey: true }));
  assert.equal(names(), 'ABCE', 'the range can be made smaller again');

  s.state.mode = 'grid';
  assert.equal(s.targetPhotos().length, 4);
  s.state.mode = 'loupe';
  s.setCurrent(photos[3]);
  assert.deepEqual(s.targetPhotos(), [photos[3]], 'Drop and Keep RAW mean the photo on the screen');
  s.selectAll(s.state.view);
  assert.equal(names(), 'ABCDE');
  s.setFilter('rejected');
  assert.equal(names(), 'D');
  s.setFilter('raw');
  assert.equal(names(), '', 'hidden photos are never selected');
  s.clearSelection();

  globalThis.window = { ft: { setMarks: () => {} } } as unknown as typeof globalThis.window;
  t.after(() => { delete (globalThis as Partial<typeof globalThis>).window; });
  assert.equal(s.changeMarks([photos[0]], () => ({ raw: true })), true);
  assert.equal(s.changeMarks([photos[0]], () => ({ raw: true })), false, 'nothing to undo');

  s.updateVersions({ id: 0, key: 'A', size: 1, files: [], versions: [{ id: 'v1', name: 'A_velvia.HIF' }] } as unknown as PhotoLite);
  assert.equal(s.faceOf(photos[0]), 'v1', 'the newest developed picture stands for the photo');
  s.updateVersions({ id: 1, key: 'other', versions: [{ id: 'v2' }] } as unknown as PhotoLite);
  assert.deepEqual(photos[1].versions, [], 'an answer about an earlier scan changes nothing');
});

/** A fresh source with one RAW per letter, without the RAW for small letters. */
async function open(letters: string) {
  const s = await import('../src/renderer/state.js');
  const photos = [...letters].map((name, id) => ({ id, name, key: name, raw: name < 'a', versions: [], files: [] }) as unknown as PagePhoto);
  s.setSource({ photos, marks: {}, history: { backup: {}, upload: {} } } as unknown as ScanResult);
  s.state.mode = 'grid';
  s.state.menuPhotos = null;
  return { s, photos };
}
const names = (photos: PagePhoto[] | null) => photos && photos.map((p) => p.name).join('');

test('who a Keep or Reject is about: selection, photo with the frame, photo that was clicked', async () => {
  const { s, photos } = await open('ABCD');
  s.setCurrent(photos[3]);
  assert.deepEqual([names(s.targetPhotos()), names(s.keyPhotos())], ['D', 'D'], 'nothing selected: the photo with the frame');
  for (const i of [0, 1]) s.toggleSelected(photos[i]);
  assert.equal(names(s.targetPhotos()), 'AB', 'a button means the selection');
  assert.equal(names(s.keyPhotos()), 'D', 'a key means the frame outside of the selection');
  assert.deepEqual([names(s.clickedPhotos(photos[2])), s.clickedPhotos(photos[0])], ['C', null], 'a context menu: the clicked photo, or the selection it belongs to');
  s.setCurrent(photos[1]);
  assert.equal(s.keyPhotos(), null, 'the frame is part of the selection: all of it');
  s.state.mode = 'loupe';
  assert.deepEqual([names(s.targetPhotos()), names(s.clickedPhotos(photos[1]))], ['B', 'B'], 'in the single photo only the one that is shown');
});

test('the lab shows the photos it was opened with, or all that have a RAW file', async () => {
  const { s, photos } = await open('ABcD');
  assert.equal(s.labScope([photos[1]]), null, 'one photo is no limit');
  const scope = s.labScope([photos[0], photos[3]]);
  assert.deepEqual([names(s.labList(scope, false)), names(s.labList(scope, true)), names(s.labList(null, false))], ['AD', 'ABD', 'ABD']);
});

test('an unsaved picture stays offered after another look and another scan, until it is saved or given up', async () => {
  const { s, photos } = await open('AB');
  const failed = (kept: string | undefined, name: string, code: string) => ({ id: 0, name, error: { code, reason: '' }, ...(kept && { kept }) }) as ExportResult['failed'][number];
  s.addUnsaved([failed('u1', 'A', 'save'), failed(undefined, 'B', 'raf'), failed('u2', 'B', 'time')]);
  const offered = () => s.state.unsaved.map((p) => [p.token, p.name, p.isTimeProblem]);
  assert.deepEqual(offered(), [['u1', 'A', false], ['u2', 'B', true]]);
  photos[0].shot = { asShot: null, edits: {}, wish: null, notes: [], kept: null }; // what another look leaves
  photos[1].shot = { asShot: null, edits: {}, wish: null, notes: [], kept: 'u2', failed: true };
  s.settleUnsaved('u2', true);
  assert.deepEqual([photos[1].shot.kept, photos[1].shot.done, photos[1].shot.failed, photos[0].shot.done], [null, true, false, undefined]);
  await open('XY');
  s.clearSource();
  assert.deepEqual(offered(), [['u1', 'A', false]]);
  s.settleUnsaved('u1', false);
  assert.deepEqual(offered(), []);
});
