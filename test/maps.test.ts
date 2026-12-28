/** Maps, search and names with hand-written answers: nothing here uses the network. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expiryOf, MAP_SERVICES, nameUrl, parseName, parsePlaces, readServices, searchUrl, tileUrl, userAgent } from '../src/core/osm.js';
import { MapCache } from '../src/main/map-cache.js';
import { Maps, MapsError, request, type MapsDeps } from '../src/main/maps.js';
import { tempDir, tree } from './helpers/files.js';

const GATE = { latitude: 52.5163, longitude: 13.3777 };
const TILE = { zoom: 13, x: 4400, y: 2686 };
const DAY = 24 * 60 * 60_000;
const AGENT = userAgent('1.2.3');

const PLACES = JSON.stringify([
  { place_id: 1, lat: '52.5162699', lon: '13.3777034', name: 'Brandenburg Gate', display_name: 'Brandenburg Gate, 1, Pariser Platz, Berlin, 10117, Germany' },
  { place_id: 2, lat: '52.52', lon: '13.41', name: '', display_name: 'Somewhere, Berlin, Germany' },
  { place_id: 3, lat: '95', lon: '13.41', name: 'Nowhere', display_name: 'Nowhere' }, { lat: '', lon: '', name: 'Empty' }, null,
]);
const NAME = JSON.stringify({ place_id: 4, lat: '52.51', lon: '13.37', address: { suburb: 'Mitte', city: 'Berlin', state: 'Berlin', postcode: '10117', country: 'Germany', country_code: 'de' } });

interface Asked { url: string; init: RequestInit; at: number }
const png = (headers: Record<string, string> = {}) => new Response('map', { headers: { 'content-type': 'image/png', ...headers } });
const usual = (url: string) => (url.includes('/search?') ? new Response(PLACES) : url.includes('/reverse?') ? new Response(NAME) : png());

async function setUp(t: TestContext, answer: (url: string, init: RequestInit) => Response | Promise<Response> = usual, deps: Partial<MapsDeps> = {}) {
  const folder = path.join(await tempDir(t), 'maps');
  const asked: Asked[] = [];
  const user = { agrees: true };
  const clock = { now: 1_800_000_000_000 };
  const maps = new Maps({
    folder, services: MAP_SERVICES, language: 'en', userAgent: AGENT, placesGapMs: 0, isAllowed: () => user.agrees, now: () => clock.now,
    fetch: async (url, init) => { asked.push({ url, init, at: Date.now() }); return answer(url, init); }, ...deps,
  });
  t.after(() => maps.stop());
  return { maps, asked, user, clock, folder, headers: (i: number) => new Headers(asked[i]!.init.headers) };
}
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('without the agreement no request leaves: not from the one function that can, and nothing is kept', async (t) => {
  const { maps, asked, user, folder } = await setUp(t);
  user.agrees = false;
  let count = 0;
  const deps = { isAllowed: () => false, userAgent: AGENT, fetch: async () => { count += 1; return png(); } };
  await assert.rejects(request(deps, 'https://example.com/', new AbortController().signal), (error: MapsError) => error.problem === 'off');
  assert.deepEqual([await maps.tile('details', 1, TILE), await maps.search('Berlin'), await maps.name(GATE)], Array(3).fill({ problem: 'off' }));
  assert.deepEqual([count, asked, await tree(folder)], [0, [], []]);
});

test('the only fetch of the app is the one behind the agreement', async () => {
  const root = path.join(__dirname, '../../src');
  const files = (await tree(root)).filter((name) => /\.m?ts$/.test(name));
  const using = [];
  for (const name of files) if (/\bfetch\(|\bnet\.request|https?\.(?:get|request)\(|XMLHttpRequest|WebSocket/.test(await fs.readFile(path.join(root, name), 'utf8'))) using.push(name.replaceAll('\\', '/'));
  assert.deepEqual(using.sort(), ['main/main.ts', 'main/maps.ts']);
});

test('who asks is said, and nothing more: no cookies, no referrer, no redirects, only https', async (t) => {
  const { maps, asked, headers } = await setUp(t);
  await maps.tile('details', 1, TILE);
  assert.equal(headers(0).get('user-agent'), 'FilmSimulationStudio/1.2.3 (+https://github.com/YoungFaithful/FilmSimulationStudio)');
  const { credentials, redirect, referrerPolicy, cache } = asked[0]!.init;
  assert.deepEqual([credentials, redirect, referrerPolicy, cache], ['omit', 'error', 'no-referrer', undefined]);
  assert.deepEqual([...headers(0).keys()].sort(), ['accept', 'user-agent'], 'no cache-control or pragma either');
  const plain = await setUp(t, usual, { services: { ...MAP_SERVICES, tiles: 'http://example.com/{z}/{x}/{y}.png' } });
  assert.deepEqual([await plain.maps.tile('details', 1, TILE), plain.asked.length], [{ problem: 'failed' }, 0]);
});

test('addresses', () => {
  assert.equal(tileUrl(MAP_SERVICES, TILE), 'https://tile.openstreetmap.org/13/4400/2686.png');
  assert.equal(searchUrl(MAP_SERVICES, 'Kölner Dom & more', 'de'), 'https://nominatim.openstreetmap.org/search?q=K%C3%B6lner+Dom+%26+more&format=jsonv2&limit=6&accept-language=de');
  assert.equal(nameUrl(MAP_SERVICES, GATE, 'en'), 'https://nominatim.openstreetmap.org/reverse?lat=52.516&lon=13.378&zoom=14&format=jsonv2&accept-language=en', 'rounded to about 100 m');
});

test('other servers can be set without an update, but only sensible https addresses', () => {
  const own = { tiles: 'https://maps.example.com/{z}/{x}/{y}.png?key=1', places: 'https://places.example.com' };
  assert.deepEqual(readServices(JSON.stringify({ ...own, places: `${own.places}/` })), own);
  for (const json of [null, '', 'no json', 'null', '[]', '5', '{"tiles":"http://example.com/{z}/{x}/{y}.png","places":"file:///etc"}', '{"tiles":"https://example.com/{z}/{x}","places":7}']) assert.deepEqual(readServices(json), MAP_SERVICES, String(json));
});

test('answers of Nominatim', () => {
  assert.deepEqual(parsePlaces(PLACES), [
    { name: 'Brandenburg Gate', detail: '1, Pariser Platz, Berlin, 10117, Germany', location: { latitude: 52.51627, longitude: 13.377703 } },
    { name: 'Somewhere', detail: 'Berlin, Germany', location: { latitude: 52.52, longitude: 13.41 } },
  ]);
  assert.deepEqual(parsePlaces('[]'), []);
  for (const body of ['', '<html>', '{}', 'null', '5']) assert.equal(parsePlaces(body), null, body);
  assert.deepEqual(parseName(NAME), ['Mitte', 'Berlin', 'Germany']);
  assert.deepEqual(parseName('{"address":{"village":"Étretat","municipality":"Le Havre","country":"France"}}'), ['Étretat', 'France']);
  assert.deepEqual(parseName('{"address":{"city":"Singapore","country":"Singapore","suburb":5}}'), ['Singapore']);
  assert.deepEqual(parseName('{"error":"Unable to geocode"}'), [], 'at sea');
  for (const body of ['', '<html>', '[]', 'null', '{}']) assert.equal(parseName(body), null, body);
});

test('how long a tile is kept: as the server says, else 7 days', () => {
  const expiry = (headers: Record<string, string>) => expiryOf(new Headers(headers), 1000);
  assert.equal(expiry({}), 1000 + 7 * DAY);
  assert.equal(expiry({ 'cache-control': 'max-age=600, stale-while-revalidate=5', expires: 'Thu, 01 Jan 1970 00:00:09 GMT' }), 601_000);
  assert.equal(expiry({ 'cache-control': 'public, max-age=600', age: '100' }), 501_000);
  assert.equal(expiry({ expires: 'Thu, 01 Jan 1970 00:00:09 GMT' }), 9000);
  assert.equal(expiry({ expires: 'soon' }), 1000 + 7 * DAY);
  assert.equal(expiry({ 'cache-control': 'no-cache' }), 1000);
});

test('a tile is asked for once, then again only when it is outdated and only if it changed', async (t) => {
  let answer = () => png({ 'cache-control': 'max-age=60', etag: '"a"', 'last-modified': 'Thu, 01 Jan 2026 00:00:00 GMT' });
  const { maps, asked, clock, headers, folder } = await setUp(t, () => answer());
  const { token } = await maps.tile('details', 1, TILE);
  assert.deepEqual([await maps.tile('picker', 7, TILE), asked.length], [{ token }, 1]);
  assert.equal(String(await maps.readTile(token)), 'map');
  assert.deepEqual([await tree(folder), /^[0-9a-f]{64}$/.test(token!)], [[token], true], 'the name says nothing about the place');
  assert.equal(await maps.readTile('../settings.json'), null);
  clock.now += 61_000;
  answer = () => new Response(null, { status: 304, headers: { 'cache-control': 'max-age=60' } });
  assert.deepEqual(await maps.tile('details', 2, TILE), { token });
  assert.deepEqual([headers(1).get('if-none-match'), headers(1).get('if-modified-since')], ['"a"', 'Thu, 01 Jan 2026 00:00:00 GMT']);
  assert.deepEqual([await maps.tile('details', 3, TILE), asked.length, String(await maps.readTile(token))], [{ token }, 2, 'map']);
  clock.now += 61_000;
  answer = () => { throw new TypeError('offline'); };
  assert.deepEqual(await maps.tile('details', 4, TILE), { token }, 'offline an old map is better than none');
  assert.equal(headers(2).get('if-none-match'), '"a"', 'still known after "not changed"');
});

test('at most two tiles at a time, and what an older view still waits for is not asked', async (t) => {
  let running = 0;
  let most = 0;
  const { maps, asked } = await setUp(t, async () => { most = Math.max(most, ++running); await later(15); running -= 1; return png(); });
  const old = Array.from({ length: 6 }, (_, i) => maps.tile('picker', 1, { ...TILE, x: i }));
  await later(5);
  const now = Array.from({ length: 4 }, (_, i) => maps.tile('picker', 2, { ...TILE, x: 100 + i }));
  assert.deepEqual((await Promise.all(old)).map((a) => a.problem), [undefined, undefined, ...Array(4).fill('cancelled')]);
  assert.ok((await Promise.all(now)).every((a) => a.token));
  assert.deepEqual([most, asked.length], [2, 6]);
});

test('search and names together: never faster than the gap, and a newer question replaces one that waits', async (t) => {
  const { maps, asked } = await setUp(t, usual, { placesGapMs: 120 });
  const [first, skipped, found, last] = await Promise.all([maps.name(GATE), maps.name({ latitude: 1, longitude: 1 }), maps.search('Gate'), maps.name({ latitude: 2, longitude: 2 })]);
  assert.deepEqual([first.problem, skipped.problem, found.places?.length, last.name], ['cancelled', 'cancelled', 2, ['Mitte', 'Berlin', 'Germany']]);
  await maps.search('Another');
  assert.equal(asked.length, 3);
  for (let i = 1; i < asked.length; i++) assert.ok(asked[i]!.at - asked[i - 1]!.at >= 118, `${asked[i]!.at - asked[i - 1]!.at} ms`);
});

test('names and results are kept, also for the next start; nothing found is an answer too', async (t) => {
  const { maps, asked, folder, clock } = await setUp(t, (url) => (url.includes('nothing') ? new Response('[]') : usual(url)));
  await maps.name(GATE);
  await maps.search('Gate');
  for (let i = 0; i < 2; i++) assert.deepEqual(await maps.search('nothing'), { problem: 'notFound' });
  assert.equal(asked.length, 3);
  await maps.stop();
  const next = await setUp(t, usual, { folder });
  assert.deepEqual(await next.maps.name({ latitude: 52.51631, longitude: 13.37771 }), { name: ['Mitte', 'Berlin', 'Germany'] }, 'a few steps away');
  assert.equal((await next.maps.search('Gate')).places?.length, 2);
  assert.equal(next.asked.length, 0);
  next.clock.now = clock.now + 31 * DAY;
  await next.maps.name(GATE);
  assert.equal(next.asked.length, 1);
});

test('problems: each has its name, and after "too many" or "blocked" the server is left alone', async (t) => {
  let answer: () => Response = () => new Response('', { status: 500 });
  const { maps, asked, clock } = await setUp(t, (url) => (url.includes('tile.') ? png() : answer()));
  assert.deepEqual(await maps.search('a'), { problem: 'failed' });
  answer = () => new Response('<html>');
  assert.deepEqual(await maps.search('b'), { problem: 'failed' });
  answer = () => { throw new TypeError('offline'); };
  assert.deepEqual(await maps.search('c'), { problem: 'network' });
  answer = () => new Response('', { status: 429, headers: { 'retry-after': '120' } });
  assert.deepEqual(await maps.search('d'), { problem: 'throttled' });
  assert.deepEqual([await maps.name(GATE), asked.length], [{ problem: 'throttled' }, 4]);
  assert.ok((await maps.tile('details', 1, TILE)).token, 'the other server goes on');
  clock.now += 121_000;
  answer = () => new Response('', { status: 403 });
  assert.deepEqual(await maps.search('e'), { problem: 'blocked' });
  clock.now += 5 * 60_000;
  assert.deepEqual([await maps.search('e'), asked.length], [{ problem: 'blocked' }, 6]);
  clock.now += 6 * 60_000;
  answer = () => new Response('[]');
  assert.deepEqual(await maps.search('e'), { problem: 'notFound' });
});

test('a tile that is no picture is not kept', async (t) => {
  const { maps, folder } = await setUp(t, () => new Response('<html>', { headers: { 'content-type': 'text/html' } }));
  assert.deepEqual([await maps.tile('details', 1, TILE), await tree(folder)], [{ problem: 'failed' }, []]);
});

test('when the user no longer agrees, everything under way ends and everything kept is gone', async (t) => {
  let isSlow = false;
  const { maps, asked, user, folder } = await setUp(t, (url, { signal }) => (isSlow ? new Promise((_, reject) => { signal!.addEventListener('abort', () => reject(new Error('aborted'))); }) : usual(url)), { placesGapMs: 50 });
  await maps.tile('details', 1, TILE);
  await maps.name(GATE);
  isSlow = true;
  const open = [maps.tile('picker', 1, { ...TILE, x: 1 }), maps.tile('picker', 1, { ...TILE, x: 2 }), maps.tile('picker', 1, { ...TILE, x: 3 }), maps.search('waiting')];
  await later(10);
  const count = asked.length;
  user.agrees = false;
  await maps.stop();
  assert.ok((await Promise.all(open)).every(({ problem }) => problem === 'cancelled' || problem === 'off'));
  assert.deepEqual([asked.length, await tree(folder)], [count, []]);
});

test('the cache drops what was not used for long and what is too much', async (t) => {
  const folder = path.join(await tempDir(t), 'maps');
  const cache = new MapCache(folder);
  const names = ['a', 'b', 'c', 'd'].map(MapCache.nameOf);
  for (const [i, name] of names.entries()) {
    await cache.write(name, Buffer.from('x\ny'), { expires: 1 });
    const usedAt = new Date(Date.now() - [90, 3, 2, 1][i]! * DAY);
    await fs.utimes(path.join(folder, name), usedAt, usedAt);
  }
  await fs.writeFile(path.join(folder, 'other.jpg'), '');
  await cache.tidy(Date.now(), 2);
  assert.deepEqual((await tree(folder)).sort(), names.slice(2).sort());
  assert.equal(String((await cache.read(names[3]))!.data), 'x\ny');
  await fs.writeFile(path.join(folder, names[2]!), 'damaged');
  assert.equal(await cache.read(names[2]), null);
});
