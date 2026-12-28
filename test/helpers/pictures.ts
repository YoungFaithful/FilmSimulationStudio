/** Tiny files that ExifTool takes for real ones. Nothing in them comes from a photo. */

/** Grey, 16 x 9, without any metadata. */
const JPEG = Buffer.from('/9j/wAARCAAJABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwACAgICAgIDAgIDBQMDAwUGBQUFBQYIBgYGBgYICggICAgICAoKCgoKCgoKDAwMDAwMDg4ODg4PDw8PDw8PDw8P/9sAQwECAgIEBAQHBAQHEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/90ABAAB/9oADAMBAAIRAxEAPwD5KtkjPm2khjmlMLAbEyQfvbtwxkj1NV1jaciTU5m8kKQCduMjsADnHqBUOjf8fc//AFwk/wDQRSz/APIIsP8ArpN/Ovr6kVFq+v8Aw1z5SlOcIyXM7PX7j//Z', 'base64');
const u32 = (...values: number[]) => {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => buffer.writeUInt32BE(value, i * 4));
  return buffer;
};
const zeros = (length: number) => Buffer.alloc(length);

/** A RAW file with the outline of Fujifilm's: header, a JPEG, a small table and something in place of the sensor data. */
function sampleRaf() {
  const head = zeros(0x94);
  head.write('FUJIFILMCCD-RAW 0201FF179502X-T5', 'latin1');
  head.write('0711', 0x3c, 'latin1');
  const jpeg = Buffer.concat([JPEG, zeros(4 - (JPEG.length % 4))]);
  const table = zeros(100);
  const sensor = Buffer.alloc(256, 0x5a);
  const tableAt = head.length + jpeg.length;
  u32(head.length, JPEG.length, tableAt, table.length, tableAt + table.length, sensor.length).copy(head, 0x54);
  return Buffer.concat([head, jpeg, table, sensor]);
}

/** A video of one frame, taken 2026-12-24 18:30 by its own clock. */
function sampleMov() {
  const atom = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
  };
  const seconds = Date.UTC(2026, 11, 24, 18, 30) / 1000 + 2_082_844_800; // since 1904
  const matrix = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
  const start = atom('ftyp', Buffer.from('qt  ', 'latin1'), u32(0), Buffer.from('qt  ', 'latin1'));
  const data = atom('mdat', JPEG);
  const entry = Buffer.concat([zeros(6), Buffer.from([0, 1]), zeros(16), Buffer.from([0, 16, 0, 9]), u32(0x480000, 0x480000, 0), Buffer.from([0, 1]), zeros(32), Buffer.from([0, 24, 255, 255])]);
  const table = atom('stbl', atom('stsd', u32(0, 1), atom('jpeg', entry)), atom('stts', u32(0, 1, 1, 1000)), atom('stsc', u32(0, 1, 1, 1, 1)),
    atom('stsz', u32(0, JPEG.length, 1)), atom('stco', u32(0, 1, start.length + 8)));
  const media = atom('mdia', atom('mdhd', u32(0, seconds, seconds, 1000, 1000, 0)), atom('hdlr', u32(0), Buffer.from('mhlrvide', 'latin1'), zeros(13)),
    atom('minf', atom('vmhd', u32(1, 0, 0)), atom('dinf', atom('dref', u32(0, 1), atom('alis', u32(1)))), table));
  const track = atom('trak', atom('tkhd', u32(15, seconds, seconds, 1, 0, 1000, 0, 0, 0, 0), matrix, u32(16 << 16, 9 << 16)), media);
  return Buffer.concat([start, data, atom('moov', atom('mvhd', u32(0, seconds, seconds, 1000, 1000, 0x10000), Buffer.from([1, 0]), zeros(10), matrix, zeros(24), u32(2)), track)]);
}

export { JPEG, sampleRaf, sampleMov };
