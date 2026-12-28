/**
 * What is asked of OpenStreetMap and how its answers are read. Pure: the one place that uses the network is src/main/maps.ts.
 * Policies: https://operations.osmfoundation.org/policies/tiles/ and https://operations.osmfoundation.org/policies/nominatim/
 */
import { cleanLocation, type Location, type MapTile } from './location.mjs';
import type { FoundPlace, MapHosts } from '../shared/types.js';

export interface MapService { url: string; /** Switched off by the project otherwise: nothing is sent. */ enabled: boolean }
/** Where maps and places come from. */
export interface MapServices {
  /** The address has {z}, {x} and {y}. */
  tiles: MapService & { attribution: string };
  search: MapService;
  /** Names of places. */
  reverse: MapService;
  /** From the project, for people who use a service that is switched off. */
  message?: { en: string; de: string } | undefined;
}
/** What the app was built with, and the only place in the code that names servers. The settings file of the project can choose among these and no others. */
const TILE_SERVERS = ['tile', 'a.tile', 'b.tile', 'c.tile'].map((name) => `https://${name}.openstreetmap.org/{z}/{x}/{y}.png`);
const PLACE_SERVERS = ['https://nominatim.openstreetmap.org'];
export const MAP_SERVICES: MapServices = {
  tiles: { url: TILE_SERVERS[0]!, attribution: '© OpenStreetMap contributors', enabled: true },
  search: { url: `${PLACE_SERVERS[0]!}/search`, enabled: true },
  reverse: { url: `${PLACE_SERVERS[0]!}/reverse`, enabled: true },
};
export const COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
/** The settings file of the project: map-services.json at the root of the repository. */
export const REMOTE_SERVICES_URL = 'https://raw.githubusercontent.com/YoungFaithful/FilmSimulationStudio/main/map-services.json';
const REMOTE_VERSION = 1;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const hasOnly = (value: Record<string, unknown>, names: string[]) => Object.keys(value).every((name) => names.includes(name));
const isPlainText = (value: unknown, length: number): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= length && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value);

/**
 * Reads the settings file of the project. It is only believed as a whole: anything unknown or wrong in it and it counts as none.
 * Addresses are compared as text with the servers above, so there is no way to write one that leads elsewhere.
 */
export function readRemoteServices(json: string | undefined): MapServices | null {
  const file = parsed(json ?? '');
  if (!isObject(file) || !hasOnly(file, ['version', 'tiles', 'search', 'reverse', 'message']) || file.version !== REMOTE_VERSION) return null;
  const service = (value: unknown, addresses: string[], more: string[] = []): value is MapService & Record<string, unknown> =>
    isObject(value) && hasOnly(value, ['url', 'enabled', ...more]) && addresses.includes(value.url as string) && typeof value.enabled === 'boolean';
  const { tiles, search, reverse, message } = file;
  if (!service(tiles, TILE_SERVERS, ['attribution']) || !isPlainText(tiles.attribution, 100) || !tiles.attribution.includes('OpenStreetMap')) return null;
  if (!service(search, PLACE_SERVERS.map((server) => `${server}/search`)) || !service(reverse, PLACE_SERVERS.map((server) => `${server}/reverse`))) return null;
  if (message !== undefined && !(isObject(message) && hasOnly(message, ['en', 'de']) && isPlainText(message.en, 300) && isPlainText(message.de, 300))) return null;
  return file as unknown as MapServices;
}

/** Servers the user chose. */
export interface OwnServices { tiles?: string; /** Base address of a Nominatim server. */ places?: string }

/**
 * Whoever runs servers of their own can name them in `map-services.json` in the user-data folder. Anything that is not a sensible https
 * address is ignored, also one with a name and password.
 */
export function readOwnServices(json: string | null): OwnServices {
  const file = Object(parsed(json ?? '')) as Record<string, unknown>;
  const isAddress = (value: unknown): value is string => {
    if (typeof value !== 'string' || !URL.canParse(value)) return false;
    const { protocol, username, password, host } = new URL(value);
    return protocol === 'https:' && !username && !password && !/[{}%]/.test(host);
  };
  return {
    ...(isAddress(file.tiles) && ['{z}', '{x}', '{y}'].every((part) => (file.tiles as string).includes(part)) && { tiles: file.tiles }),
    ...(isAddress(file.places) && !/[?#]/.test(file.places) && { places: file.places.replace(/\/+$/, '') }),
  };
}

/** Own servers count more than what the project says, which counts more than what the app was built with. */
export function servicesOf(own: OwnServices, remote: MapServices | null): MapServices {
  const { tiles, search, reverse, message } = remote ?? MAP_SERVICES;
  return {
    tiles: own.tiles ? { ...MAP_SERVICES.tiles, url: own.tiles } : tiles,
    search: own.places ? { url: `${own.places}/search`, enabled: true } : search,
    reverse: own.places ? { url: `${own.places}/reverse`, enabled: true } : reverse,
    message,
  };
}

const hostOf = (address: string | undefined) => (address ? new URL(address).host : null);
/** To say by name who gets something; null: OpenStreetMap. */
export const ownHosts = ({ tiles, places }: OwnServices): MapHosts => ({ tiles: hostOf(tiles), places: hostOf(places) });

/** Both policies want to know which app is asking. No personal contact. */
export const userAgent = (version: string) => `FilmSimulationStudio/${version} (+https://github.com/YoungFaithful/FilmSimulationStudio)`;

export const tileUrl = ({ tiles }: MapServices, { zoom, x, y }: MapTile) => tiles.url.replace('{z}', String(zoom)).replace('{x}', String(x)).replace('{y}', String(y));

const MAX_PLACES = 6;
export const searchUrl = ({ search }: MapServices, text: string, language: string) =>
  `${search.url}?${new URLSearchParams({ q: text, format: 'jsonv2', limit: String(MAX_PLACES), 'accept-language': language })}`;

/** About 100 m: enough for the district, and it does not tell the server the exact spot. */
const NAME_DECIMALS = 3;
const NAME_ZOOM = '14'; // Nominatim's level for districts and villages
export const nameUrl = ({ reverse }: MapServices, { latitude, longitude }: Location, language: string) =>
  `${reverse.url}?${new URLSearchParams({ lat: latitude.toFixed(NAME_DECIMALS), lon: longitude.toFixed(NAME_DECIMALS), zoom: NAME_ZOOM, format: 'jsonv2', 'accept-language': language })}`;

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
