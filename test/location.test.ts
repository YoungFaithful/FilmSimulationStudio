/** Where a photo was taken: what people type and paste, the photographer's decision, and the arithmetic of the map. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanEdit, cleanLocation, cleanView, editKey, formatLocation, isSameResult, locationAfter, locationAt, MAX_ZOOM, MIN_ZOOM, parseLocation, pointOf, type Location, type ParseProblem,
} from '../src/core/location.mjs';

const GATE = { latitude: 52.5163, longitude: 13.3777 }; // Brandenburg Gate
const OPERA = { latitude: -33.8568, longitude: 151.2153 }; // Sydney Opera House
const isNear = (text: string, { latitude, longitude }: Location, tolerance = 0.00002) => {
  const { location, problem } = parseLocation(text);
  assert.ok(location, `${text}: ${problem}`);
  assert.ok(Math.abs(location.latitude - latitude) <= tolerance && Math.abs(location.longitude - longitude) <= tolerance, `${text}: ${JSON.stringify(location)}`);
};

test('decimal coordinates in the ways people write them', () => {
  for (const text of [
    '52.5163, 13.3777', '52.5163,13.3777', '52.5163 13.3777', '  52.5163 ; 13.3777 ', '(52.5163, 13.3777)', '52,5163, 13,3777', '52,5163 13,3777', '52,5163; 13,3777', '52.5163 / 13.3777',
    '52.5163° N, 13.3777° E', '52.5163N 13.3777E', 'N 52.5163 E 13.3777', 'N52.5163, E13.3777', '13.3777 E, 52.5163 N', '52,5163° N, 13,3777° O', '52.5163° north, 13.3777° east', '52,5163 Nord 13,3777 Ost', '+52.5163, +13.3777',
    'geo:52.5163,13.3777?z=12',
  ]) isNear(text, GATE);
  for (const text of ['-33.8568, 151.2153', '−33.8568, 151.2153', '33.8568 S, 151.2153 E', '33,8568° S 151,2153° O', 'S 33.8568 E 151.2153', '-33,8568 151,2153']) isNear(text, OPERA);
  isNear('48.8583 N 2.2945 W', { latitude: 48.8583, longitude: -2.2945 });
  isNear('0, 0', { latitude: 0, longitude: 0 });
  isNear('48, 11', { latitude: 48, longitude: 11 });
});

test('degrees, minutes and seconds', () => {
  for (const text of [
    '52°30\'58.7"N 13°22\'39.7"E', '52° 30′ 58.7″ N, 13° 22′ 39.7″ E', '52°30’58,7” N 13°22’39,7” O', 'N 52° 30\' 58.7" E 13° 22\' 39.7"', '52 30 58.7 N 13 22 39.7 E', '52 30 58.7, 13 22 39.7', '52 30 58.7 13 22 39.7', '52:30:58.7 13:22:39.7',
    '52º30\'58.7\'\'N 13º22\'39.7\'\'E', '52° 30.978\' N, 13° 22.662\' E',
  ]) isNear(text, GATE, 0.00006);
  isNear('33°51\'24.5"S 151°12\'55.1"E', OPERA, 0.00006);
  assert.equal(parseLocation('-0 30 0, 10 0 0').location!.latitude, -0.5, 'the sign of a zero counts');
});

test('links from map services are read, never opened', () => {
  for (const link of [
    'https://www.google.com/maps/place/Brandenburger+Tor/@52.5200,13.4000,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d52.5163!4d13.3777!16z', 'https://www.google.de/maps/@52.5163,13.3777,15z', 'https://maps.google.com/?q=52.5163,13.3777', 'google.com/maps?q=loc:52.5163,13.3777',
    'https://www.google.com/maps/search/?api=1&query=52.5163%2C13.3777', 'https://www.google.com/maps/search/52.5163,+13.3777?entry=tts', 'https://www.google.com/maps/dir/?api=1&destination=52.5163,13.3777', 'https://www.google.com/maps/place/52.5163,13.3777/',
    'https://maps.apple.com/?ll=52.5163,13.3777&q=Brandenburger%20Tor', 'https://maps.apple.com/?q=52.5163,13.3777', 'https://maps.apple.com/place?coordinate=52.5163,13.3777&name=Tor', 'maps.apple.com/?ll=52.5163,13.3777',
    'https://www.openstreetmap.org/?mlat=52.5163&mlon=13.3777#map=16/52.0/13.0', 'https://www.openstreetmap.org/#map=16/52.5163/13.3777',
  ]) isNear(link, GATE);
  isNear('https://maps.google.com/?q=-33.8568,151.2153', OPERA);
});

test('what cannot be understood says why', () => {
  const wrong: Record<Exclude<ParseProblem, never>, string[]> = {
    empty: ['', '   '],
    format: ['Berlin', '52.5163', '52.5163, ', '52.5163 N, 13.3777', '52.5163 N, 13.3777 N', '1 2 3', '52.5.1, 13', '-52 S, 13 E', '1e5, 3', 'NaN, NaN', '52.5 30 N, 13 E', 'x'.repeat(5000)],
    range: ['91, 0', '0, 181', '-90.5, 10', '52° 60\' N, 13° E', '52 10 75 N 13 0 0 E', 'https://maps.google.com/?q=152,13'],
    link: ['https://www.google.com/maps/place/Berlin/', 'https://example.com/', 'https://maps.apple.com/?q=Berlin', 'https://%', 'https://www.google.com/maps/%E0%A4%A'],
    shortLink: ['https://maps.app.goo.gl/AbCdEf', 'maps.app.goo.gl/AbCdEf', 'https://goo.gl/maps/AbCdEf', 'https://maps.apple/p/AbCdEf'],
  };
  for (const [problem, texts] of Object.entries(wrong)) for (const text of texts) assert.deepEqual(parseLocation(text), { problem }, text.slice(0, 80));
});

test('what is shown can be typed again, in both languages', () => {
  assert.equal(formatLocation(GATE), '52.51630° N, 13.37770° E');
  assert.equal(formatLocation(GATE, true), '52,51630° N, 13,37770° O');
  assert.equal(formatLocation({ latitude: -33.8568, longitude: -70.5 }), '33.85680° S, 70.50000° W');
  for (const place of [GATE, OPERA, { latitude: -54.8, longitude: -68.3 }]) for (const isGerman of [true, false]) isNear(formatLocation(place, isGerman), place);
});

test('only sensible values pass, rounded, without anything else', () => {
  assert.deepEqual(cleanLocation({ latitude: 52.51631234567, longitude: -0.00000001, altitude: 34.56, name: 'x' }), { latitude: 52.516312, longitude: 0, altitude: 34.6 });
  assert.ok(Object.is(cleanLocation({ latitude: -0, longitude: 0 })!.latitude, 0));
  for (const value of [null, undefined, 'x', 1, [], {}, { latitude: 91, longitude: 0 }, { latitude: 0, longitude: -181 }, { latitude: NaN, longitude: 0 }, { latitude: '1', longitude: 2 }, { latitude: Infinity, longitude: 2 }]) {
    assert.equal(cleanLocation(value), null, JSON.stringify(value));
    assert.equal(cleanEdit(value), null);
  }
  assert.deepEqual(cleanLocation({ latitude: 1, longitude: 2, altitude: 'high' }), { latitude: 1, longitude: 2 });
  assert.deepEqual(cleanEdit({ removed: true, latitude: 1 }), { removed: true });
  assert.deepEqual(cleanEdit({ ...GATE, removed: false }), GATE);
});

test('the edit wins over the file, and its absence changes nothing', () => {
  assert.deepEqual(locationAfter(GATE, null), GATE);
  assert.deepEqual(locationAfter(GATE, OPERA), OPERA);
  assert.deepEqual(locationAfter(null, OPERA), OPERA);
  assert.equal(locationAfter(GATE, { removed: true }), null);
  assert.equal(locationAfter(undefined, null), undefined, 'not read yet');
  assert.equal(locationAfter(undefined, { removed: true }), null);
});

test('edits are the same when their result is', () => {
  assert.deepEqual([editKey(null), editKey(undefined), editKey({ removed: true }), editKey(GATE), editKey({ ...GATE, altitude: 34 })], ['', '', 'none', '52.516300,13.377700', '52.516300,13.377700,34']);
  assert.ok(isSameResult('', editKey(GATE), GATE), 'set to what the file says anyway');
  assert.ok(isSameResult('', 'none', null), 'removed from a file without location');
  assert.ok(!isSameResult('', 'none', GATE));
  assert.ok(!isSameResult('', 'none', undefined), 'unknown: better say that it may differ');
  assert.ok(isSameResult('', '', undefined));
});

test('a point on the map and its coordinates belong together', () => {
  for (const zoom of [MIN_ZOOM, 10, MAX_ZOOM]) {
    const view = { ...GATE, zoom };
    assert.deepEqual(pointOf(view, GATE), { x: 0, y: 0 });
    for (const [x, y] of [[100, 50], [-300, 120], [0, -40]]) {
      const point = pointOf(view, locationAt(view, x, y));
      assert.ok(Math.abs(point.x - x) < 1 && Math.abs(point.y - y) < 1, `${zoom}: ${x},${y} -> ${point.x},${point.y}`);
    }
  }
  assert.ok(locationAt({ ...GATE, zoom: 10 }, 0, -50).latitude > GATE.latitude, 'up is north');
  assert.ok(locationAt({ ...OPERA, zoom: 10 }, 50, 0).longitude > OPERA.longitude, 'right is east');
});

test('the map goes on across the date line and ends at the poles', () => {
  const fiji = { latitude: -17, longitude: 179.9, zoom: 6 };
  const beyond = locationAt(fiji, 100, 0);
  assert.ok(beyond.longitude < -170);
  assert.ok(Math.abs(pointOf(fiji, beyond).x - 100) < 1);
  assert.equal(locationAt({ latitude: 84, longitude: 0, zoom: 2 }, 0, -5000).latitude, 85);
});

test('only a sensible piece of the map is asked for', () => {
  assert.deepEqual(cleanView({ ...GATE, altitude: 3, zoom: 12, more: 1 }), { ...GATE, zoom: 12 });
  for (const zoom of [1, 20, 5.5, '7', undefined, NaN]) assert.equal(cleanView({ ...GATE, zoom }), null);
  assert.equal(cleanView(null), null);
  assert.equal(cleanView({ latitude: 95, longitude: 0, zoom: 5 }), null);
});
