import test from 'node:test';
import assert from 'node:assert/strict';
import type { Flow } from '../src/shared/types.js';
import type { FilterName } from '../src/renderer/state.js';

const load = () => import('../src/renderer/visible.js');
const ALL: Flow = { cull: true, develop: true, share: true, backup: true };
const counts = (some: Partial<Record<FilterName, number>> = {}) => ({ all: 10, rejected: 0, raw: 0, developed: 0, video: 0, new: 0, ...some }) as Record<FilterName, number>;
const file = { path: '/card/a' } as never;
const both = { image: file, raw: file };
const rawOnly = { image: null, raw: file } as never;
const pictureOnly = { image: file, raw: null } as never;

test('a filter is offered only when it separates photos', async () => {
  const { shownFilters } = await load();
  assert.deepEqual(shownFilters(counts(), 'all', ALL), [], 'nothing to filter: not even "all"');
  assert.deepEqual(shownFilters(counts({ rejected: 10 }), 'all', ALL), [], 'would show everything');
  assert.deepEqual(shownFilters(counts({ rejected: 2, video: 1 }), 'all', ALL), ['all', 'rejected', 'video']);
  assert.deepEqual(shownFilters(counts({ kept: 10 }), 'kept', ALL), [], 'where every view begins: nothing dropped yet, so no choice');
  assert.deepEqual(shownFilters(counts({ kept: 8, rejected: 2 }), 'kept', ALL), ['all', 'kept', 'rejected']);
  assert.deepEqual(shownFilters(counts({ kept: 0, rejected: 10 }), 'kept', ALL), ['all', 'kept'], 'everything dropped: a way back to all');
});

test('the filter in use stays, so that there is a way back', async () => {
  const { shownFilters } = await load();
  assert.deepEqual(shownFilters(counts(), 'rejected', ALL), ['all', 'rejected']);
  assert.deepEqual(shownFilters(counts({ raw: 3 }), 'raw', { ...ALL, cull: false }), ['all', 'raw']);
});

test('filters of a step that is switched off are not offered', async () => {
  const { shownFilters } = await load();
  const some = counts({ rejected: 2, raw: 3, developed: 4, video: 5, new: 6 });
  assert.deepEqual(shownFilters(some, 'all', { ...ALL, cull: false }), ['all', 'developed', 'video', 'new']);
  assert.deepEqual(shownFilters(some, 'all', { cull: true, develop: false, share: true, backup: false }), ['all', 'rejected', 'raw', 'video']);
});

test('without a selection the bar offers only what concerns the whole card', async () => {
  const { barContent } = await load();
  assert.deepEqual(barContent([], ALL), { actions: ['finish'], primary: 'finish' });
  assert.deepEqual(barContent([], { ...ALL, backup: false }), { actions: [], primary: null });
});

test('with photos the bar offers what fits them, and one filled button', async () => {
  const { barContent } = await load();
  assert.deepEqual(barContent([both], ALL), { actions: ['drop', 'keepRaw', 'drag', 'finish', 'develop'], primary: 'develop' });
  assert.deepEqual(barContent([pictureOnly], ALL), { actions: ['drop', 'drag', 'finish'], primary: 'finish' }, 'nothing to develop');
  assert.deepEqual(barContent([rawOnly], ALL).actions, ['drop', 'drag', 'finish', 'develop'], 'a RAW file alone is backed up anyway');
  for (const canDevelop of [true, false]) {
    assert.deepEqual(barContent([pictureOnly], ALL, true, canDevelop).actions, barContent([both], ALL, true, canDevelop).actions, 'the buttons do not move from photo to photo');
  }
  assert.equal(barContent([pictureOnly], ALL, true).primary, 'finish', 'but only what is possible is filled');
  assert.equal(barContent([pictureOnly, both], ALL).primary, 'develop');
  assert.deepEqual(barContent([both], null).actions, barContent([both], ALL).actions, 'not asked yet: everything');
});

