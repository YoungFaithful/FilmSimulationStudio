/**
 * Where a photo was taken: reading what people type or paste, and the photographer's own decision about a photo. Pure, and
 * loaded by the main process and the page, like look.mts. Nothing in here asks a network service, links included.
 */

export interface Location {
  /** Degrees, north is positive. */
  latitude: number;
  /** Degrees, east is positive. */
  longitude: number;
  /** Metres above sea level, only when known. */
  altitude?: number;
}
/** What the photographer decided: another location, or none. No edit means what the camera wrote. */
export type LocationEdit = (Location & { removed?: never }) | { removed: true };

/** Six decimals are about 10 cm. */
const DECIMALS = 6;
const round = (value: number, decimals: number) => Number(value.toFixed(decimals)) || 0; // no -0
const isWithin = (value: unknown, limit: number): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit;

/** A checked and rounded copy with the known fields only, or null. */
export function cleanLocation(value: unknown): Location | null {
  if (typeof value !== 'object' || value === null) return null;
  const { latitude, longitude, altitude } = value as Partial<Location>;
  if (!isWithin(latitude, 90) || !isWithin(longitude, 180)) return null;
  return { latitude: round(latitude, DECIMALS), longitude: round(longitude, DECIMALS), ...(isWithin(altitude, 100_000) && { altitude: round(altitude, 1) }) };
}

/** The same for an edit. */
export const cleanEdit = (value: unknown): LocationEdit | null =>
  ((value as LocationEdit | null)?.removed === true ? { removed: true } : cleanLocation(value));

/** Where the photo is, after the edit. @param original undefined while unknown */
export function locationAfter<Original extends Location | null | undefined>(original: Original, edit: LocationEdit | null | undefined): Location | null | Original {
  if (!edit) return original;
  return edit.removed ? null : edit;
}

/** An edit as text, to compare and to remember what was written into a copy. '' is no edit, 'none' a removed location. */
export function editKey(edit: LocationEdit | null | undefined) {
  if (!edit) return '';
  return edit.removed ? 'none' : [edit.latitude.toFixed(DECIMALS), edit.longitude.toFixed(DECIMALS), ...(edit.altitude === undefined ? [] : [edit.altitude])].join(',');
}

/** Whether two edits (as editKey()) lead to the same location in a copy. @param original undefined while unknown */
export function isSameResult(a: string, b: string, original: Location | null | undefined) {
  const result = (key: string) => key || (original === undefined ? '' : editKey(original ?? { removed: true }));
  return result(a) === result(b);
}

// ---- Reading ------------------------------------------------------------------------------------------------------

/** `shortLink`: only the server of the map service knows what it stands for, and that is not asked. */
export type ParseProblem = 'empty' | 'format' | 'range' | 'link' | 'shortLink' | /** To something else than the known map services. */ 'otherLink' | /** "52,5": one number or two? */ 'comma';
export type Parsed = { location: Location; problem?: never } | { problem: ParseProblem; location?: never };

/** Node.js and browsers both have it; the types of neither are available here. */
declare const URL: new (url: string) => { hostname: string; pathname: string; hash: string; searchParams: { get(name: string): string | null; has(name: string): boolean } };
const MAX_TEXT = 4096;
const SHORT_LINK = /^(?:https?:\/\/)?(?:maps\.app\.goo\.gl|goo\.gl|g\.co|maps\.apple(?:\/|$))/i;

/** The map services whose links are read. Google has one address per country. */
const MAP_HOST = /^(?:(?:www\.|maps\.)?google\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})|maps\.apple\.com|(?:www\.)?(?:openstreetmap|osm)\.org)$/;

/** Coordinates as decimals or degrees, minutes and seconds, or a link from Google Maps, Apple Maps or OpenStreetMap. */
export function parseLocation(input: string): Parsed {
  const text = input.trim();
  if (!text) return { problem: 'empty' };
  if (text.length > MAX_TEXT) return { problem: 'format' };
  if (SHORT_LINK.test(text)) return { problem: 'shortLink' };
  if (/^geo:/i.test(text)) return parseGeo(text);
  if (/^(?:https?:\/\/|(?:www\.)?google\.[a-z.]+\/|maps\.|(?:www\.)?(?:openstreetmap|osm)\.org)/i.test(text)) return parseLink(/^https?:/i.test(text) ? text : `https://${text}`);
  if (/^[^\d\p{L}]*\d+,\d+[^\d\p{L}]*$/u.test(text)) return { problem: 'comma' };
  return parseCoordinates(text);
}

/** geo:52.5163,13.3777 with an optional height and other parameters, which do not count. */
function parseGeo(text: string): Parsed {
  const [, latitude, longitude] = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:[,;?].*)?$/i.exec(text) ?? [];
  return checked(Number(latitude), Number(longitude));
}

