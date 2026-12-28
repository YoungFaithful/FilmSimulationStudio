import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readEmbeddedJpeg } from '../src/core/heif.js';
import { readRafPreview } from '../src/core/raf.js';
import { jpegSize } from '../src/core/jpeg.js';
import { withRotation, readRotation } from '../src/main/jpeg.js';
import { tempDir, writeFile } from './helpers/files.js';

const u8 = (n: number) => Buffer.from([n]);
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};

/** Header of a JPEG of the given size plus some filler. */
const jpeg = (width: number, height: number) => Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 17, 8]), u16(height), u16(width), Buffer.alloc(200, width & 0xff),
]);

type Pixels = [width: number, height: number];
/** Smallest file with the structure of a Fujifilm HIF: item 1 is the picture, the rest are JPEG previews. */
function heif(sizes: Pixels[], { irot, extra = [], padding = 0, locations }: { irot?: number; extra?: Buffer[]; padding?: number; locations?: Buffer } = {}) {
  const items = sizes.map(([w, h], i) => ({ id: i + 2, w, h, data: jpeg(w, h) }));
  const infe = (id: number, type: string) => box('infe', u32(0x02000000), u16(id), u16(0), Buffer.from(`${type}\0`, 'latin1'));
  const build = (dataStart: number) => {
    let offset = dataStart;
    const iloc = items.map(({ id, data }) => {
      const entry = Buffer.concat([u16(id), u16(0), u16(1), u32(offset), u32(data.length)]);
      offset += data.length;
      return entry;
    });
    const primaryProps = [...(irot === undefined ? [] : [box('irot', u8(irot))]), ...extra];
    const props = [...items.map(({ w, h }) => box('ispe', u32(0), u32(w), u32(h))), ...primaryProps];
    const ipma = [
      Buffer.concat([u16(1), u8(primaryProps.length), ...primaryProps.map((_, i) => u8(0x80 | (items.length + i + 1)))]),
      ...items.map(({ id }, i) => Buffer.concat([u16(id), u8(1), u8(i + 1)])),
    ];
    return Buffer.concat([
      box('ftyp', Buffer.from('heix\0\0\0\0mif1heix', 'latin1')),
      box('meta', u32(0),
        box('free', Buffer.alloc(padding)),
        box('pitm', u32(0), u16(1)),
        box('iinf', u32(0), u16(items.length + 1), infe(1, 'grid'), ...items.map(({ id }) => infe(id, 'jpeg'))),
        locations || box('iloc', u32(0), u16(0x4400), u16(items.length), ...iloc),
        box('iref', u32(0), ...items.map(({ id }) => box('thmb', u16(id), u16(1), u16(1)))),
        box('iprp', box('ipco', ...props), box('ipma', u32(0), u32(ipma.length), ...ipma))),
    ]);
  };
  const head = build(0);
  return Buffer.concat([build(head.length), ...items.map((i) => i.data)]);
}

const SIZES: Pixels[] = [[160, 120], [1920, 1280], [640, 480]];

test('picks the smallest preview that is large enough, else the largest', async (t) => {
  const file = await writeFile(path.join(await tempDir(t), 'A.HIF'), heif(SIZES));
  for (const [wanted, width] of [[1, 160], [160, 160], [161, 640], [640, 640], [1920, 1920], [9999, 1920]]) {
    const result = (await readEmbeddedJpeg(file, wanted))!;
    assert.equal(result.width, width);
    assert.equal(result.rotation, 0);
    assert.ok(result.data.equals(jpeg(...SIZES.find(([w]) => w === width)!)));
  }
});

test('irot counts anticlockwise, the result clockwise', async (t) => {
  const dir = await tempDir(t);
  for (const [irot, rotation] of [[0, 0], [1, 270], [2, 180], [3, 90]]) {
    const file = await writeFile(path.join(dir, `${irot}.HIF`), heif(SIZES, { irot }));
    assert.equal((await readEmbeddedJpeg(file, 640))!.rotation, rotation);
  }
});

