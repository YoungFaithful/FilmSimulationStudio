/** Capture data via ExifTool. */
import os from 'node:os';
import { ExifTool } from 'exiftool-vendored';
import * as fuji from './fuji.js';
import { cleanLocation, type Location, type LocationEdit } from './location.mjs';
import { primaryFile, type Photo } from './scan.js';
import { wallClockToTime } from './wall-clock.js';
import type { Meta } from '../shared/types.js';

/** Raw output of ExifTool: whatever is in the file, by group and tag name. */
type RawTags = Record<string, unknown>;
/** All capture dates in a file as comparable numbers, and a hash of its picture data. */
export interface FileDates { dates: Map<string, number>; hash: unknown }
export type MetaReader = ReturnType<typeof createMetaReader>;
/** What changes the metadata of a copy. Without `writeLocation` a copy that needs it fails. */
export type CopyEditor = Pick<MetaReader, 'shiftDates'> & Partial<Pick<MetaReader, 'writeLocation'>>;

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
  'GPS:GPSLatitude', 'GPS:GPSLatitudeRef', 'GPS:GPSLongitude', 'GPS:GPSLongitudeRef', 'GPS:GPSAltitude', 'GPS:GPSAltitudeRef',
  'XMP:GPSLatitude', 'XMP:GPSLongitude', 'QuickTime:GPSCoordinates',
  'XMP-iptcCore:Location', 'XMP-photoshop:City', 'XMP-photoshop:Country', 'IPTC:Sub-location', 'IPTC:City', 'IPTC:Country-PrimaryLocationName',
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

// Everything that says where a photo was taken, by group. Only the GPS block itself, and nothing that belongs to the time zone.
const PLACE_TAGS = [
  'GPS:all', 'XMP:GPS*', 'XMP-iptcExt:LocationCreated', 'XMP-iptcExt:LocationShown', 'XMP-iptcCore:Location', 'XMP-iptcCore:CountryCode',
  'XMP-photoshop:City', 'XMP-photoshop:State', 'XMP-photoshop:Country', 'IPTC:Sub-location', 'IPTC:City', 'IPTC:Province-State',
  'IPTC:Country-PrimaryLocationCode', 'IPTC:Country-PrimaryLocationName', 'IPTC:ContentLocationCode', 'IPTC:ContentLocationName',
];
const VIDEO_PLACE_TAGS = [
  'XMP:GPS*', ...['Keys', 'UserData', 'ItemList'].map((group) => `${group}:GPSCoordinates`), 'UserData:LocationInformation',
  ...['Name', 'Body', 'Note', 'Role', 'Date', 'AccuracyHorizontal'].map((name) => `Keys:Location${name}`),
];
// -ee: also in pictures inside the picture. Not for videos, which would be read completely.
const placeArgs = (isVideo: boolean) => ['-n', '-a', '-G1', '-e', ...(isVideo ? ['-api', 'LargeFileSupport=1'] : ['-ee']), ...(isVideo ? VIDEO_PLACE_TAGS : PLACE_TAGS).map((t) => `-${t}`)];
/** Written by ExifTool itself, says nothing about a place. */
const NO_PLACE = /^(SourceFile|errors|warnings)$|:(GPSVersionID|Warning|ExifToolVersion)$/;
const MAX_DEVIATION = 0.000_002; // degrees, about 20 cm: EXIF stores fractions

const VIDEO_REWRITE_MS = 60 * 60 * 1000;

