'use strict';
const fs = require('node:fs/promises');

/** Reads exactly `length` bytes at `offset`; throws when the file is shorter. */
async function readExactly(handle, offset, length) {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buf, done, length - done, offset + done);
    if (!bytesRead) throw new Error('unexpected end of file');
    done += bytesRead;
  }
  return buf;
}

/** Result of `read(handle, fileSize)`, or null when anything about the file is unexpected: the caller can fall back. */
async function readOrNull(file, read) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    return await read(handle, (await handle.stat()).size);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

module.exports = { readExactly, readOrNull };
