'use strict';
/**
 * Fujifilm HIF files carry finished JPEG previews (1920x1280, 640x480, 160x120) next to the HEVC picture.
 * This is a minimal ISOBMFF/HEIF reader that finds and returns them. No decoding, no dependencies.
 */
const fs = require('node:fs/promises');
const { readExactly } = require('./read-exactly');
const { jpegSize } = require('./jpeg');

const HEAD_BYTES = 256 * 1024;
const MAX_META_BYTES = 4 * 1024 * 1024;
const MAX_JPEG_BYTES = 32 * 1024 * 1024;
const MAX_EXTENTS = 4096;

/**
 * Smallest embedded JPEG whose long edge is at least `minLongEdge`, else the largest one.
 * `width`/`height` are those of the stored JPEG; `rotation` (degrees clockwise) must still be applied.
 *
 * Returns null instead of throwing for anything unexpected, so the caller can fall back to another decoder.
 *
 * @param {string} file
 * @param {number} minLongEdge
 * @returns {Promise<{ data: Buffer, width: number, height: number, rotation: 0|90|180|270 } | null>}
 */
async function readEmbeddedJpeg(file, minLongEdge) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const fileSize = (await handle.stat()).size;
    const { head, meta } = await readMetaBox(handle, fileSize);
    const { rotation, thumbs } = parseMeta(meta);
    const chosen = chooseThumb(thumbs, minLongEdge);
    if (!chosen) return null;
    const data = await readItem(handle, head, fileSize, chosen);
    const size = jpegSize(data);
    return size && { data, width: size.width, height: size.height, rotation };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function chooseThumb(thumbs, minLongEdge) {
  const longEdge = (t) => Math.max(t.width, t.height);
  const ascending = [...thumbs].sort((a, b) => longEdge(a) - longEdge(b));
  return ascending.find((t) => longEdge(t) >= minLongEdge) || ascending.at(-1);
}

/** Reads the start of the file and returns the contents of its top-level `meta` box. */
async function readMetaBox(handle, fileSize) {
  const head = await readExactly(handle, 0, Math.min(HEAD_BYTES, fileSize));
  if (head.toString('latin1', 4, 8) !== 'ftyp') throw new Error('not an ISOBMFF file');
  let pos = 0;
  while (pos + 16 <= head.length) {
    const box = boxHeader(head, pos, fileSize);
    if (box.type === 'meta') {
      const length = box.end - box.start;
      if (length > MAX_META_BYTES) throw new Error('meta box too large');
      const meta = box.end <= head.length
        ? head.subarray(box.start, box.end)
        : await readExactly(handle, box.start, length);
      return { head, meta };
    }
    pos = box.end;
  }
  throw new Error('no meta box near the start');
}

/** Box header at `pos`. `start`/`end` delimit the payload. `limit` is where the enclosing box ends. */
function boxHeader(buf, pos, limit) {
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
function childBoxes(buf, from = 0) {
  const boxes = [];
  let pos = from;
  while (pos + 8 <= buf.length) {
    const { type, start, end } = boxHeader(buf, pos, buf.length);
    boxes.push({ type, data: buf.subarray(start, end) });
    pos = end;
  }
  return boxes;
}

/** Sequential big-endian reader; reading past the end throws, which makes the whole file "unknown". */
class Reader {
  constructor(buf, pos = 0) { this.buf = buf; this.pos = pos; }

  uint(bytes) {
    if (bytes === 0) return 0;
    const value = bytes === 8 ? Number(this.buf.readBigUInt64BE(this.pos)) : this.buf.readUIntBE(this.pos, bytes);
    this.pos += bytes;
    return value;
  }

  /** Version and flags that start every "full box". */
  versionAndFlags() { return { version: this.uint(1), flags: this.uint(3) }; }
}

function parseMeta(meta) {
  const boxes = childBoxes(meta, 4); // 4 = version and flags
  const find = (type) => {
    const box = boxes.find((b) => b.type === type);
    if (!box) throw new Error(`no ${type} box`);
    return box.data;
  };
  const primary = parsePitm(find('pitm'));
  const types = parseIinf(find('iinf'));
  const locations = parseIloc(find('iloc'));
  const properties = parseIprp(find('iprp'));
  const thumbs = parseThumbRefs(find('iref'), primary)
    .filter((id) => types.get(id) === 'jpeg' && locations.has(id))
    .map((id) => {
      const ispe = properties(id).find((p) => p.type === 'ispe');
      if (!ispe) throw new Error('preview without dimensions');
      return { width: ispe.data.readUInt32BE(4), height: ispe.data.readUInt32BE(8), extents: locations.get(id) };
    });
  return { rotation: parseRotation(properties(primary)), thumbs };
}

function parsePitm(buf) {
  const r = new Reader(buf);
  return r.uint(r.versionAndFlags().version === 0 ? 2 : 4);
}

/** Item id -> item type ('grid', 'hvc1', 'jpeg', ...) */
function parseIinf(buf) {
  const r = new Reader(buf);
  r.uint(r.versionAndFlags().version === 0 ? 2 : 4); // entry count, implied by the boxes
  const types = new Map();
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
function parseIloc(buf) {
  const r = new Reader(buf);
  const { version } = r.versionAndFlags();
  const sizes = r.uint(2);
  const offsetSize = (sizes >> 12) & 15;
  const lengthSize = (sizes >> 8) & 15;
  if (!lengthSize) throw new Error('extents without a length');
  const baseSize = (sizes >> 4) & 15;
  const indexSize = version > 0 ? sizes & 15 : 0;
  const count = r.uint(version < 2 ? 2 : 4);
  const items = new Map();
  let total = 0;
  for (let i = 0; i < count; i++) {
    const id = r.uint(version < 2 ? 2 : 4);
    const constructionMethod = version > 0 ? r.uint(2) & 15 : 0;
    const dataReference = r.uint(2);
    const base = r.uint(baseSize);
    const extents = [];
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
function parseThumbRefs(buf, primary) {
  const idSize = new Reader(buf).versionAndFlags().version === 0 ? 2 : 4;
  const ids = [];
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
function parseIprp(buf) {
  const boxes = childBoxes(buf);
  const container = childBoxes(boxes.find((b) => b.type === 'ipco').data);
  const byItem = new Map();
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
  return (id) => byItem.get(id) || [];
}

/** Clockwise rotation of the primary picture. The previews themselves carry no orientation. */
function parseRotation(properties) {
  // Our result cannot express mirroring; better let the fallback decoder handle such a file.
  if (properties.some((p) => p.type === 'imir')) throw new Error('mirrored picture');
  const irot = properties.find((p) => p.type === 'irot');
  const counterClockwise = irot ? (irot.data.readUInt8(0) & 3) * 90 : 0;
  return (360 - counterClockwise) % 360;
}

async function readItem(handle, head, fileSize, { extents }) {
  const total = extents.reduce((sum, e) => sum + e.length, 0);
  if (!total || total > MAX_JPEG_BYTES) throw new Error('implausible preview size');
  const parts = [];
  for (const { offset, length } of extents) {
    if (offset + length > fileSize) throw new Error('preview outside the file');
    parts.push(offset + length <= head.length
      ? Buffer.from(head.subarray(offset, offset + length))
      : await readExactly(handle, offset, length));
  }
  return parts.length === 1 ? parts[0] : Buffer.concat(parts);
}

module.exports = { readEmbeddedJpeg };
