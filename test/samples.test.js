'use strict';
/** Runs against real camera files: FOTOTRESOR_SAMPLES=<folder with HIF/RAF> npm test. Only reads them. */
const fs = require('node:fs/promises');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ExifTool } = require('exiftool-vendored');
const { scanSource } = require('../src/core/scan');
const { readEmbeddedJpeg } = require('../src/core/heif');
const { readRafPreview } = require('../src/core/raf');
const { jpegSize } = require('../src/core/jpeg');
const { createMetaReader } = require('../src/core/meta');
const { tempDir, writeFile } = require('./helpers/files');

const folder = process.env.FOTOTRESOR_SAMPLES;
const skip = folder ? false : 'FOTOTRESOR_SAMPLES is not set';
const ROTATION_BY_ORIENTATION = { 1: 0, 3: 180, 6: 90, 8: 270 };
const isJpeg = (buf) => buf.readUInt16BE(0) === 0xffd8 && buf.readUInt16BE(buf.length - 2) === 0xffd9;

test('previews in real HIF files, rotation agrees with EXIF', { skip }, async (t) => {
  const { photos } = await scanSource(folder);
  const heifs = photos.filter((p) => p.image?.ext === 'HIF');
  assert.ok(heifs.length > 0);
  const reader = createMetaReader();
  t.after(() => reader.close());
  const metas = await reader.readMany(heifs);
  for (const [i, photo] of heifs.entries()) {
    for (const [width, height] of [[160, 120], [640, 480], [1920, 1280]]) {
      const preview = await readEmbeddedJpeg(photo.image.path, width);
      assert.deepEqual([preview.width, preview.height], [width, height], photo.name);
      assert.ok(isJpeg(preview.data), photo.name);
      assert.equal(preview.rotation, ROTATION_BY_ORIENTATION[metas[i].orientation], photo.name);
    }
  }
});

test('previews in real RAF files', { skip }, async () => {
  const { photos } = await scanSource(folder);
  for (const photo of photos.filter((p) => p.raw)) {
    const data = await readRafPreview(photo.raw.path);
    assert.deepEqual(jpegSize(data), { width: 4416, height: 2944 }, photo.name);
  }
});

test('metadata of real files, including RAW-only photos', { skip }, async (t) => {
  const { photos } = await scanSource(folder);
  const reader = createMetaReader();
  t.after(() => reader.close());
  const metas = await reader.readMany(photos);
  for (const [i, photo] of photos.entries()) {
    const meta = metas[i];
    assert.equal(meta.make, 'FUJIFILM', photo.name);
    assert.ok(meta.filmSim, photo.name);
    assert.match(meta.offset, /^[+-]\d\d:\d\d$/);
    if (!photo.video) assert.deepEqual([meta.width, meta.height], [7728, 5152], photo.name);
    // The camera closes the file within seconds of taking the picture.
    assert.ok(Math.abs(Date.parse(meta.wallClock + meta.offset) - photo.time) < 60_000, photo.name);
    assert.equal(new Date(meta.time).getHours(), Number(meta.wallClock.slice(11, 13)), photo.name);
  }
});

test('shiftDates on copies of real files changes the dates and nothing else', { skip }, async (t) => {
  const { photos } = await scanSource(folder);
  const files = photos.flatMap((p) => p.files);
  const samples = [...new Set(files.map((f) => f.ext))].map((ext) => files.find((f) => f.ext === ext));
  const dir = await tempDir(t);
  const reader = createMetaReader();
  const exiftool = new ExifTool({ maxProcs: 1 });
  t.after(() => Promise.all([reader.close(), exiftool.end()]));
  const allTags = async (file) => {
    const tags = await exiftool.readRaw(file, { readArgs: ['-n', '-a', '-G1', '-ImageDataHash'] });
    // The file itself and positions inside of it may change.
    const ignored = /^(SourceFile|errors|warnings|System:.*|.*(Offset|Offsets|PreviewImage|ThumbnailImage))$/;
    return Object.fromEntries(Object.entries(tags).filter(([name]) => !ignored.test(name)));
  };
  const isDate = (name) => /(Create|Modify)Date$|DateTimeOriginal$/.test(name);
  const plus = (value, minutes) => {
    const m = /^(\d+):(\d+):(\d+) (\d+):(\d+)(:\d+)?(.*)$/.exec(value);
    const iso = new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5] + minutes)).toISOString();
    return `${iso.slice(0, 10).replaceAll('-', ':')} ${iso.slice(11, 16)}${m[6] || ''}${m[7]}`;
  };

  for (const sample of samples) {
    const file = path.join(dir, `${sample.name}.part`);
    const kindOnly = (p) => ({ [sample.kind]: { path: p } });
    await fs.copyFile(sample.path, file);
    await fs.chmod(file, 0o600);
    await exiftool.write(file, { 'XMP:CreateDate': '2026:07:01 23:50:00+01:00' }, { writeArgs: ['-overwrite_original'] });
    const metaBefore = await reader.read(kindOnly(file));
    for (const minutes of [60, -90, 1440 * 400]) {
      const before = await allTags(file);
      await reader.shiftDates(file, minutes);
      const after = await allTags(file);
      const expected = Object.fromEntries(Object.entries(before).map(([k, v]) => [k, isDate(k) ? plus(v, minutes) : v]));
      assert.deepEqual(after, expected, `${sample.ext} ${minutes}`);
    }
    const metaAfter = await reader.read(kindOnly(file));
    assert.equal(metaAfter.wallClock, plus(metaBefore.wallClock.replace(/-/g, ':').replace('T', ' '), 1440 * 400 - 30)
      .replace(/^(\d+):(\d+):(\d+) /, '$1-$2-$3T'));
    assert.equal(metaAfter.filmSim, metaBefore.filmSim);
    assert.ok(metaAfter.filmSim);
    if (sample.ext === 'HIF') {
      for (const edge of [160, 640, 1920]) {
        assert.deepEqual(await readEmbeddedJpeg(file, edge), await readEmbeddedJpeg(sample.path, edge));
      }
    }
    if (sample.kind === 'raw') assert.deepEqual(jpegSize(await readRafPreview(file)), { width: 4416, height: 2944 });
  }
  assert.deepEqual((await fs.readdir(dir)).sort(), samples.map((s) => `${s.name}.part`).sort(), 'no other files');
  await assert.rejects(reader.shiftDates(path.join(dir, 'gone'), 60));
  await assert.rejects(reader.shiftDates(path.join(dir, `${samples[0].name}.part`), 0.5), TypeError);
});

test('a file that cannot be read gives {} and does not disturb the others', async (t) => {
  const dir = await tempDir(t);
  await writeFile(path.join(dir, 'broken.HIF'), 'not a picture');
  const { photos } = await scanSource(dir);
  const reader = createMetaReader();
  t.after(() => reader.close());
  const gone = { image: { path: path.join(dir, 'gone.HIF') } };
  assert.deepEqual(await reader.readMany([gone, photos[0], gone]), [{}, {}, {}]);
  await assert.rejects(reader.read(gone));
});