test('meta box larger than the first read', async (t) => {
  const file = await writeFile(path.join(await tempDir(t), 'A.HIF'), heif(SIZES, { padding: 400_000 }));
  assert.equal((await readEmbeddedJpeg(file, 640))!.width, 640);
});

test('unknown layouts give null, never an exception', async (t) => {
  const dir = await tempDir(t);
  const good = heif(SIZES);
  const cases = {
    empty: Buffer.alloc(0), text: Buffer.from('hello world, this is no picture'), jpeg: jpeg(10, 10),
    noPreviews: heif([]), mirrored: heif(SIZES, { extra: [box('imir', u8(0))] }), cut: good.subarray(0, good.length - 500),
  };
  for (const [name, data] of Object.entries(cases)) {
    assert.equal(await readEmbeddedJpeg(await writeFile(path.join(dir, name), data), 1920), null, name);
  }
  assert.equal(await readEmbeddedJpeg(path.join(dir, 'missing'), 640), null);
  // Every single damaged header byte: any result is fine as long as nothing throws or hangs.
  const head = good.length - 3 * jpeg(1, 1).length;
  for (let i = 0; i < head; i += 1) {
    const damaged = Buffer.from(good);
    damaged[i] ^= 0xff;
    await readEmbeddedJpeg(await writeFile(path.join(dir, 'damaged'), damaged), 640);
  }
});

test('a location table that claims billions of extents gives null at once', { timeout: 5000 }, async (t) => {
  const dir = await tempDir(t);
  const entries = Array.from({ length: 0xffff }, (_, id) => Buffer.concat([u16(id), u16(0), u16(0xffff)]));
  const locations = box('iloc', u32(0), u16(0), u16(0xffff), ...entries);
  assert.equal(await readEmbeddedJpeg(await writeFile(path.join(dir, 'A.HIF'), heif(SIZES, { locations })), 640), null);
  // Plausible apart from the number of extents: the preview is complete after the first one.
  const extents = (count: number) => {
    const table = (offset: number) => box('iloc', u32(0), u16(0x4400), u16(1), u16(2), u16(0), u16(count),
      u32(offset), u32(jpeg(640, 480).length), Buffer.alloc((count - 1) * 8));
    const offset = heif([[640, 480]], { locations: table(0) }).length - jpeg(640, 480).length;
    return heif([[640, 480]], { locations: table(offset) });
  };
  assert.equal((await readEmbeddedJpeg(await writeFile(path.join(dir, 'B.HIF'), extents(4096)), 640))!.width, 640);
  assert.equal(await readEmbeddedJpeg(await writeFile(path.join(dir, 'C.HIF'), extents(4097)), 640), null);
});

test('RAF preview', async (t) => {
  const dir = await tempDir(t);
  const picture = jpeg(4416, 2944);
  const raf = (offset: number, length: number) => {
    const head = Buffer.alloc(148);
    head.write('FUJIFILMCCD-RAW ', 'latin1');
    head.writeUInt32BE(offset, 0x54);
    head.writeUInt32BE(length, 0x58);
    return Buffer.concat([head, picture, Buffer.alloc(50)]);
  };
  const read = async (data: Buffer) => readRafPreview(await writeFile(path.join(dir, 'A.RAF'), data));
  assert.ok(picture.equals((await read(raf(148, picture.length)))!));
  assert.equal(await read(raf(148, 1e6)), null);
  assert.equal(await read(raf(150, picture.length)), null);
  assert.equal(await read(Buffer.from('short')), null);
  assert.equal(await readRafPreview(path.join(dir, 'missing')), null);
});

test('jpegSize', () => {
  assert.deepEqual(jpegSize(jpeg(640, 480)), { width: 640, height: 480 });
  assert.equal(jpegSize(Buffer.from('no')), null);
  assert.equal(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), null);
});

test('the rotation added to a preview is read back, and the picture size stays readable', () => {
  const picture = jpeg(640, 480);
  for (const rotation of [0, 90, 180, 270]) {
    const rotated = withRotation(picture, rotation);
    assert.equal(readRotation(rotated), rotation);
    assert.deepEqual(jpegSize(rotated), { width: 640, height: 480 });
  }
  assert.equal(readRotation(Buffer.from('no')), 0);
});
