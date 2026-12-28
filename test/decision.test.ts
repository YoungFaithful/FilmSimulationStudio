import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildPlan } from '../src/core/plan.js';
import { scanSource } from '../src/core/scan.js';
import { createStore } from '../src/core/store.js';
import type { ScanResult } from '../src/shared/ipc.js';
import type { DestFolders, Mark, PlanOptions } from '../src/shared/types.js';
import type { PagePhoto } from '../src/renderer/state.js';
import { tempDir, writeFile } from './helpers/files.js';

const load = () => import('../src/renderer/decision.js');
/** Every mark an earlier version could have stored, contradictory ones included. */
const OLD_MARKS: Mark[] = Array.from({ length: 16 }, (_, bits) => ({
  ...(bits & 1 && { reject: true as const }), ...(bits & 2 && { keep: true as const }), ...(bits & 4 && { raw: true as const }), ...(bits & 8 && { edit: true as const }),
}));

test('three states: kept without a mark, dropped, with RAW; an old "keep" means kept', async () => {
  const { decisionOf } = await load();
  assert.deepEqual([{}, { keep: true }, { reject: true }, { raw: true }, { keep: true, raw: true }, { edit: true }].map((m) => decisionOf(m as Mark)),
    [null, null, 'dropped', 'raw', 'raw', null]);
  assert.equal(decisionOf({ reject: true, keep: true }), null, 'when in doubt, do not delete');
  assert.equal(decisionOf({ reject: true, raw: true }), 'dropped', 'as in the plan');
});

test('the same action again takes it back, another one replaces it', async () => {
  const { decided, isTakenBack } = await load();
  assert.deepEqual(decided({}, 'dropped', false), { reject: true });
  assert.deepEqual(decided({ reject: true }, 'dropped', true), {});
  assert.deepEqual(decided({ reject: true }, 'raw', false), { raw: true }, 'one at a time');
  assert.deepEqual(decided({ raw: true }, 'dropped', false), { reject: true, raw: true }, 'the wish for the RAW file is remembered');
  assert.deepEqual(decided({ keep: true }, 'dropped', false), { reject: true }, 'an old "keep" must not veto a new decision');
  assert.deepEqual(decided({ reject: true, raw: true }, 'dropped', true), { raw: true }, 'and counts again');
  for (const decision of ['dropped', 'raw'] as const) for (const isBack of [true, false]) assert.equal(decided({ edit: true }, decision, isBack).edit, true, 'still protects the RAW file');
  assert.equal(isTakenBack([{ reject: true }, { reject: true }], 'dropped'), true);
  assert.equal(isTakenBack([{ reject: true }, {}], 'dropped'), false, 'a mixed selection is dropped as a whole first');
  assert.equal(isTakenBack([], 'raw'), false);
});

/** Presses buttons or keys on photos the way app.ts does, and returns what is stored. */
async function pressing(marks: Mark[]) {
  const s = await import('../src/renderer/state.js');
  const { decided, isTakenBack } = await load();
  const photos = marks.map((_mark, id) => ({ id, name: `P${id}`, key: `P${id}`, image: 'HIF', raw: true, versions: [], files: [] }) as unknown as PagePhoto);
  s.setSource({ photos, marks: Object.fromEntries(marks.flatMap((mark, id) => (Object.keys(mark).length ? [[`P${id}`, mark]] : []))), history: { backup: {}, upload: {} } } as unknown as ScanResult);
  return {
    s,
    marks: () => photos.map(s.markOf),
    press(...keys: ('R' | '⌫')[]) {
      for (const key of keys) {
        const decision = key === 'R' ? 'raw' : 'dropped';
        const isBack = isTakenBack(photos.map(s.markOf), decision);
        s.changeMarks(photos, (mark) => decided(mark, decision, isBack));
      }
      return photos.map(s.markOf);
    },
  };
}
function fakeWindow(t: TestContext) {
  globalThis.window = { ft: { setMarks: () => {} } } as unknown as typeof globalThis.window;
  t.after(() => { delete (globalThis as Partial<typeof globalThis>).window; });
}

test('sequences of presses: taking a drop back never loses "Keep RAW"', async (t) => {
  fakeWindow(t);
  const after = async (...keys: ('R' | '⌫')[]) => (await pressing([{}])).press(...keys)[0];
  assert.deepEqual(await after('R', '⌫'), { reject: true, raw: true });
  assert.deepEqual(await after('R', '⌫', '⌫'), { raw: true });
  assert.deepEqual(await after('R', '⌫', '⌫', '⌫', '⌫'), { raw: true }, 'however often');
  assert.deepEqual(await after('⌫', 'R'), { raw: true }, 'no longer dropped');
  assert.deepEqual(await after('⌫', 'R', 'R'), {});
  assert.deepEqual(await after('R', '⌫', 'R'), { raw: true });
  assert.deepEqual(await after('R', 'R', '⌫', '⌫'), {}, 'a wish that was taken back stays taken back');
  assert.deepEqual(await after('⌫', '⌫'), {});
});

