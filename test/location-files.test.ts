/** Writing a location into files, with the real ExifTool, and reading it back with another one. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ExifTool } from 'exiftool-vendored';
import { createMetaReader, assertLocated, toMeta } from '../src/core/meta.js';
import type { LocationEdit } from '../src/core/location.mjs';
import type { Photo } from '../src/core/scan.js';
import { tempDir, writeFile, tree } from './helpers/files.js';
import { fujiPlace, JPEG, sampleMov, sampleRaf, withSecondPicture, withTimedData } from './helpers/pictures.js';

const reader = createMetaReader();
const exiftool = new ExifTool();
after(() => Promise.all([reader.close(), exiftool.end()]));

const GATE = { latitude: 52.5163, longitude: 13.3777 };
const OPERA = { latitude: -33.8568, longitude: 151.2153 };
const RIO = { latitude: -22.951911, longitude: -43.210487, altitude: 709.5 };
type Tags = Record<string, unknown>;
const HASH_OF_VIDEO = 'File:ImageDataHash';
const tagsOf = async (file: string) => await exiftool.readRaw(file, { readArgs: ['-n', '-a', '-G1', '-ee', '-api', 'RequestTags=ImageDataHash'] }) as Tags;
const names = (tags: Tags) => Object.keys(tags).filter((name) => /GPS|City|Country|State|Location/i.test(name) && !/GPSVersionID|^Composite:/.test(name));
const readBack = async (file: string) => (await reader.read({ files: [{ path: file, ext: path.extname(file).slice(1).toUpperCase() }], image: { path: file } } as unknown as Photo));

const FORMATS: [name: string, make: (file: string) => Promise<unknown>, skip?: string | false][] = [
  ['A.JPG', (file) => writeFile(file, JPEG)],
  ['A.RAF', (file) => writeFile(file, sampleRaf())],
  ['A.HIF', async (file) => {
    await writeFile(`${file}.jpg`, JPEG);
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', '-z', '64', '64', `${file}.jpg`, '--out', file], { stdio: 'ignore' });
    await fs.rm(`${file}.jpg`);
  }, process.platform !== 'darwin' && 'only macOS can make a HEIF here'],
];

for (const [name, make, skip] of FORMATS) {
  test(`${name}: a location is added, changed and removed; dates and picture data stay`, { skip }, async (t) => {
    const file = path.join(await tempDir(t), name);
    await make(file);
    await exiftool.write(file, {}, { writeArgs: ['-overwrite_original', '-EXIF:DateTimeOriginal=2026:12:24 18:30:00', '-EXIF:OffsetTimeOriginal=+01:00'] });
    const original = await tagsOf(file);
    for (const edit of [GATE, OPERA, RIO]) {
      await reader.writeLocation(file, edit);
      const tags = await tagsOf(file);
      for (const [tag, want] of [['GPS:GPSLatitude', Math.abs(edit.latitude)], ['GPS:GPSLongitude', Math.abs(edit.longitude)], ['XMP-exif:GPSLatitude', edit.latitude], ['XMP-exif:GPSLongitude', edit.longitude]] as const) {
        assert.ok(Math.abs(tags[tag] as number - want) < 0.000002, `${tag}: ${tags[tag]}`);
      }
      assert.deepEqual([tags['GPS:GPSLatitudeRef'], tags['GPS:GPSLongitudeRef']], [edit.latitude < 0 ? 'S' : 'N', edit.longitude < 0 ? 'W' : 'E']);
      const { latitude, longitude, altitude } = (await readBack(file)).location!;
      assert.ok(Math.abs(latitude - edit.latitude) < 0.000002 && Math.abs(longitude - edit.longitude) < 0.000002);
      assert.equal(altitude, 'altitude' in edit ? edit.altitude : undefined);
      assert.deepEqual([tags['ExifIFD:DateTimeOriginal'], tags['ExifIFD:OffsetTimeOriginal']], ['2026:12:24 18:30:00', '+01:00']);
    }
    await reader.writeLocation(file, { latitude: 0, longitude: 0 }); // an odd wish, but no error
    await reader.writeLocation(file, { removed: true });
    const tags = await tagsOf(file);
    assert.deepEqual(names(tags), []);
    assert.equal((await readBack(file)).location, null);
    const hash = Object.keys(tags).find((tag) => tag.endsWith(':ImageDataHash'))!;
    assert.ok(tags[hash]);
    assert.equal(tags[hash], original[hash]);
    assert.deepEqual((await tree(path.dirname(file))), [name], 'no leftovers of ExifTool');
  });
}

test('a video gets, changes and loses its location', async (t) => {
  const file = path.join(await tempDir(t), 'A.MOV');
  await writeFile(file, sampleMov());
  const video = async () => (await reader.read({ files: [{ path: file, ext: 'MOV' }], video: { path: file } } as unknown as Photo)).location;
  const isNear = async ({ latitude, longitude }: typeof GATE) => {
    const found = (await video())!;
    assert.ok(Math.abs(found.latitude - latitude) < 0.0001 && Math.abs(found.longitude - longitude) < 0.0001, JSON.stringify(found));
  };
  assert.equal(await video(), null);
  await reader.writeLocation(file, GATE);
  await isNear(GATE);
  await reader.writeLocation(file, OPERA);
  await isNear(OPERA);
  await reader.writeLocation(file, { removed: true });
  assert.equal(await video(), null);
  assert.deepEqual(names(await tagsOf(file)), []);
});

test('a video whose place is in the block of the camera: removed it is gone, changed only the new one is left', async (t) => {
  const dir = await tempDir(t);
  const video = async (file: string) => (await reader.read({ files: [{ path: file, ext: 'MOV' }], video: { path: file } } as unknown as Photo)).location;
  const blocks = [[fujiPlace(52.5163, 13.3777)], [fujiPlace(52.5163, 13.3777), fujiPlace(1.5, 2.5)]];
  for (const [i, more] of blocks.entries()) {
    const file = path.join(dir, `${i}.MOV`);
    await writeFile(file, sampleMov(...more));
    assert.ok(await video(file), 'the app shows it');
    const { [HASH_OF_VIDEO]: hash } = await tagsOf(file);
    await reader.writeLocation(file, OPERA);
    const tags = await tagsOf(file);
    assert.deepEqual(names(tags), ['Keys:GPSCoordinates'], 'one place and no other');
    assert.deepEqual(await video(file), OPERA);
    await writeFile(file, sampleMov(...more));
    await reader.writeLocation(file, { removed: true });
    assert.deepEqual(names(await tagsOf(file)), []);
    assert.equal(await video(file), null);
    assert.ok(hash);
    assert.equal((await tagsOf(file))[HASH_OF_VIDEO], hash);
  }
});

test('a video with data recorded along the way: its GPS track cannot be taken out, so it never counts as cleaned', async (t) => {
  const file = path.join(await tempDir(t), 'A.MOV');
  for (const kind of ['meta', 'camm']) {
    await writeFile(file, withTimedData(sampleMov(), kind));
    const before = await fs.readFile(file);
    await assert.rejects(reader.writeLocation(file, { removed: true }), /^Error: locationInVideo$/);
    assert.deepEqual(await fs.readFile(file), before);
    assert.equal(await reader.saysLocation(file, { removed: true }), false);
  }
  await writeFile(file, sampleMov(fujiPlace(1.5, 2.5)));
  await reader.writeLocation(file, { removed: true });
  assert.equal(await reader.saysLocation(file, { removed: true }), true, 'an ordinary one does');
});

test('whether a file says a certain place and no other', async (t) => {
  const file = path.join(await tempDir(t), 'A.JPG');
  await writeFile(file, JPEG);
  const says = () => Promise.all([GATE, OPERA, { removed: true } as const].map((edit) => reader.saysLocation(file, edit)));
  assert.deepEqual(await says(), [false, false, true]);
  await reader.writeLocation(file, GATE);
  assert.deepEqual(await says(), [true, false, false]);
  await writeFile(file, 'no picture');
  assert.deepEqual(await says(), [false, false, false], 'what cannot be read says nothing');
});

test('what ExifTool cannot take out makes it fail, for removing and for changing', async (t) => {
  const dir = await tempDir(t);
  const second = await writeFile(path.join(dir, 'second.JPG'), JPEG);
  await reader.writeLocation(second, GATE);
  for (const edit of [{ removed: true }, OPERA] as const) {
    const file = await writeFile(path.join(dir, 'A.JPG'), withSecondPicture(JPEG, await fs.readFile(second)));
    assert.ok(names(await tagsOf(file)).length, 'the second picture tells it');
    await assert.rejects(reader.writeLocation(file, edit), /could not be (removed|written)/);
  }
});

test('another point: the old altitude and the old names go, the time of the fix stays; removing takes everything', async (t) => {
  const file = path.join(await tempDir(t), 'A.JPG');
  await writeFile(file, JPEG);
  await exiftool.write(file, {}, { writeArgs: ['-overwrite_original', '-GPS:GPSLatitude=1', '-GPS:GPSLatitudeRef=N', '-GPS:GPSLongitude=2', '-GPS:GPSLongitudeRef=E', '-GPS:GPSAltitude=120', '-GPS:GPSAltitudeRef=0',
    '-GPS:GPSDateStamp=2026:12:24', '-GPS:GPSTimeStamp=17:30:00', '-GPS:GPSStatus#=V', '-GPS:GPSAreaInformation=Paris', '-GPS:GPSMapDatum=TOKYO', '-GPS:GPSDestLatitude=5', '-XMP-exif:GPSAltitude=120', '-XMP-photoshop:City=Paris', '-XMP-photoshop:State=Ile-de-France', '-XMP-photoshop:Country=France', '-XMP-iptcCore:Location=Tour Eiffel', '-IPTC:City=Paris', '-IPTC:Province-State=Ile-de-France', '-IPTC:Sub-location=Tour Eiffel', '-IPTC:Country-PrimaryLocationName=France', '-XMP-iptcExt:LocationShownCity=Paris', '-XMP-dc:Title=stays'] });
  assert.deepEqual((await readBack(file)), { ...(await readBack(file)), location: { latitude: 1, longitude: 2, altitude: 120 }, place: 'Tour Eiffel, Paris, France' });
  await reader.writeLocation(file, GATE);
  const tags = await tagsOf(file);
  assert.deepEqual(names(tags).sort(), ['GPS:GPSDateStamp', 'GPS:GPSLatitude', 'GPS:GPSLatitudeRef', 'GPS:GPSLongitude', 'GPS:GPSLongitudeRef', 'GPS:GPSTimeStamp', 'XMP-exif:GPSLatitude', 'XMP-exif:GPSLongitude']);
  assert.deepEqual([tags['GPS:GPSDateStamp'], tags['GPS:GPSTimeStamp'], tags['XMP-dc:Title']], ['2026:12:24', '17:30:00', 'stays']);
  const { location, place } = await readBack(file);
  assert.deepEqual([location, place], [GATE, undefined]);
  await reader.writeLocation(file, { removed: true });
  const after = await tagsOf(file);
  assert.deepEqual(names(after), []);
  assert.equal(after['XMP-dc:Title'], 'stays');
});

test('names of a video go with its old location', async (t) => {
  const file = path.join(await tempDir(t), 'A.MOV');
  const make = async () => {
    await writeFile(file, sampleMov());
    await exiftool.write(file, {}, { writeArgs: ['-overwrite_original', '-Keys:GPSCoordinates=1, 2, 30', '-Keys:LocationName=Paris', '-UserData:GPSCoordinates=1, 2, 30', '-XMP-photoshop:City=Paris'] });
  };
  await make();
  assert.match((await readBack(file)).place ?? '', /Paris/);
  await reader.writeLocation(file, GATE);
  assert.deepEqual([names(await tagsOf(file)), (await readBack(file)).location, (await readBack(file)).place], [['Keys:GPSCoordinates'], GATE, undefined]);
  await make();
  await reader.writeLocation(file, { removed: true });
  assert.deepEqual(names(await tagsOf(file)), []);
});

test('a file that says the right place already is not written', async (t) => {
  const file = path.join(await tempDir(t), 'A.JPG');
  await writeFile(file, JPEG);
  await reader.writeLocation(file, RIO);
  const before = await fs.readFile(file);
  await reader.writeLocation(file, RIO);
  assert.deepEqual(await fs.readFile(file), before);
});

test('a file that says nothing about a place is not written at all when it is removed', async (t) => {
  const file = path.join(await tempDir(t), 'A.JPG');
  await writeFile(file, JPEG);
  await reader.writeLocation(file, { removed: true });
  assert.deepEqual(await fs.readFile(file), JPEG);
});

test('a file ExifTool cannot write and a wrong location are errors, without the location in the text', async (t) => {
  const file = path.join(await tempDir(t), 'A.JPG');
  await writeFile(file, 'no picture');
  await assert.rejects(reader.writeLocation(file, GATE), (error: Error) => !/52\.5|13\.37/.test(error.message));
  await assert.rejects(reader.writeLocation(file, { latitude: 91, longitude: 0 } as LocationEdit), /Not a location/);
});

test('reading: hemispheres, 0/0 is no fix, XMP counts when there is no EXIF, unreadable files stay unknown', () => {
  const read = (tags: Tags) => toMeta({ FileType: 'JPEG', 'EXIF:Make': 'X', ...tags } as Parameters<typeof toMeta>[0]).location;
  assert.deepEqual(read({ 'EXIF:GPSLatitude': 33.8568, 'EXIF:GPSLatitudeRef': 'S', 'EXIF:GPSLongitude': 151.2153, 'EXIF:GPSLongitudeRef': 'E' }), OPERA);
  assert.deepEqual(read({ 'EXIF:GPSLatitude': 1, 'EXIF:GPSLatitudeRef': 'N', 'EXIF:GPSLongitude': 2, 'EXIF:GPSLongitudeRef': 'W', 'EXIF:GPSAltitude': 5, 'EXIF:GPSAltitudeRef': 1 }), { latitude: 1, longitude: -2, altitude: -5 });
  assert.equal(read({ 'EXIF:GPSLatitude': 0, 'EXIF:GPSLongitude': 0 }), null);
  assert.equal(read({ 'EXIF:GPSLatitude': 1 }), null);
  assert.deepEqual(read({ 'XMP:GPSLatitude': -33.8568, 'XMP:GPSLongitude': 151.2153 }), OPERA);
  assert.deepEqual(read({ 'QuickTime:GPSCoordinates': '-33.8568 151.2153' }), OPERA);
  assert.equal(read({}), null);
  assert.deepEqual(toMeta({} as Parameters<typeof toMeta>[0]), {});
});

test('the check after writing accepts only the wanted place, the same dates and the same picture data', () => {
  const state = (hash: string | null = 'h', dates: Record<string, number> = { a: 1 }) => ({ dates: new Map(Object.entries(dates)), hash });
  const right = { 'GPS:GPSLatitude': 52.5163, 'GPS:GPSLatitudeRef': 'N', 'GPS:GPSLongitude': 13.3777, 'GPS:GPSLongitudeRef': 'E', 'XMP-exif:GPSLatitude': 52.5163, 'XMP-exif:GPSLongitude': 13.3777 };
  const check = (tags: Tags, location: typeof GATE | null, before = state(), then = state()) => () => assertLocated(tags as Parameters<typeof assertLocated>[0], location, before, then);
  check(right, GATE)();
  assert.throws(check({}, GATE), /could not be written/);
  assert.throws(check({ ...right, 'GPS:GPSLatitudeRef': 'S' }, GATE), /could not be written/);
  assert.throws(check({ ...right, 'XMP-exif:GPSLatitude': 48 }, GATE), /could not be written/, 'an old one next to it');
  assert.throws(check(right, null), /could not be removed/);
  for (const more of [{ 'GPS:Copy1:GPSLatitude': 48 }, { 'Keys:GPSCoordinates': '48 11' }, { 'XMP-drone-dji:GPSLatitude': 48 }, { 'GPS:GPSAltitude': 34 }, { 'GPS:GPSStatus': 'V' }, { 'XMP-photoshop:City': 'Paris' }, { 'GPS:GPSDestLatitude': 48 }, { 'GPS:GPSLatitudeRef': undefined }]) {
    assert.throws(check({ ...right, ...more }, GATE), /could not be written/, JSON.stringify(more));
  }
  check({ ...right, 'GPS:GPSDateStamp': '2026:12:24', 'Keys:GPSCoordinates': '52.5163 13.3777' }, GATE)();
  check({ SourceFile: 'x', 'GPS:GPSVersionID': '2 3 0 0' }, null)();
  assert.throws(check(right, GATE, state(), state('other')), /damaged/);
  assert.throws(check(right, GATE, state(null), state(null)), /damaged/, 'no hash is no proof');
  assert.throws(check(right, GATE, state(), state('h', { a: 2 })), /capture time/);
  assert.throws(check(right, GATE, state(), state('h', { a: 1, b: 2 })), /capture time/);
});