function parseLink(text: string): Parsed {
  let url: InstanceType<typeof URL>;
  let path: string;
  try {
    url = new URL(text);
    path = decodeURIComponent(url.pathname);
  } catch {
    return { problem: 'link' };
  }
  if (!MAP_HOST.test(url.hostname)) return { problem: 'otherLink' };
  const pair = String.raw`(-?\d+(?:\.\d+)?)`;
  const query = url.searchParams;
  const parameter = (name: string) => new RegExp(`^(?:loc:)?${pair},\\s*${pair}$`).exec(query.get(name)?.trim() ?? '');
  // The marked place comes before the middle of the map.
  const found = new RegExp(`!3d${pair}!4d${pair}`).exec(path)
    ?? (query.has('mlat') ? [, query.get('mlat')!, query.get('mlon') ?? ''] : null)
    ?? ['coordinate', 'q', 'query', 'daddr', 'destination', 'll', 'sll', 'center'].map(parameter).find(Boolean)
    ?? new RegExp(`/(?:search|place|dir/)/?${pair},[+ ]*${pair}(?:/|$)`).exec(path)
    ?? new RegExp(`/@${pair},${pair}`).exec(path)
    ?? new RegExp(`^#map=[\\d.]+/${pair}/${pair}`).exec(url.hash);
  return found ? checked(found[1] ? Number(found[1]) : NaN, found[2] ? Number(found[2]) : NaN) : { problem: 'link' };
}

/** NaN is no number, anything else can still be out of range. */
function checked(latitude: number, longitude: number): Parsed {
  if (Number.isNaN(latitude) || Number.isNaN(longitude)) return { problem: 'format' };
  const location = cleanLocation({ latitude, longitude });
  return location ? { location } : { problem: 'range' };
}

/** "O" is the German "Ost". */
const HEMISPHERES: Record<string, { axis: 'latitude' | 'longitude'; sign: 1 | -1 }> = {
  N: { axis: 'latitude', sign: 1 }, S: { axis: 'latitude', sign: -1 }, E: { axis: 'longitude', sign: 1 }, O: { axis: 'longitude', sign: 1 }, W: { axis: 'longitude', sign: -1 },
};
interface Angle { value: number; hemisphere?: string | undefined }

