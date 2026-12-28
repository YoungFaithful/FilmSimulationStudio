/** Developed pictures next to their original: names, stacking, what is dragged out. */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { filesToDrag } from '../src/core/drag.js';
import { FILMS } from '../src/core/look.mjs';
import library from '../src/core/recipe-library.json';
import { addVersion, applyCaptureTimes } from '../src/core/scan.js';
import { findVersion, parseVersion, slugOf, versionId, versionSuffix } from '../src/core/versions.js';
import type { Photo, SavedFile } from '../src/core/scan.js';
import { scanAll, tempDir, writeFile } from './helpers/files.js';

const at = (minute: number) => new Date(2026, 5, 1, 12, minute);
const names = (files: { name: string }[]) => files.map((f) => f.name);

test('the suffix is the name of the look, else the film, in plain letters', () => {
  assert.equal(versionSuffix('Küste & Meer (Süd)', 'velvia'), 'kueste-meer-sued');
  assert.equal(versionSuffix('Été à Paris', 'velvia'), 'ete-a-paris');
  assert.equal(versionSuffix('  --Harbour__2-- ', 'velvia'), 'harbour-2');
  assert.equal(versionSuffix('夏', 'classic-chrome'), 'classic-chrome');
  assert.equal(versionSuffix(undefined, 'classic-chrome'), 'classic-chrome');
  assert.equal(versionSuffix('', null), 'developed');
  assert.equal(slugOf('2026 summer'), 'look-2026-summer', 'a number alone could be taken for a counter');
  assert.equal(slugOf('../../etc/passwd'), 'etc-passwd');
  assert.ok(slugOf('x'.repeat(39) + ' yes').length <= 40);
});

test('every film, every recipe and any odd name can be recognised again', () => {
  const odd = ['a/b', 'A\0B', '..', 'ÄÖÜß', '1', '9 lives', 'x'.repeat(200), 'Tri-X 400 +1', 'a_b_2'];
  for (const name of [...FILMS.map((f) => f.id), ...library.map((r) => r.name), ...odd]) {
    const suffix = versionSuffix(name, 'acros');
    assert.match(suffix, /^[a-z0-9-]+$/);
    for (const count of ['', '_2', '_13']) assert.deepEqual(parseVersion(`DSCF2484_${suffix}${count}`, 'HIF'), { base: 'DSCF2484', look: suffix }, name);
  }
});

test('only pictures with a camera name and a look count as versions', () => {
  assert.deepEqual(parseVersion('_DSF1234_velvia', 'JPG'), { base: '_DSF1234', look: 'velvia' });
  for (const [base, ext] of [['DSCF2484', 'HIF'], ['DSCF2484_2', 'JPG'], ['DSCF2484_Velvia', 'JPG'], ['DSCF2484_velvia', 'RAF'], ['DSCF2484_velvia', 'JPEG'],
    ['DSCF2484-velvia', 'JPG'], ['holiday_small', 'JPG'], ['DSCF2484_', 'JPG'], ['DSCF2484_a--b', 'JPG'], ['DSCF24841_velvia', 'JPG']]) {
    assert.equal(parseVersion(base, ext), null, `${base}.${ext}`);
  }
});

test('developed files join the stack of their original, newest first; its key does not change', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, 'DSCF0001.HIF'), 'image', at(1));
  await writeFile(path.join(root, 'DSCF0001.RAF'), 'raw', at(1));
  const before = (await scanAll(root)).photos[0];
  await writeFile(path.join(root, 'DSCF0001_velvia.HIF'), 'v1', at(10));
  await writeFile(path.join(root, 'DSCF0001_velvia_2.JPG'), 'v2', at(30));
  await writeFile(path.join(root, 'dscf0001_acros.HIF'), 'v3', at(20));
  const { photos } = await scanAll(root);
  assert.equal(photos.length, 1);
  const [photo] = photos;
  assert.deepEqual(names(photo.versions), ['DSCF0001_velvia_2.JPG', 'dscf0001_acros.HIF', 'DSCF0001_velvia.HIF']);
  assert.deepEqual([photo.image!.name, photo.raw!.name, photo.files.length, photo.size], ['DSCF0001.HIF', 'DSCF0001.RAF', 5, 14]);
  assert.deepEqual([photo.key, photo.time, photo.name], [before.key, before.time, 'DSCF0001']);
});

