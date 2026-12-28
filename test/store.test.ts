import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore } from '../src/core/store.js';
import type { Mark, Settings } from '../src/shared/types.js';
import { tempDir, inTimeZone } from './helpers/files.js';

test('everything survives a restart', async (t) => {
  const dir = path.join(await tempDir(t), 'user-data');
  const store = createStore(dir);
  store.setSettings({ backupDir: '/a' });
  assert.deepEqual(store.setSettings({ gap: 30 } as Partial<Settings>), { backupDir: '/a', gap: 30 });
  store.setMarks('/card', [{ key: 'k1', mark: { reject: true } }, { key: 'k2', mark: { raw: true, edit: true } }]);
  store.addHistory('upload', 'k1', ['A.HIF']);
  store.addHistory('upload', 'k1', ['A.HIF', 'A.RAF']);
  store.putMeta('k1', { iso: 400 });
  await store.flush();

  const again = createStore(dir);
  assert.deepEqual(again.getSettings(), { backupDir: '/a', gap: 30 });
  assert.deepEqual(again.getMarks('/card'), { k1: { reject: true }, k2: { raw: true, edit: true } });
  assert.deepEqual(again.getHistory(), { upload: { k1: ['A.HIF', 'A.RAF'] }, backup: {} });
  assert.deepEqual(again.getMetaCache(), { k1: { iso: 400 } });
});

test('cached capture times follow the camera clock after the computer changed its time zone', async (t) => {
  const dir = await tempDir(t);
  const cache = {
    a: { wallClock: '2026-07-25T23:30:00', time: 1 },
    old: { time: 5, iso: 100 }, // written before wallClock existed: cannot be trusted, has to be read again
    b: { iso: 200 },
  };
  await fs.writeFile(path.join(dir, 'meta-cache.json'), JSON.stringify(cache));
  for (const zone of ['Europe/Berlin', 'America/New_York']) {
    inTimeZone(zone, () => {
      const loaded = createStore(dir).getMetaCache();
      assert.deepEqual(Object.keys(loaded), ['a', 'b']);
      assert.equal(new Date(loaded.a.time!).getHours(), 23);
      assert.equal(new Date(loaded.a.time!).getDate(), 25);
    });
  }
});

test('shifts: whole minutes, 0 and null clear, survive a restart', async (t) => {
  const dir = await tempDir(t);
  const store = createStore(dir);
  store.setShifts('/card', [{ key: 'a', minutes: 60 }, { key: 'b', minutes: -90 }, { key: 'c', minutes: 5 }]);
  store.setShifts('/card', [{ key: 'b', minutes: 0 }, { key: 'c', minutes: null }]);
  for (const minutes of [1.5, NaN, '60', undefined]) {
    assert.throws(() => store.setShifts('/card', [{ key: 'x', minutes: 1 }, { key: 'a', minutes: minutes as number }]), TypeError);
  }
  await store.flush();
  assert.deepEqual(createStore(dir).getShifts('/card'), { a: 60 });
});

test('addCopy writes the history and remembers where the copy is', async (t) => {
  const dir = await tempDir(t);
  const store = createStore(dir);
  store.addCopy({ dest: 'backup', key: 'k', name: 'A.RAF', dst: '/b/A.RAF', size: 10, mtimeMs: 5, copySize: 8, shiftMin: 60 });
  store.addCopy({ dest: 'backup', key: 'k', name: 'A.HIF', dst: '/b/A.HIF', size: 5, mtimeMs: 5, copySize: 5 });
  await store.flush();
  const again = createStore(dir);
  assert.deepEqual(again.getHistory().backup, { k: ['A.RAF', 'A.HIF'] });
  assert.deepEqual(again.getCopies(), { backup: { k: {
    'A.RAF': { dst: '/b/A.RAF', sourceSize: 10, sourceMtimeMs: 5, size: 8, shiftMin: 60 },
    'A.HIF': { dst: '/b/A.HIF', sourceSize: 5, sourceMtimeMs: 5, size: 5, shiftMin: 0 },
  } } });
});

test('marks: null clears, unknown flags are dropped, keep wins over reject', async (t) => {
  const store = createStore(await tempDir(t));
  store.setMarks('/card', [{ key: 'a', mark: { reject: true, keep: true } }, { key: 'b', mark: { reject: 'yes', foo: true } as unknown as Mark }]);
  assert.deepEqual(store.getMarks('/card'), { a: { keep: true } });
  store.setMarks('/card', [{ key: 'a', mark: null }]);
  assert.deepEqual(store.getMarks('/card'), {});
  await store.flush();
});

