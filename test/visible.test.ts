import test from 'node:test';
import assert from 'node:assert/strict';
import type { Flow, Mark } from '../src/shared/types.js';
import type { FilterName } from '../src/renderer/state.js';

const load = () => import('../src/renderer/visible.js');
const ALL: Flow = { cull: true, develop: true, share: true, backup: true };
const counts = (some: Partial<Record<FilterName, number>> = {}) => ({ all: 10, open: 0, rejected: 0, raw: 0, developed: 0, video: 0, new: 0, ...some }) as Record<FilterName, number>;
const file = { path: '/card/a' } as never;
const both = { image: file, raw: file };
const rawOnly = { image: null, raw: file } as never;
const pictureOnly = { image: file, raw: null } as never;

test('a filter is offered only when it separates photos', async () => {
  const { shownFilters } = await load();
  assert.deepEqual(shownFilters(counts(), 'all', ALL), [], 'nothing to filter: not even "all"');
  assert.deepEqual(shownFilters(counts({ open: 10 }), 'all', ALL), [], 'would show everything');
  assert.deepEqual(shownFilters(counts({ open: 8, rejected: 2, video: 1 }), 'all', ALL), ['all', 'open', 'rejected', 'video']);
});

test('the filter in use stays, so that there is a way back', async () => {
  const { shownFilters } = await load();
  assert.deepEqual(shownFilters(counts(), 'rejected', ALL), ['all', 'rejected']);
  assert.deepEqual(shownFilters(counts({ open: 3 }), 'open', { ...ALL, cull: false }), ['all', 'open']);
});

test('filters of a step that is switched off are not offered', async () => {
  const { shownFilters } = await load();
  const some = counts({ open: 1, rejected: 2, raw: 3, developed: 4, video: 5, new: 6 });
  assert.deepEqual(shownFilters(some, 'all', { ...ALL, cull: false }), ['all', 'developed', 'video', 'new']);
  assert.deepEqual(shownFilters(some, 'all', { cull: true, develop: false, share: true, backup: false }), ['all', 'open', 'rejected', 'raw', 'video']);
});

test('without a selection the bar offers only what concerns the whole card', async () => {
  const { barContent } = await load();
  assert.deepEqual(barContent([], ALL), { actions: ['finish'], primary: 'finish' });
  assert.deepEqual(barContent([], { ...ALL, backup: false }), { actions: [], primary: null });
});

test('with photos the bar offers what fits them, and one filled button', async () => {
  const { barContent } = await load();
  assert.deepEqual(barContent([both], ALL), { actions: ['decide', 'takeRaw', 'drag', 'develop'], primary: 'develop' });
  assert.deepEqual(barContent([pictureOnly], ALL), { actions: ['decide', 'drag', 'finish'], primary: 'finish' }, 'nothing to develop');
  assert.deepEqual(barContent([rawOnly], ALL).actions, ['decide', 'drag', 'develop'], 'a RAW file alone is backed up anyway');
  assert.equal(barContent([pictureOnly, both], ALL).primary, 'develop');
  assert.deepEqual(barContent([both], null).actions, barContent([both], ALL).actions, 'not asked yet: everything');
});

test('the bar follows the steps', async () => {
  const { barContent } = await load();
  assert.deepEqual(barContent([both], { cull: false, develop: false, share: true, backup: false }), { actions: ['drag'], primary: null });
  assert.deepEqual(barContent([both], { cull: true, develop: false, share: false, backup: true }), { actions: ['decide', 'takeRaw', 'finish'], primary: 'finish' });
  assert.deepEqual(barContent([both], { cull: true, develop: true, share: false, backup: false }).actions, ['decide', 'develop']);
});

test('a decision is shown as taken only when it holds for all', async () => {
  const { allMarked } = await load();
  const keep: Mark = { keep: true };
  assert.equal(allMarked([keep, keep], 'keep'), true);
  assert.equal(allMarked([keep, {}], 'keep'), false);
  assert.equal(allMarked([], 'keep'), false);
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