test('a photo that exists only as RAW does not get a developed file as its image', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, 'DSCF0001.RAF'), 'raw', at(1));
  await writeFile(path.join(root, 'DSCF0001_velvia.JPG'), 'v1', at(10));
  const [photo] = (await scanAll(root)).photos;
  assert.deepEqual([photo.image, photo.raw!.name, names(photo.versions)], [undefined, 'DSCF0001.RAF', ['DSCF0001_velvia.JPG']]);
  // The time is that of the shot, also with a correction, never that of the development.
  applyCaptureTimes([photo], {}, { [photo.key]: 60 });
  assert.equal(photo.time, at(61).getTime());
});

test('never stacked: other folders, videos, files without original', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, '100/DSCF0001.RAF'), 'raw');
  await writeFile(path.join(root, '101/DSCF0001_velvia.HIF'), 'other folder');
  await writeFile(path.join(root, '100/DSCF0002.MOV'), 'film');
  await writeFile(path.join(root, '100/DSCF0002_velvia.HIF'), 'next to a video');
  const { photos } = await scanAll(root);
  assert.equal(photos.length, 4, 'nothing is hidden');
  assert.ok(photos.every((p) => p.versions.length === 0 && p.files.length === 1));
  assert.ok(photos.filter((p) => p.name.endsWith('_velvia')).every((p) => p.image && !p.raw), 'a developed file is never a RAW source');
});

test('with HIF and JPG of the same name the versions go where the RAW is, and to one photo only', async (t) => {
  const root = await tempDir(t);
  for (const name of ['DSCF0001.JPG', 'DSCF0001.HIF', 'DSCF0001.RAF', 'DSCF0001_velvia.JPG']) await writeFile(path.join(root, name), name);
  const { photos } = await scanAll(root);
  assert.deepEqual(photos.map((p) => [p.image!.ext, p.versions.length]).sort(), [['HIF', 1], ['JPG', 0]]);
});

test('a version added after the scan gives the same photo as a new scan', async (t) => {
  const root = await tempDir(t);
  await writeFile(path.join(root, 'DSCF0001.RAF'), 'raw', at(1));
  await writeFile(path.join(root, 'DSCF0001_velvia.HIF'), 'v1', at(10));
  const [photo] = (await scanAll(root)).photos;
  await writeFile(path.join(root, 'DSCF0001_acros.HIF'), 'version 2', at(20));
  const [fresh] = (await scanAll(root)).photos;
  addVersion(photo, fresh.versions[0]);
  const sorted = (p: Photo) => ({ ...p, files: names(p.files).sort() });
  assert.deepEqual(sorted(photo), sorted(fresh));
  assert.equal(findVersion(photo, versionId(fresh.versions[1]))!.name, 'DSCF0001_velvia.HIF');
  assert.equal(findVersion(photo, 'nonsense'), undefined);
});

test('dragged out: the newest developed picture, else the image, else the video; RAW only on request', async (t) => {
  const root = await tempDir(t);
  for (const [name, minute] of [['DSCF0001.HIF', 1], ['DSCF0001.RAF', 1], ['DSCF0001_velvia.HIF', 5], ['DSCF0001_acros.JPG', 9], ['DSCF0002.JPG', 2],
    ['DSCF0002.RAF', 2], ['DSCF0003.RAF', 3], ['DSCF0004.MOV', 4]] as [string, number][]) await writeFile(path.join(root, name), name, at(minute));
  const photos = (await scanAll(root)).photos.sort((a, b) => (a.name < b.name ? -1 : 1));
  assert.deepEqual(names(filesToDrag(photos)), ['DSCF0001_acros.JPG', 'DSCF0002.JPG', 'DSCF0004.MOV']);
  assert.deepEqual(names(filesToDrag(photos, { includeRaw: true })), ['DSCF0001_acros.JPG', 'DSCF0001.RAF', 'DSCF0002.JPG', 'DSCF0002.RAF', 'DSCF0003.RAF', 'DSCF0004.MOV']);
  photos[1].saved = [{ path: '/computer/DSCF0002.HIF', name: 'DSCF0002.HIF', size: 1, mtimeMs: at(50).getTime() } as SavedFile];
  assert.deepEqual(names(filesToDrag([photos[1]])), ['DSCF0002.HIF'], 'also when it was saved on the computer');
});

test('the file types of a photo leave out its versions on the card, but not an original of the same name as one on the computer', async () => {
  const { typeLabel } = await import('../src/renderer/state.js');
  const label = (place: string) => typeLabel({ files: [{ name: 'A.JPG' }, { name: 'A.RAF' }], versions: [{ name: 'A.JPG', place }] } as unknown as Parameters<typeof typeLabel>[0]);
  assert.deepEqual([label('folder'), label('original')], ['JPG+RAF', 'RAF']);
});