test('a copied location can be pasted from the bar, with a selection only', async () => {
  const { barContent } = await load();
  assert.deepEqual(barContent([both], ALL, false, true, true).actions, ['drop', 'keepRaw', 'pasteLocation', 'drag', 'finish', 'develop']);
  assert.deepEqual(barContent([], ALL, false, true, true).actions, ['finish']);
});

test('where the camera cannot develop, backing up is the next step', async () => {
  const { barContent } = await load();
  assert.deepEqual(barContent([both], ALL, false, false), { actions: ['drop', 'keepRaw', 'drag', 'develop', 'finish'], primary: 'finish' });
  assert.equal(barContent([rawOnly], ALL, false, false).primary, 'finish');
  assert.equal(barContent([both], { ...ALL, backup: false }, false, false).primary, null, 'never a page that only says "Mac only"');
});

test('backing up is offered whatever is selected', async () => {
  const { barContent } = await load();
  for (const photos of [[], [both], [rawOnly], [pictureOnly], [both, rawOnly, pictureOnly]]) for (const keepsPlace of [true, false]) for (const canDevelop of [true, false]) {
    assert.ok(barContent(photos, ALL, keepsPlace, canDevelop).actions.includes('finish'));
  }
});

test('the bar follows the steps', async () => {
  const { barContent } = await load();
  assert.deepEqual(barContent([both], { cull: false, develop: false, share: true, backup: false }), { actions: ['drag'], primary: null });
  assert.deepEqual(barContent([both], { cull: true, develop: false, share: false, backup: true }), { actions: ['drop', 'keepRaw', 'finish'], primary: 'finish' });
  assert.deepEqual(barContent([both], { cull: true, develop: true, share: false, backup: false }).actions, ['drop', 'develop']);
});

test('the file type is named only where a photo differs', async () => {
  const { rawIsUsual, rawNote } = await load();
  const photo = (image: unknown, raw: unknown, video = false) => ({ image, raw: Boolean(raw), video }) as never;
  assert.equal(rawNote(photo(file, true), true), null);
  assert.equal(rawNote(photo(file, false), true), 'without');
  assert.equal(rawNote(photo(file, true), false), 'with');
  assert.equal(rawNote(photo(null, true), true), 'only');
  assert.equal(rawNote(photo(null, false, true), true), null, 'a video never has one');
  assert.equal(rawIsUsual([photo(file, true), photo(file, true), photo(file, false), photo(null, false, true)]), true);
  assert.equal(rawIsUsual([photo(file, true), photo(file, false), photo(file, false)]), false);
});

test('a closed group says its values in one line, without what is off or 0', async () => {
  const { GROUPS, groupSummary } = await import('../src/renderer/look-text.js');
  const { SETTINGS } = await import('../src/core/look.mjs');
  const asShot = { look: { film: 'provia', 'dynamic-range': '100', highlight: '0', shadow: '0', 'push-pull': '0', wb: 'auto', 'wb-shift': '0:0', colour: '0', 'colour-chrome': 'off', 'fx-blue': 'off' } } as never;
  const light = GROUPS.find(([name]) => name === 'gLight')![1];
  const colour = GROUPS.find(([name]) => name === 'gColour')![1];
  assert.equal(groupSummary(light, {}, asShot), 'DR100');
  assert.match(groupSummary(light, { shadow: '-1', 'push-pull': '0.33' }, asShot), /^\+.*EV · DR100 · Shadows .1$/);
  assert.match(groupSummary(colour, { kelvin: '5600' }, asShot), /^5600.*K$/, 'a colour temperature replaces the mode');
  assert.equal(groupSummary(['highlight', 'shadow'], {}, asShot), 'Neutral');
  assert.deepEqual(GROUPS.flatMap(([, keys]) => keys).sort(), Object.keys(SETTINGS).sort(), 'every setting has its place, once');
});
