/** Maps, search and names with hand-written answers: nothing here uses the network. */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expiryOf, MAP_SERVICES, nameUrl, ownHosts, parseName, parsePlaces, readOwnServices, readRemoteServices, REMOTE_SERVICES_URL, searchUrl, servicesOf, tileUrl, userAgent } from '../src/core/osm.js';
import { MapCache } from '../src/main/map-cache.js';
import { createMaps, Maps, MapsError, request, type MapsDeps } from '../src/main/maps.js';
import { createStore } from '../src/core/store.js';
import type { Settings } from '../src/shared/types.js';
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
  const settingsAsked: Asked[] = []; // of GitHub, all others are in `asked`
  const project: { answer: () => Response | Promise<Response> } = { answer: () => new Response('404', { status: 404 }) };
  const user = { agrees: true, wantsNames: true };
  const clock = { now: 1_800_000_000_000 };
  const maps = new Maps({
    folder, settingsFile: path.join(path.dirname(folder), 'project.json'), language: 'en', userAgent: AGENT, placesGapMs: 0, isAllowed: () => user.agrees, areNamesAllowed: () => user.agrees && user.wantsNames, now: () => clock.now,
    fetch: async (url, init) => {
      const isSettings = url === REMOTE_SERVICES_URL;
      (isSettings ? settingsAsked : asked).push({ url, init, at: performance.now() });
      return isSettings ? project.answer() : answer(url, init);
    }, ...deps,
  });
  t.after(() => maps.stop());
  return { maps, asked, settingsAsked, project, user, clock, folder, headers: (i: number) => new Headers(asked[i]!.init.headers) };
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
  const plain = await setUp(t, usual, { own: { tiles: 'http://example.com/{z}/{x}/{y}.png' } });
  assert.deepEqual([await plain.maps.tile('details', 1, TILE), plain.asked.length], [{ problem: 'failed' }, 0]);
});

test('addresses', () => {
  assert.equal(tileUrl(MAP_SERVICES, TILE), 'https://tile.openstreetmap.org/13/4400/2686.png');
  assert.equal(searchUrl(MAP_SERVICES, 'Kölner Dom & more', 'de'), 'https://nominatim.openstreetmap.org/search?q=K%C3%B6lner+Dom+%26+more&format=jsonv2&limit=6&accept-language=de');
  assert.equal(nameUrl(MAP_SERVICES, GATE, 'en'), 'https://nominatim.openstreetmap.org/reverse?lat=52.516&lon=13.378&zoom=14&format=jsonv2&accept-language=en', 'rounded to about 100 m');
});

test('own servers can be set, but only sensible https addresses without a password; they are named', () => {
  const own = { tiles: 'https://maps.example.com/{z}/{x}/{y}.png?key=1', places: 'https://places.example.com' };
  assert.deepEqual(readOwnServices(JSON.stringify({ ...own, places: `${own.places}/` })), own);
  for (const json of [null, '', 'no json', 'null', '[]', '5', '{"tiles":"http://example.com/{z}/{x}/{y}.png","places":"file:///etc"}', '{"tiles":"https://example.com/{z}/{x}","places":7}',
    '{"tiles":"https://me:secret@example.com/{z}/{x}/{y}.png","places":"https://me@example.com"}', '{"tiles":"https://{z}.example.com/{x}/{y}.png","places":"https://example.com/?a=1"}']) assert.deepEqual(readOwnServices(json), {}, String(json));
  assert.deepEqual([ownHosts(own), ownHosts({}), ownHosts({ places: own.places })], [{ tiles: 'maps.example.com', places: 'places.example.com' }, { tiles: null, places: null }, { tiles: null, places: 'places.example.com' }]);
  const services = servicesOf(own, null);
  assert.deepEqual([tileUrl(services, TILE), nameUrl(services, GATE, 'en').split('?')[0], servicesOf({}, null).tiles], ['https://maps.example.com/13/4400/2686.png?key=1', 'https://places.example.com/reverse', MAP_SERVICES.tiles]);
});

// ---- The settings file of the project ----------------------------------------------------------------------------

const PROJECT = { version: 1, ...MAP_SERVICES };
const projectWith = (change: object) => JSON.stringify({ ...PROJECT, ...change });

test('the settings file in the repository is valid and says what the app was built with', async () => {
  const text = await fs.readFile(path.join(__dirname, '../../map-services.json'), 'utf8');
  assert.deepEqual(readRemoteServices(text), JSON.parse(projectWith({})));
});

