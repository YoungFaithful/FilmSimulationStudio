'use strict';

/** Marker and position of each segment before the picture data; none when the bytes are not a JPEG. */
function* segments(buf) {
  if (buf.length < 4 || buf.readUInt16BE(0) !== 0xffd8) return;
  let pos = 2;
  while (pos + 9 <= buf.length && buf[pos] === 0xff) {
    const marker = buf[pos + 1];
    if (marker !== 0xff) yield { marker, pos };
    pos += marker === 0xff ? 1 : 2 + buf.readUInt16BE(pos + 2); // 0xff: fill byte
  }
}

/**
 * Dimensions from the JPEG frame header, or null when the bytes are not a JPEG.
 * @param {Buffer} buf
 * @returns {{ width: number, height: number } | null}
 */
function jpegSize(buf) {
  for (const { marker, pos } of segments(buf)) {
    // SOF0..SOF15 hold the size, except DHT (C4), JPG (C8) and DAC (CC), which share the number range.
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return { height: buf.readUInt16BE(pos + 5), width: buf.readUInt16BE(pos + 7) };
  }
  return null;
}

module.exports = { jpegSize, segments };
