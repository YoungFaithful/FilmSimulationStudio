/**
 * What is asked of OpenStreetMap and how its answers are read. Pure: the one place that uses the network is src/main/maps.ts.
 * Policies: https://operations.osmfoundation.org/policies/tiles/ and https://operations.osmfoundation.org/policies/nominatim/
 */
import { cleanLocation, type Location, type MapTile } from './location.mjs';
import type { FoundPlace } from '../shared/types.js';

/** Where maps and places come from. The only place in the code that names them. */
export interface MapServices {
  /** With {z}, {x} and {y}. */
  tiles: string;
  /** Base address of a Nominatim server. */
  places: string;
}
export const MAP_SERVICES: MapServices = { tiles: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', places: 'https://nominatim.openstreetmap.org' };
export const COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';

/**
 * Nominatim asks that an app can change to another server without an update: `map-services.json` in the user-data folder can name
 * others. Anything that is not a sensible https address is ignored.
 */
export function readServices(json: string | null): MapServices {
  let own: Partial<Record<keyof MapServices, unknown>> = {};
  try {
    own = Object(JSON.parse(json ?? '{}')) as typeof own;
  } catch { /* the usual ones */ }
  const isHttps = (value: unknown): value is string => typeof value === 'string' && URL.canParse(value) && new URL(value).protocol === 'https:';
  return {
    tiles: isHttps(own.tiles) && ['{z}', '{x}', '{y}'].every((part) => (own.tiles as string).includes(part)) ? own.tiles : MAP_SERVICES.tiles,
    places: isHttps(own.places) ? own.places.replace(/\/+$/, '') : MAP_SERVICES.places,
  };
}

/** Both policies want to know which app is asking. No personal contact. */
export const userAgent = (version: string) => `FilmSimulationStudio/${version} (+https://github.com/YoungFaithful/FilmSimulationStudio)`;

export const tileUrl = ({ tiles }: MapServices, { zoom, x, y }: MapTile) => tiles.replace('{z}', String(zoom)).replace('{x}', String(x)).replace('{y}', String(y));

const MAX_PLACES = 6;
export const searchUrl = ({ places }: MapServices, text: string, language: string) =>
  `${places}/search?${new URLSearchParams({ q: text, format: 'jsonv2', limit: String(MAX_PLACES), 'accept-language': language })}`;

/** About 100 m: enough for the district, and it does not tell the server the exact spot. */
const NAME_DECIMALS = 3;
const NAME_ZOOM = '14'; // Nominatim's level for districts and villages
export const nameUrl = ({ places }: MapServices, { latitude, longitude }: Location, language: string) =>
  `${places}/reverse?${new URLSearchParams({ lat: latitude.toFixed(NAME_DECIMALS), lon: longitude.toFixed(NAME_DECIMALS), zoom: NAME_ZOOM, format: 'jsonv2', 'accept-language': language })}`;

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** @returns null when this is no answer of Nominatim */
export function parsePlaces(body: string): FoundPlace[] | null {
  const answer = parsed(body);
  if (!Array.isArray(answer)) return null;
  return answer.slice(0, MAX_PLACES).flatMap((entry) => {
    const { lat, lon, name, display_name: full } = Object(entry) as Record<string, unknown>;
    const location = text(lat) && text(lon) ? cleanLocation({ latitude: Number(lat), longitude: Number(lon) }) : null;
    const parts = text(full).split(', ');
    const title = text(name) || parts[0]!;
    return location && title ? [{ name: title, detail: (parts[0] === title ? parts.slice(1) : parts).join(', '), location }] : [];
  });
}

const NAME_PARTS = [['neighbourhood', 'suburb', 'quarter', 'city_district', 'hamlet'], ['city', 'town', 'village', 'municipality', 'county', 'state'], ['country']];
/** From the smallest to the largest part; empty where there is nothing, as at sea. @returns null when this is no answer of Nominatim */
export function parseName(body: string): string[] | null {
  const answer = parsed(body);
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return null;
  const { address, error } = answer as { address?: unknown; error?: unknown };
  if (!address) return error ? [] : null;
  const known = Object(address) as Record<string, unknown>;
  return [...new Set(NAME_PARTS.map((kinds) => kinds.map((kind) => text(known[kind])).find(Boolean) ?? '').filter(Boolean))];
}

const DAY_MS = 24 * 60 * 60_000;
/** When a tile has to be asked about again: as the server says, or after the 7 days the policy names. */
export function expiryOf(headers: Pick<Headers, 'get'>, now: number) {
  const control = headers.get('cache-control') ?? '';
  if (/\bno-(?:cache|store)\b/i.test(control)) return now;
  const maxAge = /\bmax-age=(\d+)/i.exec(control)?.[1];
  if (maxAge !== undefined) return now + Math.max(0, Number(maxAge) - (Number(headers.get('age')) || 0)) * 1000;
  const expires = Date.parse(headers.get('expires') ?? '');
  return Number.isNaN(expires) ? now + 7 * DAY_MS : expires;
}
