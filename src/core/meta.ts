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

// Everything that says where a photo was taken, in every kind of file. The one list for reading, removing and checking, so that
// nothing the app or anybody else can see is left out in one of them. Wildcards: in all groups. Nothing here belongs to the time zone.
const PLACE_NAMES = [
  'XMP-iptcExt:LocationCreated', 'XMP-iptcExt:LocationShown', 'XMP:Location', 'XMP-iptcCore:CountryCode',
  'XMP-photoshop:City', 'XMP-photoshop:State', 'XMP-photoshop:Country', 'IPTC:Sub-location', 'IPTC:City', 'IPTC:Province-State',
  'IPTC:Country-PrimaryLocationCode', 'IPTC:Country-PrimaryLocationName', 'IPTC:ContentLocationCode', 'IPTC:ContentLocationName',
  'UserData:LocationInformation', ...['Name', 'Body', 'Note', 'Role', 'Date', 'AccuracyHorizontal'].map((name) => `Keys:Location${name}`),
];
const PLACE_TAGS = ['GPS:all', 'GPS*', ...PLACE_NAMES];
/** What ExifTool computes from these is no tag of the file. (Its option -e would also keep it from looking into embedded pictures.) */
const NOT_COMPUTED = '--Composite:all';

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
  ...PLACE_TAGS,
];
// -n: raw numbers; -G0: group prefixes in the result; -fast: do not search the end of the file.
const READ_ARGS = ['-n', '-G0', '-fast', ...TAGS.map((t) => `-${t}`), NOT_COMPUTED];

// ExifTool changes only those that exist in the file; it does not add any.
const DATE_TAGS = [
  ...['EXIF', 'XMP'].flatMap((g) => ['DateTimeOriginal', 'CreateDate', 'ModifyDate'].map((t) => `${g}:${t}`)),
  ...['', 'Track', 'Media'].flatMap((p) => [`QuickTime:${p}CreateDate`, `QuickTime:${p}ModifyDate`]),
];
// -a -G1: every track of a video separately. ImageDataHash covers picture, sound and film data without metadata.
const CHECK_ARGS = ['-n', '-a', '-G1', '-api', 'LargeFileSupport=1', '-ImageDataHash', ...DATE_TAGS.map((t) => `-${t}`)];

// -a -G1:4: every tag, also when several blocks have it. -ee: also in pictures inside the picture. Not for videos, which would be read completely.
const placeArgs = (isVideo: boolean) => ['-n', '-a', '-G1:4', ...(isVideo ? ['-api', 'LargeFileSupport=1'] : ['-ee']), ...PLACE_TAGS.map((t) => `-${t}`), NOT_COMPUTED];
/** Written by ExifTool itself, says nothing about a place. */
const NO_PLACE = /^(SourceFile|errors|warnings)$|:(GPSVersionID|Warning|ExifToolVersion)$/;
const MAX_DEVIATION = 0.000_002; // degrees, about 20 cm: EXIF stores fractions
const MAX_HEIGHT_DEVIATION = 0.06; // metres: the app knows one decimal
/** What stays in a picture that gets another location: when the fix was taken and where the camera pointed. */
const KEPT_GPS = /^GPS(VersionID|DateStamp|TimeStamp|DateTime|ImgDirection|ImgDirectionRef)$/;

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
   * wanted location is the only one that can be read from the file (or none can), all dates and the picture data are the same.
   * Rejects otherwise; the file is then unusable. An old altitude and the names of city and country go with the old location.
   * A video with data recorded along the way cannot be freed of its location: 'locationInVideo'.
   * In pictures the time of the GPS fix stays unless the location is removed. A file that says the right thing already is left as it is.
   */
  async function writeLocation(file: string, edit: LocationEdit) {
    const location = edit.removed ? null : cleanLocation(edit);
    if (!location && !edit.removed) throw new TypeError('Not a location');
    const isVideo = isVideoType(await typeOf(getWriter(), file));
    const readPlace = () => getWriter().readRaw(file, { readArgs: placeArgs(isVideo) }) as Promise<RawTags>;
    const old = await readPlace();
    if (!location && isVideo && (await hasTimedData(getWriter(), file))) throw new Error('locationInVideo');
    if (saysOnly(old, location)) return;
    const before = await readDates(file);
    const writeArgs = location && !isVideo ? [...clearArgs(old), ...pictureArgs(location)] : [...PLACE_TAGS.map((t) => `-${t}=`), ...(location ? videoArgs(location) : [])];
    await getWriter().write(file, {}, { writeArgs: ['-overwrite_original', '-api', 'LargeFileSupport=1', ...writeArgs] });
    assertLocated(await readPlace(), location, before, await readDates(file));
  }

  /** Whether `file` says the place of this edit and no other. False when it cannot be read. */
  async function saysLocation(file: string, edit: LocationEdit) {
    const type = await typeOf(exiftool, file);
    const isVideo = isVideoType(type);
    if (!isVideo && !PICTURE_TYPES.has(type)) return false;
    const tags = await exiftool.readRaw(file, { readArgs: placeArgs(isVideo) }) as RawTags;
    return saysOnly(tags, edit.removed ? null : edit) && !(edit.removed && isVideo && (await hasTimedData(exiftool, file)));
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

  return { read, readMany, shiftDates, writeLocation, saysLocation, close: () => Promise.all([exiftool.end(), writer?.end()]) };
}

