import { segments } from '../core/jpeg.js';

/** Rotation in degrees clockwise -> EXIF orientation value. */
const ORIENTATION: Record<number, number> = { 90: 6, 180: 3, 270: 8 };

/**
 * The JPEGs embedded in HIF files carry no EXIF, so a browser would show portrait photos lying on their side.
 * Adding a minimal EXIF block with the orientation tag lets the browser rotate them without re-encoding.
 * @param rotation 0 | 90 | 180 | 270 (clockwise)
 */
function withRotation(jpeg: Buffer, rotation: number): Buffer {
  const orientation = ORIENTATION[rotation];
  if (!orientation || jpeg.length < 4 || jpeg.readUInt16BE(0) !== 0xffd8) return jpeg;
  const app1 = Buffer.from([
    0xff, 0xe1, 0x00, 0x22, // APP1, 34 bytes
    0x45, 0x78, 0x69, 0x66, 0, 0, // "Exif\0\0"
    0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, // big endian TIFF header, first IFD at 8
    0, 1, // one entry
    0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, // Orientation, SHORT, count 1
    0, 0, 0, 0, // no further IFD
  ]);
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
}

/**
 * Reads the EXIF orientation of a JPEG and returns the clockwise rotation it asks for.
 * @returns 0 | 90 | 180 | 270
 */
function readRotation(jpeg: Buffer): number {
  const end = Math.min(jpeg.length, 128 * 1024);
  for (const { marker, pos } of segments(jpeg.subarray(0, end))) {
    if (marker === 0xda) break;
    if (marker === 0xe1 && jpeg.toString('latin1', pos + 4, pos + 8) === 'Exif') {
      const tiff = pos + 10;
      if (tiff + 8 > end) return 0;
      const little = jpeg[tiff] === 0x49;
      const u16 = (o: number) => (little ? jpeg.readUInt16LE(o) : jpeg.readUInt16BE(o));
      const u32 = (o: number) => (little ? jpeg.readUInt32LE(o) : jpeg.readUInt32BE(o));
      const ifd = tiff + u32(tiff + 4);
      if (ifd + 2 > end) return 0;
      for (let i = 0, n = u16(ifd); i < n; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > end) break;
        if (u16(entry) === 0x0112) return ({ 3: 180, 6: 90, 8: 270 } as Record<number, number>)[u16(entry + 8)] || 0;
      }
      return 0;
    }
  }
  return 0;
}

export { withRotation, readRotation };