test('the settings file of the project: one thing that is wrong or unknown, and all of it counts as none', () => {
  const { tiles, search, reverse } = PROJECT;
  const good = { off: { search: { ...search, enabled: false } }, other: { tiles: { ...tiles, url: 'https://a.tile.openstreetmap.org/{z}/{x}/{y}.png' } }, message: { message: { en: 'Sorry', de: 'Leider' } } };
  for (const [name, change] of Object.entries(good)) assert.ok(readRemoteServices(projectWith(change)), name);
  const tileUrls = {
    'not https': 'http://tile.openstreetmap.org/{z}/{x}/{y}.png', 'another host': 'https://tile.example.com/{z}/{x}/{y}.png', 'credentials': 'https://me:secret@tile.openstreetmap.org/{z}/{x}/{y}.png',
    'host as user': 'https://tile.openstreetmap.org@example.com/{z}/{x}/{y}.png', 'longer host': 'https://tile.openstreetmap.org.example.com/{z}/{x}/{y}.png', 'a port': 'https://tile.openstreetmap.org:8443/{z}/{x}/{y}.png',
    'another path': 'https://tile.openstreetmap.org/x/../{z}/{x}/{y}.png', 'a query': 'https://tile.openstreetmap.org/{z}/{x}/{y}.png?to=example.com', 'a fragment': 'https://tile.openstreetmap.org/{z}/{x}/{y}.png#', 'a backslash': 'https:\\\\example.com\\tile.openstreetmap.org/{z}/{x}/{y}.png',
    'the search server': search.url, 'a list': [tiles.url], 'nothing': undefined,
  };
  const bad: Record<string, string> = {
    'no json': '{', 'nothing': '', 'null': 'null', 'a list': '[]', 'text': '"x"',
    'no version': projectWith({ version: undefined }), 'a later version': projectWith({ version: 2 }), 'version as text': projectWith({ version: '1' }), 'an unknown field': projectWith({ more: 1 }),
    'no tiles': projectWith({ tiles: undefined }), 'no search': projectWith({ search: undefined }), 'no reverse': projectWith({ reverse: null }), 'an unknown field in a service': projectWith({ search: { ...search, key: 1 } }),
    'enabled as text': projectWith({ search: { ...search, enabled: 'false' } }), 'enabled missing': projectWith({ reverse: { url: reverse.url } }),
    'search elsewhere': projectWith({ search: { url: 'https://example.com/search', enabled: true } }), 'names elsewhere': projectWith({ reverse: { url: 'https://example.com/reverse', enabled: true } }), 'elsewhere, but off': projectWith({ reverse: { url: 'https://example.com/reverse', enabled: false } }),
    'no attribution': projectWith({ tiles: { url: tiles.url, enabled: true } }), 'an attribution without the source': projectWith({ tiles: { ...tiles, attribution: 'Maps' } }), 'a long attribution': projectWith({ tiles: { ...tiles, attribution: `OpenStreetMap ${'x'.repeat(100)}` } }),
    'message as text': projectWith({ message: 'Sorry' }), 'message in one language': projectWith({ message: { en: 'Sorry' } }), 'a long message': projectWith({ message: { en: 'x'.repeat(301), de: 'x' } }), 'control characters': projectWith({ message: { en: 'a\u202eb', de: 'x' } }),
    ...Object.fromEntries(Object.entries(tileUrls).map(([name, url]) => [`tiles: ${name}`, projectWith({ tiles: { ...tiles, url } })])),
  };
  for (const [name, text] of Object.entries(bad)) assert.equal(readRemoteServices(text), null, name);
});

test('the settings file is asked for once a day, only when something is used, and like everything else', async (t) => {
  const { maps, settingsAsked, project, clock, folder, user } = await setUp(t);
  await maps.prepare();
  user.agrees = false;
  await maps.tile('details', 1, TILE);
  await maps.search('Gate');
  user.agrees = true;
  user.wantsNames = false;
  assert.deepEqual([await maps.name(GATE), settingsAsked.length], [{ problem: 'off' }, 0], 'not at the start, not without an agreement');
  project.answer = () => new Response(projectWith({}));
  await Promise.all([maps.tile('details', 1, TILE), maps.tile('details', 1, { ...TILE, x: 1 }), maps.search('Gate')]);
  clock.now += DAY - 1;
  await maps.search('Another');
  assert.equal(settingsAsked.length, 1);
  const { credentials, redirect, referrerPolicy, headers } = settingsAsked[0]!.init;
  assert.deepEqual([credentials, redirect, referrerPolicy, new Headers(headers).get('user-agent')], ['omit', 'error', 'no-referrer', AGENT]);
  const next = await setUp(t, usual, { folder, settingsFile: maps.deps.settingsFile });
  next.clock.now = clock.now;
  await next.maps.search('Third');
  assert.equal(next.settingsAsked.length, 0, 'nor after a restart');
  clock.now += 1;
  await maps.search('Fourth');
  assert.equal(settingsAsked.length, 2);
});

