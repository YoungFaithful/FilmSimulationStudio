import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildPlan } from '../src/core/plan.js';
import { scanSource } from '../src/core/scan.js';
import { createStore } from '../src/core/store.js';
import type { DestFolders, Mark, PlanOptions } from '../src/shared/types.js';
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
  assert.deepEqual(decided({ raw: true }, 'dropped', false), { reject: true });
  assert.deepEqual(decided({ keep: true }, 'dropped', false), { reject: true }, 'an old "keep" must not veto a new decision');
  assert.deepEqual(decided({ reject: true, raw: true }, 'dropped', true), { raw: true }, 'the old wish for the RAW file counts again');
  for (const decision of ['dropped', 'raw'] as const) for (const isBack of [true, false]) assert.equal(decided({ edit: true }, decision, isBack).edit, true, 'still protects the RAW file');
  assert.equal(isTakenBack([{ reject: true }, { reject: true }], 'dropped'), true);
  assert.equal(isTakenBack([{ reject: true }, {}], 'dropped'), false, 'a mixed selection is dropped as a whole first');
  assert.equal(isTakenBack([], 'raw'), false);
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
    const today = state ? decided(stored, state, false) : (stored.edit ? { edit: true as const } : {});
    for (const delUnmarkedRaw of [false, true]) for (const keepRejects of [false, true]) {
      const options = { backup: true, upload: true, del: true, delUnmarkedRaw, keepRejects };
      const before = await summaryOf({ [key]: old }, options);
      const label = JSON.stringify([old, options]);
      assert.deepEqual(await summaryOf({ [key]: stored }, options), before, label);
      assert.deepEqual(await summaryOf({ [key]: today }, options), before, label);
      assert.deepEqual(before.deletes.map(([name]) => name), names(old, delUnmarkedRaw), label);
    }
    assert.deepEqual((await summaryOf({ [key]: old }, { del: false, delUnmarkedRaw: true })).deletes, [], 'nothing without the switch');
  }
});
