import fs from 'node:fs/promises';
import path from 'node:path';
import type { Location, MapTile } from '../core/location.mjs';
import {
  expiryOf, MAP_SERVICES, nameUrl, ownHosts, parseName, parsePlaces, readOwnServices, REMOTE_SERVICES_URL, searchUrl, servicesOf, tileUrl, userAgent, type MapServices, type OwnServices,
} from '../core/osm.js';
import type { FoundPlace, MapAnswer, MapSlot, MapsProblem, Settings } from '../shared/types.js';
import { MapCache } from './map-cache.js';
import { RemoteServices } from './map-services.js';

interface Limits { bytes: number; ms: number }
const LIMITS: Limits = { bytes: 2_000_000, ms: 15_000 };
/** For the settings file of the project. The map waits for it, so not for long. */
const SETTINGS_LIMITS: Limits = { bytes: 64 * 1024, ms: 5000 };
/** The tile server is for people looking at a map: only a few requests at a time. */
const TILES_AT_ONCE = 2;
/** Nominatim allows one request per second at most, for search and names together. */
const PLACES_GAP_MS = 1100;
const PLACES_KEPT_MS = 30 * 24 * 60 * 60_000;
const PAUSE_MS = { throttled: 60_000, blocked: 10 * 60_000 };
const MAX_PAUSE_MS = 60 * 60_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
/** The search and the names come from the same server. */
type Service = 'tiles' | 'places' | 'settings';

export interface RequesterDeps {
  /** Whether the user agreed. Asked before every request. */
  isAllowed: () => boolean;
  fetch: Fetch;
  userAgent: string;
}
export class MapsError extends Error {
  constructor(readonly problem: MapsProblem, readonly pauseMs = 0, readonly text?: string) {
    super(problem); // never the address: it says where a photo was taken
  }
}

/**
 * The only function of the app that asks a network service about anything: nothing without the user's agreement, only https, no
 * cookies, no referrer, no redirects, and always with the name of the app.
 * @returns the answer with status 200 or 304
 */
export async function request(deps: RequesterDeps, url: string, signal: AbortSignal, headers: Record<string, string> = {}, limits = LIMITS): Promise<{ data: Buffer | null; headers: Headers }> {
  if (!deps.isAllowed()) throw new MapsError('off');
  if (!url.startsWith('https://')) throw new MapsError('failed');
  const timeout = AbortSignal.timeout(limits.ms);
  try {
    const response = await deps.fetch(url, {
      headers: { ...headers, 'User-Agent': deps.userAgent }, signal: AbortSignal.any([signal, timeout]), credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    });
    if (response.status === 304) return { data: null, headers: response.headers };
    if (response.status !== 200) {
      await response.body?.cancel();
      throw problemOf(response);
    }
    return { data: await readUpTo(response, limits.bytes), headers: response.headers };
  } catch (error) {
    if (error instanceof MapsError) throw error;
    throw new MapsError(signal.aborted ? 'cancelled' : timeout.aborted ? 'timeout' : 'network');
  }
}

/** Stops in the middle of an answer that is too large, whatever its headers say. */
async function readUpTo({ body }: Response, maxBytes: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
    size += part.value.length;
    if (size > maxBytes) {
      reader!.cancel().catch(() => {}); // the connection ends, nobody waits for it
      throw new MapsError('failed');
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks);
}

function problemOf({ status, headers }: Response) {
  const problem = status === 429 || status === 503 ? 'throttled' : status === 403 || status === 418 ? 'blocked' : null;
  if (!problem) return new MapsError('failed');
  const wanted = Number(headers.get('retry-after')) * 1000 || 0;
  return new MapsError(problem, Math.min(MAX_PAUSE_MS, Math.max(PAUSE_MS[problem], wanted)));
}

export interface MapsDeps extends RequesterDeps {
  folder: string;
  /** Instead of those of OpenStreetMap. */
  own?: OwnServices;
  /** Where the last good settings file of the project is kept. Not in `folder`: it says nothing about the user, and the limit of once a day goes on. */
  settingsFile: string;
  /** Whether the user also wants names for the locations of photos. */
  areNamesAllowed: () => boolean;
  /** For the names of places. */
  language: string;
  placesGapMs?: number;
  now?: () => number;
}

/**
 * Maps, place search and place names from OpenStreetMap, only after the user agreed. Answers are kept in a folder until the user
 * switches maps off. Nothing here writes a location or a search to a log, an error message or into a file name.
 */