test('a selection that is dropped and taken back has the marks it had', async (t) => {
  fakeWindow(t);
  const before: Mark[] = [{ raw: true }, {}, { edit: true }, { raw: true, edit: true }];
  const { press, marks } = await pressing(before);
  press('⌫');
  assert.deepEqual(marks().map((m) => m.reject), [true, true, true, true]);
  assert.deepEqual(press('⌫'), before);
});

test('undo and redo go through the same marks', async (t) => {
  fakeWindow(t);
  const { s, press, marks } = await pressing([{}, { raw: true }]);
  const seen = [marks(), press('⌫'), press('⌫'), press('R'), press('⌫')];
  assert.deepEqual(seen.at(-1), [{ reject: true, raw: true }, { reject: true, raw: true }]);
  for (const step of [3, 2, 1, 0]) {
    assert.equal(await s.undo(), true);
    assert.deepEqual(marks(), seen[step]);
  }
  for (const step of [1, 2, 3, 4]) {
    assert.equal(await s.redo(), true);
    assert.deepEqual(marks(), seen[step]);
  }
});

test('marks stored by earlier versions copy and delete exactly the same files under the new states', async (t) => {
  const { decided, decisionOf } = await load();
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  for (const name of ['P.HIF', 'P.RAF', 'R.RAF', 'V.MOV', 'J.JPG']) await writeFile(path.join(root, 'DCIM', name));
  const { photos } = await scanSource(root);
  const settings = Object.fromEntries(['backup', 'upload', 'rejects'].map((d) => [`${d}Dir`, path.join(base, d)])) as unknown as DestFolders;
  const summaryOf = async (marks: Record<string, Mark>, options: PlanOptions) => {
    const plan = await buildPlan({ root, photos, marks, history: {}, settings, options });
    return { deletes: plan.deletes.map((d) => [path.basename(d.path), d.reason, d.needsCopy]).sort(), copies: plan.jobs.map((j) => [j.dest, path.basename(j.src)]).sort() };
  };
  const names = (mark: Mark, extra: boolean) => {
    const isDropped = mark.reject && !mark.keep;
    return isDropped ? ['P.HIF', 'P.RAF'] : extra && !mark.raw && !mark.edit ? ['P.RAF'] : [];
  };
  for (const old of OLD_MARKS) {
    const key = photos.find((p) => p.name === 'P')!.key;
    const store = createStore(path.join(base, `data-${JSON.stringify(old).replace(/\W/g, '')}`));
    store.setMarks(root, [{ key, mark: old }]);
    const stored = store.getMarks(root)[key] ?? {};
    await store.flush();
    const state = decisionOf(stored);
    assert.equal(state, decisionOf(old), 'reading it back changes nothing');
    const today = state ? decided(stored, state, false) : decided(decided(stored, 'dropped', false), 'dropped', true);
    assert.equal(today.edit, old.edit, 'no way to a decision loses the protection of the RAW file');
    // Dropping and taking it back is as if nothing had happened; for a dropped photo: as if it had never been dropped.
    const { reject: _reject, keep: _keep, ...neverDropped } = old;
    const isDropped = state === 'dropped';
    const takenBack = decided(isDropped ? stored : decided(stored, 'dropped', false), 'dropped', true);
    assert.deepEqual(takenBack, neverDropped, JSON.stringify(old));
    for (const delUnmarkedRaw of [false, true]) for (const keepRejects of [false, true]) {
      const options = { backup: true, upload: true, del: true, delUnmarkedRaw, keepRejects };
      const before = await summaryOf({ [key]: old }, options);
      const label = JSON.stringify([old, options]);
      assert.deepEqual(await summaryOf({ [key]: stored }, options), before, label);
      assert.deepEqual(await summaryOf({ [key]: today }, options), before, label);
      const after = await summaryOf({ [key]: takenBack }, options);
      assert.deepEqual(after, await summaryOf({ [key]: neverDropped }, options), `${label} dropped and taken back`);
      if (old.edit || old.raw) assert.ok(!after.deletes.some(([name]) => name === 'P.RAF'), `${label} the RAW file is protected`);
      if (old.raw) assert.ok(after.copies.some(([dest, name]) => dest === 'backup' && name === 'P.RAF'), `${label} the RAW file is backed up`);
      assert.deepEqual(before.deletes.map(([name]) => name), names(old, delUnmarkedRaw), label);
    }
    assert.deepEqual((await summaryOf({ [key]: old }, { del: false, delUnmarkedRaw: true })).deletes, [], 'nothing without the switch');
  }
});
