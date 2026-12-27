'use strict';
/** The way from summary over confirmation to deletion, with a real store and fakes for everything Electron provides. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createStore } = require('../src/core/store');
const { Session } = require('../src/main/session');
const { tempDir, writeFile, tree } = require('./helpers/files');

const CARD = ['BAD.HIF', 'BAD.RAF', 'GOOD.HIF', 'GOOD.RAF'];
const OPTIONS = { backup: true, del: true, keepRejects: true };

async function setup(t, { confirm = true } = {}) {
  let store = null;
  t.after(() => store?.flush()); // before the folder is removed: the store writes with a delay
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  const userData = path.join(base, 'user-data');
  for (const f of CARD) await writeFile(path.join(root, f));
  store = createStore(userData);
  const confirmed = [];
  const session = new Session({
    store,
    metaReader: { read: async () => ({}), readMany: async (photos) => photos.map(() => ({})), shiftDates: async () => {} },
    previews: { warm: async () => {} },
    getSettings: () => ({ backupDir: path.join(base, 'backup'), rejectsDir: path.join(base, 'rejects') }),
    send: () => {},
    confirmDelete: async (plan) => {
      confirmed.push(plan.deletes.map((d) => path.relative(root, d.path)).sort());
      return confirm;
    },
  });
  const { photos } = await session.scan(root);
  const mark = (name, value) => session.setMarks([{ key: photos.find((p) => p.name === name).key, mark: value }]);
  const outside = async () => (await tree(base)).filter((f) => /^(backup|rejects)/.test(f));
  return { base, root, userData, store, session, mark, confirmed, outside };
}

test('a mark that changes after the summary stops the run', async (t) => {
  const { root, session, mark, confirmed, outside } = await setup(t);
  mark('BAD', { reject: true });
  await session.previewPlan(OPTIONS);
  mark('GOOD', { reject: true });
  assert.deepEqual(await session.runPlan(OPTIONS), { status: 'changed' });
  assert.deepEqual([confirmed, await tree(root), await outside()], [[], CARD, []]);
});

test('without a summary nothing runs', async (t) => {
  const { root, session, mark } = await setup(t);
  mark('BAD', { reject: true });
  assert.deepEqual(await session.runPlan(OPTIONS), { status: 'changed' });
  assert.deepEqual(await tree(root), CARD);
});

test('a declined confirmation copies and deletes nothing', async (t) => {
  const { root, session, mark, confirmed, outside } = await setup(t, { confirm: false });
  mark('BAD', { reject: true });
  await session.previewPlan(OPTIONS);
  assert.deepEqual(await session.runPlan(OPTIONS), { status: 'cancelled' });
  assert.equal(confirmed.length, 1);
  assert.deepEqual([await tree(root), await outside()], [CARD, []]);
});

test('a confirmed run deletes exactly the files of the summary, once', async (t) => {
  const { root, session, store, mark, confirmed } = await setup(t);
  mark('BAD', { reject: true });
  assert.equal((await session.previewPlan(OPTIONS)).del.files, 2);
  const { status, result, saveError } = await session.runPlan(OPTIONS);
  assert.deepEqual([status, result.failed, result.deleted, saveError], ['done', [], 2, undefined]);
  assert.deepEqual(confirmed, [['BAD.HIF', 'BAD.RAF']]);
  assert.deepEqual(await tree(root), ['GOOD.HIF', 'GOOD.RAF']);
  assert.deepEqual(store.getMarks(root), {});
  assert.deepEqual(await session.runPlan(OPTIONS), { status: 'changed' });
});

test('a history that cannot be written deletes nothing, and the result is still returned', async (t) => {
  const { root, userData, session, store, mark } = await setup(t);
  mark('BAD', { reject: true });
  await session.previewPlan(OPTIONS);
  await store.flush();
  await fs.chmod(userData, 0o555);
  const { status, result, saveError } = await session.runPlan(OPTIONS).finally(() => fs.chmod(userData, 0o755));
  assert.equal(status, 'done');
  assert.ok(result.failed.length > 0);
  assert.equal(result.deleted, 0);
  assert.match(saveError, /EACCES/);
  assert.deepEqual(await tree(root), CARD);
});

test('marks for photos of another source are ignored', async (t) => {
  const { root, session, store, mark } = await setup(t);
  session.setMarks([{ key: 'OTHER|1|1', mark: { reject: true } }]);
  assert.deepEqual(store.getMarks(root), {});
  mark('GOOD', { keep: true });
  assert.equal(Object.keys(store.getMarks(root)).length, 1);
});

test('an old reject does not return when a duplicate that changed the key is gone', async (t) => {
  const { root, session, store, mark } = await setup(t);
  mark('BAD', { reject: true });
  const copy = await writeFile(path.join(root, 'copy/BAD.HIF'));
  const { photos } = await session.scan(root);
  session.setMarks([{ key: photos.find((p) => p.key.endsWith('|BAD.HIF')).key, mark: { keep: true } }]);
  await fs.rm(copy);
  assert.deepEqual((await session.scan(root)).marks, {});
  assert.equal(Object.values(store.getMarks(root)).some((m) => m.reject), false);
});
