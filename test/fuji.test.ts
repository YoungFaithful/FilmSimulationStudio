import test from 'node:test';
import assert from 'node:assert/strict';
import * as fuji from '../src/core/fuji.js';
import { toMeta } from '../src/core/meta.js';
import { inTimeZone } from './helpers/files.js';

test('colour film simulations come from FilmMode', () => {
  const expected = {
    0x000: 'Provia', 0x120: 'Astia', 0x200: 'Velvia', 0x400: 'Velvia', 0x500: 'Pro Neg. Std', 0x501: 'Pro Neg. Hi',
    0x600: 'Classic Chrome', 0x700: 'Eterna', 0x800: 'Classic Negative', 0x900: 'Eterna Bleach Bypass',
    0xa00: 'Nostalgic Neg', 0xb00: 'Reala ACE', 0xc00: 'Forte Chrome',
  };
  for (const [raw, name] of Object.entries(expected)) assert.equal(fuji.filmSimulation(Number(raw), 0), name);
});

test('monochrome simulations come from Saturation and win over FilmMode', () => {
  const expected = {
    0x300: 'Monochrome', 0x301: 'Monochrome R', 0x302: 'Monochrome Ye', 0x303: 'Monochrome G', 0x310: 'Sepia',
    0x500: 'Acros', 0x501: 'Acros R', 0x502: 'Acros Ye', 0x503: 'Acros G',
  };
  for (const [raw, name] of Object.entries(expected)) {
    assert.equal(fuji.filmSimulation(undefined, Number(raw)), name);
    assert.equal(fuji.filmSimulation(0, Number(raw)), name);
  }
});

test('ordinary colour settings do not change the simulation; unknown values stay unknown', () => {
  for (const saturation of [0, 0x80, 0x100, 0xe0, 0x180, 0x400, 0x4e0]) {
    assert.equal(fuji.filmSimulation(0x600, saturation), 'Classic Chrome');
  }
  assert.equal(fuji.filmSimulation(0x7777, 0), undefined);
  assert.equal(fuji.filmSimulation(undefined, undefined), undefined);
});

test('grain, effects, tone, drive mode, dynamic range', () => {
  assert.equal(fuji.grainEffect(0, 0), 'Off');
  assert.equal(fuji.grainEffect(32, 16), 'Weak Small');
  assert.equal(fuji.grainEffect(64, 32), 'Strong Large');
  assert.equal(fuji.grainEffect(64, undefined), 'Strong');
  assert.equal(fuji.effectStrength(64), 'Strong');
  assert.equal(fuji.tone(-64), 4);
  assert.equal(fuji.tone(8), -0.5);
  assert.ok(Object.is(fuji.tone(0), 0), 'no negative zero');
  assert.equal(fuji.tone(undefined), undefined);
  assert.equal(fuji.driveMode(0x0a000001), 'Continuous Low');
  assert.equal(fuji.dynamicRange(400, undefined), 'DR400');
  assert.equal(fuji.dynamicRange(undefined, 100), 'DR100');
  assert.equal(fuji.dynamicRange(undefined, undefined), undefined);
  assert.equal(fuji.whiteBalance(0xff0), 'Kelvin');
});

test('the camera clock is kept as it is, in every time zone of the computer', () => {
  const tags = { 'EXIF:DateTimeOriginal': '2026:07:25 23:30:57', 'EXIF:OffsetTimeOriginal': '+01:00' };
  for (const zone of ['UTC', 'Europe/Berlin', 'America/Los_Angeles', 'Pacific/Auckland']) {
    inTimeZone(zone, () => {
      const meta = toMeta(tags);
      const d = new Date(meta.time!);
      assert.deepEqual([d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()],
        [2026, 7, 25, 23, 30, 57], zone);
      assert.equal(meta.wallClock, '2026-07-25T23:30:57');
      assert.equal(meta.offset, '+01:00');
    });
  }
});

test('capture time: fractions of a second, unset or damaged clocks', () => {
  const timeOf = (dateTime: string | undefined, subSec?: string) => toMeta({ 'EXIF:DateTimeOriginal': dateTime, 'EXIF:SubSecTimeOriginal': subSec }).time;
  assert.equal(timeOf('2026:12:25 16:35:57', '07'), new Date(2026, 11, 25, 16, 35, 57, 70).getTime());
  assert.equal(timeOf('0000:00:00 00:00:00'), undefined);
  assert.equal(timeOf('2026:13:45 99:00:00'), undefined);
  assert.equal(timeOf(undefined), undefined);
});

test('metadata leaves out unknown fields and reports the RAW size, not that of its preview', () => {
  assert.deepEqual(toMeta({ SourceFile: 'x' }), {});
  const meta = toMeta({ 'File:ImageWidth': 4416, 'File:ImageHeight': 2944, 'RAF:RawImageCroppedSize': '7728 5152' });
  assert.deepEqual(meta, { width: 7728, height: 5152, location: null });
});
