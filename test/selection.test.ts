/** Selecting works the same in the overview, in the single photo and in the photo lab: all of them use these rules. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { PagePhoto } from '../src/renderer/state.js';
import type { ScanResult } from '../src/shared/ipc.js';
import type { PhotoLite } from '../src/shared/types.js';

const tick = { target: { closest: (selector: string) => selector === '.tick' } } as unknown as MouseEvent;
const plain = (keys: Partial<MouseEvent> = {}) => ({ target: { closest: () => null }, ...keys }) as unknown as MouseEvent;

test('circle, Cmd-click, Shift-click and clear', async (t) => {
  const s = await import('../src/renderer/state.js');
  const photos = ['A', 'B', 'C', 'D', 'E'].map((name, id) => ({ id, name, key: name, versions: [], files: [] }) as unknown as PagePhoto);
  s.setSource({ photos, marks: { D: { reject: true } }, history: { backup: {}, upload: {} } } as unknown as ScanResult);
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
  assert.deepEqual(s.targetPhotos(), [photos[3]], 'Keep and Reject mean the photo on the screen');
  s.setFilter('open');
  assert.equal(names(), 'ABCE');
  s.selectAll(s.state.view);
  s.setFilter('rejected');
  assert.equal(names(), '', 'hidden photos are never selected');
  s.clearSelection();

  globalThis.window = { ft: { setMarks: () => {} } } as unknown as typeof globalThis.window;
  t.after(() => { delete (globalThis as Partial<typeof globalThis>).window; });
  assert.equal(s.changeMarks([photos[0]], () => ({ keep: true })), true);
  assert.equal(s.changeMarks([photos[0]], () => ({ keep: true })), false, 'nothing to undo');

  s.updateVersions({ id: 0, key: 'A', size: 1, files: [], versions: [{ id: 'v1', name: 'A_velvia.HIF' }] } as unknown as PhotoLite);
  assert.equal(s.faceOf(photos[0]), 'v1', 'the newest developed picture stands for the photo');
  s.updateVersions({ id: 1, key: 'other', versions: [{ id: 'v2' }] } as unknown as PhotoLite);
  assert.deepEqual(photos[1].versions, [], 'an answer about an earlier scan changes nothing');
});