function parseCoordinates(input: string): Parsed {
  const text = input.toUpperCase().replace(/[−–]/g, '-').replace(/\b(NORTH|SOUTH|EAST|WEST|NORD|SÜD|OST)\b/g, (word) => word[0]!)
    .replace(/[º˚]/g, '°').replace(/''|[″“”„]/g, '"').replace(/[′’‘`´]/g, "'").replace(/^[([]|[)\]]$/g, '').trim();
  if (!/^[-+\d.,;:°'"\sNSEWO/]+$/.test(text)) return { problem: 'format' };
  for (const [first, second] of halves(text)) {
    const a = parseAngle(first);
    const b = parseAngle(second);
    if (!a || !b) continue;
    if (a === 'range' || b === 'range') return { problem: 'range' };
    const [one, two] = [a.hemisphere, b.hemisphere].map((letter) => (letter ? HEMISPHERES[letter] : undefined));
    if (Boolean(one) !== Boolean(two) || (one && one.axis === two!.axis)) return { problem: 'format' };
    const [latitude, longitude] = one?.axis === 'longitude' ? [b.value, a.value] : [a.value, b.value];
    return checked(latitude, longitude);
  }
  return { problem: 'format' };
}

/** Every sensible way to cut the text into two angles, the clearest one first. */
function halves(text: string): [string, string][] {
  const cuts: [string, string][] = [];
  const cut = (at: number, length: number) => cuts.push([text.slice(0, at), text.slice(at + length)]);
  const after = /^[^NSEWO]*\d[^NSEWO]*[NSEWO]/.exec(text); // 52° 30' N | 13° 22' E
  if (after) cut(after[0].length, 0);
  const before = /^[NSEWO][^NSEWO]+(?=[NSEWO])/.exec(text); // N 52° 30' | E 13° 22'
  if (before) cut(before[0].length, 0);
  for (const separator of [/\s*[;/]\s*/g, /,\s+/g, /\s+/g, /,/g]) {
    const found = [...text.matchAll(separator)];
    // "52 30 58 13 22 39" is cut in the middle, "52,5 13,4" at the only blank.
    if (found.length % 2) cut(found[(found.length - 1) / 2]!.index, found[(found.length - 1) / 2]![0].length);
  }
  return cuts;
}

/** One angle, "range" when minutes or seconds are impossible, null when it is none. Commas can be decimal points. */
function parseAngle(input: string): Angle | 'range' | null {
  const text = input.replace(/^[\s,]+|[\s,]+$/g, '');
  const match = /^([NSEWO])?\s*([-+])?\s*(\d+(?:[.,]\d+)?)\s*(?:[°:\s]\s*(?:(\d+(?:[.,]\d+)?)\s*(?:[':\s]\s*(?:(\d+(?:[.,]\d+)?)\s*"?)?)?)?)?\s*([NSEWO])?$/.exec(text);
  if (!match) return null;
  const [, before, sign, ...rest] = match;
  const after = rest.pop();
  const hemisphere = before ?? after;
  if ((before && after) || (hemisphere && sign === '-')) return null; // says it twice
  const parts = rest.filter((part) => part !== undefined).map((part) => part.replace(',', '.'));
  if (parts.slice(0, -1).some((part) => part.includes('.'))) return null; // only the last part can have decimals
  const [degrees = 0, minutes = 0, seconds = 0] = parts.map(Number);
  if (minutes >= 60 || seconds >= 60) return 'range';
  const isNegative = sign === '-' || (hemisphere && HEMISPHERES[hemisphere]!.sign < 0);
  return { value: (degrees + minutes / 60 + seconds / 3600) * (isNegative ? -1 : 1), hemisphere };
}

// ---- Showing ------------------------------------------------------------------------------------------------------

/** "52.51630° N, 13.37770° E", or in German "52,51630° N, 13,37770° O". parseLocation() understands both. */
export function formatLocation({ latitude, longitude }: Location, isGerman = false) {
  const angle = (value: number, [positive, negative]: string) => `${isGerman ? Math.abs(value).toFixed(5).replace('.', ',') : Math.abs(value).toFixed(5)}° ${value < 0 ? negative : positive}`;
  return `${angle(latitude, 'NS')}, ${angle(longitude, isGerman ? 'OW' : 'EW')}`;
}

// ---- Map ----------------------------------------------------------------------------------------------------------

/** A piece of a map: its middle, and how many steps it is enlarged. At zoom 0 the whole world is 256 points wide. */
export interface MapView { latitude: number; longitude: number; zoom: number }
export const MIN_ZOOM = 2;
export const MAX_ZOOM = 19;
/** Where square maps of the world end. */
const MAX_LATITUDE = 85.0511;
const RAD = Math.PI / 180;
const TILE = 256;
const worldSize = (zoom: number) => TILE * 2 ** zoom;

/** Points from the north-west corner of the world. */
function project({ latitude, longitude }: Location, zoom: number) {
  const sin = Math.sin(Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude)) * RAD);
  return { x: ((longitude + 180) / 360) * worldSize(zoom), y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * worldSize(zoom) };
}

/** What lies `x` points to the right of and `y` points below the middle of the map. */
export function locationAt(view: MapView, x: number, y: number): Location {
  const middle = project(view, view.zoom);
  const size = worldSize(view.zoom);
  const turns = (middle.x + x) / size;
  const longitude = (turns - Math.floor(turns)) * 360 - 180;
  const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * (middle.y + y)) / size))) / RAD;
  return cleanLocation({ latitude: Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude)), longitude })!;
}

/** Where a location is, in points from the middle of the map; the shorter way around the world. */
export function pointOf(view: MapView, location: Location) {
  const [middle, point] = [project(view, view.zoom), project(location, view.zoom)];
  const size = worldSize(view.zoom);
  const x = point.x - middle.x;
  return { x: x - Math.round(x / size) * size, y: point.y - middle.y };
}

/** One square of the map: which one from the west and from the north, at a zoom. */
export interface MapTile { zoom: number; x: number; y: number }

/** The squares a map of this size shows, from the middle outwards, and no others: the server is not there for a stock of maps. */
export function tilesOf(view: MapView, width: number, height: number): MapTile[] {
  const middle = project(view, view.zoom);
  const count = 2 ** view.zoom;
  const range = (from: number, length: number) => Array.from({ length: Math.ceil((from + length) / TILE) - Math.floor(from / TILE) }, (_, i) => Math.floor(from / TILE) + i);
  const distance = (x: number, y: number) => Math.hypot((x + 0.5) * TILE - middle.x, (y + 0.5) * TILE - middle.y);
  return range(middle.y - height / 2, height).filter((y) => y >= 0 && y < count)
    .flatMap((y) => range(middle.x - width / 2, width).map((x) => ({ x, y })))
    .sort((a, b) => distance(a.x, a.y) - distance(b.x, b.y))
    .map(({ x, y }) => ({ zoom: view.zoom, x: ((x % count) + count) % count, y }));
}

/** Where a square is drawn: its corner in points from the middle of the map, in whole points so that no gaps show, and its size. */
export function tileBox(view: MapView, tile: MapTile) {
  const middle = project(view, view.zoom);
  const world = worldSize(view.zoom);
  const size = world / 2 ** tile.zoom;
  const x = (tile.x + 0.5) * size - middle.x;
  const [left, top] = [x - Math.round(x / world) * world - size / 2, tile.y * size - middle.y];
  return { left: Math.round(left), top: Math.round(top), width: Math.round(left + size) - Math.round(left), height: Math.round(top + size) - Math.round(top) };
}

export function cleanTile(value: unknown): MapTile | null {
  const { zoom, x, y } = Object(value) as Record<string, unknown>;
  const isUpTo = (number: unknown, from: number, to: number): number is number => Number.isInteger(number) && (number as number) >= from && (number as number) <= to;
  return isUpTo(zoom, MIN_ZOOM, MAX_ZOOM) && isUpTo(x, 0, 2 ** zoom - 1) && isUpTo(y, 0, 2 ** zoom - 1) ? { zoom, x, y } : null;
}