function createMetaReader() {
  // More processes than this only compete for the same card reader.
  const exiftool = new ExifTool({ maxProcs: Math.min(4, os.availableParallelism()) });

  // Separate process for writing: no automatic retry, because a shift done twice would be wrong, and enough time for
  // a video of many gigabytes, which is rewritten completely.
  let writer: ExifTool | null = null;
  const getWriter = () => (writer ??= new ExifTool({ maxProcs: 1, taskRetries: 0, taskTimeoutMillis: VIDEO_REWRITE_MS }));

  /**
   * Adds `minutes` to all capture dates inside `file`, in place, and checks the result: every date must have moved
   * by exactly that much and the picture data must be the same. Rejects otherwise; the file is then unusable.
   * A file without any date is left as it is. Time zone fields and GPS time are not changed.
   */
  async function shiftDates(file: string, minutes: number) {
    if (!Number.isInteger(minutes) || !minutes) throw new TypeError(`Not a shift in minutes: ${minutes}`);
    const before = await readDates(file);
    if (!before.dates.size) return;
    const amount = `0:0:0 ${Math.trunc(Math.abs(minutes) / 60)}:${Math.abs(minutes) % 60}:0`;
    const writeArgs = DATE_TAGS.map((t) => `-${t}${minutes > 0 ? '+' : '-'}=${amount}`);
    await getWriter().write(file, {}, { writeArgs: ['-overwrite_original', '-api', 'LargeFileSupport=1', ...writeArgs] });
    assertShifted(before, await readDates(file), minutes);
  }

  /**
   * Writes another location into `file`, in place, or removes everything that says where it was taken. Checks the result: the
   * location reads back as wanted (or nothing of it is left), all dates and the picture data are the same. Rejects otherwise;
   * the file is then unusable. An altitude is only written when the edit has one. The time of the GPS fix is not changed,
   * except that removing takes the whole GPS block. A file that has nothing to remove is left as it is.
   */
  async function writeLocation(file: string, edit: LocationEdit) {
    const location = edit.removed ? null : cleanLocation(edit);
    if (!location && !edit.removed) throw new TypeError('Not a location');
    const { FileType: type }: RawTags = await getWriter().readRaw(file, { readArgs: ['-FileType'] });
    const isVideo = type === 'MOV' || type === 'MP4';
    const readPlace = () => getWriter().readRaw(file, { readArgs: placeArgs(isVideo) }) as Promise<RawTags>;
    if (!location && !placesIn(await readPlace()).length) return;
    const before = await readDates(file);
    const writeArgs = (location ? locationArgs(location, isVideo) : (isVideo ? VIDEO_PLACE_TAGS : PLACE_TAGS).map((t) => `-${t}=`));
    await getWriter().write(file, {}, { writeArgs: ['-overwrite_original', '-api', 'LargeFileSupport=1', ...writeArgs] });
    assertLocated(await readPlace(), location, before, await readDates(file));
  }

  async function readDates(file: string): Promise<FileDates> {
    const tags: RawTags = await getWriter().readRaw(file, { readArgs: CHECK_ARGS });
    const error = Object.keys(tags).find((name) => /(^|:)Error$/.test(name));
    if (error) throw new Error(String(tags[error]));
    const dates = Object.entries(tags).map(([name, value]) => [name, clockAsUtc(value)] as const).filter(([, time]) => time !== null) as [string, number][];
    return { dates: new Map(dates), hash: Object.entries(tags).find(([name]) => name.endsWith(':ImageDataHash'))?.[1] };
  }

  /** Rejects when the file cannot be read. */
  async function read(photo: Photo) {
    return toMeta(await exiftool.readRaw(primaryFile(photo).path, { readArgs: READ_ARGS }));
  }

  /** Same order as `photos`. A file that cannot be read gives {}. */
  function readMany(photos: Photo[]): Promise<Meta[]> {
    // The library queues the tasks and spreads them over its long-running ExifTool processes.
    return Promise.all(photos.map((p) => read(p).catch(() => ({}))));
  }

  return { read, readMany, shiftDates, writeLocation, close: () => Promise.all([exiftool.end(), writer?.end()]) };
}

/** Throws unless every date moved by exactly `minutes` and the picture data is the same. */
function assertShifted(before: FileDates, after: FileDates, minutes: number) {
  const isShifted = ([tag, time]: [string, number]) => after.dates.get(tag) === time + minutes * 60_000;
  if (after.dates.size !== before.dates.size || ![...before.dates].every(isShifted)) {
    throw new Error('The capture time could not be corrected');
  }
  if (!before.hash || after.hash !== before.hash) throw new Error('Correcting the capture time damaged the picture data');
}

/** Names of the tags that tell a place. */
const placesIn = (tags: RawTags) => Object.keys(tags).filter((name) => !NO_PLACE.test(name));

/** EXIF for everybody, and XMP because programs that know both may prefer it: an old one there would contradict. */
function locationArgs({ latitude, longitude, altitude }: Location, isVideo: boolean) {
  if (isVideo) {
    return ['-UserData:GPSCoordinates=', '-ItemList:GPSCoordinates=', '-XMP:GPSLatitude=', '-XMP:GPSLongitude=',
      `-Keys:GPSCoordinates=${[latitude.toFixed(6), longitude.toFixed(6), ...(altitude === undefined ? [] : [altitude])].join(', ')}`];
  }
  const height = altitude === undefined ? [] : ['GPS', 'XMP-exif'].flatMap((g) => [`-${g}:GPSAltitude#=${Math.abs(altitude)}`, `-${g}:GPSAltitudeRef#=${altitude < 0 ? 1 : 0}`]);
  return [
    '-GPS:GPSStatus=', // "void" would tell others to ignore it
    `-GPS:GPSLatitude#=${Math.abs(latitude).toFixed(6)}`, `-GPS:GPSLatitudeRef#=${latitude < 0 ? 'S' : 'N'}`,
    `-GPS:GPSLongitude#=${Math.abs(longitude).toFixed(6)}`, `-GPS:GPSLongitudeRef#=${longitude < 0 ? 'W' : 'E'}`,
    `-XMP-exif:GPSLatitude#=${latitude.toFixed(6)}`, `-XMP-exif:GPSLongitude#=${longitude.toFixed(6)}`, ...height,
  ];
}

