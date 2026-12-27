'use strict';

/**
 * Dimensions from the JPEG frame header, or null when the bytes are not a JPEG.
 * @param {Buffer} buf
 * @returns {{ width: number, height: number } | null}
 */
function jpegSize(buf) {
  if (buf.length < 4 || buf.readUInt16BE(0) !== 0xffd8) return null;
  let pos = 2;
  while (pos + 9 <= buf.length) {
    if (buf[pos] !== 0xff) return null;
    const marker = buf[pos + 1];
    if (marker === 0xff) { pos += 1; continue; } // fill byte
    // SOF0..SOF15 hold the size, except DHT (C4), JPG (C8) and DAC (CC), which share the number range.
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return { height: buf.readUInt16BE(pos + 5), width: buf.readUInt16BE(pos + 7) };
    pos += 2 + buf.readUInt16BE(pos + 2);
  }
  return null;
}

module.exports = { jpegSize };
