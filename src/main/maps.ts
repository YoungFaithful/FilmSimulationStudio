import type { Location, MapTile } from '../core/location.mjs';
import { expiryOf, nameUrl, parseName, parsePlaces, searchUrl, tileUrl, type MapServices } from '../core/osm.js';
import type { FoundPlace, MapAnswer, MapSlot, MapsProblem } from '../shared/types.js';
import { MapCache } from './map-cache.js';

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 2_000_000;
/** The tile server is for people looking at a map: only a few requests at a time. */
const TILES_AT_ONCE = 2;
/** Nominatim allows one request per second at most, for search and names together. */
const PLACES_GAP_MS = 1100;
const PLACES_KEPT_MS = 30 * 24 * 60 * 60_000;
const PAUSE_MS = { throttled: 60_000, blocked: 10 * 60_000 };
const MAX_PAUSE_MS = 60 * 60_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Service = keyof MapServices;

export interface RequesterDeps {
  /** Whether the user agreed. Asked before every request. */
  isAllowed: () => boolean;
  fetch: Fetch;
  userAgent: string;
}
export class MapsError extends Error {
  constructor(readonly problem: MapsProblem, readonly pauseMs = 0) {
    super(problem); // never the address: it says where a photo was taken
  }
}

/**
 * The only function of the app that asks a network service about anything: nothing without the user's agreement, only https, no
 * cookies, no referrer, no redirects, and always with the name of the app.
 * @returns the answer with status 200 or 304
 */
export async function request(deps: RequesterDeps, url: string, signal: AbortSignal, headers: Record<string, string> = {}): Promise<{ data: Buffer | null; headers: Headers }> {
  if (!deps.isAllowed()) throw new MapsError('off');
  if (!url.startsWith('https://')) throw new MapsError('failed');
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await deps.fetch(url, {
      headers: { ...headers, 'User-Agent': deps.userAgent }, signal: AbortSignal.any([signal, timeout]), credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    });
    if (response.status === 304) return { data: null, headers: response.headers };
    if (response.status !== 200) {
      await response.body?.cancel();
      throw problemOf(response);
    }
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > MAX_BYTES) throw new MapsError('failed');
    return { data, headers: response.headers };
  } catch (error) {
    if (error instanceof MapsError) throw error;
    throw new MapsError(signal.aborted ? 'cancelled' : timeout.aborted ? 'timeout' : 'network');
  }
}

function problemOf({ status, headers }: Response) {
  const problem = status === 429 || status === 503 ? 'throttled' : status === 403 || status === 418 ? 'blocked' : null;
  if (!problem) return new MapsError('failed');
  const wanted = Number(headers.get('retry-after')) * 1000 || 0;
  return new MapsError(problem, Math.min(MAX_PAUSE_MS, Math.max(PAUSE_MS[problem], wanted)));
}

export interface MapsDeps extends RequesterDeps {
  folder: string;
  services: MapServices;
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
  #nextPlaces = 0;
  #questions = { search: 0, name: 0 };

  constructor(readonly deps: MapsDeps) {
    this.#cache = new MapCache(deps.folder);
    this.#now = deps.now ?? Date.now;
  }

  prepare = () => (this.deps.isAllowed() ? this.#cache.tidy() : this.#cache.clear());

  /** One square of the map that is on the screen. @param turn another number for each view of the map in `slot` */
  tile(slot: MapSlot, turn: number, tile: MapTile): Promise<MapAnswer<{ token: string }>> {
    this.#turns.set(slot, turn);
    return this.#answer(async () => {
      const url = tileUrl(this.deps.services, tile);
      const token = MapCache.nameOf(url);
      const known = await this.#cache.read(token);
      if (known && known.notes.expires > this.#now()) return { token };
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
      return { token };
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
    return this.#answer(async () => ({ places: await this.#ask('search', searchUrl(this.deps.services, text, this.deps.language), parsePlaces) }));
  }

  /** The name of a place, from the smallest to the largest part. */
  name(location: Location): Promise<MapAnswer<{ name: string[] }>> {
    return this.#answer(async () => ({ name: await this.#ask('name', nameUrl(this.deps.services, location, this.deps.language), parseName) }));
  }

  async #ask<Entry>(kind: 'search' | 'name', url: string, parse: (body: string) => Entry[] | null) {
    const own = ++this.#questions[kind];
    const token = MapCache.nameOf(url);
    const known = await this.#cache.read(token);
    let found = known && known.notes.expires > this.#now() ? parse(known.data.toString('utf8')) : null;
    if (!found) {
      const { signal } = this.#life;
      for (let wait = 1; wait > 0;) {
        if (own !== this.#questions[kind] || signal.aborted) throw new MapsError('cancelled'); // a newer question takes its place
        wait = this.#nextPlaces - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      }
      this.#nextPlaces = Date.now() + (this.deps.placesGapMs ?? PLACES_GAP_MS);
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

  async #answer<Result extends object>(work: () => Promise<Result>): Promise<MapAnswer<Result>> {
    if (!this.deps.isAllowed()) return { problem: 'off' } as MapAnswer<Result>;
    try {
      return await work() as MapAnswer<Result>;
    } catch (error) {
      return { problem: error instanceof MapsError ? error.problem : 'failed' } as MapAnswer<Result>;
    }
  }

  /** After "too many" or "blocked" this service is left alone for a while. */
  async #request(service: Service, url: string, headers: Record<string, string>) {
    const pause = this.#paused[service];
    if (pause && pause.until > this.#now()) throw new MapsError(pause.problem);
    const { signal } = this.#life;
    try {
      const answer = await request(this.deps, url, signal, headers);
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

export { Maps };