test('changes are written without an explicit flush', async (t) => {
  const dir = await tempDir(t);
  createStore(dir).setMarks('/card', [{ key: 'a', mark: { reject: true } }]);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'marks.json'), 'utf8')), { '/card': { a: { reject: true } } });
});

test('a damaged file is set aside, not overwritten', async (t) => {
  const dir = await tempDir(t);
  await fs.writeFile(path.join(dir, 'marks.json'), '{"a": {"rej');
  assert.deepEqual(createStore(dir).getMarks('/card'), {});
  assert.ok((await fs.readdir(dir)).some((name) => name.startsWith('marks.json.corrupt-')));
});

test('damaged files are reported with the place where they were kept', async (t) => {
  const dir = await tempDir(t);
  await fs.writeFile(path.join(dir, 'marks.json'), '{"/card": {"a');
  await fs.writeFile(path.join(dir, 'shifts.json'), '[]');
  await fs.writeFile(path.join(dir, 'settings.json'), '{}');
  const damaged = createStore(dir).damagedFiles();
  assert.deepEqual(Object.keys(damaged).sort(), ['marks', 'shifts']);
  assert.equal(await fs.readFile(damaged.marks, 'utf8'), '{"/card": {"a');
  assert.deepEqual(createStore(dir).damagedFiles(), {}, 'reported once');
});

test('marks and shifts belong to one source folder', async (t) => {
  const dir = await tempDir(t);
  const store = createStore(dir);
  store.setMarks('/card', [{ key: 'a', mark: { reject: true } }]);
  store.setShifts('/card', [{ key: 'a', minutes: 60 }]);
  assert.deepEqual([store.getMarks('/backup'), store.getShifts('/backup')], [{}, {}]);
  store.setMarks('/backup', [{ key: 'a', mark: { keep: true } }, { key: 'a', mark: null }]);
  await store.flush();
  const again = createStore(dir);
  assert.deepEqual([again.getMarks('/card'), again.getShifts('/card')], [{ a: { reject: true } }, { a: 60 }]);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'marks.json'), 'utf8')), { '/card': { a: { reject: true } } });
});

test('the format without source folders is discarded and not reported as damaged', async (t) => {
  const dir = await tempDir(t);
  await fs.writeFile(path.join(dir, 'marks.json'), '{"A|5|1": {"reject": true}}');
  await fs.writeFile(path.join(dir, 'shifts.json'), '{"A|5|1": 60}');
  const store = createStore(dir);
  assert.deepEqual(store.damagedFiles(), {});
  store.setMarks('/card', [{ key: 'b', mark: { keep: true } }]);
  store.setShifts('/card', [{ key: 'b', minutes: 5 }]);
  await store.flush();
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'marks.json'), 'utf8')), { '/card': { b: { keep: true } } });
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'shifts.json'), 'utf8')), { '/card': { b: 5 } });
});

test('flush reports a failed write and succeeds on retry', async (t) => {
  const dir = path.join(await tempDir(t), 'data');
  const store = createStore(dir);
  await fs.rmdir(dir);
  store.setMarks('/card', [{ key: 'a', mark: { keep: true } }]);
  await assert.rejects(store.flush(), { code: 'ENOENT' });
  await fs.mkdir(dir);
  await store.flush();
  assert.deepEqual(createStore(dir).getMarks('/card'), { a: { keep: true } });
});

test('locations belong to one source folder, survive a restart, and a damaged file is reported', async (t) => {
  const dir = await tempDir(t);
  const store = createStore(dir);
  store.setLocations('/card', ['a', 'b'], { latitude: 52.51631234567, longitude: 13.3777 });
  store.setLocations('/card', ['b'], { removed: true });
  store.setLocations('/card', ['c'], null);
  assert.throws(() => store.setLocations('/card', ['a'], { latitude: 91, longitude: 0 }), TypeError);
  await store.flush();
  const again = createStore(dir);
  assert.deepEqual(again.getLocations('/card'), { a: { latitude: 52.516312, longitude: 13.3777 }, b: { removed: true } });
  assert.deepEqual(again.getLocations('/backup'), {});
  again.setLocations('/card', ['a', 'b'], null);
  assert.deepEqual(again.getLocations('/card'), {});
  await again.flush();
  await fs.writeFile(path.join(dir, 'locations.json'), JSON.stringify({ '/card': { a: { latitude: 'x' }, b: 5, c: { latitude: 1, longitude: 2 } } }));
  assert.deepEqual(createStore(dir).getLocations('/card'), { c: { latitude: 1, longitude: 2 } }, 'nonsense in the file never gets into a copy');
  await fs.writeFile(path.join(dir, 'locations.json'), '{"/card"');
  assert.deepEqual(Object.keys(createStore(dir).damagedFiles()), ['locations']);
});
