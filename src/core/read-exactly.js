'use strict';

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

module.exports = { readExactly };