test('a service switched off by the project gets nothing, without a restart, and comes back the same way', async (t) => {
  const { maps, asked, project, clock } = await setUp(t);
  assert.ok((await maps.tile('details', 1, TILE)).token);
  await maps.search('Gate');
  await maps.name(GATE);
  const off = <Service extends object>(service: Service) => ({ ...service, enabled: false });
  project.answer = () => new Response(projectWith({ tiles: off(PROJECT.tiles), search: off(PROJECT.search), reverse: off(PROJECT.reverse), message: { en: 'Back on Monday.', de: 'Montag wieder.' } }));
  clock.now += DAY;
  const message = 'Back on Monday.';
  assert.deepEqual([await maps.tile('details', 1, { ...TILE, x: 5 }), await maps.search('New'), await maps.name({ latitude: 1, longitude: 1 })], [{ problem: 'tilesDisabled', message }, { problem: 'searchDisabled', message }, { problem: 'reverseDisabled', message }]);
  assert.equal(asked.length, 3);
  clock.now += DAY;
  project.answer = () => new Response(projectWith({ reverse: off(PROJECT.reverse), tiles: { ...PROJECT.tiles, url: 'https://b.tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OpenStreetMap and others' } }));
  assert.equal((await maps.tile('details', 1, TILE)).credit, '© OpenStreetMap and others');
  assert.deepEqual([asked[3]!.url, (await maps.search('New')).problem, await maps.name(GATE)], ['https://b.tile.openstreetmap.org/13/4400/2686.png', undefined, { problem: 'reverseDisabled' }]);
});

test('when the settings file cannot be had or read, the last good one goes on, else what the app was built with', async (t) => {
  const { maps, asked, settingsAsked, project, clock } = await setUp(t);
  const bad: (() => Response)[] = [() => { throw new TypeError('offline'); }, () => new Response('', { status: 500 }), () => new Response('{'), () => new Response(projectWith({ version: 2 })), () => new Response(`${projectWith({ search: { ...PROJECT.search, enabled: false } })}${' '.repeat(64 * 1024)}`)];
  for (const answer of bad) {
    project.answer = answer;
    assert.ok((await maps.search(`before ${clock.now}`)).places);
    clock.now += DAY;
  }
  project.answer = () => new Response(projectWith({ search: { ...PROJECT.search, enabled: false } }));
  assert.equal((await maps.search('off')).problem, 'searchDisabled');
  for (const answer of bad) {
    clock.now += DAY;
    project.answer = answer;
    assert.equal((await maps.search('still')).problem, 'searchDisabled');
  }
  assert.deepEqual([settingsAsked.length, asked.length], [11, 5]);
});

test('with own servers the project has no say and is not asked', async (t) => {
  const { maps, asked, settingsAsked } = await setUp(t, usual, { own: { tiles: 'https://maps.example.com/{z}/{x}/{y}.png', places: 'https://places.example.com' } });
  await maps.tile('details', 1, TILE);
  await maps.search('Gate');
  assert.deepEqual([asked.map(({ url }) => new URL(url).host), settingsAsked.length], [['maps.example.com', 'places.example.com'], 0]);
});

// ---- Permission ----------------------------------------------------------------------------------------------------

/** As main.ts does it, with the real settings. */
async function wire(t: TestContext, answer = usual) {
  const userData = await tempDir(t);
  const store = createStore(userData);
  const asked: { url: string; at: number }[] = [];
  const maps = await createMaps({ userData, getSettings: () => store.getSettings(), language: 'en', version: '1.2.3', fetch: async (url) => { asked.push({ url, at: performance.now() }); return answer(url); } });
  await maps.prepare();
  t.after(() => maps.stop());
  return { userData, store, set: (patch: Partial<Settings>) => { store.setSettings(patch); return store.flush(); }, maps, asked, all: () => Promise.all([maps.tile('details', 1, TILE), maps.search('Gate'), maps.name(GATE)]) };
}