class Maps {
  readonly #cache: MapCache;
  readonly #now: () => number;
  /** Aborted when the user no longer agrees and at the end. */
  #life = new AbortController();
  #paused: Partial<Record<Service, { until: number; problem: MapsProblem }>> = {};
  #loading = 0;
  #queue: (() => void)[] = [];
  /** The newest view of each map; what an older one still waits for is not asked any more. */
  #turns = new Map<MapSlot, number>();
  /** By the clock that nobody can set. */
  #nextPlaces = -Infinity;
  readonly #remote: RemoteServices;
  #questions = { search: 0, reverse: 0 };

  constructor(readonly deps: MapsDeps) {
    this.#cache = new MapCache(deps.folder);
    this.#now = deps.now ?? Date.now;
    this.#remote = new RemoteServices(deps.settingsFile, async () => {
      const { data } = await this.#request('settings', REMOTE_SERVICES_URL, { Accept: 'application/json, text/plain' }, SETTINGS_LIMITS);
      return data!.toString('utf8');
    }, this.#now);
  }

  get hosts() { return ownHosts(this.deps.own ?? {}); }

  /** Where to ask now. Throws when the project has switched this off. */
  async #servicesFor(kind: 'tiles' | 'search' | 'reverse'): Promise<MapServices> {
    const own = this.deps.own ?? {};
    const isOwn = kind === 'tiles' ? own.tiles : own.places; // the project has no say in the servers of others
    const services = servicesOf(own, isOwn ? null : await this.#remote.current());
    if (!services[kind].enabled) throw new MapsError(`${kind}Disabled`, 0, services.message?.[this.deps.language === 'de' ? 'de' : 'en']);
    return services;
  }

  prepare = () => (this.deps.isAllowed() ? this.#cache.tidy() : this.#cache.clear());

  /** One square of the map that is on the screen. @param turn another number for each view of the map in `slot` */
  tile(slot: MapSlot, turn: number, tile: MapTile): Promise<MapAnswer<{ token: string; credit?: string }>> {
    this.#turns.set(slot, turn);
    return this.#answer(async () => {
      const services = await this.#servicesFor('tiles');
      const { attribution } = services.tiles;
      const url = tileUrl(services, tile);
      const token = MapCache.nameOf(url);
      const answer = { token, ...(attribution !== MAP_SERVICES.tiles.attribution && { credit: attribution }) };
      const known = await this.#cache.read(token);
      if (known && known.notes.expires > this.#now()) return answer;
      const free = await this.#place();
      try {
        if (this.#turns.get(slot) !== turn) throw new MapsError('cancelled');
        await this.#loadTile(url, token, known);
      } catch (error) {
        const { problem } = error as MapsError;
        if (!known || problem === 'off' || problem === 'cancelled') throw error; // an old map is better than none
      } finally {
        free();
      }
      return answer;
    });
  }

  async #loadTile(url: string, token: string, known: Awaited<ReturnType<MapCache['read']>>) {
    const { data, headers } = await this.#request('tiles', url, {
      Accept: 'image/png,image/*', ...(known?.notes.etag && { 'If-None-Match': known.notes.etag }), ...(known?.notes.modified && { 'If-Modified-Since': known.notes.modified }),
    });
    if (data ? !headers.get('content-type')?.startsWith('image/') : !known) throw new MapsError('failed');
    const etag = headers.get('etag') ?? known?.notes.etag;
    const modified = headers.get('last-modified') ?? known?.notes.modified;
    await this.#keep(token, data ?? known!.data, { expires: expiryOf(headers, this.#now()), ...(etag && { etag }), ...(modified && { modified }) });
  }

  /** @returns the picture for ft://map/<token> */
  readTile = async (token: string | undefined) => (await this.#cache.read(token))?.data ?? null;

  search(text: string): Promise<MapAnswer<{ places: FoundPlace[] }>> {
    return this.#answer(async () => ({ places: await this.#ask('search', (services) => searchUrl(services, text, this.deps.language), parsePlaces) }));
  }

  /** The name of a place, from the smallest to the largest part. Needs a permission of its own. */
  name(location: Location): Promise<MapAnswer<{ name: string[] }>> {
    return this.#answer(async () => ({ name: await this.#ask('reverse', (services) => nameUrl(services, location, this.deps.language), parseName) }));
  }

  async #ask<Entry>(kind: 'search' | 'reverse', urlOf: (services: MapServices) => string, parse: (body: string) => Entry[] | null) {
    const checkAllowed = () => { if (kind === 'reverse' && !this.deps.areNamesAllowed()) throw new MapsError('off'); };
    checkAllowed();
    const own = ++this.#questions[kind];
    const { signal } = this.#life;
    const url = urlOf(await this.#servicesFor(kind));
    const token = MapCache.nameOf(url);
    const known = await this.#cache.read(token);
    let found = known && known.notes.expires > this.#now() ? parse(known.data.toString('utf8')) : null;
    if (!found) {
      for (let wait = 1; wait > 0;) {
        if (own !== this.#questions[kind] || signal.aborted) throw new MapsError('cancelled'); // a newer question takes its place
        wait = this.#nextPlaces - performance.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      }
      checkAllowed();
      this.#nextPlaces = performance.now() + (this.deps.placesGapMs ?? PLACES_GAP_MS);
      const { data } = await this.#request('places', url, { Accept: 'application/json' });
      found = data && parse(data.toString('utf8'));
      if (!found) throw new MapsError('failed');
      await this.#keep(token, data!, { expires: this.#now() + PLACES_KEPT_MS });
    }
    if (!found.length) throw new MapsError('notFound');
    return found;
  }

  /** Ends everything that is under way, and forgets all answers when the user no longer agrees. */
  async stop() {
    this.#life.abort();
    this.#life = new AbortController();
    if (!this.deps.isAllowed()) await this.#cache.clear();
  }

  /** The user withdrew a permission: ends everything and forgets every answer. */
  async forget() {
    await this.stop();
    await this.#cache.clear();
  }

  async #answer<Result extends object>(work: () => Promise<Result>): Promise<MapAnswer<Result>> {
    if (!this.deps.isAllowed()) return { problem: 'off' } as MapAnswer<Result>;
    try {
      return await work() as MapAnswer<Result>;
    } catch (error) {
      const { problem, text } = error instanceof MapsError ? error : new MapsError('failed');
      return { problem, ...(text && { message: text }) } as MapAnswer<Result>;
    }
  }

  /** After "too many" or "blocked" this service is left alone for a while. */
  async #request(service: Service, url: string, headers: Record<string, string>, limits?: Limits) {
    const pause = this.#paused[service];
    if (pause && pause.until > this.#now()) throw new MapsError(pause.problem);
    const { signal } = this.#life;
    try {
      const answer = await request(this.deps, url, signal, headers, limits);
      if (signal.aborted) throw new MapsError('cancelled');
      return answer;
    } catch (error) {
      const { problem, pauseMs } = error as MapsError;
      if (pauseMs) this.#paused[service] = { until: this.#now() + pauseMs, problem };
      throw error;
    }
  }

  async #keep(...file: Parameters<MapCache['write']>) {
    if (this.deps.isAllowed()) await this.#cache.write(...file);
    if (!this.deps.isAllowed()) { // switched off meanwhile
      await this.#cache.clear();
      throw new MapsError('off');
    }
  }

  /** Waits until fewer than TILES_AT_ONCE are loading. @returns what makes room again */
  async #place() {
    if (this.#loading < TILES_AT_ONCE) this.#loading += 1;
    else await new Promise<void>((resolve) => { this.#queue.push(resolve); });
    return () => {
      const next = this.#queue.shift();
      if (next) next(); // takes over the place
      else this.#loading -= 1;
    };
  }
}

/** The maps of the app: who may ask is decided by the settings, each time anew. Without an answer of the user nobody may. */
export async function createMaps({ userData, getSettings, language, version, fetch }: {
  userData: string; getSettings: () => Pick<Settings, 'openStreetMap' | 'placeNames'>; language: string; version: string; fetch: Fetch;
}) {
  const own = readOwnServices(await fs.readFile(path.join(userData, 'map-services.json'), 'utf8').catch(() => null));
  const isAllowed = () => getSettings().openStreetMap === true;
  return new Maps({
    folder: path.join(userData, 'maps'), settingsFile: path.join(userData, 'map-services-project.json'), own, language, userAgent: userAgent(version), fetch,
    isAllowed, areNamesAllowed: () => isAllowed() && getSettings().placeNames === true,
  });
}

export { Maps };