/** @returns undefined for a file ExifTool does not know */
const typeOf = async (tool: ExifTool, file: string) => (await tool.readRaw(file, { readArgs: ['-FileType'] }) as RawTags)['FileType'];
const isVideoType = (type: unknown) => type === 'MOV' || type === 'MP4';
const PICTURE_TYPES = new Set<unknown>(['JPEG', 'HEIC', 'HEIF', 'RAF']); // ExifTool takes any other text for a TXT

/**
 * Whether a video has data recorded along the way, often a GPS track. ExifTool can neither remove that nor show it without reading the
 * whole file, but it says so in a warning, which it keeps to itself when minor errors are ignored.
 */
async function hasTimedData(tool: ExifTool, file: string) {
  const tags = await tool.readRaw(file, { readArgs: ['-a', '-G1', '-api', 'LargeFileSupport=1', '-Warning'], ignoreMinorErrors: false });
  return JSON.stringify(tags).includes('ExtractEmbedded');
}

/** Throws unless every date moved by exactly `minutes` and the picture data is the same. */
function assertShifted(before: FileDates, after: FileDates, minutes: number) {
  const isShifted = ([tag, time]: [string, number]) => after.dates.get(tag) === time + minutes * 60_000;
  if (after.dates.size !== before.dates.size || ![...before.dates].every(isShifted)) {
    throw new Error('The capture time could not be corrected');
  }
  if (!before.hash || after.hash !== before.hash) throw new Error('Correcting the capture time damaged the picture data');
}

/** The parts of "XMP-exif:Copy1:GPSLatitude". */
const groupOf = (tag: string) => tag.slice(0, tag.indexOf(':'));
const nameOf = (tag: string) => tag.slice(tag.lastIndexOf(':') + 1);

/** Before another location is written into a picture: everything about the old one. */
const clearArgs = (old: RawTags) => [
  ...PLACE_NAMES, ...new Set(Object.keys(old).map(nameOf).filter((name) => name.startsWith('GPS') && !KEPT_GPS.test(name))), // in all groups
].map((t) => `-${t}=`);

/** EXIF for everybody, and XMP because programs that know both may prefer it. */
function pictureArgs({ latitude, longitude, altitude }: Location) {
  const height = altitude === undefined ? [] : ['GPS', 'XMP-exif'].flatMap((g) => [`-${g}:GPSAltitude#=${Math.abs(altitude)}`, `-${g}:GPSAltitudeRef#=${altitude < 0 ? 1 : 0}`]);
  return [
    `-GPS:GPSLatitude#=${Math.abs(latitude).toFixed(6)}`, `-GPS:GPSLatitudeRef#=${latitude < 0 ? 'S' : 'N'}`,
    `-GPS:GPSLongitude#=${Math.abs(longitude).toFixed(6)}`, `-GPS:GPSLongitudeRef#=${longitude < 0 ? 'W' : 'E'}`,
    `-XMP-exif:GPSLatitude#=${latitude.toFixed(6)}`, `-XMP-exif:GPSLongitude#=${longitude.toFixed(6)}`, ...height,
  ];
}
const videoArgs = ({ latitude, longitude, altitude }: Location) =>
  [`-Keys:GPSCoordinates=${[latitude.toFixed(6), longitude.toFixed(6), ...(altitude === undefined ? [] : [altitude])].join(', ')}`];

/**
 * Whether `tags` tell this place and no other. Looks at each value by itself: with several blocks in a file it is not certain
 * which ones belong together. @param location null: none at all
 */
