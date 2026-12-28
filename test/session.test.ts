/** The way from summary over confirmation to deletion, with a real store and fakes for everything Electron provides. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore, type DevelopedRecord, type Store } from '../src/core/store.js';
import { Session, type SessionDeps } from '../src/main/session.js';
import type { IpcEvents } from '../src/shared/ipc.js';
import type { Mark, RunOutcome } from '../src/shared/types.js';
import { linkFolder, noFolderPermissions, tempDir, writeFile, tree } from './helpers/files.js';

const CARD = ['BAD.HIF', 'BAD.RAF', 'GOOD.HIF', 'GOOD.RAF'];
const OPTIONS = { backup: true, del: true, keepRejects: true };

type Outcome = Extract<RunOutcome, { status: 'done' }>; // anything else fails the assertion on `status`

async function setup(t: TestContext, { confirm = true, card = CARD } = {}) {
  let store: Store | null = null;
  t.after(() => store?.flush()); // before the folder is removed: the store writes with a delay
  const base = await tempDir(t);
  const root = path.join(base, 'card');
  const userData = path.join(base, 'user-data');
  for (const f of card) await writeFile(path.join(root, f));
  store = createStore(userData);
  const confirmed: string[][] = [];
  const sent: Parameters<SessionDeps['send']>[] = [];
  const session = new Session({
    store,
    metaReader: { read: async () => ({}), readMany: async (photos) => photos.map(() => ({})), shiftDates: async () => {} },
    previews: { warm: async () => {} },
    getSettings: () => ({ backupDir: path.join(base, 'backup'), rejectsDir: path.join(base, 'rejects') }) as ReturnType<SessionDeps['getSettings']>,
    send: (...message) => { sent.push(message); },
    confirmDelete: async (plan) => {
      confirmed.push(plan.deletes.map((d) => path.relative(root, d.path)).sort());
      return confirm;
    },
  });
  const { photos } = await session.scan(root);
  const mark = (name: string, value: Mark) => session.setMarks([{ key: photos.find((p) => p.name === name)!.key, mark: value }]);
  const outside = async () => (await tree(base)).filter((f) => /^(backup|rejects)/.test(f));
  return { base, root, userData, store, session, mark, confirmed, outside, sent, photos };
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
  const { status, result, saveError } = await session.runPlan(OPTIONS) as Outcome;
  assert.deepEqual([status, result.failed, result.deleted, saveError], ['done', [], 2, undefined]);
  assert.deepEqual(confirmed, [['BAD.HIF', 'BAD.RAF']]);
  assert.deepEqual(await tree(root), ['GOOD.HIF', 'GOOD.RAF']);
  assert.deepEqual(store.getMarks(root), {});
  assert.deepEqual(await session.runPlan(OPTIONS), { status: 'changed' });
});

test('a history that cannot be written deletes nothing, and the result is still returned', { skip: noFolderPermissions }, async (t) => {
  const { root, userData, session, store, mark } = await setup(t);
  mark('BAD', { reject: true });
  await session.previewPlan(OPTIONS);
  await store.flush();
  await fs.chmod(userData, 0o555);
  const { status, result, saveError } = await session.runPlan(OPTIONS).finally(() => fs.chmod(userData, 0o755)) as Outcome;
  assert.equal(status, 'done');
  assert.ok(result.failed.length > 0);
  assert.equal(result.deleted, 0);
  assert.match(saveError!, /EACCES/);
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
  session.setMarks([{ key: photos.find((p) => p.key.endsWith('|BAD.HIF'))!.key, mark: { keep: true } }]);
  await fs.rm(copy);
  assert.deepEqual((await session.scan(root)).marks, {});
  assert.equal(Object.values(store.getMarks(root)).some((m) => m.reject), false);
});

test('marks and shifts return after a rescan and reach the plan', async (t) => {
  const { root, session, mark } = await setup(t);
  mark('GOOD', { raw: true });
  const { id, key } = session.source!.photos.find((p) => p.name === 'GOOD')!;
  session.setTimeShift([id], 60);
  const again = await session.scan(root);
  assert.deepEqual([again.root, again.marks], [root, { [key]: { raw: true } }]);
  assert.equal(again.photos.find((p) => p.key === key)!.shiftMin, 60);
  assert.equal((await session.previewPlan({ backup: true })).shifted.photos, 1);
});

test('the same folder opened through a symlink keeps marks and shifts', async (t) => {
  const { base, root, session, mark } = await setup(t);
  mark('GOOD', { raw: true });
  const { id, key } = session.source!.photos.find((p) => p.name === 'GOOD')!;
  session.setTimeShift([id], 60);
  await linkFolder(root, path.join(base, 'link'));
  const again = await session.scan(path.join(base, 'link'));
  assert.deepEqual([again.root, again.marks], [root, { [key]: { raw: true } }]);
  assert.equal(again.photos.find((p) => p.key === key)!.shiftMin, 60);
});

test('a RAW marked in the whole folder is not deleted when only a subfolder is open', async (t) => {
  const { base, root, session, mark } = await setup(t);
  await session.scan(base);
  mark('GOOD', { raw: true });
  assert.deepEqual((await session.scan(root)).marks, {});
  assert.equal((await session.previewPlan({ del: true, delUnmarkedRaw: true })).del.files, 1);
});

test('an older summary that finishes late does not replace the newest one', async (t) => {
  const { root, session, mark } = await setup(t);
  mark('BAD', { reject: true });
  const finished: string[] = [];
  await Promise.all([
    session.previewPlan(OPTIONS).then(() => finished.push('old')), session.previewPlan({}).then(() => finished.push('new')),
  ]);
  assert.deepEqual(finished, ['new', 'old']);
  assert.deepEqual(await session.runPlan(OPTIONS), { status: 'changed' });
  assert.equal((await session.runPlan({})).status, 'done');
  assert.deepEqual(await tree(root), CARD);
});

test('a run waits until old rejects are tidied up', async (t) => {
  const { session, outside } = await setup(t);
  let finish!: () => void;
  session.tidied = new Promise<void>((resolve) => { finish = resolve; });
  await session.previewPlan({ backup: true });
  const run = session.runPlan({ backup: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(await outside(), []);
  finish();
  assert.equal((await run as Outcome).result.copied, 2);
});

test('a picture developed after the scan belongs to its photo: shown at once, rejected, copied and deleted with it', async (t) => {
  const { root, session, sent, photos, confirmed, outside } = await setup(t, { card: ['DSCF0001.HIF', 'DSCF0001.RAF'] });
  const [photo] = session.source!.photos;
  const file = await writeFile(path.join(session.source!.root, 'DSCF0001_velvia.HIF'), 'developed');
  const { size, mtimeMs } = await fs.lstat(file);
  const id = session.addDeveloped(photo, { path: file, name: 'DSCF0001_velvia.HIF', ext: 'HIF', kind: 'image', size, mtimeMs, look: 'velvia' } as DevelopedRecord, 'original');
  const [name, payload] = sent.at(-1) as [name: string, payload: IpcEvents['versions']];
  assert.deepEqual([name, payload.id, payload.key, payload.versions], ['versions', 0, photos[0].key, [{ id, name: 'DSCF0001_velvia.HIF', look: 'velvia', place: 'original', isBackedUp: false, writtenLocation: '' }]]);
  assert.ok(!JSON.stringify(payload).includes(root), 'the page gets no paths');
  session.setMarks([{ key: photo.key, mark: { reject: true } }]);
  await session.previewPlan({ del: true, keepRejects: false });
  const { result } = await session.runPlan({ del: true, keepRejects: false }) as Outcome;
  assert.deepEqual(confirmed, [['DSCF0001.HIF', 'DSCF0001.RAF', 'DSCF0001_velvia.HIF']]);
  assert.deepEqual([result.deleted, await tree(root)], [3, []]);
  assert.equal((await outside()).filter((f) => f.includes('DSCF0001')).length, 3);
});

test('a picture developed between summary and confirmation asks for a new summary', async (t) => {
  const { root, session } = await setup(t, { card: ['DSCF0001.HIF', 'DSCF0001.RAF'] });
  const [photo] = session.source!.photos;
  session.setMarks([{ key: photo.key, mark: { reject: true } }]);
  await session.previewPlan(OPTIONS);
  const file = await writeFile(path.join(session.source!.root, 'DSCF0001_velvia.HIF'), 'developed');
  const { size, mtimeMs } = await fs.lstat(file);
  session.addDeveloped(photo, { path: file, name: 'DSCF0001_velvia.HIF', ext: 'HIF', kind: 'image', size, mtimeMs, look: 'velvia' } as DevelopedRecord, 'original');
  assert.deepEqual(await session.runPlan(OPTIONS), { status: 'changed' });
  assert.equal((await tree(root)).length, 3);
});

test('pictures saved on the computer are found again after a rescan, but are never part of a plan', async (t) => {
  const { base, root, session } = await setup(t, { card: ['DSCF0001.RAF'] });
  const kept = await writeFile(path.join(base, 'developed/DSCF0001.HIF'), 'developed');
  const gone = await writeFile(path.join(base, 'developed/DSCF0001 (2).HIF'), 'developed too');
  for (const file of [kept, gone]) {
    const { size, mtimeMs } = await fs.lstat(file);
    session.addDeveloped(session.source!.photos[0], { path: file, size, mtimeMs, look: 'acros' }, 'folder');
  }
  await fs.rm(gone);
  const { photos: [photo] } = await session.scan(root);
  assert.deepEqual(photo.versions.map((v) => [v.name, v.place, v.look]), [['DSCF0001.HIF', 'folder', 'acros']]);
  session.setMarks([{ key: photo.key, mark: { reject: true } }]);
  await session.previewPlan(OPTIONS);
  await session.runPlan(OPTIONS);
  assert.deepEqual(await tree(path.join(base, 'developed')), ['DSCF0001.HIF']);
});

test('while photos are being developed neither a run nor ejecting starts', async (t) => {
  const { root, session, mark, confirmed, outside } = await setup(t);
  mark('BAD', { reject: true });
  await session.previewPlan(OPTIONS);
  let isDeveloping = true;
  session.isDeveloping = () => isDeveloping;
  session.source!.card = '/nonexistent card';
  await assert.rejects(session.runPlan(OPTIONS), /being developed/);
  await assert.rejects(session.eject(), /being developed/);
  assert.deepEqual([confirmed, await tree(root), await outside()], [[], CARD, []]);
  assert.ok(session.source, 'still open');
  isDeveloping = false;
  assert.equal((await session.runPlan(OPTIONS)).status, 'done');
});

test('a developed picture is recognised after a restart by its record, and leftovers are removed by the scan', async (t) => {
  const { root, userData, session, store } = await setup(t, { card: ['DSCF0001.HIF', 'DSCF0001.RAF', 'DSCF0001_edit.JPG'] });
  const photo = session.source!.photos.find((p) => p.raw)!;
  const file = await writeFile(path.join(root, 'DSCF0001_velvia.HIF'), 'developed');
  const { size, mtimeMs } = await fs.lstat(file);
  session.addDeveloped(photo, { path: file, name: 'DSCF0001_velvia.HIF', ext: 'HIF', kind: 'image', size, mtimeMs, look: 'velvia' } as DevelopedRecord, 'original');
  const leftover = await writeFile(path.join(root, '.fss-11111111-2222-3333-4444-555555555555.part'), 'half a pic');
  await store.journal.begin({ root, path: path.basename(leftover), size: 100, original: photo.raw!, since: Date.now() });
  await store.flush();
  session.store = createStore(userData);
  session.metaReader.writeLocation = async () => {};
  const { photos } = await session.scan(root);
  assert.deepEqual(photos.map((p) => [p.name, p.versions.map((v) => [v.name, v.isBackedUp])]).sort(), [['DSCF0001', [['DSCF0001_velvia.HIF', false]]], ['DSCF0001_edit', []]]);
  assert.deepEqual(await tree(root), ['DSCF0001.HIF', 'DSCF0001.RAF', 'DSCF0001_edit.JPG', 'DSCF0001_velvia.HIF']);
  await session.previewPlan({ backup: true });
  await session.runPlan({ backup: true });
  assert.equal((await session.scan(root)).photos.find((p) => p.raw)!.versions[0].isBackedUp, true);
  await session.store.flush();
});

test('a picture saved after another scan of the same folder belongs to its photo at once', async (t) => {
  const { base, root, session } = await setup(t, { card: ['DSCF0001.RAF'] });
  const [before] = session.source!.photos;
  await session.scan(root);
  const file = await writeFile(path.join(base, 'elsewhere/DSCF0001.HIF'), 'developed');
  const { size, mtimeMs } = await fs.lstat(file);
  session.addDeveloped(before, { path: file, size, mtimeMs, look: 'velvia' }, 'folder');
  assert.deepEqual(session.source!.photos[0].saved?.map((f) => f.name), ['DSCF0001.HIF']);
  await session.store.flush();
});

const GATE = { latitude: 52.5163, longitude: 13.3777 };

test('a location belongs to the photo until the next scan and after it, and the card stays as it is', async (t) => {
  const { root, session, store, photos } = await setup(t);
  const good = photos.find((p) => p.name === 'GOOD')!;
  assert.equal(good.location, null);
  assert.deepEqual(session.setLocations([{ id: good.id, edit: GATE }]).map((p) => [p.name, p.location]), [['GOOD', GATE]]);
  assert.deepEqual((await session.scan(root)).photos.map((p) => [p.name, p.location]).sort(), [['BAD', null], ['GOOD', GATE]]);
  assert.deepEqual(Object.values(store.getLocations(root)), [GATE]);
  const again = session.source!.photos.find((p) => p.name === 'GOOD')!;
  assert.equal(session.setLocations([{ id: again.id, edit: null }])[0].location, null);
  assert.deepEqual([store.getLocations(root), await tree(root)], [{}, CARD]);
});

test('a location that changes after the summary stops the run', async (t) => {
  const { session, photos, outside } = await setup(t);
  session.setLocations([{ id: photos.find((p) => p.name === 'GOOD')!.id, edit: GATE }]);
  await session.previewPlan({ backup: true });
  session.setLocations([{ id: photos.find((p) => p.name === 'GOOD')!.id, edit: { removed: true } }]);
  assert.deepEqual([await session.runPlan({ backup: true }), await outside()], [{ status: 'changed' }, []]);
});

test('without a way to write locations nothing is copied and nothing deleted', async (t) => {
  const { root, session, mark, photos, outside } = await setup(t);
  mark('BAD', { reject: true });
  session.setLocations([{ id: photos.find((p) => p.name === 'GOOD')!.id, edit: GATE }]);
  await session.previewPlan(OPTIONS);
  const { result } = await session.runPlan(OPTIONS) as Outcome;
  assert.deepEqual([result.failed, result.deleted, await tree(root), await outside()], [[{ path: '', error: 'locationUnavailable' }], 0, CARD, []]);
});

test('capture data that an earlier version read is read once more, and kept when that fails', async (t) => {
  const { root, session, store, photos } = await setup(t, { card: ['A.HIF', 'B.HIF'] });
  const keyOf = (name: string) => photos.find((p) => p.name === name)!.key;
  await new Promise((resolve) => setTimeout(resolve, 20)); // the first round, which finds nothing
  store.putMeta(keyOf('A'), { iso: 100, location: null });
  store.putMeta(keyOf('B'), { iso: 200 });
  const asked: string[] = [];
  session.metaReader.readMany = async (list) => list.map((photo) => { asked.push(photo.name); return {}; });
  await session.scan(root);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(asked, ['B']);
  assert.deepEqual(store.getMetaCache()[keyOf('B')], { iso: 200 });
  const id = session.source!.photos.find((p) => p.name === 'B')!.id;
  assert.deepEqual((await session.getMeta(id))?.location, undefined);
});

test('the plan knows the location in the original: taking one out where there was none makes no copy outdated', async (t) => {
  const { session, store, photos } = await setup(t);
  await new Promise((resolve) => setTimeout(resolve, 20)); // the first round, which finds nothing
  const good = photos.find((p) => p.name === 'GOOD')!;
  await session.previewPlan({ backup: true });
  await session.runPlan({ backup: true });
  session.setLocations([{ id: good.id, edit: { removed: true } }]);
  assert.equal((await session.previewPlan({ backup: true })).located.outdated, 1, 'unknown');
  store.putMeta(good.key, { iso: 100, location: null });
  assert.equal((await session.previewPlan({ backup: true })).located.outdated, 0);
});

test('locations of several photos: when one is none, nothing changes for any of them', async (t) => {
  const { root, session, store, photos } = await setup(t);
  assert.throws(() => session.setLocations([{ id: photos[0].id, edit: GATE }, { id: photos[1].id, edit: { latitude: 91, longitude: 0 } }]), /Not a location/);
  assert.deepEqual([store.getLocations(root), session.source!.photos.map((p) => p.location)], [{}, [undefined, undefined]]);
  assert.equal(session.setLocations([{ id: photos[0].id, edit: GATE }, { id: photos[1].id, edit: { removed: true } }]).length, 2);
  assert.equal(Object.keys(store.getLocations(root)).length, 2);
});

test('what was written into a developed picture is remembered, and the original is read when a copy needs it', async (t) => {
  const { root, userData, session, store } = await setup(t, { card: ['DSCF0001.HIF', 'DSCF0001.RAF'] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const file = await writeFile(path.join(root, 'DSCF0001_velvia.HIF'), 'developed');
  const { size, mtimeMs } = await fs.lstat(file);
  const key = '52.516300,13.377700';
  session.addDeveloped(session.source!.photos[0], { path: file, name: 'DSCF0001_velvia.HIF', ext: 'HIF', kind: 'image', size, mtimeMs, look: 'velvia', writtenLocation: key } as DevelopedRecord, 'original');
  await store.flush();
  session.store = createStore(userData);
  const [photo] = (await session.scan(root)).photos;
  assert.equal(photo.versions[0].writtenLocation, key);
  session.metaReader.read = async () => ({ iso: 100, location: null });
  const written: string[] = [];
  session.metaReader.writeLocation = async (_file, edit) => { written.push(JSON.stringify(edit)); };
  await session.previewPlan({ backup: true });
  await session.runPlan({ backup: true });
  assert.deepEqual(written, ['{"removed":true}'], 'the version only');
  await session.store.flush();
});

test('a developed picture without an edit gets the location of the original, which is read first when it is not known yet', async (t) => {
  const { root, session, store, photos } = await setup(t, { card: ['DSCF0001.HIF', 'DSCF0001.RAF'] });
  await new Promise((resolve) => setTimeout(resolve, 20)); // the round after the scan, which finds nothing
  const file = await writeFile(path.join(root, 'DSCF0001_velvia.HIF'), 'developed');
  const { size, mtimeMs } = await fs.lstat(file);
  session.addDeveloped(session.source!.photos[0], { path: file, name: 'DSCF0001_velvia.HIF', ext: 'HIF', kind: 'image', size, mtimeMs, look: 'velvia', writtenLocation: 'none' } as DevelopedRecord, 'original');
  session.metaReader.read = async () => ({ iso: 100, location: GATE });
  const written: unknown[] = [];
  session.metaReader.writeLocation = async (_file, edit) => { written.push(edit); };
  assert.equal(store.getMetaCache()[photos[0].key]?.location, undefined);
  await session.previewPlan({ backup: true });
  await session.runPlan({ backup: true });
  assert.deepEqual(written, [GATE]);
});

test('a replaced copy the app could not note any more: the summary puts the record right, also for the next start', async (t) => {
  const { base, userData, store, session, photos } = await setup(t, { card: ['GOOD.HIF'] });
  const settings = session.getSettings();
  session.getSettings = () => ({ ...settings, uploadDir: path.join(base, 'upload') });
  session.metaReader.writeLocation = async (file) => fs.appendFile(file, ' without');
  await session.previewPlan({ upload: true });
  await session.runPlan({ upload: true });
  session.setLocations([{ id: photos[0].id, edit: { removed: true } }]);
  const { addCopy } = store;
  store.addCopy = () => {}; // as if it had crashed
  assert.equal((await session.previewPlan({ upload: true, refreshUploads: true })).located.files, 1);
  assert.equal((await session.runPlan({ upload: true, refreshUploads: true }) as Outcome).result.copied, 1);
  store.addCopy = addCopy;
  assert.equal((await session.previewPlan({ upload: true })).located.outdated, 1, 'nobody can ask the copy');
  session.metaReader.saysLocation = async (file) => (await fs.readFile(file, 'utf8')).endsWith(' without');
  assert.equal((await session.previewPlan({ upload: true })).located.outdated, 0);
  await store.flush();
  assert.equal(createStore(userData).copyOf('upload', photos[0].key, 'GOOD.HIF')!.location, 'none');
});
