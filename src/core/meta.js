'use strict';
/**
 * Capture data via ExifTool.
 *
 * Every field is left out when unknown.
 * @typedef {object} Meta
 * @property {string} [wallClock]   what the camera's clock showed, e.g. '2026-12-25T16:35:57'
 * @property {number} [time]        `wallClock` as ms: formatted in this computer's time zone it shows exactly that
 * @property {string} [offset]      camera time zone, e.g. '+01:00'; for information only, not part of `time`
 * @property {string} [make]
 * @property {string} [model]
 * @property {string} [lens]
 * @property {number} [focal]       mm
 * @property {number} [focal35]     mm, 35 mm equivalent
 * @property {number} [fnumber]
 * @property {number} [exposure]    seconds
 * @property {number} [iso]
 * @property {number} [expComp]     EV
 * @property {number} [width]       stored pixels, before applying `orientation`
 * @property {number} [height]
 * @property {number} [orientation] EXIF orientation 1-8
 * @property {number} [rating]      0-5
 * @property {string} [filmSim]
 * @property {string} [dynamicRange]    'DR200'
 * @property {string} [grain]           'Off' | 'Weak' | 'Strong Large' ...
 * @property {string} [colorChrome]     'Off' | 'Weak' | 'Strong'
 * @property {string} [colorChromeBlue]
 * @property {string} [whiteBalance]
 * @property {number} [highlight]       as in the camera menu, -2 ... +4
 * @property {number} [shadow]
 * @property {string} [driveMode]
 * @property {number} [sequence]        position within a burst, 0 = no burst
 */
const os = require('node:os');
const { ExifTool } = require('exiftool-vendored');
const fuji = require('./fuji');
const { primaryFile } = require('./scan');
const { wallClockToTime } = require('./wall-clock');

// Naming the tags keeps ExifTool from formatting hundreds of others. The FujiFilm: prefix matters because
// standard EXIF has tags of the same name (WhiteBalance, Saturation) with a different meaning.
const TAGS = [
  'DateTimeOriginal', 'OffsetTimeOriginal', 'SubSecTimeOriginal', 'Make', 'Model', 'LensModel', 'FocalLength',
  'FocalLengthIn35mmFormat', 'FNumber', 'ExposureTime', 'ISO', 'ExposureCompensation', 'ImageWidth', 'ImageHeight',
  'RAF:RawImageCroppedSize',
  'IFD0:Orientation', 'XMP:Rating', 'FujiFilm:Rating', 'FujiFilm:FilmMode', 'FujiFilm:Saturation',
  'FujiFilm:DevelopmentDynamicRange', 'FujiFilm:AutoDynamicRange', 'FujiFilm:GrainEffectRoughness',
  'FujiFilm:GrainEffectSize', 'FujiFilm:ColorChromeEffect', 'FujiFilm:ColorChromeFXBlue', 'FujiFilm:WhiteBalance',
  'FujiFilm:HighlightTone', 'FujiFilm:ShadowTone', 'FujiFilm:DriveMode', 'FujiFilm:SequenceNumber',
];
// -n: raw numbers; -G0: group prefixes in the result; -fast: do not search the end of the file.
const READ_ARGS = ['-n', '-G0', '-fast', ...TAGS.map((t) => `-${t}`)];

// ExifTool changes only those that exist in the file; it does not add any.
const DATE_TAGS = [
  ...['EXIF', 'XMP'].flatMap((g) => ['DateTimeOriginal', 'CreateDate', 'ModifyDate'].map((t) => `${g}:${t}`)),
  ...['', 'Track', 'Media'].flatMap((p) => [`QuickTime:${p}CreateDate`, `QuickTime:${p}ModifyDate`]),
];
// -a -G1: every track of a video separately. ImageDataHash covers picture, sound and film data without metadata.
const CHECK_ARGS = ['-n', '-a', '-G1', '-api', 'LargeFileSupport=1', '-ImageDataHash', ...DATE_TAGS.map((t) => `-${t}`)];
const VIDEO_REWRITE_MS = 60 * 60 * 1000;