function saysOnly(tags: RawTags, location: Location | null) {
  const places = Object.entries(tags).filter(([tag]) => !NO_PLACE.test(tag));
  if (!location) return !places.length;
  const { latitude, longitude, altitude } = location;
  const isNear = (value: unknown, wanted: number, deviation = MAX_DEVIATION) => typeof value === 'number' && Math.abs(value - wanted) <= deviation;
  const isRight = ([tag, value]: [string, unknown]) => {
    const isSigned = groupOf(tag).startsWith('XMP'); // EXIF has the sign in a tag of its own
    const name = nameOf(tag);
    switch (name) {
      case 'GPSLatitude': return isNear(value, isSigned ? latitude : Math.abs(latitude));
      case 'GPSLongitude': return isNear(value, isSigned ? longitude : Math.abs(longitude));
      case 'GPSLatitudeRef': return String(value).toUpperCase().startsWith(latitude < 0 ? 'S' : 'N');
      case 'GPSLongitudeRef': return String(value).toUpperCase().startsWith(longitude < 0 ? 'W' : 'E');
      case 'GPSAltitude': return altitude !== undefined && isNear(value, Math.abs(altitude), MAX_HEIGHT_DEVIATION);
      case 'GPSAltitudeRef': return altitude !== undefined && Number(value) === (altitude < 0 ? 1 : 0);
      case 'GPSCoordinates': {
        const found = quickTimeLocationIn(value);
        return Boolean(found) && isNear(found!.latitude, latitude) && isNear(found!.longitude, longitude)
          && (altitude === undefined ? found!.altitude === undefined : isNear(found!.altitude, altitude, MAX_HEIGHT_DEVIATION));
      }
      case 'GPSStatus': return String(value).toUpperCase().startsWith('A'); // "void" would tell others to ignore it
      default: return name.startsWith('GPS') && !/^GPS(Dest|AreaInformation)/.test(name); // speed, satellites and the like, but no other place
    }
  };
  const count = (name: string, isSigned?: boolean) => places.filter(([tag]) => nameOf(tag) === name && (isSigned === undefined || groupOf(tag).startsWith('XMP') === isSigned)).length;
  const isComplete = (axis: 'Latitude' | 'Longitude') => count(`GPS${axis}`) > 0 && count(`GPS${axis}`, false) === count(`GPS${axis}Ref`, false);
  return places.every(isRight) && (count('GPSCoordinates') > 0 || (isComplete('Latitude') && isComplete('Longitude')))
    && count('GPSLatitude') === count('GPSLongitude');
}

/** Throws unless `tags` say exactly what was wanted and nothing else changed. The messages never contain the location. @param location null: none */
function assertLocated(tags: RawTags, location: Location | null, before: FileDates, after: FileDates) {
  if (!saysOnly(tags, location)) throw new Error(`The location could not be ${location ? 'written' : 'removed'}`);
  if (after.dates.size !== before.dates.size || ![...before.dates].every(([tag, time]) => after.dates.get(tag) === time)) throw new Error('Writing the location changed the capture time');
  if (!before.hash || after.hash !== before.hash) throw new Error('Writing the location damaged the picture data');
}

type TagOf = (name: string) => unknown;
/** From a GPS block, or from XMP, where the numbers have a sign. */
function locationIn(tag: TagOf) {
  const signed = (name: string, negative: string) => {
    const value = tag(name);
    return typeof value === 'number' ? value * (String(tag(`${name}Ref`)).toUpperCase().startsWith(negative) ? -1 : 1) : undefined;
  };
  const altitude = tag('GPSAltitude');
  return cleanLocation({ latitude: signed('GPSLatitude', 'S'), longitude: signed('GPSLongitude', 'W'), altitude: typeof altitude === 'number' ? altitude * (Number(tag('GPSAltitudeRef')) === 1 ? -1 : 1) : undefined });
}
function quickTimeLocationIn(value: unknown) {
  const [latitude, longitude, altitude] = typeof value === 'string' ? value.split(/[ ,]+/).map(Number) : [];
  return cleanLocation({ latitude, longitude, altitude });
}
/** 0/0 is what devices write that have no fix. */
const fixed = (location: Location | null) => (location && (location.latitude || location.longitude) ? location : null);

/** The location the app shows: EXIF counts first, then XMP, then the tags of videos, then whatever else has one. */
function shownLocation(tags: RawTags) {
  const groups = [...new Set(['EXIF', 'XMP', 'QuickTime', ...Object.keys(tags).filter((tag) => /:GPS(Latitude|Coordinates)$/.test(tag)).map(groupOf)])];
  return groups.map((group) => fixed(locationIn((name) => tags[`${group}:${name}`])) ?? fixed(quickTimeLocationIn(tags[`${group}:GPSCoordinates`]))).find(Boolean) ?? null;
}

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
    place: [
      str('XMP:Location') ?? str('IPTC:Sub-location') ?? str('QuickTime:LocationName') ?? str('QuickTime:LocationInformation'),
      str('XMP:City') ?? str('IPTC:City') ?? str('XMP:State') ?? str('IPTC:Province-State'), str('XMP:Country') ?? str('IPTC:Country-PrimaryLocationName'),
    ].filter(Boolean).join(', ') || undefined,
  };
  const result = Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined)) as Meta;
  // Nothing at all means that the file could not be read, not that it has no location.
  const location = shownLocation(tags);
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
