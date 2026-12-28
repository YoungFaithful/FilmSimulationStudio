/**
 * Fujifilm HIF files carry finished JPEG previews (1920x1280, 640x480, 160x120) next to the HEVC picture.
 * This is a minimal ISOBMFF/HEIF reader that finds and returns them. No decoding, no dependencies.
 */
import { readExactly, readOrNull } from './read-exactly.js';
import { jpegSize } from './jpeg.js';

const HEAD_BYTES = 256 * 1024;
const MAX_META_BYTES = 4 * 1024 * 1024;
const MAX_JPEG_BYTES = 32 * 1024 * 1024;
const MAX_EXTENTS = 4096;

type Read = (offset: number, length: number) => Buffer | Promise<Buffer>;
interface Box { type: string; data: Buffer }
interface Extent { offset: number; length: number }
export interface EmbeddedJpeg {
  data: Buffer;
  width: number;
  height: number;
  /** 0, 90, 180 or 270 */
  rotation: number;
}

/**
 * Smallest embedded JPEG whose long edge is at least `minLongEdge`, else the largest one.
 * `width`/`height` are those of the stored JPEG; `rotation` (degrees clockwise) must still be applied.
 *
 * Returns null instead of throwing for anything unexpected, so the caller can fall back to another decoder.
 */
function readEmbeddedJpeg(file: string, minLongEdge: number): Promise<EmbeddedJpeg | null> {
  return readOrNull(file, async (handle, fileSize) => {
    const head = await readExactly(handle, 0, Math.min(HEAD_BYTES, fileSize));
    const read: Read = (offset, length) =>
      (offset + length <= head.length ? head.subarray(offset, offset + length) : readExactly(handle, offset, length));
    const { rotation, thumbs } = parseMeta(await readMetaBox(head, fileSize, read));
    thumbs.sort((a, b) => a.longEdge - b.longEdge);
    const chosen = thumbs.find((t) => t.longEdge >= minLongEdge) || thumbs.at(-1);
    if (!chosen) return null;
    const data = await readItem(chosen.extents, fileSize, read);
    const size = jpegSize(data);
    return size && { data, ...size, rotation };
  });
}

/** Contents of the top-level `meta` box. `head` is the start of the file, `read` returns any part of it. */
async function readMetaBox(head: Buffer, fileSize: number, read: Read) {
  if (head.toString('latin1', 4, 8) !== 'ftyp') throw new Error('not an ISOBMFF file');
  let pos = 0;
  while (pos + 16 <= head.length) {
    const box = boxHeader(head, pos, fileSize);
    if (box.type === 'meta') {
      const length = box.end - box.start;
      if (length > MAX_META_BYTES) throw new Error('meta box too large');
      return read(box.start, length);
    }
    pos = box.end;
  }
  throw new Error('no meta box near the start');
}

/** Box header at `pos`. `start`/`end` delimit the payload. `limit` is where the enclosing box ends. */
function boxHeader(buf: Buffer, pos: number, limit: number) {
  let size = buf.readUInt32BE(pos);
  const type = buf.toString('latin1', pos + 4, pos + 8);
  let start = pos + 8;
  if (size === 1) {
    size = Number(buf.readBigUInt64BE(pos + 8));
    start += 8;
  } else if (size === 0) {
    size = limit - pos;
  }
  const end = pos + size;
  if (end < start || end > limit) throw new Error('bad box size');
  return { type, start, end };
}

/** Payloads of all child boxes in order. */
function childBoxes(buf: Buffer, from = 0) {
  const boxes: Box[] = [];
  let pos = from;
  while (pos + 8 <= buf.length) {
    const { type, start, end } = boxHeader(buf, pos, buf.length);
    boxes.push({ type, data: buf.subarray(start, end) });
    pos = end;
  }
  return boxes;
}

/** Payload of the first box of this type; a missing one makes the whole file "unknown". */
function dataOf(boxes: Box[], type: string) {
  const box = boxes.find((b) => b.type === type);
  if (!box) throw new Error(`no ${type} box`);
  return box.data;
}

/** Sequential big-endian reader; reading past the end throws, which makes the whole file "unknown". */
class Reader {
  buf: Buffer;
  pos: number;

  constructor(buf: Buffer, pos = 0) { this.buf = buf; this.pos = pos; }

  uint(bytes: number) {
    if (bytes === 0) return 0;
    const value = bytes === 8 ? Number(this.buf.readBigUInt64BE(this.pos)) : this.buf.readUIntBE(this.pos, bytes);
    this.pos += bytes;
    return value;
  }

  /** Version and flags that start every "full box". */
  versionAndFlags() { return { version: this.uint(1), flags: this.uint(3) }; }
}

function parseMeta(meta: Buffer) {
  const boxes = childBoxes(meta, 4); // 4 = version and flags
  const pitm = new Reader(dataOf(boxes, 'pitm'));
  const primary = pitm.uint(pitm.versionAndFlags().version === 0 ? 2 : 4);
  const types = parseIinf(dataOf(boxes, 'iinf'));
  const locations = parseIloc(dataOf(boxes, 'iloc'));
  const properties = parseIprp(dataOf(boxes, 'iprp'));
  const thumbs = parseThumbRefs(dataOf(boxes, 'iref'), primary)
    .filter((id) => types.get(id) === 'jpeg' && locations.has(id))
    .map((id) => {
      const ispe = dataOf(properties(id), 'ispe');
      return { longEdge: Math.max(ispe.readUInt32BE(4), ispe.readUInt32BE(8)), extents: locations.get(id)! };
    });
  return { rotation: parseRotation(properties(primary)), thumbs };
}