function createMetaReader() {
  // More processes than this only compete for the same card reader.
  const exiftool = new ExifTool({ maxProcs: Math.min(4, os.availableParallelism()) });

  // Separate process for writing: no automatic retry, because a shift done twice would be wrong, and enough time for
  // a video of many gigabytes, which is rewritten completely.
  let writer = null;
  const getWriter = () => (writer ??= new ExifTool({ maxProcs: 1, taskRetries: 0, taskTimeoutMillis: VIDEO_REWRITE_MS }));

  /**
   * Adds `minutes` to all capture dates inside `file`, in place, and checks the result: every date must have moved
   * by exactly that much and the picture data must be the same. Rejects otherwise; the file is then unusable.
   * A file without any date is left as it is. Time zone fields and GPS time are not changed.
   */
  async function shiftDates(file, minutes) {
    if (!Number.isInteger(minutes) || !minutes) throw new TypeError(`Not a shift in minutes: ${minutes}`);
    const before = await readDates(file);
    if (!before.dates.size) return;
    const amount = `0:0:0 ${Math.trunc(Math.abs(minutes) / 60)}:${Math.abs(minutes) % 60}:0`;
    const writeArgs = DATE_TAGS.map((t) => `-${t}${minutes > 0 ? '+' : '-'}=${amount}`);
    await getWriter().write(file, {}, { writeArgs: ['-overwrite_original', '-api', 'LargeFileSupport=1', ...writeArgs] });
    assertShifted(before, await readDates(file), minutes);
  }

  async function readDates(file) {
    const tags = await getWriter().readRaw(file, { readArgs: CHECK_ARGS });
    const error = Object.keys(tags).find((name) => /(^|:)Error$/.test(name));
    if (error) throw new Error(String(tags[error]));
    const dates = Object.entries(tags).map(([name, value]) => [name, clockAsUtc(value)]).filter(([, time]) => time !== null);
    return { dates: new Map(dates), hash: Object.entries(tags).find(([name]) => name.endsWith(':ImageDataHash'))?.[1] };
  }

  /** Rejects when the file cannot be read. */
  async function read(photo) {
    return toMeta(await exiftool.readRaw(primaryFile(photo).path, { readArgs: READ_ARGS }));
  }

  /** Same order as `photos`. A file that cannot be read gives {}. */
  function readMany(photos) {
    // The library queues the tasks and spreads them over its long-running ExifTool processes.
    return Promise.all(photos.map((p) => read(p).catch(() => ({}))));
  }

  return { read, readMany, shiftDates, close: () => Promise.all([exiftool.end(), writer?.end()]) };
}

/** Throws unless every date moved by exactly `minutes` and the picture data is the same. */
function assertShifted(before, after, minutes) {
  const isShifted = ([tag, time]) => after.dates.get(tag) === time + minutes * 60_000;
  if (after.dates.size !== before.dates.size || ![...before.dates].every(isShifted)) {
    throw new Error('The capture time could not be corrected');
  }
  if (!before.hash || after.hash !== before.hash) throw new Error('Correcting the capture time damaged the picture data');
}

/** Clock reading of an ExifTool date as a plain number for comparisons; null when it is no date or was never set. */
function clockAsUtc(value) {
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)(?::(\d\d))?/.exec(value);
  return !m || m[1] === '0000' ? null : Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
}

/** Pure conversion of ExifTool's raw output (`-n -G0 -json`) to Meta. */
function toMeta(tags) {
  const num = (name) => (typeof tags[name] === 'number' ? tags[name] : undefined);
  const str = (name) => (tags[name] === undefined ? undefined : String(tags[name]).trim() || undefined);
  const maker = (name) => num(`MakerNotes:${name}`);
  // In a RAF the plain width and height belong to the embedded JPEG, not to the picture itself.
  const [rawWidth, rawHeight] = (str('RAF:RawImageCroppedSize') || '').split(' ').map(Number);
  const dimension = (name) => num(`EXIF:${name}`) ?? num(`File:${name}`) ?? num(`QuickTime:${name}`);

  const wallClock = cameraClock(str('EXIF:DateTimeOriginal'), str('EXIF:SubSecTimeOriginal'));
  const meta = {
    wallClock,
    time: wallClock && wallClockToTime(wallClock),
    offset: str('EXIF:OffsetTimeOriginal'),
    make: str('EXIF:Make'),
    model: str('EXIF:Model'),
    lens: str('EXIF:LensModel'),
    focal: num('EXIF:FocalLength'),
    focal35: num('EXIF:FocalLengthIn35mmFormat'),
    fnumber: num('EXIF:FNumber'),
    exposure: num('EXIF:ExposureTime'),
    iso: num('EXIF:ISO'),
    expComp: num('EXIF:ExposureCompensation'),
    width: rawWidth || dimension('ImageWidth'),
    height: rawHeight || dimension('ImageHeight'),
    orientation: num('EXIF:Orientation'),
    rating: num('XMP:Rating') ?? maker('Rating'),
    filmSim: fuji.filmSimulation(maker('FilmMode'), maker('Saturation')),
    dynamicRange: fuji.dynamicRange(maker('DevelopmentDynamicRange'), maker('AutoDynamicRange')),
    grain: fuji.grainEffect(maker('GrainEffectRoughness'), maker('GrainEffectSize')),
    colorChrome: fuji.effectStrength(maker('ColorChromeEffect')),
    colorChromeBlue: fuji.effectStrength(maker('ColorChromeFXBlue')),
    whiteBalance: fuji.whiteBalance(maker('WhiteBalance')),
    highlight: fuji.tone(maker('HighlightTone')),
    shadow: fuji.tone(maker('ShadowTone')),
    driveMode: fuji.driveMode(maker('DriveMode')),
    sequence: maker('SequenceNumber'),
  };
  return Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined));
}

/** EXIF 'YYYY:MM:DD HH:MM:SS' as 'YYYY-MM-DDTHH:MM:SS[.mmm]', undefined when the camera clock was not set. */
function cameraClock(dateTime, subSec) {
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)/.exec(dateTime || '');
  if (!m) return undefined;
  const ms = /^\d+$/.test(subSec || '') ? `.${subSec.padEnd(3, '0').slice(0, 3)}` : '';
  const text = `${m[1]}-${m[2]}-${m[3]}T${m[4]}${ms}`;
  return m[1] === '0000' || Number.isNaN(wallClockToTime(text)) ? undefined : text;
}

module.exports = { createMetaReader, toMeta, assertShifted };