test('as the app is wired: with no answer of the user nothing is ever asked, neither for tiles nor for a search nor for a name', async (t) => {
  const { store, set, asked, all } = await wire(t);
  assert.equal(store.getSettings().openStreetMap, undefined);
  assert.deepEqual([await all(), asked], [Array(3).fill({ problem: 'off' }), []]);
  await set({ openStreetMap: false, placeNames: true });
  assert.deepEqual([await all(), asked], [Array(3).fill({ problem: 'off' }), []], 'names need the maps');
});

test('as the app is wired: names stay off with the maps on, until they are switched on as well', async (t) => {
  const { set, maps, asked, all } = await wire(t);
  await set({ openStreetMap: true });
  const [tile, search, name] = await all();
  assert.deepEqual([Boolean(tile.token), search.places?.length, name], [true, 2, { problem: 'off' }]);
  assert.ok(!asked.some(({ url }) => url.includes('/reverse')));
  await set({ placeNames: true });
  assert.deepEqual((await maps.name(GATE)).name, ['Mitte', 'Berlin', 'Germany']);
});

test('as the app is wired: at least a second between two questions to Nominatim, even when somebody sets the clock', async (t) => {
  const { set, maps, asked } = await wire(t);
  await set({ openStreetMap: true });
  await maps.search('One');
  const real = Date.now;
  t.mock.method(Date, 'now', () => real() + 60 * 60_000);
  await maps.search('Two');
  const [one, two] = asked.filter(({ url }) => url.includes('/search?'));
  assert.ok(two!.at - one!.at >= 1000, `${two!.at - one!.at} ms`);
});

test('withdrawing the permission in the settings ends what is under way and deletes what is kept; so does switching off names', async (t) => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
  const electron = require.resolve('electron');
  const before = require.cache[electron];
  const page = path.join(__dirname, 'index.html');
  require.cache[electron] = { exports: { ipcMain: { handle: (name: string, handler: never) => handlers.set(name, handler) }, powerSaveBlocker: {}, shell: {}, dialog: {}, nativeImage: {} } } as unknown as NodeJS.Module;
  t.after(() => { if (before) require.cache[electron] = before; else delete require.cache[electron]; });
  const { registerIpc } = require('../src/main/ipc.js') as typeof import('../src/main/ipc.js');
  let isSlow = false;
  const { userData, store, maps, asked, all } = await wire(t, (url) => (isSlow ? new Promise<Response>(() => {}) as unknown as Response : usual(url)));
  const frame = { url: pathToFileURL(page).href, parent: null };
  const webContents = { mainFrame: frame };
  registerIpc({ page, maps, store, getSettings: () => store.getSettings(), allowedPaths: new Set(), window: { webContents }, dragCopies: {}, session: {}, develop: {}, previews: {}, menus: {} } as unknown as Parameters<typeof registerIpc>[0]);
  const setSettings = (patch: object) => handlers.get('ft:setSettings')!({ senderFrame: frame, sender: webContents }, patch);
  const kept = () => tree(path.join(userData, 'maps'));

  await setSettings({ openStreetMap: true, placeNames: true });
  await all();
  assert.equal((await kept()).length, 3);
  await setSettings({ placeNames: false });
  assert.deepEqual([await kept(), await maps.name(GATE)], [[], { problem: 'off' }]);

  await setSettings({ placeNames: true });
  await all();
  isSlow = true;
  const signals: AbortSignal[] = [];
  maps.deps.fetch = (_url, init) => new Promise((_, reject) => { signals.push(init.signal!); init.signal!.addEventListener('abort', () => reject(new Error('aborted'))); });
  const waiting = maps.tile('picker', 1, { ...TILE, x: 9 });
  while (!signals.length) await later(1);
  await setSettings({ openStreetMap: false });
  assert.deepEqual([await waiting, signals[0]!.aborted, await kept()], [{ problem: 'cancelled' }, true, []]);
  const count = asked.length;
  assert.deepEqual([await all(), asked.length, signals.length], [Array(3).fill({ problem: 'off' }), count, 1]);
  await setSettings({ openStreetMap: true });
  assert.notEqual(store.getSettings().placeNames, true, 'names are asked for anew');
  await store.flush();
});