/** Item id -> item type ('grid', 'hvc1', 'jpeg', ...) */
function parseIinf(buf: Buffer) {
  const r = new Reader(buf);
  r.uint(r.versionAndFlags().version === 0 ? 2 : 4); // entry count, implied by the boxes
  const types = new Map<number, string>();
  for (const { type, data } of childBoxes(buf, r.pos)) {
    if (type !== 'infe') continue;
    const e = new Reader(data);
    const { version } = e.versionAndFlags();
    if (version < 2) continue; // older entries have no item type
    const id = e.uint(version === 2 ? 2 : 4);
    e.uint(2); // protection index
    types.set(id, data.toString('latin1', e.pos, e.pos + 4));
  }
  return types;
}

/** Item id -> [{ offset, length }] in the file. Items stored any other way are left out. */
function parseIloc(buf: Buffer) {
  const r = new Reader(buf);
  const { version } = r.versionAndFlags();
  const sizes = r.uint(2);
  const offsetSize = (sizes >> 12) & 15;
  const lengthSize = (sizes >> 8) & 15;
  if (!lengthSize) throw new Error('extents without a length');
  const baseSize = (sizes >> 4) & 15;
  const indexSize = version > 0 ? sizes & 15 : 0;
  const count = r.uint(version < 2 ? 2 : 4);
  const items = new Map<number, Extent[]>();
  let total = 0;
  for (let i = 0; i < count; i++) {
    const id = r.uint(version < 2 ? 2 : 4);
    const constructionMethod = version > 0 ? r.uint(2) & 15 : 0;
    const dataReference = r.uint(2);
    const base = r.uint(baseSize);
    const extents: Extent[] = [];
    const extentCount = r.uint(2);
    total += extentCount;
    if (total > MAX_EXTENTS) throw new Error('too many extents');
    for (let j = 0; j < extentCount; j++) {
      r.uint(indexSize);
      const offset = base + r.uint(offsetSize);
      extents.push({ offset, length: r.uint(lengthSize) });
    }
    if (constructionMethod === 0 && dataReference === 0) items.set(id, extents);
  }
  return items;
}

/** Ids of the items declared as thumbnails of the primary picture. */
function parseThumbRefs(buf: Buffer, primary: number) {
  const idSize = new Reader(buf).versionAndFlags().version === 0 ? 2 : 4;
  const ids: number[] = [];
  for (const { type, data } of childBoxes(buf, 4)) {
    if (type !== 'thmb') continue;
    const r = new Reader(data);
    const from = r.uint(idSize);
    const targets = Array.from({ length: r.uint(2) }, () => r.uint(idSize));
    if (targets.includes(primary)) ids.push(from);
  }
  return ids;
}

/** Returns a lookup: item id -> its property boxes. */
function parseIprp(buf: Buffer) {
  const boxes = childBoxes(buf);
  const container = childBoxes(dataOf(boxes, 'ipco'));
  const byItem = new Map<number, Box[]>();
  for (const { data } of boxes.filter((b) => b.type === 'ipma')) {
    const r = new Reader(data);
    const { version, flags } = r.versionAndFlags();
    const wide = (flags & 1) === 1;
    const count = r.uint(4);
    for (let i = 0; i < count; i++) {
      const id = r.uint(version < 1 ? 2 : 4);
      const associations = r.uint(1);
      const list = byItem.get(id) || [];
      for (let j = 0; j < associations; j++) {
        // The top bit marks the property as essential; indexes start at 1.
        const property = container[(wide ? r.uint(2) & 0x7fff : r.uint(1) & 0x7f) - 1];
        if (property) list.push(property);
      }
      byItem.set(id, list);
    }
  }
  return (id: number) => byItem.get(id) || [];
}

/** Clockwise rotation of the primary picture. The previews themselves carry no orientation. */
function parseRotation(properties: Box[]) {
  // Our result cannot express mirroring; better let the fallback decoder handle such a file.
  if (properties.some((p) => p.type === 'imir')) throw new Error('mirrored picture');
  const irot = properties.find((p) => p.type === 'irot');
  const counterClockwise = irot ? (irot.data.readUInt8(0) & 3) * 90 : 0;
  return (360 - counterClockwise) % 360;
}

async function readItem(extents: Extent[], fileSize: number, read: Read) {
  const total = extents.reduce((sum, e) => sum + e.length, 0);
  if (!total || total > MAX_JPEG_BYTES) throw new Error('implausible preview size');
  const parts: Buffer[] = [];
  for (const { offset, length } of extents) {
    if (offset + length > fileSize) throw new Error('preview outside the file');
    parts.push(await read(offset, length));
  }
  return Buffer.concat(parts);
}

export { readEmbeddedJpeg };
