'use strict';
const fs = require('node:fs/promises');
const { readExactly } = require('./read-exactly');

const MAGIC = 'FUJIFILMCCD-RAW ';
const JPEG_POINTER = 0x54; // offset and length of the embedded JPEG, big endian
const MAX_JPEG_BYTES = 64 * 1024 * 1024;

/**
 * The JPEG preview stored in a Fujifilm RAF file (it has its own EXIF orientation).
 * Returns null for anything that does not look like a RAF.
 *
 * @param {string} file
 * @returns {Promise<Buffer | null>}
 */
async function readRafPreview(file) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const { size } = await handle.stat();
    const header = await readExactly(handle, 0, JPEG_POINTER + 8);
    if (header.toString('latin1', 0, MAGIC.length) !== MAGIC) return null;
    const offset = header.readUInt32BE(JPEG_POINTER);
    const length = header.readUInt32BE(JPEG_POINTER + 4);
    if (length < 4 || length > MAX_JPEG_BYTES || offset + length > size) return null;
    const data = await readExactly(handle, offset, length);
    return data.readUInt16BE(0) === 0xffd8 ? data : null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

module.exports = { readRafPreview };
