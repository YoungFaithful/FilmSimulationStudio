/** Setting, copying, removing and undoing locations in the page, with a stand-in for the main process. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { LocationEdit } from '../src/core/location.mjs';
import type { ScanResult } from '../src/shared/ipc.js';
import type { PagePhoto } from '../src/renderer/state.js';

const GATE = { latitude: 52.5163, longitude: 13.3777 };
const OPERA = { latitude: -33.8568, longitude: 151.2153 };

interface Change { id: number; edit: LocationEdit | null }
async function open(t: test.TestContext) {
  const s = await import('../src/renderer/state.js');
  const l = await import('../src/renderer/location-state.js');
  const calls: Change[][] = [];
  const main = { fails: false };
  globalThis.window = { ft: { setLocations: async (changes: Change[]) => {
    if (main.fails) throw new Error('injected');
    calls.push(changes);
    return changes.map(({ id, edit }) => ({ id, location: edit }));
  } } } as unknown as typeof globalThis.window;
  t.after(() => { delete (globalThis as Partial<typeof globalThis>).window; });
  const photos = ['A', 'B', 'C', 'D'].map((name, id) => ({ id, name, key: name, location: null, time: 10 - id, versions: [], files: [] }) as unknown as PagePhoto);
  s.setSource({ photos, marks: {}, history: { backup: {}, upload: {} } } as unknown as ScanResult);
  s.addMeta([{ id: 0, meta: { location: GATE, place: 'Gate' }, time: 10 }, { id: 1, meta: { location: null }, time: 9 }, { id: 2, meta: { location: null, place: 'Paris' }, time: 8 }]); // D is still unread
  return { s, l, photos, calls, main, names: () => s.state.view.map((p) => p.name).join('') };
}

test('what a photo shows: the edit first, then the file; the name in the file only for the place in the file', async (t) => {
  const { l, photos } = await open(t);
  assert.deepEqual(photos.map(l.locationOf), [GATE, null, null, undefined]);
  assert.deepEqual(photos.map(l.mayHaveLocation), [true, false, true, true], 'a name alone tells the place too, and unread means maybe');
  assert.equal(l.filePlace(photos[0]), 'Gate');
  await l.changeLocations([photos[0]], () => OPERA);
  assert.deepEqual([l.locationOf(photos[0]), l.filePlace(photos[0])], [OPERA, undefined]);
});

test('one step for a selection, undone and repeated as one', async (t) => {
  const { s, l, photos, calls } = await open(t);
  await l.changeLocations([photos[0]], () => OPERA);
  assert.equal(await l.changeLocations(photos, () => GATE), 4);
  assert.equal(await l.changeLocations(photos, () => GATE), 0, 'nothing new, no step');
  await s.undo();
  assert.deepEqual(photos.map((p) => p.location), [OPERA, null, null, null]);
  await s.redo();
  assert.deepEqual(photos.map((p) => p.location), [GATE, GATE, GATE, GATE]);
  await s.undo();
  await s.undo();
  assert.deepEqual([photos.map((p) => p.location), s.canUndo()], [[null, null, null, null], false]);
  assert.deepEqual(calls.slice(0, 2), [[{ id: 0, edit: OPERA }], [0, 1, 2, 3].map((id) => ({ id, edit: GATE }))]);
});

test('an undo that fails can be tried again', async (t) => {
  const { s, l, photos, main } = await open(t);
  await l.changeLocations([photos[1]], () => GATE);
  main.fails = true;
  await assert.rejects(s.undo());
  main.fails = false;
  assert.equal(s.canUndo(), true);
  await s.undo();
  assert.equal(photos[1].location, null);
});

test('removing is always noted, also where the file has nothing: a copy or a developed picture may have the location set before', async (t) => {
  const { s, l, photos } = await open(t);
  assert.deepEqual(photos.map(l.removalFor), Array(4).fill({ removed: true }));
  await l.changeLocations([photos[1]], () => GATE);
  await l.changeLocations([photos[1]], l.removalFor);
  assert.deepEqual(photos[1].location, { removed: true });
  await s.undo();
  assert.deepEqual(photos[1].location, GATE);
});

test('different edits for several photos are one call and one step: all or none', async (t) => {
  const { s, l, photos, calls, main } = await open(t);
  await l.changeLocations([photos[0]], () => OPERA);
  await l.changeLocations(photos, () => GATE);
  calls.length = 0;
  main.fails = true;
  await assert.rejects(s.undo());
  assert.deepEqual(photos.map((p) => p.location), Array(4).fill(GATE), 'nothing half done');
  main.fails = false;
  await s.undo();
  assert.deepEqual([calls.length, photos.map((p) => p.location)], [1, [OPERA, null, null, null]]);
});

test('a developed picture that still contains an earlier location is noticed, on the card and in the folder', async (t) => {
  const { l, photos } = await open(t);
  const [gate, nowhere] = photos;
  const outdated = (photo: PagePhoto, place: 'original' | 'folder', writtenLocation: string) => {
    photo.versions = [{ id: 'v', name: 'v', look: '', isBackedUp: false, place, writtenLocation }];
    return l.outdatedVersions(photo)[place];
  };
  const [AT_GATE, AT_OPERA] = ['52.516300,13.377700', '-33.856800,151.215300'];
  assert.deepEqual([outdated(gate, 'original', ''), outdated(gate, 'original', AT_GATE), outdated(gate, 'original', AT_OPERA), outdated(gate, 'folder', AT_OPERA)], [false, false, true, true]);
  assert.deepEqual([outdated(nowhere, 'original', AT_GATE), outdated(nowhere, 'original', 'none'), outdated(nowhere, 'original', '')], [true, false, false]);
  await l.changeLocations([gate, nowhere], l.removalFor);
  assert.deepEqual([outdated(gate, 'original', ''), outdated(gate, 'original', 'none'), outdated(nowhere, 'original', '')], [true, false, false]);
});

test('only photos without location: unread ones are left out, and one that gets a location leaves the list', async (t) => {
  const { s, l, photos, names } = await open(t);
  s.setFilter('noLocation');
  assert.equal(names(), 'BC');
  await l.changeLocations([photos[1]], () => GATE);
  assert.equal(names(), 'C');
  await l.changeLocations([photos[0]], l.removalFor);
  assert.equal(names(), 'AC');
  s.addMeta([{ id: 3, meta: { location: null }, time: 7 }]);
  assert.equal(names(), 'ACD');
  s.setFilter('all');
});

test('pasting is offered only while a location is copied and only where it changes something', async (t) => {
  const { s, l, photos } = await open(t);
  let told = 0;
  s.on('copied', () => { told += 1; });
  assert.equal(l.canPasteTo(photos), false, 'nothing copied yet');
  l.copyLocation(GATE);
  assert.equal(told, 1, 'the bar and the capture data hear of it');
  assert.deepEqual(photos.map((photo) => l.canPasteTo([photo])), [false, true, true, true], 'the first one is there already');
  await l.changeLocations(photos, () => GATE);
  assert.equal(l.canPasteTo(photos), false);
  assert.equal(l.canPasteTo([]), false);
});