// ---- Limits --------------------------------------------------------------------------------------------------------

/** An answer that is much too long: 8 MB. It ends some time, so that without a limit the test fails instead of filling the memory. */
function tooLong(chunk: number) {
  const state = { bytes: 0, isCancelled: false };
  const body = new ReadableStream<Uint8Array>({ pull(controller) { state.bytes += chunk; controller.enqueue(new Uint8Array(chunk)); if (state.bytes > 8_000_000) controller.close(); }, cancel() { state.isCancelled = true; } });
  return { state, response: new Response(body, { headers: { 'content-type': 'image/png' } }) };
}

test('an answer that is too large is stopped in the middle, not read to the end: 2 MB, and 64 KB for the settings file', async (t) => {
  const tile = tooLong(100_000);
  const settings = tooLong(1024);
  const { maps, project, folder } = await setUp(t, () => tile.response);
  project.answer = () => settings.response;
  assert.deepEqual([await maps.tile('details', 1, TILE), await tree(folder)], [{ problem: 'failed' }, []]);
  assert.deepEqual([tile.state.isCancelled, settings.state.isCancelled], [true, true]);
  assert.ok(tile.state.bytes >= 2_000_000 && tile.state.bytes <= 2_300_000, `${tile.state.bytes}`);
  assert.ok(settings.state.bytes >= 64 * 1024 && settings.state.bytes <= 67 * 1024, `${settings.state.bytes}`);
  const fits = await setUp(t, () => new Response(new Uint8Array(2_000_000), { headers: { 'content-type': 'image/png' } }));
  assert.ok((await fits.maps.tile('details', 1, TILE)).token);
});

test('no answer, or one that stops in the middle, ends after a while', async (t) => {
  const signalled = (init: RequestInit) => new Promise<never>((_, reject) => { init.signal!.addEventListener('abort', () => reject(init.signal!.reason as Error)); });
  const ask = (fetch: MapsDeps['fetch']) => request({ isAllowed: () => true, userAgent: AGENT, fetch }, 'https://example.com/', new AbortController().signal, {}, { bytes: 10, ms: 30 });
  const keepAlive = setTimeout(() => {}, 5000); // the timer behind AbortSignal.timeout() does not keep Node.js running
  t.after(() => clearTimeout(keepAlive));
  await assert.rejects(ask((_url, init) => signalled(init)), (error: MapsError) => error.problem === 'timeout');
  const stuck = (init: RequestInit) => new Response(new ReadableStream({ start(controller) { init.signal!.addEventListener('abort', () => controller.error(init.signal!.reason)); } }));
  await assert.rejects(ask(async (_url, init) => stuck(init)), (error: MapsError) => error.problem === 'timeout');
  const used = t.mock.method(AbortSignal, 'timeout');
  const { maps } = await setUp(t);
  await maps.search('Gate');
  assert.deepEqual(used.mock.calls.map((call) => call.arguments[0]), [5000, 15_000], 'the settings file first');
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
  const held: (() => void)[] = [];
  let running = 0;
  let most = 0;
  const read = t.mock.method(MapCache.prototype, 'read');
  /** Every one of them has looked into the cache, so it is loading or waiting. */
  const settled = async (count: number) => {
    while (read.mock.callCount() < count) await later(0);
    await Promise.all(read.mock.calls.map(({ result }) => result));
    await new Promise(setImmediate);
  };
  const { maps, asked } = await setUp(t, async () => {
    most = Math.max(most, ++running);
    await new Promise<void>((resolve) => { held.push(resolve); });
    running -= 1;
    return png();
  });
  const old = Array.from({ length: 6 }, (_, i) => maps.tile('picker', 1, { ...TILE, x: i }));
  await settled(6);
  assert.equal(running, 2, 'both places are used, and no more');
  const now = Array.from({ length: 4 }, (_, i) => maps.tile('picker', 2, { ...TILE, x: 100 + i }));
  await settled(10);
  assert.equal(running, 2);
  let isDone = false;
  const all = Promise.all([Promise.all(old), Promise.all(now)]).finally(() => { isDone = true; });
  while (!isDone) {
    held.shift()?.();
    await later(0);
  }
  const [before, after] = await all;
  assert.deepEqual(before.map((a) => a.problem), [undefined, undefined, ...Array(4).fill('cancelled')]);
  assert.ok(after.every((a) => a.token));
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
