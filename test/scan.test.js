'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { scanSource, applyCaptureTimes } = require('../src/core/scan');
const { shiftTime } = require('../src/core/wall-clock');
const { inTimeZone, linkFile, linkFolder, tempDir, writeFile } = require('./helpers/files');

const at = (minute) => new Date(2026, 5, 1, 12, minute);

test('pairs image and RAW by case-insensitive base name', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, 'DCIM/100_FUJI/DSCF0001.HIF'), 'image');
  await writeFile(path.join(root, 'DCIM/100_FUJI/dscf0001.raf'), 'rawrawraw');
  const { photos } = await scanSource(root);
  assert.equal(photos.length, 1);
  assert.equal(photos[0].image.ext, 'HIF');
  assert.equal(photos[0].raw.ext, 'RAF');
  assert.equal(photos[0].size, 14);
  assert.equal(photos[0].name, 'DSCF0001');
  assert.equal(photos[0].files.length, 2);
});

test('never pairs across folders', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, 'DCIM/100_FUJI/DSCF0001.HIF'));
  await writeFile(path.join(root, 'DCIM/101_FUJI/DSCF0001.RAF'));
  const { photos } = await scanSource(root);
  assert.equal(photos.length, 2);
});

test('a video is its own photo, also next to an image of the same name', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, 'A.HIF'));
  await writeFile(path.join(root, 'A.MOV'));
  const { photos } = await scanSource(root);
  assert.equal(photos.length, 2);
  assert.deepEqual(photos.map((p) => p.files.length), [1, 1]);
});

test('HIF and JPG of the same name stay two visible photos, the RAW goes with the HIF', async (t) => {
  const root = await tempDir(t);
  for (const ext of ['JPG', 'HIF', 'RAF']) await writeFile(path.join(root, `A.${ext}`), ext);
  const { photos } = await scanSource(root);
  assert.equal(photos.length, 2);
  assert.equal(photos.find((p) => p.raw).image.ext, 'HIF');
});

test('ignores hidden and system entries, other file types and symlinks', async (t) => {
  const root = await tempDir(t);
  const outside = await tempDir(t);
  await writeFile(path.join(outside, 'X.HIF'));
  await writeFile(path.join(root, 'A.HIF'));
  for (const name of ['._A.HIF', '.Trashes/B.HIF', 'System Volume Information/C.HIF', 'notes.txt', 'constructor', 'x.constructor']) {
    await writeFile(path.join(root, name));
  }
  await linkFile(path.join(outside, 'X.HIF'), path.join(root, 'L.HIF'));
  await linkFolder(outside, path.join(root, 'linked'));
  const { photos } = await scanSource(root);
  assert.deepEqual(photos.map((p) => p.name), ['A']);
});

test('sorts newest first, ties by name descending, ids are positions', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, 'A.HIF'), 'a', at(1));
  await writeFile(path.join(root, 'B.HIF'), 'b', at(5));
  await writeFile(path.join(root, 'C.HIF'), 'c', at(5));
  const { photos } = await scanSource(root);
  assert.deepEqual(photos.map((p) => [p.id, p.name]), [[0, 'C'], [1, 'B'], [2, 'A']]);
});

test('capture times change order and ids, but never keys', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, 'A.HIF'), 'a', at(1));
  await writeFile(path.join(root, 'B.HIF'), 'b', at(5));
  const { photos } = await scanSource(root);
  const keys = Object.fromEntries(photos.map((p) => [p.name, p.key]));
  const result = applyCaptureTimes(photos, { [keys.A]: { time: at(9).getTime() }, [keys.B]: {} });
  assert.deepEqual(result.map((p) => [p.id, p.name, p.key]), [[0, 'A', keys.A], [1, 'B', keys.B]]);
  assert.equal(result[0].time, at(9).getTime());
  const again = await scanSource(root);
  assert.deepEqual(new Set(again.photos.map((p) => p.key)), new Set(Object.values(keys)));
});

test('a shift moves the time, with or without metadata, and can be changed again', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, 'A.HIF'), 'a', at(1));
  await writeFile(path.join(root, 'B.HIF'), 'b', at(5));
  const { photos } = await scanSource(root);
  assert.deepEqual(photos.map((p) => p.shiftMin), [0, 0]);
  const key = photos.find((p) => p.name === 'A').key;
  const a = () => photos.find((p) => p.name === 'A');

  applyCaptureTimes(photos, {}, { [key]: 60 });
  assert.deepEqual([a().id, a().key, a().shiftMin, a().time], [0, key, 60, at(61).getTime()]);
  applyCaptureTimes(photos, { [key]: { time: at(30).getTime() } }, { [key]: 60 });
  assert.equal(a().time, at(90).getTime(), 'metadata arrives: shift applied once');
  applyCaptureTimes(photos, { [key]: { time: at(30).getTime() } }, { [key]: -40 });
  assert.deepEqual([a().id, a().shiftMin, a().time], [1, -40, at(-10).getTime()]);
  applyCaptureTimes(photos, {}, {});
  assert.deepEqual([a().shiftMin, a().time], [0, at(1).getTime()]);
});

test('a shift moves the clock reading even when the computer changes to summer time in between', () => {
  inTimeZone('Europe/Berlin', () => {
    const shifted = new Date(shiftTime(new Date(2026, 2, 29, 1, 30).getTime(), 120)); // the clock skips 02:00-03:00
    assert.deepEqual([shifted.getHours(), shifted.getMinutes()], [3, 30]);
  });
});

test('identical copies in two folders get different keys', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, '100/A.HIF'), 'same');
  await writeFile(path.join(root, '101/A.HIF'), 'same');
  const { photos } = await scanSource(root);
  assert.equal(new Set(photos.map((p) => p.key)).size, 2);
});

test('a missing source is an error, not an empty list', async (t) => {
  const root = await tempDir(t);
  await assert.rejects(scanSource(path.join(root, 'gone')), { code: 'ENOENT' });
});