/** Throws unless `tags` say exactly what was wanted and nothing else changed. The messages never contain the location. @param location null: none */
function assertLocated(tags: RawTags, location: Location | null, before: FileDates, after: FileDates) {
  if (!location) {
    if (placesIn(tags).length) throw new Error('The location could not be removed');
  } else {
    const found = [locationIn((name) => tags[`GPS:${name}`]), xmpLocationIn((name) => tags[`XMP-exif:${name}`]), quickTimeLocationIn(tags['Keys:GPSCoordinates'])].filter(Boolean) as Location[];
    const isRight = ({ latitude, longitude }: Location) => Math.abs(latitude - location.latitude) <= MAX_DEVIATION && Math.abs(longitude - location.longitude) <= MAX_DEVIATION;
    if (!found.length || !found.every(isRight)) throw new Error('The location could not be written');
  }
  if (after.dates.size !== before.dates.size || ![...before.dates].every(([tag, time]) => after.dates.get(tag) === time)) throw new Error('Writing the location changed the capture time');
  if (!before.hash || after.hash !== before.hash) throw new Error('Writing the location damaged the picture data');
}

type TagOf = (name: string) => unknown;
/** From a GPS block. */
function locationIn(tag: TagOf) {
  const signed = (name: string, negative: string) => {
    const value = tag(name);
    return typeof value === 'number' ? value * (String(tag(`${name}Ref`)).toUpperCase().startsWith(negative) ? -1 : 1) : undefined;
  };
  const altitude = tag('GPSAltitude');
  return cleanLocation({ latitude: signed('GPSLatitude', 'S'), longitude: signed('GPSLongitude', 'W'), altitude: typeof altitude === 'number' ? altitude * (Number(tag('GPSAltitudeRef')) === 1 ? -1 : 1) : undefined });
}
const xmpLocationIn = (tag: TagOf) => cleanLocation({ latitude: tag('GPSLatitude'), longitude: tag('GPSLongitude') });
function quickTimeLocationIn(value: unknown) {
  const [latitude, longitude, altitude] = typeof value === 'string' ? value.split(/[ ,]+/).map(Number) : [];
  return cleanLocation({ latitude, longitude, altitude });
}
/** 0/0 is what devices write that have no fix. */
const fixed = (location: Location | null) => (location && (location.latitude || location.longitude) ? location : null);

/** Clock reading of an ExifTool date as a plain number for comparisons; null when it is no date or was never set. */
function clockAsUtc(value: unknown) {
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)(?::(\d\d))?/.exec(value as string);
  return !m || m[1] === '0000' ? null : Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +(m[6] || 0));
}

/** Pure conversion of ExifTool's raw output (`-n -G0 -json`) to Meta. */
function toMeta(tags: RawTags): Meta {
  const num = (name: string) => (typeof tags[name] === 'number' ? tags[name] : undefined);
  const str = (name: string) => (tags[name] === undefined ? undefined : String(tags[name]).trim() || undefined);
  const maker = (name: string) => num(`MakerNotes:${name}`);
  // In a RAF the plain width and height belong to the embedded JPEG, not to the picture itself.
  const [rawWidth, rawHeight] = (str('RAF:RawImageCroppedSize') || '').split(' ').map(Number);
  const dimension = (name: string) => num(`EXIF:${name}`) ?? num(`File:${name}`) ?? num(`QuickTime:${name}`);

  const wallClock = cameraClock(str('EXIF:DateTimeOriginal'), str('EXIF:SubSecTimeOriginal'));
  const meta: { [Field in keyof Meta]-?: Meta[Field] | undefined } = {
    wallClock,
    time: (wallClock && wallClockToTime(wallClock)) as number | undefined,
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
    location: undefined,
    place: [str('XMP:Location') ?? str('IPTC:Sub-location'), str('XMP:City') ?? str('IPTC:City'), str('XMP:Country') ?? str('IPTC:Country-PrimaryLocationName')].filter(Boolean).join(', ') || undefined,
  };
  const result = Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined)) as Meta;
  // Nothing at all means that the file could not be read, not that it has no location.
  const location = fixed(locationIn((name) => tags[`EXIF:${name}`])) ?? fixed(xmpLocationIn((name) => tags[`XMP:${name}`])) ?? fixed(quickTimeLocationIn(tags['QuickTime:GPSCoordinates']));
  if (location || Object.keys(result).length) result.location = location;
  return result;
}

/** EXIF 'YYYY:MM:DD HH:MM:SS' as 'YYYY-MM-DDTHH:MM:SS[.mmm]', undefined when the camera clock was not set. */
function cameraClock(dateTime: string | undefined, subSec: string | undefined) {
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)/.exec(dateTime || '');
  if (!m) return undefined;
  const ms = /^\d+$/.test(subSec || '') ? `.${subSec!.padEnd(3, '0').slice(0, 3)}` : '';
  const text = `${m[1]}-${m[2]}-${m[3]}T${m[4]}${ms}`;
  return m[1] === '0000' || Number.isNaN(wallClockToTime(text)) ? undefined : text;
}

export { createMetaReader, toMeta, assertShifted, assertLocated };
